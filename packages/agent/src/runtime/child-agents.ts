import type { ModelMessage } from '@kite-ai/ai';
import { sealCompressor } from '../context';
import type { ScopedBindings, StandaloneScope, ToolScope } from '../execution';
import { delegatedSourceTool, readExecutionToolOwner } from '../execution/definition-owner';
import { resolveExecutionRun } from '../execution/task-origin';
import { consumesExecutionConfirmation } from '../execution-confirmation';
import type {
  Extension,
  JobDefinition,
  JobEvent,
  JobHandle,
  PermissionDecision,
  Permissions,
  ToolDefinition,
} from '../extensions';
import { JobStartError } from '../extensions';
import { isAgentCreationTaskTool, isAgentFollowUpTaskTool } from '../extensions/task/roles';
import { canonicalJson, semanticDigest } from '../json';
import { semanticDigestBytes } from '../model-body/digest';
import type { LocalImageSource } from '../model-body/image-delivery';
import { approvalOptions, intersectGrantOffers, sameCapability } from '../permission-grants';
import { autoCheckOptions } from '../permissions/auto-check';
import { cloneFileDecision } from '../permissions/dispatch-scope';
import { sealWorktreeDecision } from '../permissions/worktree-authorization';
import { isStorageTransactionUnconfirmed } from '../storage/transaction-state';
import {
  AgentError,
  type ChildConfiguration,
  type ChildRunActivation,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type JsonSchema,
  type OwnerRef,
  type RunRecord,
} from '../storage/types';
import { childToolEvidence } from '../tool-observations';
import {
  freeze,
  type RunBinding,
  type RunConfiguration,
  type RunExecutionCheckpoint,
  rejectRetiredChecker,
  sealSources,
} from './contracts';
import type { AgentRuntime } from './core';

