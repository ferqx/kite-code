import { fileURLToPath } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { Json, PublicExecution } from '@kite-ai/agent/extensions';
import {
  createShellConfiguration,
  type ShellConfigurationOptions,
} from '@kite-ai/agent/permissions/shell';
import { planningSnapshotDigest } from './planning-configuration';
import {
  inspectWorktreeRootSelection,
  legacyWorktreeModel,
  prepareCreatedWorktreeExecutionRoot,
  prepareWorktreeExecutionRoot,
  previousWorktreePath,
  resolveSessionExecutionRoot,
  verifyCreateAutoEnter,
} from './session-execution-root';

const object = (value: unknown): Record<string, Json> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : null;
const assetIdentity = (value: Json) => {
  const facts = object(value),
    configuration = object(facts?.configuration);
  if (!facts || !configuration) throw new AgentError('worktree_asset_changed');
  // The actual cwd is independently verified from the exact Execution root.
  // All executable assets, host profile and other configuration remain sealed.
  const { sourceCwd: _cwd, identity: _identity, ...stable } = configuration;
  return { ...facts, configuration: stable };
};

type ResolvedRoot = Pick<
  Awaited<ReturnType<typeof resolveSessionExecutionRoot>>,
  'root' | 'binding'
>;

export function childUsesSameCheckout(parent: ResolvedRoot | undefined, child: ResolvedRoot) {
  return Boolean(
    parent?.binding.identity &&
      child.binding.sessionId !== parent.binding.sessionId &&
      child.root === parent.root &&
      child.binding.workspaceId === parent.binding.workspaceId &&
      child.binding.identity?.dev === parent.binding.identity.dev &&
      child.binding.identity?.ino === parent.binding.identity.ino,
  );
}

// Older records include a Git tree digest. Preserve it as historical data only.
export function shellSnapshotForHistory(current: Json, saved?: Json): Json {
  const oldDigest = object(object(saved)?.assets)?.windowsNativeUserProcess;
  const shell = object(current);
  const assets = object(shell?.assets);
  if (typeof oldDigest !== 'string' || !assets) return current;
  return { ...shell, assets: { ...assets, windowsNativeUserProcess: oldDigest } };
}

// A new child turn uses its own current checkout. Compare installation
// and policy facts separately from the independently verified directory.
export function shellAssetIdentity(snapshot: Json) {
  const shell = object(snapshot);
  if (!shell) return snapshot;
  const { cwd: _cwd, ...stable } = shell;
  const assets = object(stable.assets);
  if (assets?.gitWorktree)
    return { ...stable, assets: { ...assets, gitWorktree: assetIdentity(assets.gitWorktree) } };
  return stable;
}

/** Dynamic Planning evidence for this exact mixed-action tool; never a static whitelist. */
export async function readOnlyWorktreeBoundary(
  runtime: AgentRuntime | undefined,
  shellForSession: (rootSessionId: string) => Promise<ShellConfigurationOptions | undefined>,
  boundary: Readonly<PublicExecution>,
  input: Json,
): Promise<boolean> {
  if (!runtime) return false;
  try {
    const execution = await runtime.getExecution(boundary.id);
    if (
      !execution ||
      execution.sessionId !== boundary.sessionId ||
      execution.originStoreId !== boundary.originStoreId ||
      execution.definitionVersion !== '1'
    )
      return false;
    const tool =
      execution.kind === 'tool'
        ? execution
        : execution.parentExecutionId
          ? await runtime.getExecution(execution.parentExecutionId)
          : null;
    if (
      tool?.kind !== 'tool' ||
      tool.definitionId !== 'git.worktree' ||
      tool.definitionVersion !== '1' ||
      tool.sessionId !== execution.sessionId ||
      tool.originStoreId !== execution.originStoreId ||
      !tool.runId
    )
      return false;
    const [run, session, metadata] = await Promise.all([
      runtime.getRun(tool.runId),
      runtime.getSession(tool.sessionId),
      runtime.getMetadata(),
    ]);
    if (
      !run ||
      !session ||
      run.sessionId !== tool.sessionId ||
      run.originStoreId !== metadata.storeId ||
      tool.originStoreId !== metadata.storeId
    )
      return false;
    const registration = object(run.configuration);
    if (
      !Array.isArray(registration?.extensions) ||
      !registration.extensions.some((entry) => {
        const value = object(entry);
        return value?.id === 'builtin.shell' && value.version === '1';
      }) ||
      !Array.isArray(registration.tools) ||
      !registration.tools.some((entry) => {
        const value = object(entry);
        return (
          value?.extensionId === 'builtin.shell' &&
          value.id === 'git.worktree' &&
          value.version === '1'
        );
      })
    )
      return false;
    let snapshot = object(registration.snapshot);
    if (typeof snapshot?.roleId === 'string' && typeof snapshot.roleVersion === 'string')
      snapshot = object(snapshot.configuration);
    const savedShell = object(snapshot?.shell),
      savedAssets = object(savedShell?.assets);
    const workspace = await runtime.getWorkspace(session.workspaceId);
    if (!workspace || !savedAssets?.gitWorktree) return false;
    const options = await shellForSession(session.rootSessionId);
    if (!options) return false;
    const executionRoot = await resolveSessionExecutionRoot(runtime, {
      sessionId: tool.sessionId,
      executionId: tool.id,
    });
    const shell = await createShellConfiguration({
      workspaceRoot: executionRoot.root,
      toolIds: ['git.worktree'],
      options,
    });
    const current = object(shell.snapshot),
      assets = object(current?.assets);
    if (
      !assets?.gitWorktree ||
      planningSnapshotDigest(assetIdentity(assets.gitWorktree)) !==
        planningSnapshotDigest(assetIdentity(savedAssets.gitWorktree))
    )
      return false;
    // A canonical list Job must still originate from the exact list Tool.
    const parentCall = shell.worktreeRequest({
      kind: 'tool',
      definitionId: tool.definitionId,
      definitionVersion: tool.definitionVersion,
      executionId: tool.id,
      sessionId: tool.sessionId,
      runId: tool.runId,
      input: tool.input,
      signal: new AbortController().signal,
    });
    if (parentCall?.action !== 'list') return false;
    const request = {
      kind: execution.kind,
      definitionId: execution.definitionId,
      definitionVersion: execution.definitionVersion,
      executionId: execution.id,
      sessionId: execution.sessionId,
      runId: execution.runId,
      input,
      signal: new AbortController().signal,
    };
    const call = shell.worktreeRequest(request);
    return call?.action === 'list' && (await shell.describeRequest(request))?.safeRead === true;
  } catch {
    return false;
  }
}

