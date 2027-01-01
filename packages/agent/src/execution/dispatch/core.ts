import { fileURLToPath } from 'node:url';
import { type InstructionDiscovery, instructionToolKind } from '../../context';
import type {
  AuthorizationRequest,
  JobDefinition,
  JobHandle,
  ResourceRequest,
  ToolResult,
} from '../../extensions';
import { canonicalJson, semanticDigest } from '../../json';
import { adapterGrantScope } from '../../permission-grants';
import { InputSchemaCompiler } from '../../schema-cache';
import type { ExecutionAdmission, Store } from '../../storage/port';
import {
  AgentError,
  type Json,
  type RequirementEvaluation,
  type RequirementRecordRead,
  type RequirementRef,
} from '../../storage/types';
import { AuthorizationRefreshRequired, InstructionRefresh } from '../authorization-refresh';
import { type AcceptedAuthorization, type AdmissionPhase, InteractionGate } from '../interactions';
import { type ExecutionResources, Semaphore } from '../resources';
import { shellReviewHost } from '../review-context-facts';
import { acceptedNativeFileTarget, independentRead } from '../tool-dispatch-admission';
import * as actionOps from './action';
import {
  ConditionSnapshotChangedError,
  type ExecutionOptions,
  InputProcessingDecidedAdmission,
  identity,
  type RequirementObservation,
  type ResultArtifactValidation,
  type ToolScope,
} from './contracts';
import * as jobOps from './job';
import * as modelOps from './model';
import * as toolOps from './tool';

function workIdentity(scope: ToolScope) {
  const owner = 'run' in scope ? scope.run : scope.command;
  return { rootWorkCommandId: owner.rootWorkCommandId, rootWorkSeq: owner.rootWorkSeq };
}

export class UnifiedExecution {
  readonly validator = new InputSchemaCompiler();
  readonly options: ExecutionOptions;
  readonly interactions: InteractionGate;
  readonly authorizationDecisions = new Map<string, AcceptedAuthorization>();
  private readonly toolSettlements = new Map<string, Semaphore>();
  private readonly jobAuthorizationTimes = new Map<string, number | null>();
  readonly unconfirmedJobs = new Map<
    string,
    { definition: JobDefinition; handle?: JobHandle; release: () => void | Promise<void> }
  >();
  constructor(options: ExecutionOptions) {
    this.options = options;
    this.interactions = new InteractionGate(
      options.store,
      options.permissions,
      options.waitForChange,
    );
  }
  async validateResultArtifacts(
    scope: ToolScope,
    result: ToolResult,
    validation: ResultArtifactValidation = { verified: new Map() },
  ) {
    // A model body is separate from the attachment list and its count limit.
    if (result.modelContent) {
      if (
        result.modelContent.kind !== 'artifact' ||
        result.modelContent.encoding !== 'utf-8' ||
        !this.options.validateArtifacts
      )
        throw new AgentError('model_content_invalid');
      await this.options.validateArtifacts(scope, [result.modelContent.reference], validation);
    }
    if (result.artifactRefs?.length) {
      if (!this.options.validateArtifacts) throw new AgentError('artifact_references_unavailable');
      await this.options.validateArtifacts(scope, result.artifactRefs, validation);
    }
  }

