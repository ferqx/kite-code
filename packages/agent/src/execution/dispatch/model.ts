import {
  boundModelHistory,
  ModelAccessError,
  type ModelAdapter,
  ModelAttemptError,
  ModelContextOverflowError,
  type ModelRequest,
  ModelRequestFormatError,
  ModelRequestLimitError,
  ModelRequestPreparationError,
  type ModelSteering,
} from '@kite-ai/ai';
import {
  contextBudgetBinding,
  contextCalibration,
  contextDecision,
  FinalContextBudgetRefusal,
  projectModelContextAsync,
  runtimeModelInputLimit,
  sameContextBudgetInput,
} from '../../context-estimate';
import { canonicalJson, semanticDigest } from '../../json';
import {
  canRetryRejectedImageRequest,
  isReconnectableImageInterruption,
} from '../../model-attempt';
import { bodyReference } from '../../model-body';
import { shouldCheckpointModel } from '../../model-checkpoint';
import {
  checkpointModelStream,
  type ModelOutputReference,
  ModelOutputWriter,
} from '../../model-output';
import { captureModelRequestMetadata, modelMetadataJson } from '../../model-snapshot';
import { createModelToolSurface } from '../../model-tools';
import { AgentError, type ExecutionRecord, type Json, type ToolCall } from '../../storage/types';
import { runInternalModelCall } from '../authorization-check';
import { imageWindowScope } from '../image-window';
import { NativeSearchActivity, nativeSearchMessages } from '../native-web-search';
import {
  type ExecutionOptions,
  type ExecutionScope,
  InputProcessingDecidedAdmission,
  type ModelResponse,
  type ToolScope,
} from './contracts';
import type { UnifiedExecution } from './core';

export async function internalModel(
  this: UnifiedExecution,
  scope: ToolScope,
  input: Omit<
    Parameters<typeof runInternalModelCall>[0],
    | 'purpose'
    | 'store'
    | 'resources'
    | 'owner'
    | 'signal'
    | 'checkpoint'
    | 'publishReceipt'
    | 'dispatchAdmission'
  >,
): Promise<ModelResponse> {
  const response = await this.liveScope(scope, input.execution.id, async (bound) =>
    runInternalModelCall({
      ...input,
      purpose: 'session_title',
      store: this.options.store,
      resources: this.options.resources,
      owner: bound.owner,
      signal: bound.signal,
      dispatchAdmission: this.options.dispatchAdmission,
      checkpoint: async () => {
        bound.signal.throwIfAborted();
        await bound.checkpoint?.();
        await bound.checkFreshness?.();
      },
    }),
  );
  if (!response) throw new AgentError('internal_model_response_unavailable');
  return response;
}

export async function model(
  this: UnifiedExecution,
  scope: ExecutionScope,
  model: ModelAdapter,
  request: ModelRequest,
  stepId: string,
  planned?: ExecutionRecord,
): Promise<ModelResponse> {
  return this.liveScope(scope, request.requestId, (bound) =>
    this.performModel(bound, model, request, stepId, planned),
  );
}

