import { type ContextSources, sealCompressor } from '../context';
import type { ScopedBindings } from '../execution';
import type { NecessaryConditions, Permissions } from '../extensions';
import { lifecycleActionCommandId } from '../extensions/lifecycle';
import { imageGenerationExtensionId, imageGenerationToolId } from '../generated-image';
import { canonicalJson, semanticDigest } from '../json';
import { runFileEffects } from '../run-file-effects';
import {
  AgentError,
  type CommandRecord,
  type Json,
  type OwnerRef,
  type RunRecord,
  type SessionRecord,
} from '../storage/types';
import {
  freeze,
  type RunBinding,
  type RunConfiguration,
  type RunExecutionCheckpoint,
  type RuntimeOptions,
  rejectRetiredChecker,
  type StepCapabilitiesReader,
  sealSources,
} from './contracts';
import type { AgentRuntime } from './core';

export async function runLifecycleActions(
  this: AgentRuntime,
  hook: 'beforeRun' | 'beforeRunComplete',
  origin: CommandRecord,
  owner: OwnerRef,
  run: RunRecord | null,
  controller = new AbortController(),
): Promise<void> {
  // Pair both business hooks on explicit input. Internal child.start/job.report
  // Runs have observations, but cannot recursively dispatch lifecycle Actions.
  if (origin.kind !== 'run.start' && origin.kind !== 'input.follow_up') return;
  if (origin.kind === 'run.start' && (origin.request as { continuation?: unknown }).continuation)
    return;
  if (this.isRetiredInputProcessing(origin, run ?? undefined)) return;
  for (const extension of this.extensions) {
    const prepare = extension.lifecycle?.[hook];
    if (!prepare) continue;
    const commandId = lifecycleActionCommandId(hook, origin.id, extension.id);
    const existing = await this.options.store.getCommand(commandId);
    if (existing && existing.status !== 'accepted') continue;
    let command: CommandRecord | undefined;
    // Before admission, cancellation still belongs to the original input.
    const releaseOrigin = !this.active.has(origin.id)
      ? this.trackLive(origin, owner, controller)
      : undefined;
    let release: (() => void) | undefined;
    try {
      // An accepted command can have a caller-chosen ID. Only the hook's exact
      // selection, checked by Store admission, may run under the original input.
      const session = await this.options.store.getSession(origin.sessionId);
      if (!session) throw new AgentError('session_not_found');
      const selected = await prepare(
        freeze({
          command: structuredClone(origin),
          session: structuredClone(session),
          run: run ? structuredClone(run) : null,
        }),
      );
      if (!selected) continue;
      controller.signal.throwIfAborted();
      const request = {
        kind: 'extension.invoke' as const,
        extensionId: extension.id,
        actionId: selected.actionId,
        definitionVersion: selected.definitionVersion,
        input: structuredClone(selected.input),
      };
      this.extensionHost.validateAction(request);
      command = await this.options.store.acceptCommand(
        {
          expectedStoreId: origin.originStoreId,
          sessionId: origin.sessionId,
          subjectId: origin.subjectId,
          commandId,
          request,
        },
        hook === 'beforeRun' ? { commandId: origin.id, owner } : undefined,
      );
      if (command.status !== 'accepted') continue;
      release = this.trackLive(command, owner, controller);
      await this.extensionHost.run(command, owner, controller, undefined, {
        hook,
        originCommandId: origin.id,
        runId: run?.id ?? null,
      });
    } catch (error) {
      if (command) {
        const current = await this.options.store.getCommand(command.id);
        if (current?.status === 'accepted' && current.cancelRequestedAt === null)
          await this.options.store.rejectCommand({
            expectedStoreId: origin.originStoreId,
            owner,
            commandId: command.id,
            reason: error instanceof AgentError ? error.code : 'action_preparation_failed',
          });
      }
    } finally {
      release?.();
      releaseOrigin?.();
    }
  }
}

