import {
  authorizationConversationHasBodies,
  authorizationReadBodies,
  usesMarkdownAuthorizationInput,
} from '../authorization-check-input';
import {
  type AuthorizationCheckOutput,
  authorizationCheckAnswer,
  authorizationCheckOutputMediaType,
  authorizationCheckOutputRefId,
} from '../authorization-check-output';
import type { StandaloneScope, ToolScope } from '../execution';
import { authorizationCheckInstructions } from '../execution/authorization-check-feedback';
import {
  type AuthorizationTimingState,
  authorizationTimingSnapshot,
  defaultAuthorizationCheckTimeoutMs,
  maximumAuthorizationCheckAttempts,
  scheduleAuthorizationDeadline,
} from '../execution/authorization-timing';
import {
  bindExecutionConfirmation,
  executionConfirmationBinding,
  sameExecutionConfirmation,
} from '../execution-confirmation';
import type { AuthorizationRequest, PermissionDecision } from '../extensions';
import { canonicalJson, semanticDigest } from '../json';
import { semanticDigestBytes } from '../model-body/digest';
import { captureModelRequestMetadata, modelMetadataJson } from '../model-snapshot';
import { reviewPolicyFacts } from '../permissions/auto-check';
import type {
  AutoAuthorizationEvidence,
  ExecutionAdmission,
  ReadAuthorizationCheckInput,
} from '../storage/port';
import { AgentError, type Json } from '../storage/types';
import type { ReviewPreparation, TrustedToolBehavior } from '../tool-behavior';
import { authorizationObservation } from './authorization-observation';
import { freeze } from './contracts';
import type { AgentRuntime } from './core';

export async function checkAuthorization(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  source: Json,
  decision: PermissionDecision,
  verifyFreshReview: (signal: AbortSignal) => Promise<void>,
): Promise<ReadAuthorizationCheckInput | AutoAuthorizationEvidence | null> {
  const startedAt = Date.now();
  const work = 'run' in scope ? scope.run : scope.command;
  const key = await semanticDigest({
    session: work.sessionId,
    work: work.rootWorkCommandId,
    policy: decision.revision,
    operation: decision.check?.operationKey ?? {
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      input: request.input,
    },
  });
  // Equivalent concurrent requests wait for the original decision, then obtain
  // their own persisted policy evidence. Other operations remain independent.
  for (;;) {
    const pending = this.authorizationOperationTasks.get(key);
    if (!pending) break;
    let abort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(scope.signal.reason);
      scope.signal.addEventListener('abort', abort, { once: true });
      if (scope.signal.aborted) abort();
    });
    try {
      await Promise.race([pending, cancelled]);
    } finally {
      scope.signal.removeEventListener('abort', abort);
    }
  }
  scope.signal.throwIfAborted();
  let settled!: () => void;
  const pending = new Promise<void>((resolve) => {
    settled = resolve;
  });
  this.authorizationOperationTasks.set(key, pending);
  try {
    return await this.checkAutoOperation(
      scope,
      request,
      source,
      decision,
      verifyFreshReview,
      startedAt,
    );
  } finally {
    if (this.authorizationOperationTasks.get(key) === pending)
      this.authorizationOperationTasks.delete(key);
    settled();
  }
}