export function childPermissions(
  this: AgentRuntime,
  parent: Permissions,
  child: Permissions | undefined,
): Permissions {
  const policies = child && child !== parent ? [parent, child] : [parent];
  const confirmationSources = new WeakMap<PermissionDecision, readonly PermissionDecision[]>();
  return {
    async consumesExecutionConfirmation(request, decision, owner) {
      const prior = confirmationSources.get(decision);
      if (!prior) return false;
      for (let i = 0; i < policies.length; i++)
        if (!(await consumesExecutionConfirmation(policies[i]!, request, prior[i]!, owner)))
          return false;
      return true;
    },
    ...(policies.every((policy) => policy.immediateShellReads)
      ? { immediateShellReads: true as const }
      : {}),
    shellReviewer: child?.shellReviewer ?? parent.shellReviewer,
    toolDispatchOrder: parent.toolDispatchOrder ?? child?.toolDispatchOrder,
    async reuseRevision(_request, capability, candidate, decision) {
      const binding = decision.grantOffers
        ?.find((offer) => offer.scopeDigest === candidate.scopeDigest)
        ?.policyBindings.find((binding) => sameCapability(binding.capability, capability));
      return binding
        ? {
            reuseRevision: binding.reuseRevision,
            ...(binding.satisfiesCheck ? { satisfiesCheck: true as const } : {}),
            ...(binding.requireApproval === undefined
              ? {}
              : { requireApproval: binding.requireApproval }),
          }
        : null;
    },
    async authorize(request) {
      const decisions: PermissionDecision[] = [];
      const originalDecisions: PermissionDecision[] = [];
      for (const policy of policies) {
        request.signal.throwIfAborted();
        const decision = await policy.authorize({
          ...request,
          input: freeze(structuredClone(request.input)),
        });
        originalDecisions.push(decision);
        decisions.push(
          freeze(
            request.kind === 'tool' && request.definitionId.startsWith('files.')
              ? cloneFileDecision(decision)
              : structuredClone(decision),
          ),
        );
      }
      const controlReads: NonNullable<PermissionDecision['controlReads']>[number][] = [];
      let controlError: string | undefined;
      for (const decision of decisions) {
        const reads = decision.controlReads;
        if (reads === undefined) continue;
        if (!Array.isArray(reads) || reads.length > 4) {
          controlError = 'invalid_permission_control_reads';
          break;
        }
        for (const read of reads) {
          if (
            !read ||
            typeof read !== 'object' ||
            Array.isArray(read) ||
            Object.keys(read).some((key) => !['kind', 'scope', 'revision'].includes(key)) ||
            !['permission.mode', 'workspace.trust', 'session.execution_root'].includes(read.kind) ||
            typeof read.scope !== 'string' ||
            !read.scope.length ||
            read.scope.length > 256 ||
            typeof read.revision !== 'string' ||
            !/^(0|[1-9][0-9]{0,18})$/.test(read.revision) ||
            BigInt(read.revision) > 9223372036854775807n
          ) {
            controlError = 'invalid_permission_control_reads';
            break;
          }
          const prior = controlReads.find(
            (item) => item.kind === read.kind && item.scope === read.scope,
          );
          if (prior && prior.revision !== read.revision) {
            controlError = 'permission_control_changed';
            break;
          }
          if (!prior) controlReads.push(read);
        }
        if (controlError) break;
      }
      if (controlReads.length > 4) controlError = 'invalid_permission_control_reads';
      const proof = {
        ...(decisions.some((decision) => decision.controlReads !== undefined)
          ? { controlReads }
          : {}),
        ...(decisions.some((decision) => decision.snapshot !== undefined)
          ? {
              snapshot: {
                namespace: 'agent.permission-intersection',
                version: '1',
                data: {
                  policies: decisions.map((decision, index) => ({
                    scope: index === 0 ? 'parent' : 'child',
                    revision: decision.revision,
                    allowed: decision.allowed,
                    snapshot: decision.snapshot ?? null,
                  })),
                } as Json,
              },
            }
          : {}),
      };
      const finish = (decision: PermissionDecision): PermissionDecision => {
        const sealed = sealWorktreeDecision(decision, decisions);
        confirmationSources.set(sealed, originalDecisions);
        return sealed;
      };
      const challenges = decisions.filter((decision) => !decision.allowed);
      const approvals = challenges.filter((decision) => decision.approval);
      const checks = challenges.filter((decision) => decision.check);
      const grantOffers = await intersectGrantOffers(
        request,
        originalDecisions.map((decision, index) => ({ permissions: policies[index]!, decision })),
      );
      const bindings: Json = decisions.map((decision) => ({
        controlReads:
          controlError || decision.controlReads === undefined
            ? null
            : decision.controlReads.map((read) => ({ ...read })),
        revision: decision.revision,
        allowed: decision.allowed,
        approval: decision.approval
          ? {
              request: decision.approval.request,
              options: (decision.approval.options ?? []) as unknown as Json,
            }
          : null,
        check: decision.check
          ? {
              // Per-call check context does not revoke an explicitly reusable human grant.
              // The InteractionGate still binds each actual check to its complete request.
              request: decision.check.request,
              requireApproval: decision.check.requireApproval === true,
            }
          : null,
      }));
      const revision = `child-intersection/${await semanticDigest(bindings)}`;
      // Conflicting live control reads are a stale observation, not a policy
      // rejection. Preserve the dispatch boundary's existing mode-refresh vs
      // trust-revocation handling instead of formatting it as permission denied.
      if (controlError === 'permission_control_changed') throw new AgentError(controlError);
      if (controlError) return { allowed: false, revision, reason: controlError };
      const denied = decisions.find(
        (decision) => !decision.allowed && !decision.approval && !decision.check,
      );
      if (denied)
        return {
          allowed: false,
          revision,
          reason: denied.reason ?? 'parent_child_permission_denied',
          ...proof,
        };
      const action = challenges.find((d) => d.actionRisk)?.actionRisk;
      if (
        action &&
        challenges.some((d) => d.actionRisk && d.actionRisk.fingerprint !== action.fingerprint)
      )
        return { allowed: false, revision, reason: 'action_review_target_changed', ...proof };
      if (!challenges.length) return finish({ allowed: true, revision, grantOffers, ...proof });
      const approval = approvals.length
        ? {
            options: approvalOptions(grantOffers),
            request: {
              kind: 'parent_child_permission_intersection',
              policies: decisions.map((decision, index) => ({
                scope: index === 0 ? 'parent' : 'child',
                revision: decision.revision,
                request: decision.approval?.request ?? null,
              })),
            } as Json,
          }
        : undefined;
      const check = checks.length
        ? {
            ...autoCheckOptions(checks.map((decision) => decision.check!)),
            request: {
              kind: 'parent_child_permission_intersection',
              policies: decisions.map((decision, index) => ({
                scope: index === 0 ? 'parent' : 'child',
                revision: decision.revision,
                request: decision.check?.request ?? null,
              })),
            } as Json,
            requireApproval:
              decisions.some((decision) => !!decision.approval && !decision.check) ||
              checks.some((decision) => decision.check?.requireApproval),
          }
        : undefined;
      return finish({
        allowed: false,
        revision,
        grantOffers,
        ...proof,
        ...(challenges.every(
          (d) =>
            d.actionRisk && d.actionRisk.fingerprint === challenges[0]?.actionRisk?.fingerprint,
        )
          ? { actionRisk: challenges[0]?.actionRisk }
          : {}),
        ...(challenges.every(
          (d) => d.shellRisk && d.shellRisk.fingerprint === challenges[0]?.shellRisk?.fingerprint,
        )
          ? { shellRisk: challenges[0]?.shellRisk }
          : {}),
        ...(approval ? { approval } : {}),
        ...(check ? { check } : {}),
      });
    },
  };
}

export async function nearestParentRun(
  this: AgentRuntime,
  origin: ExecutionRecord,
): Promise<{ ancestor: ExecutionRecord; run: RunRecord | null }> {
  return resolveExecutionRun(this.options.store, origin);
}