export async function run(
  this: AgentRuntime,
  command: CommandRecord,
  owner: OwnerRef,
): Promise<void> {
  let modelId =
    (command.request as { modelId?: string }).modelId ?? this.options.modelId ?? 'fixed';
  let model = this.options.model;
  let definitions = new Map(this.tools);
  let modelHiddenToolIds: readonly string[] | undefined;
  let maxConcurrentSubagents: number | undefined;
  let bindings = this.runDefinitions();
  let sources: ContextSources | undefined;
  let permissions: Permissions | undefined;
  let conditions: NecessaryConditions | undefined;
  let initializeRequirements = this.options.initializeRunRequirements;
  let afterTurn = this.options.afterTurn;
  let compressor = sealCompressor(this.options.compressor);
  let verifiedSessionCompressionTarget: true | undefined;
  let readStepCapabilities: StepCapabilitiesReader | undefined;
  let nativeWebSearch: ScopedBindings['nativeWebSearch'];
  let dispose: (() => Promise<void>) | undefined;
  let run: RunRecord;
  let preparationResources: RunConfiguration | undefined;
  try {
    if (this.isRetiredInputProcessing(command)) throw new AgentError('input_processing_removed');
    await this.runLifecycleActions('beforeRun', command, owner, null);
    // An empty reset has no model surface. The Store verifies and settles it
    // in the admission transaction before a provider or workspace is opened.
    if (
      command.kind === 'context.compression.reset' &&
      (command.request as { expectedCompressionId?: string | null }).expectedCompressionId === null
    ) {
      await this.options.store.startRun({
        expectedStoreId: command.originStoreId,
        owner,
        commandId: command.id,
        configuration: null,
      });
      return;
    }
    let snapshot: Json = null;
    if (
      (command.kind === 'run.start' || command.kind === 'input.follow_up') &&
      Object.hasOwn(command.request as object, 'selectedSkills') &&
      !this.supportsSelectedSkills
    )
      throw new AgentError('selected_skills_unavailable');
    if (
      (command.kind === 'run.start' || command.kind === 'input.follow_up') &&
      Object.hasOwn(command.request as object, 'extensionInputs') &&
      !this.supportsExtensionInputs
    )
      throw new AgentError('extension_inputs_unavailable');
    if (this.options.resolveRunConfiguration) {
      const session = await this.options.store.getSession(command.sessionId);
      if (!session) throw new AgentError('session_not_found');
      const workspace = await this.options.store.getWorkspace(session.workspaceId);
      if (!workspace) throw new AgentError('workspace_not_found');
      const resolved = await this.resolvePreparation(session.rootSessionId, () =>
        this.options.resolveRunConfiguration!({
          command: structuredClone(command),
          session,
          workspace,
        }),
      );
      preparationResources = resolved;
      dispose = this.preparationDisposer(resolved);
      model = resolved.model;
      modelId = resolved.modelId;
      maxConcurrentSubagents = resolved.maxConcurrentSubagents;
      sources = resolved.sources;
      permissions = resolved.permissions;
      rejectRetiredChecker(resolved);
      conditions = resolved.conditions;
      initializeRequirements = resolved.initializeRequirements ?? initializeRequirements;
      readStepCapabilities = resolved.readStepCapabilities;
      nativeWebSearch = resolved.nativeWebSearch;
      afterTurn = resolved.afterTurn ?? afterTurn;
      compressor = sealCompressor(resolved.compressor ?? compressor);
      if (command.kind === 'context.compress')
        verifiedSessionCompressionTarget = resolved.verifiedSessionCompressionTarget;
      snapshot = structuredClone(resolved.snapshot);
      modelHiddenToolIds =
        resolved.modelHiddenToolIds && Object.freeze([...resolved.modelHiddenToolIds]);
      bindings = this.runDefinitions(
        resolved.extensions,
        resolved.toolIds,
        modelHiddenToolIds,
        resolved.toolBehaviors,
      );
      definitions = bindings.definitions;
    }
    if (!model) throw new AgentError('model_unavailable');
    const configuration = this.configurationSnapshot(
      modelId,
      {
        ...(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
          ? snapshot
          : { value: snapshot }),
        authorizationCheck: null,
      },
      definitions,
      maxConcurrentSubagents,
      bindings.extensionIds,
      bindings.extensions,
      permissions,
      bindings.toolBehaviors,
      this.options.readMaxConcurrentSubagents ? this.captureSessionChildCapacity() : undefined,
    );
    const write = {
      expectedStoreId: command.originStoreId,
      owner,
      commandId: command.id,
      configuration,
    };
    run =
      command.kind === 'input.follow_up'
        ? (await this.options.store.applyInput({ ...write, kind: 'follow_up' })).run
        : await this.options.store.startRun(write);
  } catch (error) {
    let failure = error;
    try {
      await dispose?.();
    } catch (cleanupError) {
      failure = this.preparationCleanupError(
        owner.sessionId,
        error,
        cleanupError,
        preparationResources!,
      );
    }
    if (
      failure instanceof AgentError &&
      ['command_cancelled', 'input_cancelled', 'input_order_conflict'].includes(failure.code)
    )
      return;
    await this.options.store.rejectCommand({
      expectedStoreId: command.originStoreId,
      owner,
      commandId: command.id,
      reason: failure instanceof AgentError ? failure.code : 'run_start_failed',
    });
    return;
  }
  command = (await this.options.store.getCommand(command.id))!;
  await this.executeRun(command, owner, run, {
    verifiedSessionCompressionTarget,
    model,
    modelId,
    definitions,
    modelHiddenToolIds,
    jobs: bindings.jobs,
    toolBehaviors: bindings.toolBehaviors,
    extensions: bindings.extensions,
    sources,
    permissions,
    conditions,
    initializeRequirements,
    nativeWebSearch,
    readStepCapabilities,
    afterTurn,
    compressor,
    dispose: preparationResources ? preparationResources.dispose : dispose,
  });
}