  interactionScope(scope: ToolScope, executionId: string) {
    return {
      artifacts: this.options.artifacts,
      reviewDetails: async (request: AuthorizationRequest) => {
        const definition = this.options.reviewDefinition?.(scope, request);
        let project: string | undefined;
        try {
          project = (await this.options.store.getWorkspace(scope.workspaceId))?.rootUri;
        } catch {
          // Optional reviewer evidence must not alter the existing dispatch policy.
        }
        const root = scope.bindings?.executionRoot?.effectiveRootUri ?? project;
        const path = (uri?: string) => {
          try {
            return uri?.startsWith('file:') ? fileURLToPath(uri) : undefined;
          } catch {
            return undefined;
          }
        };
        return {
          definition,
          projectRoot: path(project),
          executionRoot: path(root),
          ...(request.definitionId === 'shell.command'
            ? { shellHost: shellReviewHost(scope.bindings?.capabilitySnapshot) }
            : {}),
        };
      },
      expectedStoreId: identity(scope).originStoreId,
      owner: scope.owner,
      executionId,
      signal: scope.signal,
      resourcesHeldByAncestor:
        'resourcesHeldByAncestor' in scope && scope.resourcesHeldByAncestor === true,
      requiredRefs: 'run' in scope ? scope.run.requirements : (scope.requirements ?? []),
      requirements: () => this.requirements(scope, 'dispatch', executionId),
      checkFreshness: scope.checkFreshness,
      checkpoint: scope.checkpoint,
      ...('run' in scope && scope.fileEditBatch ? { fileEditBatch: scope.fileEditBatch } : {}),
      ...(this.options.authorizeParent
        ? {
            authorizeParent: (
              request: AuthorizationRequest,
              decision: import('../../extensions').PermissionDecision,
              parentExecutionId: string | null,
            ) => this.options.authorizeParent!(scope, request, decision, parentExecutionId),
          }
        : {}),
      ...(this.options.sealApprovalRequest
        ? {
            sealApprovalRequest: (request: Json) =>
              this.options.sealApprovalRequest!(scope, executionId, request),
          }
        : {}),
      ...(this.options.verifyApprovalRequest
        ? {
            verifyApprovalRequest: (saved: Json, actual: Json) =>
              this.options.verifyApprovalRequest!(scope, executionId, saved, actual),
          }
        : {}),
    };
  }
  interactionRequesterWithReceipt(
    scope: ToolScope,
    executionId: string,
    resources?: ResourceRequest,
  ) {
    const gate = scope.bindings?.permissions
      ? new InteractionGate(
          this.options.store,
          scope.bindings.permissions,
          this.options.waitForChange,
        )
      : this.interactions;
    return gate.informationRequester({
      ...this.interactionScope(scope, executionId),
      informationResourcesHeld: !!(
        resources?.slot ||
        ('resourcesHeldByAncestor' in scope && scope.resourcesHeldByAncestor)
      ),
    });
  }
  postRootQuestion(scope: ToolScope, executionId: string, resources?: ResourceRequest) {
    const gate = scope.bindings?.permissions
      ? new InteractionGate(
          this.options.store,
          scope.bindings.permissions,
          this.options.waitForChange,
        )
      : this.interactions;
    const post = gate.informationRequester(
      {
        ...this.interactionScope(scope, executionId),
        informationResourcesHeld: !!(
          resources?.slot ||
          ('resourcesHeldByAncestor' in scope && scope.resourcesHeldByAncestor)
        ),
      },
      true,
    );
    return {
      postQuestion: (request: Json) => post({ kind: 'question', request }),
      postQuestions: (requests: readonly Json[]) =>
        post({ kind: 'question', request: null, requests }),
    };
  }
  /** Timing only. Undefined before admission, null during review, then the time
   * it settled. A Job waiting for a resource may still be planned afterwards. */
  jobAuthorizationTime(executionId: string) {
    return this.jobAuthorizationTimes.get(executionId);
  }
  async authorize(
    scope: ToolScope,
    request: AuthorizationRequest,
    source: Json,
    final = false,
    onDirectRead?: () => void,
    onAdmissionPhase?: (phase: AdmissionPhase) => void,
  ): Promise<AcceptedAuthorization> {
    const gate = scope.bindings?.permissions
      ? new InteractionGate(
          this.options.store,
          scope.bindings.permissions,
          this.options.waitForChange,
        )
      : this.interactions;
    const previousPolicy = this.authorizationDecisions.get(request.executionId);
    const executionConfirmation = previousPolicy?.executionConfirmation;
    const admission = request.kind === 'tool' && 'run' in scope ? scope.toolAdmission : undefined;
    const jobAdmission = request.kind === 'job' && !final;
    if (jobAdmission) this.jobAuthorizationTimes.set(request.executionId, null);
    return gate
      .authorize(
        {
          ...this.interactionScope(scope, request.executionId),
          final,
          onDirectRead,
          onAdmissionPhase,
          ...(!final && (admission?.read || admission?.review) ? { readAdmission: admission } : {}),
          ...(executionConfirmation
            ? { executionConfirmation: { proof: executionConfirmation } }
            : this.options.prepareExecutionConfirmation
              ? {
                  prepareExecutionConfirmation: (execution: ExecutionAdmission) =>
                    this.options.prepareExecutionConfirmation!(scope, request, execution),
                }
              : {}),
          previousPolicy: previousPolicy?.executionConfirmation ? undefined : previousPolicy,
        },
        request,
        source,
      )
      .then((decision) => {
        // Once another call can pass, each approval, refresh and final
        // authorization must independently confirm the same physical slot.
        const released = admission?.review?.releasedTarget;
        if (
          released &&
          acceptedNativeFileTarget(decision, request.definitionId, request.definitionVersion) !==
            released
        )
          throw new AgentError('file_dispatch_scope_changed');
        this.authorizationDecisions.set(request.executionId, decision);
        return decision;
      })
      .finally(() => {
        if (jobAdmission) this.jobAuthorizationTimes.set(request.executionId, Date.now());
      });
  }
  resetAuthorizationForRefresh(executionId: string): void {
    // A mode refresh discards permission authority, not the original human fact.
    // authorize passes only this proof onward and always observes current policy.
    if (!this.authorizationDecisions.get(executionId)?.executionConfirmation)
      this.authorizationDecisions.delete(executionId);
  }
  async liveScope<T extends ToolScope, R>(
    scope: T,
    executionId: string,
    work: (scope: T) => Promise<R>,
  ): Promise<R> {
    const controller = new AbortController();
    const abort = () => controller.abort(scope.signal.reason);
    scope.signal.addEventListener('abort', abort, { once: true });
    if (scope.signal.aborted) abort();
    const bound = { ...scope, signal: controller.signal } as T;
    const release = this.options.onLiveExecution?.(executionId, bound, controller);
    try {
      return await work(bound);
    } finally {
      this.jobAuthorizationTimes.delete(executionId);
      this.authorizationDecisions.delete(executionId);
      release?.();
      scope.signal.removeEventListener('abort', abort);
    }
  }
  async requirements(
    scope: ToolScope,
    phase: 'dispatch' | 'completion',
    executionId?: string,
    allowUnsatisfied = false,
  ): Promise<RequirementEvaluation[]> {
    return (await this.requirementEvaluation(scope, phase, executionId, allowUnsatisfied))
      .evaluations;
  }
  async requirementEvaluation(
    scope: ToolScope,
    phase: 'dispatch' | 'completion',
    executionId?: string,
    allowUnsatisfied = false,
  ): Promise<{ evaluations: RequirementEvaluation[]; observation: RequirementObservation }> {
    for (;;) {
      scope.signal.throwIfAborted();
      try {
        return await this.evaluateRequirements(scope, phase, executionId, allowUnsatisfied);
      } catch (error) {
        if (!(error instanceof ConditionSnapshotChangedError)) throw error;
        // A concurrent writer invalidated this read-only evaluation. Yield and re-read
        // current facts; never replay a Model, Tool, approval or external effect.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  }
  async evaluateRequirements(
    scope: ToolScope,
    phase: 'dispatch' | 'completion',
    executionId?: string,
    allowUnsatisfied = false,
  ) {
    if ('run' in scope) {
      const current = await this.options.store.readRunRequirements(scope.run.id);
      if (!current) throw new AgentError('run_not_found');
      // New obligations strengthen future boundaries; a stale in-memory Run cannot omit them.
      scope.run.requirements = current;
    }
    const references = (
      'run' in scope ? scope.run.requirements : (scope.requirements ?? [])
    ).filter((ref) => ref.phase === phase || ref.phase === 'both');
    const observedRecords = new Map<string, RequirementObservation['records'][number]>();
    const observeRecord = (reference: RequirementRef, read: RequirementRecordRead) => {
      const key = JSON.stringify([reference.extensionId, reference.sessionId, read.key]);
      const previous = observedRecords.get(key)?.read;
      if (
        previous &&
        (previous.revision !== read.revision || previous.originStoreId !== read.originStoreId)
      )
        // Different requirements can depend on the same record. Preserve every
        // dependency by restarting this pure evaluation when their snapshots differ.
        throw new ConditionSnapshotChangedError();
      observedRecords.set(key, {
        extensionId: reference.extensionId,
        sessionId: reference.sessionId,
        read: structuredClone(read),
      });
    };
    for (const reference of references) {
      scope.signal.throwIfAborted();
      const record = await this.options.store.getExtensionRecord({
        extensionId: reference.extensionId,
        sessionId: reference.sessionId,
        key: reference.recordKey,
      });
      observeRecord(reference, {
        key: reference.recordKey,
        revision: record?.revision ?? null,
        originStoreId: record?.originStoreId ?? null,
      });
    }
    if (!references.length)
      return {
        evaluations: [],
        observation: { phase, references: [], records: [], safety: [] },
      };
    const fallback = scope.bindings?.conditions ?? this.options.conditions;
    const providers = new Map(
      (scope.bindings?.extensions ?? [])
        .filter((extension) => extension.conditions)
        .map((extension) => [extension.id, extension.conditions!]),
    );
    const conditions: import('../../extensions').NecessaryConditions = {
      evaluate: async (refs, stage, context) => {
        const evaluations: RequirementEvaluation[] = [];
        const remaining: RequirementRef[] = [];
        for (const namespace of new Set(
          refs
            .filter((ref) => ref.evaluationProvider === 'extension')
            .map((ref) => ref.extensionId),
        )) {
          const group = refs.filter(
            (ref) => ref.evaluationProvider === 'extension' && ref.extensionId === namespace,
          );
          const provider = providers.get(namespace);
          if (!provider) throw new AgentError('necessary_condition_implementation_missing');
          const scoped = context
            ? {
                ...context,
                forRequirement: (reference: RequirementRef) => {
                  if (
                    !group.some(
                      (ref) =>
                        canonicalJson(ref as unknown as Json) ===
                        canonicalJson(reference as unknown as Json),
                    )
                  )
                    throw new AgentError('requirement_scope_mismatch');
                  return context.forRequirement(reference);
                },
              }
            : undefined;
          evaluations.push(...(await provider.evaluate(group, stage, scoped)));
        }
        remaining.push(...refs.filter((ref) => ref.evaluationProvider !== 'extension'));
        if (remaining.length) {
          if (!fallback) throw new AgentError('necessary_condition_implementation_missing');
          evaluations.push(...(await fallback.evaluate(remaining, stage, context)));
        }
        return evaluations;
      },
    };
    if (!conditions) throw new AgentError('necessary_condition_implementation_missing');
    const referenceKey = (ref: RequirementRef) => canonicalJson(ref as unknown as Json);
    const readSets = new Map<string, Map<string, RequirementRecordRead>>();
    const safetySets = new Map<
      string,
      import('../../storage/types').RequirementExecutionSafetyRead[]
    >();
    const execution = executionId
      ? await this.options.store.readExecutionAdmission(executionId)
      : null;
    const work = identity(scope);
    if (executionId && (!execution || execution.sessionId !== work.sessionId))
      throw new AgentError('requirement_scope_mismatch');
    const evaluations = await conditions.evaluate(
      references,
      phase,
      this.options.conditionContext
        ? {
            boundary: Object.freeze({
              sessionId: work.sessionId,
              runId: work.runId,
              executionId: execution?.id ?? null,
              kind: execution?.kind ?? null,
              definitionId: execution?.definitionId ?? null,
              definitionVersion: execution?.definitionVersion ?? null,
              attempt: execution?.attempt ?? null,
            }),
            forRequirement: async (reference) => {
              const key = referenceKey(reference);
              if (!references.some((candidate) => referenceKey(candidate) === key))
                throw new AgentError('requirement_scope_mismatch');
              let reads = readSets.get(key);
              if (!reads) {
                reads = new Map();
                readSets.set(key, reads);
              }
              const boundary =
                execution?.kind === 'tool' && execution.runId === reference.runId
                  ? execution.id
                  : undefined;
              const prepared = await this.options.conditionContext!(
                scope,
                reference,
                (record, recordKey) => {
                  if (!reads!.has(recordKey) && reads!.size >= 64)
                    throw new AgentError('requirement_read_set_invalid');
                  const read = {
                    key: recordKey,
                    revision: record?.revision ?? null,
                    originStoreId: record?.originStoreId ?? null,
                  };
                  const previous = reads!.get(recordKey);
                  if (
                    previous &&
                    canonicalJson(previous as unknown as Json) !==
                      canonicalJson(read as unknown as Json)
                  )
                    throw new ConditionSnapshotChangedError();
                  reads!.set(recordKey, read);
                  observeRecord(reference, read);
                },
                boundary,
              );
              if (!prepared.readRunExecutionSafety) return prepared;
              return {
                ...prepared,
                readRunExecutionSafety: async (runId: string) => {
                  if (runId !== reference.runId)
                    throw new AgentError('execution_safety_scope_denied');
                  const fact = await prepared.readRunExecutionSafety!(runId);
                  const observed = {
                    runId,
                    excludedExecutionId: fact.excludedExecutionId,
                    revision: fact.revision,
                    unconfirmed: fact.unconfirmed,
                  };
                  const prior = safetySets.get(key)?.[0];
                  if (
                    prior &&
                    canonicalJson(prior as unknown as Json) !==
                      canonicalJson(observed as unknown as Json)
                  )
                    throw new ConditionSnapshotChangedError();
                  safetySets.set(key, [observed]);
                  return fact;
                },
              };
            },
          }
        : undefined,
    );
    if (
      evaluations.length !== references.length ||
      evaluations.some(
        (item) =>
          !(
            allowUnsatisfied && phase === 'completion'
              ? ['satisfied', 'waived', 'unsatisfied']
              : ['satisfied', 'waived']
          ).includes(item.outcome),
      )
    )
      throw new AgentError('necessary_condition_unsatisfied');
    const prepared = evaluations.map((original) => {
      const safety = safetySets.get(referenceKey(original.requirement));
      if (
        original.executionSafetyReads !== undefined &&
        canonicalJson(original.executionSafetyReads as unknown as Json) !==
          canonicalJson((safety ?? []) as unknown as Json)
      )
        throw new AgentError('requirement_read_set_invalid');
      const evaluation = safety ? { ...original, executionSafetyReads: safety } : original;
      const reads = readSets.get(referenceKey(evaluation.requirement));
      if (!reads?.size) return evaluation;
      const merged = new Map(reads);
      for (const read of evaluation.recordReads ?? []) {
        const actual = merged.get(read.key);
        if (
          actual &&
          canonicalJson(actual as unknown as Json) !== canonicalJson(read as unknown as Json)
        )
          throw new AgentError('necessary_condition_snapshot_changed');
        merged.set(read.key, read);
      }
      return { ...evaluation, recordReads: [...merged.values()] };
    });
    return {
      evaluations: prepared,
      observation: {
        phase,
        references: structuredClone(references),
        records: [...observedRecords.values()],
        safety: references.flatMap((requirement) =>
          (safetySets.get(referenceKey(requirement)) ?? []).map((read) => ({
            requirement: structuredClone(requirement),
            read: structuredClone(read),
          })),
        ),
      },
    };
  }
  async requirementsChanged(
    scope: ToolScope,
    observation: RequirementObservation,
  ): Promise<boolean> {
    const work = identity(scope);
    if ('run' in scope) {
      const current = await this.options.store.readRunRequirements(scope.run.id);
      const refs = (current ?? []).filter(
        (ref) => ref.phase === observation.phase || ref.phase === 'both',
      );
      const keys = (values: RequirementRef[]) =>
        values.map((value) => canonicalJson(value as unknown as Json)).sort();
      if (canonicalJson(keys(refs)) !== canonicalJson(keys(observation.references))) return true;
    }
    for (const { extensionId, sessionId, read } of observation.records) {
      scope.signal.throwIfAborted();
      const current = await this.options.store.getExtensionRecord({
        extensionId,
        sessionId,
        key: read.key,
      });
      if (
        (current?.revision ?? null) !== read.revision ||
        (current?.originStoreId ?? null) !== read.originStoreId
      )
        return true;
    }
    const command = observation.safety.length
      ? await this.options.store.getCommand(work.originCommandId)
      : null;
    for (const { requirement, read } of observation.safety) {
      scope.signal.throwIfAborted();
      if (!command) throw new AgentError('command_not_found');
      const current = await this.options.store.readRunExecutionSafety({
        expectedStoreId: work.originStoreId,
        sessionId: requirement.sessionId,
        subjectId: command.subjectId,
        runId: requirement.runId,
        ...(read.excludedExecutionId ? { excludeExecutionId: read.excludedExecutionId } : {}),
      });
      if (current.revision !== read.revision || current.unconfirmed !== read.unconfirmed)
        return true;
    }
    return false;
  }
  async prepare(
    scope: ToolScope,
    input: {
      executionId: string;
      stepId: string;
      callId: string;
      kind: 'model' | 'tool' | 'job';
      definitionId: string;
      definitionVersion: string;
      input: Json;
      decisionSource: Json;
      modelMetadata?: Json;
      cancelWithParent?: boolean;
    },
  ) {
    const work = identity(scope);
    return this.options.store.planExecution({
      ...input,
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      sessionId: work.sessionId,
      runId: work.runId,
      originCommandId: work.originCommandId,
      ...(!('run' in scope) && scope.parentExecutionId
        ? { parentExecutionId: scope.parentExecutionId }
        : {}),
      ...(!('run' in scope) && scope.cancelWithParent !== undefined
        ? { cancelWithParent: scope.cancelWithParent }
        : {}),
    });
  }
  /** Reacquire only before dispatch; completed/unknown effects never enter this loop. */
  async acquireDispatch<Prepared = undefined>(
    scope: ToolScope,
    executionId: string,
    definitionId: string,
    definitionVersion: string,
    input: Json,
    source: Json,
    resources: Parameters<ExecutionResources['acquire']>[0],
    options: {
      kind?: AuthorizationRequest['kind'];
      onStoreCancellation?: () => void;
      admit?: (signal: AbortSignal) => Promise<(() => void) | undefined>;
      hostAuthorization?: AcceptedAuthorization;
      prepare?: () => Promise<Prepared>;
      onJobDiagnosticPhase?: (
        phase:
          | AdmissionPhase
          | 'policyResolved'
          | 'resourcesReady'
          | 'authorizationResolved'
          | 'storeDispatchStarted',
      ) => void;
    } = {},
  ) {
    const {
      kind = 'tool',
      onStoreCancellation,
      admit,
      hostAuthorization,
      prepare,
      onJobDiagnosticPhase,
    } = options;
    const work = identity(scope);
    // No adapter can run here. Assemble the host context ahead of the gate so
    // a direct read has no asynchronous preparation between authorization and commit.
    const immediate =
      !resources?.slot &&
      !admit &&
      !hostAuthorization &&
      definitionVersion === '1' &&
      ((kind === 'tool' && definitionId === 'shell.execute') ||
        (kind === 'job' && definitionId === 'shell.command')) &&
      scope.bindings?.permissions?.immediateShellReads === true;
    for (;;) {
      // No slot, review or host queue means there is no resource wait to observe.
      const reviewAdmission =
        kind === 'tool' && 'run' in scope && scope.toolAdmission?.review
          ? scope.toolAdmission
          : undefined;
      const cursor =
        !hostAuthorization && (resources?.slot || admit || reviewAdmission)
          ? (await this.options.store.getMetadata()).lastChangeCursor
          : undefined;
      const request = {
        kind,
        ...workIdentity(scope),
        sessionId: work.sessionId,
        runId: work.runId,
        executionId,
        definitionId,
        definitionVersion,
        input,
        signal: scope.signal,
      };
      const context = immediate && prepare ? await prepare() : undefined;
      let direct = false;
      const decision =
        hostAuthorization ??
        (await this.authorize(
          scope,
          request,
          source,
          false,
          immediate
            ? () => {
                direct = true;
              }
            : undefined,
          onJobDiagnosticPhase,
        ));
      const directRead =
        kind === 'tool' &&
        'run' in scope &&
        scope.toolAdmission?.read &&
        !decision.interactionId &&
        !decision.checkExecutionId &&
        !decision.executionConfirmation &&
        independentRead(decision, definitionId, definitionVersion)
          ? scope.toolAdmission.read
          : undefined;
      directRead?.authorized();
      const fileReview = reviewAdmission?.review;
      // The target fence still waits for unclassified predecessors, path
      // dependencies and earlier non-file tools. No resource is held here.
      const effectWait = directRead
        ? undefined
        : fileReview?.releasedTarget
          ? fileReview.targets
          : reviewAdmission;
      onJobDiagnosticPhase?.('policyResolved');
      let releaseAdmission: (() => void) | undefined;
      let releaseResources: (() => void) | undefined;
      const release = () => {
        releaseResources?.();
        releaseResources = undefined;
        releaseAdmission?.();
        releaseAdmission = undefined;
      };
      try {
        if (resources?.slot || admit || effectWait) {
          const controller = new AbortController();
          const abort = () => controller.abort(scope.signal.reason);
          scope.signal.addEventListener('abort', abort, { once: true });
          if (scope.signal.aborted) abort();
          const gate = new InteractionGate(
            this.options.store,
            scope.bindings?.permissions ?? this.options.permissions,
            this.options.waitForChange,
          );
          try {
            await Promise.race([
              (async () => {
                await effectWait?.wait(controller.signal);
                controller.signal.throwIfAborted();
                releaseAdmission = await admit?.(controller.signal);
                controller.signal.throwIfAborted();
                releaseResources = await this.options.resources.acquire(
                  resources,
                  { sessionId: work.sessionId, workspaceId: scope.workspaceId },
                  controller.signal,
                );
                if (controller.signal.aborted) {
                  release();
                  controller.signal.throwIfAborted();
                }
              })().catch((error) => {
                release();
                throw error;
              }),
              ...(cursor === undefined
                ? []
                : [
                    gate.policyChanged(
                      { ...this.interactionScope(scope, executionId), signal: controller.signal },
                      { ...request, signal: controller.signal },
                      decision,
                      cursor,
                    ),
                  ]),
            ]);
          } finally {
            controller.abort();
            scope.signal.removeEventListener('abort', abort);
          }
        }
        onJobDiagnosticPhase?.('resourcesReady');
        const prepared = immediate ? context : prepare ? await prepare() : undefined;
        const authorization = await this.dispatch(
          scope,
          executionId,
          definitionId,
          definitionVersion,
          input,
          source,
          kind,
          onStoreCancellation,
          direct ? decision : hostAuthorization,
          onJobDiagnosticPhase ? () => onJobDiagnosticPhase('authorizationResolved') : undefined,
          onJobDiagnosticPhase ? () => onJobDiagnosticPhase('storeDispatchStarted') : undefined,
        );
        return { release, authorization, prepared };
      } catch (error) {
        release();
        if (
          !(error instanceof AgentError) ||
          !['authorization_refresh_required', 'permission_control_changed'].includes(error.code)
        )
          throw error;
        if (
          error.code === 'authorization_refresh_required' &&
          !(error instanceof AuthorizationRefreshRequired)
        )
          throw error;
        const current = await this.options.store.getExecution(executionId);
        if (current?.status !== 'planned') throw error;
        if (error.code === 'permission_control_changed') {
          const refreshed = await (
            scope.bindings?.permissions ?? this.options.permissions
          ).authorize(request);
          // Re-reading a revision is not a new policy decision. Trust revocation and
          // opaque/static injected policies retain the original fail-closed boundary.
          if (
            !(await this.interactions.refreshPolicy(
              this.interactionScope(scope, executionId),
              decision,
              refreshed,
            ))
          )
            throw error;
        }
        this.resetAuthorizationForRefresh(executionId);
        scope.signal.throwIfAborted();
      }
    }
  }

  async dispatch(
    scope: ToolScope,
    executionId: string,
    definitionId: string,
    definitionVersion: string,
    input: Json,
    source: Json,
    kind: AuthorizationRequest['kind'] = 'tool',
    onStoreCancellation?: () => void,
    hostAuthorization?: AcceptedAuthorization,
    onAuthorizationResolved?: () => void,
    onStoreDispatch?: () => void,
  ) {
    const work = identity(scope);
    scope.signal.throwIfAborted();
    const request: AuthorizationRequest = {
      kind,
      ...workIdentity(scope),
      sessionId: work.sessionId,
      runId: work.runId,
      executionId,
      definitionId,
      definitionVersion,
      // Isolate inline input before opening. An external body is verified and
      // decoded into a fresh request here, after the model slot wait.
      input:
        kind === 'model' && 'run' in scope && this.options.openModelInput
          ? ((await this.options.openModelInput(scope, structuredClone(input))) as unknown as Json)
          : input,
      signal: scope.signal,
    };
    const decision = hostAuthorization ?? (await this.authorize(scope, request, source, true));
    onAuthorizationResolved?.();
    const controlReads =
      decision.controlReads === undefined ? undefined : structuredClone(decision.controlReads);
    const requirements = await this.requirements(scope, 'dispatch', executionId);
    let discovery: InstructionDiscovery | undefined;
    const instructionKind = instructionToolKind(definitionId);
    scope.signal.throwIfAborted();
    if (
      kind === 'tool' &&
      'run' in scope &&
      scope.bindings?.sources?.discoverInstructions &&
      scope.decisionSources &&
      instructionKind
    ) {
      discovery = await scope.bindings.sources.discoverInstructions(
        {
          sessionId: work.sessionId,
          workspaceId: scope.workspaceId,
          runId: scope.run.id,
          definitionId,
          input,
          instructionEpoch: scope.bindings.executionRoot?.epoch,
        },
        scope.signal,
      );
      scope.signal.throwIfAborted();
      if (
        instructionKind !== 'read' &&
        discovery?.sources.some(
          (item) =>
            !scope.decisionSources!.some(
              (prior) =>
                prior.id === item.id && prior.scope === item.scope && prior.digest === item.digest,
            ),
        )
      ) {
        await scope.checkFreshness?.();
        scope.signal.throwIfAborted();
        discovery.activate();
        throw new InstructionRefresh();
      }
    }
    await scope.checkFreshness?.();
    scope.signal.throwIfAborted();
    const readSet =
      'captureDispatchReadSet' in scope
        ? await scope.captureDispatchReadSet?.(executionId)
        : undefined;
    scope.signal.throwIfAborted();
    const dispatchInput = {
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      executionId,
      ...(readSet === undefined ? {} : { readSet }),
      authorization: {
        ...(decision.worktreeDecisionSeal
          ? { worktreeDecisionSeal: structuredClone(decision.worktreeDecisionSeal) }
          : {}),
        ...(decision.grant === undefined ? {} : { grant: structuredClone(decision.grant) }),
        ...(decision.snapshot === undefined
          ? {}
          : { snapshot: structuredClone(decision.snapshot) }),
        ...(controlReads === undefined ? {} : { controlReads }),
        allowed: true,
        ...(decision.executionConfirmation
          ? { executionConfirmation: structuredClone(decision.executionConfirmation) }
          : {}),
        revision: decision.revision,
        ...(decision.materialReviewed ? { materialReviewed: true as const } : {}),
        definitionVersion,
        inputDigest: await semanticDigest(input),
        ...(decision.actionReviewBinding
          ? { actionReviewBinding: decision.actionReviewBinding }
          : {}),
        ...(decision.shellReviewBinding ? { shellReviewBinding: decision.shellReviewBinding } : {}),
        ...(decision.checkExecutionId ? { checkExecutionId: decision.checkExecutionId } : {}),
        ...(decision.policyEvidenceId ? { policyEvidenceId: decision.policyEvidenceId } : {}),
        ...(decision.interactionId
          ? { interactionId: decision.interactionId, decisionRevision: decision.decisionRevision }
          : {}),
      },
      requirements,
      freshness: { checked: true, source },
    } satisfies Parameters<Store['markDispatching']>[0];
    try {
      const shutdown = this.options.dispatchAdmission?.(scope.signal);
      if (shutdown) await shutdown;
      scope.signal.throwIfAborted();
      onStoreDispatch?.();
      await this.options.store.markDispatching(dispatchInput);
      discovery?.activate();
    } catch (error) {
      if (error instanceof AgentError && error.code === 'cancelled_before_dispatch')
        onStoreCancellation?.();
      if (
        kind === 'model' &&
        error instanceof AgentError &&
        error.code === 'input_processing_decided'
      )
        throw new InputProcessingDecidedAdmission();
      throw error;
    }
    const adapterScope = decision.grant?.offer ?? decision.adapterScope;
    let directApproval: 'human' | undefined;
    if (
      kind === 'job' &&
      !decision.grant &&
      !decision.policyEvidenceId &&
      !decision.executionConfirmation
    ) {
      if (decision.interactionId && !decision.checkExecutionId) directApproval = 'human';
    }
    return {
      revision: decision.revision,
      ...(directApproval ? { directApproval } : {}),
      ...(kind === 'tool' && decision.actionReviewBinding ? { actionReviewed: true as const } : {}),
      ...(decision.snapshot === undefined ? {} : { snapshot: structuredClone(decision.snapshot) }),
      ...(kind === 'tool' ||
      decision.grant?.offer.contractId === 'builtin.shell.desktop-application' ||
      adapterScope?.contractId === 'builtin.gui.session'
        ? {
            acceptedGrant: adapterScope
              ? {
                  contractId: adapterScope.contractId,
                  scope: adapterGrantScope(adapterScope),
                }
              : null,
          }
        : {}),
    };
  }
  internalModel(...args: Parameters<typeof modelOps.internalModel>) {
    return modelOps.internalModel.call(this, ...args);
  }

  model(...args: Parameters<typeof modelOps.model>) {
    return modelOps.model.call(this, ...args);
  }

  performModel(...args: Parameters<typeof modelOps.performModel>) {
    return modelOps.performModel.call(this, ...args);
  }

  modelSettled(...args: Parameters<typeof modelOps.modelSettled>) {
    return modelOps.modelSettled.call(this, ...args);
  }

  tool(...args: Parameters<typeof toolOps.tool>) {
    return toolOps.tool.call(this, ...args);
  }

  fileEditBatchExecution(...args: Parameters<typeof toolOps.fileEditBatchExecution>) {
    return toolOps.fileEditBatchExecution.call(this, ...args);
  }

  toolExecution(...args: Parameters<typeof toolOps.toolExecution>) {
    return toolOps.toolExecution.call(this, ...args);
  }

  performTool(...args: Parameters<typeof toolOps.performTool>) {
    return toolOps.performTool.call(this, ...args);
  }

  /** Bound one Model's burst of large receipts without blocking an independent
   * completion behind a held write. A dispatched Tool must settle even on cancellation. */
  async finishTool(sourceExecutionId: string, input: Parameters<Store['finishExecution']>[0]) {
    let slots = this.toolSettlements.get(sourceExecutionId);
    if (!slots) {
      slots = new Semaphore(2);
      this.toolSettlements.set(sourceExecutionId, slots);
    }
    const release = slots.tryAcquire() ?? (await slots.acquire(new AbortController().signal));
    try {
      return await this.options.store.finishExecution(input);
    } finally {
      release();
      if (slots.idle) this.toolSettlements.delete(sourceExecutionId);
    }
  }

  unavailableContext(...args: Parameters<typeof toolOps.unavailableContext>) {
    return toolOps.unavailableContext.call(this, ...args);
  }

  /** The operation was durably created before this method. Its promise covers the actual lifetime. */
  job(...args: Parameters<typeof jobOps.job>) {
    return jobOps.job.call(this, ...args);
  }

  performJob(...args: Parameters<typeof jobOps.performJob>) {
    return jobOps.performJob.call(this, ...args);
  }

  finishJobResult(...args: Parameters<typeof jobOps.finishJobResult>) {
    return jobOps.finishJobResult.call(this, ...args);
  }

  disposeJob(...args: Parameters<typeof jobOps.disposeJob>) {
    return jobOps.disposeJob.call(this, ...args);
  }

  get unconfirmedJobCount(): number {
    return this.unconfirmedJobs.size;
  }
  stopUnconfirmedJobs() {
    return jobOps.stopUnconfirmedJobs.call(this);
  }

  recordRejectedTool(...args: Parameters<typeof actionOps.recordRejectedTool>) {
    return actionOps.recordRejectedTool.call(this, ...args);
  }

  action(...args: Parameters<typeof actionOps.action>) {
    return actionOps.action.call(this, ...args);
  }

  performAction(...args: Parameters<typeof actionOps.performAction>) {
    return actionOps.performAction.call(this, ...args);
  }
}
