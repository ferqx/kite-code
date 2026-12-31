import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { authorizedArtifactPath } from '../artifact-publication';
import type { AuthorizationRequest, ToolContext, ToolDefinition } from '../extensions';
import { canonicalJson } from '../json';
import type { CapabilityDescription } from '../permissions';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import type { InputFileImport } from '../storage/input-file-imports';
import { AgentError, type Json } from '../storage/types';
import { createWorkspaceFiles, type WorkspaceFiles } from './files';
import { isEngineeringTextPath, unsupportedFileRead } from './files/read-scope';
import { fileReadRange } from './files/text-window';
import { createFileReadResult } from './files-tools';

type InputReadRequest = Pick<AuthorizationRequest, 'sessionId' | 'executionId' | 'signal'>;
const documentExtensions: Readonly<Record<string, string>> = {
  'application/pdf': '.pdf',
  'text/csv': '.csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};
function inputName(input: InputFileImport) {
  const extension = documentExtensions[input.reference.mediaType];
  return extension ? `attachment${extension}` : input.name;
}

/** Trusted exact-target adapter. It grants no directory capability to ordinary file tools. */
export function withInputFileReads(options: {
  profilePath: string;
  skillDirectory?(request: InputReadRequest, path: string): Promise<unknown>;
  workspaceRoot?(request: InputReadRequest): Promise<string>;
  tools: readonly ToolDefinition[];
  resolve(request: InputReadRequest, uri: string): Promise<InputFileImport | null>;
}) {
  const root = resolve(options.profilePath);
  const normalized = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
  function pathOf(input: Json): string | null {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      typeof input.path !== 'string'
    )
      return null;
    const path = input.path;
    if (!isAbsolute(path)) return null;
    const candidate = normalized(resolve(path)),
      profile = normalized(root);
    if (candidate !== profile && !candidate.startsWith(`${profile}${sep}`)) return null;
    if (resolve(path) !== path || path.includes('\0')) throw new AgentError('file_path_invalid');
    return path;
  }
  async function target(request: InputReadRequest, input: Json) {
    const requested = (input as { path?: unknown } | null)?.path;
    const path =
      typeof requested === 'string' &&
      !isAbsolute(requested) &&
      requested.split(/[\\/]/).includes('..') &&
      options.workspaceRoot
        ? pathOf({ path: resolve(await options.workspaceRoot(request), requested) })
        : pathOf(input);
    if (!path || (await options.skillDirectory?.(request, path))) return null;
    const uri = pathToFileURL(path).href;
    const imported = await options.resolve(request, uri);
    request.signal.throwIfAborted();
    if (imported?.state !== 'bound' || imported.uri !== uri)
      throw new AgentError('input_file_scope_denied');
    const revision = `input-file:1:${createHash('sha256')
      .update(
        canonicalJson({
          sessionId: request.sessionId,
          input,
          importId: imported.id,
          reference: imported.reference,
          uri: imported.uri,
        } as unknown as Json),
      )
      .digest('hex')}`;
    return {
      path,
      anchor: authorizedArtifactPath(root, path, imported.reference, imported.name),
      imported,
      revision,
    };
  }
  function verify(context: ToolContext, revision: string) {
    if (!context.dispatchAuthorization?.revision)
      throw new AgentError('file_dispatch_scope_unavailable');
    for (const leaf of dispatchScopeLeaves(
      context.dispatchAuthorization.snapshot,
      'file_dispatch_scope_unavailable',
    )) {
      const capability = leaf.data.capability;
      if (
        leaf.namespace !== 'builtin.permissions' ||
        !capability ||
        typeof capability !== 'object' ||
        Array.isArray(capability) ||
        capability.kind !== 'tool' ||
        capability.definitionId !== 'files.read' ||
        capability.definitionVersion !== '5' ||
        capability.hardAllowed !== true ||
        capability.revision !== revision
      )
        throw new AgentError('file_dispatch_scope_changed');
    }
  }
  return {
    async describeRequest(
      request: AuthorizationRequest,
      savedAttachmentOnly = false,
    ): Promise<CapabilityDescription | null> {
      if (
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
        if (savedAttachmentOnly && !pathOf(request.input))
          throw new AgentError('input_file_scope_denied');
        if (request.definitionId !== 'files.read' || request.definitionVersion !== '5') {
          const path = pathOf(request.input);
          if (!path || (await options.skillDirectory?.(request, path))) return null;
          throw new AgentError('input_file_read_only');
        }
        const resolved = await target(request, request.input);
        if (!resolved) return null;
        return {
          ...identity,
          hardAllowed: true,
          safeRead: true,
          effects: ['read'],
          revision: resolved.revision,
        };
      } catch (error) {
        request.signal.throwIfAborted();
        return {
          ...identity,
          hardAllowed: false,
          safeRead: false,
          effects: ['read'],
          revision: 'input-file:unavailable',
          denialReason: error instanceof AgentError ? error.code : 'file_target_unavailable',
        };
      }
    },
    tools: options.tools.map(
      (tool): ToolDefinition =>
        tool.id !== 'files.read'
          ? tool
          : {
              ...tool,
              version: '5',
              model: { name: 'read_file', ...tool.model },
              description: `${tool.description} For an attached document, pass its prepared workspace copy to the relevant Shell helper.`,
              inputSchema: {
                ...tool.inputSchema,
                properties: {
                  ...(tool.inputSchema.properties as Record<string, Json>),
                  path: {
                    type: 'string',
                    maxLength: 4096,
                    description:
                      'Workspace-relative or ordinary external absolute file path, or an exact saved attachment path provided in this conversation. Other private paths are denied.',
                  },
                },
              },
              async execute(input, context) {
                let files: WorkspaceFiles | undefined;
                try {
                  const selected = await target(context, input);
                  if (!selected) return await tool.execute(input, context);
                  verify(context, selected.revision);
                  const name = inputName(selected.imported);
                  if (!isEngineeringTextPath(name)) throw unsupportedFileRead();
                  files = createWorkspaceFiles({
                    root: dirname(selected.anchor),
                    strictReads: true,
                  });
                  const params = input as Record<string, Json>;
                  const value = await files.read(basename(selected.anchor), {
                    ...fileReadRange(params),
                    signal: context.signal,
                  });
                  if (
                    value.baseline.hash !== selected.imported.reference.hash ||
                    String(value.baseline.size) !== selected.imported.reference.size
                  )
                    throw new AgentError('artifact_content_mismatch');
                  if ((await target(context, input))?.revision !== selected.revision)
                    throw new AgentError('file_dispatch_scope_changed');
                  context.signal.throwIfAborted();
                  return await createFileReadResult({ ...value, path: selected.path }, context);
                } catch (error) {
                  const code = error instanceof AgentError ? error.code : 'file_target_unavailable';
                  return {
                    outcome: context.signal.aborted ? 'cancelled' : 'failed',
                    content:
                      code === 'unsupported_file_type' && error instanceof Error
                        ? error.message
                        : code,
                    details: { code },
                  };
                } finally {
                  await files?.close();
                }
              },
            },
    ),
  };
}
