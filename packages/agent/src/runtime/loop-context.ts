import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ModelAdapter,
  ModelAttemptError,
  ModelContextOverflowError,
  type ModelMessage,
  type ModelRequest,
  ModelRequestLimitError,
} from '@kite-ai/ai';
import type { ContextOverflowRecovery } from '../compression-window';
import type {
  ContextCompressor,
  ContextSource,
  ContextSourceSelection,
  SourceRequest,
} from '../context';
import {
  contextBudgetBinding,
  contextCalibration,
  FinalContextBudgetRefusal,
  frozenModelInputLimit,
  localContextTokens,
  type PreparedContextBudget,
  projectModelContextAsync,
  runtimeModelInputLimit,
} from '../context-estimate';
import type { ExecutionScope, ScopedBindings } from '../execution';
import { type ImageWindowScope, imageWindowScope } from '../execution/image-window';
import { createToolDispatchBatch } from '../execution/tool-dispatch-admission';
import type { ToolDefinition } from '../extensions';
import { consecutiveFileEditCandidates } from '../file-edit-batch-plan';
import { canonicalJson, semanticDigest } from '../json';
import { type LoopContext, outputLengthContinuation, type ToolFailureStreak } from '../loop';
import { type ModelRetrySource, nextModelRetry, waitForModelRetry } from '../model-attempt';
import {
  assertImageReceipt,
  businessProjection,
  deliveryFacts,
  deliveryPlan,
  imageArchiveSummaryText,
  imagePayload,
  type LocalImageSource,
  observationRequest,
  orderedImageSources,
  verifyImageSources,
} from '../model-body/image-delivery';
import { refreshAgentInterruptResults } from '../model-result-presentation';
import { createModelToolSurface } from '../model-tools';
import { sourceRequestKey } from '../source-request-journal';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RunRecord,
} from '../storage/types';
import { isChildCapacityNotice } from './capabilities';
import { readMeasuredContinuationOutputs } from './context-estimates';
import {
  type FileBatch,
  freeze,
  type ImageObservationGuidance,
  type RunExecutionCheckpoint,
  type RunHistorySnapshot,
  rejectedContextOverflow,
} from './contracts';
import type { AgentRuntime } from './core';
import { decisionBudgetRequest, type decisionNotices } from './decision-input';
import { fileCallOrder, waitForFileCall } from './file-call-order';
import { rememberMcpVisualReceipt } from './mcp-visual-receipt';
import { coveredToolProgress } from './run-tool-progress';

// A native continuation belongs to one model step, including a rebind for an
// admitted guide. Never leave it alive across a tool call or a failed refresh.
function withSteering(
  execute: (
    ...args: [...Parameters<LoopContext['executeModel']>, AbortSignal]
  ) => ReturnType<LoopContext['executeModel']>,
): LoopContext['executeModel'] {
  return async (...args) => {
    const step = new AbortController();
    try {
      return await execute(...args, AbortSignal.any([step.signal, args[2]]));
    } finally {
      step.abort();
    }
  };
}

