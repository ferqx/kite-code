import { sealCompressor } from '../context';
import type { StandaloneScope } from '../execution';
import { defaultAuthorizationCheckTimeoutMs } from '../execution/authorization-timing';
import type { Extension } from '../extensions';
import { canonicalJson } from '../json';
import {
  AgentError,
  type ChildConfiguration,
  type CommandRecord,
  type Json,
  type OwnerRef,
} from '../storage/types';
import {
  ConfigurationPreparationCleanupError,
  freeze,
  matchesRecoveryConfiguration,
  type RunBinding,
  type RunConfiguration,
  type RunExecutionCheckpoint,
  sealAuthorizationCheck,
  sealExtension,
  sealSources,
} from './contracts';
import type { AgentRuntime } from './core';

export async function resumeRun(
  this: AgentRuntime,
  input: import('../storage/types').RunResumeInput,
): Promise<CommandRecord> {
  input = freeze(structuredClone(input));
  if (this.closing) throw new AgentError('runtime_draining');
  const state = await this.options.store.verifyRunResume(input);
  if (state.command) return state.command;
  if (await this.isLegacyInputProcessing(state.originalCommand, state.run))
    throw new AgentError('input_processing_removed');
  if (this.closing) throw new AgentError('runtime_draining');
  if (this.tasks.has(input.sessionId)) throw new AgentError('run_resume_busy');
  const controller = new AbortController();
  this.runResumeControllers.set(input.commandId, controller);
  this.controlObservation.markDirty();
  this.watchControls();
  let complete!: (command: CommandRecord) => void, fail!: (error: unknown) => void;
  const ready = new Promise<CommandRecord>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  const task = (async () => {
    let lease: import('../storage/types').RunResumeLease | null = null;
    let owner: OwnerRef | undefined;
    let dispose: (() => Promise<void>) | undefined;
    let transferred = false;
    let cleanupFailed = false;
    let preparationError: unknown;
    let preparationResources: RunConfiguration | undefined;
    const recoveredChildren: {
      child: import('../storage/types').RunResumeChild;
      agent: Awaited<ReturnType<AgentRuntime['resolveChildDefinition']>>;
      parent: StandaloneScope;
      checkpoint?: RunExecutionCheckpoint;
    }[] = [];
    const recoveredBindings = new Map<string, RunBinding>();
    const historicalBindings = new Map<string, RunBinding>();
    const recoveredControllers = new Map<string, AbortController>([[state.run.id, controller]]);
    const operations: Promise<void>[] = [];
    let startGroup!: () => void;
    let rejectGroup!: (reason: unknown) => void;
    const groupReady = new Promise<void>((resolve, reject) => {
      startGroup = resolve;
      rejectGroup = reject;
    });
    void groupReady.catch(() => {});
    try {
      const prepared = await this.prepareRunCheckpoint(state, input.subjectId, controller.signal);
      const webFrontier = this.webApprovalFrontier(state, prepared);
      const webApprovals = webFrontier?.approvals;
      const checkpoint = {
        ...state.checkpoint!,
        boundary:
          prepared.loop?.kind === 'response'
            ? prepared.loop.response.toolCalls.length
              ? ('tool_calls' as const)
              : ('completion' as const)
            : ('before_model_dispatch' as const),
      };
      controller.signal.throwIfAborted();
      const begun = await this.options.store.beginRunResume({
        ...input,
        instanceId: this.instanceId,
        checkpoint,
      });
      if (!begun.lease) {
        complete(begun.command);
        return;
      }
      lease = begun.lease;
      const workspace = await this.options.store.getWorkspace(state.session.workspaceId);
      if (!workspace) throw new AgentError('workspace_not_found');
      let resolved: RunConfiguration | undefined;
      if (this.options.resolveRecoveryRunConfiguration) {
        resolved = await this.resolvePreparation(() =>
          this.options.resolveRecoveryRunConfiguration!({
            command: freeze(structuredClone(state.originalCommand)),
            run: freeze(structuredClone(state.run)),
            session: freeze(structuredClone(state.session)),
            workspace: freeze(structuredClone(workspace)),
            signal: controller.signal,
            ...(prepared.sealedSkillSources
              ? { sealedSkillSources: freeze(structuredClone(prepared.sealedSkillSources)) }
              : {}),
            ...(prepared.allowProjectSkillContentChange
              ? { allowProjectSkillContentChange: true as const }
              : {}),
            ...(webApprovals
              ? {
                  pendingWebApprovalTools: [
                    ...new Set([...webApprovals.values()].map(({ definitionId }) => definitionId)),
                  ],
                }
              : {}),
          }),
        );
        preparationResources = resolved;
        dispose = this.preparationDisposer(resolved);
      } else if (this.options.resolveRunConfiguration)
        throw new AgentError('run_recovery_binding_unavailable');
      controller.signal.throwIfAborted();
      const model = resolved?.model ?? this.options.model;
      if (!model) throw new AgentError('run_recovery_binding_unavailable');
      const modelId =
        resolved?.modelId ??
        (state.originalCommand.request as { modelId?: string }).modelId ??
        this.options.modelId ??
        'fixed';
      const catalogue = this.runDefinitions(
        resolved?.extensions,
        resolved?.toolIds,
        resolved?.modelHiddenToolIds,
        resolved?.toolBehaviors,
      );
      const checker = sealAuthorizationCheck(resolved?.authorizationCheck ?? this.defaultChecker);
      const snapshot = resolved?.snapshot ?? null;
      const configuration = this.configurationSnapshot(
        modelId,
        {
          ...(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
            ? snapshot
            : { value: snapshot }),
          authorizationCheck: checker
            ? {
                id: checker.id,
                version: checker.version,
                modelId: checker.modelId,
                timeoutMs: checker.timeoutMs ?? defaultAuthorizationCheckTimeoutMs,
              }
            : null,
        },
        catalogue.definitions,
        resolved?.maxConcurrentSubagents,
        catalogue.extensionIds,
        catalogue.extensions,
        resolved?.permissions,
        catalogue.toolBehaviors,
        checker,
        this.sealedSessionChildCapacity(state.run.configuration),
      );
      let permissions = resolved?.permissions;
      let readStepCapabilities = resolved?.readStepCapabilities;
      if (resolved?.recoverWebApprovalsWithoutWorkspace) {
        const original = state.run.configuration as {
          modelId?: string;
          authorizationCheck?: Json;
        };
        const tools = new Set(
          webApprovals && [...webApprovals.values()].map(({ definitionId }) => definitionId),
        );
        if (
          !webFrontier ||
          !webApprovals ||
          !permissions ||
          modelId !== original.modelId ||
          canonicalJson((configuration as Record<string, Json>).authorizationCheck ?? null) !==
            canonicalJson(original.authorizationCheck ?? null) ||
          catalogue.definitions.size !== tools.size ||
          [...catalogue.definitions.values()].some(
            (definition) =>
              !tools.has(definition.id) ||
              definition.version !== '1' ||
              !prepared.modelRequest?.tools.some(
                (tool) =>
                  canonicalJson(tool as unknown as Json) ===
                  canonicalJson({
                    id: definition.id,
                    definitionVersion: definition.version,
                    description: definition.description,
                    inputSchema: definition.inputSchema,
                  } as Json),
              ),
          ) ||
          canonicalJson(
            catalogue.toolBehaviors.map((behavior) =>
              this.reviewBinding(behavior),
            ) as unknown as Json,
          ) !==
            canonicalJson(
              (Array.isArray(prepared.modelSource?.toolBehaviorBindings)
                ? prepared.modelSource.toolBehaviorBindings.filter((item) => {
                    const binding = item as { capability?: { definitionId?: string } };
                    return tools.has(binding.capability?.definitionId ?? '');
                  })
                : []) as Json,
            )
        )
          throw new AgentError('run_configuration_mismatch');
        const originalPermissions = permissions;
        const originalReader = readStepCapabilities;
        const modelCapabilities = prepared.modelSource?.capabilitySnapshot as
          | { workspaceUnavailable?: boolean }
          | undefined;
        permissions = this.webRecoveryPermissions(
          state,
          originalPermissions,
          webApprovals,
          modelCapabilities?.workspaceUnavailable === true && !prepared.modelSource?.executionRoot,
        );
        if (originalReader)
          readStepCapabilities = async (input) => {
            const step = await originalReader(input);
            if (step.permissions && step.permissions !== originalPermissions)
              throw new AgentError('run_configuration_mismatch');
            return { ...step, permissions };
          };
        prepared.webApprovalRecovery = webFrontier;
      } else if (!matchesRecoveryConfiguration(configuration, state.run.configuration)) {
        throw new AgentError('run_configuration_mismatch');
      }
      const binding: RunBinding = {
        model,
        modelId,
        definitions: catalogue.definitions,
        modelHiddenToolIds:
          resolved?.modelHiddenToolIds && Object.freeze([...resolved.modelHiddenToolIds]),
        jobs: catalogue.jobs,
        toolBehaviors: catalogue.toolBehaviors,
        extensions: catalogue.extensions,
        sources: sealSources(resolved?.sources),
        permissions,
        conditions: resolved?.conditions,
        initializeRequirements:
          resolved?.initializeRequirements ?? this.options.initializeRunRequirements,
        authorizationCheck: checker,
        readStepCapabilities,
        nativeWebSearch: resolved?.nativeWebSearch,
        afterTurn: resolved?.afterTurn ?? this.options.afterTurn,
        compressor: sealCompressor(resolved?.compressor ?? this.options.compressor),
        dispose,
      };
      recoveredBindings.set(state.run.id, binding);
      const recoveryOwner: OwnerRef = {
        sessionId: lease.sessionId,
        instanceId: lease.instanceId,
        generation: lease.generation,
      };
      for (const child of state.children ?? []) {
        controller.signal.throwIfAborted();
        let parentBinding = recoveredBindings.get(child.parentRunId);
        const parentExecution =
          child.carrier.parentExecutionId &&
          (await this.options.store.getExecution(child.carrier.parentExecutionId));
        const parentCommand =
          parentExecution && (await this.options.store.getCommand(parentExecution.originCommandId));
        if (!parentBinding || !parentExecution || !parentCommand)
          throw new AgentError('child_parent_binding_unavailable');
        const currentParentRun = await this.options.store.getRun(child.parentRunId);
        if (!currentParentRun) throw new AgentError('child_parent_binding_unavailable');
        const historicalParent =
          parentExecution.status === 'succeeded'
            ? await this.options.store.getRunAtSettledExecution(
                child.parentRunId,
                parentExecution.id,
              )
            : currentParentRun;
        let parentLeaseKey = child.parentRunId;
        if (
          !matchesRecoveryConfiguration(
            historicalParent.configuration,
            currentParentRun.configuration,
          )
        ) {
          const resolve = this.options.resolveRecoveryRunConfiguration;
          const parentSession = await this.options.store.getSession(historicalParent.sessionId);
          if (!resolve || !parentSession) throw new AgentError('child_parent_binding_unavailable');
          const historical = await this.resolvePreparation(() =>
            resolve({
              command: parentCommand,
              run: historicalParent,
              session: parentSession,
              workspace,
              signal: controller.signal,
            }),
          );
          const prepared = await this.rebuildRunBinding(historicalParent, historical);
          if (
            !matchesRecoveryConfiguration(prepared.configuration, historicalParent.configuration)
          ) {
            await prepared.dispose();
            throw new AgentError('run_configuration_mismatch');
          }
          parentLeaseKey = parentExecution.id;
          parentBinding = prepared.binding;
          this.retainRunBinding(parentLeaseKey, parentBinding);
          historicalBindings.set(parentLeaseKey, parentBinding);
        }
        const parent: StandaloneScope = {
          command: parentCommand,
          owner: recoveryOwner,
          workspaceId: workspace.id,
          signal: recoveredControllers.get(child.parentRunId)!.signal,
          bindings: await this.recoveryParentBindings(
            child.parentRunId,
            parentExecution,
            parentBinding,
            input.subjectId,
            controller.signal,
            historicalParent,
            parentLeaseKey,
          ),
        };
        const afterRunId =
          child.command.kind === 'input.follow_up'
            ? ((child.command.request as Record<string, Json>).afterRunId as string)
            : undefined;
        const predecessor = afterRunId && (await this.options.store.getRun(afterRunId));
        const continuation = predecessor
          ? {
              executionId: predecessor.originCommandId.slice('child-start-'.length),
              afterRunId: predecessor.id,
            }
          : undefined;
        const agent = await this.resolveChildDefinition(
          child.carrier.childConfiguration!.id,
          parent,
          parentExecution.id,
          child.carrier.decisionSource,
          continuation,
          child.carrier.id,
          child.state?.run,
          historicalParent,
        );
        recoveredChildren.push({ child, agent, parent });
        if (
          canonicalJson(agent.configuration as unknown as Json) !==
          canonicalJson(child.carrier.childConfiguration as unknown as Json)
        )
          throw new AgentError('run_configuration_mismatch');
        if (child.state) {
          recoveredControllers.set(child.state.run.id, new AbortController());
          recoveredBindings.set(child.state.run.id, agent.binding);
          this.retainRunBinding(child.state.run.id, agent.binding);
          if (child.state.run.isActive)
            recoveredChildren.at(-1)!.checkpoint = await this.prepareRunCheckpoint(
              child.state,
              input.subjectId,
              controller.signal,
            );
        }
      }
      const committed = await this.options.store.commitRunResume({
        expectedStoreId: input.expectedStoreId,
        lease,
        expectedConfiguration: state.run.configuration,
        checkpoint,
        childConfigurations: recoveredChildren.map(({ child, agent }) => ({
          executionId: child.carrier.id,
          configuration: agent.configuration.snapshot,
        })),
      });
      owner = committed.owner;
      this.dispatchFailures.delete(input.sessionId);
      lease = null;
      transferred = true;
      for (const { child, agent, parent, checkpoint: childCheckpoint } of recoveredChildren) {
        if (!['planned', 'dispatching', 'running'].includes(child.carrier.status)) continue;
        const resumedChild = child.state
          ? agent.restore(child, childCheckpoint, recoveredControllers.get(child.state.run.id)!)
          : child.carrier.status === 'dispatching'
            ? ('activation' as const)
            : undefined;
        const operation = await this.options.store.getCommand(child.carrier.originCommandId);
        const request = operation?.request as Record<string, Json> | undefined;
        if (
          !operation ||
          typeof request?.extensionId !== 'string' ||
          typeof request?.operationKey !== 'string'
        )
          throw new AgentError('operation_unverifiable');
        const operationTask = this.extensionHost.resumeChildOperation(
          {
            commandId: operation.id,
            executionId: child.carrier.id,
            childSessionId: child.session.id,
            sessionId: operation.sessionId,
            originStoreId: operation.originStoreId,
            extensionId: request.extensionId,
            key: request.operationKey,
          },
          parent,
          child.carrier.parentExecutionId!,
          child.carrier.decisionSource,
          agent.definition,
          resumedChild,
          groupReady,
          agent.disposeUnused,
        );
        agent.reserveForResume();
        operations.push(operationTask);
        void operationTask.catch((error) => this.stopDispatchPolling(input.sessionId, error));
      }
      for (const child of state.children ?? [])
        if (child.state && !child.state.run.isActive)
          await this.runBindingLeases.get(child.state.run.id)?.release();
      for (const key of historicalBindings.keys()) await this.runBindingLeases.get(key)?.release();
      const execution = this.executeRun(
        committed.originalCommand,
        owner,
        committed.run,
        binding,
        controller,
        { ...prepared, resumeCommandId: committed.command.id },
      );
      startGroup();
      complete(committed.command);
      await execution;
      // Host owns descendant supervision and its configuration leases. Rejoin ordinary
      // intake with this same owner; background children must not occupy the Session pump.
      await this.pumpOwned(input.sessionId, owner);
      if (this.preparationCleanupFailed) throw new AgentError('shutdown_cleanup_unconfirmed');
    } catch (error) {
      rejectGroup(error);
      controller.abort(error);
      await Promise.allSettled(operations);
      preparationError = error;
      if (!transferred && error instanceof ConfigurationPreparationCleanupError) {
        cleanupFailed = true;
        this.runResumeCleanupFailed = true;
        this.stopDispatchPolling(input.sessionId, error);
      }
      fail(error);
      if (transferred) this.stopDispatchPolling(input.sessionId, error);
    } finally {
      try {
        if (!transferred && !cleanupFailed) {
          const retainedRoot = this.runBindingLeases.has(state.run.id);
          for (const { agent } of recoveredChildren.reverse()) await agent.disposeUnused();
          for (const runId of [...recoveredBindings.keys(), ...historicalBindings.keys()])
            await this.runBindingLeases.get(runId)?.release();
          if (!retainedRoot) await dispose?.();
        }
      } catch (error) {
        cleanupFailed = true;
        this.runResumeCleanupFailed = true;
        this.stopDispatchPolling(
          input.sessionId,
          this.preparationCleanupError(preparationError, error, preparationResources!),
        );
      }
      this.runResumeControllers.delete(input.commandId);
      if (lease && !cleanupFailed) {
        try {
          await this.options.store.releaseRunResumeLease(lease);
        } catch (error) {
          this.runResumeCleanupFailed = true;
          this.stopDispatchPolling(input.sessionId, error);
        }
      }
      if (owner && !this.runResumeCleanupFailed && !this.preparationCleanupFailed)
        await this.releaseOwner(owner).catch((error) => {
          this.stopDispatchPolling(input.sessionId, error);
        });
    }
  })().finally(() => {
    this.tasks.delete(input.sessionId);
    if (
      !this.runResumeCleanupFailed &&
      !this.preparationCleanupFailed &&
      this.wakeups.delete(input.sessionId)
    )
      this.schedule(input.sessionId);
  });
  this.tasks.set(input.sessionId, task);
  void task.catch((error) => this.stopDispatchPolling(input.sessionId, error));
  return ready;
}

