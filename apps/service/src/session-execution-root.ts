import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { Json, ToolContext, ToolResult } from '@kite-ai/agent/extensions';
import { dispatchScopeLeaves } from '@kite-ai/agent/permissions';
import { inspectWorktreeExecutionRoot } from '@kite-ai/agent/shell';
import type { SessionExecutionRoot } from '@kite-ai/agent/storage';
import { decisionExecution, decisionRoot } from './permission-observation';
import { planningSnapshotDigest } from './planning-configuration';

const object = (value: unknown): Record<string, Json> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : null;

export function isUnavailableExecutionRoot(error: unknown) {
  return (
    ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(
      (error as NodeJS.ErrnoException | null)?.code ?? '',
    ) ||
    (error instanceof AgentError &&
      error.code === 'execution_root_changed' &&
      error.cause instanceof AgentError &&
      ['execution_root_not_directory', 'execution_root_replaced'].includes(error.cause.code))
  );
}

export async function inspectExecutionRoot(uri: string) {
  const url = new URL(uri);
  if (
    url.protocol !== 'file:' ||
    url.search ||
    url.hash ||
    (url.hostname && url.hostname !== 'localhost')
  )
    throw new AgentError('execution_root_unavailable');
  const lexical = fileURLToPath(url);
  const before = await lstat(lexical, { bigint: true });
  // A file or link replacing a checkout cannot become its execution root.
  if (!before.isDirectory() || before.isSymbolicLink())
    throw new AgentError('execution_root_changed', undefined, false, {
      cause: new AgentError('execution_root_not_directory'),
    });
  const root = await realpath(lexical);
  const after = await lstat(root, { bigint: true });
  if (
    !after.isDirectory() ||
    after.isSymbolicLink() ||
    before.dev !== after.dev ||
    before.ino !== after.ino
  )
    throw new AgentError('execution_root_changed');
  return {
    root,
    rootUri: pathToFileURL(root).href,
    identity: { dev: String(after.dev), ino: String(after.ino) },
  };
}

export async function executionRootUnavailable(
  runtime: AgentRuntime,
  sessionId: string,
  workspaceRootUri: string,
): Promise<boolean> {
  return (
    (await workspaceExecutionContext(runtime, workspaceRootUri, { sessionId })).state !==
    'available'
  );
}

// The original project remains the trust anchor. Only an explicit exit
// may use it when the active checkout is no longer available.
export async function workspaceExecutionContext(
  runtime: AgentRuntime,
  projectUri: string,
  input: Parameters<typeof selectedExecutionRoot>[1],
  allowUnavailable = true,
) {
  const projectRoot = fileURLToPath(projectUri);
  try {
    const active = await resolveSessionExecutionRoot(runtime, input);
    if (active.binding.effectiveRootUri !== projectUri) await inspectExecutionRoot(projectUri);
    return { state: 'available', projectRoot, active } as const;
  } catch (error) {
    if (!allowUnavailable || !isUnavailableExecutionRoot(error)) throw error;
    const current = await runtime.getSessionExecutionRoot({ sessionId: input.sessionId });
    const canExit =
      current.identity !== null &&
      current.effectiveRootUri !== projectUri &&
      !!(await inspectExecutionRoot(projectUri).catch(() => undefined));
    return {
      state: canExit ? 'checkout_unavailable' : 'project_unavailable',
      projectRoot,
    } as const;
  }
}