export async function performModel(
  this: UnifiedExecution,
  scope: ExecutionScope,
  model: ModelAdapter,
  request: ModelRequest,
  stepId: string,
  planned?: ExecutionRecord,
): Promise<ModelResponse> {
  const windowScope = imageWindowScope(scope.imageWindow, request);
  const observation = windowScope?.kind === 'observation';
  if (
    planned &&
    JSON.stringify((planned.decisionSource as Record<string, Json>)?.imageWindow) !==
      JSON.stringify(windowScope)
  )
    throw new AgentError('image_window_scope_invalid');
  const native =
    !scope.compressionId &&
    !observation &&
    scope.sessionPrefix?.nativeSearch !== false &&
    this.options.artifacts &&
    model.nativeWebSearchCapability?.(request.modelId) === 'supported'
      ? scope.bindings?.nativeWebSearch
      : undefined;
  if (scope.sessionPrefix && !observation && !scope.compressionId)
    scope.sessionPrefix.nativeSearch ??= !!native;
  const expectedSearch = native && {
    version: 1,
    requestId: request.requestId,
    dialect: native.dialect,
    bindingDigest: native.bindingDigest,
  };
  if (
    planned &&
    canonicalJson((planned.decisionSource as Record<string, Json>)?.nativeWebSearch ?? null) !==
      canonicalJson(expectedSearch ?? null)
  )
    throw new AgentError('native_search_binding_changed');
  // A caller's request or saved input never grants a provider-side effect.
  if (request.nativeWebSearch !== undefined) {
    const { nativeWebSearch: _ignored, ...plain } = request;
    request = plain;
  }
  const live = createModelToolSurface(request, scope.bindings?.tools ?? new Map(), !!native);
  const disabledTools =
    scope.compressionId && !request.tools.length ? scope.disabledSummaryTools : undefined;
  const surface =
    scope.sessionPrefix && scope.bindings && !observation && !scope.compressionId
      ? scope.sessionPrefix.surface(live, request, scope.bindings)
      : live;
  const executionId = request.requestId;
  const optimization = !observation && !scope.compressionId && scope.sessionPrefix?.optimization;
  const applied =
    optimization &&
    request.messages.filter(
      (m) =>
        m.role === 'tool' &&
        m.sourceIds?.length === 1 &&
        optimization.changes.get(m.sourceIds[0]!) === m.content,
    ).length === optimization.changes.size;
  const input = planned
    ? structuredClone(planned.input)
    : this.options.sealModelInput
      ? await this.options.sealModelInput(scope, request)
      : (JSON.parse(JSON.stringify(request)) as Json);
  let source: Json = planned
    ? structuredClone(planned.decisionSource)
    : {
        kind: 'model_request',
        ...(applied
          ? {
              toolHistoryOptimization: { ...optimization.accounting },
              toolHistoryProjectedInputTokens: optimization.projectedInputTokens,
            }
          : {}),
        ...(scope.imageAvailabilityProjection
          ? {
              imageAvailabilityProjection: true,
              imageAvailabilityRoute: scope.imageAvailabilityRoute!,
            }
          : {}),
        ...(windowScope ? { imageWindow: windowScope as unknown as Json } : {}),
        ...(scope.humanInputInterpretation
          ? { humanInputInterpretation: { ...scope.humanInputInterpretation } }
          : {}),
        ...(scope.modelRetry ? { retry: { ...scope.modelRetry } } : {}),
        ...(scope.contextRefreshOf ? { contextRefreshOf: scope.contextRefreshOf } : {}),
        ...(scope.overflowRecovery ? { overflowRecovery: { ...scope.overflowRecovery } } : {}),
        ...(scope.compressionId
          ? {
              compressionId: scope.compressionId,
              ...(scope.coveredToolProgress
                ? { coveredToolProgress: scope.coveredToolProgress }
                : {}),
              ...(disabledTools ? { toolChoice: 'none' } : {}),
              ...(scope.workspaceActivityId
                ? { workspaceActivityId: scope.workspaceActivityId }
                : {}),
              ...(scope.worktreeActivityRefs?.length
                ? {
                    worktreeActivityRefs: scope.worktreeActivityRefs.map(
                      ({ executionId, messageId, seq }) => ({ executionId, messageId, seq }),
                    ),
                  }
                : {}),
              ...(scope.imageArchiveDirectory ? { imageArchiveDirectory: true } : {}),
            }
          : {}),
        ...(scope.continuation ? { continuation: scope.continuation } : {}),
        ...(expectedSearch ? { nativeWebSearch: expectedSearch } : { requestId: executionId }),
        sourceIds: request.messages.flatMap((message) => message.sourceIds ?? []),
        sources: JSON.parse(JSON.stringify(scope.decisionSources ?? [])) as Json,
        toolBindings: request.tools.flatMap((tool) => {
          const extension = scope.bindings?.extensions.find((candidate) =>
            candidate.tools?.some(
              (definition) =>
                definition.id === tool.id && definition.version === tool.definitionVersion,
            ),
          );
          return extension
            ? [{ id: tool.id, version: tool.definitionVersion, extensionId: extension.id }]
            : [];
        }),
        // Exact trusted Step registrations, including Job behaviors used by
        // descendant operations. Never inferred from Model/tool arguments.
        toolBehaviorBindings: (
          scope.bindings?.toolBehaviors ??
          this.options.toolBehaviors ??
          []
        ).map(({ capability, contractRef, configurationDigest }) => ({
          capability: { ...capability },
          contractRef,
          configurationDigest,
        })),
        ...(scope.bindings?.capabilitySnapshot === undefined
          ? {}
          : { capabilitySnapshot: scope.bindings.capabilitySnapshot }),
      };
  if (!planned && this.options.sealSource) source = await this.options.sealSource(scope, source);
  let execution = planned;
  if (!planned) {
    const capturedMetadata = modelMetadataJson(
      await captureModelRequestMetadata(
        scope,
        model,
        request,
        disabledTools
          ? { ...surface.request, tools: disabledTools }
          : surface.changed
            ? surface.request
            : undefined,
        !disabledTools && surface.changed && surface.bindingIds.every(Boolean)
          ? surface.bindingIds
          : undefined,
      ),
    );
    const modelMetadata = this.options.sealModelMetadata
      ? await this.options.sealModelMetadata(scope, capturedMetadata, request, input)
      : capturedMetadata;
    execution = await this.prepare(scope, {
      executionId,
      stepId,
      callId: executionId,
      kind: 'model',
      modelMetadata,
      definitionId: request.modelId,
      definitionVersion: '1',
      input,
      decisionSource: source,
    });
  }
  let release: (() => void) | undefined;
  let dispatched = false;
  let modelInvoked = false;
  let localBudgetRefused = false;
  let nativeSent = false;
  let search: NativeSearchActivity | undefined;
  let windowFenceFailed = false;
  let cancelledByStoreAdmission = false;
  let unwatchSteer: (() => void) | undefined;
  let steering: ModelSteering | undefined;
  let interruption: AgentError | undefined;
  let content = '';
  let reasoning = '';
  let firstOutput: 'content' | 'reasoning' | 'tool_calls' | undefined;
  const calls: ToolCall[] = [];
  let output: ModelOutputWriter | undefined;
  const preview = () => content.slice(0, 4096);
  const partial = async (ref: ModelOutputReference) => {
    await this.options.store.persistModelPartial({
      expectedStoreId: scope.run.originStoreId,
      owner: scope.owner,
      executionId,
      content: preview(),
      ...(firstOutput ? { firstOutput } : {}),
      modelOutput: ref,
    });
  };
  const activateOutput = async () => {
    if (!this.options.publishModelOutput) throw new AgentError('artifact_content_unavailable');
    const command = await this.options.store.getCommand(scope.run.originCommandId);
    if (!command) throw new AgentError('command_not_found');
    output = new ModelOutputWriter(
      {
        storeId: scope.run.originStoreId,
        sessionId: scope.run.sessionId,
        subjectId: command.subjectId,
        executionId,
      },
      (value) => this.options.publishModelOutput!(scope, executionId, value),
      partial,
    );
    await output.text('text', content);
    await output.text('reasoning', reasoning);
    for (const call of calls) await output.call(call);
  };
  let finish:
    | { reason: string; usage: Json; continuation?: Json; webSearchTruncated: boolean }
    | undefined;
  let recordedUsage: Json | undefined;
  let remote: Awaited<ReturnType<NonNullable<ExecutionOptions['openModelStream']>>> = null;
  let liveReply: ReturnType<NonNullable<ExecutionOptions['openReplyPreview']>> | undefined;
  const closePreview = () => {
    try {
      liveReply?.close();
    } catch {
      /* A display failure cannot affect settlement. */
    }
    liveReply = undefined;
  };
  let localPartialsStarted = false;
  try {
    const actualRequest = this.options.openModelInput
      ? await this.options.openModelInput(scope, input)
      : request;
    if (windowScope) imageWindowScope(windowScope, actualRequest);
    scope.signal.throwIfAborted();
    // Size the exact sealed/prepared model surface before marking Store dispatch.
    // Native authorization can only remove a retained provider continuation here;
    // the conservative preflight includes it when the route offers native search.
    const { nativeWebSearch: _ignored, ...wireInput } = actualRequest;
    const prepareWire = async (maySearch: boolean) =>
      boundModelHistory(
        {
          ...wireInput,
          tools: disabledTools ?? surface.tools,
          messages: nativeSearchMessages(
            surface.messages(actualRequest.messages),
            maySearch ? native?.bindingDigest : undefined,
          ),
          ...(maySearch && native ? { nativeWebSearch: { dialect: native.dialect } } : {}),
        },
        model,
      );
    const preparedWire = await prepareWire(!!native);
    let calibrationSample:
      | import('../../context-calibration/estimate').CalibrationSample
      | undefined;
    const inputLimit = runtimeModelInputLimit(
      scope.run.configuration,
      request.modelId,
      scope.contextInputLimit,
    );
    if (inputLimit !== undefined) {
      // The live business budget and the final dispatch use the same verified
      // provider receipt. The shared estimator independently rejects a changed
      // prefix/model/tool surface and falls back to conservative local counting.
      const preparedBudget =
        !observation &&
        !scope.compressionId &&
        scope.preparedContextBudget?.binding ===
          contextBudgetBinding(scope.run, preparedWire.modelId, inputLimit)
          ? scope.preparedContextBudget
          : undefined;
      const estimate =
        preparedBudget && sameContextBudgetInput(preparedBudget.request, preparedWire)
          ? preparedBudget.projection
          : await projectModelContextAsync(
              preparedWire,
              preparedBudget?.baseline,
              scope.signal,
              preparedBudget?.measuredOutputs ?? scope.contextMeasuredOutputs,
              scope.contextCalibration ??
                (preparedBudget && contextDecision(preparedBudget.projection)?.calibration) ??
                (await contextCalibration(this.options.store, scope.run, preparedWire.modelId)),
            );
      if (
        !observation &&
        !scope.compressionId &&
        !scope.imageAvailabilityProjection &&
        !scope.humanInputInterpretation &&
        !windowScope
      )
        calibrationSample = contextDecision(estimate)?.sample;
      if (estimate.totalInputTokens > inputLimit) {
        localBudgetRefused = true;
        if (preparedBudget)
          throw new FinalContextBudgetRefusal(
            executionId,
            preparedBudget,
            {
              binding: preparedBudget.binding,
              request: preparedWire,
              baseline: preparedBudget.baseline,
              measuredOutputs: preparedBudget.measuredOutputs,
              projection: estimate,
            },
            inputLimit,
          );
        throw new AgentError('compression_insufficient_space');
      }
    }
    scope.signal.throwIfAborted();
    const acquired = await this.acquireDispatch(
      scope,
      executionId,
      request.modelId,
      '1',
      input,
      source,
      { slot: 'model' },
      {
        kind: 'model',
        onStoreCancellation() {
          cancelledByStoreAdmission = true;
        },
      },
    );
    release = acquired.release;
    dispatched = true;
    scope.signal.throwIfAborted();
    try {
      this.options.onModelStart?.(scope, execution!);
    } catch {
      // Observation cannot change dispatch admission or the actual Model outcome.
    }
    let savedLength = 0;
    let savedAt = Date.now();
    // Admission/slot acquisition can wait. Recheck at the final local send boundary.
    if (windowScope || scope.imageAvailabilityProjection) {
      try {
        scope.signal.throwIfAborted();
        await scope.checkFreshness?.();
        scope.signal.throwIfAborted();
      } catch (error) {
        windowFenceFailed = true;
        throw error;
      }
    }
    let maySearch = false;
    if (native) {
      const command = await this.options.store.getCommand(scope.run.originCommandId);
      if (
        !command ||
        command.sessionId !== scope.run.sessionId ||
        command.originStoreId !== scope.run.originStoreId
      )
        throw new AgentError('web_search_scope_denied');
      // Admission can wait. Recheck the frozen destination and permission just before send.
      maySearch = await native.authorize({
        sessionId: scope.run.sessionId,
        runId: scope.run.id,
        executionId,
        modelId: request.modelId,
        signal: scope.signal,
      });
      if (maySearch)
        search = new NativeSearchActivity(this.options.store, this.options.artifacts!, {
          expectedStoreId: command.originStoreId,
          sessionId: command.sessionId,
          subjectId: command.subjectId,
          executionId,
        });
    }
    const boundRequest = maySearch === !!native ? preparedWire : await prepareWire(maySearch);
    nativeSent = !!maySearch;
    modelInvoked = true;
    scope.signal.throwIfAborted();
    const stopSource = new AbortController();
    const streamSignal = AbortSignal.any([scope.signal, stopSource.signal]);
    if (!nativeSent && !windowScope && !scope.imageAvailabilityProjection && !scope.compressionId) {
      // Stop only the provider stream. The Run and its owner must stay alive to
      // settle this attempt and consume the queued input at the next checkpoint.
      if (!scope.overflowRecovery) {
        const turn = scope.steering;
        if (turn && !scope.modelRetry) {
          steering = {
            lifetime: turn.lifetime,
            signal: streamSignal,
            trailingNotice: turn.trailingNotice,
            inputs: boundRequest.messages.flatMap((message) =>
              message.role === 'user' &&
              !message.images?.length &&
              message.sourceIds?.[0] &&
              turn.applied.has(message.sourceIds[0])
                ? [message.content]
                : [],
            ),
          };
        }
        unwatchSteer = scope.watchSteer?.(() => {
          if (streamSignal.aborted || finish || calls.length) return;
          interruption = new AgentError('model_interrupted_by_steer');
          steering?.interrupt?.();
          stopSource.abort(interruption);
        });
      }
      remote =
        (await this.options.openModelStream?.(
          model,
          boundRequest,
          {
            expectedStoreId: scope.run.originStoreId,
            owner: scope.owner,
            sessionId: scope.run.sessionId,
            runId: scope.run.id,
            executionId,
          },
          streamSignal,
        )) ?? null;
    }
    streamSignal.throwIfAborted();
    if (!observation && !scope.compressionId && !scope.imageAvailabilityProjection) {
      try {
        liveReply = this.options.openReplyPreview?.(
          {
            expectedStoreId: scope.run.originStoreId,
            sessionId: scope.run.sessionId,
            runId: scope.run.id,
            executionId,
          },
          scope.signal,
        );
      } catch {
        /* The durable transcript remains available. */
      }
    }
    const stream =
      remote?.events ??
      model.stream(boundRequest, {
        signal: streamSignal,
        ...(steering ? { steering } : {}),
        ...(disabledTools ? { toolChoice: 'none' as const } : {}),
        session: { storeId: scope.run.originStoreId, sessionId: scope.run.sessionId },
      });
    for await (const event of checkpointModelStream(
      stream,
      () => output,
      streamSignal,
      stopSource,
    )) {
      if (finish) throw new AgentError('model_event_after_finish');
      const contentStarted =
        event.type === 'text_delta' && event.text.length > 0 && content.length === 0;
      if (event.type === 'usage') recordedUsage = structuredClone({ ...event.usage });
      scope.signal.throwIfAborted();
      if (event.type === 'web_search') {
        if (!search) throw new AgentError('unexpected_native_search_event');
        await search.observe(event.observation);
        continue;
      } else if (event.type === 'usage') {
        continue;
      } else if (event.type === 'text_delta') {
        if (event.text.length) firstOutput ??= 'content';
        content += event.text;
        if (liveReply && event.text) {
          try {
            liveReply.update(content);
          } catch {
            closePreview();
          }
        }
        if (output) await output.delta('text', event.text);
      } else if (event.type === 'reasoning_delta') {
        if (event.text.length) firstOutput ??= 'reasoning';
        reasoning += event.text;
        if (output) await output.delta('reasoning', event.text);
      } else if (event.type === 'tool_call') {
        if (disabledTools) throw new AgentError('compression_summary_invalid');
        if (observation) throw new AgentError('image_observation_tool_forbidden');
        firstOutput ??= 'tool_calls';
        const call = surface.decode(event);
        calls.push(call);
        if (output) await output.call(call);
      } else {
        recordedUsage = structuredClone({ ...event.usage });
        finish = {
          reason: event.reason,
          webSearchTruncated: event.webSearchTruncated === true,
          usage: recordedUsage,
          ...(event.continuation === undefined
            ? {}
            : { continuation: structuredClone(event.continuation) }),
        };
      }
      if (
        !output &&
        Buffer.byteLength(content) +
          Buffer.byteLength(reasoning) +
          calls.reduce((sum, call) => sum + Buffer.byteLength(call.arguments), 0) >
          64 * 1024
      )
        await activateOutput();
      if (
        !output &&
        !remote?.writesInline() &&
        shouldCheckpointModel(
          content.length + reasoning.length,
          savedLength,
          Date.now() - savedAt,
          contentStarted,
        )
      ) {
        localPartialsStarted = true;
        await this.options.store.persistModelPartial({
          expectedStoreId: scope.run.originStoreId,
          owner: scope.owner,
          executionId,
          content,
          reasoning,
          ...(firstOutput ? { firstOutput } : {}),
        });
        savedLength = content.length + reasoning.length;
        savedAt = Date.now();
      }
    }
    await output?.flush();
    if (
      observation &&
      (!finish ||
        finish.reason !== 'stop' ||
        calls.length ||
        !content.trim() ||
        Buffer.byteLength(content) > 16384)
    )
      throw new AgentError('image_observation_incomplete');
    if (!finish || finish.reason === 'cancelled') throw new AgentError('model_response_incomplete');
    if (finish.reason === 'length' && scope.compressionId)
      throw new AgentError('model_response_incomplete');
    // A truncated tool batch cannot prove that all call arguments were received.
    // Retrying the Model is safe because none of these calls has been dispatched.
    if (finish.reason === 'length' && (calls.length || !content.trim()))
      throw new ModelAttemptError('stream_incomplete');
    // An ordinary tool-free turn cannot finish with private reasoning alone.
    // No tool effects need reconciliation before retrying this closed response.
    if (
      finish.reason === 'stop' &&
      !content.trim() &&
      !calls.length &&
      !surface.tools.length &&
      !nativeSent &&
      !windowScope &&
      !scope.imageAvailabilityProjection &&
      !scope.compressionId &&
      !scope.humanInputInterpretation
    ) {
      recordedUsage ??= finish.usage;
      throw new ModelAttemptError('stream_incomplete', 'empty_response');
    }
    if (new Set(calls.map((call) => call.id)).size !== calls.length)
      throw new AgentError('duplicate_tool_call_id');
    await search?.finish(content, finish.webSearchTruncated);
    if (finish.continuation !== undefined) {
      if (!output) await activateOutput();
      await output!.continuation(
        nativeSent && native
          ? {
              kind: 'native_web_search_continuation',
              version: 1,
              bindingDigest: native.bindingDigest,
              value: finish.continuation,
            }
          : finish.continuation,
      );
    }
    // Artifact-backed output keeps only finite, body-free call identities in
    // the original Model result. Store can bind a descendant review to the
    // completed Model without trusting the later Tool's own source claims.
    const modelToolCalls: Json[] = [];
    if (output) {
      for (const call of calls) {
        let inputDigest: string | null = null;
        try {
          inputDigest = await semanticDigest(JSON.parse(call.arguments) as Json);
        } catch (error) {
          if (
            !(error instanceof SyntaxError) &&
            !(error instanceof AgentError && error.code === 'invalid_json')
          )
            throw error;
        }
        modelToolCalls.push({ id: call.id, name: call.name, inputDigest });
      }
    }
    // A finished network response cannot be retracted; a changed authority must
    // still prevent publication and confirmed image delivery at local commit.
    if (windowScope || scope.imageAvailabilityProjection) {
      try {
        scope.signal.throwIfAborted();
        await scope.checkFreshness?.();
        scope.signal.throwIfAborted();
      } catch (error) {
        windowFenceFailed = true;
        throw error;
      }
    }
    const settled = await this.options.store.finishExecution({
      expectedStoreId: scope.run.originStoreId,
      owner: scope.owner,
      executionId,
      status: 'succeeded',
      ...(unwatchSteer && !calls.length ? { yieldToSteer: true as const } : {}),
      ...(calibrationSample && boundRequest === preparedWire ? { calibrationSample } : {}),
      result: {
        content: output ? preview() : content,
        reasoning: output ? '' : reasoning,
        ...(firstOutput ? { firstOutput } : {}),
        toolCalls: output ? [] : calls.map((call) => ({ ...call })),
        ...(output
          ? { modelOutput: output.descriptor(true) as unknown as Json, modelToolCalls }
          : {}),
        usage: finish.usage,
        finishReason: finish.reason,
        ...(windowScope ? { imageWindow: windowScope as unknown as Json } : {}),
        ...(observation ? { observation: { trust: 'untrusted', note: content } } : {}),
        ...(input && typeof input === 'object' && !Array.isArray(input) && bodyReference(input.body)
          ? { modelInputBodyHash: bodyReference(input.body)!.reference.hash }
          : {}),
      },
      ...(observation
        ? {}
        : {
            message: {
              role: 'assistant',
              ...(firstOutput ? { firstOutput } : {}),
              content: output ? preview() : content,
              toolCalls: output ? [] : calls,
              sourceIds: [executionId],
              ...(output ? { modelOutput: output.descriptor(true)! } : {}),
            },
          }),
    });
    this.modelSettled(scope, settled);
    return {
      content,
      reasoning,
      toolCalls: calls,
      usage: finish.usage,
      executionId,
      stepId: settled.stepId,
      finishReason: finish.reason,
    };
  } catch (cause) {
    // Adapters can wrap AbortSignal.reason in their own transport errors.
    const error =
      (!scope.signal.aborted && interruption) ||
      (steering?.unconfirmed && !scope.signal.aborted ? new AgentError('model_failed') : cause);
    const interrupted = error instanceof AgentError && error.code === 'model_interrupted_by_steer';
    if (!scope.signal.aborted) await output?.flush().catch(() => {});
    const desktopParentLost =
      (scope.signal.reason as AgentError | undefined)?.code === 'desktop_parent_lost';
    const requestFailure =
      ModelRequestFormatError.isInstance(error) || ModelRequestPreparationError.isInstance(error)
        ? error
        : undefined;
    const attemptFailure = ModelAttemptError.isInstance(error) ? error : undefined;
    const nativeFailure = !nativeSent
      ? 'safe'
      : search?.observed
        ? 'unsafe'
        : finish || !attemptFailure
          ? 'unknown'
          : attemptFailure.retrySafety;
    const unsafeSearch = nativeFailure !== 'safe';
    const imageFailure =
      windowScope &&
      attemptFailure &&
      !scope.signal.aborted &&
      !cancelledByStoreAdmission &&
      (firstOutput !== undefined ||
        recordedUsage !== undefined ||
        finish ||
        (!canRetryRejectedImageRequest(attemptFailure) &&
          !(!nativeSent && isReconnectableImageInterruption(attemptFailure))))
        ? observation
          ? 'image_observation_outcome_unknown'
          : 'image_delivery_outcome_unknown'
        : undefined;
    const providerMessage =
      scope.signal.aborted ||
      cancelledByStoreAdmission ||
      unsafeSearch ||
      windowFenceFailed ||
      observation
        ? undefined
        : attemptFailure?.providerMessage;
    if (unsafeSearch) await search?.interrupted().catch(() => {});
    if (desktopParentLost && !dispatched && !modelInvoked && !unsafeSearch) throw error;
    // An inline writer can have committed text ahead of its forwarded event. Wait for an
    // actual local checkpoint before taking over final partial persistence.
    if (dispatched && (content || reasoning) && !output && (!remote || localPartialsStarted))
      await this.options.store
        .persistModelPartial({
          expectedStoreId: scope.run.originStoreId,
          owner: scope.owner,
          executionId,
          content,
          reasoning,
          ...(firstOutput ? { firstOutput } : {}),
        })
        .catch(() => {});
    const settled = await this.options.store
      .finishExecution({
        expectedStoreId: scope.run.originStoreId,
        owner: scope.owner,
        executionId,
        status:
          interrupted || (scope.signal.aborted && !desktopParentLost) || cancelledByStoreAdmission
            ? 'cancelled'
            : 'failed',
        result: {
          ...(expectedSearch ? { nativeSearchRetrySafety: nativeFailure } : {}),
          code: unsafeSearch
            ? 'native_search_outcome_unknown'
            : windowFenceFailed
              ? modelInvoked
                ? 'image_window_outcome_unknown'
                : 'image_window_not_dispatched'
              : ModelContextOverflowError.isInstance(error)
                ? 'model_context_overflow'
                : ModelRequestLimitError.isInstance(error)
                  ? 'model_request_body_too_large'
                  : imageFailure
                    ? imageFailure
                    : error instanceof AgentError || error instanceof ModelAccessError
                      ? error.code
                      : (requestFailure?.code ?? attemptFailure?.message ?? 'model_failed'),
          incomplete: true,
          ...((windowScope || scope.imageAvailabilityProjection) && !modelInvoked
            ? { dispatchCommitted: false }
            : {}),
          ...(attemptFailure?.detail || providerMessage
            ? {
                modelFailure: {
                  ...(attemptFailure?.detail ? { detail: attemptFailure.detail } : {}),
                  ...(providerMessage ? { providerMessage } : {}),
                },
              }
            : {}),
          // Core-local dispatch proof, never a field supplied by the Adapter.
          ...((error instanceof InputProcessingDecidedAdmission && !dispatched) ||
          localBudgetRefused
            ? { dispatchCommitted: false }
            : {}),
          ...(recordedUsage === undefined ? {} : { usage: recordedUsage }),
          content: output ? preview() : content.slice(0, 64 * 1024),
          reasoning: output ? '' : reasoning.slice(0, 64 * 1024),
          ...(firstOutput ? { firstOutput } : {}),
          ...(output?.descriptor() ? { modelOutput: output.descriptor() as unknown as Json } : {}),
        },
      })
      .catch((failure) => {
        if (interrupted) throw failure;
      });
    if (settled) this.modelSettled(scope, settled);
    if (unsafeSearch) throw new AgentError('native_search_outcome_unknown');
    if (windowFenceFailed)
      throw new AgentError(
        modelInvoked ? 'image_window_outcome_unknown' : 'image_window_not_dispatched',
      );
    if (imageFailure) throw new AgentError(imageFailure);
    if (requestFailure) throw new AgentError(requestFailure.code);
    if (error instanceof ModelAccessError) throw new AgentError(error.code);
    throw error;
  } finally {
    unwatchSteer?.();
    closePreview();
    release?.();
  }
}

export function modelSettled(
  this: UnifiedExecution,
  scope: ExecutionScope,
  execution: ExecutionRecord,
): void {
  try {
    this.options.onModelSettled?.(scope, execution);
  } catch {
    // A committed result cannot be downgraded by non-authoritative observation.
  }
}