export async function checkAutoOperation(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  source: Json,
  decision: PermissionDecision,
  verifyFreshReview: (signal: AbortSignal) => Promise<void>,
  startedAt: number,
): Promise<ReadAuthorizationCheckInput | AutoAuthorizationEvidence | null> {
  const checker = scope.bindings?.authorizationCheck ?? this.defaultChecker;
  if (!checker || !decision.check) return null;
  const deadlineAt =
    startedAt +
    (checker.timeoutMs ?? defaultAuthorizationCheckTimeoutMs) * maximumAuthorizationCheckAttempts;
  const timingState: AuthorizationTimingState = { startedAt, budgetMs: deadlineAt - startedAt };
  const identity = { id: checker.id, version: checker.version, modelId: checker.modelId };
  const behavior = this.reviewBehavior(scope, request, checker, decision);
  const preparedReview =
    behavior.prepareReview || behavior.prepareParentProof
      ? await this.prepareToolReview(
          scope,
          request,
          behavior,
          deadlineAt,
          decision.check.operationKey,
          decision.check.reviewOwnerBindings
            ? (reviewPolicyFacts(decision.check.request, request) ?? undefined)
            : undefined,
        )
      : undefined;
  const usesBehavior = !!behavior.prepareReview;
  scope.signal.throwIfAborted();
  const operationKey = await semanticDigest({
    behavior: {
      contractRef: behavior.contractRef,
      configurationDigest: behavior.configurationDigest,
    },
    operation: decision.check.operationKey ?? {
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      input: request.input,
    },
    review: preparedReview?.review?.fingerprint ?? null,
  });
  const work = 'run' in scope ? scope.run : scope.command;
  const evidenceInput = {
    expectedStoreId: work.originStoreId,
    owner: scope.owner,
    targetExecutionId: request.executionId,
    decision: {
      ...decision,
      check: { ...decision.check, request: usesBehavior ? decision.check.request : null },
    },
    checker: identity,
    operationKey,
    behavior: this.reviewBinding(behavior),
    ...(!usesBehavior &&
    ((request.kind === 'tool' &&
      /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(request.definitionId)) ||
      (scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? []).some(
        (value) =>
          value.capability.kind === request.kind &&
          value.capability.definitionId === request.definitionId &&
          value.capability.definitionVersion === request.definitionVersion &&
          value.prepareReview,
      ))
      ? { reuseApproval: false as const }
      : {}),
    ...(usesBehavior ? { review: preparedReview?.review ?? null } : {}),
    ...(preparedReview?.parentProof ? { parentProof: preparedReview.parentProof } : {}),
  };
  const reused =
    !usesBehavior || preparedReview?.review
      ? await this.options.store.resolveAutoAuthorization(evidenceInput)
      : null;
  if (reused) return reused;
  const controller = new AbortController();
  const abort = () => controller.abort(scope.signal.reason);
  scope.signal.addEventListener('abort', abort, { once: true });
  if (scope.signal.aborted) abort();
  let prepared!: (reference: ReadAuthorizationCheckInput) => void;
  let prepareFailed!: (error: unknown) => void;
  const ready = new Promise<ReadAuthorizationCheckInput>((resolve, reject) => {
    prepared = resolve;
    prepareFailed = reject;
  });
  void ready.catch(() => {});
  const release = scope.bindings?.retain();
  const task = this.trackInternalModelTask(
    this.performAuthorizationCheck(
      { ...scope, signal: controller.signal },
      request,
      source,
      decision,
      verifyFreshReview,
      {
        startedAt,
        deadlineAt,
        operationKey,
        prepared,
        state: timingState,
        behavior,
        ...(usesBehavior ? { review: preparedReview?.review ?? null } : {}),
        ...(preparedReview?.parentProof ? { parentProof: preparedReview.parentProof } : {}),
        ...(preparedReview?.failure ? { preparationFailure: preparedReview.failure } : {}),
      },
    ),
    release,
  );
  void task.catch(prepareFailed);
  let clearDeadline: (() => void) | undefined;
  let expire!: () => void;
  const elapsed = new Promise<void>((resolve) => {
    expire = resolve;
  });
  clearDeadline = scheduleAuthorizationDeadline(deadlineAt, expire);
  const timeout = async () => {
    await elapsed;
    scope.signal.throwIfAborted();
    // A preparation failure already observed before expiry is not a timeout,
    // even when persisting its original check is slow.
    if (preparedReview?.failure) {
      const failed = await task;
      if (!failed) throw new AgentError('authorization_check_unverifiable');
      return failed;
    }
    controller.abort(new AgentError('authorization_check_timeout'));
    const reference = await ready;
    try {
      await this.options.store.finishAuthorizationCheck({
        expectedStoreId: work.originStoreId,
        owner: scope.owner,
        executionId: reference.checkExecutionId,
        status: 'failed',
        result: {
          code: 'authorization_check_timeout',
          incomplete: true,
          deadlineAt,
          timing: authorizationTimingSnapshot(timingState) as unknown as Json,
        },
      });
    } catch (error) {
      if (!(error instanceof AgentError) || error.code !== 'terminal_conflict') throw error;
    }
    return reference;
  };
  let expired: Promise<ReadAuthorizationCheckInput | AutoAuthorizationEvidence> | undefined;
  const waiting = elapsed.then(() => {
    expired = timeout();
    return expired;
  });
  try {
    let reviewed: ReadAuthorizationCheckInput | AutoAuthorizationEvidence | null;
    try {
      reviewed = await Promise.race([task, waiting]);
    } catch (error) {
      if (
        !scope.signal.aborted &&
        ((controller.signal.reason instanceof AgentError &&
          controller.signal.reason.code === 'authorization_check_timeout') ||
          (error instanceof AgentError && error.code === 'authorization_check_timeout'))
      )
        reviewed = await (expired ?? waiting);
      else throw error;
    }
    return reviewed;
  } finally {
    clearDeadline?.();
    scope.signal.removeEventListener('abort', abort);
    controller.abort();
  }
}

