import { createHash } from 'node:crypto';
import type { ModelMessage } from '@kite-ai/ai';
import type { ToolScope } from '../execution';
import { defaultAuthorizationCheckTimeoutMs } from '../execution/authorization-timing';
import type {
  AuthorizationRequest,
  Extension,
  JobDefinition,
  PermissionDecision,
  Permissions,
  ToolDefinition,
} from '../extensions';
import { canonicalJson, semanticDigest } from '../json';
import { bindReviewPolicy, reviewPolicyFacts } from '../permissions/auto-check';
import type { AutoAuthorizationEvidence } from '../storage/port';
import { AgentError, type Json, type RunRecord } from '../storage/types';
import {
  createToolBehaviorRegistry,
  type ToolBehaviorBinding,
  type TrustedToolBehavior,
} from '../tool-behavior';
import {
  type AuthorizationCheckBinding,
  freeze,
  type RuntimeBusyReason,
  type RuntimeLifecycleState,
  type RuntimeShutdownOptions,
  type RuntimeShutdownResult,
  type SessionChildCapacity,
  sealExtension,
} from './contracts';
import type { AgentRuntime } from './core';

export function getLifecycleState(this: AgentRuntime): RuntimeLifecycleState {
  const reasons: RuntimeBusyReason[] = [];
  const deferredBindings = new Set(
    [...this.deferredReports.keys()].map((id) => this.reportBindings.get(id)?.binding),
  );
  if (this.admissions) reasons.push('admission');
  if (this.tasks.size || this.pendingSessions.size || this.wakeups.size || this.startupRecovery)
    reasons.push('dispatch');
  if (
    this.active.size ||
    this.activeExecutions.size ||
    this.authorizationCheckTasks.size ||
    this.internalModelTasks.size
  )
    reasons.push('execution');
  if (this.extensionHost.operationCount || this.execution.unconfirmedJobCount)
    reasons.push('background');
  if (
    [...this.runBindingLeases.values()].some(({ binding }) => !deferredBindings.has(binding)) ||
    [...this.reportBindings.entries()].some(([id]) => !this.deferredReports.has(id)) ||
    this.reportRecoveryCleanupFailed ||
    this.jobReconcileCleanupFailed ||
    this.runResumeCleanupFailed ||
    this.preparationCleanupFailed ||
    this.titleCleanupFailures.size ||
    this.ownerReleaseFailures.size ||
    (this.closing && this.lifecycleState !== 'closed')
  )
    reasons.push('cleanup');
  return { state: this.lifecycleState, busy: reasons.length !== 0, reasons };
}

export function tryBeginShutdown(
  this: AgentRuntime,
  mode: 'if_idle' | 'cancel',
  options: RuntimeShutdownOptions = {},
): RuntimeShutdownResult {
  if (mode !== 'if_idle' && mode !== 'cancel') throw new AgentError('invalid_shutdown_mode');
  if (this.closeTask)
    return { accepted: true, state: this.getLifecycleState(), completion: this.closeTask };
  const state = this.getLifecycleState();
  if (mode === 'if_idle' && state.busy) return { accepted: false, state };
  // No await between actual local owner facts and sealing all new work admission.
  this.closing = true;
  this.lifecycleState = 'draining';
  const cancellation = Promise.withResolvers<void>();
  this.shutdownCancellation = cancellation.promise;
  for (const preparation of this.reportRecoveryPreparations)
    preparation.abort(new AgentError('runtime_draining'));
  for (const controller of this.jobReconcileControllers.values())
    controller.abort(new AgentError('runtime_draining'));
  this.closeTask = this.drain(options, cancellation.resolve).then(
    () => {
      this.lifecycleState = 'closed';
    },
    (error) => {
      this.lifecycleState = 'drain_failed';
      throw error;
    },
  );
  void this.closeTask.catch(() => {});
  return { accepted: true, state: this.getLifecycleState(), completion: this.closeTask };
}

export function childLimit(this: AgentRuntime, value = this.options.maxConcurrentSubagents ?? 3) {
  if (!Number.isSafeInteger(value) || value < 1) throw new AgentError('invalid_child_capacity');
  return value;
}