/** Session selection and physical identity are one observation, never two independent path reads. */
async function selectedExecutionRoot(
  runtime: AgentRuntime,
  input: {
    sessionId: string;
    executionId?: string;
    epoch?: string;
    requireCurrent?: boolean;
  },
) {
  const current = await runtime.getSessionExecutionRoot({ sessionId: input.sessionId });
  let selected =
    input.epoch === undefined || input.epoch === current.epoch
      ? current
      : await runtime.getSessionExecutionRoot({ sessionId: input.sessionId, epoch: input.epoch });
  let sealedIdentity: Record<string, Json> | null = null;
  if (input.executionId) {
    const execution = await decisionExecution(runtime, input.executionId);
    if (!execution || execution.sessionId !== input.sessionId)
      throw new AgentError('execution_root_scope_mismatch');
    const root = object(object(execution.decisionSource)?.executionRoot);
    if (root) {
      if (
        root.sessionId !== input.sessionId ||
        root.workspaceId !== current.workspaceId ||
        typeof root.epoch !== 'string' ||
        typeof root.effectiveRootUri !== 'string'
      )
        throw new AgentError('execution_root_scope_mismatch');
      sealedIdentity = object(root.identity);
      if (selected.epoch !== root.epoch)
        selected =
          root.epoch === current.epoch
            ? current
            : await runtime.getSessionExecutionRoot({
                sessionId: input.sessionId,
                epoch: root.epoch,
              });
      if (selected.effectiveRootUri !== root.effectiveRootUri)
        throw new AgentError('execution_root_changed');
    }
  }
  if (input.requireCurrent !== false && selected.epoch !== current.epoch)
    throw new AgentError('execution_root_changed');
  return { selected, current, sealedIdentity };
}

export function resolveDecisionRoot(
  runtime: AgentRuntime,
  request: { sessionId: string; executionId: string },
) {
  const scope = decisionRoot.getStore();
  const { sessionId, executionId } = request;
  if (
    !scope ||
    scope.runtime !== runtime ||
    scope.sessionId !== sessionId ||
    scope.executionId !== executionId
  )
    return resolveSessionExecutionRoot(runtime, { sessionId, executionId });
  scope.value ??= resolveSessionExecutionRoot(runtime, { sessionId, executionId });
  return scope.value;
}

export async function resolveSessionExecutionRoot(
  runtime: AgentRuntime,
  input: Parameters<typeof selectedExecutionRoot>[1],
) {
  const { selected, current, sealedIdentity } = await selectedExecutionRoot(runtime, input);
  const physical = await inspectExecutionRoot(selected.effectiveRootUri);
  if (
    selected.identity &&
    (selected.identity.dev !== physical.identity.dev ||
      selected.identity.ino !== physical.identity.ino)
  )
    throw new AgentError('execution_root_changed', undefined, false, {
      cause: new AgentError('execution_root_replaced'),
    });
  if (
    sealedIdentity &&
    (sealedIdentity.dev !== physical.identity.dev || sealedIdentity.ino !== physical.identity.ino)
  )
    throw new AgentError('execution_root_changed');
  if (input.requireCurrent !== false) {
    const latest = await runtime.getSessionExecutionRoot({ sessionId: input.sessionId });
    if (latest.epoch !== current.epoch) throw new AgentError('execution_root_changed');
  }
  const binding: SessionExecutionRoot = { ...selected, identity: physical.identity };
  const revision = createHash('sha256')
    .update(
      JSON.stringify({
        sessionId: binding.sessionId,
        workspaceId: binding.workspaceId,
        epoch: binding.epoch,
        root: physical.root,
        identity: physical.identity,
      }),
    )
    .digest('hex');
  return { binding, root: physical.root, revision };
}

export async function inspectWorktreeRootSelection(
  runtime: AgentRuntime,
  request: { action: 'use'; path: string } | { action: 'exit' },
  scope: { sessionId: string; executionId: string },
  sourceCwd: string,
) {
  try {
    // Exit commits a selection only. Never open a stale source just to leave it.
    if (request.action === 'exit') {
      const { selected } = await selectedExecutionRoot(runtime, scope);
      const workspace = await runtime.getWorkspace(selected.workspaceId);
      if (!workspace) throw new AgentError('workspace_not_found');
      const original = await inspectExecutionRoot(workspace.rootUri);
      const source = selected.identity
        ? selected
        : (await resolveSessionExecutionRoot(runtime, scope)).binding;
      if (sourceCwd !== fileURLToPath(source.effectiveRootUri) && sourceCwd !== original.root)
        throw new AgentError('execution_root_changed');
      return { source, target: { ...original, rootUri: workspace.rootUri } };
    }
    const selected = await resolveSessionExecutionRoot(runtime, scope);
    const verified = inspectWorktreeExecutionRoot(sourceCwd, request.path, selected.root);
    const target = {
      root: verified.path,
      rootUri: pathToFileURL(verified.path).href,
      identity: verified.identity,
    };
    return {
      source: selected.binding,
      target,
      checkoutBirthtime: verified.checkoutBirthtime,
      repositoryRevision: verified.repositoryRevision,
    };
  } catch (error) {
    const errno = (error as NodeJS.ErrnoException | undefined)?.code;
    if (errno === 'ENOENT' || errno === 'ENOTDIR') throw new AgentError('execution_root_changed');
    if (errno === 'EACCES' || errno === 'EPERM') throw new AgentError('git_permission_denied');
    throw error;
  }
}

