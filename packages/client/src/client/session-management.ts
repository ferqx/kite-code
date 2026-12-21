import { verifyContextCompression } from '../context';
import { ClientError, validateRequest } from '../decode';
import type {
  AnswerInteractionRequest,
  BeginSessionExportQuery,
  CompressContextRequest,
  ContextQuery,
  DeleteSessionRequest,
  FollowUpCommandRequest,
  ForkSessionRequest,
  IncludeResultRequest,
  InputListQuery,
  InteractionListQuery,
  PendingInputQueueQuery,
  RenameSessionRequest,
  ReorderPendingInputsRequest,
  ResetCompressionRequest,
  SelectContextRequest,
  SessionExportPageQuery,
  SessionExportTextQuery,
  SteerCommandRequest,
  VerifySessionExportQuery,
  WithdrawPendingInputRequest,
} from '../generated/api';
import { canonicalModelBody, digestModelBody } from '../model-input';
import {
  streamSessionExport,
  verifySessionExportCompletion,
  verifySessionExportManifest,
  verifySessionExportPage,
  verifySessionExportTextPage,
} from '../session-export';
import { parseCursorSequence } from '../sse';
import type { AgentClient } from './core';

export async function beginSessionExport(
  this: AgentClient,
  sessionId: string,
  input: BeginSessionExportQuery,
  options: { signal?: AbortSignal } = {},
) {
  const query = structuredClone(input);
  return verifySessionExportManifest(
    await this.readExport(
      sessionId,
      'manifest',
      'BeginSessionExportQuery',
      'SessionExportManifest',
      query,
      options,
    ),
    query.storeId,
    sessionId,
  );
}

export async function readSessionExportPage(
  this: AgentClient,
  sessionId: string,
  input: SessionExportPageQuery,
  options: { signal?: AbortSignal } = {},
) {
  const query = structuredClone(input);
  return verifySessionExportPage(
    await this.readExport(
      sessionId,
      'records',
      'SessionExportPageQuery',
      'SessionExportPage',
      query,
      options,
    ),
    query,
  );
}

export async function readSessionExportText(
  this: AgentClient,
  sessionId: string,
  input: SessionExportTextQuery,
  options: { signal?: AbortSignal } = {},
) {
  const query = structuredClone(input);
  return verifySessionExportTextPage(
    await this.readExport(
      sessionId,
      'text',
      'SessionExportTextQuery',
      'SessionExportTextPage',
      query,
      options,
    ),
    query,
  );
}

export async function verifySessionExport(
  this: AgentClient,
  sessionId: string,
  input: VerifySessionExportQuery,
  options: { signal?: AbortSignal } = {},
) {
  const query = structuredClone(input);
  return verifySessionExportCompletion(
    await this.readExport(
      sessionId,
      'verify',
      'VerifySessionExportQuery',
      'SessionExportCompletion',
      query,
      options,
    ),
    query.manifest,
  );
}