/** Fact preparation shares the review deadline; a slow read never holds timeout continuation. */
export async function prepareToolReview(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  behavior: TrustedToolBehavior,
  deadlineAt: number,
  reviewOperationKey?: string,
  policyContributions?: Json[],
): Promise<{ review: ReviewPreparation | null; parentProof?: Json; failure?: string }> {
  scope.signal.throwIfAborted();
  if (Date.now() >= deadlineAt) return { review: null };
  const controller = new AbortController();
  let clearDeadline: (() => void) | undefined;
  let cancel!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    cancel = () => {
      controller.abort(scope.signal.reason);
      reject(scope.signal.reason);
    };
    scope.signal.addEventListener('abort', cancel, { once: true });
    if (scope.signal.aborted) cancel();
  });
  const expired = new Promise<null>((resolve) => {
    clearDeadline = scheduleAuthorizationDeadline(deadlineAt, () => {
      controller.abort(new AgentError('authorization_check_timeout'));
      resolve(null);
    });
  });
  try {
    const preparing = this.trackInternalModelTask(
      Promise.resolve().then(async () => {
        const execution = await this.options.store.getExecution(request.executionId);
        const parent = execution?.parentExecutionId
          ? await this.options.store.getExecution(execution.parentExecutionId)
          : null;
        const context = {
          ...(reviewOperationKey ? { reviewOperationKey } : {}),
          ...(parent
            ? {
                parent: freeze({
                  executionId: parent.id,
                  kind: parent.kind,
                  definitionId: parent.definitionId,
                  definitionVersion: parent.definitionVersion,
                  input: structuredClone(parent.input),
                  inputDigest: await semanticDigest(parent.input),
                }),
              }
            : {}),
        };
        const invocation = { ...request, signal: controller.signal };
        const parentProof = await behavior.prepareParentProof?.(invocation, context);
        const review = await behavior.prepareReview?.(invocation, context);
        // An opted-in owner must preserve every policy fact. Invalid custom
        // preparation takes the existing unavailable path (no review or dispatch).
        if (
          policyContributions &&
          (!review?.material ||
            typeof review.material !== 'object' ||
            Array.isArray(review.material) ||
            Object.hasOwn(review.material, 'policyContributions'))
        )
          return { review: null };
        const prepared =
          review && policyContributions
            ? {
                ...review,
                material: { ...(review.material as Record<string, Json>), policyContributions },
                fingerprint: await semanticDigest({
                  fingerprint: review.fingerprint,
                  policyContributions,
                }),
              }
            : review;
        return { review: prepared ?? null, ...(parentProof ? { parentProof } : {}) };
      }),
      scope.bindings?.retain(),
    );
    const result = await Promise.race([preparing, expired, cancelled]);
    scope.signal.throwIfAborted();
    if (controller.signal.aborted && Date.now() >= deadlineAt) return { review: null };
    if (
      !result ||
      (behavior.prepareReview &&
        (!result.review ||
          !/^[a-f0-9]{64}$/.test(result.review.fingerprint) ||
          typeof result.review.reusable !== 'boolean' ||
          result.review.material === undefined))
    )
      return { review: null, failure: 'authorization_check_preparation_unavailable' };
    return structuredClone(result);
  } catch {
    scope.signal.throwIfAborted();
    return controller.signal.aborted && Date.now() >= deadlineAt
      ? { review: null }
      : { review: null, failure: 'authorization_check_preparation_failed' };
  } finally {
    clearDeadline?.();
    scope.signal.removeEventListener('abort', cancel);
    controller.abort();
  }
}

