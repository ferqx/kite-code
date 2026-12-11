import type { AgentRuntime } from '@kite-ai/agent';
import { mcpCanonical } from '@kite-ai/agent/config';
import {
  defineExtension,
  type Extension,
  type Json,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from '@kite-ai/agent/extensions';
import {
  builtinSkillInstallToolId,
  builtinSkillRegistrationExtensionId,
} from '@kite-ai/agent/permissions';
import { WebFetchError } from '@kite-ai/agent/web-fetch';
import { acquireGithubSkillDirectory } from './agent-plugin-github';
import { portableSkillDescription, portableSkillMetadata } from './agent-plugin-package';
import { loadRegisteredSkillKnowledge } from './registered-skill-knowledge';
import {
  acquireRemoteSkillDocument,
  normalizeRemoteSkillDocumentUrl,
} from './remote-skill-document';
import { createSkillMarketplace, prepareWorkspaceLocalSkill } from './skill-marketplace';
import { installedSkillIdPrefix } from './skill-marketplace-contract';

export const conversationSkillRegistrationExtensionId = builtinSkillRegistrationExtensionId;
export const conversationSkillToolId = 'skills.register.github';
const version = '1';
const failure = (content: string) => ({ outcome: 'failed' as const, content });
type Runtime = Pick<AgentRuntime, 'getExecution' | 'getRun' | 'getInteraction'>;

/** Desktop-only installation using the managed Skill snapshot publisher. */
export function createConversationSkillRegistration(options: {
  userSkillRoot: string;
  runtime(): Runtime;
  completion?: Pick<Extension, 'records' | 'conditions' | 'completionGovernance'>;
  acquire?: typeof acquireGithubSkillDirectory;
  remote?: typeof acquireRemoteSkillDocument;
  readAvailableCapabilities?(context: ToolContext): Promise<readonly string[]>;
  bindLocalRead?(context: ToolContext): Promise<{
    workspaceRoot: string;
    assertCurrent(): Promise<void>;
    protectRead(absolute: string): Promise<void>;
  }>;
}) {
  const acquire = options.acquire ?? acquireGithubSkillDirectory;
  const installer = createSkillMarketplace({
    userSkillRoot: options.userSkillRoot,
    github: {
      acquire: (repository, ref, directory, signal) =>
        acquire(repository, ref, directory, { signal }),
      validateDocument: portableSkillDescription,
    },
  });
  const tool = (
    id: typeof conversationSkillToolId | typeof builtinSkillInstallToolId,
  ): ToolDefinition => ({
    id,
    version,
    model: {
      name: id === builtinSkillInstallToolId ? 'install_skill' : 'register_skill',
      snakeCase: true,
    },
    description:
      id === builtinSkillInstallToolId
        ? 'Install one standalone Skill into the user catalogue when the user explicitly requests installation. “我想安装一些对项目管理有帮助的技能，你给我推荐一下” explicitly requests installation with the choice left to Kite. Verify a suitable source and call this tool in the current turn before sending the result. “推荐一下” or “推荐几个对项目管理有帮助的技能” alone call for suggestions and source links. For GitHub, pass repository, ref and the exact directory. Omit name so Kite reads the Skill identifier from SKILL.md. For a local Skill, pass the workspace-relative directory. For a remote Skill, pass the direct public HTTPS document URL. Kite verifies the user’s installation request automatically. Report the actual tool results. Installation does not run scripts or load the installed Skill.'
        : 'Register a Skill when asked to add one. Use source github for a GitHub directory (repository, ref, directory; name is read from validated frontmatter), local for a directory relative to the current workspace (directory), or remote for one direct public HTTPS Skill document (url; name is taken from its validated frontmatter). Do not fetch with other tools first just to register. Native user confirmation is required. If the registration returns Skill knowledge, reuse it instead of calling load_skill again. Registering does not execute scripts or grant additional permissions.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        source: { type: 'string', enum: ['github', 'local', 'remote'] },
        repository: { type: 'string', minLength: 3, maxLength: 140 },
        ref: { type: 'string', minLength: 1, maxLength: 255 },
        directory: { type: 'string', maxLength: 400 },
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 64,
          ...(id === builtinSkillInstallToolId
            ? {
                description:
                  'Optional exact identifier from SKILL.md frontmatter. Omit for a verified GitHub directory.',
              }
            : {}),
        },
        url: { type: 'string', minLength: 1, maxLength: 2048 },
      },
    },
    async execute(input, context): Promise<ToolResult> {
      const direct = id === builtinSkillInstallToolId;
      const notCompleted = direct ? '技能未安装' : '技能未注册';
      if (!context.runId || (!direct && !context.requestInteractionWithReceipt))
        return failure('skill_registration_scope_unavailable');
      if (!input || typeof input !== 'object' || Array.isArray(input))
        return failure('skill_registration_invalid_source');
      const keys = Object.keys(input);
      const only = (allowed: string[]) => keys.every((key) => allowed.includes(key));
      const source = input.source ?? 'github';
      const selected =
        source === 'github' &&
        only(['source', 'repository', 'ref', 'directory', 'name']) &&
        typeof input.repository === 'string' &&
        typeof input.ref === 'string' &&
        typeof input.directory === 'string' &&
        (input.name === undefined || typeof input.name === 'string')
          ? {
              kind: 'github' as const,
              repository: input.repository,
              ref: input.ref,
              directory: input.directory,
              ...(typeof input.name === 'string' ? { name: input.name } : {}),
            }
          : source === 'local' &&
              only(['source', 'directory']) &&
              typeof input.directory === 'string'
            ? { kind: 'local' as const, directory: input.directory }
            : source === 'remote' && only(['source', 'url']) && typeof input.url === 'string'
              ? { kind: 'remote' as const, url: input.url }
              : undefined;
      if (!selected) return failure('skill_registration_invalid_source');
      try {
        const host = options.runtime();
        const own = await host.getExecution(context.executionId);
        const run = await host.getRun(context.runId);
        if (
          !own ||
          !run?.isActive ||
          own.kind !== 'tool' ||
          own.sessionId !== context.sessionId ||
          own.runId !== context.runId ||
          own.definitionId !== id ||
          own.definitionVersion !== version ||
          own.originStoreId !== run.originStoreId ||
          run.sessionId !== context.sessionId ||
          !['running', 'dispatching'].includes(own.status) ||
          own.cancelRequestedAt !== null
        )
          return failure('skill_registration_scope_unavailable');
        const taskAuthorization = own.authorization?.check;
        if (
          direct &&
          (!own.authorization?.dispatched ||
            taskAuthorization?.status !== 'succeeded' ||
            taskAuthorization.decision !== 'approve_once' ||
            taskAuthorization.requireApproval)
        )
          return failure('技能未安装：无法核验原请求的安装授权。');
        const check = () => context.signal.throwIfAborted();
        const assertOriginalActive = async () => {
          check();
          const current = await host.getExecution(own.id);
          const active = await host.getRun(context.runId!);
          if (
            !current ||
            current.kind !== 'tool' ||
            current.originStoreId !== own.originStoreId ||
            current.sessionId !== own.sessionId ||
            current.runId !== own.runId ||
            current.definitionId !== own.definitionId ||
            current.definitionVersion !== own.definitionVersion ||
            current.attempt !== own.attempt ||
            current.cancelRequestedAt !== null ||
            !['dispatching', 'running'].includes(current.status) ||
            !active?.isActive ||
            active.originStoreId !== run.originStoreId ||
            active.sessionId !== run.sessionId
          )
            throw Error('skill_registration_scope_unavailable');
          check();
        };
        async function confirm(
          evidence: Record<string, Json>,
          text: { title: string; description: string; approve: string; reject: string },
          evidenceKey = 'skillRegistration',
        ) {
          if (!own) return null;
          const request: Json = {
            [evidenceKey]: evidence,
            schema: {
              oneOf: [
                {
                  type: 'object',
                  properties: {
                    decision: {
                      title: text.title,
                      description: text.description,
                      anyOf: [
                        { const: 'approve', title: text.approve, description: text.description },
                        { const: 'reject', title: text.reject, description: '不写入任何技能文件' },
                      ],
                    },
                  },
                  required: ['decision'],
                  additionalProperties: false,
                },
                { const: null, title: '取消' },
              ],
            },
          };
          const accepted = await context.requestInteractionWithReceipt!({
            kind: 'question',
            request,
          });
          check();
          const fact = await host.getInteraction({
            expectedStoreId: own.originStoreId,
            sessionId: context.sessionId,
            interactionId: accepted.interactionId,
          });
          if (
            !fact ||
            fact.kind !== 'question' ||
            fact.state !== 'answered' ||
            fact.originStoreId !== own.originStoreId ||
            fact.sessionId !== own.sessionId ||
            fact.runId !== own.runId ||
            fact.executionId !== own.id ||
            fact.attempt !== own.attempt ||
            fact.definitionId !== conversationSkillToolId ||
            fact.definitionVersion !== version ||
            fact.acceptedDecisionRevision !== accepted.decisionRevision ||
            accepted.originStoreId !== fact.originStoreId ||
            accepted.sessionId !== fact.sessionId ||
            accepted.runId !== fact.runId ||
            accepted.executionId !== fact.executionId ||
            accepted.attempt !== fact.attempt ||
            accepted.answer.kind !== 'question' ||
            mcpCanonical(fact.request) !== mcpCanonical(request) ||
            mcpCanonical(accepted.request) !== mcpCanonical(request) ||
            mcpCanonical(fact.answer as unknown as Json) !==
              mcpCanonical(accepted.answer as unknown as Json)
          )
            throw Error('skill_registration_approval_unverified');
          const value = accepted.answer.answers;
          return value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            Object.keys(value).length === 1 &&
            value.decision === 'approve'
            ? accepted.decisionRevision
            : null;
        }
        type Preview = { name: string; snapshotSha256: string };
        const approve = async (evidence: Preview & Record<string, Json>, description: string) =>
          direct ||
          (await confirm(evidence, {
            title: `注册技能 ${evidence.name}？`,
            description,
            approve: '注册技能',
            reject: '不注册',
          })) !== null;
        let result: Awaited<ReturnType<typeof installer.registerGithub>>;
        if (selected.kind === 'github') {
          result = await installer.registerGithub(
            selected,
            async ({ repository, revision, directory, name, snapshotSha256 }) =>
              approve(
                { repository, revision, directory, name, snapshotSha256 },
                `${repository} · ${revision} · ${directory || '/'}`,
              ),
            check,
            context.signal,
            assertOriginalActive,
          );
        } else if (selected.kind === 'local') {
          if (!options.bindLocalRead) return failure('skill_registration_scope_unavailable');
          const local = await options.bindLocalRead(context);
          const snapshot = await prepareWorkspaceLocalSkill(
            { workspaceRoot: local.workspaceRoot, relativeDirectory: selected.directory },
            { checkCurrent: check, protectRead: local.protectRead, signal: context.signal },
          );
          result = await installer.registerPrepared(
            {
              ...snapshot,
              evidence: { source: 'local', directory: snapshot.directory },
            },
            (evidence) => approve(evidence, `工作区 · ${snapshot.directory}`),
            check,
            context.signal,
            async () => {
              await assertOriginalActive();
              await local.assertCurrent();
            },
          );
        } else {
          const url = normalizeRemoteSkillDocumentUrl(selected.url);
          const networkRevision = direct
            ? taskAuthorization!.executionId
            : await confirm(
                { url },
                {
                  title: '允许读取远程技能？',
                  description: url,
                  approve: '允许联网',
                  reject: '不联网',
                },
                'skillSourceRead',
              );
          if (networkRevision === null) return { outcome: 'succeeded', content: '技能未注册。' };
          const remote = options.remote ?? acquireRemoteSkillDocument;
          const bytes = await remote(
            url,
            {
              executionId: own.id,
              sessionId: own.sessionId,
              originStoreId: own.originStoreId,
            },
            {
              signal: context.signal,
              async admitHop(hop) {
                check();
                const current = await host.getExecution(context.executionId);
                const active = await host.getRun(own.runId!);
                return {
                  allowed:
                    current?.id === own.id &&
                    current.originStoreId === own.originStoreId &&
                    current.sessionId === own.sessionId &&
                    current.runId === own.runId &&
                    current.attempt === own.attempt &&
                    current.cancelRequestedAt === null &&
                    ['dispatching', 'running'].includes(current.status) &&
                    active?.isActive === true &&
                    hop.originStoreId === own.originStoreId &&
                    hop.sessionId === own.sessionId &&
                    hop.executionId === own.id &&
                    hop.hop === 0 &&
                    hop.originalUrl === url &&
                    hop.url === url &&
                    hop.resource === 'page',
                  revision: networkRevision,
                };
              },
            },
          );
          if (bytes.url !== url) return failure('skill_registration_invalid_source');
          const contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes.bytes);
          if (!Buffer.from(contents, 'utf8').equals(bytes.bytes))
            return failure(`${notCompleted}：远程文件不是可原样安装的 UTF-8 文档。`);
          const metadata = portableSkillMetadata(bytes.bytes);
          result = await installer.registerPrepared(
            {
              name: metadata.name,
              files: [{ path: 'SKILL.md', contents }],
              evidence: { source: 'remote', url },
            },
            (evidence) => approve(evidence, url),
            check,
            context.signal,
            assertOriginalActive,
          );
        }
        if (result.status !== 'installed') return { outcome: 'succeeded', content: '技能未注册。' };
        if (direct)
          return {
            outcome: 'succeeded',
            content: `技能已安装：${result.name}`,
            details: {
              skillId: `${installedSkillIdPrefix}${result.name}`,
              version: result.documentSha256,
            },
          };
        const content = `技能已注册：${result.name}`;
        if (!context.artifacts) return { outcome: 'succeeded', content };
        try {
          const availableCapabilities = await options.readAvailableCapabilities?.(context);
          const knowledge = await loadRegisteredSkillKnowledge({
            userSkillRoot: options.userSkillRoot,
            name: result.name,
            approvedDocumentSha256: result.documentSha256,
            ...(availableCapabilities !== undefined ? { availableCapabilities } : {}),
            signal: context.signal,
          });
          const reference = await context.artifacts.publish({
            key: 'registered-skill',
            content: Buffer.from(knowledge.body, 'utf8'),
            mediaType: 'text/plain',
          });
          return {
            outcome: 'succeeded',
            content,
            details: {
              skillId: knowledge.installedId,
              version: knowledge.version,
              inlineSkillLoaded: true,
            },
            artifactRefs: [reference],
            modelContent: { kind: 'artifact', reference, encoding: 'utf-8' },
          };
        } catch {
          // Successful installation must not be misreported on a read or artifact failure.
          return { outcome: 'succeeded', content: `${content}。暂时无法将正文加入本轮对话。` };
        }
      } catch (error) {
        if (context.signal.aborted) return { outcome: 'cancelled', content: `${notCompleted}。` };
        if (error instanceof WebFetchError)
          return failure(
            error.code === 'web_destination_denied' || error.code === 'web_network_denied'
              ? `${notCompleted}：无法安全地访问这个远程地址。`
              : `${notCompleted}：暂时无法读取远程技能文件。`,
          );
        if (
          error instanceof Error &&
          (error.name === 'TimeoutError' || error.message === 'remote_skill_response_invalid')
        )
          return failure(`${notCompleted}：远程地址没有返回可用的技能文件。`);
        if (error instanceof Error && error.message === 'skill_marketplace_reserved_name')
          return failure(
            direct ? '技能未安装：名称与内置技能重复。' : '未注册：名称与内置技能重复。',
          );
        if (error instanceof Error && error.message === 'skill_marketplace_target_occupied')
          return failure(
            direct ? '技能未安装：同名技能已存在。' : '未注册：同名技能已存在，原技能未改动。',
          );
        if (error instanceof Error && error.message === 'github_skill_rate_limited')
          return failure(`${notCompleted}：GitHub 暂时限制了请求，请稍后再试。`);
        if (
          direct &&
          selected.kind === 'github' &&
          error instanceof Error &&
          error.message === 'invalid_skill_marketplace_selection'
        )
          return failure(
            '技能未安装：GitHub 来源参数无效。请核对仓库、版本和目录。省略 name 时，Kite 会从 SKILL.md 读取技能标识。',
          );
        return failure(
          direct ? '无法核实技能来源或安装结果。' : '技能未注册：无法验证来源、审批或安装结果。',
        );
      }
    },
  });
  return defineExtension({
    ...options.completion,
    id: conversationSkillRegistrationExtensionId,
    version,
    apiMajor: 1,
    tools: [tool(conversationSkillToolId), tool(builtinSkillInstallToolId)],
  });
}