export async function resolveChildDefinition(
  this: AgentRuntime,
  configurationId: string,
  parent: StandaloneScope,
  parentExecutionId: string,
  source: Json,
  continuation?: { executionId: string; afterRunId: string },
  originalExecutionId?: string,
  originalRun?: RunRecord,
  originalParentRun?: RunRecord,
) {
  const declared = this.childConfigurations.get(configurationId);
  if (!declared) throw new AgentError('child_configuration_unavailable');
  if (!this.options.resolveChildRunConfiguration)
    return this.childDefinition(
      configurationId,
      parent,
      parentExecutionId,
      source,
      undefined,
      continuation,
    );
  const execution = await this.options.store.getExecution(parentExecutionId);
  const session = await this.options.store.getSession(parent.command.sessionId);
  if (!execution || !session) throw new AgentError('child_parent_binding_unavailable');
  if (
    execution.sessionId !== parent.command.sessionId ||
    execution.originStoreId !== parent.command.originStoreId ||
    execution.rootWorkCommandId !== parent.command.rootWorkCommandId ||
    execution.rootWorkSeq !== parent.command.rootWorkSeq ||
    execution.originCommandId !== parent.command.id
  )
    throw new AgentError('child_parent_binding_unavailable');
  const workspace = await this.options.store.getWorkspace(session.workspaceId);
  if (!workspace) throw new AgentError('workspace_not_found');
  const nearest = await this.nearestParentRun(execution);
  let originalConfiguration: ChildConfiguration | undefined;
  let followUpSessionId: string | undefined;
  let originalConfigurationPurpose: 'restore' | 'follow_up' | undefined;
  const originalId = originalExecutionId ?? continuation?.executionId;
  if (originalId) {
    const carrier = await this.options.store.getExecution(originalId);
    const child = carrier?.childSessionId
      ? await this.options.store.getSession(carrier.childSessionId)
      : null;
    if (
      carrier?.kind !== 'job' ||
      carrier.originStoreId !== execution.originStoreId ||
      carrier.sessionId !== session.id ||
      carrier.definitionId !== `agent/${configurationId}` ||
      carrier.childConfiguration?.id !== configurationId ||
      !child ||
      child.parentSessionId !== session.id ||
      child.rootSessionId !== session.rootSessionId
    )
      throw new AgentError('child_parent_binding_unavailable');
    originalConfiguration = carrier.childConfiguration;
    originalConfigurationPurpose =
      carrier.parentExecutionId === execution.id ? 'restore' : 'follow_up';
    if (originalConfigurationPurpose === 'follow_up') followUpSessionId = child.id;
    if (
      originalRun &&
      (originalConfigurationPurpose !== 'restore' ||
        originalRun.carrierExecutionId !== carrier.id ||
        originalRun.sessionId !== child.id ||
        originalRun.originStoreId !== carrier.originStoreId ||
        originalRun.rootWorkCommandId !== carrier.rootWorkCommandId ||
        originalRun.rootWorkSeq !== carrier.rootWorkSeq)
    )
      throw new AgentError('child_parent_binding_unavailable');
  }
  const parentBindings = parent.bindings;
  if (!parentBindings) throw new AgentError('child_parent_binding_unavailable');
  const allowedExtensions = new Set(
    nearest.run ? (parent.bindings?.extensions ?? []).map((item) => item.id) : [],
  );
  const reads = new Map<string, import('../storage/types').ChildConfigurationRecordRead>();
  let reading = true;
  const getRecord = async (extensionId: string, key: string) => {
    parent.signal.throwIfAborted();
    if (!reading || !allowedExtensions.has(extensionId) || !key || key.length > 256)
      throw new AgentError('child_configuration_read_scope_denied');
    const scopeKey = JSON.stringify([extensionId, key]);
    if (!reads.has(scopeKey) && reads.size >= 64)
      throw new AgentError('child_configuration_read_limit');
    const current = await this.options.store.getExtensionRecord({
      sessionId: execution.sessionId,
      extensionId,
      key,
    });
    parent.signal.throwIfAborted();
    if (current && (current.originStoreId !== execution.originStoreId || current.forkProvenance))
      throw new AgentError('child_configuration_read_scope_denied');
    const digest = await semanticDigest(current as unknown as Json);
    const prior = reads.get(scopeKey);
    if (prior && prior.digest !== digest) throw new AgentError('context_refresh_required');
    reads.set(scopeKey, {
      extensionId,
      key,
      digest,
      revision: current?.revision ?? null,
      originStoreId: current?.originStoreId ?? null,
    });
    return freeze(structuredClone(current));
  };
  let configuration: RunConfiguration;
  try {
    configuration = await this.resolvePreparation(parent.owner.sessionId, () =>
      this.options.resolveChildRunConfiguration!({
        records: {
          forExtension: (extensionId) => {
            if (!reading || !allowedExtensions.has(extensionId))
              throw new AgentError('child_configuration_read_scope_denied');
            return { get: (key) => getRecord(extensionId, key) };
          },
        },
        configurationId,
        ...(originalConfiguration
          ? {
              originalConfiguration: freeze(structuredClone(originalConfiguration)),
              originalConfigurationPurpose,
              ...(followUpSessionId ? { followUpSessionId } : {}),
              ...(originalRun ? { originalRun: freeze(structuredClone(originalRun)) } : {}),
            }
          : {}),
        parentExecution: freeze(structuredClone(execution)),
        parentRun: freeze(structuredClone(originalParentRun ?? nearest.run)),
        parentTools: freeze(
          [...parentBindings.tools.values()].map((tool) => ({
            id: tool.id,
            version: tool.version,
            extensionId:
              parentBindings.extensions.find((extension) =>
                extension.tools?.some((candidate) => candidate.id === tool.id),
              )?.id ?? null,
          })),
        ),
        parentSession: freeze(structuredClone(session)),
        workspace: freeze(structuredClone(workspace)),
        command: freeze(structuredClone(parent.command)),
        signal: parent.signal,
      }),
    );
  } finally {
    reading = false;
  }
  const checkRecordFreshness = async (checkDecisionFreshness = parent.checkFreshness) => {
    parent.signal.throwIfAborted();
    await checkDecisionFreshness?.();
    for (const read of reads.values()) {
      const current = await this.options.store.getExtensionRecord({
        sessionId: execution.sessionId,
        extensionId: read.extensionId,
        key: read.key,
      });
      if ((await semanticDigest(current as unknown as Json)) !== read.digest)
        throw new AgentError('context_refresh_required');
    }
    parent.signal.throwIfAborted();
  };
  try {
    await checkRecordFreshness();
    rejectRetiredChecker(configuration);
    const captured = this.runDefinitions(
      configuration.extensions,
      configuration.toolIds,
      configuration.modelHiddenToolIds,
      configuration.toolBehaviors,
    );
    return this.childDefinition(
      configurationId,
      {
        ...parent,
        checkAcceptedChildFreshness: () => checkRecordFreshness(parent.checkAcceptedChildFreshness),
      },
      parentExecutionId,
      source,
      {
        inputSchema: declared.inputSchema,
        configuration: {
          ...declared.configuration,
          recordReads: structuredClone([...reads.values()]),
          snapshot: this.configurationSnapshot(
            configuration.modelId,
            configuration.snapshot,
            captured.definitions,
            configuration.maxConcurrentSubagents,
            captured.extensionIds,
            captured.extensions,
            configuration.permissions,
            captured.toolBehaviors,
          ),
        },
        binding: {
          ...configuration,
          modelHiddenToolIds:
            configuration.modelHiddenToolIds &&
            Object.freeze([...configuration.modelHiddenToolIds]),
          model: configuration.model ?? declared.binding.model,
          sources: sealSources(configuration.sources),
          compressor: sealCompressor(
            configuration.compressor ?? declared.binding.compressor ?? this.options.compressor,
          ),
          afterTurn:
            configuration.afterTurn ?? declared.binding.afterTurn ?? this.options.afterTurn,
          definitions: captured.definitions,
          jobs: captured.jobs,
          toolBehaviors: captured.toolBehaviors,
          extensions: captured.extensions,
        },
      },
      continuation,
    );
  } catch (error) {
    try {
      await this.preparationDisposer(configuration)();
    } catch (cleanupError) {
      throw this.preparationCleanupError(
        parent.owner.sessionId,
        error,
        cleanupError,
        configuration,
      );
    }
    throw error;
  }
}

