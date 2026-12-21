import type { ModelMessage, ModelRequest, ReasoningEffort } from '@kite-ai/ai';
import {
  CONTEXT_ESTIMATE_VERSION,
  type ContextTokenBaseline,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  effectiveModelInputCapacity,
  frozenModelInputLimit,
  frozenTokenModel,
  frozenTokenModelBinding,
  projectContextObservationAsync,
  sameContextMessage,
} from '../context-estimate';
import { readExecutionToolOwner } from '../execution/definition-owner';
import type { ToolDefinition } from '../extensions';
import { canonicalJson } from '../json';
import type { LocalImageSource } from '../model-body/image-delivery';
import { childAgentNamingSourceId } from '../model-context';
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
import type { AgentRuntime } from './core';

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
    signal?: AbortSignal;
  },
  fork: ForkContextSource | null = null,
  seed?: PendingTurnContext,
): Promise<TurnContextProjection> {
  const { includeBreakdown, ...modelInput } = input;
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
  const liveMcpSources = !fork && !seed && run.isActive ? new Set<string>() : undefined;
  const skillResultIds = includeBreakdown ? new Set<string>() : undefined;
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
    undefined,
    definitions,
    { recordedTools, skillResultIds, liveMcpSources },
    frozenModelInputLimit(run.configuration, saved.request.modelId),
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
  const isSource = (message: ModelMessage) =>
    !!message.sourceIds?.length && message.sourceIds.every((id) => sourceIds.has(id));
  const firstHistory = saved.request.messages.findIndex((message) => !isSource(message));
  const split = firstHistory < 0 ? saved.request.messages.length : firstHistory;
  const lastMessage = saved.request.messages.at(-1);
  // The sealed business request appends this source-less kernel message after all history and sources.
  const childCapacity =
    sourceIds.has(childAgentNamingSourceId) &&
    lastMessage?.role === 'user' &&
    Object.keys(lastMessage).length === 2 &&
    /^<runtime-state source="runtime\.kernel">\n(?:Child Agent concurrency limit: [1-9]\d*\. Available slots: \d+\. Starting a new child Run requires a slot\.|Child Agent creation is unavailable because (?:maxSubagents must be a positive integer|the global configuration could not be read)\.)\n<\/runtime-state>$/u.test(
      lastMessage.content,
    )
      ? lastMessage
      : undefined;
  const childDeadline = isChildDeadlineMessage(lastMessage, run.id, run.deadlineAt)
    ? lastMessage
    : undefined;
  let request = {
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
  if (!fork && execution.status === 'succeeded' && !run.isActive) {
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
  // Outputs are measured only for authenticated history belonging to this same
  // captured Run/model/store. Previous routes and forked histories use the
  // conservative local allowance instead.
  const measuredOutputs = new Map<string, number>();
  if (!fork) {
    const ids = new Set(
      history
        .filter(
          (message) =>
            message.role === 'assistant' &&
            message.continuation !== undefined &&
            message.sourceIds?.length === 1,
        )
        .map((message) => message.sourceIds![0]!),
    );
    // Read only original result metadata, never provider state or additional body artifacts.
    for (const id of ids) {
      input.signal?.throwIfAborted();
      const fact = id === execution.id ? execution : await this.options.store.getExecution(id);
      if (
        fact?.kind !== 'model' ||
        fact.status !== 'succeeded' ||
        fact.definitionId !== saved.request.modelId ||
        fact.runId !== run.id ||
        fact.sessionId !== originSessionId ||
        fact.originStoreId !== originStoreId
      )
        continue;
      const output = (fact.result as { usage?: { outputTokens?: unknown } } | null)?.usage
        ?.outputTokens;
      if (typeof output === 'number' && Number.isSafeInteger(output) && output >= 0)
        measuredOutputs.set(id, output);
    }
  }
  const estimate = await projectContextObservationAsync(
    {
      request,
      baseline: this.inputTokenBaseline(execution, saved.request),
      measuredOutputs,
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
  const { projection, breakdown } = estimate;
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
    ...(modelBindingDigest ? { modelBindingDigest } : {}),
    ...(breakdown ? { breakdown } : {}),
    ...(capacity.contextWindowTokens === undefined
      ? {}
      : { contextWindowTokens: capacity.contextWindowTokens }),
    ...(capacity.usableInputTokens === undefined
      ? {}
      : { usableInputTokens: capacity.usableInputTokens }),
    ...(capacity.usableInputTokens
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

/** A terminal-only measured forecast can retain the last sent presentation
 * despite purely presentational source movement and duplicate kernel notices.
 * All durable messages (including private continuations), and all captured
 * source occurrences must otherwise be exactly identical. */
export function terminalMeasuredMessages(
  original: readonly ModelMessage[],
  current: readonly ModelMessage[],
  sourceIds: ReadonlySet<string>,
  executionId: string,
  kernelNotice?: ModelMessage,
): ModelMessage[] | undefined {
  const isSource = (m: ModelMessage) =>
    !!m.sourceIds?.length && m.sourceIds.every((id) => sourceIds.has(id));
  const isNotice = (m: ModelMessage) => !!kernelNotice && sameContextMessage(m, kernelNotice);
  const durable = (messages: readonly ModelMessage[]) =>
    messages.filter((m) => !isSource(m) && !isNotice(m));
  const before = durable(original),
    after = durable(current);
  const added = after.at(-1);
  if (
    after.length !== before.length + 1 ||
    !added ||
    added.role !== 'assistant' ||
    added.sourceIds?.length !== 1 ||
    added.sourceIds[0] !== executionId ||
    added.toolCalls?.length ||
    !before.every((m, i) => sameContextMessage(m, after[i]!))
  )
    return;
  const priorSources = original.filter(isSource);
  const remaining = current.filter(isSource);
  if (priorSources.length !== remaining.length) return;
  for (const source of priorSources) {
    const index = remaining.findIndex((m) => sameContextMessage(m, source));
    if (index < 0) return;
    remaining.splice(index, 1);
  }
  // Only duplicate removal is allowed; changed or newly added notices cannot
  // be attributed to the measured request.
  const notices = (messages: readonly ModelMessage[]) => messages.filter(isNotice).length;
  if (notices(current) > notices(original)) return;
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
