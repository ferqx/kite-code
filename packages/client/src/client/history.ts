import {
  evidenceCloseRequestSchema,
  evidenceOpenSchema,
  evidenceReadRequestSchema,
  type TrajectoryEvidenceCloseRequest,
  type TrajectoryEvidenceOpen,
  type TrajectoryEvidenceReadRequest,
  type TrajectoryReadRequest,
  type TrajectoryScope,
  trajectoryReadRequestSchema,
  trajectoryScopeSchema,
  verifyTrajectoryPage,
} from '@kite-ai/trajectory';
import { ClientError, validateRequest } from '../decode';
import { validateMessageChangesQuery, verifyMessageChangesPage } from '../message-changes';
import { verifyModelInputPage } from '../model-input';
import {
  validateSessionLogBounds,
  validateSessionLogTarget,
  verifySessionLogPage,
} from '../session-logs';
import { parseCursorSequence } from '../sse';
import { verifyTrajectorySnapshot } from '../trajectory';
import type { AgentClient } from './core';

export async function openTrajectory(
  this: AgentClient,
  scope: TrajectoryScope,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('trajectory');
  const input = trajectoryScopeSchema.parse(scope);
  if (input.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const value = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.sessionId)}/trajectory/open`,
    'TrajectorySnapshot',
    { ...options, method: 'POST', body: input },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return verifyTrajectorySnapshot(value, input);
}

export async function readTrajectoryEvents(
  this: AgentClient,
  request: TrajectoryReadRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('trajectory');
  const input = trajectoryReadRequestSchema.parse(request);
  if (input.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const value = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.sessionId)}/trajectory/events`,
    'TrajectoryPage',
    { ...options, method: 'POST', body: input },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return verifyTrajectoryPage(value, input);
}

export async function openTrajectoryEvidence(
  this: AgentClient,
  request: TrajectoryEvidenceOpen,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('trajectory_evidence');
  const input = evidenceOpenSchema.parse(request);
  if (input.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const value = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.sessionId)}/trajectory/evidence/open`,
    'TrajectoryEvidenceDescriptor',
    { ...options, method: 'POST', body: input },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    value.eventId !== input.eventId ||
    value.evidenceId !== input.evidenceId ||
    value.contentVersion !== input.contentVersion
  )
    throw new ClientError('trajectory_evidence_identity_mismatch');
  return value;
}

export async function readTrajectoryEvidenceChunk(
  this: AgentClient,
  request: TrajectoryEvidenceReadRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('trajectory_evidence');
  const input = evidenceReadRequestSchema.parse(request);
  if (input.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const value = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.sessionId)}/trajectory/evidence/read`,
    'TrajectoryEvidenceChunk',
    { ...options, method: 'POST', body: input },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (value.readId !== input.readId || value.offset !== input.offset)
    throw new ClientError('trajectory_evidence_identity_mismatch');
  return value;
}

export async function closeTrajectoryEvidence(
  this: AgentClient,
  request: TrajectoryEvidenceCloseRequest,
) {
  this.requireCapability('trajectory_evidence');
  const input = evidenceCloseRequestSchema.parse(request);
  if (input.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.sessionId)}/trajectory/evidence/close`,
    'TrajectoryEvidenceClosed',
    { method: 'POST', body: input },
  );
}

export function listSessionLogs(
  this: AgentClient,
  sessionId: string,
  options: {
    expectedStoreId?: string;
    afterCursor: string;
    upperCursor?: string;
    limit?: number;
    signal?: AbortSignal;
  },
) {
  this.requireCapability('session_logs');
  validateSessionLogTarget(sessionId);
  const { signal, expectedStoreId = this.lastServer!.storeId!, ...pagination } = options;
  const query = { storeId: expectedStoreId, ...pagination };
  validateRequest('SessionLogQuery', query);
  validateSessionLogBounds(pagination);
  if (expectedStoreId !== this.lastServer!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/logs?${new URLSearchParams(
      Object.entries(query)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, String(value)]),
    )}`,
    'SessionLogPage',
    { signal },
  ).then((page) => {
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    return verifySessionLogPage(page, { storeId: expectedStoreId, sessionId }, pagination);
  });
}