export function createLoopContext(
  this: AgentRuntime,
  liveRun: {
    command: CommandRecord;
    run: RunRecord;
    controller: AbortController;
    resumed: RunExecutionCheckpoint | undefined;
    model: ModelAdapter;
    modelId: string;
    orderedToolAdmission: boolean;
    inputVersion: number;
    capturedInputVersion: number;
    toolBatchActive: boolean;
    scope: {
      appliedSteers?: Set<string>;
      sessionPrefix?: ExecutionScope['sessionPrefix'];
      run: RunRecord;
      owner: OwnerRef;
      workspaceId: string;
      signal: AbortSignal;
      checkpoint: () => Promise<void>;
      bindings: ScopedBindings;
    };
    capabilityFingerprint: string | undefined;
    readCapabilities: (
      originalSnapshot?: Json,
      revalidateOnly?: boolean,
    ) => ReturnType<AgentRuntime['readRunCapabilities']>;
    checkCapabilities: (fingerprint: string | undefined) => Promise<void>;
    failureStreak: ToolFailureStreak;
    completionGuidance: Map<string, string>;
    continuationDirective: { extensionId: string; key: string; sourceDigest: string } | null;
    continuationState: () => Promise<Json>;
    captured: ContextSource[];
    capturedRequests: Map<string, SourceRequest>;
    sourceSelection: ContextSourceSelection | undefined;
    childNaming: ContextSource | null;
    notices: ReturnType<typeof decisionNotices>;
    restoredPlanProgressId: string;
    capture: (
      requests?: Iterable<SourceRequest>,
      bindings?: ScopedBindings,
      hostSources?: Map<string, ContextSource>,
      selection?: ContextSourceSelection | undefined,
    ) => Promise<ContextSource[]>;
    projectToolPath: ({ definitionId, input }: SourceRequest) => string | undefined;
    compressionSummaryMessages: ModelMessage[];
    historySnapshot: RunHistorySnapshot;
    windowBudget: ContextCompressor['windowBudget'];
    localImages: Map<string, LocalImageSource>;
    windowQuery: () => Promise<{
      expectedStoreId: string;
      sessionId: string;
      subjectId: string;
      selectionId: string;
      runId: string;
      route: string;
    }>;
    imageGuidance: ImageObservationGuidance;
    messages: (
      overflow?: ContextOverflowRecovery,
      skipAutomatic?: boolean,
      signal?: AbortSignal,
      refusal?: FinalContextBudgetRefusal,
    ) => Promise<ModelMessage[]>;
    checkFreshness: () => Promise<void>;
    modelTools: () => {
      id: string;
      definitionVersion: string;
      description: string;
      inputSchema: Readonly<Record<string, Json>>;
    }[];
    toolSourceRequest: (call: import('../storage/types').ToolCall) => SourceRequest;
    registerToolRequests: (calls: readonly import('../storage/types').ToolCall[]) => Promise<void>;
    toolAdmission: ReturnType<typeof createToolDispatchBatch> | undefined;
    toolBatchSize: number | undefined;
    fileBatches: Map<string, FileBatch>;
    recoveredContextRefreshOf: string | undefined;
    recoveredModelRetry: ModelRetrySource | undefined;
    recoveredOverflow: RunExecutionCheckpoint['overflow'];
    recoveredResponse: Extract<RunExecutionCheckpoint['loop'], { kind: 'response' }> | undefined;
    isSkillRead: (definition: ToolDefinition | undefined, modelExecutionId: string) => boolean;
  },
) {
  const {
    command,
    controller,
    resumed,
    orderedToolAdmission,
    scope,
    readCapabilities,
    checkCapabilities,
    failureStreak,
    completionGuidance,
    continuationState,
    restoredPlanProgressId,
    capture,
    projectToolPath,
    localImages,
    windowQuery,
    imageGuidance,
    messages,
    checkFreshness,
    modelTools,
    toolSourceRequest,
    registerToolRequests,
    fileBatches,
    recoveredResponse,
    isSkillRead,
  } = liveRun;
  let fileOrder: ReturnType<typeof fileCallOrder>;
  const loopContext: LoopContext = {
    toolFailureStreak: failureStreak,
    checkpoint: resumed?.loop,
    get modelId() {
      return liveRun.modelId;
    },
    signal: controller.signal,
    getMessages: async (signal) => {
      if (liveRun.recoveredOverflow?.stage === 'finished')
        throw new AgentError('model_context_overflow');
      if (liveRun.recoveredOverflow?.stage === 'compress') {
        const rebuilt = await messages(liveRun.recoveredOverflow.recovery, false, signal);
        liveRun.recoveredOverflow = { ...liveRun.recoveredOverflow, stage: 'dispatch' };
        return rebuilt;
      }
      return messages(
        undefined,
        liveRun.recoveredOverflow?.stage === 'dispatch' ||
          liveRun.recoveredContextRefreshOf !== undefined,
        signal,
      );
    },
    getTools: modelTools,
    prepareToolCalls: registerToolRequests,
    beginToolBatch: (calls, signal, cancel) => {
      liveRun.toolBatchActive = true;
      liveRun.toolBatchSize = calls.length;
      fileOrder = fileCallOrder(calls, scope.bindings);
      fileBatches.clear();
      if (!recoveredResponse || recoveredResponse.response.toolCalls !== calls) {
        for (const batch of consecutiveFileEditCandidates(calls)) {
          const deferred = Promise.withResolvers<ReadonlyMap<
            string,
            import('../execution').ToolExecutionResult
          > | null>();
          // An unstarted companion must not surface an unhandled rejection.
          void deferred.promise.catch(() => {});
          const state = {
            calls: batch,
            result: deferred.promise,
            resolve: deferred.resolve,
            reject: deferred.reject,
          };
          for (const call of batch) fileBatches.set(call.id, state);
        }
      }
      // Same-path dependencies, restored calls and mixed write batches keep the original ordering.
      const reads =
        calls.length > 1 &&
        !recoveredResponse &&
        !fileOrder?.waits.size &&
        calls.every((call) => {
          if (call.model?.error) return false;
          if (call.name === 'files.read')
            return (
              fileOrder?.readiness.has(call.id) &&
              scope.bindings.tools.get(call.name)?.version === '5'
            );
          return (
            call.name === 'shell.execute' &&
            scope.bindings.tools.get(call.name)?.version === '1' &&
            scope.bindings.extensions.some(
              (e) =>
                e.id === 'builtin.shell' &&
                e.tools?.some((t) => t.id === call.name && t.version === '1'),
            )
          );
        })
          ? new Set(calls.map((call) => call.id))
          : undefined;
      const current = orderedToolAdmission
        ? createToolDispatchBatch(
            calls.map((call) => call.id),
            signal,
            cancel,
            fileOrder?.readiness,
            reads,
            fileOrder?.observeCreation,
            fileOrder?.observations,
          )
        : undefined;
      const restoredRetirements =
        recoveredResponse?.response.toolCalls === calls
          ? new Set(
              recoveredResponse.settledCalls
                .filter((call) => call.exactUndispatchedRetirement)
                .map((call) => call.callId),
            )
          : undefined;
      liveRun.toolAdmission = current;
      return {
        complete: (id) => {
          fileOrder?.complete(id);
          current?.complete(id);
        },
        settled: (callId, result, dispatched) => {
          const exact =
            restoredRetirements?.has(callId) && current?.forCall(callId)?.allowsExactRetirement;
          if (exact) fileOrder?.retire(callId);
          current?.settled(callId, result, dispatched, exact || undefined);
        },
        finish() {
          current?.finish();
          fileOrder = undefined;
          liveRun.toolBatchActive = false;
          liveRun.toolBatchSize = undefined;
          fileBatches.clear();
          if (liveRun.toolAdmission === current) liveRun.toolAdmission = undefined;
        },
      };
    },
    executeModel: withSteering(async (request, stepId, signal, lifetime) => {
      signal.throwIfAborted();
      scope.appliedSteers?.clear();
      const tail = request.messages.at(-1);
      const lengthSourceId =
        tail?.sourceIds?.length === 1 &&
        canonicalJson(tail as unknown as Json) ===
          canonicalJson(outputLengthContinuation(tail.sourceIds[0]!) as unknown as Json)
          ? tail.sourceIds[0]!
          : undefined;
      const retryMessages = async (
        overflow?: ContextOverflowRecovery,
        refusal?: FinalContextBudgetRefusal,
      ) => {
        // Refresh persisted history, current human input, capabilities and Sources
        // normally. Only the loop's non-persistent length suffix is restored.
        const fresh = await messages(overflow, false, signal, refusal);
        if (!lengthSourceId) return fresh;
        const source = await this.options.store.getExecution(lengthSourceId);
        const result = source?.result;
        if (
          source?.kind !== 'model' ||
          source.status !== 'succeeded' ||
          source.originStoreId !== liveRun.run.originStoreId ||
          source.sessionId !== liveRun.run.sessionId ||
          source.runId !== liveRun.run.id ||
          source.originCommandId !== command.id ||
          source.rootWorkCommandId !== liveRun.run.rootWorkCommandId ||
          source.rootWorkSeq !== liveRun.run.rootWorkSeq ||
          !result ||
          typeof result !== 'object' ||
          Array.isArray(result) ||
          result.finishReason !== 'length'
        )
          throw new AgentError('run_continuation_invalid');
        const partial = await this.readModelOutput({
          expectedStoreId: liveRun.run.originStoreId,
          sessionId: liveRun.run.sessionId,
          subjectId: command.subjectId,
          executionId: source.id,
          signal,
        });
        const originals = fresh.filter(
          (message) =>
            message.role === 'assistant' &&
            message.sourceIds?.length === 1 &&
            message.sourceIds[0] === source.id,
        );
        if (originals.length === 0) {
          // A normal automatic compression can legitimately absorb the saved
          // partial. Prove that exact selected coverage, then retire the old
          // response-level suffix instead of restoring out-of-window history.
          const query = {
            expectedStoreId: liveRun.run.originStoreId,
            sessionId: liveRun.run.sessionId,
            messageLimit: 1,
            sourceLimit: 1,
          };
          const selected = await this.options.store.getModelContext(query);
          const compression = selected.compression;
          if (!compression || selected.selection.id !== liveRun.run.contextSelectionId)
            throw new AgentError('run_continuation_invalid');
          const origin = await this.options.store.getCompressionOrigin({
            expectedStoreId: liveRun.run.originStoreId,
            sessionId: liveRun.run.sessionId,
            subjectId: command.subjectId,
            compressionId: compression.id,
          });
          const summary = await this.readModelOutput({
            expectedStoreId: liveRun.run.originStoreId,
            sessionId: origin.originSessionId,
            subjectId: command.subjectId,
            executionId: origin.modelExecutionId,
            signal,
          });
          const summaryExecution = await this.options.store.getExecution(origin.modelExecutionId);
          const expectedSummaryText = imageArchiveSummaryText(
            summary.output.content + coveredToolProgress(origin, summaryExecution),
            (summaryExecution?.decisionSource as Record<string, Json> | null)
              ?.imageArchiveDirectory === true,
          );
          const summaries = fresh.filter(
            (message) =>
              liveRun.compressionSummaryMessages.includes(message) &&
              message.role === 'user' &&
              message.sourceIds?.length === 1 &&
              message.sourceIds[0] === compression.id &&
              message.content === expectedSummaryText,
          );
          if (
            !summary.output.complete ||
            summary.output.toolCalls.length !== 0 ||
            summaries.length !== 1 ||
            summaries[0]!.role !== 'user' ||
            summaries[0]!.content !== expectedSummaryText
          )
            throw new AgentError('run_continuation_invalid');
          let covered = 0;
          let afterSeq: string | undefined;
          do {
            signal.throwIfAborted();
            const page = await this.options.store.getExpandedContext({
              ...query,
              contextSelectionId: selected.selection.id,
              upperSeq: compression.coveredThroughSeq,
              afterSeq,
              messageLimit: 200,
              byteLimit: 8 * 1024 * 1024,
            });
            for (const message of page.messages) {
              if (
                message.role !== 'assistant' ||
                message.status !== 'complete' ||
                message.runId !== source.runId ||
                message.sourceIds?.length !== 1 ||
                message.sourceIds[0] !== source.id
              )
                continue;
              const descriptor = (result as Record<string, Json>).modelOutput;
              if (
                descriptor
                  ? !message.modelOutput ||
                    canonicalJson(message.modelOutput as unknown as Json) !==
                      canonicalJson(descriptor)
                  : message.content !== partial.output.content
              )
                throw new AgentError('run_continuation_invalid');
              covered++;
            }
            afterSeq = page.nextAfterSeq ?? undefined;
          } while (afterSeq !== undefined);
          const current = await this.options.store.getModelContext(query);
          if (
            !partial.output.complete ||
            partial.output.toolCalls.length !== 0 ||
            !partial.output.content.trim() ||
            covered !== 1 ||
            current.selection.id !== selected.selection.id ||
            current.compression?.id !== compression.id
          )
            throw new AgentError('run_continuation_invalid');
          return fresh;
        }
        const suffix = outputLengthContinuation(source.id);
        if (
          !partial.output.complete ||
          partial.output.toolCalls.length !== 0 ||
          !partial.output.content.trim() ||
          originals.length !== 1 ||
          originals[0]!.content !== partial.output.content ||
          fresh.some(
            (message) =>
              canonicalJson(message as unknown as Json) ===
              canonicalJson(suffix as unknown as Json),
          )
        )
          throw new AgentError('run_continuation_invalid');
        return [...fresh, suffix];
      };
      let current = request;
      let attempt = 0;
      let localBudgetReplanned = false;
      let modelRetry = liveRun.recoveredModelRetry;
      liveRun.recoveredModelRetry = undefined;
      let overflowRecovery = liveRun.recoveredOverflow?.recovery;
      liveRun.recoveredOverflow = undefined;
      const rememberGuidanceDelivery = () => {
        if (
          liveRun.continuationDirective &&
          liveRun.captured.some(
            (source) =>
              source.id ===
                `${liveRun.continuationDirective!.extensionId}:completion:${liveRun.run.id}` &&
              source.digest === liveRun.continuationDirective!.sourceDigest,
          )
        )
          completionGuidance.set(
            liveRun.continuationDirective.extensionId,
            liveRun.continuationDirective.key,
          );
      };
      // A persisted planned observation is still unsent. Resume precisely that
      // request, under today's authority, then build a *business* decision. Its
      // text is never a kernel ModelResponse and its empty tool surface is never
      // reused for the subsequent ordinary step.
      const savedPlan =
        resumed?.plannedModel?.id === request.requestId ? resumed.plannedModel : undefined;
      if (modelRetry && !savedPlan)
        await waitForModelRetry(
          modelRetry.attempt,
          controller.signal,
          modelRetry.maxAttempts === null ? 'reconnect' : 'empty_response',
        );
      const savedWindow = savedPlan
        ? imageWindowScope(
            resumed?.modelSource?.imageWindow as unknown as ImageWindowScope | undefined,
            request,
          )
        : undefined;
      const observerSuffix = ':image-observation:' + request.requestId;
      if (savedWindow?.kind === 'observation' && !stepId.endsWith(observerSuffix))
        throw new AgentError('run_continuation_invalid');
      const businessStep =
        savedWindow?.kind === 'observation' ? stepId.slice(0, -observerSuffix.length) : stepId;
      const savedProjection =
        savedPlan && resumed?.modelSource?.imageAvailabilityProjection === true;
      if (savedWindow || savedProjection) {
        localImages.clear();
        // A planned kernel checkpoint bypasses getMessages; recover current
        // source locators from selected history without compressing or dispatching.
        await this.modelMessages(
          liveRun.run.sessionId,
          liveRun.run.originStoreId,
          signal,
          command.subjectId,
          false,
          undefined,
          liveRun.run,
          undefined,
          undefined,
          scope.bindings.tools,
          undefined,
          frozenModelInputLimit(liveRun.run.configuration, liveRun.modelId),
          localImages,
        );
      }
      let imageReplans = 0;
      while (true) {
        let wireWindow: ImageWindowScope | undefined;
        let selectedForRequest: LocalImageSource[] = [];
        let actual = current;
        let calibration: Awaited<ReturnType<typeof contextCalibration>> | undefined;
        const query = localImages.size ? await windowQuery() : undefined;
        if (query && liveRun.recoveredContextRefreshOf)
          throw new AgentError('run_continuation_invalid');
        const freshImageScope = async () => {
          await checkFreshness();
          if (query) {
            if ((await windowQuery()).route !== query.route)
              throw new AgentError('capability_refresh_required');
            await verifyImageSources(this.options.store, query, selectedForRequest, signal);
          }
        };
        const callModel = async (
          dispatch: ExecutionScope,
          modelRequest: ModelRequest,
          executionStep: string,
          planned?: ExecutionRecord,
        ) => {
          const window = dispatch.imageWindow;
          let retry = planned && window ? undefined : dispatch.modelRetry;
          const savedRetry = window
            ? (planned?.decisionSource as Record<string, Json> | undefined)?.retry
            : undefined;
          const savedAttempt = (savedRetry as Record<string, Json> | undefined)?.attempt;
          if (
            savedRetry !== undefined &&
            (typeof savedAttempt !== 'number' ||
              !Number.isSafeInteger(savedAttempt) ||
              savedAttempt < 2)
          )
            throw new AgentError('run_continuation_invalid');
          const initialAttempt = typeof savedAttempt === 'number' ? savedAttempt : 1;
          let requestForAttempt = modelRequest;
          let stepForAttempt = executionStep;
          for (;;) {
            actual = requestForAttempt;
            try {
              return await this.execution.model(
                {
                  ...dispatch,
                  contextInputLimit: runtimeModelInputLimit(
                    dispatch.run.configuration,
                    requestForAttempt.modelId,
                    liveRun.windowBudget?.usableInputTokens,
                  ),
                  ...(retry ? { modelRetry: retry } : {}),
                  continuation: await continuationState(),
                },
                liveRun.model!,
                requestForAttempt,
                stepForAttempt,
                planned,
              );
            } catch (error) {
              if (!window || overflowRecovery || !ModelAttemptError.isInstance(error)) throw error;
              retry = await nextModelRetry(
                this.options.store,
                dispatch.run,
                requestForAttempt.requestId,
                retry?.attempt ?? initialAttempt,
                error,
                signal,
                true,
              );
              // Keep the verified image members and request together across attempts.
              // The execution rechecks the route and sources at each dispatch.
              const requestId = crypto.randomUUID();
              requestForAttempt = { ...requestForAttempt, requestId };
              stepForAttempt =
                window.kind === 'observation'
                  ? businessStep + ':image-observation:' + requestId
                  : executionStep + ':image-retry:' + requestId;
              planned = undefined;
            }
          }
        };
        try {
          if (attempt === 0 && savedProjection && !savedWindow) {
            // This sealed business request contains notes rather than pixels.
            // Never infer access to the source again from a historical note.
            if (!query || resumed?.modelSource?.imageAvailabilityRoute !== query.route)
              throw new AgentError('image_source_unverified');
            selectedForRequest = orderedImageSources(request.messages, localImages);
            if (!selectedForRequest.length) throw new AgentError('image_source_unverified');
            await freshImageScope();
          }
          if (attempt === 0 && savedWindow) {
            if (!query || query.route !== savedWindow.route)
              throw new AgentError('image_source_unverified');
            const ids = new Set(savedWindow.members.map((m) => m.executionId));
            const archived = [...localImages.values()].filter((s) =>
              ids.has(s.locator.executionId),
            );
            if (archived.length !== ids.size) throw new AgentError('image_source_unverified');
            selectedForRequest = savedProjection
              ? orderedImageSources(request.messages, localImages)
              : archived;
            await freshImageScope();
            // The sealed provider input is authoritative, but no longer grants
            // access when a selected source or its immutable member is missing.
            for (const member of savedWindow.members)
              await imagePayload(
                localImages,
                [member],
                (r) => this.readBody(r, signal, liveRun.run.originStoreId),
                signal,
              );
            wireWindow = savedWindow;
            if (savedWindow.kind === 'observation') {
              await callModel(
                {
                  ...scope,
                  signal,
                  decisionSources: liveRun.captured,
                  checkFreshness: freshImageScope,
                  imageWindow: savedWindow,
                },
                request,
                stepId,
                savedPlan,
              );
              await freshImageScope();
              const next = await deliveryFacts(this.options.store, query, selectedForRequest);
              assertImageReceipt(savedWindow.members, next.confirmed);
              current = {
                ...request,
                requestId: crypto.randomUUID(),
                messages: await retryMessages(),
                tools: modelTools(),
              };
              attempt++;
              continue;
            }
          } else if (query && !(attempt === 0 && savedPlan)) {
            const src = orderedImageSources(current.messages, localImages);
            for (;;) {
              const facts = await deliveryFacts(this.options.store, query, src);
              const plan = deliveryPlan(src, facts);
              const fragment = plan.observe[0];
              // Only one bounded detached payload is materialized at once.
              const members = fragment ?? plan.business;
              const selectedIds = new Set(members.map((m) => m.executionId));
              // Notes projected into a business tool result require the same
              // current source authority as pixels, even when none are resent.
              selectedForRequest = fragment
                ? src.filter((x) => selectedIds.has(x.locator.executionId))
                : src;
              await freshImageScope();
              const pixels = await imagePayload(
                localImages,
                members,
                (r) => this.readBody(r, signal, liveRun.run.originStoreId),
                signal,
              );
              if (!fragment) {
                actual = businessProjection(current, localImages, members, facts.confirmed, pixels);
                wireWindow = members.length
                  ? { version: 1, kind: 'business', route: query.route, members }
                  : undefined;
                break;
              }
              wireWindow = { version: 1, kind: 'observation', route: query.route, members };
              const task =
                command.request &&
                typeof command.request === 'object' &&
                !Array.isArray(command.request) &&
                typeof command.request.content === 'string'
                  ? command.request.content
                  : 'Describe the selected visual sources.';
              const latest = imageGuidance.latest;
              const guide =
                latest &&
                current.messages.some(
                  (message) =>
                    message.role === 'user' &&
                    message.sourceIds?.length === 1 &&
                    message.sourceIds[0] === latest.commandId,
                )
                  ? latest.content
                  : undefined;
              const rq = observationRequest(
                crypto.randomUUID(),
                liveRun.modelId,
                task,
                localImages,
                members,
                pixels,
                guide,
              );
              const observation = await callModel(
                {
                  ...scope,
                  signal,
                  decisionSources: liveRun.captured,
                  checkFreshness: freshImageScope,
                  imageWindow: wireWindow,
                },
                rq,
                businessStep + ':image-observation:' + rq.requestId,
              );
              await freshImageScope();
              if (
                observation.finishReason !== 'stop' ||
                observation.toolCalls.length ||
                !observation.content.trim()
              )
                throw new AgentError('image_observation_invalid');
              // The Store's completed execution, not this return value, advances coverage.
              const next = await deliveryFacts(this.options.store, query, selectedForRequest);
              assertImageReceipt(members, next.confirmed);
            }
          }
          // The stop may settle after history assembly. Only refresh an
          // unsealed request and keep its original Tool pairing.
          if (!savedPlan || attempt > 0) {
            const refreshed = await refreshAgentInterruptResults(
              this.options.store,
              actual.messages,
              liveRun.historySnapshot.agentInterrupts,
              command.subjectId,
              signal,
            );
            if (refreshed !== actual.messages)
              actual = {
                ...actual,
                messages:
                  scope.sessionPrefix?.appendInterruptUpdates(actual.messages, refreshed) ??
                  refreshed,
              };
            const withNotices = liveRun.notices.append(
              actual.messages,
              liveRun.run,
              liveRun.modelId,
              !!wireWindow,
            );
            if (withNotices !== actual.messages) actual = { ...actual, messages: withNotices };
          }
          const usableInput = runtimeModelInputLimit(
            liveRun.run.configuration,
            liveRun.modelId,
            liveRun.windowBudget?.usableInputTokens,
          );
          calibration =
            overflowRecovery || usableInput !== undefined
              ? await contextCalibration(this.options.store, liveRun.run, actual.modelId)
              : undefined;
          let preparedContextBudget: PreparedContextBudget | undefined;
          if (overflowRecovery || usableInput !== undefined) {
            const sizedRequest = decisionBudgetRequest(actual, scope);
            if (
              overflowRecovery &&
              localContextTokens(sizedRequest, calibration) >= overflowRecovery.inputTokens
            )
              throw new AgentError('model_context_overflow');
            if (usableInput !== undefined) {
              const baseline = await this.readTokenBaseline(
                liveRun.run,
                liveRun.modelId,
                actual.messages,
                command.subjectId,
                signal,
              );
              // Freeze the exact token surface before retaining its observation.
              // If final dispatch transforms the surface it must reproject.
              const prepared = freeze(sizedRequest);
              const measuredOutputs = await readMeasuredContinuationOutputs(
                this,
                liveRun.run,
                prepared.modelId,
                prepared.messages,
                signal,
              );
              const projection = await projectModelContextAsync(
                prepared,
                baseline,
                signal,
                measuredOutputs,
                calibration,
              );
              preparedContextBudget = freeze({
                binding: contextBudgetBinding(liveRun.run, prepared.modelId, usableInput),
                request: prepared,
                baseline,
                measuredOutputs,
                projection,
              });
              if (projection.totalInputTokens > usableInput)
                throw new AgentError('compression_insufficient_space');
            }
          }
          const trailing = actual.messages.at(-1);
          const response = await callModel(
            {
              ...scope,
              signal,
              decisionSources: liveRun.captured,
              checkFreshness: query ? freshImageScope : checkFreshness,
              ...(scope.appliedSteers && {
                steering: {
                  lifetime,
                  applied: scope.appliedSteers,
                  trailingNotice: isChildCapacityNotice(trailing) ? trailing.content : undefined,
                },
              }),
              watchSteer: (interrupt) => {
                const runId = liveRun.run.id;
                this.steerableModels.set(runId, interrupt);
                this.controlObservation.markDirty();
                return () => {
                  if (this.steerableModels.get(runId) === interrupt)
                    this.steerableModels.delete(runId);
                };
              },
              ...(wireWindow ? { imageWindow: wireWindow } : {}),
              ...(usableInput === undefined ? {} : { contextInputLimit: usableInput }),
              preparedContextBudget,
              ...(selectedForRequest.length
                ? {
                    imageAvailabilityProjection: true as const,
                    imageAvailabilityRoute: query!.route,
                  }
                : {}),
              ...(modelRetry ? { modelRetry } : {}),
              ...(liveRun.recoveredContextRefreshOf
                ? { contextRefreshOf: liveRun.recoveredContextRefreshOf }
                : {}),
              ...(overflowRecovery ? { overflowRecovery } : {}),
            },
            attempt === 0 ? actual : { ...actual, modelId: liveRun.modelId },
            attempt === 0 ? stepId : `${businessStep}:refresh:${attempt}`,
            attempt === 0 && resumed?.plannedModel?.id === request.requestId
              ? resumed.plannedModel
              : undefined,
          );
          if (liveRun.childNaming && this.options.readMaxConcurrentSubagents)
            liveRun.notices.accept(liveRun.run, liveRun.modelId);
          rememberMcpVisualReceipt(
            liveRun.historySnapshot.mcpVisualReceipt,
            liveRun.run,
            response.executionId,
            actual.messages,
          );
          scope.sessionPrefix?.remember(actual.messages, liveRun.captured);
          rememberGuidanceDelivery();
          liveRun.recoveredContextRefreshOf = undefined;
          return response;
        } catch (error) {
          signal.throwIfAborted();
          if (
            liveRun.recoveredContextRefreshOf &&
            (await this.options.store.getExecution(actual.requestId))
          )
            liveRun.recoveredContextRefreshOf = undefined;
          // The final canonical wire may differ from the earlier projection after
          // native surface preparation. Re-enter ordinary automatic compression
          // once, but only on the actual local, never-dispatched refusal. Never
          // describe this as a provider overflow or replay a started request.
          if (
            error instanceof FinalContextBudgetRefusal &&
            error.executionId === actual.requestId &&
            !localBudgetReplanned &&
            !wireWindow &&
            !overflowRecovery &&
            liveRun.windowBudget
          ) {
            const rejected = await this.options.store.getExecution(actual.requestId);
            const result = rejected?.result as Record<string, Json> | null | undefined;
            if (
              rejected?.kind === 'model' &&
              rejected.status === 'failed' &&
              rejected.runId === liveRun.run.id &&
              rejected.sessionId === liveRun.run.sessionId &&
              rejected.originStoreId === liveRun.run.originStoreId &&
              !rejected.authorization?.dispatched &&
              result?.code === 'compression_insufficient_space' &&
              result.dispatchCommitted === false
            ) {
              localBudgetReplanned = true;
              current = {
                ...current,
                requestId: crypto.randomUUID(),
                messages: await retryMessages(undefined, error),
                tools: modelTools(),
              };
              attempt++;
              continue;
            }
          }
          if (ModelContextOverflowError.isInstance(error)) {
            signal.throwIfAborted();
            if (wireWindow || overflowRecovery) throw new AgentError('model_context_overflow');
            const failed = await this.options.store.getExecution(actual.requestId);
            if (
              !rejectedContextOverflow(failed) ||
              failed.runId !== liveRun.run.id ||
              failed.sessionId !== liveRun.run.sessionId ||
              failed.originStoreId !== liveRun.run.originStoreId
            )
              throw new AgentError('model_context_overflow');
            overflowRecovery = {
              executionId: actual.requestId,
              inputTokens: localContextTokens(
                {
                  ...createModelToolSurface(actual, scope.bindings.tools).request,
                  ...(scope.sessionPrefix?.tools ? { tools: scope.sessionPrefix.tools } : {}),
                },
                calibration,
              ),
            };
            current = {
              ...current,
              requestId: crypto.randomUUID(),
              messages: await retryMessages(overflowRecovery),
              tools: modelTools(),
            };
            attempt++;
            continue;
          }
          if (wireWindow && ModelRequestLimitError.isInstance(error)) {
            const failed = await this.options.store.getExecution(actual.requestId);
            if (
              !failed ||
              failed.kind !== 'model' ||
              failed.runId !== liveRun.run.id ||
              failed.status !== 'failed' ||
              (failed.result as Record<string, Json> | null)?.code !==
                'model_request_body_too_large'
            )
              throw error;
            if (wireWindow.members.length === 1 && wireWindow.kind === 'observation')
              throw new AgentError('image_member_provider_limit');
            if (++imageReplans > 8) throw new AgentError('image_delivery_limit');
            signal.throwIfAborted();
            current = {
              ...current,
              requestId: crypto.randomUUID(),
              messages: await retryMessages(),
              tools: modelTools(),
            };
            attempt++;
            continue;
          }
          if (ModelRequestLimitError.isInstance(error))
            throw new AgentError('model_request_body_too_large');
          if (ModelAttemptError.isInstance(error)) {
            if (overflowRecovery) throw error;
            // An image failure escaping callModel has no confirmed retry boundary.
            if (wireWindow)
              throw new AgentError(
                wireWindow.kind === 'observation'
                  ? 'image_observation_outcome_unknown'
                  : 'image_delivery_outcome_unknown',
              );
            modelRetry = await nextModelRetry(
              this.options.store,
              scope.run,
              current.requestId,
              modelRetry?.attempt ?? 1,
              error,
              signal,
            );
            current = {
              ...current,
              requestId: crypto.randomUUID(),
              messages: await retryMessages(),
              tools: modelTools(),
            };
            attempt++;
            continue;
          }
          if (
            !(error instanceof AgentError) ||
            ![
              'context_refresh_required',
              'capability_refresh_required',
              'input_pending',
              'superseded_by_user_input',
              'model_interrupted_by_steer',
            ].includes(error.code)
          )
            throw error;
          if (
            overflowRecovery &&
            (await this.options.store.getExecution(actual.requestId))?.authorization?.dispatched
          )
            throw error;
          if (error.code === 'model_interrupted_by_steer') modelRetry = undefined;
          else await waitForModelRetry(attempt + 2, signal, 'refresh');
          signal.throwIfAborted();
          current = {
            ...request,
            requestId: crypto.randomUUID(),
            messages: await messages(undefined, overflowRecovery !== undefined, signal),
            tools: modelTools(),
          };
          attempt++;
        }
      }
    }),
    executeTool: async (call, stepId, source, signal) => {
      const batch = fileBatches.get(call.id);
      const batchLeader = batch?.calls[0]?.id === call.id;
      if (batch && !batchLeader) {
        const covered = (await waitForFileCall(batch.result, signal))?.get(call.id);
        if (covered) {
          // This advances the ordered queue only; the durable companion was not dispatched.
          liveRun.toolAdmission?.forCall(call.id)?.dispatched();
          return covered;
        }
      }
      try {
        const dependency = fileOrder?.waits.get(call.id);
        const cancelledFileDependency = dependency
          ? await waitForFileCall(dependency, signal)
          : false;
        const decisionSources = structuredClone(liveRun.captured);
        const modelRequests = new Map(structuredClone([...liveRun.capturedRequests.entries()]));
        const decisionRequests = new Map(modelRequests);
        const request = toolSourceRequest(call);
        decisionRequests.set(await sourceRequestKey(request), request);
        const decisionInputVersion = liveRun.capturedInputVersion;
        const decisionCapabilities = liveRun.capabilityFingerprint;
        const decisionBindings = scope.bindings;
        const decisionSelection =
          decisionBindings.sources?.discoverInstructions && liveRun.sourceSelection
            ? {
                ...liveRun.sourceSelection,
                instructionIds: new Set(decisionSources.map((s) => s.id)),
              }
            : liveRun.sourceSelection;
        const definition = decisionBindings.tools.get(call.name);
        const skillRead = isSkillRead(definition, source);
        const readBehavior =
          definition?.id === 'files.read'
            ? decisionBindings.toolBehaviors?.find(
                ({ capability, workspaceRead }) =>
                  workspaceRead &&
                  capability.kind === 'tool' &&
                  capability.definitionId === definition.id &&
                  capability.definitionVersion === definition.version,
              )
            : undefined;
        // The Planning gate compares this exact observation to the current
        // revision for effects. A sibling progress update must not withdraw
        // otherwise independent reads or replace the original decision proof.
        const stableSources = (sources: ContextSource[]) =>
          sources.filter(({ id }) => id !== restoredPlanProgressId);
        const digestSources = (sources: ContextSource[]) =>
          semanticDigest(JSON.parse(JSON.stringify(stableSources(sources))) as Json);
        let continuationSources = decisionSources;
        let decisionDigest = await digestSources(continuationSources);
        const checkWorkspaceRead = async (executionId: string): Promise<boolean> => {
          const workspaceRead = readBehavior?.workspaceRead;
          if (!workspaceRead || !decisionBindings.executionRoot) return false;
          const [model, tool] = await Promise.all([
            this.options.store.getExecution(source),
            this.options.store.getExecution(executionId),
          ]);
          if (
            model?.kind !== 'model' ||
            model.status !== 'succeeded' ||
            model.modelDispatched !== true ||
            model.runId !== liveRun.run.id ||
            model.sessionId !== liveRun.run.sessionId ||
            model.originStoreId !== liveRun.run.originStoreId ||
            model.stepId !== stepId ||
            tool?.kind !== 'tool' ||
            tool.status !== 'planned' ||
            tool.runId !== liveRun.run.id ||
            tool.sessionId !== liveRun.run.sessionId ||
            tool.originStoreId !== liveRun.run.originStoreId ||
            tool.stepId !== stepId ||
            tool.callId !== call.id ||
            tool.definitionId !== definition?.id ||
            tool.definitionVersion !== definition.version ||
            canonicalJson(tool.input) !== canonicalJson(request.input)
          )
            return false;
          const modelSource = model.decisionSource as Record<string, Json>;
          const toolSource = tool.decisionSource as Record<string, Json>;
          const expectedRoot = canonicalJson(decisionBindings.executionRoot as unknown as Json);
          if (
            toolSource?.modelExecutionId !== model.id ||
            canonicalJson(toolSource.executionRoot ?? null) !== expectedRoot ||
            canonicalJson(modelSource?.executionRoot ?? null) !== expectedRoot ||
            !Array.isArray(modelSource?.toolBindings) ||
            !modelSource.toolBindings.some(
              (value) =>
                canonicalJson(value) ===
                canonicalJson({
                  id: definition.id,
                  version: definition.version,
                  extensionId: 'builtin.files',
                }),
            ) ||
            !Array.isArray(modelSource.toolBehaviorBindings) ||
            !modelSource.toolBehaviorBindings.some(
              (value) =>
                canonicalJson(value) ===
                canonicalJson(this.reviewBinding(readBehavior) as unknown as Json),
            )
          )
            return false;
          const route = await workspaceRead({
            kind: 'tool',
            sessionId: liveRun.run.sessionId,
            runId: liveRun.run.id,
            executionId,
            definitionId: definition.id,
            definitionVersion: definition.version,
            input: request.input,
            signal,
          });
          if (!route) return false;
          if (canonicalJson(route.root as unknown as Json) !== expectedRoot)
            throw new AgentError('execution_root_changed');
          const root = fileURLToPath(route.root.effectiveRootUri);
          const contains = (directory: string, path: string) => {
            const child = relative(directory, path);
            return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
          };
          const project = (source: ContextSource) =>
            source.kind === 'project_instruction' &&
            source.id.startsWith(`project:${scope.workspaceId}:`) &&
            source.role === 'user' &&
            source.placement === 'after_history';
          const knowledge = (source: ContextSource) =>
            source.scope === 'run-knowledge' &&
            (source.kind === 'skill' ||
              source.kind === 'skill_resource' ||
              source.kind === 'skill_catalogue');
          const previous = stableSources(continuationSources).filter(
            (source) =>
              !knowledge(source) &&
              (!project(source) ||
                (contains(root, source.scope) && contains(source.scope, dirname(route.path)))),
          );
          const hostSources = new Map<string, ContextSource>();
          const current = await capture(decisionRequests.values(), decisionBindings, hostSources, {
            ...(decisionSelection ?? { skillReads: [], skillResourceIds: new Set<string>() }),
            workspaceRead: request,
          });
          // Scoped hosts return the pinned set, including directories outside this read.
          if (decisionBindings.sources?.discoverInstructions) {
            for (let i = current.length - 1; i >= 0; i--) {
              const item = current[i]!;
              if (project(item) && !contains(item.scope, dirname(route.path))) current.splice(i, 1);
            }
          }
          const known = new Set(previous.map(({ id }) => id));
          const additions = stableSources(current).filter(({ id }) => !known.has(id));
          const previouslyObserved = [...modelRequests.values()].flatMap((entry) => {
            if (
              entry.instructionEpoch !== undefined &&
              entry.instructionEpoch !== request.instructionEpoch
            )
              return [];
            const path = projectToolPath(entry);
            return path === undefined ? [] : [resolve(root, path)];
          });
          if (
            (await digestSources(current.filter(({ id }) => known.has(id)))) !==
              (await digestSources(previous)) ||
            additions.some(
              (source) =>
                !project(source) ||
                source.scope === root ||
                canonicalJson(source as unknown as Json) !==
                  canonicalJson((hostSources.get(source.id) ?? null) as unknown as Json) ||
                previouslyObserved.some((path) => contains(source.scope, path)),
            )
          )
            throw new AgentError('context_refresh_required');
          return true;
        };
        const checkToolSources = async (executionId?: string) => {
          const capabilities = await readCapabilities(undefined, true);
          if (capabilities && capabilities.fingerprint !== decisionCapabilities) {
            // An independently approved MCP connection may remain pending while a
            // sibling connection publishes its catalogue. Keep the exact original
            // model/call/approval: only an unrelated catalogue change is tolerated.
            // The normal dispatch authorization (including its current policy read
            // set) and the source connection adapter still validate the effect.
            if (executionId && definition?.id === 'mcp.connect' && definition.version === '1') {
              const original = decisionBindings.capabilitySnapshot as
                | Record<string, Json>
                | undefined;
              const fresh = capabilities.snapshot as Record<string, Json> | undefined;
              const before = original?.catalogue as Record<string, Json> | undefined;
              const after = fresh?.catalogue as Record<string, Json> | undefined;
              const { serverId } = request.input as Record<string, Json>;
              const target = (
                catalogue: Record<string, Json> | undefined,
                key: 'selected' | 'cached',
              ) => {
                const rows = catalogue?.[key];
                return Array.isArray(rows)
                  ? rows.filter((entry) => {
                      const row = entry as Record<string, Json>;
                      return row && (key === 'selected' ? row.id : row.serverId) === serverId;
                    })
                  : undefined;
              };
              const withoutCache = (snapshot: Record<string, Json> | undefined) => {
                if (
                  !snapshot ||
                  !snapshot.catalogue ||
                  typeof snapshot.catalogue !== 'object' ||
                  Array.isArray(snapshot.catalogue)
                )
                  return null;
                const { cached: _cached, ...catalogue } = snapshot.catalogue as Record<
                  string,
                  Json
                >;
                return { ...snapshot, catalogue };
              };
              const oldTarget = target(before, 'selected');
              const newTarget = target(after, 'selected');
              const oldCache = target(before, 'cached');
              const newCache = target(after, 'cached');
              const oldBehavior = decisionBindings.toolBehaviors?.find(
                ({ capability }) =>
                  capability.kind === 'tool' &&
                  capability.definitionId === definition.id &&
                  capability.definitionVersion === definition.version,
              );
              const newBehavior = capabilities.selected.toolBehaviors.find(
                ({ capability }) =>
                  capability.kind === 'tool' &&
                  capability.definitionId === definition.id &&
                  capability.definitionVersion === definition.version,
              );
              if (
                typeof serverId === 'string' &&
                oldTarget?.length === 1 &&
                newTarget?.length === 1 &&
                typeof (oldTarget[0] as Record<string, Json>).configDigest === 'string' &&
                canonicalJson(oldTarget) === canonicalJson(newTarget) &&
                oldCache?.length === 0 &&
                newCache?.length === 0 &&
                withoutCache(original) !== null &&
                canonicalJson(withoutCache(original)) === canonicalJson(withoutCache(fresh)) &&
                canonicalJson(before?.cached ?? null) !== canonicalJson(after?.cached ?? null) &&
                capabilities.selected.extensionIds.get(definition.id) === 'builtin.mcp' &&
                decisionBindings.extensions.some(
                  (extension) =>
                    extension.id === 'builtin.mcp' &&
                    extension.version === '1' &&
                    extension.tools?.some(
                      (tool) => tool.id === definition.id && tool.version === definition.version,
                    ),
                ) &&
                capabilities.selected.definitions.get(definition.id)?.version ===
                  definition.version &&
                canonicalJson(
                  capabilities.selected.definitions.get(definition.id)?.inputSchema ?? null,
                ) === canonicalJson(definition.inputSchema) &&
                oldBehavior &&
                newBehavior &&
                canonicalJson(this.reviewBinding(oldBehavior) as unknown as Json) ===
                  canonicalJson(this.reviewBinding(newBehavior) as unknown as Json)
              ) {
                const [model, planned] = await Promise.all([
                  this.options.store.getExecution(source),
                  this.options.store.getExecution(executionId),
                ]);
                const interactionId = planned?.interactionBinding?.interactionId;
                const approval = interactionId
                  ? await this.options.store.getInteraction({
                      expectedStoreId: liveRun.run.originStoreId,
                      sessionId: liveRun.run.sessionId,
                      interactionId,
                    })
                  : null;
                if (
                  model?.kind === 'model' &&
                  model.status === 'succeeded' &&
                  model.modelDispatched === true &&
                  model.runId === liveRun.run.id &&
                  model.sessionId === liveRun.run.sessionId &&
                  model.originStoreId === liveRun.run.originStoreId &&
                  model.stepId === stepId &&
                  planned?.kind === 'tool' &&
                  (planned.status === 'planned' ||
                    (['dispatching', 'running'].includes(planned.status) &&
                      planned.authorization?.dispatched === true &&
                      planned.interactionBinding?.decisionRevision != null &&
                      planned.interactionBinding.decisionRevision ===
                        approval?.acceptedDecisionRevision)) &&
                  planned.cancelRequestedAt === null &&
                  planned.runId === liveRun.run.id &&
                  planned.sessionId === liveRun.run.sessionId &&
                  planned.originStoreId === liveRun.run.originStoreId &&
                  planned.stepId === stepId &&
                  planned.callId === call.id &&
                  planned.definitionId === definition.id &&
                  planned.definitionVersion === definition.version &&
                  canonicalJson(planned.input) === canonicalJson(request.input) &&
                  (planned.decisionSource as Record<string, Json>).modelExecutionId === model.id &&
                  canonicalJson(
                    (model.decisionSource as Record<string, Json>).capabilitySnapshot ?? null,
                  ) === canonicalJson(original ?? null) &&
                  approval?.kind === 'approval' &&
                  approval.runId === planned.runId &&
                  approval.state === 'answered' &&
                  approval.executionId === executionId &&
                  approval.attempt === planned.attempt &&
                  approval.definitionId === definition.id &&
                  approval.definitionVersion === definition.version &&
                  approval.inputDigest === (await semanticDigest(request.input)) &&
                  approval.answer?.kind === 'approval' &&
                  approval.answer.decision === 'approve' &&
                  approval.answer.optionId === 'once'
                )
                  return;
              }
            }
            // A saved Web approval still binds this exact network effect when
            // its original project disappears. New decisions use fresh capabilities.
            const extensionId = decisionBindings.extensions.find((extension) =>
              extension.tools?.some(
                (tool) => tool.id === definition?.id && tool.version === definition.version,
              ),
            )?.id;
            if (
              !executionId ||
              !decisionBindings.executionRoot ||
              definition?.version !== '1' ||
              !(
                (definition.id === 'web_fetch' && extensionId === 'builtin.web') ||
                (definition.id === 'web.search' && extensionId === 'builtin.web-search')
              ) ||
              !capabilities.snapshot ||
              typeof capabilities.snapshot !== 'object' ||
              Array.isArray(capabilities.snapshot) ||
              capabilities.snapshot.workspaceUnavailable !== true ||
              capabilities.selected.definitions.get(definition.id)?.version !==
                definition.version ||
              capabilities.selected.extensionIds.get(definition.id) !== extensionId
            )
              throw new AgentError('capability_refresh_required');
            const planned = await this.options.store.getExecution(executionId);
            const interactionId = planned?.interactionBinding?.interactionId;
            const approval = interactionId
              ? await this.options.store.getInteraction({
                  expectedStoreId: liveRun.run.originStoreId,
                  sessionId: liveRun.run.sessionId,
                  interactionId,
                })
              : null;
            if (
              planned?.kind !== 'tool' ||
              planned.runId !== liveRun.run.id ||
              planned.sessionId !== liveRun.run.sessionId ||
              planned.originStoreId !== liveRun.run.originStoreId ||
              planned.callId !== call.id ||
              canonicalJson(planned.input) !== canonicalJson(request.input) ||
              approval?.kind !== 'approval' ||
              approval.executionId !== executionId ||
              approval.attempt !== planned.attempt ||
              approval.definitionId !== definition.id ||
              approval.definitionVersion !== definition.version ||
              !['pending', 'answered'].includes(approval.state)
            )
              throw new AgentError('capability_refresh_required');
            return;
          }
          if (executionId && resumed?.webApprovalRecovery?.approvals.has(executionId)) return;
          // The host Skill adapter validates the requested knowledge at the point of read.
          // Sibling results and other Model sources are not authority for that read.
          if (skillRead) return;
          if (executionId && (await checkWorkspaceRead(executionId))) return;
          const hostSources = new Map<string, ContextSource>();
          const current = await capture(
            decisionRequests.values(),
            decisionBindings,
            hostSources,
            decisionSelection,
          );
          if ((await digestSources(current)) === decisionDigest) return;
          const known = new Set(continuationSources.map((source) => source.id));
          const additions = stableSources(current).filter((source) => !known.has(source.id));
          if (
            definition?.contextDiscovery === 'read_only' &&
            additions.length > 0 &&
            additions.every(
              (source) =>
                source.kind === 'project_instruction' &&
                source.role === 'user' &&
                source.placement === 'after_history' &&
                canonicalJson(source as unknown as Json) ===
                  canonicalJson((hostSources.get(source.id) ?? null) as unknown as Json),
            ) &&
            (await digestSources(current.filter((source) => known.has(source.id)))) ===
              decisionDigest &&
            (await digestSources(
              await capture(modelRequests.values(), decisionBindings, undefined, decisionSelection),
            )) === decisionDigest
          )
            // A scoped read observes new instructions without pretending the old Model
            // already used them. The next Model captures them with the actual results.
            return;
          throw new AgentError('context_refresh_required');
        };
        const checkToolDecision = async (executionId?: string) => {
          if (liveRun.inputVersion !== decisionInputVersion)
            throw new AgentError('superseded_by_user_input');
          await checkToolSources(executionId);
        };
        const onRequirementsRegistered = async (
          transition: import('../execution').RequirementRegistrationTransition,
        ) => {
          if (
            transition.runId !== scope.run.id ||
            transition.before.some(
              (ref) =>
                !transition.after.some(
                  (next) =>
                    canonicalJson(ref as unknown as Json) ===
                    canonicalJson(next as unknown as Json),
                ),
            )
          )
            throw new AgentError('requirement_scope_mismatch');
          const additions = transition.after.filter(
            (ref) =>
              !transition.before.some(
                (previous) =>
                  canonicalJson(previous as unknown as Json) ===
                  canonicalJson(ref as unknown as Json),
              ),
          );
          if (
            additions.some(
              (ref) =>
                ref.extensionId !== transition.extensionId ||
                ref.runId !== scope.run.id ||
                ref.sessionId !== scope.run.sessionId ||
                ref.originStoreId !== scope.run.originStoreId,
            )
          )
            throw new AgentError('requirement_scope_mismatch');
          const actual = await this.options.store.getExecution(transition.executionId);
          const origin = actual ? await this.nearestParentRun(actual) : null;
          const parent = origin?.ancestor;
          if (
            !actual ||
            actual.kind !== 'tool' ||
            actual.attempt !== transition.attempt ||
            actual.cancelRequestedAt !== null ||
            !['dispatching', 'running'].includes(actual.status) ||
            actual.sessionId !== scope.run.sessionId ||
            actual.originStoreId !== scope.run.originStoreId ||
            origin?.run?.id !== scope.run.id ||
            parent?.kind !== 'tool' ||
            parent.cancelRequestedAt !== null ||
            !['dispatching', 'running'].includes(parent.status) ||
            parent.definitionId !== definition?.id ||
            parent.definitionVersion !== definition?.version ||
            parent.callId !== call.id ||
            parent.stepId !== stepId ||
            !decisionBindings.extensions.some(
              (extension) =>
                extension.id === transition.extensionId &&
                extension.tools?.some(
                  (tool) =>
                    tool.id === actual.definitionId && tool.version === actual.definitionVersion,
                ),
            )
          )
            throw new AgentError('requirement_scope_mismatch');
          if (!additions.length) {
            await checkToolDecision();
            return;
          }
          if (liveRun.inputVersion !== decisionInputVersion)
            throw new AgentError('superseded_by_user_input');
          await checkCapabilities(decisionCapabilities);
          const current = await capture(
            decisionRequests.values(),
            decisionBindings,
            undefined,
            decisionSelection,
          );
          if (current.length !== continuationSources.length)
            throw new AgentError('context_refresh_required');
          for (const previous of continuationSources) {
            const next = current.find((source) => source.id === previous.id);
            if (!next) throw new AgentError('context_refresh_required');
            if (
              canonicalJson(previous as unknown as Json) === canonicalJson(next as unknown as Json)
            )
              continue;
            if (
              !(
                previous.id.startsWith(`${transition.extensionId}:`) &&
                previous.kind === 'runtime_state' &&
                next.kind === previous.kind &&
                previous.role === 'user' &&
                next.role === previous.role &&
                previous.placement === 'runtime' &&
                next.placement === previous.placement &&
                previous.scope === scope.run.sessionId &&
                next.scope === previous.scope
              )
            )
              throw new AgentError('context_refresh_required');
          }
          // Only this exact Tool continuation adopts the observation caused by its own
          // monotonic registration. Original Model/source evidence and siblings stay unchanged.
          continuationSources = structuredClone(current);
          decisionDigest = await digestSources(continuationSources);
        };
        const toolScope = {
          ...scope,
          signal,
          bindings: decisionBindings,
          decisionSources,
          checkFreshness: checkToolDecision,
          checkAcceptedChildFreshness: checkToolSources,
          onRequirementsRegistered,
          fileCaptureGroup: fileOrder?.captureGroup(call.id),
          ...(cancelledFileDependency ? { fileDependencyCancelled: true as const } : {}),
          toolAdmission: liveRun.toolAdmission?.forCall(call.id),
          toolBatchSize: liveRun.toolBatchSize,
          unavailableRecoveryVersion:
            source === recoveredResponse?.response.executionId
              ? resumed?.webApprovalRecovery?.unavailableCalls.get(call.id)
              : undefined,
        };
        if (batch && batchLeader && cancelledFileDependency) batch.resolve(null);
        if (batch && batchLeader && !cancelledFileDependency) {
          const results = await this.execution.fileEditBatchExecution(
            toolScope,
            definition,
            batch.calls,
            stepId,
            source,
            (originals) => {
              batch.independent = originals;
              batch.resolve(null);
            },
          );
          batch.resolve(results);
          if (results) return results.get(call.id)!;
        }
        const outcome = await this.execution.toolExecution(
          toolScope,
          definition,
          call,
          stepId,
          source,
          undefined,
          (() => {
            const planned = batch?.independent?.get(call.id) ?? resumed?.plannedTools.get(call.id);
            return planned?.stepId === stepId &&
              (planned.decisionSource as Record<string, Json>).modelExecutionId === source
              ? planned
              : undefined;
          })(),
        );
        if (outcome.exactUndispatchedRetirement) fileOrder?.retire(call.id);
        if (
          outcome.result.outcome === 'succeeded' &&
          call.model?.name === 'search_tools' &&
          call.model.mcpEnvelope &&
          (call.name === 'mcp.tools.search' || call.name === 'mcp.connect')
        ) {
          const details = outcome.result.details;
          const connected =
            call.name === 'mcp.connect' &&
            details &&
            typeof details === 'object' &&
            !Array.isArray(details)
              ? details.discovery
              : undefined;
          scope.sessionPrefix?.loadTools(
            connected ? JSON.stringify(connected) : outcome.result.content,
          );
        }
        if (outcome.result.outcome === 'succeeded' && outcome.result.control?.kind === 'stop_work')
          await this.observeOwnedCancellation();
        return outcome;
      } catch (error) {
        if (batchLeader) batch?.reject(error);
        throw error;
      }
    },
  };

  return loopContext;
}
