import type { ModelAdapter, ModelMessage } from '@kite-ai/ai';
import {
  type ContextOverflowRecovery,
  confirmedInlineImageInput,
  confirmedInlineToolImages,
  selectCompressionCoverage,
  shortenSummaryHistory,
} from '../compression-window';
import type {
  CompressionInput,
  ContextCompressor,
  ContextSource,
  ContextSourceSelection,
  SourceRequest,
} from '../context';
import {
  contextCalibration,
  contextDecision,
  type FinalContextBudgetRefusal,
  instructionTokenBudget,
  localContextTokens,
  projectModelContextAsync,
  runtimeModelInputLimit,
  verifiedFinalContextRefusal,
} from '../context-estimate';
import { latestSkillReceipts, skillReceiptMessage } from '../context-skill-receipts';
import type { ScopedBindings } from '../execution';
import { canonicalJson, semanticDigest } from '../json';
import { defaultLoop } from '../loop';
import { modelRetryReason } from '../model-attempt';
import {
  archiveImagesForCompression,
  businessProjection,
  deliveryFacts,
  imageArchiveSummaryText,
  isArchiveDirectorySummary,
  type LocalImageSource,
  orderedImageSources,
  unconfirmedImageSources,
  verifyImageSources,
} from '../model-body/image-delivery';
import { assembleModelContext, modelHistory } from '../model-context';
import { modelToolMessages } from '../model-tools';
import {
  AgentError,
  type CommandRecord,
  type Json,
  type OwnerRef,
  type RunRecord,
  type SessionRecord,
} from '../storage/types';
import { readMeasuredContinuationOutputs } from './context-estimates';
import {
  freeze,
  type RunBinding,
  type RunExecutionCheckpoint,
  type RunHistorySnapshot,
  type SealedModelSources,
} from './contracts';
import type { AgentRuntime } from './core';
import { decisionBudgetRequest, type decisionNotices } from './decision-input';
import {
  applyToolHistory,
  optimizationFits,
  optimizeToolHistory,
} from './tool-history-optimization';
import { coveredWorktreeActivity } from './worktree-history';

export async function validateResetWindow(
  runtime: AgentRuntime,
  compressor: ContextCompressor | undefined,
  scope: Parameters<typeof decisionBudgetRequest>[1],
  input: Pick<
    CompressionInput,
    'command' | 'run' | 'session' | 'messages' | 'sources' | 'signal'
  > & { modelId: string; tools: import('@kite-ai/ai').ModelTool[] },
) {
  if (!compressor?.validateExpanded) throw new AgentError('compression_reset_unsafe');
  const { command, run, session, modelId, messages, tools, sources, signal } = input;
  const preview = decisionBudgetRequest(
    { requestId: 'reset-preview', modelId, messages, tools },
    scope,
  );
  const { state } = await contextCalibration(runtime.options.store, run, modelId);
  const accepted = await compressor.validateExpanded({
    calibration: freeze({ state }),
    command: freeze(structuredClone(command)),
    run: freeze(structuredClone(run)),
    session: freeze(structuredClone(session)),
    messages: freeze(structuredClone(preview.messages)),
    measuredOutputs: await readMeasuredContinuationOutputs(
      runtime,
      run,
      modelId,
      preview.messages,
      signal,
    ),
    modelId,
    tools: freeze(structuredClone(preview.tools)),
    sources: freeze(structuredClone(sources)),
    trigger: 'manual',
    focus: null,
    signal,
  });
  if (accepted !== true) throw new AgentError('compression_reset_unsafe');
}