export function captureSessionChildCapacity(this: AgentRuntime): SessionChildCapacity {
  try {
    return this.childLimit(this.options.readMaxConcurrentSubagents?.());
  } catch (error) {
    return error instanceof AgentError && error.code === 'invalid_child_capacity'
      ? 'invalid_child_capacity'
      : 'child_capacity_unavailable';
  }
}

export function sealedSessionChildCapacity(
  this: AgentRuntime,
  configuration: Json,
): SessionChildCapacity | undefined {
  const capacity =
    configuration && typeof configuration === 'object' && !Array.isArray(configuration)
      ? configuration.globalChildCapacity
      : undefined;
  if (
    capacity === undefined ||
    capacity === 'invalid_child_capacity' ||
    capacity === 'child_capacity_unavailable'
  )
    return capacity;
  if (typeof capacity !== 'number') throw new AgentError('invalid_child_capacity');
  return this.childLimit(capacity);
}

export function childLimitFromRun(this: AgentRuntime, run: RunRecord | null) {
  const configuration = run?.configuration;
  return configuration && typeof configuration === 'object' && !Array.isArray(configuration)
    ? this.childLimit(
        Number(configuration.maxConcurrentSubagents ?? this.options.maxConcurrentSubagents ?? 3),
      )
    : this.childLimit();
}

export function sessionChildCapacity(
  this: AgentRuntime,
  run: RunRecord | null,
): SessionChildCapacity {
  return run
    ? (this.sealedSessionChildCapacity(run.configuration) ?? this.childLimitFromRun(run))
    : this.captureSessionChildCapacity();
}

export function occupySessionChildSlot(this: AgentRuntime, sessionId: string, limit?: number) {
  const slots = this.childSlotsBySession;
  const used = slots.get(sessionId) ?? 0;
  // Recovery restores previously admitted work even if the configured limit has fallen.
  if (limit !== undefined && used >= limit) throw new AgentError('child_capacity_full');
  slots.set(sessionId, used + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = slots.get(sessionId)! - 1;
    if (remaining) slots.set(sessionId, remaining);
    else slots.delete(sessionId);
  };
}

/** A repeated identical host notice is not a new conversation fact. */
export function isChildCapacityNotice(message: ModelMessage | undefined): message is ModelMessage {
  return (
    !!message &&
    message.role === 'user' &&
    Object.keys(message).length === 2 &&
    /^<runtime-state source="runtime\.kernel">\n(?:Child Agent concurrency limit: [1-9]\d*\. Available slots: \d+\. Starting a new child Run requires a slot\.|Child Agent creation is unavailable because (?:maxSubagents must be a positive integer|the global configuration could not be read)\.)\n<\/runtime-state>$/u.test(
      message.content,
    )
  );
}
export function appendChildCapacityNotice(
  messages: readonly ModelMessage[],
  notice: ModelMessage,
  force = false,
): ModelMessage[] {
  const latest = [...messages].reverse().find(isChildCapacityNotice);
  return !force && latest?.content === notice.content ? [...messages] : [...messages, notice];
}

export function childCapacityMessage(this: AgentRuntime, run: RunRecord): ModelMessage {
  const limit = this.sessionChildCapacity(run);
  const state =
    typeof limit === 'number'
      ? `Child Agent concurrency limit: ${limit}. Available slots: ${Math.max(0, limit - (this.childSlotsBySession.get(run.sessionId) ?? 0))}. Starting a new child Run requires a slot.`
      : limit === 'invalid_child_capacity'
        ? 'Child Agent creation is unavailable because maxSubagents must be a positive integer.'
        : 'Child Agent creation is unavailable because the global configuration could not be read.';
  return {
    role: 'user',
    content: `<runtime-state source="runtime.kernel">\n${state}\n</runtime-state>`,
  };
}

export function selectedTools(
  this: AgentRuntime,
  ids?: readonly string[],
  registered: ReadonlyMap<string, ToolDefinition> = this.tools,
) {
  if (!ids) {
    if (registered.size > 512) throw new AgentError('invalid_tool_configuration');
    return new Map(registered);
  }
  if (ids.length > 512 || new Set(ids).size !== ids.length)
    throw new AgentError('invalid_tool_configuration');
  return new Map(
    ids.map((id) => {
      const definition = registered.get(id);
      if (!definition) throw new AgentError('tool_unavailable');
      return [id, definition] as const;
    }),
  );
}

