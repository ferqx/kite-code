import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError } from '@kite-ai/agent';
import {
  ConfigurationError,
  type McpSourceApproval,
  type McpSourceCredentialBinding,
  type McpSourceDecisionProof,
  type McpSourceOptions,
  type McpSourceReadSet,
  type McpSourceScope,
  mcpCanonical,
  writeMcpSourceMetadata,
} from '@kite-ai/agent/config';
import type {
  ActionContext,
  AuthorizationRequest,
  Extension,
  Json,
  ReadContext,
  ToolContext,
  ToolResult,
} from '@kite-ai/agent/extensions';
import { McpAdapterError, type McpOAuthVault, mcpSourceConnectionJobId } from '@kite-ai/agent/mcp';
import { fileServerId, managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { createMcpSourceCapabilityDescription } from '@kite-ai/agent/permissions';
import type { WorkspaceRecord } from '@kite-ai/agent/storage';
import {
  conversationMcpRegistrationConflict,
  prepareConversationMcpRegistration,
  type RegistrationQuestion,
} from '../mcp-conversation-registration';
import { createMcpOAuthActions } from '../mcp-oauth-actions';
import { openMcpOAuthBrowser } from '../mcp-oauth-browser';
import { createMcpOAuthSession, McpOAuthSessionError } from '../mcp-oauth-session';
import { createMcpSourceEntryMutations } from '../mcp-source-entry-mutations';
import { createMcpSourceResultQuery } from '../mcp-source-result';
import { createPluginAuthorization } from '../plugin-authorization-handler';
import type { createResolver } from './create-resolver';
import type { createSelection } from './create-selection';
import type { createSourceContext } from './create-source-context';
import { discoveryServers } from './discovery';
import {
  hash,
  mcpSourceRegistrationToolId,
  mcpSourcesDirectoryToolId,
  mcpSourcesExtensionId,
  object,
  pageSchema,
  readSetSchema,
} from './shared';

export function createSourceEntries(
  sourceContext: ReturnType<typeof createSourceContext>,
  selectionContext: ReturnType<typeof createSelection>,
  resolver: ReturnType<typeof createResolver>,
) {
  const {
    scope,
    observe,
    options,
    runtime,
    profile,
    oauthPolicy,
    oauthTarget,
    manageRegistryMcpCredential,
    manageRegistryPackageConfiguration,
    manageRegistryPython,
    workspaceScope,
    selection,
    registryCredential,
    registryCredentials,
    connectionCheck,
  } = sourceContext;
  const {
    original,
    currentSources,
    acceptsRegistrationApproval,
    acceptedMetadata,
    deriveChildSelection,
    capture,
    select,
    unboundSelection,
  } = selectionContext;
  const { page, sourcePort, connectionReviewFacts, connectionReviewContext } = resolver;

  function clientApps(workspaceId: string) {
    const ids = new Map<string, string>();
    for (const app of options.pluginMcpSources?.(workspaceId) ?? []) {
      const id = managedPluginMcpServerId(app.pluginId, app.name);
      const binding = options.pluginAccountBinding?.(app.pluginId, id);
      if (binding && binding.sourceRevision === app.revision && binding.endpoint === app.url)
        ids.set(id, binding.installation);
    }
    return ids;
  }

  async function directory(input: Json, context: ToolContext): Promise<ToolResult> {
    try {
      const source = await scope(context.sessionId),
        own = await source.host.getExecution(context.executionId);
      if (
        !own ||
        own.originStoreId !== source.sourceScope.storeId ||
        own.sessionId !== context.sessionId ||
        own.definitionId !== mcpSourcesDirectoryToolId ||
        own.definitionVersion !== '1'
      )
        throw new McpAdapterError('operation_unverifiable');
      const state = await original(source, own);
      context.signal.throwIfAborted();
      const members = currentSources(source, state.snapshot, state.capture);
      const currentIds = new Set(members.map((server) => server.id));
      if (state.snapshot.servers.length && !members.length)
        throw new McpAdapterError('mcp_source_stale');
      return {
        outcome: 'succeeded',
        content: JSON.stringify({
          source: 'local_mcp_metadata',
          ...(() => {
            const request = object(input),
              cursor = request.cursor;
            const named = object(context.mcpSearch as unknown).server_name;
            const pendingName = typeof named === 'string' ? named : undefined;
            const query =
              pendingName === undefined
                ? (context.mcpSearch?.query ?? '').trim().toLowerCase()
                : '';
            const catalogue = object(context.mcpDirectorySnapshot).catalogue;
            const raw = new Map(members.map((server) => [server.id, server]));
            const servers =
              catalogue === undefined
                ? members.map(({ id, name }) => ({ id, name, connected: false }))
                : discoveryServers(catalogue).filter(
                    ({ id }) =>
                      !state.snapshot.selection.serverIds.includes(id) || currentIds.has(id),
                  );
            const descriptions = options.pluginDescriptions?.(source.workspace.id);
            const filter = context.mcpSearch?.source;
            // Live workspace metadata explains why a named source cannot be used. It is
            // deliberately outside the frozen selected servers and grants no connection authority.
            const selected = new Set(servers.map(({ id }) => id));
            const pending = new Map<string, 'needs_source_approval' | 'source_approval_declined'>();
            if (filter !== 'plugin') {
              try {
                const { capture } = state;
                const identity = capture.readSet?.workspace?.identity;
                if (identity) {
                  for (const item of capture.servers) {
                    if (
                      !selected.has(item.id) &&
                      !item.admitted &&
                      item.enabled &&
                      item.source.kind === 'workspace' &&
                      mcpCanonical(item.source) === mcpCanonical(identity) &&
                      item.id === fileServerId(item.name, 'workspace') &&
                      (item.reason === 'mcp_project_approval_pending' ||
                        item.reason === 'mcp_project_approval_rejected')
                    ) {
                      pending.set(
                        item.id,
                        item.reason === 'mcp_project_approval_pending'
                          ? 'needs_source_approval'
                          : 'source_approval_declined',
                      );
                      servers.push({ id: item.id, name: item.name, connected: false });
                    }
                  }
                }
              } catch {
                // An unavailable workspace metadata read must not hide selected sources.
              }
            }
            const sameName =
              pendingName === undefined
                ? []
                : servers.filter(({ id, name }) => pending.has(id) && name === pendingName);
            const matches = servers
              .filter(({ id }) => filter !== 'plugin' || context.discovery?.plugins.has(id))
              .filter(
                (item) =>
                  pendingName === undefined ||
                  (pending.has(item.id) &&
                    (sameName.length
                      ? sameName.includes(item)
                      : item.name.toLowerCase() === pendingName.toLowerCase())),
              )
              .filter(
                ({ name, id }) =>
                  name.toLowerCase().includes(query) ||
                  id.toLowerCase().includes(query) ||
                  descriptions?.get(id)?.toLowerCase().includes(query),
              )
              .sort(
                (a, b) => Number(b.connected) - Number(a.connected) || a.id.localeCompare(b.id),
              );
            if (pendingName !== undefined && !matches.length)
              throw new McpAdapterError('source_not_found');
            const digest = hash([
              context.sessionId,
              state.snapshot.scopeDigest,
              query,
              filter ?? null,
              matches,
              [...pending],
            ]);
            let start = 0;
            if (cursor !== undefined) {
              if (typeof cursor !== 'string' || cursor.length > 4096)
                throw new McpAdapterError('mcp_source_cursor_invalid');
              const bytes = Buffer.from(cursor, 'base64url');
              const position = JSON.parse(bytes.toString('utf8'));
              if (
                bytes.toString('base64url') !== cursor ||
                !Array.isArray(position) ||
                position.length !== 2 ||
                position[0] !== digest ||
                !Number.isSafeInteger(position[1]) ||
                position[1] <= 0 ||
                position[1] >= matches.length
              )
                throw new McpAdapterError('mcp_source_cursor_invalid');
              start = position[1];
            }
            const items = matches.slice(start, start + Number(request.limit ?? 20));
            const next = start + items.length;
            const apps = clientApps(source.workspace.id);
            return {
              total_matches: matches.length,
              returned_count: items.length,
              has_more: next < matches.length,
              items: items.map((item) => ({
                ...raw.get(item.id),
                ...item,
                ...(descriptions?.has(item.id) ? { description: descriptions.get(item.id) } : {}),
                ...(apps.has(item.id) ? { connection: 'client_managed' } : {}),
                ...(pending.has(item.id)
                  ? { availability: pending.get(item.id), source_scope: 'workspace' }
                  : {}),
              })),
              next_cursor:
                next >= matches.length
                  ? null
                  : Buffer.from(JSON.stringify([digest, next])).toString('base64url'),
            };
          })(),
          scopeDigest: state.snapshot.scopeDigest,
        }),
        details: { connectionAttempted: false, credentialLookupAttempted: false },
      };
    } catch (error) {
      return {
        outcome: context.signal.aborted ? 'cancelled' : 'failed',
        content:
          error instanceof AgentError ||
          error instanceof McpAdapterError ||
          error instanceof ConfigurationError
            ? error.message
            : 'mcp_source_unavailable',
        details: { connectionAttempted: false, credentialLookupAttempted: false },
      };
    }
  }
  async function saveMetadata(
    kind: 'approval' | 'credential',
    input: Json,
    context: ActionContext,
  ): Promise<ToolResult> {
    let mutation:
      | { commandId: string; expectedStoreId: string; subjectId: string; requestDigest: string }
      | undefined;
    let published = false;
    const failure = (code: string): ToolResult => ({
      outcome: context.signal.aborted ? 'cancelled' : 'failed',
      content: code,
      details: { effectAttempted: false },
    });
    try {
      const request = object(input),
        source = await scope(context.sessionId),
        host = source.host;
      const own = await host.getExecution(context.executionId);
      const command = own?.originCommandId ? await host.getCommand(own.originCommandId) : null;
      const actionId = kind === 'approval' ? 'mcp.source.approve' : 'mcp.credential.bind';
      if (
        !own ||
        !command ||
        own.originStoreId !== source.sourceScope.storeId ||
        own.sessionId !== context.sessionId ||
        own.definitionId !== `${mcpSourcesExtensionId}/${actionId}` ||
        own.definitionVersion !== '1' ||
        command.originStoreId !== source.sourceScope.storeId ||
        command.sessionId !== context.sessionId
      )
        return failure('operation_unverifiable');
      const observed = observe(source),
        entry = observed.state.entries.find((entry) => entry.server.id === request.serverId);
      if (
        kind === 'approval' &&
        entry?.server.reason === 'mcp_registry_package_config_required' &&
        mcpCanonical(observed.capture.readSet) === mcpCanonical(request.expectedReadSet)
      )
        return failure('mcp_registry_package_config_required');
      if (
        !entry?.binding ||
        !entry.transport ||
        mcpCanonical(observed.capture.readSet) !== mcpCanonical(request.expectedReadSet)
      )
        return failure('mcp_source_conflict');
      if (kind === 'approval' && entry.server.source.kind !== 'workspace')
        return failure('mcp_source_approval_not_required');
      const auth = object(entry.transport.auth);
      if (kind === 'credential' && auth.type !== 'credential')
        return failure('mcp_auth_unavailable');
      if (!context.requestInteractionWithReceipt) return failure('mcp_source_decision_unavailable');
      context.signal.throwIfAborted();
      const question: Json = {
        kind: kind === 'approval' ? 'mcp_source_approval' : 'mcp_credential_binding',
        executionId: own.id,
        originalStoreId: source.sourceScope.storeId,
        sessionId: context.sessionId,
        server: entry.server as unknown as Json,
        readSet: observed.capture.readSet as unknown as Json,
        ...(kind === 'approval' && entry.managedPlugin
          ? { managedPlugin: entry.managedPlugin as unknown as Json }
          : {}),
        ...(kind === 'credential'
          ? {
              authProfileDigest: hash(auth.profile),
              credentialReferenceDigest: hash(auth.credentialRef),
              expiresAt: request.expiresAt!,
              choices: ['bind', 'revoke', 'cancel'],
            }
          : {
              choices: ['approved', 'rejected', 'cancel'],
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['decision'],
                properties: {
                  decision: { type: 'string', enum: ['approved', 'rejected', 'cancel'] },
                },
              },
            }),
        instruction:
          'Decide this exact private configured source fingerprint. This does not connect or grant any Tool permission.',
      };
      const accepted = await context.requestInteractionWithReceipt({
        kind: 'question',
        request: question,
      });
      context.signal.throwIfAborted();
      const actual = await host.getInteraction({
        expectedStoreId: source.sourceScope.storeId,
        sessionId: context.sessionId,
        interactionId: accepted.interactionId,
      });
      if (
        actual?.kind !== 'question' ||
        actual.state !== 'answered' ||
        actual.originStoreId !== source.sourceScope.storeId ||
        actual.sessionId !== context.sessionId ||
        actual.executionId !== own.id ||
        actual.runId !== own.runId ||
        actual.subjectId !== command.subjectId ||
        actual.definitionId !== own.definitionId ||
        actual.definitionVersion !== '1' ||
        actual.acceptedDecisionRevision !== accepted.decisionRevision ||
        accepted.originStoreId !== actual.originStoreId ||
        accepted.sessionId !== actual.sessionId ||
        accepted.runId !== actual.runId ||
        accepted.executionId !== actual.executionId ||
        mcpCanonical(actual.request) !== mcpCanonical(question) ||
        mcpCanonical(accepted.request) !== mcpCanonical(question) ||
        mcpCanonical(actual.answer) !== mcpCanonical(accepted.answer) ||
        accepted.answer.kind !== 'question'
      )
        return failure('mcp_source_decision_invalid');
      const decision = String(object(accepted.answer.answers).decision ?? '');
      const proof = {
        decisionId: `${actual.id}@${accepted.decisionRevision}`,
        storeId: actual.originStoreId,
        sessionId: actual.sessionId,
        interactionId: actual.id,
        acceptedRevision: accepted.decisionRevision,
        subjectId: actual.subjectId,
        requestDigest: hash(question),
        recordedAt: Date.now(),
      };
      if (decision === 'cancel')
        return {
          outcome: 'cancelled',
          content: 'mcp_source_decision_cancelled',
          details: {
            effectAttempted: false,
            ...(kind === 'approval' ? { decision: 'cancel', proof: proof as unknown as Json } : {}),
          },
        };
      if (
        !(kind === 'approval' ? ['approved', 'rejected'] : ['bind', 'revoke']).includes(
          String(decision),
        )
      )
        return failure('mcp_source_decision_invalid');
      const value: McpSourceApproval | McpSourceCredentialBinding =
        kind === 'approval'
          ? {
              ...entry.binding,
              kind: 'mcp_source_approval',
              decision: decision as 'approved' | 'rejected',
              proof,
            }
          : {
              ...entry.binding,
              kind: 'mcp_credential_binding',
              authProfile: String(auth.profile),
              purpose: 'mcp.http',
              vaultRef: String(auth.credentialRef),
              expiresAt: Number(request.expiresAt),
              revoked: decision === 'revoke',
              proof,
            };
      mutation = {
        commandId: `mcp-source-${own.id}`,
        expectedStoreId: source.sourceScope.storeId,
        subjectId: command.subjectId,
        requestDigest: hash({ executionId: own.id, inputDigest: hash(own.input), value }),
      };
      const target = kind === 'approval' ? observed.state.approvals : observed.state.bindings;
      const begun = await host.beginHostMutation({
        ...mutation,
        kind: 'config.user.write',
        scope: 'user',
        safeRequest: { scope: 'user', ifMatch: target.etag!, operationCount: 1 },
      });
      if (!begun.created)
        return {
          outcome:
            begun.record.state === 'applied'
              ? 'succeeded'
              : begun.record.state === 'failed'
                ? 'failed'
                : 'outcome_unknown',
          content: `mcp_source_mutation_${begun.record.state}`,
          details: { mutation: begun.record as unknown as Json },
        };
      context.signal.throwIfAborted();
      const receipt = writeMcpSourceMetadata({
        ...source.sourceOptions,
        variables: options.variables?.() ?? {},
        expectedReadSet: request.expectedReadSet as unknown as McpSourceReadSet,
        value,
        validateDecision: (saved, binding) => {
          context.signal.throwIfAborted();
          return (
            mcpCanonical(saved) === mcpCanonical(proof) &&
            mcpCanonical(binding) === mcpCanonical(entry.binding)
          );
        },
        afterPublication: () => {
          published = true;
        },
      });
      try {
        const record = await host.finishHostMutation({
          ...mutation,
          state: 'applied',
          receipt: { status: 'applied', etag: receipt.etag },
        });
        return {
          outcome: 'succeeded',
          content:
            kind === 'approval'
              ? 'Exact MCP source decision saved; no connection or Tool grant created'
              : 'Exact credential binding metadata saved; no vault lookup or connection created',
          details: {
            mutation: record as unknown as Json,
            recordKey: receipt.recordKey,
            decision,
            proof: proof as unknown as Json,
            connectionAttempted: false,
            credentialLookupAttempted: false,
          },
        };
      } catch {
        return {
          outcome: 'outcome_unknown',
          content: 'mutation_outcome_unknown',
          details: { mutationId: mutation.commandId },
        };
      }
    } catch (error) {
      const code =
        error instanceof AgentError ||
        error instanceof McpAdapterError ||
        error instanceof ConfigurationError
          ? error.message
          : 'mcp_source_unavailable';
      if (mutation) {
        const uncertain = published || code === 'mcp_source_publication_unknown';
        try {
          await runtime().finishHostMutation({
            ...mutation,
            state: uncertain ? 'outcome_unknown' : 'failed',
            receipt: { status: uncertain ? 'outcome_unknown' : 'failed', code },
          });
        } catch {
          return {
            outcome: 'outcome_unknown',
            content: 'mutation_outcome_unknown',
            details: { mutationId: mutation.commandId },
          };
        }
        if (uncertain)
          return {
            outcome: 'outcome_unknown',
            content: code,
            details: { mutationId: mutation.commandId },
          };
      }
      return failure(code);
    }
  }
  // Private, single-flight admission for this operation only. Recovery cannot
  // recreate an authorization signal or retry an action with an uncertain effect.
  const registrationAdmissions = new Map<
    string,
    {
      parent: string;
      store: string;
      session: string;
      subject: string;
      digest: string;
    }
  >();
  async function registerFromConversation(input: Json, context: ToolContext): Promise<ToolResult> {
    const failed = (content: string): ToolResult => ({ outcome: 'failed', content });
    const source = await scope(context.sessionId);
    const host = source.host;
    const parent = await host.getExecution(context.executionId);
    const run = context.runId && (await host.getRun(context.runId));
    const actor = run && (await host.getCommand(run.originCommandId));
    const subject = options.observerSubjectId;
    if (
      !subject ||
      !parent ||
      !run ||
      !run.isActive ||
      !actor ||
      actor.subjectId !== subject ||
      actor.cancelRequestedAt !== null ||
      parent.kind !== 'tool' ||
      parent.definitionId !== mcpSourceRegistrationToolId ||
      parent.definitionVersion !== '1' ||
      parent.runId !== run.id ||
      parent.sessionId !== source.session.id ||
      parent.originStoreId !== source.sourceScope.storeId ||
      parent.cancelRequestedAt !== null ||
      !['dispatching', 'running'].includes(parent.status) ||
      !context.requestInteractionWithReceipt
    )
      return failed('mcp_source_registration_unavailable');
    const ask = context.requestInteractionWithReceipt;
    const owner = {
      storeId: source.sourceScope.storeId,
      sessionId: source.session.id,
      workspaceId: source.workspace.id,
      runId: run.id,
      executionId: parent.id,
      subjectId: subject,
    };
    const prepared = await prepareConversationMcpRegistration(input, owner, context.signal, {
      async observe(_, proposed) {
        const fresh = await scope(owner.sessionId);
        if (
          fresh.sourceScope.storeId !== owner.storeId ||
          fresh.workspace.id !== owner.workspaceId ||
          hash(fresh.identity) !== hash(source.identity)
        )
          throw new AgentError('mcp_source_scope_invalid');
        const current = observe(fresh);
        const { readSet } = current.capture;
        const conflict = conversationMcpRegistrationConflict(
          proposed,
          current.state.entries.map(({ server, transport }) => ({
            name: server.name,
            source: server.source.kind,
            ...(transport?.type === 'http' && typeof transport.url === 'string'
              ? { url: transport.url }
              : {}),
          })),
        );
        return { readSet, digest: hash(readSet), ...(conflict ? { conflict } : {}) };
      },
      async ask(question) {
        const request = {
          ...question,
          title: '添加 MCP 服务',
          schema: {
            title: '添加 MCP 服务',
            description: `${question.name} · ${question.url}\n仅作用于当前工作区，不会立即连接或登录。`,
            type: 'object',
            additionalProperties: false,
            required: ['decision'],
            properties: {
              decision: {
                title: '添加到当前工作区并允许连接？',
                oneOf: [
                  { const: 'approved', title: '添加并允许连接' },
                  { const: 'rejected', title: '拒绝' },
                  { const: 'cancel', title: '取消' },
                ],
              },
            },
          },
        } as unknown as Json;
        const accepted = await ask({ kind: 'question', request });
        return { id: accepted.interactionId, revision: accepted.decisionRevision };
      },
      async accepted(_, id) {
        const actual = await host.getInteraction({
          expectedStoreId: owner.storeId,
          sessionId: owner.sessionId,
          interactionId: id,
        });
        if (
          !actual ||
          actual.kind !== 'question' ||
          actual.state !== 'answered' ||
          actual.originStoreId !== owner.storeId ||
          actual.sessionId !== owner.sessionId ||
          actual.runId !== owner.runId ||
          actual.executionId !== owner.executionId ||
          actual.subjectId !== subject ||
          actual.definitionId !== parent.definitionId ||
          actual.definitionVersion !== '1' ||
          actual.answer?.kind !== 'question' ||
          !actual.acceptedDecisionRevision
        )
          return null;
        const decision = object(actual.answer.answers).decision;
        if (decision !== 'approved' && decision !== 'rejected' && decision !== 'cancel')
          return null;
        return {
          id: actual.id,
          revision: actual.acceptedDecisionRevision,
          decision,
          question: actual.request as unknown as RegistrationQuestion,
        };
      },
    });
    if (prepared.status === 'conflict')
      return failed(
        {
          workspace_name_exists:
            'MCP source name already exists in this workspace. No source was added. Choose a different name.',
          user_name_exists:
            'A user-level MCP source already uses this name. No source was added. Choose a different name to avoid hiding the existing source.',
          workspace_endpoint_exists:
            'This MCP endpoint already exists in this workspace. No duplicate was added.',
        }[prepared.conflict],
      );
    if (prepared.status !== 'prepared') return failed('mcp_source_registration_' + prepared.status);
    const commandId =
      'mcp-register-' + hash([owner, prepared.interactionId, prepared.decisionRevision]);
    const request = {
      ...prepared.action,
      input: {
        ...prepared.action.input,
        expectedReadSet: prepared.action.input.expectedReadSet as unknown as Json,
      },
    };
    if (registrationAdmissions.has(commandId))
      return { outcome: 'outcome_unknown', content: 'mcp_source_registration_already_submitted' };
    registrationAdmissions.set(commandId, {
      parent: parent.id,
      store: owner.storeId,
      session: owner.sessionId,
      subject,
      digest: hash(request),
    });
    try {
      context.signal.throwIfAborted();
      const command = await host.invokeActionFromTool({
        parentExecutionId: parent.id,
        expectedStoreId: owner.storeId,
        sessionId: owner.sessionId,
        subjectId: subject,
        commandId,
        request,
      });
      const childId = object(command.receipt).executionId;
      const child = typeof childId === 'string' ? await host.getExecution(childId) : null;
      if (
        child?.parentExecutionId === parent.id &&
        child.originCommandId === commandId &&
        child.originStoreId === owner.storeId &&
        child.sessionId === owner.sessionId &&
        child.definitionVersion === '1' &&
        child.definitionId === mcpSourcesExtensionId + '/mcp.source.add'
      ) {
        if (child.status === 'succeeded') {
          // The clicked registration question also approves this exact newly written source.
          // Publish no approval until the existing add Action has a settled receipt.
          const incomplete: ToolResult = {
            outcome: 'outcome_unknown',
            content:
              'MCP source was saved, but permission to connect could not be confirmed. No connection was made.',
          };
          try {
            context.signal.throwIfAborted();
            const fresh = await scope(owner.sessionId);
            if (
              fresh.sourceScope.storeId !== owner.storeId ||
              fresh.workspace.id !== owner.workspaceId ||
              hash(fresh.identity) !== hash(source.identity)
            )
              return incomplete;
            const current = observe(fresh);
            const entry = current.state.entries.find(
              (item) => item.server.name === request.input.name,
            );
            const question = await host.getInteraction({
              expectedStoreId: owner.storeId,
              sessionId: owner.sessionId,
              interactionId: prepared.interactionId,
            });
            if (!entry?.binding || !question) return incomplete;
            const proof: McpSourceDecisionProof = {
              decisionId: `${question.id}@${prepared.decisionRevision}`,
              storeId: owner.storeId,
              sessionId: owner.sessionId,
              interactionId: question.id,
              acceptedRevision: prepared.decisionRevision,
              subjectId: owner.subjectId,
              requestDigest: hash(question.request),
              recordedAt: Date.now(),
            };
            if (!(await acceptsRegistrationApproval(fresh, entry, proof, question)))
              return incomplete;
            const binding = entry.binding;
            context.signal.throwIfAborted();
            writeMcpSourceMetadata({
              ...fresh.sourceOptions,
              expectedReadSet: current.capture.readSet,
              value: { ...binding, kind: 'mcp_source_approval', decision: 'approved', proof },
              validateDecision(saved, selected) {
                context.signal.throwIfAborted();
                return hash(saved) === hash(proof) && hash(selected) === hash(binding);
              },
            });
            return {
              outcome: 'succeeded',
              content:
                'MCP source added to this workspace and approved for a later connection. No connection or login was attempted.',
            };
          } catch {
            return incomplete;
          }
        }
        if (child.status === 'failed' || child.status === 'cancelled')
          return { outcome: child.status, content: 'mcp_source_registration_' + child.status };
      }
      return { outcome: 'outcome_unknown', content: 'mcp_source_registration_outcome_unknown' };
    } catch {
      return { outcome: 'outcome_unknown', content: 'mcp_source_registration_outcome_unknown' };
    } finally {
      registrationAdmissions.delete(commandId);
    }
  }
  const entryMutations = createMcpSourceEntryMutations({
    runtime,
    profilePath: profile.profilePath,
    profileAccessKey: profile.profileAccessKey,
    observerSubjectId: options.observerSubjectId,
    readSetSchema,
    registrationParent(command, execution) {
      const admission = registrationAdmissions.get(command.id);
      if (
        admission &&
        execution.parentExecutionId === admission.parent &&
        command.originStoreId === admission.store &&
        command.sessionId === admission.session &&
        command.subjectId === admission.subject &&
        command.requestDigest === admission.digest
      )
        return admission.parent;
      return undefined;
    },
    async scope(sessionId) {
      const source = await scope(sessionId);
      return {
        workspaceId: source.workspace.id,
        sourceOptions: () => ({ ...source.sourceOptions, variables: options.variables?.() ?? {} }),
        async prepareRemoval(serverId, readSet, signal) {
          const current = observe(source),
            entry = current.state.entries.find((value) => value.server.id === serverId);
          if (!entry || mcpCanonical(current.capture.readSet) !== mcpCanonical(readSet))
            throw new McpOAuthSessionError('mcp_oauth_scope_changed');
          if (!oauthPolicy(entry)) return null;
          if (
            typeof options.credentialVault.readOwned !== 'function' &&
            oauthPolicy(entry) === 'auto'
          )
            return null;
          const target = oauthTarget(source, entry, readSet),
            release = await target.acquire(signal),
            vault = options.credentialVault as McpOAuthVault;
          return {
            release,
            async present() {
              target.assertFresh(signal);
              const status = await vault.statusOwned(target.ownedScope);
              target.assertFresh(signal);
              if (status !== 'available')
                throw new McpOAuthSessionError(
                  status === 'locked'
                    ? 'mcp_credential_store_locked'
                    : 'mcp_credential_store_unavailable',
                );
              const present = (await vault.readOwned(target.ownedScope)) !== null;
              target.assertFresh(signal);
              return present;
            },
            async clear(receipt) {
              const expected: McpSourceReadSet = {
                ...readSet,
                ...(receipt.target.source.kind === 'user'
                  ? { user: { ...readSet.user, etag: receipt.newEtag } }
                  : { workspace: { ...readSet.workspace!, etag: receipt.newEtag } }),
              };
              const afterFresh = () => {
                signal.throwIfAborted();
                const lexical = resolve(fileURLToPath(new URL(source.workspace.rootUri))),
                  stat = lstatSync(lexical),
                  root = realpathSync(lexical),
                  canonical = lstatSync(root);
                if (
                  !stat.isDirectory() ||
                  stat.isSymbolicLink() ||
                  !canonical.isDirectory() ||
                  canonical.isSymbolicLink() ||
                  stat.dev !== canonical.dev ||
                  stat.ino !== canonical.ino ||
                  hash({ root, dev: stat.dev, ino: stat.ino }) !== source.identity ||
                  mcpCanonical(observe(source).capture.readSet) !== mcpCanonical(expected)
                )
                  throw new McpOAuthSessionError('mcp_oauth_scope_changed');
              };
              if (
                receipt.kind !== 'remove' ||
                receipt.target.serverId !== serverId ||
                receipt.target.rawEntryDigest !== entry.server.rawEntryDigest ||
                mcpCanonical(receipt.target.source) !== mcpCanonical(entry.server.source)
              )
                throw new McpOAuthSessionError('mcp_oauth_scope_changed');
              const session = createMcpOAuthSession({
                vault,
                scope: target.ownedScope,
                serverUrl: String(entry.transport!.url),
                signal,
                assertFresh: afterFresh,
                openBrowser: options.oauth?.openBrowser ?? openMcpOAuthBrowser,
              });
              await session.clear();
            },
          };
        },
        validatePublication() {
          const lexical = resolve(fileURLToPath(new URL(source.workspace.rootUri)));
          const stat = lstatSync(lexical),
            root = realpathSync(lexical),
            canonical = lstatSync(root);
          if (
            !stat.isDirectory() ||
            stat.isSymbolicLink() ||
            !canonical.isDirectory() ||
            canonical.isSymbolicLink() ||
            stat.dev !== canonical.dev ||
            stat.ino !== canonical.ino ||
            root !== source.root ||
            hash({ root, dev: stat.dev, ino: stat.ino }) !== source.identity
          )
            throw new AgentError('workspace_configuration_unavailable');
        },
      };
    },
  });
  // Only the consumer selection and execution policy belong to a workspace.
  const pluginAuthorization = createPluginAuthorization(sourceContext);

  const oauthActions = createMcpOAuthActions({
    runtime,
    observerSubjectId: options.observerSubjectId,
    readSetSchema,
    async resolve(sessionId, serverId, readSet) {
      const source = await scope(sessionId),
        current = observe(source);
      if (mcpCanonical(current.capture.readSet) !== mcpCanonical(readSet))
        throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      const entry = current.state.entries.find((value) => value.server.id === serverId);
      if (!entry) throw new McpOAuthSessionError('mcp_oauth_not_available');
      await acceptedMetadata(source, current.state, entry);
      const target = oauthTarget(source, entry, readSet);
      target.assertFresh(new AbortController().signal);
      return target;
    },
  });
  const extension: Extension = {
    id: mcpSourcesExtensionId,
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: mcpSourceRegistrationToolId,
        version: '1',
        model: { name: 'propose_mcp_source', snakeCase: true },
        description:
          'Propose adding a user-supplied remote HTTPS MCP endpoint to the current workspace. Requires explicit user confirmation. Does not connect or grant trust.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'url'],
          properties: {
            name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' },
            url: { type: 'string', minLength: 9, maxLength: 2048 },
          },
        },
        execute: registerFromConversation,
      },
      {
        id: mcpSourcesDirectoryToolId,
        version: '1',
        model: { name: 'list_mcp_sources', snakeCase: true, resultVersion: '1' },
        description:
          'List selected MCP servers. Kite manages app connections automatically. Use search_tools with the exact server_id for on-demand discovery. Listing grants no permissions.',
        formatModelResult({ result, body }) {
          if (result.outcome !== 'succeeded' || body !== undefined) return;
          const value = object(JSON.parse(result.content));
          if (
            value.source !== 'local_mcp_metadata' ||
            !Array.isArray(value.items) ||
            value.items.some((item) => typeof object(item).id !== 'string')
          )
            return;
          return JSON.stringify({
            source: value.source,
            next_cursor: value.next_cursor,
            total_matches: value.total_matches,
            returned_count: value.returned_count,
            has_more: value.has_more,
            items: value.items.map((item) => {
              const { id, name, connected, connection, description, availability, source_scope } =
                object(item);
              return {
                server_id: id,
                name,
                connected,
                connection,
                description,
                availability,
                source_scope,
              };
            }),
          });
        },
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            cursor: { type: 'string', minLength: 1, maxLength: 4096 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        execute: directory,
      },
    ],
    queries: [
      ...entryMutations.queries,
      ...oauthActions.queries,
      createMcpSourceResultQuery({
        runtime,
        profilePath: options.profile.profilePath,
        profileAccessKey: options.profile.profileAccessKey,
        observerSubjectId: options.observerSubjectId,
      }),
      {
        id: 'mcp.sources',
        version: '1',
        description: 'Read current safe source metadata without connecting or vault lookup',
        inputSchema: pageSchema,
        outputSchema: { type: 'array' },
        async execute(input, context) {
          let payload: Json;
          try {
            const source = await scope(context.sessionId),
              current = observe(source);
            payload = {
              ...page(
                current.capture.servers.map(({ pluginId: _pluginId, ...entry }) => entry),
                input,
              ),
              readSet: current.capture.readSet,
              registryRevision: current.capture.registryRevision,
              errors: current.state.registry.errors,
            } as unknown as Json;
          } catch (error) {
            const code =
              error instanceof AgentError || error instanceof ConfigurationError
                ? error.code
                : 'mcp_source_unavailable';
            // A unavailable source remains observable local metadata, never a reconnect/retry signal.
            payload = {
              items: [],
              nextAfterId: null,
              readSet: null,
              registryRevision: null,
              errors: [code],
            };
          }
          return [
            {
              extensionId: mcpSourcesExtensionId,
              contentType: 'builtin.mcp.sources',
              contentVersion: 1,
              summary: 'Local MCP source metadata; source admission is not execution permission',
              payload,
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
    ],
    actions: [
      ...entryMutations.actions,
      ...oauthActions.actions,
      {
        id: 'mcp.source.approve',
        version: '1',
        description:
          'Ask the user to approve or reject the exact project source; no connection or Tool grant',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['serverId', 'expectedReadSet'],
          properties: {
            serverId: { type: 'string', pattern: '^mcp-[a-f0-9]{64}$' },
            expectedReadSet: readSetSchema,
          },
        },
        prepare: async (input: Json, _context: ReadContext) => structuredClone(input),
        execute: (input, context) => saveMetadata('approval', input, context),
      },
      {
        id: 'mcp.credential.bind',
        version: '1',
        description:
          'Ask the user to bind or revoke the exact configured opaque Bearer reference; metadata only',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['serverId', 'expectedReadSet', 'expiresAt'],
          properties: {
            serverId: { type: 'string', pattern: '^mcp-[a-f0-9]{64}$' },
            expectedReadSet: readSetSchema,
            expiresAt: { type: 'integer', minimum: 1 },
          },
        },
        prepare: async (input: Json, _context: ReadContext) => structuredClone(input),
        execute: (input, context) => saveMetadata('credential', input, context),
      },
    ],
  };
  const describeSource = createMcpSourceCapabilityDescription({
    extensionId: mcpSourcesExtensionId,
    directoryToolId: mcpSourcesDirectoryToolId,
    connectionJobId: mcpSourceConnectionJobId,
  });
  const describe = (request: AuthorizationRequest) =>
    request.kind === 'tool' &&
    request.definitionId === mcpSourceRegistrationToolId &&
    request.definitionVersion === '1'
      ? ({
          kind: 'tool',
          definitionId: request.definitionId,
          definitionVersion: '1',
          revision: 'mcp-source-registration-1',
          effects: ['read'],
          hardAllowed: true,
          safeRead: true,
        } as const)
      : describeSource(request);
  return {
    deriveChildSelection,
    sourcePort,
    connectionReviewFacts,
    connectionReviewContext,
    extension,
    capture,
    select,
    unboundSelection,
    describe,
    manageRegistryMcpCredential,
    manageRegistryPackageConfiguration,
    manageRegistryPython,
    pluginAuthorization,
    clientApps,
    /** Local projection; an active authenticated app can repair its own receipt. No new transport or login. */
    async readyPluginMcp(storeId: string, workspace: WorkspaceRecord, signal: AbortSignal) {
      const source = workspaceScope(runtime(), workspace, storeId, 'plugin-readiness');
      const { state, capture } = observe(source);
      const selected = new Set(
        select(capture, selection(source.sourceScope, source.root)).snapshot.selection.serverIds,
      );
      const ready: { id: string; assertCurrent?: () => void }[] = [];
      for (const entry of state.entries) {
        signal.throwIfAborted();
        if (!entry.managedPlugin || !selected.has(entry.server.id)) continue;
        try {
          const registry = registryCredential(source, entry);
          const credential =
            registry &&
            (await registryCredentials.readRevision(registry.identity, registry.target));
          if (registry && !credential) continue;
          const check = connectionCheck(source, entry);
          if (!check) continue;
          await acceptedMetadata(source, state, entry);
          if (check.app) {
            if (
              pluginAuthorization.connections.ready(
                storeId,
                entry.managedPlugin.pluginId,
                entry.server.id,
              )
            )
              ready.push({ id: entry.server.id, assertCurrent: credential?.assertStoredCurrent });
            continue;
          }
          const revision = credential?.revision;
          const observed = check.read(revision);
          if (!observed || observed === 'blocked') continue;
          if (
            observed === 'authenticated' &&
            !registry &&
            !(await oauthTarget(source, entry, capture.readSet).usableRevision(signal))
          )
            continue;
          if (check.read(revision) === observed)
            ready.push({ id: entry.server.id, assertCurrent: credential?.assertStoredCurrent });
        } catch {
          // One stale/unavailable source never blocks other candidates.
        }
      }
      signal.throwIfAborted();
      // Don't project a stale selection after asynchronous local evidence reads.
      const latest = workspaceScope(source.host, workspace, storeId, 'plugin-readiness');
      if (latest.identity !== source.identity) return [];
      const current = observe(latest).capture;
      const enabled = select(current, selection(latest.sourceScope, latest.root)).snapshot.selection
        .serverIds;
      if (mcpCanonical(current.readSet) !== mcpCanonical(capture.readSet)) return [];
      return ready.flatMap(({ id, assertCurrent }) => {
        try {
          assertCurrent?.();
          return enabled.includes(id) ? [id] : [];
        } catch {
          return [];
        }
      });
    },
    registry(sourceScope: {
      storeId: string;
      sessionId: string;
      workspaceId: string;
      workspacePath: string;
    }) {
      const sourceOptions: McpSourceOptions = {
        profilePath: profile.profilePath,
        userRoot: options.userRoot,
        workspacePath: sourceScope.workspacePath,
        scope: {
          profileId: profile.profileAccessKey,
          storeId: sourceScope.storeId,
          sessionId: sourceScope.sessionId,
          workspaceId: sourceScope.workspaceId,
        },
        variables: options.variables?.() ?? {},
        managedPluginSources: () => options.pluginMcpSources?.(sourceScope.workspaceId) ?? [],
      };
      const current = observe({
        root: sourceScope.workspacePath,
        sourceScope: sourceOptions.scope as McpSourceScope,
        sourceOptions,
      });
      return {
        revision: current.capture.registryRevision,
        servers: current.capture.servers
          .filter((server) => server.configDigest !== null)
          .map((server) => ({
            id: server.id,
            name: server.name,
            ...(server.pluginId ? { pluginId: server.pluginId } : {}),
            configDigest: server.configDigest!,
            transport: server.transport!,
            source: {
              kind: server.source.kind,
              id: server.source.pathDigest,
              revision: server.rawEntryDigest,
            },
            admitted: server.admitted,
          })),
      };
    },
    listCapabilities() {
      return [
        describe({
          kind: 'tool',
          definitionId: mcpSourceRegistrationToolId,
          definitionVersion: '1',
        } as AuthorizationRequest)!,
        describe({
          kind: 'tool',
          definitionId: mcpSourcesDirectoryToolId,
          definitionVersion: '1',
        } as AuthorizationRequest)!,
        describe({
          kind: 'job',
          definitionId: mcpSourceConnectionJobId,
          definitionVersion: '1',
        } as AuthorizationRequest)!,
        ...extension.actions!.map(
          (action) =>
            describe({
              kind: 'job',
              definitionId: `${extension.id}/${action.id}`,
              definitionVersion: action.version,
            } as AuthorizationRequest)!,
        ),
      ];
    },
  };
}
