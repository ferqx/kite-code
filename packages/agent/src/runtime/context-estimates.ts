import type { ModelMessage, ModelRequest, ReasoningEffort } from '@kite-ai/ai';
import {
  CONTEXT_ESTIMATE_VERSION,
  type ContextTokenBaseline,
  contextCalibration,
  continuationBinding,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  effectiveModelInputCapacity,
  frozenModelInputLimit,
  frozenTokenModel,
  frozenTokenModelBinding,
  projectContextObservationAsync,
  runtimeModelInputLimit,
  sameContextMessage,
} from '../context-estimate';
import { readExecutionToolOwner } from '../execution/definition-owner';
import type { ToolDefinition } from '../extensions';
import { canonicalJson } from '../json';
import type { LocalImageSource } from '../model-body/image-delivery';
import { childAgentNamingSourceId, instructionCount } from '../model-context';
import { modelToolMessages } from '../model-tools';
import { isChildDeadlineMessage } from '../run-budget-context';
import type {
  ForkContextSource,
  PendingTurnContext,
  Store,
  TurnContextEstimate,
  TurnContextProjection,
} from '../storage/port';
import { matchesReconciledResult, reconciledToolHistoryText } from '../storage/recovery-history';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type RunRecord,
} from '../storage/types';
import { evidenceObject } from '../trajectory/evidence-projection';
import { appendChildCapacityNotice, isChildCapacityNotice } from './capabilities';
import type { AgentRuntime } from './core';
import { mcpVisualSummaryDigest } from './mcp-visual-receipt';
import { SessionPrefix } from './session-prefix';

const measuredContinuationCache = new WeakMap<AgentRuntime, Map<string, number>>();