export function childDefinition(
  this: AgentRuntime,
  configurationId: string,
  parent: StandaloneScope,
  parentExecutionId: string,
  source: Json,
  freshConfiguration?: {
    binding: RunBinding;
    configuration: ChildConfiguration;
    inputSchema: JsonSchema;
  },
  continuation?: { executionId: string; afterRunId: string },
): {
  configuration: ChildConfiguration;
  definition: JobDefinition;
  disposeUnused: () => Promise<void>;
  reserveForCreation?: () => Promise<void>;
  reserveForResume: () => void;
  binding: RunBinding;
  restore: (
    child: import('../storage/types').RunResumeChild,
    checkpoint: RunExecutionCheckpoint | undefined,
    controller: AbortController,
  ) => JobHandle;
} {
  const template = freshConfiguration ?? this.childConfigurations.get(configurationId);
  if (!template) throw new AgentError('child_configuration_unavailable');
  const capturedParent = parent.bindings;
  if (!capturedParent) throw new AgentError('child_parent_binding_unavailable');
  const ownerOf = (tool: ToolDefinition, extensions: readonly Extension[]) =>
    extensions.find((extension) => extension.tools?.some((candidate) => candidate.id === tool.id))
      ?.id;
  const toolIdentity = (tool: ToolDefinition, extensionId?: string) => ({
    id: tool.id,
    version: tool.version,
    description: tool.description,
    inputSchema: tool.inputSchema,
    model: (tool.model ?? null) as unknown as Json,
    resources: (tool.resources ?? null) as Json,
    recovery: (tool.recovery ?? null) as Json,
    extensionId: extensionId ?? null,
  });
  const canDiscover =
    configurationId === 'general' &&
    parent.command.sessionId === parent.owner.sessionId &&
    capturedParent.tools.has('mcp.connect') &&
    capturedParent.extensions.some(
      (ext) =>
        ext.id === 'builtin.mcp' &&
        ext.tools?.some((t) => t.id === 'mcp.connect' && t.version === '1'),
    );
  const withinParent = (tool: ToolDefinition, extensionId?: string) => {
    const captured = capturedParent!.tools.get(tool.id);
    const permitted =
      captured ??
      (canDiscover && tool.id.startsWith('mcp.')
        ? delegatedSourceTool(
            tool,
            parentExecutionId,
            parent.command.originStoreId,
            parent.command.sessionId,
            extensionId,
            capturedParent!.capabilitySnapshot,
          )
        : undefined);
    if (!permitted) return false;
    const owner = captured ? ownerOf(captured, capturedParent!.extensions) : extensionId;
    return (
      canonicalJson(toolIdentity(tool, extensionId)) ===
      canonicalJson(toolIdentity(permitted, owner))
    );
  };
  const assertParentTools = (
    tools: ReadonlyMap<string, ToolDefinition>,
    extensions: readonly Extension[],
  ) => {
    for (const tool of tools.values())
      if (!withinParent(tool, ownerOf(tool, extensions)))
        throw new AgentError('child_tool_scope_exceeds_parent');
  };
  const assertParentJobs = (
    jobs: ReadonlyMap<string, JobDefinition>,
    extensions: readonly Extension[],
  ) => {
    const identity = (job: JobDefinition, modules: readonly Extension[]) => ({
      id: job.id,
      version: job.version,
      description: job.description,
      inputSchema: job.inputSchema,
      resources: (job.resources ?? null) as Json,
      extensionId:
        modules.find((extension) => extension.jobs?.some((candidate) => candidate.id === job.id))
          ?.id ?? null,
    });
    for (const job of jobs.values()) {
      const permitted = capturedParent!.jobs.get(job.id);
      if (
        !permitted ||
        canonicalJson(identity(job, extensions)) !==
          canonicalJson(identity(permitted, capturedParent!.extensions))
      )
        throw new AgentError('child_job_scope_exceeds_parent');
    }
  };
  assertParentTools(template.binding.definitions, template.binding.extensions ?? this.extensions);
  assertParentJobs(
    template.binding.jobs ?? new Map(),
    template.binding.extensions ?? this.extensions,
  );
  const parentSearch = capturedParent.nativeWebSearch;
  const childSearch = template.binding.nativeWebSearch;
  let inheritedSearch: ScopedBindings['nativeWebSearch'];
  if (childSearch) {
    if (
      !parentSearch ||
      parentSearch.dialect !== childSearch.dialect ||
      (childSearch.bindingDigest !== parentSearch.bindingDigest &&
        (!parentSearch.authorizeDescendant ||
          !parentSearch.accountDigest ||
          childSearch.accountDigest !== parentSearch.accountDigest))
    )
      throw new AgentError('child_web_search_scope_exceeds_parent');
    const parentAllows = parentSearch.authorizeDescendant ?? parentSearch.authorize;
    inheritedSearch = {
      ...childSearch,
      authorize: async (input) => (await parentAllows(input)) && childSearch.authorize(input),
      authorizeDescendant: async (input) =>
        (await parentAllows(input)) &&
        (childSearch.authorizeDescendant ?? childSearch.authorize)(input),
    };
  }
  const configured = {
    ...template,
    binding: {
      ...template.binding,
      nativeWebSearch: inheritedSearch,
      permissions: this.childPermissions(
        capturedParent!.permissions ?? this.options.permissions,
        template.binding.permissions,
      ),
      definitions: new Map(template.binding.definitions),
      jobs: new Map(template.binding.jobs),
      extensions: template.binding.extensions ?? this.extensions,
    },
  };
  configured.configuration = {
    ...configured.configuration,
    snapshot: {
      ...(configured.configuration.snapshot as Record<string, Json>),
      ...(configured.binding.permissions?.toolDispatchOrder
        ? { toolDispatchOrder: configured.binding.permissions.toolDispatchOrder }
        : {}),
    },
  };
  if (template.binding.readStepCapabilities) {
    const read = template.binding.readStepCapabilities;
    configured.binding.readStepCapabilities = (input) =>
      read({ ...input, admitDelegatedTool: withinParent });
    configured.binding.assertStepScope = (tools, jobs, extensions) => {
      template.binding.assertStepScope?.(tools, jobs, extensions);
      assertParentTools(tools, extensions);
      assertParentJobs(jobs, extensions);
    };
  }
  let released = false;
  let reservedRelease: (() => void) | undefined;
  const staticRelease = !freshConfiguration
    ? this.childRetainers.get(configurationId)!()
    : undefined;
  const releaseConfigured = async () => {
    if (released) return;
    released = true;
    reservedRelease?.();
    reservedRelease = undefined;
    if (staticRelease) await staticRelease();
    else await template.binding.dispose?.();
  };
  configured.binding.dispose = releaseConfigured;
  const thisRuntime = this;
  let activation: ChildRunActivation | undefined;
  let handle: JobHandle | undefined;
  let controller: AbortController | undefined;
  let admitted = false;
  let task: Promise<void> | undefined;
  let jobSignal: AbortSignal | undefined;
  let carrierExecutionId: string | undefined;
  let recoveredCheckpoint: RunExecutionCheckpoint | undefined;
  const releaseActivatedBinding = () => {
    const lease = activation && this.runBindingLeases.get(activation.run.id);
    return lease ? lease.release() : releaseConfigured();
  };
  let settlementInterrupted = false;
  const abort = () =>
    controller?.abort(jobSignal?.reason ?? new AgentError('child_cancel_requested'));
  const checkHandle = (candidate: JobHandle) => {
    if (candidate !== handle || !activation || !controller)
      throw new AgentError('child_handle_unavailable');
  };
  const result = async (): Promise<import('../extensions').ToolResult> => {
    if (!activation) throw new AgentError('child_handle_unavailable');
    const current = await this.options.store.getRun(activation.run.id);
    const carrier = carrierExecutionId
      ? await this.options.store.getExecution(carrierExecutionId)
      : null;
    const outcome =
      !current || current.isActive || current.status === 'interrupted'
        ? ('outcome_unknown' as const)
        : current.status === 'completed'
          ? carrier?.cancelRequestedAt !== null && carrier?.cancelRequestedAt !== undefined
            ? ('cancelled' as const)
            : settlementInterrupted
              ? ('outcome_unknown' as const)
              : ('succeeded' as const)
          : current.status === 'cancelled'
            ? ('cancelled' as const)
            : ('failed' as const);
    let finalReply: string | undefined;
    let hasTools = false;
    if (outcome === 'succeeded') {
      if (!carrierExecutionId) throw new AgentError('child_reply_unverifiable');
      const reply = await this.options.store.readCompletedChildReply({
        expectedStoreId: parent.command.originStoreId,
        subjectId: parent.command.subjectId,
        owner: parent.owner,
        executionId: carrierExecutionId,
        runId: activation.run.id,
      });
      const sealed = await this.readModelOutput({
        expectedStoreId: parent.command.originStoreId,
        subjectId: parent.command.subjectId,
        sessionId: activation.session.id,
        executionId: reply.modelExecutionId,
      });
      if (
        sealed.runId !== activation.run.id ||
        sealed.sessionId !== activation.session.id ||
        !sealed.output.complete ||
        sealed.output.toolCalls.length
      )
        throw new AgentError('child_reply_unverifiable');
      finalReply = sealed.output.content;
      hasTools = reply.hasTools;
    }
    let messages: ModelMessage[] = [];
    if (hasTools || outcome === 'failed' || outcome === 'cancelled') {
      try {
        messages = await this.modelMessages(
          activation.session.id,
          parent.command.originStoreId,
          undefined,
          parent.command.subjectId,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          this.tools,
          undefined,
          undefined,
          new Map<string, LocalImageSource>(),
        );
      } catch (error) {
        if (
          outcome === 'succeeded' &&
          (!(error instanceof AgentError) ||
            !['SQLITE_BUSY', 'SQLITE_BUSY_TIMEOUT', 'worker_unavailable'].includes(error.code))
        )
          throw error;
        // Optional original tool evidence remains in child history. An unavailable
        // projection must not change the verified final Model or carrier settlement.
      }
    }
    const content =
      finalReply ??
      current?.reason ??
      (outcome === 'cancelled' &&
      carrier?.cancelRequestedAt !== null &&
      carrier?.cancelRequestedAt !== undefined
        ? 'cancel_requested'
        : settlementInterrupted
          ? 'child_settlement_unconfirmed'
          : 'child_result_unavailable');
    const evidence = await childToolEvidence(
      messages,
      {
        sessionId: activation.session.id,
        runId: activation.run.id,
        storeId: parent.command.originStoreId,
      },
      (id) => this.options.store.getExecution(id),
      (tool, job) => {
        // Read the child's actual frozen registrations, not an identically named Tool body.
        const binding =
          this.runBindingLeases.get(activation!.run.id)?.binding ?? configured.binding;
        const shell = binding.extensions?.find(
          (extension) => extension.id === 'builtin.shell' && extension.version === '1',
        );
        return (
          !!shell &&
          tool.definitionVersion === '1' &&
          job.definitionVersion === '1' &&
          binding.definitions.get(tool.definitionId)?.version === tool.definitionVersion &&
          !!shell.tools?.some(
            (definition) =>
              definition.id === tool.definitionId && definition.version === tool.definitionVersion,
          ) &&
          !!shell.jobs?.some(
            (definition) =>
              definition.id === job.definitionId && definition.version === job.definitionVersion,
          )
        );
      },
    ).catch((error) => {
      if (
        !(error instanceof AgentError) ||
        !['SQLITE_BUSY', 'SQLITE_BUSY_TIMEOUT', 'worker_unavailable'].includes(error.code)
      )
        throw error;
      return undefined;
    });
    let modelContent: import('../extensions').ToolResult['modelContent'];
    if (Buffer.byteLength(content) > 64 * 1024) {
      if (!this.options.artifacts || !carrierExecutionId)
        throw new AgentError('artifact_content_unavailable');
      const carrier = await this.options.store.getExecution(carrierExecutionId);
      const origin = carrier && (await this.options.store.getCommand(carrier.originCommandId));
      if (
        carrier?.kind !== 'job' ||
        carrier.childSessionId !== activation.session.id ||
        carrier.originStoreId !== parent.command.originStoreId ||
        carrier.sessionId !== parent.command.sessionId ||
        carrier.parentExecutionId !== parentExecutionId ||
        !origin ||
        origin.originStoreId !== carrier.originStoreId ||
        origin.sessionId !== carrier.sessionId ||
        origin.subjectId !== parent.command.subjectId ||
        origin.rootWorkCommandId !== carrier.rootWorkCommandId ||
        origin.rootWorkSeq !== carrier.rootWorkSeq ||
        carrier.rootWorkCommandId !== parent.command.rootWorkCommandId ||
        carrier.rootWorkSeq !== parent.command.rootWorkSeq
      )
        throw new AgentError('model_content_invalid');
      const bytes = Buffer.from(content);
      const hash = await semanticDigestBytes(bytes);
      const reference = await this.options.artifacts.publish({
        expectedStoreId: carrier.originStoreId,
        sessionId: carrier.sessionId,
        subjectId: origin.subjectId,
        scope: { kind: 'execution', id: carrierExecutionId },
        refId: `child-result-${carrierExecutionId}-${hash}`,
        mediaType: 'text/plain; charset=utf-8',
        content: bytes,
      });
      modelContent = {
        kind: 'artifact',
        encoding: 'utf-8',
        reference: {
          id: reference.id,
          size: reference.size,
          mediaType: reference.mediaType,
          scope: reference.scope,
        },
      };
    }
    return {
      outcome,
      content: modelContent
        ? `Child completed; complete output available (${modelContent.reference.size} bytes).`
        : content,
      ...(modelContent ? { modelContent } : {}),
      details: {
        childSessionId: activation.session.id,
        runId: activation.run.id,
        status: current?.status ?? 'unavailable',
        reason: current?.reason ?? null,
        ...(evidence ? { evidence: evidence as unknown as Json } : {}),
      },
    };
  };
  const definition: JobDefinition = {
    id: `agent/${configurationId}`,
    version: configured.configuration.version,
    description: 'A permitted child Session using the same Agent Loop.',
    inputSchema: configured.inputSchema,
    start: async (_input, context) => {
      if (handle) throw new AgentError('child_already_started');
      if (!admitted) throw new AgentError('child_admission_required');
      // No child Run can start before activation. Once submitted, only a
      // confirmed refusal proves the transaction did not create a Run.
      let activating = false;
      try {
        await (parent.checkAcceptedChildFreshness ?? parent.checkFreshness)?.();
        context.signal.throwIfAborted();
        const job = await this.options.store.getExecution(context.executionId);
        if (!job) throw new AgentError('execution_not_found');
        carrierExecutionId = job.id;
        const evaluations = await this.execution.requirements(
          { ...parent, requirements: job.requirements },
          'dispatch',
        );
        activating = true;
        activation = await this.options.store.activateChildRun({
          expectedStoreId: parent.command.originStoreId,
          owner: parent.owner,
          executionId: context.executionId,
          configuration: configured.configuration.snapshot,
          requirementEvaluations: evaluations,
          freshness: { checked: true, source },
        });
      } catch (cause) {
        const cancelled = cause instanceof AgentError && cause.code === 'cancelled_before_dispatch';
        if (activating && (!cancelled || isStorageTransactionUnconfirmed(cause))) throw cause;
        throw new JobStartError(
          undefined,
          cause instanceof AgentError ? cause.code : 'child_start_failed',
          { cause },
        );
      }
      controller = new AbortController();
      jobSignal = context.signal;
      jobSignal.addEventListener('abort', abort, { once: true });
      if (jobSignal.aborted) abort();
      handle = {
        reference: {
          kind: 'child_session',
          childSessionId: activation.session.id,
          runId: activation.run.id,
          commandId: activation.command.id,
        },
      };
      return handle;
    },
    observe: async function* (candidate): AsyncIterable<JobEvent> {
      checkHandle(candidate);
      if (!task)
        task = activation!.run.isActive
          ? thisRuntime.executeRun(
              activation!.command,
              parent.owner,
              activation!.run,
              configured.binding,
              controller!,
              recoveredCheckpoint,
            )
          : Promise.resolve().then(releaseActivatedBinding);
      yield {
        type: 'progress',
        value: { childSessionId: activation!.session.id, runId: activation!.run.id },
      };
      if (activation!.run.isActive) await task.catch(() => {});
      else await task;
      // The Model/Run can finish while its attached Jobs still wait for process admission.
      // Keep the original carrier and ownership alive until the same durable success gate
      // used by finishExecution is ready. Detached Jobs retain their independent domain.
      const signal = AbortSignal.any([jobSignal!, controller!.signal]);
      for (;;) {
        const run = await thisRuntime.options.store.getRun(activation!.run.id);
        if (run?.status !== 'completed' || run.isActive) break;
        const snapshot = await thisRuntime.options.store.inspectChildSettlement({
          expectedStoreId: parent.command.originStoreId,
          owner: parent.owner,
          executionId: carrierExecutionId!,
        });
        if (!snapshot.pending) break;
        if (signal.aborted) {
          settlementInterrupted = true;
          break;
        }
        try {
          const waiting = thisRuntime.changeWaits.wait(snapshot.cursor, signal, 30000);
          thisRuntime.watchControls();
          await waiting;
        } catch (error) {
          if (!signal.aborted) throw error;
          settlementInterrupted = true;
          break;
        }
      }
      yield { type: 'terminal', result: await result(), supervision: 'ended' };
    },
    cancel: async (candidate) => {
      checkHandle(candidate);
      controller!.abort(new AgentError('child_cancel_requested'));
      if (!task && !activation!.run.isActive)
        task = Promise.resolve().then(releaseActivatedBinding);
      // No observer means no model call has begun. Settle the activated Run without starting it.
      if (!task)
        task = this.options.store
          .finishRun({
            expectedStoreId: parent.command.originStoreId,
            owner: parent.owner,
            runId: activation!.run.id,
            status: 'cancelled',
            reason: 'child_cancel_requested',
            requirements: [],
          })
          .then(releaseActivatedBinding);
      const ended = await Promise.race([
        task.then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          const timeout = setTimeout(() => resolve(false), 5000);
          timeout.unref();
        }),
      ]);
      const run = await this.options.store.getRun(activation!.run.id).catch(() => null);
      return {
        status: ended && run && !run.isActive ? 'stopped' : 'unknown',
        details: { childSessionId: activation!.session.id, runId: activation!.run.id },
      };
    },
    dispose: async (candidate) => {
      checkHandle(candidate);
      jobSignal?.removeEventListener('abort', abort);
      if (!task) await releaseActivatedBinding();
    },
  };
  const capacity = async (origin: ExecutionRecord) => {
    const { ancestor, run: parentRun } = await this.nearestParentRun(origin);
    return { key: ancestor.runId ?? parent.command.id, limit: this.childLimitFromRun(parentRun) };
  };
  this.childAdmissions.set(definition, async (scope) => {
    if (
      activation &&
      (!activation.run.isActive ||
        (activation.run.deadlineAt !== null && activation.run.deadlineAt <= Date.now()))
    ) {
      admitted = true;
      return () => {
        admitted = false;
      };
    }
    if (continuation) {
      for (;;) {
        scope.signal.throwIfAborted();
        const predecessor = await this.options.store.getExecution(continuation.executionId);
        const priorRun = await this.options.store.getRun(continuation.afterRunId);
        if (
          !predecessor ||
          !priorRun ||
          predecessor.originStoreId !== parent.command.originStoreId ||
          priorRun.originStoreId !== parent.command.originStoreId ||
          priorRun.sessionId !== predecessor.childSessionId ||
          priorRun.originCommandId !== `child-start-${predecessor.id}`
        )
          throw new AgentError('operation_unverifiable');
        if (predecessor.status === 'outcome_unknown' || priorRun.status === 'interrupted')
          throw new AgentError('operation_needs_review');
        if (['succeeded', 'failed', 'cancelled'].includes(predecessor.status) && !priorRun.isActive)
          break;
        await new Promise<void>((resolve, reject) => {
          const abort = () => {
            clearTimeout(timer);
            reject(scope.signal.reason);
          };
          const timer = setTimeout(() => {
            scope.signal.removeEventListener('abort', abort);
            resolve();
          }, 20);
          scope.signal.addEventListener('abort', abort, { once: true });
        });
      }
    }
    const origin = await this.options.store.getExecution(parentExecutionId);
    if (!origin) throw new AgentError('execution_not_found');
    assertParentTools(configured.binding.definitions, configured.binding.extensions);
    let release = reservedRelease;
    reservedRelease = undefined;
    if (!release) {
      if (this.options.readMaxConcurrentSubagents) throw new AgentError('child_admission_required');
      const tool = {
        extensionId: await readExecutionToolOwner(this.options.store, origin),
        id: origin.definitionId,
        version: origin.definitionVersion,
      };
      if (!isAgentCreationTaskTool(tool) && !isAgentFollowUpTaskTool(tool)) {
        const { key, limit } = await capacity(origin);
        release = await this.childSlots.acquire(key, limit, scope.signal);
      }
    }
    admitted = true;
    return () => {
      admitted = false;
      release?.();
    };
  });
  return {
    configuration: structuredClone(configured.configuration),
    binding: configured.binding,
    restore: (child, checkpoint, restoredController) => {
      if (activation || !child.state) throw new AgentError('child_recovery_changed');
      activation = { command: child.command, session: child.session, run: child.state.run };
      carrierExecutionId = child.carrier.id;
      recoveredCheckpoint = checkpoint;
      controller = restoredController;
      jobSignal = controller.signal;
      handle = {
        reference: {
          kind: 'child_session',
          childSessionId: child.session.id,
          runId: child.state.run.id,
          commandId: child.command.id,
        },
      };
      return handle;
    },
    definition,
    reserveForCreation: async () => {
      if (released) throw new AgentError('child_configuration_unavailable');
      if (reservedRelease) return;
      const origin = await this.options.store.getExecution(parentExecutionId);
      if (!origin) throw new AgentError('execution_not_found');
      if (this.options.readMaxConcurrentSubagents) {
        const { run } = await this.nearestParentRun(origin);
        parent.signal.throwIfAborted();
        const limit = this.sessionChildCapacity(run);
        if (typeof limit !== 'number') throw new AgentError(limit);
        reservedRelease = this.occupySessionChildSlot(parent.command.sessionId, limit);
        return;
      }
      assertParentTools(configured.binding.definitions, configured.binding.extensions);
      const target = await capacity(origin);
      const release = this.childSlots.tryAcquire(target.key, target.limit, parent.signal);
      if (!release) throw new AgentError('child_capacity_full');
      reservedRelease = release;
    },
    reserveForResume: () => {
      if (this.options.readMaxConcurrentSubagents && !reservedRelease)
        reservedRelease = this.occupySessionChildSlot(parent.command.sessionId);
    },
    disposeUnused: async () => {
      if (!task) await releaseConfigured();
    },
  };
}