export async function performAuthorizationCheck(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  source: Json,
  decision: PermissionDecision,
  verifyFreshReview: (signal: AbortSignal) => Promise<void>,
  timing: {
    startedAt: number;
    deadlineAt: number;
    operationKey: string;
    state: AuthorizationTimingState;
    behavior: TrustedToolBehavior;
    review?: ReviewPreparation | null;
    parentProof?: Json;
    preparationFailure?: string;
    prepared(reference: ReadAuthorizationCheckInput): void;
  },
): Promise<ReadAuthorizationCheckInput | null> {
  const checker = scope.bindings?.authorizationCheck ?? this.defaultChecker;
  if (!checker || !decision.check) return null;
  const work = 'run' in scope ? scope.run : scope.command;
  const identity = { id: checker.id, version: checker.version, modelId: checker.modelId };
  // Reserve the durable check before expensive context expansion. Its deadline
  // covers preparation and queueing as well as the Provider call.
  const checkRequest = decision.check.request;
  const usesBehavior = !!timing.behavior.prepareReview;
  const requestBody =
    !usesBehavior &&
    !usesMarkdownAuthorizationInput(checkRequest) &&
    Buffer.byteLength(canonicalJson(checkRequest)) > 64 * 1024
      ? await this.publishBody(scope, checkRequest, 'authorization-check-request')
      : undefined;
  const fact = await this.options.store.ensureAuthorizationCheck({
    expectedStoreId: work.originStoreId,
    owner: scope.owner,
    targetExecutionId: request.executionId,
    policyRevision: decision.revision,
    request: requestBody ? null : checkRequest,
    ...(requestBody ? { requestBody } : {}),
    requireApproval: decision.check.requireApproval === true,
    checker: identity,
    operationKey: timing.operationKey,
    ...(!usesBehavior &&
    request.kind === 'tool' &&
    /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(request.definitionId) &&
    decision.snapshot &&
    usesMarkdownAuthorizationInput(checkRequest)
      ? {
          mcpRefusalScope: await semanticDigest({
            snapshot: decision.snapshot as unknown as Json,
            controls: (decision.controlReads ?? []) as unknown as Json,
            instructions: authorizationCheckInstructions,
          }),
        }
      : {}),
    behavior: this.reviewBinding(timing.behavior),
    ...(usesBehavior ? { review: timing.review ?? null } : {}),
    ...(timing.parentProof ? { parentProof: timing.parentProof } : {}),
    stopOnTimeout: true,
    timeout: { startedAt: timing.startedAt, deadlineAt: timing.deadlineAt },
  });
  if (canonicalJson(fact.source) !== canonicalJson(source))
    throw new AgentError('context_refresh_required');
  const reference: ReadAuthorizationCheckInput = {
    expectedStoreId: work.originStoreId,
    targetExecutionId: request.executionId,
    checkExecutionId: fact.execution.id,
    policyRevision: decision.revision,
    request: requestBody ? null : structuredClone(checkRequest),
    ...(requestBody ? { requestBody } : {}),
    requireApproval: decision.check.requireApproval === true,
    checker: identity,
  };
  timing.prepared(reference);
  if (
    (usesBehavior && !timing.review) ||
    timing.preparationFailure ||
    Date.now() >= timing.deadlineAt
  ) {
    const timedOut = !timing.preparationFailure;
    if (fact.created)
      await this.options.store.finishAuthorizationCheck({
        expectedStoreId: work.originStoreId,
        owner: scope.owner,
        executionId: reference.checkExecutionId,
        status: 'failed',
        result: {
          code: timedOut ? 'authorization_check_timeout' : timing.preparationFailure!,
          incomplete: true,
          dispatchCommitted: false,
          ...(timedOut ? { deadlineAt: timing.deadlineAt } : {}),
          timing: authorizationTimingSnapshot(timing.state) as unknown as Json,
        },
      });
    return reference;
  }
  let task = this.authorizationCheckTasks.get(reference.checkExecutionId);
  // A saved cold check is observation only; it cannot restart a Provider call.
  if (!task && fact.created) {
    const command = await this.options.store.getCommand(fact.commandId);
    if (command?.kind !== 'authorization.check')
      throw new AgentError('authorization_check_unverifiable');
    const checkScope: StandaloneScope = {
      command,
      owner: scope.owner,
      workspaceId: scope.workspaceId,
      signal: scope.signal,
      parentExecutionId: request.executionId,
      checkpoint: scope.checkpoint,
      checkFreshness: scope.checkFreshness,
    };
    task = (async () => {
      try {
        // The compact task projection never reads the original model transcript.
        // Keep the complete sealed input for verification, omit it only from this temporary copy.
        const sealedInput = fact.input as Record<string, Json>;
        const task = sealedInput.authorizationContext;
        const compact =
          task &&
          typeof task === 'object' &&
          !Array.isArray(task) &&
          task.availability === 'available' &&
          Array.isArray(task.conversation);
        const projected = await this.expandAuthorizationCheckRequest(
          {
            requestId: fact.execution.id,
            modelId: checker.modelId,
            tools: [],
            messages: [
              {
                role: 'system',
                content: timing.review?.instructions ?? authorizationCheckInstructions,
              },
              {
                role: 'user',
                content: canonicalJson(
                  compact
                    ? {
                        ...sealedInput,
                        decisionContext: null,
                        originCommandRequest: null,
                        rootWorkRequest: null,
                      }
                    : fact.input,
                ),
                sourceIds: [command.id, fact.execution.id],
              },
            ],
          },
          checkScope,
          [command.id, fact.execution.id],
        );
        const actual =
          !usesBehavior && usesMarkdownAuthorizationInput(checkRequest)
            ? await authorizationObservation(this, checkScope, projected, checker)
            : projected;
        const value = JSON.parse(JSON.stringify(actual)) as Json;
        const context = (fact.input as Record<string, Json>).decisionContext as Record<
          string,
          Json
        > | null;
        const body =
          actual.messages.some((message) => message.images?.length) ||
          context?.modelInput ||
          authorizationConversationHasBodies(fact.input as Record<string, Json>) ||
          authorizationReadBodies(fact.input as Record<string, Json>) ||
          Buffer.byteLength(canonicalJson(value)) > 64 * 1024
            ? await this.publishBody(checkScope, value)
            : undefined;
        const sealed: Json = body
          ? {
              modelId: actual.modelId,
              requestId: actual.requestId,
              tools: [],
              body: body as unknown as Json,
            }
          : value;
        const captured = modelMetadataJson(
          await captureModelRequestMetadata({}, checker.model, structuredClone(actual)),
        );
        const metadata = await this.sealModelMetadata(checkScope, captured, actual, sealed);
        const publish = async (value: Json, signal: AbortSignal, receipt = false) => {
          if (!this.options.artifacts) throw new AgentError('artifact_content_unavailable');
          signal.throwIfAborted();
          const bytes = Buffer.from(canonicalJson(value));
          const digest = await semanticDigestBytes(bytes, signal);
          return this.options.artifacts.publish({
            expectedStoreId: command.originStoreId,
            sessionId: command.sessionId,
            subjectId: command.subjectId,
            scope: { kind: 'execution', id: fact.execution.id },
            refId: receipt
              ? authorizationCheckOutputRefId(
                  (value as unknown as AuthorizationCheckOutput).modelOutputDigest,
                )
              : `model-output-${fact.execution.id}-${digest}`,
            mediaType: receipt
              ? authorizationCheckOutputMediaType
              : 'application/vnd.kite.model-output+json',
            content: bytes,
            signal,
          });
        };
        await this.execution.authorizationCheck(checkScope, {
          review: {
            behavior: this.reviewBinding(timing.behavior),
            target: {
              executionId: request.executionId,
              attempt: (await this.options.store.getExecution(request.executionId))!.attempt,
              inputDigest: await semanticDigest(request.input),
            },
            checkInputDigest: await semanticDigest(fact.input),
            ...(timing.review ? { materialFingerprint: timing.review.fingerprint } : {}),
            interpret:
              timing.behavior.interpretReview ??
              ((content) => {
                try {
                  const answer = authorizationCheckAnswer(JSON.parse(content));
                  return answer ? { answer } : null;
                } catch {
                  return null;
                }
              }),
          },
          execution: fact.execution,
          checkRetryFreshness: async () => {
            scope.signal.throwIfAborted();
            await verifyFreshReview(scope.signal);
            // Shell script bytes and other reviewed material are separately bound,
            // not necessarily part of the policy's structural capability revision.
            if (timing.behavior.prepareReview || timing.behavior.prepareParentProof) {
              const fresh = await this.prepareToolReview(
                scope,
                request,
                timing.behavior,
                timing.deadlineAt,
                decision.check?.operationKey,
                decision.check?.reviewOwnerBindings
                  ? (reviewPolicyFacts(decision.check.request, request) ?? undefined)
                  : undefined,
              );
              if (
                fresh.failure ||
                fresh.review?.fingerprint !== timing.review?.fingerprint ||
                canonicalJson(fresh.parentProof ?? null) !==
                  canonicalJson(timing.parentProof ?? null)
              )
                throw new AgentError('context_refresh_required');
            }
          },
          timing: timing.state,
          sessionFallback: checker.sessionFallback,
          transientRetryTimeoutMs: checker.timeoutMs ?? defaultAuthorizationCheckTimeoutMs,
          retainReviewCleanup: (pending) => {
            void this.trackInternalModelTask(pending, scope.bindings?.retain()).catch(() => {});
          },
          workspaceId: scope.workspaceId,
          model: checker.model,
          request: actual,
          input: sealed,
          modelMetadata: metadata,
          controlReads: decision.controlReads,
          publish: (value, signal) => publish(value, signal),
          publishReceipt: async (receipt, signal) => {
            await publish(receipt as unknown as Json, signal, true);
          },
        });
      } catch (error) {
        // Preparation belongs to the saved check too; failure cannot leave a planned orphan.
        const saved = await this.options.store.getExecution(fact.execution.id).catch(() => null);
        if (saved?.status === 'planned')
          await this.options.store
            .finishAuthorizationCheck({
              expectedStoreId: work.originStoreId,
              owner: scope.owner,
              executionId: fact.execution.id,
              status:
                scope.signal.aborted &&
                !(
                  scope.signal.reason instanceof AgentError &&
                  scope.signal.reason.code === 'authorization_check_timeout'
                )
                  ? 'cancelled'
                  : 'failed',
              result: {
                code:
                  scope.signal.reason instanceof AgentError &&
                  scope.signal.reason.code === 'authorization_check_timeout'
                    ? 'authorization_check_timeout'
                    : error instanceof AgentError
                      ? error.code
                      : 'model_preparation_failed',
                ...(scope.signal.reason instanceof AgentError &&
                scope.signal.reason.code === 'authorization_check_timeout'
                  ? { deadlineAt: timing.deadlineAt }
                  : {}),
                incomplete: true,
                dispatchCommitted: false,
              },
            })
            .catch(() => {});
        if (
          scope.signal.aborted ||
          (error instanceof AgentError && error.code === 'authorization_check_timeout')
        )
          throw error;
      }
    })();
    this.authorizationCheckTasks.set(reference.checkExecutionId, task);
  }
  try {
    await task;
  } finally {
    if (task && this.authorizationCheckTasks.get(reference.checkExecutionId) === task)
      this.authorizationCheckTasks.delete(reference.checkExecutionId);
  }
  scope.signal.throwIfAborted();
  await scope.checkpoint?.();
  await scope.checkFreshness?.();
  return reference;
}