/** Calibrate retained, authenticated history only within the same model and context selection. */
export async function readMeasuredContinuationOutputs(
  runtime: AgentRuntime,
  run: RunRecord,
  modelId: string,
  messages: readonly ModelMessage[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, number>> {
  const measured = new Map<string, number>();
  let cache = measuredContinuationCache.get(runtime);
  if (!cache) {
    cache = new Map();
    measuredContinuationCache.set(runtime, cache);
  }
  const currentBinding = continuationBinding(run.configuration, modelId);
  if (!currentBinding) return measured;
  const ids = new Set(
    messages
      .filter(
        (m) => m.role === 'assistant' && m.continuation !== undefined && m.sourceIds?.length === 1,
      )
      .map((m) => m.sourceIds![0]!),
  );
  for (const id of ids) {
    signal?.throwIfAborted();
    const key = canonicalJson([
      run.originStoreId,
      run.sessionId,
      run.id,
      run.contextSelectionId,
      modelId,
      currentBinding,
      id,
    ]);
    const cached = cache.get(key);
    if (cached !== undefined) {
      measured.set(id, cached);
      continue;
    }
    try {
      const fact = await runtime.options.store.getExecution(id);
      if (
        fact?.kind !== 'model' ||
        !fact.runId ||
        fact.status !== 'succeeded' ||
        fact.definitionId !== modelId ||
        fact.sessionId !== run.sessionId ||
        fact.originStoreId !== run.originStoreId ||
        !fact.modelDispatched ||
        (fact.runId === run.id &&
          (fact.rootWorkCommandId !== run.rootWorkCommandId ||
            fact.rootWorkSeq !== run.rootWorkSeq)) ||
        (fact.runId !== run.id &&
          fact.contextSelectionId !== null &&
          fact.contextSelectionId !== run.contextSelectionId)
      )
        continue;
      const settled = await runtime.tokenRunAtExecution(fact.runId, id);
      if (
        !settled ||
        settled.id !== fact.runId ||
        settled.originStoreId !== run.originStoreId ||
        settled.sessionId !== run.sessionId ||
        settled.rootWorkCommandId !== fact.rootWorkCommandId ||
        settled.rootWorkSeq !== fact.rootWorkSeq ||
        (fact.runId !== run.id &&
          (settled.contextSelectionId !== run.contextSelectionId ||
            !frozenTokenModel(run.configuration, modelId) ||
            !frozenTokenModel(settled.configuration, modelId))) ||
        continuationBinding(settled.configuration, modelId) !== currentBinding
      )
        continue;
      const output = (fact.result as { usage?: { outputTokens?: unknown } } | null)?.usage
        ?.outputTokens;
      if (typeof output === 'number' && Number.isSafeInteger(output) && output >= 0) {
        measured.set(id, output);
        if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
        cache.set(key, output);
      }
    } catch {
      // Receipt enrichment is optional. The actual message body and window still undergo normal validation.
      signal?.throwIfAborted();
    }
  }
  return measured;
}

export async function forecastContextEstimate(
  this: AgentRuntime,
  scope: Parameters<Store['readForkContextSource']>[0],
  includeBreakdown?: boolean,
  signal?: AbortSignal,
): Promise<TurnContextEstimate> {
  const fork = await this.options.store.readForkContextSource(scope);
  const projection = await this.projectContextEstimate(
    { ...scope, includeBreakdown, signal },
    fork,
  ).catch((error: unknown) => {
    if (
      fork &&
      error instanceof Error &&
      [
        'ENOENT',
        'execution_not_found',
        'model_input_unavailable',
        'model_body_invalid',
        'model_body_receipt_invalid',
        'artifact_content_unavailable',
        'artifact_reference_not_found',
        'artifact_content_mismatch',
        'fork_origin_unverifiable',
      ].includes((error as NodeJS.ErrnoException).code ?? '')
    )
      throw new AgentError('context_estimate_unavailable');
    throw error;
  });
  const cumulativeUsage = await this.options.store.getSessionTokenUsage({
    expectedStoreId: scope.expectedStoreId,
    sessionId: scope.sessionId,
  });
  if (fork) {
    const current = await this.options.store.readForkContextSource(scope);
    if (canonicalJson(current as unknown as Json) !== canonicalJson(fork as unknown as Json))
      throw new AgentError('context_estimate_changed');
  }
  signal?.throwIfAborted();
  return {
    ...projection,
    cumulativeUsage,
    ...(fork
      ? {
          origin: {
            storeId: fork.originStoreId,
            sessionId: fork.originSessionId,
            runId: fork.originRunId,
            executionId: scope.executionId,
            cutSeq: fork.cutSeq,
          },
        }
      : {}),
  };
}

export async function matchesReconciledToolHistory(
  this: AgentRuntime,
  execution: ExecutionRecord,
  content: string,
  subjectId: string | undefined,
) {
  if (execution.status !== 'outcome_unknown' && execution.status !== 'cancelled') return false;
  const result = evidenceObject(execution.result);
  const unknown = execution.status === 'outcome_unknown';
  if (
    !matchesReconciledResult(execution.status, result.code) ||
    result.evidenceSource !== 'owner_lost' ||
    typeof result.reconciliationCommandId !== 'string' ||
    reconciledToolHistoryText(execution.status, result) !== content
  )
    return false;
  const [command, session] = await Promise.all([
    this.options.store.getCommand(result.reconciliationCommandId),
    this.options.store.getSession(execution.sessionId),
  ]);
  const receipt = evidenceObject(command?.receipt ?? null);
  const ids = unknown ? receipt.unknownExecutionIds : receipt.cancelledExecutionIds;
  return (
    command?.kind === 'session.reconcile' &&
    command.status === 'applied' &&
    command.originStoreId === execution.originStoreId &&
    command.subjectId === subjectId &&
    command.sessionId === session?.rootSessionId &&
    receipt.storeId === command.originStoreId &&
    receipt.sessionId === command.sessionId &&
    Array.isArray(ids) &&
    ids.includes(execution.id)
  );
}

export function materializeTurnContext(
  this: AgentRuntime,
  seed: PendingTurnContext,
  historyAvailable = true,
) {
  const { expectedStoreId, sessionId, subjectId, executionId } = seed;
  const scope = { expectedStoreId, sessionId, subjectId, executionId };
  return this.contextWork.run(
    `terminal:${canonicalJson([expectedStoreId, seed.snapshotCursor])}`,
    async (signal) => {
      if (!(await this.options.store.readPendingTurnContext(scope))) return;
      let projection: TurnContextProjection | undefined;
      if (historyAvailable) {
        try {
          projection = await this.projectContextEstimate(
            { ...scope, signal, includeBreakdown: true },
            null,
            seed,
          );
        } catch (error) {
          signal.throwIfAborted();
          if (
            !(error instanceof AgentError) ||
            (error.code === 'context_estimate_unavailable' && error.retryable) ||
            ![
              'context_estimate_changed',
              'context_estimate_unavailable',
              'context_selection_changed',
              'cursor_ahead',
              'model_input_unavailable',
              'model_input_scope_denied',
              'session_not_found',
            ].includes(error.code)
          )
            throw error;
        }
      }
      await this.options.store.settlePendingTurnContext({ seed, projection });
    },
  );
}

export function schedulePendingTurnContexts(this: AgentRuntime) {
  if (!this.options.deferTurnContext || this.closing) return;
  this.pendingContextWake = true;
  if (this.pendingContextDrain) return;
  this.pendingContextDrain = (async () => {
    while (this.pendingContextWake && !this.closing) {
      this.pendingContextWake = false;
      const { storeId: expectedStoreId } = await this.options.store.getMetadata();
      let afterCursor = '0';
      while (!this.closing) {
        const page = await this.options.store.listPendingTurnContexts({
          expectedStoreId,
          afterCursor,
        });
        if (!page.length) break;
        for (const { historyAvailable, ...seed } of page) {
          if (this.closing) return;
          // An unavailable worker leaves the seed for a later wake or startup.
          await this.materializeTurnContext(seed, historyAvailable).catch(() => {});
          afterCursor = seed.snapshotCursor;
        }
      }
    }
  })()
    .catch(() => {})
    .finally(() => {
      this.pendingContextDrain = undefined;
      if (this.pendingContextWake) this.schedulePendingTurnContexts();
    });
}

export async function captureTurnContext(
  this: AgentRuntime,
  run: RunRecord,
  command: CommandRecord,
  signal?: AbortSignal,
): Promise<TurnContextProjection | undefined> {
  if (this.options.deferTurnContext || this.closing || signal?.aborted) return;
  try {
    const executionId = await this.options.store.getTurnContextModel({
      expectedStoreId: run.originStoreId,
      runId: run.id,
    });
    if (!executionId) return;
    return await this.projectContextEstimate({
      expectedStoreId: run.originStoreId,
      sessionId: run.sessionId,
      subjectId: command.subjectId,
      executionId,
      includeBreakdown: true,
      settling: true,
      signal,
    });
  } catch {
    // Missing observation evidence must not replace the original Run outcome.
    return undefined;
  }
}

export async function projectContextEstimate(
  this: AgentRuntime,
  input: Parameters<Store['getModelInputSnapshot']>[0] & {
    includeBreakdown?: boolean;
    /** Capture before the terminal Run transaction; never publish live-only receipt fields. */
    settling?: true;
    signal?: AbortSignal;
  },
  fork: ForkContextSource | null = null,
  seed?: PendingTurnContext,
): Promise<TurnContextProjection> {
  if (!input.signal?.aborted) this.options.warmContextProjection?.();
  const { includeBreakdown, settling, ...modelInput } = input;
  const originSessionId = fork?.originSessionId ?? input.sessionId;
  const originStoreId = fork?.originStoreId ?? input.expectedStoreId;
  const saved = await privateTokenInput(this, { ...modelInput, sessionId: originSessionId });
  if (!saved.metadata.context) throw new AgentError('context_estimate_unavailable');
  const execution = await this.options.store.getExecution(input.executionId);
  const settledRun =
    execution?.runId && ['succeeded', 'failed', 'cancelled'].includes(execution.status)
      ? await this.tokenRunAtExecution(execution.runId, execution.id)
      : undefined;
  const run =
    settledRun ?? (execution?.runId && (await this.options.store.getRun(execution.runId)));
  if (
    !execution ||
    !run ||
    execution.originStoreId !== originStoreId ||
    execution.sessionId !== originSessionId ||
    run.sessionId !== originSessionId ||
    run.originStoreId !== originStoreId ||
    (fork && run.id !== fork.originRunId)
  )
    throw new AgentError('context_estimate_unavailable');
  const query = {
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    messageLimit: 1,
    sourceLimit: 1,
    ...(fork || seed
      ? {
          contextSelectionId: seed?.contextSelectionId ?? fork?.contextSelectionId,
          upperSeq: seed?.highWaterSeq ?? fork?.upperSeq,
        }
      : {}),
    ...(seed ? { replayTurnContext: seed } : {}),
  };
  const before = await this.options.store.getModelContext(query);
  const contextCommand = await this.options.store.getCommand(run.originCommandId);
  // A forecast must use the captured presentation contract, never today's
  // unrelated global formatter for an identically named historical Tool.
  const configured = run.configuration as {
    tools?: { id: string; version: string; resultPresentationVersion?: string }[];
  } | null;
  const available = this.runBindingLeases.get(run.id)?.binding.definitions ?? this.tools;
  const definitions = new Map<string, ToolDefinition>();
  const unavailablePresentations = new Set<string>();
  for (const tool of configured?.tools ?? []) {
    if (!tool.resultPresentationVersion) continue;
    const definition = available.get(tool.id);
    if (
      definition?.version !== tool.version ||
      definition.model?.resultVersion !== tool.resultPresentationVersion ||
      !definition.formatModelResult
    ) {
      unavailablePresentations.add(tool.id);
      continue;
    }
    definitions.set(tool.id, definition);
  }
  // The sealed input is the actual historical Model presentation. Terminal Tool
  // results are immutable Store facts; validate their existing message linkage below
  // instead of reinterpreting them through today's formatter or adding new metadata.
  const recordedTools = new Map<string, ModelMessage>();
  for (const message of saved.request.messages) {
    if (message.role !== 'tool' || message.sourceIds?.length !== 1) continue;
    const id = message.sourceIds[0]!;
    if (recordedTools.has(id)) throw new AgentError('context_estimate_unavailable');
    recordedTools.set(id, message);
  }
  const estimateImages = new Map<string, LocalImageSource>();
  // The exact older seal remains the measured baseline. Only an active current
  // observation may rebuild verified new MCP visual/text presentation.
  const liveMcpSources =
    !fork && !seed && run.isActive && !settling ? new Set<string>() : undefined;
  const skillResultIds = includeBreakdown ? new Set<string>() : undefined;
  const summaries: ModelMessage[] = [];
  const history = await this.modelMessages(
    input.sessionId,
    input.expectedStoreId,
    input.signal,
    input.subjectId,
    false,
    seed?.highWaterSeq ?? fork?.upperSeq ?? before.highWaterSeq,
    fork ||
      (contextCommand &&
        ['context.compress', 'context.compression.reset'].includes(contextCommand.kind))
      ? undefined
      : run,
    undefined,
    summaries,
    definitions,
    { recordedTools, skillResultIds, liveMcpSources },
    liveMcpSources
      ? runtimeModelInputLimit(run.configuration, saved.request.modelId)
      : frozenModelInputLimit(run.configuration, saved.request.modelId),
    estimateImages,
    undefined,
    undefined,
    seed,
  );
  // Forecast only the sealed image projection. New images without a corresponding
  // sealed request cannot be assigned a fabricated zero-image/token baseline.
  // This observation path never dispatches an image worker or reads PNG bodies.
  for (const [index, message] of history.entries()) {
    const id =
      message.role === 'tool' && message.sourceIds?.length === 1 ? message.sourceIds[0] : undefined;
    if (!id || !estimateImages.has(id)) continue;
    const sealed = recordedTools.get(id);
    if (!sealed) throw new AgentError('context_estimate_unavailable');
    if (sealed.images) history[index] = { ...message, images: structuredClone(sealed.images) };
  }
  // Step-selected capabilities may add presentation beyond the initial Run
  // catalogue. Original sealed requests are the comparison evidence, not a
  // reason to resolve configuration or execute a fresh capability reader.
  const savedTools = new Map(
    saved.request.messages
      .filter((message) => message.role === 'tool' && message.sourceIds?.length)
      .map((message) => [
        canonicalJson({ sourceIds: [...message.sourceIds!], callId: message.toolCallId ?? null }),
        message.content,
      ]),
  );
  for (const message of history) {
    if (message.role !== 'tool' || !message.sourceIds?.length) continue;
    const original = savedTools.get(
      canonicalJson({ sourceIds: [...message.sourceIds], callId: message.toolCallId ?? null }),
    );
    const liveMcp = message.sourceIds.length === 1 && liveMcpSources?.has(message.sourceIds[0]!);
    if (original !== undefined && original !== message.content && !liveMcp)
      throw new AgentError('context_estimate_unavailable');
    if (original === undefined || unavailablePresentations.size > 0) {
      for (const id of message.sourceIds) {
        // modelMessages already verified the sealed receipt against the original Tool.
        if (recordedTools.has(id)) continue;
        const receipt = await this.options.store.getExecution(id);
        if (receipt?.kind !== 'tool') continue;
        const captured = configured?.tools?.find(
          (tool) => tool.id === receipt.definitionId && tool.version === receipt.definitionVersion,
        );
        const sealedBinding =
          liveMcp &&
          saved.metadata.assembly?.tools.find(
            (tool) =>
              tool.id === receipt.definitionId &&
              tool.definitionVersion === receipt.definitionVersion,
          );
        const validBinding =
          sealedBinding &&
          (await readExecutionToolOwner(this.options.store, receipt)) === sealedBinding.extensionId;
        if (
          (original === undefined && !captured && !validBinding) ||
          unavailablePresentations.has(receipt.definitionId)
        )
          throw new AgentError('context_estimate_unavailable');
      }
    }
  }
  const after = await this.options.store.getModelContext(query);
  if (
    before.selection.id !== after.selection.id ||
    before.compression?.id !== after.compression?.id
  )
    throw new AgentError('context_estimate_changed');
  const sourceIds = new Set(saved.metadata.context?.sources.map((source) => source.id) ?? []);
  const boundary = saved.request.messages.findIndex((m) => m.role !== 'system');
  if (boundary >= 0 && instructionCount(saved.request.messages, boundary, sourceIds))
    sourceIds.add(saved.request.messages[boundary]!.sourceIds![0]!);
  const isSource = (message: ModelMessage) =>
    !!message.sourceIds?.length && message.sourceIds.every((id) => sourceIds.has(id));
  const firstHistory = saved.request.messages.findIndex((message) => !isSource(message));
  const split = firstHistory < 0 ? saved.request.messages.length : firstHistory;
  const lastMessage = saved.request.messages.at(-1);
  // The latest verified kernel receipt may be earlier in an unchanged prefix.
  const childCapacity = sourceIds.has(childAgentNamingSourceId)
    ? [...saved.request.messages].reverse().find(isChildCapacityNotice)
    : undefined;
  const childDeadline = isChildDeadlineMessage(lastMessage, run.id, run.deadlineAt)
    ? lastMessage
    : undefined;
  let request: ModelRequest = {
    ...saved.request,
    messages: [
      ...saved.request.messages.slice(0, split).filter(isSource),
      ...modelToolMessages(history),
      ...saved.request.messages.slice(split).filter(isSource),
      ...(childCapacity ? [childCapacity] : []),
      ...(childDeadline ? [childDeadline] : []),
    ],
  };
  // For a terminal display, preserve the last measured wire ordering when the
  // only durable addition is that execution's verified final assistant output.
  // The reconstructed forecast can move unchanged captured sources and collapse
  // identical source-less kernel notices; neither is a new conversation turn.
  // Keep measured input as the conservative last actual receipt, not a claim
  // that the hypothetical reordered request was sent.
  let terminalReceipt = false;
  if (!fork && execution.status === 'succeeded' && (!run.isActive || settling)) {
    const finalModel = await this.options.store.getTurnContextModel({
      expectedStoreId: originStoreId,
      runId: run.id,
    });
    if (finalModel === execution.id) {
      const messages = terminalMeasuredMessages(
        saved.request.messages,
        request.messages,
        sourceIds,
        execution.id,
        childCapacity,
      );
      if (messages) request = { ...request, messages };
      else if (
        execution.modelDispatched &&
        run.contextSelectionId === before.selection.id &&
        this.inputTokenBaseline(execution, saved.request)
      ) {
        // The completed turn's own actual request is the accounting boundary.
        // A later reconstructed presentation is not the request that the provider
        // measured. Only the authenticated selected final assistant may extend it.
        terminalReceipt = true;
        const exact = terminalSealedReceiptMessages(
          saved.request.messages,
          request.messages,
          execution.id,
          sourceIds,
          childCapacity,
        );
        if (exact) request = { ...request, messages: exact };
      }
    }
  }
  let rebuiltAfterCompression = false;
  if (
    !fork &&
    !seed &&
    run.isActive &&
    !settling &&
    execution.status === 'succeeded' &&
    this.runBindingLeases.get(run.id)?.binding.sources?.freezeSessionSystem
  ) {
    // Use the same SessionPrefix assembly used by the actual next dispatch. A
    // read-only observation cannot refresh capabilities, so retain only exact
    // captured source messages and let the shared prefix proof reject changes.
    const historyMessages = modelToolMessages(history);
    const uniqueSources = new Map<string, ModelMessage>();
    for (const message of saved.request.messages.filter(isSource))
      uniqueSources.set(
        canonicalJson([message.role, message.sourceIds] as unknown as Json),
        message,
      );
    try {
      const prefix = new SessionPrefix();
      prefix.restore(saved, saved, null);
      let messages = prefix.append(
        [...uniqueSources.values(), ...historyMessages],
        historyMessages,
        summaries[0],
      );
      if (childCapacity)
        messages = appendChildCapacityNotice(messages, this.childCapacityMessage(run));
      if (childDeadline) messages = [...messages, childDeadline];
      request = { ...request, messages };
      // An adopted summary begins a new window. The prior receipt belongs to
      // the removed history, even if this is still the same Run and model.
      const summary = summaries[0];
      rebuiltAfterCompression =
        !!summary &&
        messages.some((m) => sameContextMessage(m, summary)) &&
        !saved.request.messages.some((m) => sameContextMessage(m, summary));
    } catch {
      /* An incompatible presentation must not inherit measured input. */
    }
  }
  const config = frozenTokenModel(run.configuration, saved.request.modelId);
  const capabilities = config?.modelCapabilities;
  const capacity = effectiveModelInputCapacity(
    capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
      ? capabilities
      : {},
    saved.metadata.adapter.availability === 'available'
      ? saved.metadata.adapter.settings.maxOutputTokens
      : undefined,
    config ? DEFAULT_CONTEXT_WINDOW_TOKENS : undefined,
  );
  const session = includeBreakdown
    ? await this.options.store.getSession(input.sessionId)
    : undefined;
  // Outputs are measured only for authenticated retained history with the same
  // model, store and context selection. Previous routes and forked histories
  // use the conservative local allowance instead.
  const measuredOutputs = !fork
    ? await readMeasuredContinuationOutputs(this, run, saved.request.modelId, history, input.signal)
    : undefined;
  const live = !fork && !seed && run.isActive && !settling;
  let baseline =
    live && !execution.modelDispatched
      ? undefined
      : this.inputTokenBaseline(execution, saved.request);
  if (live && !baseline) {
    // Current unreported model: only the actual sealed input is a next-request
    // forecast. Never reinterpret the whole conversation as if that were sent.
    const previous = await this.readTokenBaseline(
      run,
      saved.request.modelId,
      saved.request.messages,
      input.subjectId,
      input.signal ?? new AbortController().signal,
    );
    const prior =
      previous &&
      (await this.options.store.getExecution(previous.executionId).catch(() => {
        input.signal?.throwIfAborted();
        return undefined;
      }));
    // A retained tool batch may still point at a model from before the latest
    // summary. Its measured input only applies within the same window.
    const compressionId = before.compression?.id;
    if (
      prior &&
      previous &&
      (!compressionId ||
        previous.request.messages.some(
          (message) => message.role === 'user' && message.sourceIds?.includes(compressionId),
        )) &&
      prior.runId === run.id &&
      prior.modelDispatched === true &&
      prior.rootWorkCommandId === run.rootWorkCommandId &&
      prior.rootWorkSeq === run.rootWorkSeq &&
      run.contextSelectionId === before.selection.id &&
      (prior.contextSelectionId === null || prior.contextSelectionId === before.selection.id) &&
      mcpVisualSummaryDigest(previous.request.messages) ===
        mcpVisualSummaryDigest(saved.request.messages)
    )
      baseline = previous;
    if (['planned', 'dispatching', 'running'].includes(execution.status)) request = saved.request;
  }
  if (rebuiltAfterCompression) baseline = undefined;
  const estimate = await projectContextObservationAsync(
    {
      request,
      baseline,
      measuredOutputs,
      calibration: await contextCalibration(this.options.store, run, request.modelId),
      ...(session && saved.metadata.assembly
        ? {
            breakdown: {
              sourceIds,
              toolBindings: saved.metadata.assembly.tools,
              workspaceId: session.workspaceId,
              publicToolOrder: saved.metadata.context.transformationVersion === '2',
              skillResultIds,
              runtimeState: childCapacity,
            },
          }
        : {}),
    },
    this.countContextObservationChunk,
    input.signal,
  );
  if (!estimate) throw new AgentError('context_estimate_unavailable', undefined, true);
  let { projection, breakdown } = estimate;
  const lastActualInput =
    baseline &&
    (live || (terminalReceipt && !seed && !settling && projection.source === 'local_estimate'))
      ? { executionId: baseline.executionId, inputTokens: baseline.inputTokens }
      : undefined;
  // A rebuilt live forecast can collapse/reorder runtime notices or retire
  // image history. A local estimate of that different request is not an
  // authoritative occupancy or dispatch budget. Present the exact last
  // provider usage, and explicitly mark the unknown future projection.
  const forecastUnavailable = !!lastActualInput && projection.source === 'local_estimate';
  if (forecastUnavailable && lastActualInput) {
    projection = {
      source: 'reported_baseline',
      measuredInputTokens: lastActualInput.inputTokens,
      estimatedInputTokens: 0,
      totalInputTokens: lastActualInput.inputTokens,
      baselineExecutionId: lastActualInput.executionId,
    };
    breakdown = undefined;
  }
  const modelBindingDigest =
    projection.source === 'reported_baseline' && settledRun
      ? frozenTokenModelBinding(settledRun.configuration, request.modelId)
      : undefined;
  return {
    accountingVersion: CONTEXT_ESTIMATE_VERSION,
    storeId: input.expectedStoreId,
    sessionId: input.sessionId,
    runId: run.id,
    modelId: request.modelId,
    modelInputExecutionId: execution.id,
    contextSelectionId: before.selection.id,
    highWaterSeq: seed?.highWaterSeq ?? fork?.upperSeq ?? before.highWaterSeq,
    snapshotCursor: seed?.snapshotCursor ?? before.snapshotCursor,
    ...projection,
    ...(lastActualInput ? { lastActualInput } : {}),
    ...(forecastUnavailable ? { forecastUnavailable: true as const } : {}),
    ...(modelBindingDigest ? { modelBindingDigest } : {}),
    ...(breakdown ? { breakdown } : {}),
    ...(capacity.contextWindowTokens === undefined
      ? {}
      : { contextWindowTokens: capacity.contextWindowTokens }),
    ...(capacity.usableInputTokens === undefined
      ? {}
      : { usableInputTokens: capacity.usableInputTokens }),
    ...(!forecastUnavailable && capacity.usableInputTokens
      ? { utilization: projection.totalInputTokens / capacity.usableInputTokens }
      : {}),
  };
}

/** Only internal token comparison uses the verified private model body.
 * Retain the exact public tool/call surface; never expose continuation in Inspector. */
async function privateTokenInput(
  runtime: AgentRuntime,
  scope: Parameters<AgentRuntime['readOriginalModelInput']>[0],
) {
  const original = await runtime.readOriginalModelInput(scope);
  const saved = await runtime.publicModelInput(original, scope.signal);
  if (original.authorizationCheck) return saved; // private approval input is not a business projection
  const neutral = modelToolMessages(original.request.messages);
  return {
    ...saved,
    request: {
      ...saved.request,
      messages: saved.request.messages.map((message, index) => {
        const privateMessage = neutral[index];
        return privateMessage?.continuation === undefined
          ? message
          : { ...message, continuation: privateMessage.continuation };
      }),
    },
  };
}

// SessionPrefix can retain an earlier Run's planning observation even though
// the final capture identifies only the current Run. Ignore that historical
// copy for comparison only when the captured observation is otherwise exact.
function retainedTerminalHistory(
  original: readonly ModelMessage[],
  isSource: (message: ModelMessage) => boolean,
  isNotice: (message: ModelMessage) => boolean,
) {
  const planning = (m: ModelMessage) =>
    m.role === 'user' &&
    m.sourceIds?.length === 1 &&
    m.sourceIds[0]!.startsWith('builtin.planning:runtime:');
  const captured = original.filter((m) => isSource(m) && planning(m));
  return original.filter(
    (m) =>
      !isSource(m) &&
      !isNotice(m) &&
      !(
        planning(m) &&
        captured.some((source) =>
          sameContextMessage({ ...m, sourceIds: source.sourceIds! }, source),
        )
      ),
  );
}

// A reconstruction must preserve captured sources and may retain only the
// latest kernel capacity. It cannot invent copies or drop a distinct source.
function sameTerminalPresentation(
  original: readonly ModelMessage[],
  selected: readonly ModelMessage[],
  isSource: (message: ModelMessage) => boolean,
  isNotice: (message: ModelMessage) => boolean,
) {
  const sources = selected.filter(isSource);
  const remaining = original.filter(isSource);
  for (const source of sources) {
    const index = remaining.findIndex((candidate) => sameContextMessage(candidate, source));
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  if (remaining.length) return false;
  const prior = original.filter(isNotice);
  const current = selected.filter(isNotice);
  if (prior.length && (!current.length || !sameContextMessage(prior.at(-1)!, current.at(-1)!)))
    return false;
  for (const notice of current) {
    const index = prior.findIndex((candidate) => sameContextMessage(candidate, notice));
    if (index < 0) return false;
    prior.splice(index, 1);
  }
  return true;
}

/** A terminal-only measured forecast can retain the last sent presentation
 * despite purely presentational source movement and duplicate kernel notices.
 * All durable messages (including private continuations), and all distinct captured
 * sources must otherwise be exactly identical. */
export function terminalMeasuredMessages(
  original: readonly ModelMessage[],
  current: readonly ModelMessage[],
  sourceIds: ReadonlySet<string>,
  executionId: string,
  kernelNotice?: ModelMessage,
): ModelMessage[] | undefined {
  const isSource = (m: ModelMessage) =>
    !!m.sourceIds?.length && m.sourceIds.every((id) => sourceIds.has(id));
  const isNotice = (m: ModelMessage) => !!kernelNotice && isChildCapacityNotice(m);
  const durable = (messages: readonly ModelMessage[]) =>
    messages.filter((m) => !isSource(m) && !isNotice(m));
  const before = retainedTerminalHistory(original, isSource, isNotice),
    after = durable(current);
  const added = after.at(-1);
  if (
    after.length !== before.length + 1 ||
    !added ||
    added.role !== 'assistant' ||
    added.sourceIds?.length !== 1 ||
    added.sourceIds[0] !== executionId ||
    added.toolCalls?.length ||
    original.some((message) => message.sourceIds?.includes(executionId)) ||
    !before.every((m, i) => sameContextMessage(m, after[i]!))
  )
    return;
  if (!sameTerminalPresentation(original, current, isSource, isNotice)) return;
  return [...original, added];
}

/** Exact completed-turn receipt, not a hypothetical future dispatch. The history
 * caller has already verified selected model output chains and source scope. */
export function terminalSealedReceiptMessages(
  original: readonly ModelMessage[],
  selected: readonly ModelMessage[],
  executionId: string,
  sourceIds: ReadonlySet<string> = new Set(),
  kernelNotice?: ModelMessage,
): ModelMessage[] | undefined {
  const isSource = (m: ModelMessage) =>
    !!m.sourceIds?.length && m.sourceIds.every((id) => sourceIds.has(id));
  const isNotice = (m: ModelMessage) => !!kernelNotice && isChildCapacityNotice(m);
  const durable = (messages: readonly ModelMessage[]) =>
    messages.filter((m) => !isSource(m) && !isNotice(m));
  const before = retainedTerminalHistory(original, isSource, isNotice),
    after = durable(selected);
  const added = after.pop();
  if (
    added?.role !== 'assistant' ||
    added.sourceIds?.length !== 1 ||
    added.sourceIds[0] !== executionId ||
    added.toolCalls?.length ||
    original.some((message) => message.sourceIds?.includes(executionId)) ||
    before.length !== after.length
  )
    return;
  // Exact multiset of retained facts permits presentation reordering only;
  // unmatched user, tool, summary, or assistant facts invalidate the forecast.
  const match = (a: readonly ModelMessage[], b: ModelMessage[]) => {
    if (a.length !== b.length) return false;
    const key = (m: ModelMessage) =>
      canonicalJson([m.role, m.sourceIds ?? [], m.toolCallId ?? null] as Json);
    const remaining = new Map<string, ModelMessage[]>();
    for (const message of b) {
      const id = key(message),
        bucket = remaining.get(id) ?? [];
      bucket.push(message);
      remaining.set(id, bucket);
    }
    for (const message of a) {
      const bucket = remaining.get(key(message));
      const index = bucket?.findIndex((candidate) => sameContextMessage(message, candidate)) ?? -1;
      if (index < 0) return false;
      bucket!.splice(index, 1);
    }
    return true;
  };
  if (!match(before, after) || !sameTerminalPresentation(original, selected, isSource, isNotice))
    return;
  return [...original, added];
}

export function inputTokenBaseline(
  this: AgentRuntime,
  execution: ExecutionRecord,
  request: ModelRequest,
): ContextTokenBaseline | undefined {
  const result = execution.result as {
    usage?: { inputTokens?: unknown; outputTokens?: unknown };
  } | null;
  const tokens = result?.usage?.inputTokens;
  return ['succeeded', 'failed', 'cancelled'].includes(execution.status) &&
    typeof tokens === 'number' &&
    Number.isSafeInteger(tokens) &&
    tokens >= 0
    ? {
        executionId: execution.id,
        request,
        inputTokens: tokens,
        ...(typeof result?.usage?.outputTokens === 'number' &&
        Number.isSafeInteger(result.usage.outputTokens) &&
        result.usage.outputTokens >= 0
          ? { outputTokens: result.usage.outputTokens }
          : {}),
      }
    : undefined;
}

export async function tokenRunAtExecution(this: AgentRuntime, runId: string, executionId: string) {
  try {
    return await this.options.store.getRunAtSettledExecution(runId, executionId);
  } catch (error) {
    if (error instanceof AgentError && error.code === 'run_configuration_unverifiable') return null;
    throw error;
  }
}

export async function readTokenBaseline(
  this: AgentRuntime,
  run: RunRecord,
  modelId: string,
  messages: readonly ModelMessage[],
  subjectId: string,
  signal: AbortSignal,
) {
  const id = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant' && message.sourceIds?.length === 1)
    ?.sourceIds?.[0];
  if (!id) return undefined;
  try {
    const execution = await this.options.store.getExecution(id);
    if (
      execution?.kind !== 'model' ||
      execution.status !== 'succeeded' ||
      execution.sessionId !== run.sessionId ||
      execution.originStoreId !== run.originStoreId ||
      execution.definitionId !== modelId
    )
      return undefined;
    const tokens = (execution.result as { usage?: { inputTokens?: unknown } } | null)?.usage
      ?.inputTokens;
    if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0) return undefined;
    const previousRun =
      execution.runId && (await this.tokenRunAtExecution(execution.runId, execution.id));
    if (!previousRun || previousRun.originStoreId !== run.originStoreId) return undefined;
    if (
      frozenTokenModelBinding(run.configuration, modelId) !==
      frozenTokenModelBinding(previousRun.configuration, modelId)
    )
      return undefined;
    const current = frozenTokenModel(run.configuration, modelId),
      previous = frozenTokenModel(previousRun.configuration, modelId);
    if (previousRun.id !== run.id || current || previous) {
      if (!current || !previous || canonicalJson(current) !== canonicalJson(previous))
        return undefined;
    }
    const saved = await privateTokenInput(this, {
      expectedStoreId: run.originStoreId,
      sessionId: run.sessionId,
      subjectId,
      executionId: execution.id,
      signal,
    });
    return this.inputTokenBaseline(execution, saved.request);
  } catch {
    // A previous model body is only a calibration witness, not required business history.
    signal.throwIfAborted();
    return undefined;
  }
}

export function getCompressionOrigin(
  this: AgentRuntime,
  input: Parameters<Store['getCompressionOrigin']>[0],
) {
  return this.options.store.getCompressionOrigin(input);
}

export function selectContext(this: AgentRuntime, input: Parameters<Store['selectContext']>[0]) {
  return this.options.store.selectContext(input);
}

export function compressContext(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    commandId: string;
    expectedContextSelectionId: string;
    focus?: string;
    modelId?: string;
    reasoningEffort?: ReasoningEffort;
  },
): Promise<CommandRecord> {
  return this.submitCommand({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    commandId: input.commandId,
    request: {
      kind: 'context.compress',
      expectedContextSelectionId: input.expectedContextSelectionId,
      ...(input.focus === undefined ? {} : { focus: input.focus }),
      ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
      ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    },
  });
}

export function resetCompressionContext(
  this: AgentRuntime,
  input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    commandId: string;
    expectedContextSelectionId: string;
    expectedCompressionId: string | null;
  },
): Promise<CommandRecord> {
  return this.submitCommand({
    expectedStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    subjectId: input.subjectId,
    commandId: input.commandId,
    request: {
      kind: 'context.compression.reset',
      expectedContextSelectionId: input.expectedContextSelectionId,
      expectedCompressionId: input.expectedCompressionId,
    },
  });
}

export function renameSession(this: AgentRuntime, input: Parameters<Store['renameSession']>[0]) {
  return this.options.store.renameSession(input);
}