/** Optional exit receipt evidence. An absent or stale checkout never blocks exit. */
export async function previousWorktreePath(
  runtime: AgentRuntime,
  context: Pick<ToolContext, 'sessionId' | 'executionId'>,
  sourceCwd: string,
): Promise<string | undefined> {
  const { source, target } = await inspectWorktreeRootSelection(
    runtime,
    { action: 'exit' },
    context,
    sourceCwd,
  );
  if (!source.identity || source.effectiveRootUri === target.rootUri) return;
  const path = fileURLToPath(source.effectiveRootUri);
  const verified = inspectWorktreeExecutionRoot(target.root, path, target.root);
  if (
    verified.path === target.root ||
    verified.path !== path ||
    verified.identity.dev !== source.identity.dev ||
    verified.identity.ino !== source.identity.ino
  )
    return;
  return verified.path;
}

async function verifiedWorktreeModel(runtime: AgentRuntime, context: ToolContext) {
  const actual = await runtime.getExecution(context.executionId);
  const source = object(actual?.decisionSource);
  if (
    actual?.kind !== 'tool' ||
    actual.definitionId !== 'git.worktree' ||
    actual.definitionVersion !== '1' ||
    actual.sessionId !== context.sessionId ||
    actual.runId !== context.runId ||
    !actual.authorization?.dispatched ||
    source?.kind !== 'model_decision' ||
    typeof source.modelExecutionId !== 'string'
  )
    throw new AgentError('execution_root_source_invalid');
  const command = await runtime.getCommand(actual.originCommandId);
  if (!command || !actual.originStoreId) throw new AgentError('execution_root_source_invalid');
  const snapshot = await runtime.readModelInput({
    expectedStoreId: actual.originStoreId,
    sessionId: actual.sessionId,
    subjectId: command.subjectId,
    executionId: source.modelExecutionId,
    signal: context.signal,
  });
  if (
    snapshot.confirmation !== 'succeeded' ||
    snapshot.runId !== actual.runId ||
    snapshot.originCommandId !== actual.originCommandId
  )
    throw new AgentError('execution_root_source_invalid');
  const definitions = snapshot.request.tools?.filter(
    ({ id, definitionVersion }) => id === 'git_worktree' && definitionVersion === '1',
  );
  const schema = definitions?.length === 1 ? definitions[0]!.inputSchema : undefined;
  const actions = object(object(schema?.properties)?.action)?.enum;
  if (!Array.isArray(actions)) throw new AgentError('execution_root_source_invalid');
  return { actions, source, input: object(actual.input) };
}

export async function legacyWorktreeModel(runtime: AgentRuntime, context: ToolContext) {
  const { actions } = await verifiedWorktreeModel(runtime, context);
  return actions.includes('observe');
}

export async function verifyCreateAutoEnter(runtime: AgentRuntime, context: ToolContext) {
  const { actions, source, input } = await verifiedWorktreeModel(runtime, context);
  if (input?.action !== 'create') throw new AgentError('execution_root_source_invalid');
  // The legacy catalogued action was creation only. Never add a new effect
  // to a Model decision recorded under that earlier schema.
  if (JSON.stringify(actions) !== '["create","exit"]') return false;
  if (source.toolBatchSize !== 1) throw new AgentError('execution_root_batch_invalid');
  return true;
}