export async function readRunCapabilities(
  this: AgentRuntime,
  command: CommandRecord,
  run: RunRecord,
  session: SessionRecord,
  binding: RunBinding,
  signal: AbortSignal,
  originalSnapshot?: Json,
  revalidateOnly = false,
) {
  if (!binding.readStepCapabilities) return null;
  signal.throwIfAborted();
  const value = await binding.readStepCapabilities({
    ...(revalidateOnly ? { revalidateOnly: true as const } : {}),
    command: freeze(structuredClone(command)),
    run: freeze(structuredClone(run)),
    session: freeze(structuredClone(session)),
    signal: signal,
    ...(originalSnapshot === undefined
      ? {}
      : { originalSnapshot: freeze(structuredClone(originalSnapshot)) }),
  });
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'extensions',
          'toolIds',
          'snapshot',
          'sources',
          'permissions',
          'conditions',
          'toolBehaviors',
          'executionRoot',
        ].includes(key),
    ) ||
    value.snapshot === undefined ||
    (value.sources !== undefined && typeof value.sources?.capture !== 'function') ||
    (value.permissions !== undefined && typeof value.permissions?.authorize !== 'function') ||
    (value.conditions !== undefined && typeof value.conditions?.evaluate !== 'function') ||
    (value.executionRoot !== undefined &&
      (!value.executionRoot ||
        typeof value.executionRoot !== 'object' ||
        Array.isArray(value.executionRoot)))
  )
    throw new AgentError('invalid_step_capabilities');
  const snapshot = freeze(structuredClone(value.snapshot));
  if (new TextEncoder().encode(canonicalJson(snapshot)).byteLength > 64 * 1024)
    throw new AgentError('step_capability_snapshot_too_large');
  const executionRoot =
    value.executionRoot === undefined ? undefined : freeze(structuredClone(value.executionRoot));
  if (
    executionRoot &&
    (executionRoot.sessionId !== session.id ||
      executionRoot.workspaceId !== session.workspaceId ||
      !/^(0|[1-9][0-9]{0,18})$/.test(executionRoot.epoch) ||
      BigInt(executionRoot.epoch) > 9223372036854775807n ||
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      canonicalJson(snapshot.executionRoot ?? null) !==
        canonicalJson(executionRoot as unknown as Json) ||
      !(await this.matchesStoredExecutionRoot(executionRoot)))
  )
    throw new AgentError('step_execution_root_invalid');
  // A Step may refine its host policy, never replace an independent Run ceiling
  // or a wrapper installed by the host. Preserve the original Run scheduling
  // contract even when the Step policy declares a different optional order.
  const ceiling = binding.permissions ?? this.options.permissions;
  const permissions =
    !value.permissions || value.permissions === ceiling
      ? ceiling
      : {
          ...this.childPermissions(ceiling, value.permissions),
          toolDispatchOrder: ceiling.toolDispatchOrder,
        };
  const selected = this.runDefinitions(
    value.extensions,
    value.toolIds,
    binding.modelHiddenToolIds,
    value.toolBehaviors ?? binding.toolBehaviors,
  );
  binding.assertStepScope?.(selected.definitions, selected.jobs, selected.extensions);
  const facts = {
    snapshot,
    toolBehaviors: selected.toolBehaviors.map(
      ({ capability, contractRef, configurationDigest }) => ({
        capability: { ...capability },
        contractRef,
        configurationDigest,
      }),
    ),
    extensions: selected.extensions.map(({ id, version }) => ({ id, version })),
    tools: [...selected.definitions.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((tool) => ({
        id: tool.id,
        version: tool.version,
        extensionId: selected.extensionIds.get(tool.id)!,
        description: tool.description,
        inputSchema: tool.inputSchema,
        model: (tool.model ?? null) as unknown as Json,
        resources: (tool.resources ?? null) as Json,
      })),
    jobs: [...selected.jobs.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((job) => ({
        id: job.id,
        version: job.version,
        description: job.description,
        inputSchema: job.inputSchema,
        resources: (job.resources ?? null) as Json,
      })),
  };
  return {
    selected,
    snapshot,
    executionRoot,
    sources: sealSources(value.sources ?? binding.sources ?? this.options.sources),
    permissions,
    conditions: value.conditions ?? binding.conditions,
    facts,
    fingerprint: await semanticDigest(facts),
  };
}

export async function matchesStoredExecutionRoot(
  this: AgentRuntime,
  root: import('../storage/types').SessionExecutionRoot,
) {
  const stored = await this.options.store.getSessionExecutionRoot({
    sessionId: root.sessionId,
    epoch: root.epoch,
  });
  // Epoch zero is an implicit, read-only Store fact until the first activation.
  // Only the trusted host can resolve its directory identity; all other facts
  // must match. Once persisted, identity is immutable for that epoch.
  if (stored.epoch === '0' && stored.identity === null && root.identity !== null) {
    const identity = root.identity;
    if (
      !identity ||
      typeof identity !== 'object' ||
      Array.isArray(identity) ||
      Object.keys(identity).sort().join(',') !== 'dev,ino' ||
      [identity.dev, identity.ino].some(
        (value) =>
          typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) || value.length > 32,
      )
    )
      return false;
    return (
      canonicalJson({ ...stored, identity } as unknown as Json) ===
      canonicalJson(root as unknown as Json)
    );
  }
  return canonicalJson(stored as unknown as Json) === canonicalJson(root as unknown as Json);
}