export async function prepareExecutionConfirmation(
  this: AgentRuntime,
  scope: ToolScope,
  request: AuthorizationRequest,
  execution: ExecutionAdmission,
): Promise<import('../execution-confirmation').PreparedExecutionConfirmation | null> {
  if (request.kind === 'model') return null;
  const behaviors = scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? [];
  const behavior = behaviors.find(
    (value) =>
      value.capability.kind === request.kind &&
      value.capability.definitionId === request.definitionId &&
      value.capability.definitionVersion === request.definitionVersion,
  );
  if (request.kind !== 'job' && !behavior?.executionConfirmation) return null;
  if (execution.parentExecutionId && execution.parentHasInteraction && request.kind === 'job') {
    const parent = await this.options.store.getExecution(execution.parentExecutionId);
    const interaction =
      parent?.interactionBinding &&
      (await this.options.store.getInteraction({
        expectedStoreId: execution.originStoreId,
        sessionId: execution.sessionId,
        interactionId: parent.interactionBinding.interactionId,
      }));
    const raw =
      interaction &&
      (interaction.request as { executionConfirmation?: Json }).executionConfirmation;
    if (raw) {
      const binding = executionConfirmationBinding(raw);
      const owner = behaviors.find(
        (behavior) =>
          behavior.capability.kind === parent!.kind &&
          behavior.capability.definitionId === parent!.definitionId &&
          behavior.capability.definitionVersion === parent!.definitionVersion,
      );
      const command = await this.options.store.getCommand(execution.originCommandId);
      const operation = command?.request as { kind?: string; operationKey?: string } | undefined;
      const step = binding.steps.find((step) => step.key === operation?.operationKey);
      if (
        !parent?.authorization?.dispatched ||
        !execution.cancelWithParent ||
        parent.sessionId !== execution.sessionId ||
        parent.originStoreId !== execution.originStoreId ||
        parent.rootWorkCommandId !== execution.rootWorkCommandId ||
        parent.rootWorkSeq !== execution.rootWorkSeq ||
        !owner?.executionConfirmation ||
        !sameExecutionConfirmation(binding.owner, {
          capability: owner.capability,
          contractRef: owner.contractRef,
          configurationDigest: owner.configurationDigest,
        }) ||
        interaction!.state !== 'answered' ||
        !interaction!.acceptedDecisionRevision ||
        interaction!.answer?.kind !== 'approval' ||
        interaction!.answer.decision !== 'approve' ||
        binding.executionId !== parent.id ||
        binding.attempt !== parent.attempt ||
        binding.inputDigest !== (await semanticDigest(parent.input)) ||
        operation?.kind !== 'operation.job' ||
        !step ||
        step.capability.kind !== request.kind ||
        step.capability.definitionId !== request.definitionId ||
        step.capability.definitionVersion !== request.definitionVersion ||
        step.inputDigest !== (await semanticDigest(request.input))
      )
        throw new AgentError('execution_confirmation_step_mismatch');
      return {
        proof: {
          binding,
          interactionId: interaction!.id,
          decisionRevision: interaction!.acceptedDecisionRevision,
          stepKey: step.key,
        },
      };
    }
  }
  if (!behavior?.executionConfirmation) return null;
  const declaration = await behavior.executionConfirmation({
    ...request,
    input: freeze(structuredClone(request.input)),
  });
  request.signal.throwIfAborted();
  if (!declaration) return null;
  const owner = {
    capability: behavior.capability,
    contractRef: behavior.contractRef,
    configurationDigest: behavior.configurationDigest,
  };
  const binding = await bindExecutionConfirmation(owner, request, execution.attempt, declaration);
  return { binding, declaration: freeze(structuredClone(declaration)) };
}