export async function prepareWorktreeExecutionRoot(
  runtime: AgentRuntime,
  request:
    | { action: 'use'; path: string }
    | { action: 'exit' }
    | {
        action: 'create';
        path: string;
        checkoutIdentity: { dev: string; ino: string; birthtimeNs: string };
      },
  context: ToolContext,
  sourceCwd: string,
): Promise<Json> {
  const [session, actual, metadata] = await Promise.all([
    runtime.getSession(context.sessionId),
    runtime.getExecution(context.executionId),
    runtime.getMetadata(),
  ]);
  if (
    !session ||
    !actual ||
    actual.sessionId !== session.id ||
    actual.kind !== 'tool' ||
    actual.definitionId !== 'git.worktree' ||
    actual.definitionVersion !== '1' ||
    actual.originStoreId !== metadata.storeId
  )
    throw new AgentError('execution_root_scope_mismatch');
  const ownerSession = await runtime.getSession(session.rootSessionId);
  if (!ownerSession?.ownerInstanceId) throw new AgentError('owner_changed');
  const authorization = context.dispatchAuthorization;
  if (!authorization?.revision) throw new AgentError('execution_root_authorization_unavailable');
  // Match the fresh physical proof against the exact owned dispatch decision.
  if (request.action === 'create' && !(await verifyCreateAutoEnter(runtime, context)))
    throw new AgentError('execution_root_source_invalid');
  const selection = await inspectWorktreeRootSelection(
    runtime,
    request.action === 'create' ? { action: 'use', path: request.path } : request,
    context,
    sourceCwd,
  );
  const expectedDigest =
    request.action === 'create'
      ? undefined
      : planningSnapshotDigest({
          sourceCwd,
          request,
          selection,
        } as unknown as Json);
  if (
    request.action === 'create' &&
    (selection.target.root !== request.path ||
      selection.target.identity.dev !== request.checkoutIdentity.dev ||
      selection.target.identity.ino !== request.checkoutIdentity.ino ||
      selection.checkoutBirthtime !== request.checkoutIdentity.birthtimeNs)
  )
    throw new AgentError('execution_root_changed');
  for (const { namespace, data } of dispatchScopeLeaves(
    authorization.snapshot,
    'execution_root_authorization_unavailable',
  )) {
    const capability = object(data.capability);
    if (
      namespace !== 'builtin.permissions' ||
      capability?.kind !== 'tool' ||
      capability.definitionId !== 'git.worktree' ||
      capability.definitionVersion !== '1' ||
      capability.hardAllowed !== true ||
      (request.action === 'create'
        ? typeof object(capability.worktreeAuthorization)?.configurationIdentity !== 'string'
        : capability.commandDigest !== expectedDigest)
    )
      throw new AgentError('execution_root_changed');
  }
  const { source, target } = selection;
  context.signal.throwIfAborted();
  const result = await runtime.prepareSessionExecutionRoot({
    expectedStoreId: metadata.storeId,
    owner: {
      sessionId: ownerSession.id,
      instanceId: ownerSession.ownerInstanceId,
      generation: ownerSession.ownerGeneration,
    },
    sessionId: session.id,
    executionId: actual.id,
    expectedEpoch: source.epoch,
    action: request.action,
    source: { rootUri: source.effectiveRootUri, identity: source.identity! },
    target: {
      rootUri: target.rootUri,
      identity: target.identity,
      ...(request.action !== 'exit' ? { requestedPath: request.path } : {}),
    },
  });
  context.signal.throwIfAborted();
  return result as unknown as Json;
}

export async function prepareCreatedWorktreeExecutionRoot(
  runtime: AgentRuntime,
  result: ToolResult,
  context: ToolContext,
  sourceCwd: string,
) {
  const details = object(result.details);
  const checkoutIdentity = object(details?.checkoutIdentity);
  if (
    result.outcome !== 'succeeded' ||
    details?.action !== 'create' ||
    details.mutation !== 'completed' ||
    details.cwdChanged !== false ||
    typeof details.path !== 'string' ||
    typeof checkoutIdentity?.dev !== 'string' ||
    typeof checkoutIdentity.ino !== 'string' ||
    typeof checkoutIdentity.birthtimeNs !== 'string'
  )
    throw new AgentError('execution_root_result_invalid');
  return prepareWorktreeExecutionRoot(
    runtime,
    {
      action: 'create',
      path: details.path,
      checkoutIdentity: {
        dev: checkoutIdentity.dev,
        ino: checkoutIdentity.ino,
        birthtimeNs: checkoutIdentity.birthtimeNs,
      },
    },
    context,
    sourceCwd,
  );
}