export function retainRunBinding(
  this: AgentRuntime,
  runId: string,
  binding: RunBinding,
  rootSessionId: string,
  replace = false,
) {
  const existing = this.runBindingLeases.get(runId);
  if (existing?.binding === binding) return existing;
  if (existing && !replace) throw new AgentError('run_configuration_conflict');
  let users = 1;
  let disposed = false;
  const release = async () => {
    if (--users !== 0) return;
    disposed = true;
    try {
      await binding.dispose?.();
    } catch (error) {
      this.cleanupFailures.add(rootSessionId);
      throw error;
    }
    if (this.runBindingLeases.get(runId) === lease) this.runBindingLeases.delete(runId);
  };
  const retain = () => {
    if (disposed) throw new AgentError('run_configuration_disposed');
    users++;
    let released = false;
    return async () => {
      if (!released) {
        released = true;
        await release();
      }
    };
  };
  let baseReleased = false;
  const lease = {
    binding,
    retain,
    release: async () => {
      if (!baseReleased) {
        baseReleased = true;
        await release();
      }
    },
  };
  this.runBindingLeases.set(runId, lease);
  return lease;
}

export function scopedRunBinding(
  this: AgentRuntime,
  runId: string,
  binding: RunBinding,
  rootSessionId: string,
): ScopedBindings {
  return {
    extensions: binding.extensions ?? this.extensions,
    nativeWebSearch: binding.nativeWebSearch,
    tools: binding.definitions,
    jobs: binding.jobs ?? this.runDefinitions().jobs,
    sources: binding.sources ?? this.options.sources,
    permissions: binding.permissions,
    toolBehaviors: binding.toolBehaviors,
    conditions: binding.conditions,
    retain: this.retainRunBinding(runId, binding, rootSessionId).retain,
  };
}