export function runDefinitions(
  this: AgentRuntime,
  additional: readonly Extension[] = [],
  ids?: readonly string[],
  modelHiddenToolIds: readonly string[] = [],
  toolBehaviors: readonly TrustedToolBehavior[] = this.options.toolBehaviors ?? [],
) {
  if (
    modelHiddenToolIds.length > 256 ||
    modelHiddenToolIds.some((id) => typeof id !== 'string' || !id || id.length > 256)
  )
    throw new AgentError('invalid_tool_configuration');
  if (additional.length > 64) throw new AgentError('invalid_extension_configuration');
  const extensions = Object.freeze([...this.extensions, ...additional.map(sealExtension)]);
  const names = new Set<string>();
  const tools = new Map<string, ToolDefinition>();
  const jobs = new Map<string, JobDefinition>();
  const extensionIds = new Map<string, string>();
  for (const extension of extensions) {
    if (extension.apiMajor !== 1 || names.has(extension.id))
      throw new AgentError('extension_definition_conflict');
    names.add(extension.id);
    for (const tool of extension.tools ?? []) {
      if (tools.has(tool.id)) throw new AgentError('tool_definition_conflict');
      tools.set(tool.id, tool);
      extensionIds.set(tool.id, extension.id);
    }
    for (const job of extension.jobs ?? []) {
      if (jobs.has(job.id)) throw new AgentError('job_definition_conflict');
      jobs.set(job.id, job);
    }
  }
  if (jobs.size > 256) throw new AgentError('invalid_job_configuration');
  const definitions = this.selectedTools(ids, tools);
  for (const id of new Set(modelHiddenToolIds)) {
    const definition = definitions.get(id);
    if (definition)
      definitions.set(
        id,
        Object.freeze({
          ...definition,
          model: Object.freeze({ name: definition.id, ...definition.model, hidden: true }),
        }),
      );
  }
  return {
    extensions,
    definitions,
    jobs,
    extensionIds,
    toolBehaviors: createToolBehaviorRegistry({ extensions, behaviors: toolBehaviors }).behaviors,
  };
}

export function configurationSnapshot(
  this: AgentRuntime,
  modelId: string,
  snapshot: Json,
  definitions: ReadonlyMap<string, ToolDefinition>,
  limit?: number,
  extensionIds = this.toolExtensions,
  registeredExtensions = this.extensions,
  permissions: Permissions | undefined = this.options.permissions,
  toolBehaviors: readonly TrustedToolBehavior[] = this.options.toolBehaviors ?? [],
  checker: AuthorizationCheckBinding | undefined = this.defaultChecker,
  sessionChildCapacity?: SessionChildCapacity,
): Json {
  return {
    modelId,
    authorizationCheck: checker
      ? {
          id: checker.id,
          version: checker.version,
          modelId: checker.modelId,
          timeoutMs: checker.timeoutMs ?? defaultAuthorizationCheckTimeoutMs,
        }
      : null,
    toolBehaviors: toolBehaviors.map(({ capability, contractRef, configurationDigest }) => ({
      capability: { ...capability },
      contractRef,
      configurationDigest,
    })) as unknown as Json,
    ...(permissions?.toolDispatchOrder ? { toolDispatchOrder: permissions.toolDispatchOrder } : {}),
    ...(snapshot === null ? {} : { snapshot: structuredClone(snapshot) }),
    maxConcurrentSubagents: this.childLimit(limit),
    ...(sessionChildCapacity === undefined ? {} : { globalChildCapacity: sessionChildCapacity }),
    extensions: registeredExtensions.map(({ id, version }) => ({ id, version })),
    tools: [...definitions.values()].map((tool) => ({
      id: tool.id,
      version: tool.version,
      extensionId: extensionIds.get(tool.id)!,
      ...(tool.recovery && tool.resume ? { recoveryVersion: tool.recovery.version } : {}),
      ...(tool.model?.resultVersion && tool.formatModelResult
        ? { resultPresentationVersion: tool.model.resultVersion }
        : {}),
    })),
  };
}