export function listModelInputs(
  this: AgentClient,
  sessionId: string,
  options: {
    expectedStoreId?: string;
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
    signal?: AbortSignal;
  } = {},
) {
  this.requireCapability('model_inputs');
  const { signal, expectedStoreId = this.lastServer!.storeId!, ...pagination } = options;
  const query = { storeId: expectedStoreId, ...pagination };
  validateRequest('ModelInputQuery', query);
  if (
    query.upperSeq !== undefined &&
    parseCursorSequence(query.afterSeq ?? '0') > parseCursorSequence(query.upperSeq)
  )
    throw new ClientError('invalid_page_bounds');
  const generation = this.connectionGeneration;
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/model-inputs?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))}`,
    'ModelInputPage',
    { signal },
  ).then((page) => {
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    return verifyModelInputPage(page, { storeId: expectedStoreId, sessionId }, pagination);
  });
}

export async function getModelInput(
  this: AgentClient,
  sessionId: string,
  executionId: string,
  options: { expectedStoreId?: string; signal?: AbortSignal } = {},
) {
  this.requireCapability('model_inputs');
  const storeId = options.expectedStoreId ?? this.lastServer!.storeId!;
  validateRequest('ModelInputQuery', { storeId });
  const generation = this.connectionGeneration;
  const snapshot = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/executions/${encodeURIComponent(executionId)}/model-input?${new URLSearchParams({ storeId })}`,
    'ModelInputSnapshot',
    { signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    snapshot.storeId !== storeId ||
    snapshot.sessionId !== sessionId ||
    snapshot.executionId !== executionId
  )
    throw new ClientError('model_input_identity_mismatch');
  return snapshot;
}

export async function getWebSearchEvidence(
  this: AgentClient,
  executionId: string,
  options: { storeId: string; sessionId: string; signal?: AbortSignal },
) {
  const { signal, sessionId, ...query } = options;
  this.requireCapability('web_search_evidence');
  validateRequest('HostMutationQuery', query);
  if (
    [sessionId, executionId].some(
      (id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id),
    )
  )
    throw new ClientError('invalid_request');
  if (query.storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const evidence = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/executions/${encodeURIComponent(executionId)}/web-search-evidence?${new URLSearchParams(query)}`,
    'WebSearchEvidence',
    { signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    evidence.storeId !== query.storeId ||
    evidence.sessionId !== sessionId ||
    evidence.executionId !== executionId
  )
    throw new ClientError('web_search_evidence_identity_mismatch');
  if (
    evidence.revision < evidence.blocks.length ||
    (evidence.revision === 0) !== (evidence.blocks.length === 0) ||
    new Set(evidence.blocks.map((block) => block.callId)).size !== evidence.blocks.length
  )
    throw new ClientError('invalid_response');
  for (const block of evidence.blocks) {
    for (const link of [...block.sources, ...block.citations]) {
      const url = URL.parse(link.url);
      if (
        !url?.hostname ||
        url.username ||
        url.password ||
        /[\\\s]/u.test(link.url) ||
        [...link.url].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
      )
        throw new ClientError('invalid_response');
    }
    for (const { anchor } of block.citations) {
      if (
        anchor &&
        (anchor.executionId !== executionId ||
          anchor.startUtf16 >= anchor.endUtf16 ||
          anchor.endUtf16 > anchor.blockLengthUtf16 ||
          !Number.isSafeInteger((anchor.blockStartUtf16 ?? 0) + anchor.blockLengthUtf16))
      )
        throw new ClientError('invalid_response');
    }
  }
  return evidence;
}

export async function getModelOutput(
  this: AgentClient,
  sessionId: string,
  executionId: string,
  options: { expectedStoreId?: string; signal?: AbortSignal } = {},
) {
  this.requireCapability('model_outputs');
  const storeId = options.expectedStoreId ?? this.lastServer!.storeId!;
  validateRequest('ModelOutputQuery', { storeId });
  const generation = this.connectionGeneration;
  const snapshot = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/executions/${encodeURIComponent(executionId)}/model-output?${new URLSearchParams({ storeId })}`,
    'ModelOutputSnapshot',
    { signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    snapshot.storeId !== storeId ||
    snapshot.sessionId !== sessionId ||
    snapshot.executionId !== executionId
  )
    throw new ClientError('model_output_identity_mismatch');
  return snapshot;
}

export function listExecutionOutput(
  this: AgentClient,
  executionId: string,
  options: { afterSeq?: string; upperSeq?: string; limit?: number; signal?: AbortSignal } = {},
) {
  this.requireConnection();
  const query = new URLSearchParams();
  const after = parseCursorSequence(options.afterSeq ?? '0');
  if (options.afterSeq !== undefined) query.set('afterSeq', options.afterSeq);
  if (options.upperSeq !== undefined) {
    if (parseCursorSequence(options.upperSeq) < after) throw new ClientError('invalid_page_bounds');
    query.set('upperSeq', options.upperSeq);
  }
  if (options.limit !== undefined) {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 200)
      throw new ClientError('invalid_page_limit');
    query.set('limit', String(options.limit));
  }
  return this.fetchJSON(
    `/v1/executions/${encodeURIComponent(executionId)}/output?${query}`,
    'ExecutionOutputPage',
    { signal: options.signal },
  );
}