export async function reconcileJob(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    commandId: string;
    subjectId: string;
    sessionId: string;
    executionId: string;
    expectedResultRevision: string;
  },
): Promise<CommandRecord> {
  input = freeze(structuredClone(input));
  if (this.closing) throw new AgentError('runtime_draining');
  const prior = await this.options.store.getJobReconciliationReceipt(input);
  if (prior) return prior;
  if (this.closing) throw new AgentError('runtime_draining');
  if (this.tasks.has(input.sessionId)) throw new AgentError('job_reconciliation_busy');
  const controller = new AbortController();
  this.jobReconcileControllers.set(input.commandId, controller);
  this.controlObservation.markDirty();
  this.watchControls();
  const task = (async () => {
    let lease: import('../storage/types').JobRecoveryLease | null = null;
    let dispose: (() => Promise<void>) | undefined;
    let cleanupFailed = false;
    let preparationError: unknown;
    let preparationResources: { extension: Extension; dispose?: () => Promise<void> } | undefined;
    try {
      const execution = await this.options.store.getExecution(input.executionId);
      const session = execution && (await this.options.store.getSession(execution.sessionId));
      const workspace = session && (await this.options.store.getWorkspace(session.workspaceId));
      if (!execution || !session || !workspace || !execution.recoveryManifest)
        throw new AgentError('job_reconciliation_unavailable');
      const manifest = freeze(structuredClone(execution.recoveryManifest));
      const origin = await this.options.store.getCommand(execution.originCommandId);
      const originalRequest = origin?.request as Record<string, Json> | undefined;
      if (
        origin?.kind !== 'operation.job' ||
        origin.sessionId !== execution.sessionId ||
        origin.originStoreId !== input.expectedStoreId ||
        originalRequest?.kind !== 'operation.job' ||
        originalRequest.definitionId !== execution.definitionId ||
        originalRequest.definitionVersion !== execution.definitionVersion ||
        originalRequest.extensionId !== (manifest as { extensionId?: string }).extensionId ||
        typeof originalRequest.operationKey !== 'string' ||
        !originalRequest.operationKey ||
        originalRequest.operationKey.length > 256 ||
        originalRequest.input === undefined ||
        canonicalJson(originalRequest.input) !== canonicalJson(execution.input)
      )
        throw new AgentError('operation_unverifiable');
      const authorize = async () => {
        controller.signal.throwIfAborted();
        const decision = await this.options.authorizeJobReconcile?.({
          command: input,
          execution: freeze(structuredClone(execution)),
          manifest,
          signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        if (!decision?.allowed || !decision.revision) throw new AgentError('permission_denied');
        return freeze({
          revision: decision.revision,
          ...(decision.controlReads
            ? { controlReads: structuredClone(decision.controlReads) }
            : {}),
        });
      };
      await authorize();
      const begun = await this.options.store.beginJobReconciliation({
        ...input,
        instanceId: this.instanceId,
      });
      if (!begun.lease) return begun.command;
      lease = begun.lease;
      let extension: Extension | undefined;
      if (this.options.resolveRecoveryJobConfiguration) {
        const restored = await this.resolvePreparation(() =>
          this.options.resolveRecoveryJobConfiguration!({
            execution: freeze(structuredClone(begun.execution)),
            session: freeze(structuredClone(session)),
            workspace: freeze(structuredClone(workspace)),
            signal: controller.signal,
          }),
        );
        preparationResources = restored;
        dispose = this.preparationDisposer(restored);
        extension = sealExtension(restored.extension);
      } else {
        extension = this.extensions.find(
          (candidate) => candidate.id === (manifest as { extensionId?: string }).extensionId,
        );
      }
      controller.signal.throwIfAborted();
      const definition = extension?.jobs?.find(
        (candidate) => candidate.id === begun.execution.definitionId,
      );
      const rebuilt =
        extension && definition?.recovery && definition.reconcile
          ? {
              extensionId: extension.id,
              extensionVersion: extension.version,
              adapterId: definition.id,
              adapterVersion: definition.version,
              inputSchema: definition.inputSchema,
              resources: (definition.resources ?? null) as Json,
              recovery: definition.recovery,
            }
          : null;
      const authorization = await authorize();
      await this.options.store.markJobReconciliationDispatch({
        expectedStoreId: input.expectedStoreId,
        lease,
        authorization,
        expectedRecoveryManifest: manifest,
      });
      let receipt: import('../storage/types').JobReconciliationReceipt = {
        executionId: execution.id,
        resultRevision: execution.resultRevision,
        outcome: 'unresolved',
        supervision: 'unknown',
        result: null,
        evidence: null,
        reason: 'job_recovery_definition_unavailable',
        evidenceSource: 'adapter_reconcile',
      };
      if (rebuilt && canonicalJson(rebuilt) === canonicalJson(manifest)) {
        try {
          controller.signal.throwIfAborted();
          const observed = await definition!.reconcile!(
            freeze(structuredClone(begun.execution.reference)),
            Object.freeze({
              sessionId: begun.execution.sessionId,
              executionId: begun.execution.id,
              originalStoreId: begun.execution.originStoreId,
              originalResultRevision: begun.execution.resultRevision,
              originalInput: freeze(structuredClone(begun.execution.input)),
              originalCommandId: origin.id,
              operationKey: originalRequest.operationKey,
              definitionId: begun.execution.definitionId,
              definitionVersion: begun.execution.definitionVersion,
              signal: controller.signal,
            }),
          );
          controller.signal.throwIfAborted();
          const value = freeze(structuredClone(observed));
          if (
            !value ||
            typeof value !== 'object' ||
            Buffer.byteLength(canonicalJson(value as Json)) > 1048576
          )
            throw new AgentError('job_reconciliation_result_invalid');
          if (value.status === 'unavailable') {
            if (
              Object.keys(value).some((key) => !['status', 'reason'].includes(key)) ||
              typeof value.reason !== 'string' ||
              !value.reason ||
              value.reason.length > 4096
            )
              throw new AgentError('job_reconciliation_result_invalid');
            receipt.reason = value.reason;
          } else if (value.status === 'observed') {
            if (
              Object.keys(value).some(
                (key) => !['status', 'result', 'supervision', 'evidence'].includes(key),
              ) ||
              !['ended', 'running', 'unknown'].includes(value.supervision) ||
              value.evidence === undefined
            )
              throw new AgentError('job_reconciliation_result_invalid');
            const result = value.result;
            if (
              result !== null &&
              (!result ||
                typeof result !== 'object' ||
                Array.isArray(result) ||
                !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(result.outcome) ||
                typeof result.content !== 'string' ||
                (result.artifactRefs !== undefined && !Array.isArray(result.artifactRefs)) ||
                (result.modelContent !== undefined &&
                  (result.modelContent?.kind !== 'artifact' ||
                    result.modelContent.encoding !== 'utf-8' ||
                    !result.modelContent.reference ||
                    Object.keys(result.modelContent).some(
                      (key) => !['kind', 'reference', 'encoding'].includes(key),
                    ))) ||
                Object.keys(result).some(
                  (key) =>
                    !['outcome', 'content', 'details', 'artifactRefs', 'modelContent'].includes(
                      key,
                    ),
                ))
            )
              throw new AgentError('job_reconciliation_result_invalid');
            if (result?.modelContent || result?.artifactRefs?.length) {
              const references = [
                ...(result.artifactRefs ?? []),
                ...(result.modelContent ? [result.modelContent.reference] : []),
              ];
              if (references.length > 64) throw new AgentError('artifact_references_too_large');
              for (const ref of references) {
                if (!ref.scope) throw new AgentError('artifact_scope_required');
                const original = await this.options.store.getArtifactReference({
                  expectedStoreId: input.expectedStoreId,
                  sessionId: execution.sessionId,
                  subjectId: input.subjectId,
                  refId: ref.id,
                  scope: ref.scope,
                });
                if (!original || original.mediaType !== ref.mediaType || original.size !== ref.size)
                  throw new AgentError('artifact_reference_invalid');
                if (ref === result.modelContent?.reference) {
                  if (
                    result.modelContent.kind !== 'artifact' ||
                    result.modelContent.encoding !== 'utf-8'
                  )
                    throw new AgentError('model_content_invalid');
                  await this.readBody(original, controller.signal, input.expectedStoreId);
                }
              }
            }
            receipt = {
              ...receipt,
              supervision: value.supervision,
              result: result as Json,
              evidence: value.evidence,
              outcome:
                value.supervision === 'ended' && result && result.outcome !== 'outcome_unknown'
                  ? 'verified'
                  : 'unresolved',
              reason:
                value.supervision === 'ended' && result && result.outcome !== 'outcome_unknown'
                  ? null
                  : 'job_reconciliation_unconfirmed',
            };
          } else throw new AgentError('job_reconciliation_result_invalid');
        } catch (error) {
          receipt.reason = error instanceof AgentError ? error.code : 'job_reconciliation_failed';
        }
      }
      controller.signal.throwIfAborted();
      return await this.options.store.finishJobReconciliation({
        expectedStoreId: input.expectedStoreId,
        lease,
        authorization,
        receipt,
      });
    } catch (error) {
      preparationError = error;
      if (error instanceof ConfigurationPreparationCleanupError) {
        cleanupFailed = true;
        this.jobReconcileCleanupFailed = true;
        this.stopDispatchPolling(input.sessionId, error);
      }
      throw error;
    } finally {
      try {
        await dispose?.();
      } catch (error) {
        cleanupFailed = true;
        this.jobReconcileCleanupFailed = true;
        this.stopDispatchPolling(
          input.sessionId,
          this.preparationCleanupError(preparationError, error, preparationResources!),
        );
      } finally {
        this.jobReconcileControllers.delete(input.commandId);
        if (lease && !cleanupFailed) {
          try {
            await this.options.store.releaseJobRecoveryLease(lease);
          } catch (error) {
            this.jobReconcileCleanupFailed = true;
            this.stopDispatchPolling(input.sessionId, error);
          }
        }
      }
    }
  })().finally(() => this.tasks.delete(input.sessionId));
  const owned = task.then(
    () => {},
    () => {},
  );
  this.tasks.set(input.sessionId, owned);
  return task;
}

export async function resumeJobReport(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    commandId: string;
    subjectId: string;
    sessionId: string;
    reportCommandId: string;
  },
): Promise<CommandRecord> {
  input = freeze(structuredClone(input));
  if (this.closing) throw new AgentError('runtime_draining');
  if ((await this.options.store.getMetadata()).storeId !== input.expectedStoreId)
    throw new AgentError('store_identity_mismatch');
  const report = await this.options.store.getCommand(input.reportCommandId);
  if (
    report?.kind !== 'job.report' ||
    report.sessionId !== input.sessionId ||
    report.subjectId !== input.subjectId ||
    report.originStoreId !== input.expectedStoreId
  )
    throw new AgentError('report_recovery_unavailable');
  const parent = await this.options.store.getRun(
    (report.request as { parentRunId: string }).parentRunId,
  );
  if (
    !parent ||
    parent.sessionId !== input.sessionId ||
    parent.originStoreId !== input.expectedStoreId
  )
    throw new AgentError('report_recovery_unavailable');
  await this.options.store.verifyJobReportRecovery({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    reportCommandId: report.id,
    recovery: {
      commandId: input.commandId,
      subjectId: input.subjectId,
      expectedConfiguration: parent.configuration,
    },
  });
  const previous = await this.options.store.getCommand(input.commandId);
  if (previous) {
    if (
      previous.kind !== 'job.report.resume' ||
      previous.sessionId !== input.sessionId ||
      previous.subjectId !== input.subjectId ||
      previous.originStoreId !== input.expectedStoreId ||
      canonicalJson(previous.request) !==
        canonicalJson({
          kind: 'job.report.resume',
          originalReportCommandId: report.id,
          expectedConfiguration: parent.configuration,
        })
    )
      throw new AgentError('command_conflict');
    return previous;
  }
  if (this.tasks.has(input.sessionId)) throw new AgentError('report_recovery_busy');
  const controller = new AbortController();
  this.reportRecoveryPreparations.add(controller);
  let complete!: (value: CommandRecord) => void;
  let fail!: (error: unknown) => void;
  const ready = new Promise<CommandRecord>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });
  const task = (async () => {
    let owner: OwnerRef | null = null;
    let bindingTransferred = false;
    let cleanupFailed = false;
    let preparationError: unknown;
    let preparationResources: RunConfiguration | undefined;
    let dispose: (() => Promise<void>) | undefined;
    try {
      const session = await this.options.store.getSession(input.sessionId);
      if (session && (session.parentSessionId !== null || session.rootSessionId !== session.id))
        throw new AgentError('group_root_required');
      if (
        !session ||
        [...this.active.values()].some((work) => work.owner.sessionId === session.rootSessionId) ||
        (session.rootSessionId !== session.id && this.tasks.has(session.rootSessionId))
      )
        throw new AgentError('report_recovery_busy');
      owner = await this.options.store.acquireSessionOwner(session.rootSessionId, this.instanceId);
      if (!owner) throw new AgentError('owner_busy');
      const workspace = await this.options.store.getWorkspace(session.workspaceId);
      const origin = await this.options.store.getCommand(parent.originCommandId);
      if (!workspace || !origin) throw new AgentError('report_recovery_unavailable');
      controller.signal.throwIfAborted();
      let model = this.options.model,
        modelId =
          (origin.request as { modelId?: string }).modelId ?? this.options.modelId ?? 'fixed';
      let catalogue = this.runDefinitions();
      let snapshot: Json = null;
      let limit: number | undefined;
      let binding: Partial<RunBinding> = {
        afterTurn: this.options.afterTurn,
        compressor: sealCompressor(this.options.compressor),
        authorizationCheck: this.defaultChecker,
        initializeRequirements: this.options.initializeRunRequirements,
      };
      if (this.options.resolveRecoveryRunConfiguration) {
        const resolved = await this.resolvePreparation(() =>
          this.options.resolveRecoveryRunConfiguration!({
            command: freeze(structuredClone(origin)),
            run: freeze(structuredClone(parent)),
            session: freeze(structuredClone(session)),
            workspace: freeze(structuredClone(workspace)),
            signal: controller.signal,
          }),
        );
        preparationResources = resolved;
        dispose = this.preparationDisposer(resolved);
        controller.signal.throwIfAborted();
        model = resolved.model;
        modelId = resolved.modelId;
        limit = resolved.maxConcurrentSubagents;
        catalogue = this.runDefinitions(
          resolved.extensions,
          resolved.toolIds,
          resolved.modelHiddenToolIds,
          resolved.toolBehaviors,
        );
        snapshot = structuredClone(resolved.snapshot);
        binding = {
          ...binding,
          modelHiddenToolIds:
            resolved.modelHiddenToolIds && Object.freeze([...resolved.modelHiddenToolIds]),
          sources: sealSources(resolved.sources),
          permissions: resolved.permissions,
          conditions: resolved.conditions,
          initializeRequirements: resolved.initializeRequirements ?? binding.initializeRequirements,
          readStepCapabilities: resolved.readStepCapabilities,
          nativeWebSearch: resolved.nativeWebSearch,
          afterTurn: resolved.afterTurn ?? binding.afterTurn,
          compressor: sealCompressor(resolved.compressor ?? binding.compressor),
          authorizationCheck: sealAuthorizationCheck(
            resolved.authorizationCheck ?? this.defaultChecker,
          ),
        };
      } else if (this.options.resolveRunConfiguration) {
        throw new AgentError('report_recovery_binding_unavailable');
      }
      if (!model) throw new AgentError('report_recovery_binding_unavailable');
      const checker = binding.authorizationCheck;
      const configuration = this.configurationSnapshot(
        modelId,
        {
          ...(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
            ? snapshot
            : { value: snapshot }),
          authorizationCheck: checker
            ? {
                id: checker.id,
                version: checker.version,
                modelId: checker.modelId,
                timeoutMs: checker.timeoutMs ?? defaultAuthorizationCheckTimeoutMs,
              }
            : null,
        },
        catalogue.definitions,
        limit,
        catalogue.extensionIds,
        catalogue.extensions,
        binding.permissions,
        catalogue.toolBehaviors,
        checker,
        this.sealedSessionChildCapacity(parent.configuration),
      );
      if (canonicalJson(configuration) !== canonicalJson(parent.configuration))
        throw new AgentError('report_configuration_mismatch');
      const carrier = await this.options.store.getExecution(
        (report.request as { executionId: string }).executionId,
      );
      const fact = carrier?.afterTurn as {
        sourceExecutionId: string;
        configuration: ChildConfiguration;
      } | null;
      const source = fact && (await this.options.store.getExecution(fact.sourceExecutionId));
      let authorization: import('../storage/types').AfterTurnAuthorization | null = null;
      if (fact && source && binding.afterTurn) {
        const decision = await binding.afterTurn.authorize({
          phase: 'apply',
          command: freeze(structuredClone(origin)),
          run: freeze(structuredClone(parent)),
          session: freeze(structuredClone(session)),
          execution: freeze(structuredClone(source)),
          configuration: freeze(structuredClone(fact.configuration)),
          signal: controller.signal,
        });
        if (decision.allowed)
          authorization = {
            revision: decision.revision,
            ...(decision.controlReads ? { controlReads: decision.controlReads } : {}),
          };
      }
      controller.signal.throwIfAborted();
      const applied = await this.receiveResultWithReceipt({
        expectedStoreId: input.expectedStoreId,
        owner,
        commandId: report.id,
        authorization,
        carriedMessageIds:
          (carrier?.afterTurn as { kind?: string } | null)?.kind === 'agent_completion'
            ? await this.carriedAgentMessageIds(report, carrier!, controller.signal)
            : [],
        recovery: {
          commandId: input.commandId,
          subjectId: input.subjectId,
          expectedConfiguration: configuration,
        },
      });
      const receipt = await this.options.store.getCommand(input.commandId);
      if (!receipt) throw new AgentError('report_recovery_receipt_missing');
      this.dispatchFailures.delete(input.sessionId);
      this.reportRecoveryPreparations.delete(controller);
      complete(receipt);
      if (applied.run && applied.started) {
        bindingTransferred = true;
        await this.executeRun(
          applied.command,
          owner,
          applied.run,
          {
            ...binding,
            model,
            modelId,
            definitions: catalogue.definitions,
            jobs: catalogue.jobs,
            toolBehaviors: catalogue.toolBehaviors,
            extensions: catalogue.extensions,
            dispose,
          },
          controller,
        );
      }
    } catch (error) {
      preparationError = error;
      if (!bindingTransferred && error instanceof ConfigurationPreparationCleanupError) {
        cleanupFailed = true;
        this.reportRecoveryCleanupFailed = true;
        this.stopDispatchPolling(input.sessionId, error);
      }
      fail(error);
    } finally {
      this.reportRecoveryPreparations.delete(controller);
      try {
        if (!bindingTransferred) await dispose?.();
      } catch (error) {
        // A failed release remains a local cleanup fact, never successful disposal.
        // Do not replay an arbitrary host disposer during shutdown.
        cleanupFailed = true;
        this.reportRecoveryCleanupFailed = true;
        this.stopDispatchPolling(
          input.sessionId,
          this.preparationCleanupError(preparationError, error, preparationResources!),
        );
      } finally {
        if (owner && !cleanupFailed)
          await this.releaseOwner(owner).catch((error) =>
            this.stopDispatchPolling(input.sessionId, error),
          );
      }
    }
  })().finally(() => {
    this.tasks.delete(input.sessionId);
    if (this.wakeups.delete(input.sessionId)) this.schedule(input.sessionId);
  });
  this.tasks.set(input.sessionId, task);
  // The original caller waits only for preparation and the atomic recovery receipt.
  // The owned task remains live through Model execution and binding disposal.
  void task.catch((error) => this.stopDispatchPolling(input.sessionId, error));
  return ready;
}