export async function prepareSteeredModel(
  this: AgentRuntime,
  command: CommandRecord,
  session: SessionRecord,
  run: RunRecord,
  modelSelection: NonNullable<
    Parameters<NonNullable<RuntimeOptions['resolveRunConfiguration']>>[0]['modelSelection']
  >,
) {
  const resolve = this.options.resolveRunConfiguration;
  const workspace = await this.options.store.getWorkspace(session.workspaceId);
  if (!resolve || !workspace) throw new AgentError('input_model_configuration_unavailable');
  const resolved = await this.resolvePreparation(session.rootSessionId, () =>
    resolve({
      command: structuredClone(command),
      session,
      workspace,
      modelSelection,
      activeRun: run,
    }),
  );
  const prepared = await this.rebuildRunBinding(run, resolved);
  try {
    if (prepared.binding.modelId !== modelSelection.modelId)
      throw new AgentError('input_model_configuration_unavailable');
    // A model choice is not an input for changing the Run's other installed capabilities.
    const providerIndependent = (manifest: Json) => {
      const { tools, extensions, toolDispatchOrder } = manifest as {
        tools: { id: string; extensionId: string }[];
        extensions: { id: string }[];
        toolDispatchOrder?: Json;
      };
      return {
        tools: tools.filter(
          ({ id, extensionId }) =>
            !(id === 'web.search' && extensionId === 'builtin.web-search') &&
            !(id === imageGenerationToolId && extensionId === imageGenerationExtensionId),
        ),
        extensions: extensions.filter(
          ({ id }) => id !== 'builtin.web-search' && id !== imageGenerationExtensionId,
        ),
        toolDispatchOrder: toolDispatchOrder ?? null,
      };
    };
    if (
      canonicalJson(providerIndependent(prepared.configuration)) !==
      canonicalJson(providerIndependent(run.configuration))
    )
      throw new AgentError('input_model_capabilities_changed');
    return prepared;
  } catch (error) {
    await prepared.dispose();
    throw error;
  }
}

export async function rebuildRunBinding(
  this: AgentRuntime,
  run: RunRecord,
  resolved: RunConfiguration,
) {
  const dispose = this.preparationDisposer(resolved);
  try {
    if (!resolved.model) throw new AgentError('input_model_configuration_unavailable');
    const catalogue = this.runDefinitions(
      resolved.extensions,
      resolved.toolIds,
      resolved.modelHiddenToolIds,
      resolved.toolBehaviors,
    );
    rejectRetiredChecker(resolved);
    const snapshot = resolved.snapshot as Record<string, Json> | null;
    const previous = run.configuration as Record<string, Json>;
    const configuration = this.configurationSnapshot(
      resolved.modelId,
      {
        ...(snapshot ?? {}),
        authorizationCheck: null,
      },
      catalogue.definitions,
      typeof previous.maxConcurrentSubagents === 'number'
        ? previous.maxConcurrentSubagents
        : undefined,
      catalogue.extensionIds,
      catalogue.extensions,
      resolved.permissions,
      catalogue.toolBehaviors,
      this.sealedSessionChildCapacity(run.configuration),
    );

    const binding: RunBinding = {
      ...resolved,
      model: resolved.model,
      definitions: catalogue.definitions,
      jobs: catalogue.jobs,
      extensions: catalogue.extensions,
      toolBehaviors: catalogue.toolBehaviors,
      sources: sealSources(resolved.sources),
      compressor: sealCompressor(resolved.compressor ?? this.options.compressor),
      dispose,
    };
    return { configuration, binding, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export function executeRun(
  this: AgentRuntime,
  command: CommandRecord,
  owner: OwnerRef,
  run: RunRecord,
  binding: RunBinding,
  controller = new AbortController(),
  resumed?: RunExecutionCheckpoint,
): Promise<void> {
  let thread: ReturnType<NonNullable<RuntimeOptions['openRunLoop']>> | undefined;
  let closed = false;
  const open = () => {
    if (closed) return undefined;
    thread ??= this.options.openRunLoop?.({ sessionId: run.sessionId, runId: run.id });
    return thread;
  };
  return runFileEffects.run(
    () => open()?.fileWork,
    () =>
      this.executeRunWithThread(command, owner, run, binding, controller, resumed, {
        open,
        async close() {
          closed = true;
          await thread?.close();
        },
      }),
  );
}