/** Reads existing authority only. No worktree inventory or occupation lease is created. */
export function createWorktreeHost(
  readRuntime: () => AgentRuntime | undefined,
  startupReservation?: { sessionId: string; targetUri: string },
) {
  return {
    async ownsCheckout(
      sessionId: string,
      path: string,
      identity: { dev: string; ino: string; birthtimeNs?: string },
      managedOnly: boolean,
    ) {
      return (
        (await readRuntime()?.hasWorktreeCreation({ sessionId, path, identity, managedOnly })) ??
        false
      );
    },
    async priorCreate(id: string, scope: { sessionId: string; runId: string | null }, cwd: string) {
      const row = await readRuntime()?.getExecution(id);
      if (
        row?.kind !== 'tool' ||
        row.definitionId !== 'git.worktree' ||
        row.sessionId !== scope.sessionId ||
        row.runId !== scope.runId
      )
        return;
      const root = object(object(row.decisionSource)?.executionRoot);
      if (
        typeof root?.effectiveRootUri !== 'string' ||
        fileURLToPath(root.effectiveRootUri) !== cwd
      )
        return;
      return row.input;
    },
    async createOwner(scope: { sessionId: string; executionId: string }) {
      const runtime = readRuntime();
      if (!runtime) return;
      const job = await runtime.getExecution(scope.executionId);
      if (
        !job?.parentExecutionId ||
        job.kind !== 'job' ||
        job.definitionId !== 'shell.command' ||
        job.definitionVersion !== '1' ||
        job.sessionId !== scope.sessionId ||
        !job.authorization?.dispatched ||
        !job.cancelWithParent ||
        job.cancelRequestedAt !== null
      )
        return;
      const parent = await runtime.getExecution(job.parentExecutionId);
      if (
        parent?.kind !== 'tool' ||
        parent.definitionId !== 'git.worktree' ||
        parent.definitionVersion !== '1' ||
        parent.sessionId !== job.sessionId ||
        parent.originStoreId !== job.originStoreId ||
        parent.rootWorkCommandId !== job.rootWorkCommandId ||
        !parent.authorization?.dispatched ||
        parent.cancelRequestedAt !== null ||
        !['dispatching', 'running'].includes(parent.status)
      )
        return;
      return { id: parent.id, input: parent.input };
    },
    async describeExecutionRoot(
      request: { action: 'use'; path: string } | { action: 'exit' },
      scope: { sessionId: string; executionId: string },
      sourceCwd: string,
    ) {
      const runtime = readRuntime();
      if (!runtime) throw new AgentError('execution_root_unavailable');
      return (await inspectWorktreeRootSelection(
        runtime,
        request,
        scope,
        sourceCwd,
      )) as unknown as Json;
    },
    async prepareExecutionRoot(
      request: { action: 'use'; path: string } | { action: 'exit' },
      context: import('@kite-ai/agent/extensions').ToolContext,
      sourceCwd: string,
    ) {
      const runtime = readRuntime();
      if (!runtime) throw new AgentError('execution_root_unavailable');
      return await prepareWorktreeExecutionRoot(runtime, request, context, sourceCwd);
    },
    async previousWorktreePath(
      context: import('@kite-ai/agent/extensions').ToolContext,
      sourceCwd: string,
    ) {
      const runtime = readRuntime();
      if (!runtime) return;
      return previousWorktreePath(runtime, context, sourceCwd);
    },
    async legacyWorktreeModel(context: import('@kite-ai/agent/extensions').ToolContext) {
      const runtime = readRuntime();
      return runtime ? legacyWorktreeModel(runtime, context) : false;
    },
    async verifyCreateAutoEnter(context: import('@kite-ai/agent/extensions').ToolContext) {
      const runtime = readRuntime();
      if (!runtime) throw new AgentError('execution_root_unavailable');
      return verifyCreateAutoEnter(runtime, context);
    },
    async prepareCreatedExecutionRoot(
      result: import('@kite-ai/agent/extensions').ToolResult,
      context: import('@kite-ai/agent/extensions').ToolContext,
      sourceCwd: string,
    ) {
      const runtime = readRuntime();
      if (!runtime) throw new AgentError('execution_root_unavailable');
      return prepareCreatedWorktreeExecutionRoot(runtime, result, context, sourceCwd);
    },
    async readRegisteredWorkspaceRoots(target: string) {
      const runtime = readRuntime();
      if (!runtime) throw new AgentError('worktree_occupancy_unavailable');
      const { storeId } = await runtime.getMetadata();
      const { occupiedPath, snapshotCursor } = await runtime.listSessionExecutionRoots({
        expectedStoreId: storeId,
        target,
        startupReservation,
      });
      return {
        originStoreId: storeId,
        complete: true as const,
        roots: occupiedPath ? [occupiedPath] : [],
        snapshotCursor,
      };
    },
  };
}