export function exportSession(
  this: AgentClient,
  sessionId: string,
  input: BeginSessionExportQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('session_exports');
  const query = structuredClone(input),
    generation = this.connectionGeneration,
    signal = options.signal;
  validateRequest('BeginSessionExportQuery', query);
  if (query.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  const check = () => {
    this.requireCapability('session_exports');
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  };
  return streamSessionExport(
    {
      check,
      begin: () => this.beginSessionExport(sessionId, query, { signal }),
      page: (page) =>
        this.readSessionExportPage(sessionId, { ...page, storeId: query.storeId }, { signal }),
      text: (text) =>
        this.readSessionExportText(sessionId, { ...text, storeId: query.storeId }, { signal }),
      verify: (manifest) =>
        this.verifySessionExport(sessionId, { manifest, storeId: query.storeId }, { signal }),
    },
    { signal },
  );
}

export async function getContextEstimate(
  this: AgentClient,
  sessionId: string,
  input: {
    storeId: string;
    executionId: string;
    atTurnEnd?: 'true';
    includeBreakdown?: 'true';
    includeModelBinding?: 'true';
  },
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('context');
  const query = structuredClone(input);
  validateRequest('ContextEstimateQuery', query);
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/context/estimate?${new URLSearchParams(query)}`,
    'ContextEstimate',
    options,
  );
  if (
    result.storeId !== query.storeId ||
    result.sessionId !== sessionId ||
    result.modelInputExecutionId !== query.executionId ||
    result.totalInputTokens !== result.measuredInputTokens + result.estimatedInputTokens ||
    result.cumulativeUsage.missingInputCount > result.cumulativeUsage.executionCount ||
    result.cumulativeUsage.missingOutputCount > result.cumulativeUsage.executionCount ||
    (result.lastActualInput !== undefined &&
      (query.atTurnEnd === 'true' ||
        result.source !== 'reported_baseline' ||
        result.lastActualInput.executionId !== result.baselineExecutionId ||
        result.lastActualInput.inputTokens !== result.measuredInputTokens)) ||
    (result.forecastUnavailable === true &&
      (!result.lastActualInput || result.estimatedInputTokens !== 0)) ||
    (result.source === 'reported_baseline'
      ? result.baselineExecutionId === undefined ||
        (result.baselineExecutionId !== query.executionId &&
          result.lastActualInput?.executionId !== result.baselineExecutionId)
      : result.baselineExecutionId !== undefined ||
        result.modelBindingDigest !== undefined ||
        result.measuredInputTokens !== 0)
  )
    throw new ClientError('invalid_response');
  // These independently optional display facts do not invalidate an otherwise
  // exact Core observation. Never invent a measured category or cache total.
  if (query.includeModelBinding !== 'true') delete result.modelBindingDigest;
  if (
    result.breakdown &&
    (result.forecastUnavailable ||
      query.includeBreakdown !== 'true' ||
      result.breakdown.mcpToolNames.length > result.breakdown.mcpToolCount ||
      result.breakdown.projectFileNames.length > result.breakdown.projectFileCount)
  )
    delete result.breakdown;
  if (
    result.utilization !== undefined &&
    (result.forecastUnavailable ||
      !result.usableInputTokens ||
      result.utilization !== result.totalInputTokens / result.usableInputTokens)
  )
    delete result.utilization;
  const usage = result.cumulativeUsage;
  if (
    usage.cachedInputTokens !== undefined &&
    (usage.inputTokens === undefined || usage.cachedInputTokens > usage.inputTokens)
  )
    delete usage.cachedInputTokens;
  const cache = usage.reportedCache;
  if (
    cache &&
    (cache.cachedInputTokens > cache.inputTokens ||
      cache.executionCount + cache.missingCount !== usage.executionCount ||
      usage.inputTokens === undefined ||
      cache.inputTokens > usage.inputTokens)
  )
    delete usage.reportedCache;
  return result;
}

export function getContext(
  this: AgentClient,
  sessionId: string,
  input: ContextQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('context');
  const query = structuredClone(input);
  validateRequest('ContextQuery', query);
  for (const cursor of [query.afterSeq, query.upperSeq])
    if (cursor !== undefined) parseCursorSequence(cursor);
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/context?${params}`,
    'SelectedContextPage',
    options,
  ).then((page) => verifyContextCompression(page, sessionId));
}

export function rewind(
  this: AgentClient,
  sessionId: string,
  input: SelectContextRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/context/select`,
    'SelectContextRequest',
    'SelectContextResponse',
    input,
    options.signal,
  );
}

export function compressContext(
  this: AgentClient,
  sessionId: string,
  input: CompressContextRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.maintainContext('compress', sessionId, input, options.signal);
}

export function resetCompressionContext(
  this: AgentClient,
  sessionId: string,
  input: ResetCompressionRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.maintainContext('reset', sessionId, input, options.signal);
}

export async function maintainContext(
  this: AgentClient,
  operation: 'compress' | 'reset',
  sessionId: string,
  input: CompressContextRequest | ResetCompressionRequest,
  signal?: AbortSignal,
) {
  this.requireCapability('context');
  this.requireCapability('commands');
  const intent = structuredClone(input);
  const shape = operation === 'compress' ? 'CompressContextRequest' : 'ResetCompressionRequest';
  validateRequest(shape, intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/context/${operation === 'compress' ? 'compress' : 'compression/reset'}`,
    shape,
    'Command',
    intent,
    signal,
  ).catch((error: unknown) => {
    if (error instanceof ClientError && error.code === 'invalid_response')
      throw new ClientError(
        'network_outcome_unknown',
        'Query the original Context command identity.',
      );
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.id !== intent.commandId ||
    result.sessionId !== sessionId ||
    result.originStoreId !== intent.expectedStoreId ||
    result.kind !== (operation === 'compress' ? 'context.compress' : 'context.compression.reset')
  )
    throw new ClientError(
      'network_outcome_unknown',
      'The original Context receipt did not verify.',
    );
  return result;
}