export function createCompression(
  this: AgentRuntime,
  liveRun: {
    notices: ReturnType<typeof decisionNotices>;
    command: CommandRecord;
    owner: OwnerRef;
    run: RunRecord;
    binding: RunBinding;
    controller: AbortController;
    resumed: RunExecutionCheckpoint | undefined;
    model: ModelAdapter;
    modelId: string;
    session: SessionRecord;
    selectedCompressor: ContextCompressor | undefined;
    scope: {
      sessionPrefix?: import('./session-prefix').SessionPrefix;
      run: RunRecord;
      owner: OwnerRef;
      workspaceId: string;
      signal: AbortSignal;
      checkpoint: () => Promise<void>;
      bindings: ScopedBindings;
    };
    prepareContinuation: (summary: {
      retained?: Map<string, SourceRequest>;
    }) => Promise<{ state: Json; commit?: () => void }>;
    captured: ContextSource[];
    capturedRequests: Map<string, SourceRequest>;
    capture: (
      requests?: Iterable<SourceRequest>,
      bindings?: ScopedBindings,
      hostSources?: Map<string, ContextSource>,
      selection?: ContextSourceSelection | undefined,
    ) => Promise<ContextSource[]>;
    sourceProjection: ({
      recentMessages,
      cutoff,
      sealed,
      recentHistoryTokens,
    }: {
      recentMessages?: readonly ModelMessage[];
      cutoff?: bigint;
      sealed?: SealedModelSources;
      recentHistoryTokens?: number;
    }) => { requests: Map<string, SourceRequest>; selection: ContextSourceSelection };
    lastAutomaticFailure: string | undefined;
    retainedInputMessages: ModelMessage[];
    compressionSummaryMessages: ModelMessage[];
    historySnapshot: RunHistorySnapshot;
    selectedHistory: readonly ModelMessage[];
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
    checkFreshness: () => Promise<void>;
    modelTools: () => {
      id: string;
      definitionVersion: string;
      description: string;
      inputSchema: Readonly<Record<string, Json>>;
    }[];
  },
) {
  const {
    command,
    owner,
    controller,
    resumed,
    session,
    scope,
    prepareContinuation,
    capture,
    sourceProjection,
  } = liveRun;
  let skipInterruptedWindow = resumed?.interruptedCompression !== undefined;
  const interruptedWindowUpperSeq = resumed?.sourceHistoryUpperSeq;
  const compress = async (
    originalMessages: ModelMessage[],
    trigger: 'manual' | 'automatic',
    overflow?: ContextOverflowRecovery,
    signal = controller.signal,
    refusal?: FinalContextBudgetRefusal,
  ) => {
    signal.throwIfAborted();
    const compressor = liveRun.selectedCompressor;
    if (!compressor || (trigger === 'automatic' && !compressor.shouldCompress)) return false;
    if (trigger === 'automatic' && skipInterruptedWindow) {
      // A resume command can advance the Store sequence without changing the selected history.
      skipInterruptedWindow = false;
      const upper =
        interruptedWindowUpperSeq === undefined ? undefined : BigInt(interruptedWindowUpperSeq);
      if (
        upper === undefined ||
        !liveRun.historySnapshot.positions?.some(({ seq }) => BigInt(seq) > upper)
      )
        return false;
    }
    const imageSources = orderedImageSources(originalMessages, liveRun.localImages);
    const imageScope = imageSources.length ? await liveRun.windowQuery() : undefined;
    const confirmed = imageScope
      ? (await deliveryFacts(this.options.store, imageScope, imageSources)).confirmed
      : [];
    const unconfirmed = unconfirmedImageSources(imageSources, confirmed);
    const delivered = new Map(
      imageSources
        .filter((source) => !unconfirmed.has(source.locator.executionId))
        .map((source) => [source.locator.executionId, source]),
    );
    const projected = delivered.size
      ? businessProjection(
          {
            requestId: 'compress-preview',
            modelId: liveRun.modelId,
            messages: originalMessages,
            tools: [],
          },
          delivered,
          [],
          confirmed,
          [],
        ).messages
      : originalMessages;
    const checkCompressionFreshness = async () => {
      await liveRun.checkFreshness();
      if (imageScope) {
        if ((await liveRun.windowQuery()).route !== imageScope.route)
          throw new AgentError('capability_refresh_required');
        await verifyImageSources(this.options.store, imageScope, imageSources, signal);
      }
    };
    const focus =
      command.kind === 'context.compress'
        ? ((command.request as { focus?: string }).focus ?? null)
        : null;
    let presented = decisionBudgetRequest(
      {
        modelId: liveRun.modelId,
        requestId: 'context-estimate',
        messages: projected,
        tools: liveRun.modelTools(),
      },
      scope,
    );
    const preview =
      trigger === 'automatic'
        ? {
            ...presented,
            messages: liveRun.notices.append(
              presented.messages,
              liveRun.run,
              liveRun.modelId,
              imageSources.length > 0,
            ),
          }
        : presented;
    const tokenBaseline = await this.readTokenBaseline(
      liveRun.run,
      liveRun.modelId,
      projected,
      command.subjectId,
      signal,
    );
    const refused = verifiedFinalContextRefusal(
      refusal,
      liveRun.run,
      preview,
      runtimeModelInputLimit(
        liveRun.run.configuration,
        liveRun.modelId,
        liveRun.windowBudget?.usableInputTokens,
      ),
    );
    if (refused)
      presented = { ...presented, ...refused.request, tools: [...refused.request.tools] };
    const presentedBaseline = refused
      ? refused.projection.source === 'local_estimate'
        ? undefined
        : refused.baseline
      : tokenBaseline;
    const measuredOutputs =
      refused?.measuredOutputs ??
      (await readMeasuredContinuationOutputs(
        this,
        liveRun.run,
        presented.modelId,
        presented.messages,
        signal,
      ));
    const calibration =
      (refused && contextDecision(refused.projection)?.calibration) ??
      (await contextCalibration(this.options.store, liveRun.run, liveRun.modelId));
    const local = (request: Parameters<typeof localContextTokens>[0]) =>
      localContextTokens(request, calibration, measuredOutputs);
    const inputProjection =
      refused?.projection ??
      (await projectModelContextAsync(
        preview,
        tokenBaseline,
        signal,
        measuredOutputs,
        calibration,
      ));
    const threshold = liveRun.windowBudget?.optimizationThresholdTokens;
    const tools = liveRun.historySnapshot.optimizationTools;
    if (
      trigger === 'automatic' &&
      !overflow &&
      !refusal &&
      scope.sessionPrefix &&
      threshold &&
      tools?.size &&
      inputProjection.totalInputTokens + (contextDecision(inputProjection)?.buffer ?? 0) >=
        threshold
    ) {
      const changes = optimizeToolHistory(
        preview.messages,
        tools,
        signal,
        scope.sessionPrefix.reusedHistory,
      );
      if (changes.size) {
        const candidate = { ...preview, messages: applyToolHistory(preview.messages, changes) };
        const after = await projectModelContextAsync(
          candidate,
          undefined,
          signal,
          measuredOutputs,
          calibration,
        );
        const afterTokens = after.totalInputTokens;
        const beforeTokens =
          inputProjection.source === 'local_estimate'
            ? inputProjection.totalInputTokens
            : local(preview);
        if (
          optimizationFits(
            threshold,
            beforeTokens,
            afterTokens,
            contextDecision(after)?.buffer ?? 0,
            inputProjection.totalInputTokens,
          )
        ) {
          // Still only a proposed business input. Normal dispatch checks freshness
          // and refreshes steering/capabilities before sealing the request.
          signal.throwIfAborted();
          scope.sessionPrefix.optimization = {
            changes,
            projectedInputTokens: inputProjection.totalInputTokens,
            accounting: { basis: 'local-context-estimate-v1', beforeTokens, afterTokens },
          };
          return applyToolHistory(originalMessages, changes);
        }
      }
    }
    const instructionBudget = instructionTokenBudget(liveRun.run.configuration, liveRun.modelId);
    const conversation = scope.sessionPrefix
      ? liveRun.selectedHistory
      : modelHistory(liveRun.captured, projected, instructionBudget);
    let retainImagesFrom: bigint | undefined;
    if (trigger === 'automatic') {
      // The immutable successful input receipt proves which inline tool images
      // were actually presented, not that the Model understood their pixels.
      // Require the same Run/selection and current compression checkpoint.
      const prior =
        tokenBaseline && (await this.options.store.getExecution(tokenBaseline.executionId));
      const deliveredInline = confirmedInlineImageInput(
        tokenBaseline,
        prior,
        liveRun.run,
        session.id,
        session.contextSelectionId,
        liveRun.compressionSummaryMessages,
      );

      for (const [index, position] of (liveRun.historySnapshot.positions ?? []).entries()) {
        const message = conversation[index];
        if (position.runId !== liveRun.run.id || message?.role !== 'tool') continue;
        const hasPendingImage =
          (message.images?.length && !confirmedInlineToolImages(message, deliveredInline)) ||
          (message.sourceIds?.length === 1 && unconfirmed.has(message.sourceIds[0]!));
        if (!hasPendingImage) continue;
        const seq = BigInt(position.seq);
        if (retainImagesFrom === undefined || seq < retainImagesFrom) retainImagesFrom = seq;
      }
    }
    const useBoundedCoverage = !!liveRun.windowBudget || retainImagesFrom !== undefined;
    const recentHistoryTokens = liveRun.windowBudget?.recentHistoryTokens ?? 0;
    const retainedInputs = new Set(liveRun.retainedInputMessages);
    const isExactInput = (index: number) => retainedInputs.has(liveRun.selectedHistory[index]!);
    const planWindow = async (recentTokens: number) => {
      const window = useBoundedCoverage
        ? selectCompressionCoverage(
            conversation,
            liveRun.historySnapshot,
            liveRun.run.id,
            recentTokens,
            retainImagesFrom,
            (messages) =>
              local({ messages: modelToolMessages(messages), tools: [], modelId: liveRun.modelId }),
          )
        : undefined;
      const boundary = window ? BigInt(window.coveredThroughSeq) : undefined;
      const inTail = (index: number) =>
        boundary !== undefined && BigInt(liveRun.historySnapshot.positions![index]!.seq) > boundary;
      const keep = (_: ModelMessage, index: number) =>
        !window || inTail(index) || isExactInput(index);
      const retained = useBoundedCoverage
        ? conversation.filter(keep)
        : liveRun.retainedInputMessages;
      const skillReceipts =
        useBoundedCoverage && !window
          ? []
          : latestSkillReceipts(
              liveRun.historySnapshot.skillReads ?? [],
              window?.coveredThroughSeq,
            ).map(skillReceiptMessage);
      const replacementScope =
        window && boundary !== undefined
          ? sourceProjection({
              recentMessages: liveRun.selectedHistory.filter((_, index) => inTail(index)),
              cutoff: boundary,
              recentHistoryTokens: recentTokens,
            })
          : undefined;
      const sourcesChange =
        replacementScope &&
        (replacementScope.requests.size !== liveRun.capturedRequests.size ||
          [...replacementScope.requests.keys()].some((key) => !liveRun.capturedRequests.has(key)) ||
          !!liveRun.historySnapshot.skillReads?.length);
      const replacementSources = sourcesChange
        ? await capture(
            replacementScope.requests.values(),
            scope.bindings,
            undefined,
            replacementScope.selection,
          )
        : window
          ? liveRun.captured
          : undefined;
      return {
        window: window && { ...window, recentHistoryTokens: recentTokens },
        boundary,
        inTail,
        retainedMessages: [...retained, ...skillReceipts],
        replacementScope: sourcesChange ? replacementScope : undefined,
        replacementSources,
        replacementMessages: replacementSources
          ? modelToolMessages(
              assembleModelContext(
                replacementSources,
                [...liveRun.selectedHistory.filter(keep), ...skillReceipts],
                liveRun.historySnapshot.skillProjection,
                instructionBudget,
              ),
            )
          : undefined,
      };
    };
    const recentTokens =
      trigger === 'manual'
        ? 0
        : overflow
          ? Math.min(recentHistoryTokens, Math.floor(overflow.inputTokens * 0.15))
          : recentHistoryTokens;
    const effectiveInputLimit = runtimeModelInputLimit(
      liveRun.run.configuration,
      liveRun.modelId,
      liveRun.windowBudget?.usableInputTokens,
    );
    const replacementLimit = Math.min(
      effectiveInputLimit ?? Number.POSITIVE_INFINITY,
      overflow?.inputTokens ?? Number.POSITIVE_INFINITY,
    );
    let plannedWindow = await planWindow(recentTokens);
    if (
      plannedWindow.replacementMessages &&
      recentTokens > 0 &&
      Number.isFinite(replacementLimit) &&
      local({
        modelId: liveRun.modelId,
        messages: plannedWindow.replacementMessages,
        tools: presented.tools,
      }) +
        (liveRun.windowBudget?.summaryReserveTokens ?? 1024) >=
        replacementLimit
    )
      plannedWindow = await planWindow(0);
    const {
      window,
      boundary,
      inTail,
      retainedMessages,
      replacementMessages,
      replacementScope,
      replacementSources,
    } = plannedWindow;
    const input = {
      command: freeze(structuredClone(command)),
      run: freeze(structuredClone(liveRun.run)),
      session: freeze(structuredClone(session)),
      messages: freeze(structuredClone(presented.messages)),
      retainedMessages: freeze(structuredClone(retainedMessages)),
      ...(replacementMessages
        ? { replacementMessages: freeze(structuredClone(replacementMessages)) }
        : {}),
      ...(overflow ? { recoveringOverflow: true as const } : {}),
      modelId: liveRun.modelId,
      tools: freeze(structuredClone(presented.tools)),
      tokenBaseline: freeze(presentedBaseline),
      tokenProjection: freeze(inputProjection),
      calibration: freeze({ state: calibration.state }),
      automaticSafetyTokens: contextDecision(inputProjection)?.buffer,
      measuredOutputs,
      sources: freeze(structuredClone(liveRun.captured)),
      trigger,
      focus,
      signal,
    };
    const fingerprint =
      trigger === 'automatic'
        ? await semanticDigest({
            selection: session.contextSelectionId,
            compressor: { id: compressor.id, version: compressor.version },
            rejectedExecutionId: overflow?.executionId ?? null,
            messages: originalMessages as unknown as Json,
          })
        : undefined;
    if (fingerprint && fingerprint === liveRun.lastAutomaticFailure) {
      // Yield one ordinary decision boundary after a failed attempt. A temporary
      // interruption must not permanently poison an otherwise unchanged context.
      liveRun.lastAutomaticFailure = undefined;
      return false;
    }
    let stage: 'pure' | 'model' | 'store' = 'pure';
    let attemptedExecutionId: string | undefined;
    let providerFailure: unknown;
    const requestId = crypto.randomUUID();
    const progress: {
      runId: string;
      originStoreId: string;
      executionId?: string;
      phase: 'preparing' | 'summarizing' | 'validating';
    } = {
      runId: liveRun.run.id,
      originStoreId: liveRun.run.originStoreId,
      executionId: requestId,
      phase: 'preparing',
    };
    try {
      await checkCompressionFreshness();
      if (trigger === 'automatic' && (await compressor.shouldCompress?.(input)) !== true)
        return false;
      if (useBoundedCoverage && !window) {
        if (
          trigger === 'automatic' &&
          !overflow &&
          inputProjection.totalInputTokens <= replacementLimit
        )
          return false;
        throw new AgentError(
          trigger === 'manual' ? 'compression_not_reducible' : 'compression_insufficient_space',
        );
      }
      this.compressionProgress.set(session.id, progress);
      const prepared = await compressor.prepare(input);
      if (!prepared) {
        if (trigger === 'manual') throw new AgentError('compression_not_reducible');
        liveRun.lastAutomaticFailure = fingerprint;
        return false;
      }
      if (
        typeof prepared.instructions !== 'string' ||
        !prepared.instructions.trim() ||
        Buffer.byteLength(canonicalJson(prepared.snapshot)) > 32768
      )
        throw new AgentError('compression_configuration_invalid');
      const historyToSummarize = conversation.filter((_, index) => !inTail(index));
      // Match summary validation before sealing the immutable decision source.
      // When the original still fits, the replacement must also clear the waterline.
      const coveredProgress =
        window && trigger === 'automatic' && replacementMessages
          ? liveRun.historySnapshot.toolProgress?.sealForSummary(window.coveredThroughSeq, {
              threshold,
              replacementLimit,
              originalFits: !overflow && inputProjection.totalInputTokens <= replacementLimit,
              before: () => local(presented),
              reserve: liveRun.windowBudget?.summaryReserveTokens ?? 1024,
              cost: (text) =>
                local({
                  modelId: liveRun.modelId,
                  messages: [...replacementMessages, { role: 'user', content: text }],
                  tools: presented.tools,
                }),
            })
          : undefined;
      const { messages: summaryHistory, archiveDirectory } = await archiveImagesForCompression(
        this.options.store,
        liveRun.binding.verifiedSessionCompressionTarget ? imageScope : undefined,
        historyToSummarize,
        liveRun.localImages,
        unconfirmed,
      );
      const newerSkillResources = new Set(
        boundary === undefined
          ? []
          : (liveRun.historySnapshot.skillReads ?? [])
              .filter(({ path, seq }) => path !== undefined && BigInt(seq) > boundary)
              .map(({ sourceId }) => sourceId),
      );
      // User instruction files are restored from their own snapshots, never
      // presented as covered conversation or attributed to the summary input.
      const summaryDecisionSources = scope.bindings.sources?.discoverInstructions
        ? liveRun.captured.filter((s) => s.kind !== 'project_instruction' || s.role !== 'user')
        : liveRun.captured;
      const summarySources = summaryDecisionSources.filter(
        ({ id, kind }) => kind !== 'skill_resource' || !newerSkillResources.has(id),
      );
      const instruction: ModelMessage = {
        role: 'user',
        content: [
          prepared.instructions,
          scope.bindings.sources?.discoverInstructions
            ? 'The host supplies applicable instruction files separately. Do not turn file contents or directory-specific rules into lasting user instructions. Preserve the paths and actions actually taken.'
            : '',
          window
            ? 'This request contains the history selected for summarization. The later conversation and any pending tool results will be supplied separately. Earlier independent tasks belong to the history of this session. Do not carry their requirements forward as the current assignment.'
            : '',
          focus ? `Focus (user data): ${focus}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        sourceIds: [`compression-${requestId}`],
      };
      const summaryLimit = Math.min(
        effectiveInputLimit ?? Number.POSITIVE_INFINITY,
        overflow ? overflow.inputTokens - 1 : Number.POSITIVE_INFINITY,
      );
      const originalExactInputs = new Set(
        useBoundedCoverage
          ? conversation.filter((_, index) => isExactInput(index))
          : liveRun.retainedInputMessages,
      );
      const exactSummaryInputs = new Set(
        summaryHistory.filter((_, index) => originalExactInputs.has(historyToSummarize[index]!)),
      );
      const projectedSummary =
        scope.sessionPrefix?.summaryHistory(summaryHistory) ?? summaryHistory;
      let summaryMessages = assembleModelContext(
        summarySources,
        [...projectedSummary, instruction],
        liveRun.historySnapshot.skillProjection,
        instructionBudget,
      );
      if (
        overflow ||
        (Number.isFinite(summaryLimit) &&
          local({ modelId: liveRun.modelId, messages: summaryMessages, tools: [] }) > summaryLimit)
      ) {
        // Excerpt originals, never the rendered references. Reuse a range only
        // if both the source and its target survived the fallback intact.
        const shortened = shortenSummaryHistory(summaryHistory, exactSummaryInputs);
        summaryMessages = assembleModelContext(
          summarySources,
          [...(scope.sessionPrefix?.summaryHistory(shortened) ?? shortened), instruction],
          liveRun.historySnapshot.skillProjection,
          instructionBudget,
        );
        if (
          local({ modelId: liveRun.modelId, messages: summaryMessages, tools: [] }) > summaryLimit
        ) {
          if (
            !overflow &&
            trigger === 'automatic' &&
            inputProjection.totalInputTokens <= summaryLimit
          )
            return false;
          throw new AgentError('compression_insufficient_space');
        }
      }
      // Reuse only an unchanged, already delivered tool catalogue. Keep the
      // original summary coverage and instructions, even if the prefix differs.
      const disabledSummaryTools =
        trigger === 'automatic' &&
        !overflow &&
        !refusal &&
        scope.sessionPrefix &&
        tokenBaseline?.request.tools.length &&
        liveRun.model.supportsDisabledTools?.(liveRun.modelId) &&
        canonicalJson(tokenBaseline.request.tools as unknown as Json) ===
          canonicalJson(presented.tools as unknown as Json) &&
        local({ modelId: liveRun.modelId, messages: summaryMessages, tools: presented.tools }) <=
          summaryLimit
          ? presented.tools
          : undefined;
      // The summary sees the same covered facts as the next business request.
      // Never evict history or a reusable tool catalogue for optional evidence.
      if (coveredProgress) {
        const checked = summaryMessages.map((m) =>
          m === instruction ? { ...m, content: m.content + coveredProgress.evidence } : m,
        );
        if (
          local({
            modelId: liveRun.modelId,
            messages: checked,
            tools: disabledSummaryTools ?? [],
          }) <= summaryLimit
        )
          summaryMessages = checked;
      }
      stage = 'store';
      const pending = await this.options.store.beginCompression({
        expectedStoreId: liveRun.run.originStoreId,
        owner,
        runId: liveRun.run.id,
        executionId: requestId,
        expectedContextSelectionId: session.contextSelectionId,
        ...(window ? { window } : {}),
        compressor: {
          id: compressor.id,
          version: compressor.version,
          snapshot: prepared.snapshot,
        },
        trigger,
        ...(prepared.measurement ? { measurement: prepared.measurement } : {}),
      });
      attemptedExecutionId = requestId;
      let compressionAccounting: import('@kite-ai/trajectory').CompressionAccounting | undefined;
      stage = 'model';
      const originalModel = liveRun.model!;
      const compressionModel: ModelAdapter = {
        ...(originalModel.describeRequest
          ? { describeRequest: originalModel.describeRequest.bind(originalModel) }
          : {}),
        async *stream(request, options) {
          try {
            yield* originalModel.stream(request, options);
          } catch (error) {
            providerFailure = error;
            throw error;
          }
        },
      };
      let commitWindow: (() => void) | undefined;
      await defaultLoop({
        modelId: liveRun.modelId,
        signal,
        getTools: () => [],
        getMessages: async () => summaryMessages,
        executeTool: async () => {
          throw new AgentError('compression_summary_invalid');
        },
        executeModel: async (request, stepId) => {
          progress.phase = 'summarizing';
          const continuation = await prepareContinuation({ retained: replacementScope?.requests });
          commitWindow = continuation.commit;
          const preserveDirectory =
            archiveDirectory || liveRun.compressionSummaryMessages.some(isArchiveDirectorySummary);
          const response = await this.execution.model(
            {
              ...scope,
              signal,
              compressionId: pending.id,
              coveredToolProgress: coveredProgress?.raw,
              disabledSummaryTools,
              contextInputLimit: effectiveInputLimit,
              contextMeasuredOutputs: measuredOutputs,
              contextCalibration: calibration,
              workspaceActivityId: liveRun.historySnapshot.workspaceActivity?.id,
              worktreeActivityRefs: coveredWorktreeActivity(
                liveRun.historySnapshot.coveredTaskWorktreeActivity,
                liveRun.historySnapshot.taskWorktreeActivity,
                pending.coveredThroughSeq,
              ),
              ...(overflow ? { overflowRecovery: overflow } : {}),
              ...(preserveDirectory ? { imageArchiveDirectory: true as const } : {}),
              decisionSources: summaryDecisionSources,
              checkFreshness: checkCompressionFreshness,
              ...(imageScope
                ? {
                    imageAvailabilityProjection: true as const,
                    imageAvailabilityRoute: imageScope.route,
                  }
                : {}),
              continuation: continuation.state,
            },
            compressionModel,
            { ...request, requestId },
            stepId,
          );
          if (!response.content.trim() && !response.toolCalls.length)
            throw new AgentError('compression_summary_invalid');
          stage = 'pure';
          progress.phase = 'validating';
          const validationInput = Object.freeze({
            ...input,
            summary: response.content,
            renderedSummary: imageArchiveSummaryText(
              response.content + (coveredProgress?.text ?? ''),
              preserveDirectory,
            ),
          });
          if (
            !response.toolCalls.length &&
            compressor.validateSummary &&
            (await compressor.validateSummary(validationInput)) !== true
          )
            throw new AgentError('compression_not_reducible');
          if (!response.toolCalls.length && effectiveInputLimit !== undefined) {
            const base =
              replacementMessages ??
              assembleModelContext(
                replacementSources ?? liveRun.captured,
                retainedMessages,
                liveRun.historySnapshot.skillProjection,
                instructionBudget,
              );
            const expanded = local({
              modelId: liveRun.modelId,
              messages: [...base, { role: 'user', content: validationInput.renderedSummary }],
              tools: presented.tools,
            });
            if (expanded > effectiveInputLimit)
              throw new AgentError('compression_insufficient_space');
          }
          if (!response.toolCalls.length && compressor.validateSummaryReport) {
            const report = await compressor.validateSummaryReport(validationInput);
            if (report.accepted !== true) throw new AgentError('compression_not_reducible');
            compressionAccounting = report.accounting;
          }
          return response;
        },
      });
      stage = 'store';
      progress.phase = 'validating';
      await checkCompressionFreshness();
      if (
        replacementScope &&
        replacementSources &&
        canonicalJson(
          (await capture(
            replacementScope.requests.values(),
            scope.bindings,
            undefined,
            replacementScope.selection,
          )) as unknown as Json,
        ) !== canonicalJson(replacementSources as unknown as Json)
      )
        throw new AgentError('context_refresh_required');
      await this.options.store.commitCompression({
        expectedStoreId: liveRun.run.originStoreId,
        owner,
        runId: liveRun.run.id,
        compressionId: pending.id,
        ...(compressionAccounting ? { accounting: compressionAccounting } : {}),
        ...(trigger === 'manual'
          ? { requirements: await this.execution.requirements(scope, 'completion') }
          : {}),
      });
      commitWindow?.();
      liveRun.lastAutomaticFailure = undefined;
      return true;
    } catch (error) {
      if (trigger === 'manual') {
        const reason = modelRetryReason(error);
        if (reason === 'stream_incomplete') throw new AgentError('model_response_incomplete');
        if (reason) throw new AgentError(`model_${reason}`);
        throw error;
      }
      signal.throwIfAborted();
      const safeCode =
        error instanceof AgentError &&
        ([
          'compression_not_reducible',
          'compression_summary_invalid',
          'compression_configuration_invalid',
          'compression_no_new_messages',
          'compression_context_changed',
          'context_refresh_required',
          'capability_refresh_required',
          'input_pending',
          'superseded_by_user_input',
          'permission_denied',
          'model_response_incomplete',
          'model_event_after_finish',
          'duplicate_tool_call_id',
        ].includes(error.code) ||
          (attemptedExecutionId !== undefined && error.code === 'execution_cancel_requested'));
      if (
        (error instanceof AgentError && !safeCode) ||
        (stage !== 'pure' && providerFailure !== error && !safeCode)
      )
        throw error;
      if (attemptedExecutionId) {
        const actual = await this.options.store.getExecution(attemptedExecutionId);
        const interruptedSummary =
          error instanceof AgentError &&
          error.code === 'execution_cancel_requested' &&
          actual?.status === 'cancelled' &&
          actual.cancelRequestedAt !== null &&
          (actual.result as { code?: string } | null)?.code === 'execution_cancel_requested';
        if (
          !actual ||
          actual.originStoreId !== liveRun.run.originStoreId ||
          actual.sessionId !== liveRun.run.sessionId ||
          actual.runId !== liveRun.run.id ||
          actual.kind !== 'model' ||
          actual.ownerGeneration !== owner.generation ||
          (error instanceof AgentError &&
            error.code === 'execution_cancel_requested' &&
            !interruptedSummary) ||
          (!['succeeded', 'failed'].includes(actual.status) && !interruptedSummary) ||
          (actual.cancelRequestedAt !== null && !interruptedSummary) ||
          (actual.decisionSource as { compressionId?: string }).compressionId !==
            `compression-${attemptedExecutionId}`
        )
          throw error;
      }
      signal.throwIfAborted();
      liveRun.lastAutomaticFailure = fingerprint;
      if (
        overflow &&
        error instanceof AgentError &&
        ['input_pending', 'superseded_by_user_input', 'compression_context_changed'].includes(
          error.code,
        )
      )
        return 'refresh' as const;
      return false;
    } finally {
      if (this.compressionProgress.get(session.id) === progress)
        this.compressionProgress.delete(session.id);
    }
  };
  // This map is an assembly product, not authorization or evidence of delivery.
  // Reading history, estimates or UI state never starts a Model execution.

  return compress;
}