export function trackLive(
  this: AgentRuntime,
  command: CommandRecord,
  owner: OwnerRef,
  controller: AbortController,
  runId?: string,
) {
  this.active.set(command.id, {
    sessionId: command.sessionId,
    originStoreId: command.originStoreId,
    owner,
    controller,
    subjectId: command.subjectId,
    ...(runId ? { runId } : {}),
    ...(runId && ['run.start', 'input.follow_up', 'child.start'].includes(command.kind)
      ? { resumableRun: true as const }
      : {}),
  });
  this.controlObservation.markDirty();
  this.watchControls();
  return () => this.active.delete(command.id);
}

export function trackExecution(
  this: AgentRuntime,
  id: string,
  scope: ToolScope,
  controller: AbortController,
) {
  const work =
    'run' in scope
      ? {
          sessionId: scope.run.sessionId,
          originStoreId: scope.run.originStoreId,
          subjectId: this.active.get(scope.run.originCommandId)?.subjectId,
        }
      : {
          sessionId: scope.command.sessionId,
          originStoreId: scope.command.originStoreId,
          subjectId: scope.command.subjectId,
        };
  if (!work.subjectId) throw new AgentError('execution_scope_unavailable');
  this.activeExecutions.set(id, {
    ...work,
    subjectId: work.subjectId,
    owner: scope.owner,
    controller,
    scope,
  });
  this.controlObservation.markDirty();
  this.watchControls();
  return () => {
    this.activeExecutions.delete(id);
    this.automaticTitleExecutions.delete(id);
  };
}