export async function forkSession(
  this: AgentClient,
  sourceSessionId: string,
  input: ForkSessionRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('context');
  this.requireCapability('sessions');
  const intent = structuredClone(input);
  validateRequest('ForkSessionRequest', intent);
  let expectedUpperSeq = intent.boundary === null ? '0' : undefined;
  if (intent.boundary) {
    const seq = parseCursorSequence(intent.boundary.seq);
    if (intent.boundary.before && seq === 0n) throw new ClientError('invalid_context_cursor');
    expectedUpperSeq = String(intent.boundary.before ? seq - 1n : seq);
  }
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(sourceSessionId)}/fork`,
    'ForkSessionRequest',
    'ForkSessionResponse',
    intent,
    options.signal,
  ).catch((error: unknown) => {
    if (error instanceof ClientError && error.code === 'invalid_response')
      throw new ClientError('network_outcome_unknown', 'Query the original fork command identity.');
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const receipt = result.command.receipt;
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    Array.isArray(receipt) ||
    result.command.id !== intent.commandId ||
    result.command.originStoreId !== intent.expectedStoreId ||
    result.command.sessionId !== intent.newSessionId ||
    result.command.kind !== 'session.create' ||
    result.command.status !== 'applied' ||
    result.session.id !== intent.newSessionId ||
    result.session.title !== intent.title ||
    result.session.rootSessionId !== intent.newSessionId ||
    result.session.parentSessionId !== null ||
    result.session.deletedAt !== null ||
    result.selection.sessionId !== intent.newSessionId ||
    result.selection.id !== result.session.contextSelectionId ||
    result.selection.previousSelectionId !== null ||
    receipt.sessionId !== intent.newSessionId ||
    receipt.selectionId !== result.selection.id ||
    receipt.sourceSessionId !== sourceSessionId ||
    receipt.sourceSelectionId !== intent.expectedContextSelectionId ||
    receipt.sourceUpperSeq !== result.selection.boundarySeq ||
    (expectedUpperSeq !== undefined && receipt.sourceUpperSeq !== expectedUpperSeq) ||
    receipt.omittedExtensionState !== result.omittedExtensionState ||
    canonicalModelBody(receipt.namespaceReport ?? null) !==
      canonicalModelBody(result.namespaceReport ?? null)
  )
    throw new ClientError('network_outcome_unknown', 'The original fork receipt did not verify.');
  let invalidBoundary: boolean;
  try {
    invalidBoundary =
      parseCursorSequence(result.session.nextSeq) <
      parseCursorSequence(result.selection.boundarySeq);
  } catch {
    invalidBoundary = true;
  }
  if (invalidBoundary)
    throw new ClientError('network_outcome_unknown', 'The original fork boundary did not verify.');
  return result;
}

export function renameSession(
  this: AgentClient,
  sessionId: string,
  input: RenameSessionRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.manageSession('rename', sessionId, input, options.signal);
}

export function deleteSession(
  this: AgentClient,
  sessionId: string,
  input: DeleteSessionRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.manageSession('delete', sessionId, input, options.signal);
}

export async function manageSession(
  this: AgentClient,
  operation: 'rename' | 'delete',
  sessionId: string,
  input: RenameSessionRequest | DeleteSessionRequest,
  signal?: AbortSignal,
) {
  this.requireCapability('sessions');
  const intent = structuredClone(input);
  const shape = operation === 'rename' ? 'RenameSessionRequest' : 'DeleteSessionRequest';
  validateRequest(shape, intent);
  const expectedRevision = parseCursorSequence(intent.ifRevision);
  if (operation === 'rename' && !(intent as RenameSessionRequest).title.trim())
    throw new ClientError('invalid_request');
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/${operation}`,
    shape,
    'SessionMutationResponse',
    intent,
    signal,
  ).catch((error: unknown) => {
    if (error instanceof ClientError && error.code === 'invalid_response')
      throw new ClientError(
        'network_outcome_unknown',
        'Query the original Session command identity.',
      );
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const receipt = result.command.receipt;
  try {
    parseCursorSequence(result.session.controlRevision);
    parseCursorSequence(result.session.nextSeq);
  } catch {
    throw new ClientError(
      'network_outcome_unknown',
      'The original Session revision did not verify.',
    );
  }
  const saved =
    receipt && typeof receipt === 'object' && !Array.isArray(receipt) ? receipt.session : undefined;
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    Array.isArray(receipt) ||
    !saved ||
    typeof saved !== 'object' ||
    Array.isArray(saved) ||
    result.command.id !== intent.commandId ||
    result.command.originStoreId !== intent.expectedStoreId ||
    result.command.sessionId !== sessionId ||
    result.command.kind !== `session.${operation}` ||
    result.command.status !== 'applied' ||
    result.session.id !== sessionId ||
    result.session.rootSessionId !== sessionId ||
    result.session.parentSessionId !== null ||
    result.session.controlRevision !== String(expectedRevision + 1n) ||
    receipt.outcome !== (operation === 'rename' ? 'renamed' : 'delete_requested') ||
    (
      [
        'id',
        'workspaceId',
        'parentSessionId',
        'rootSessionId',
        'title',
        'controlRevision',
        'contextSelectionId',
        'nextSeq',
        'deletedAt',
      ] as const
    ).some((key) => !(key in saved) || saved[key] !== result.session[key]) ||
    (operation === 'rename'
      ? result.session.title !== (intent as RenameSessionRequest).title ||
        result.session.deletedAt !== null
      : receipt.stopConfirmed !== false ||
        result.session.deletedAt === null ||
        result.session.deletedAt <= 0)
  )
    throw new ClientError(
      'network_outcome_unknown',
      'The original Session receipt did not verify.',
    );
  return result;
}

