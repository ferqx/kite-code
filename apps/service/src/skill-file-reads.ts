import { createHash } from 'node:crypto';
import { AgentError } from '@kite-ai/agent';
import type {
  AuthorizationRequest,
  Json,
  ToolContext,
  ToolDefinition,
} from '@kite-ai/agent/extensions';
import { createFileReadResult } from '@kite-ai/agent/files';
import { type CapabilityDescription, dispatchScopeLeaves } from '@kite-ai/agent/permissions';
import { KnowledgeReadCleanupError } from '@kite-ai/agent/skills';

const prefix = 'skill-resource:';

export const skillFilePath = (id: string, version: string, path: string) =>
  `${prefix}${encodeURIComponent(id)}/${version}/${path.split('/').map(encodeURIComponent).join('/')}`;

export function isSkillFilePath(path: unknown): path is `skill-resource:${string}` {
  return typeof path === 'string' && path.startsWith(prefix);
}

export function skillFileTarget(path: string) {
  const match = /^skill-resource:([^/]+)\/([a-f0-9]{64})\/(.+)$/.exec(path);
  if (!match) throw new AgentError('skill_resource_denied');
  try {
    const id = decodeURIComponent(match[1]!);
    const resource = match[3]!.split('/').map(decodeURIComponent).join('/');
    const version = match[2]!;
    if (skillFilePath(id, version, resource) === path) return { id, version, path: resource };
  } catch {}
  throw new AgentError('skill_resource_denied');
}

export type SkillFileRead = (path: string) => Promise<{ body: string; version: string }>;

export function withSkillFileReads(options: {
  tools: readonly ToolDefinition[];
  systemResource?: import('./system-skills').SystemSkills['resource'];
  read(
    context: Pick<AuthorizationRequest, 'sessionId' | 'runId' | 'signal'>,
    path: string,
  ): ReturnType<SkillFileRead>;
}) {
  function pathOf(input: Json): string | undefined {
    const path = (input as { path?: unknown } | null)?.path;
    if (typeof path !== 'string') return;
    return isSkillFilePath(path) || options.systemResource?.(path) ? path : undefined;
  }
  async function read(
    context: Pick<AuthorizationRequest, 'sessionId' | 'runId' | 'signal'>,
    path: string,
  ) {
    context.signal.throwIfAborted();
    const result = await options.read(context, path);
    context.signal.throwIfAborted();
    const revision = `skill-file:${createHash('sha256').update(path).update(result.version).digest('hex')}`;
    return { ...result, revision };
  }
  return {
    matches: (input: Json) => pathOf(input) !== undefined,
    async describeRequest(request: AuthorizationRequest): Promise<CapabilityDescription | null> {
      const path = pathOf(request.input);
      if (
        !path ||
        request.kind !== 'tool' ||
        !['files.read', 'files.write', 'files.edit'].includes(request.definitionId)
      )
        return null;
      const identity = {
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
      };
      try {
        if (request.definitionId !== 'files.read') throw new AgentError('skill_resource_denied');
        const { revision } = await read(request, path);
        return { ...identity, hardAllowed: true, safeRead: true, effects: ['read'], revision };
      } catch (error) {
        if (error instanceof KnowledgeReadCleanupError) throw error;
        request.signal.throwIfAborted();
        return {
          ...identity,
          hardAllowed: false,
          safeRead: false,
          effects: ['read'],
          revision: 'skill-file:unavailable',
          denialReason: error instanceof AgentError ? error.code : 'skill_resource_missing',
        };
      }
    },
    tools: options.tools.map(
      (tool): ToolDefinition =>
        tool.id !== 'files.read'
          ? tool
          : {
              ...tool,
              async execute(input, context: ToolContext) {
                const path = pathOf(input);
                if (!path) return tool.execute(input, context);
                try {
                  const { body, revision } = await read(context, path);
                  const leaves = [
                    ...dispatchScopeLeaves(
                      context.dispatchAuthorization?.snapshot,
                      'file_dispatch_scope_unavailable',
                    ),
                  ];
                  const accepted =
                    leaves.length > 0 &&
                    leaves.every(({ namespace, data }) => {
                      const capability = data.capability;
                      return (
                        namespace === 'builtin.permissions' &&
                        capability &&
                        typeof capability === 'object' &&
                        !Array.isArray(capability) &&
                        capability.kind === 'tool' &&
                        capability.definitionId === tool.id &&
                        capability.definitionVersion === tool.version &&
                        capability.hardAllowed === true &&
                        capability.revision === revision
                      );
                    });
                  if (!accepted) throw new AgentError('file_dispatch_scope_changed');
                  const { offset = 1, limit = 200 } = input as { offset?: number; limit?: number };
                  const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
                  const window = lines.slice(offset - 1, offset - 1 + limit);
                  const toLine = window.length ? offset - 1 + window.length : null;
                  return await createFileReadResult(
                    {
                      path,
                      content: window.join(''),
                      selection: {
                        fromLine: offset,
                        toLine,
                        totalLines: lines.length,
                        nextOffset: toLine !== null && toLine < lines.length ? toLine + 1 : null,
                      },
                    },
                    context,
                  );
                } catch (error) {
                  if (error instanceof KnowledgeReadCleanupError) throw error;
                  const code = error instanceof AgentError ? error.code : 'skill_resource_missing';
                  return {
                    outcome: context.signal.aborted ? 'cancelled' : 'failed',
                    content: code,
                    details: { code },
                  };
                }
              },
            },
    ),
  };
}