export function listMessages(
  this: AgentClient,
  sessionId: string,
  options: {
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
    signal?: AbortSignal;
    newestFirst?: boolean;
    previews?: boolean;
  } = {},
) {
  this.requireCapability('history');
  const query = new URLSearchParams();
  if (options.newestFirst) {
    this.requireCapability('session_state');
    query.set('direction', 'older');
  }
  if (options.previews) query.set('previews', 'true');
  if (options.afterSeq !== undefined) {
    parseCursorSequence(options.afterSeq);
    query.set('afterSeq', options.afterSeq);
  }
  if (options.upperSeq !== undefined) {
    parseCursorSequence(options.upperSeq);
    query.set('upperSeq', options.upperSeq);
  }
  if (options.limit !== undefined) {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 200)
      throw new ClientError('invalid_page_limit');
    query.set('limit', String(options.limit));
  }
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/messages?${query}`,
    'MessageList',
    { signal: options.signal },
  );
}

export function readMessageText(
  this: AgentClient,
  sessionId: string,
  messageId: string,
  input: import('../generated/api').MessageTextQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('session_state');
  validateRequest('MessageTextQuery', input);
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/text?${new URLSearchParams(input)}`,
    'MessageTextChunk',
    options,
  );
}

export function listSessionHistoryEntries(
  this: AgentClient,
  sessionId: string,
  input: import('../generated/api').SessionHistoryEntriesQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('session_state');
  validateRequest('SessionHistoryEntriesQuery', input);
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/history-entries?${new URLSearchParams(input)}`,
    'SessionHistoryEntries',
    options,
  );
}

export async function readConversationWindow(
  this: AgentClient,
  sessionId: string,
  input: import('../generated/api').ConversationWindowQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('conversation_window');
  const generation = this.connectionGeneration;
  const query = structuredClone(input);
  validateRequest('ConversationWindowQuery', query);
  if (query.anchor) this.requireCapability('conversation_window_anchor');
  if (query.beforeSeq !== undefined && (query.upperSeq === undefined || query.anchor !== undefined))
    throw new ClientError('conversation_window_changed');
  if (this.lastServer?.storeId !== query.storeId) throw new ClientError('store_identity_mismatch');
  const params = new URLSearchParams(
    Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/conversation-window?${params}`,
    'ConversationWindow',
    {
      ...options,
      ...(query.childDispatchId && query.parentSessionId ? { committedChild: true } : {}),
    },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    page.storeId !== query.storeId ||
    page.session.id !== sessionId ||
    page.session.deletedAt !== null ||
    page.session.contextSelectionId !== query.contextSelectionId ||
    page.session.parentSessionId !== (query.parentSessionId ?? null) ||
    page.highWaterSeq !== (query.upperSeq ?? page.session.nextSeq) ||
    BigInt(page.highWaterSeq) > BigInt(page.session.nextSeq) ||
    (!query.anchor && page.messages.length > (query.limit ?? 48)) ||
    (page.nextBeforeSeq !== null && page.nextBeforeSeq !== page.messages[0]?.seq)
  )
    throw new ClientError('conversation_window_changed');
  const messages = new Map<string, (typeof page.messages)[number]>();
  let last = 0n;
  for (const message of page.messages) {
    const seq = BigInt(message.seq);
    if (
      messages.has(message.id) ||
      message.sessionId !== sessionId ||
      seq <= last ||
      seq > BigInt(page.highWaterSeq) ||
      (query.beforeSeq !== undefined && seq >= BigInt(query.beforeSeq))
    )
      throw new ClientError('conversation_window_changed');
    last = seq;
    messages.set(message.id, message);
  }
  if (page.openingInputs?.length) {
    if (query.beforeSeq !== undefined || page.nextBeforeSeq === null)
      throw new ClientError('conversation_window_changed');
    type WindowMessage = (typeof page.messages)[number];
    const runKey = ({ runId, originMessage }: WindowMessage) => {
      const originalRun = originMessage ? originMessage.runId : runId;
      return (
        originalRun &&
        JSON.stringify([
          originMessage?.storeId ?? page.storeId,
          originMessage?.sessionId ?? sessionId,
          originalRun,
        ])
      );
    };
    const represented = new Set(page.messages.map(runKey));
    const openingRuns = new Set<string>();
    let previous = 0n;
    for (const input of page.openingInputs) {
      const seq = BigInt(input.seq);
      const run = runKey(input);
      if (
        input.sessionId !== sessionId ||
        input.role !== 'user' ||
        input.status !== 'complete' ||
        input.agentMessage ||
        input.agentResult ||
        input.contentFormat === 'unsupported' ||
        (input.inputKind && input.inputKind !== 'input.follow_up') ||
        messages.has(input.id) ||
        seq <= previous ||
        seq >= BigInt(page.nextBeforeSeq) ||
        !run ||
        !represented.has(run) ||
        openingRuns.has(run)
      )
        throw new ClientError('conversation_window_changed');
      openingRuns.add(run);
      previous = seq;
    }
  }
  const toolMessages = new Set<string>();
  const reviewSources = new Map<string, string>();
  const runSources = new Map(
    page.messages.flatMap((message) =>
      message.runId ? [[message.runId, [page.storeId, sessionId]] as const] : [],
    ),
  );
  for (const { messageId, execution } of page.tools) {
    const message = messages.get(messageId);
    const origin = message?.originMessage;
    const storeId = origin?.storeId ?? page.storeId;
    const sourceSession = origin?.sessionId ?? sessionId;
    if (
      toolMessages.has(messageId) ||
      message?.role !== 'tool' ||
      message.status !== 'complete' ||
      message.sourceIds?.length !== 1 ||
      execution.kind !== 'tool' ||
      execution.id !== message.sourceIds[0] ||
      execution.originStoreId !== storeId ||
      execution.sessionId !== sourceSession ||
      execution.runId !== (origin ? origin.runId : message.runId)
    )
      throw new ClientError('conversation_window_changed');
    toolMessages.add(messageId);
    if (execution.runId) runSources.set(execution.runId, [storeId, sourceSession]);
    if (
      !origin &&
      execution.runId &&
      execution.definitionId === 'planning.review' &&
      execution.definitionVersion === '1'
    )
      reviewSources.set(execution.id, execution.runId);
  }
  for (const run of page.runs) {
    const source = runSources.get(run.id);
    if (!source || source[0] !== run.originStoreId || source[1] !== run.sessionId)
      throw new ClientError('conversation_window_changed');
    runSources.delete(run.id);
  }
  const localRuns = new Set(
    page.runs.filter(({ sessionId: owner }) => owner === sessionId).map(({ id }) => id),
  );
  for (const model of page.models)
    if (
      model.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.originStoreId !== page.storeId ||
      model.sessionId !== sessionId ||
      !model.runId ||
      !localRuns.has(model.runId)
    )
      throw new ClientError('conversation_window_changed');
  for (const review of page.reviews)
    if (
      review.kind !== 'plan_review' ||
      review.definitionId !== 'planning.review' ||
      review.definitionVersion !== '1' ||
      review.originStoreId !== page.storeId ||
      review.sessionId !== sessionId ||
      review.state === 'pending' ||
      !review.runId ||
      reviewSources.get(review.executionId) !== review.runId
    )
      throw new ClientError('conversation_window_changed');
  const sources = new Set<string>();
  for (const output of page.outputs ?? []) {
    const key = JSON.stringify([output.sessionId, output.runId]);
    if (
      !localRuns.has(output.turnRunId) ||
      sources.has(key) ||
      (output.sessionId === sessionId
        ? output.child !== undefined || output.runId !== output.turnRunId
        : output.child === undefined || query.parentSessionId !== undefined) ||
      output.items.some(
        (file) =>
          file.storeId !== page.storeId ||
          file.sessionId !== output.sessionId ||
          file.ownerRunId !== output.runId,
      )
    ) {
      delete page.outputs;
      break;
    }
    sources.add(key);
  }
  return page;
}

export async function listMessageChanges(
  this: AgentClient,
  sessionId: string,
  input: import('../generated/api').MessageChangesQuery,
  options: { signal?: AbortSignal; committedChild?: true } = {},
) {
  this.requireCapability('message_changes');
  const generation = this.connectionGeneration,
    frozen = structuredClone(input);
  validateMessageChangesQuery(frozen);
  if (this.serverInfo?.storeId !== frozen.storeId) throw new ClientError('store_identity_mismatch');
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/message-changes?${query}`,
    'MessageChangesPage',
    options,
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return verifyMessageChangesPage(sessionId, frozen, page);
}