export function includeResult(
  this: AgentClient,
  sessionId: string,
  executionId: string,
  input: IncludeResultRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/results/${encodeURIComponent(executionId)}/include`,
    'IncludeResultRequest',
    'IncludeResultResponse',
    input,
    options.signal,
  );
}

export function steer(
  this: AgentClient,
  sessionId: string,
  input: SteerCommandRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('commands');
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'SteerCommandRequest',
    'Command',
    input,
    options.signal,
  );
}

export function followUp(
  this: AgentClient,
  sessionId: string,
  input: FollowUpCommandRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('commands');
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'FollowUpCommandRequest',
    'Command',
    input,
    options.signal,
  );
}

export function listPendingInputs(
  this: AgentClient,
  sessionId: string,
  input: InputListQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('inputs');
  const query = structuredClone(input);
  validateRequest('InputListQuery', query);
  if (query.afterSeq !== undefined) parseCursorSequence(query.afterSeq);
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/inputs?${params}`,
    'PendingInputPage',
    options,
  );
}

export function getPendingInputQueue(
  this: AgentClient,
  sessionId: string,
  input: PendingInputQueueQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('pending_input_queue');
  const query = structuredClone(input);
  validateRequest('PendingInputQueueQuery', query);
  if (query.afterOrder !== undefined) parseCursorSequence(query.afterOrder);
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/input-queue?${params}`,
    'PendingInputQueue',
    options,
  ).then((page) => {
    parseCursorSequence(page.snapshotCursor);
    let previous = query.afterOrder === undefined ? -1n : BigInt(query.afterOrder);
    if (
      page.commands.length !== page.orders.length ||
      (query.expectedRevision !== undefined && page.revision !== query.expectedRevision)
    )
      throw new ClientError('invalid_response');
    for (let i = 0; i < page.orders.length; i++) {
      const order = page.orders[i]!;
      parseCursorSequence(order);
      if (
        BigInt(order) <= previous ||
        page.commands[i]!.sessionId !== sessionId ||
        page.commands[i]!.originStoreId !== query.storeId
      )
        throw new ClientError('invalid_response');
      previous = BigInt(order);
    }
    if (
      page.nextAfterOrder !== null &&
      (!page.orders.length || page.nextAfterOrder !== page.orders.at(-1))
    )
      throw new ClientError('invalid_response');
    return page;
  });
}

export function withdrawPendingInput(
  this: AgentClient,
  sessionId: string,
  input: WithdrawPendingInputRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutatePendingInputQueue(sessionId, input, options.signal);
}

export function reorderPendingInputs(
  this: AgentClient,
  sessionId: string,
  input: ReorderPendingInputsRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutatePendingInputQueue(sessionId, input, options.signal);
}

export function mutatePendingInputQueue(
  this: AgentClient,
  sessionId: string,
  input: WithdrawPendingInputRequest | ReorderPendingInputsRequest,
  signal?: AbortSignal,
) {
  const intent = structuredClone(input);
  const operation = intent.kind === 'input.withdraw' ? 'withdraw' : 'reorder';
  const { expectedStoreId, commandId, ...request } = intent;
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/input-queue/${operation}`,
    operation === 'withdraw' ? 'WithdrawPendingInputRequest' : 'ReorderPendingInputsRequest',
    'Command',
    intent,
    signal,
  )
    .catch((error: unknown) => {
      if (error instanceof ClientError && error.code === 'invalid_response')
        throw new ClientError(
          'network_outcome_unknown',
          'Query the original queue Command identity.',
        );
      throw error;
    })
    .then(async (command) => {
      if (
        command.id !== commandId ||
        command.sessionId !== sessionId ||
        command.originStoreId !== expectedStoreId ||
        command.kind !== intent.kind ||
        command.status !== 'applied' ||
        command.requestDigest !==
          (await digestModelBody(new TextEncoder().encode(canonicalModelBody(request))))
      )
        throw new ClientError(
          'network_outcome_unknown',
          'The original queue Command receipt did not verify.',
        );
      return command;
    });
}