export async function authorizeParent(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  decision: PermissionDecision,
  parentExecutionId: string | null,
): Promise<AutoAuthorizationEvidence | null> {
  if (request.kind !== 'job' || !parentExecutionId) return null;
  const parent = await this.options.store.getExecution(parentExecutionId);
  if (parent?.kind !== 'tool') return null;
  const behavior = (scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? []).find(
    (value) =>
      value.capability.kind === parent.kind &&
      value.capability.definitionId === parent.definitionId &&
      value.capability.definitionVersion === parent.definitionVersion,
  );
  if (!behavior?.authorizeChild) return null;
  const work = 'run' in scope ? scope.run : scope.command;
  const input = {
    expectedStoreId: work.originStoreId,
    owner: scope.owner,
    targetExecutionId: request.executionId,
    decision,
  };
  const context = {
    parent: freeze({
      executionId: parent.id,
      kind: parent.kind,
      definitionId: parent.definitionId,
      definitionVersion: parent.definitionVersion,
      input: structuredClone(parent.input),
      inputDigest: await semanticDigest(parent.input),
    }),
  };
  return behavior.authorizeChild(request, decision, context, {
    worktree: () => this.options.store.resolveWorktreeAuthorization(input),
    shell: (proof) => this.options.store.resolveShellAuthorization({ ...input, proof }),
    mcpConnection: (proof) =>
      this.options.store.resolveMcpConnectionAuthorization({ ...input, proof }),
  });
}

export function reviewBinding(
  this: AgentRuntime,
  behavior: TrustedToolBehavior,
): ToolBehaviorBinding {
  return {
    capability: { ...behavior.capability },
    contractRef: behavior.contractRef,
    configurationDigest: behavior.configurationDigest,
  };
}

export function reviewBehavior(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  checker: AuthorizationCheckBinding,
  decision: PermissionDecision,
): TrustedToolBehavior {
  const selected = (scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? []).find(
    (behavior) =>
      behavior.capability.kind === request.kind &&
      behavior.capability.definitionId === request.definitionId &&
      behavior.capability.definitionVersion === request.definitionVersion,
  );
  if (decision.check?.behavior) {
    const ownerBindings = decision.check.reviewOwnerBindings;
    if (ownerBindings) {
      const facts = reviewPolicyFacts(decision.check.request, request);
      const actual = selected && this.reviewBinding(selected);
      if (
        !selected?.prepareReview ||
        !selected.reviewEquivalenceBinding ||
        !actual ||
        !facts?.length ||
        facts.length !== ownerBindings.length ||
        !ownerBindings.every(
          (binding) =>
            binding.contractRef === actual.contractRef &&
            /^[a-f0-9]{64}$/.test(binding.configurationDigest) &&
            canonicalJson(binding.capability as unknown as Json) ===
              canonicalJson(actual.capability as unknown as Json),
        ) ||
        !ownerBindings.some(
          (binding) =>
            canonicalJson(binding as unknown as Json) === canonicalJson(actual as unknown as Json),
        ) ||
        !facts.every(
          (policy) =>
            canonicalJson(
              bindReviewPolicy(selected.reviewEquivalenceBinding!, policy) as unknown as Json,
            ) === canonicalJson(decision.check!.behavior as unknown as Json),
        )
      )
        throw new AgentError('authorization_check_binding_invalid');
      return selected;
    }
    if (
      !selected?.prepareReview ||
      canonicalJson(this.reviewBinding(selected) as unknown as Json) !==
        canonicalJson(decision.check.behavior as unknown as Json)
    )
      throw new AgentError('authorization_check_binding_invalid');
    return selected;
  }
  return {
    capability: {
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
    },
    contractRef: 'kite.authorization-check',
    configurationDigest: createHash('sha256')
      .update(canonicalJson({ id: checker.id, version: checker.version, modelId: checker.modelId }))
      .digest('hex'),
    definition: {} as ToolDefinition,
    ...(selected?.prepareParentProof ? { prepareParentProof: selected.prepareParentProof } : {}),
  };
}