export function listInteractions(
  this: AgentClient,
  sessionId: string,
  input: InteractionListQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('interactions');
  const query = structuredClone(input);
  validateRequest('InteractionListQuery', query);
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/interactions?${params}`,
    'InteractionPage',
    options,
  );
}

export function getInteraction(
  this: AgentClient,
  sessionId: string,
  interactionId: string,
  input: Pick<InteractionListQuery, 'storeId' | 'origin'>,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('interactions');
  validateRequest('InteractionListQuery', input);
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}?${new URLSearchParams(Object.entries(input).map(([key, value]) => [key, String(value)]))}`,
    'Interaction',
    options,
  );
}

export function answerInteraction(
  this: AgentClient,
  presentationSessionId: string,
  interactionId: string,
  input: AnswerInteractionRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(presentationSessionId)}/interactions/${encodeURIComponent(interactionId)}/answer`,
    'AnswerInteractionRequest',
    'Command',
    input,
    options.signal,
  );
}

export function getCommand(
  this: AgentClient,
  commandId: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('commands');
  return this.fetchJSON(`/v1/commands/${encodeURIComponent(commandId)}`, 'Command', options);
}

export function getRun(this: AgentClient, runId: string, options: { signal?: AbortSignal } = {}) {
  this.requireCapability('commands');
  return this.fetchJSON(`/v1/runs/${encodeURIComponent(runId)}`, 'Run', options);
}

export function getExecution(
  this: AgentClient,
  executionId: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireConnection();
  return this.fetchJSON(`/v1/executions/${encodeURIComponent(executionId)}`, 'Execution', options);
}
