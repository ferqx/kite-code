import { ClientError, decodeResponse, validateQueryInput, validateRequest } from '../decode';
import { collectDirectory, collectSnapshotDirectory, validateDirectoryPage } from '../directory';
import {
  validateFileCheckpointTarget,
  verifyFileCheckpointDetail,
  verifyFileCheckpointObservation,
  verifyFileCheckpointPage,
  verifyFileCheckpointRecoveryBoundary,
  verifyFileRestoreStatus,
} from '../file-checkpoints';
import type { ExtensionCommandRequest, Interaction } from '../generated/api';
import { interactionAttachment } from '../interaction-attachment';
import { parseCursorSequence } from '../sse';
import type { AgentClient } from './core';

export async function listBackgroundExecutions(
  this: AgentClient,
  input: import('../generated/api').BackgroundExecutionQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('sessions');
  const generation = this.connectionGeneration,
    frozen = structuredClone(input);
  validateRequest('BackgroundExecutionQuery', frozen);
  if (this.serverInfo?.storeId !== frozen.storeId)
    throw new ClientError('directory_identity_conflict');
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/background-executions?${query}`,
    'BackgroundExecutionPage',
    options,
  );
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  validateDirectoryPage(page, frozen.storeId, frozen, 'scanned');
  if (frozen.snapshotCursor !== undefined && frozen.snapshotCursor !== page.snapshotCursor)
    throw new ClientError('directory_identity_conflict');
  const seen = new Set<string>();
  for (const item of page.items) {
    const { execution: e, session: s, rootSession: r, run, childRun, childSession: child } = item;
    if (
      seen.has(e.id) ||
      (item.sourceTool &&
        (item.sourceTool.id !== e.parentExecutionId || item.sourceTool.id === e.id)) ||
      e.sessionId !== s.id ||
      e.rootSessionId !== r.id ||
      s.rootSessionId !== r.id ||
      r.rootSessionId !== r.id ||
      r.parentSessionId !== null ||
      r.deletedAt !== null ||
      s.workspaceId !== r.workspaceId ||
      (frozen.workspaceId !== undefined && r.workspaceId !== frozen.workspaceId) ||
      (frozen.rootSessionId !== undefined && r.id !== frozen.rootSessionId) ||
      (frozen.executionId !== undefined && e.id !== frozen.executionId) ||
      (e.runId !== null && run?.id !== e.runId) ||
      (run &&
        (run.sessionId !== s.id ||
          run.originStoreId !== e.originStoreId ||
          run.rootWorkCommandId !== e.rootWorkCommandId ||
          run.rootWorkSeq !== e.rootWorkSeq)) ||
      (e.childSessionId === null
        ? child !== null || childRun !== null
        : child?.id !== e.childSessionId) ||
      (child &&
        (child.parentSessionId !== s.id ||
          child.rootSessionId !== r.id ||
          child.workspaceId !== s.workspaceId)) ||
      (childRun &&
        (childRun.sessionId !== child?.id ||
          childRun.originCommandId !== `child-start-${e.id}` ||
          childRun.originStoreId !== e.originStoreId ||
          childRun.rootWorkCommandId !== e.rootWorkCommandId ||
          childRun.rootWorkSeq !== e.rootWorkSeq))
    )
      throw new ClientError('directory_identity_conflict');
    seen.add(e.id);
  }
  return page;
}

export async function listAllBackgroundExecutions(
  this: AgentClient,
  options: {
    workspaceId?: string;
    rootSessionId?: string;
    includeSourceTool?: boolean;
    projection?: 'children' | 'environment';
    signal?: AbortSignal;
  } = {},
) {
  this.requireCapability('sessions');
  const storeId = this.serverInfo!.storeId!,
    generation = this.connectionGeneration;
  const workspaceId = options.workspaceId,
    rootSessionId = options.rootSessionId,
    signal = options.signal;
  const read = (projection: typeof options.projection) =>
    collectSnapshotDirectory(
      (page) => {
        if (generation !== this.connectionGeneration || this.serverInfo?.storeId !== storeId)
          throw new ClientError('connection_superseded');
        return this.listBackgroundExecutions(
          {
            storeId,
            workspaceId,
            rootSessionId,
            includeSourceTool: options.includeSourceTool,
            projection,
            ...page,
          },
          { signal },
        );
      },
      signal,
      (item) => item.execution.id,
      25,
    );
  try {
    return await read(options.projection);
  } catch (error) {
    // Older paired Services reject the optional projection. The existing
    // scoped directory still supplies the same verified child/Shell facts.
    if (!options.projection || !(error instanceof ClientError) || error.code !== 'invalid_request')
      throw error;
    return read(undefined);
  }
}

export async function listWorkspaceDirectory(
  this: AgentClient,
  input: import('../generated/api').WorkspaceDirectoryQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireConnection();
  const generation = this.connectionGeneration;
  const frozen = structuredClone(input);
  validateRequest('WorkspaceDirectoryQuery', frozen);
  if (
    frozen.upperSeq !== undefined &&
    parseCursorSequence(frozen.afterSeq ?? '0') > parseCursorSequence(frozen.upperSeq)
  )
    throw new ClientError('invalid_cursor');
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/workspace-directory?${query}`,
    'WorkspaceDirectoryPage',
    options,
  );
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (this.serverInfo?.storeId !== frozen.storeId)
    throw new ClientError('directory_identity_conflict');
  return validateDirectoryPage(page, frozen.storeId, frozen);
}

export async function listSessionDirectory(
  this: AgentClient,
  input: import('../generated/api').SessionDirectoryQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('sessions');
  const generation = this.connectionGeneration;
  const frozen = structuredClone(input);
  validateRequest('SessionDirectoryQuery', frozen);
  if (frozen.snapshotCursor !== undefined) this.requireCapability('session_directory_activity');
  if (
    frozen.upperSeq !== undefined &&
    parseCursorSequence(frozen.afterSeq ?? '0') > parseCursorSequence(frozen.upperSeq)
  )
    throw new ClientError('invalid_cursor');
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/session-directory?${query}`,
    'SessionDirectoryPage',
    options,
  );
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const requestedIds = frozen.sessionIds ? new Set(frozen.sessionIds.split(',')) : undefined;
  if (
    this.serverInfo?.storeId !== frozen.storeId ||
    page.items.some(
      (item) =>
        (requestedIds !== undefined && !requestedIds.has(item.session.id)) ||
        item.session.parentSessionId !== null ||
        (frozen.workspaceId !== undefined && item.session.workspaceId !== frozen.workspaceId),
    )
  )
    throw new ClientError('directory_identity_conflict');
  if (
    this.serverInfo!.capabilities.includes('session_directory_activity') &&
    page.items.some((item) => !item.activity)
  )
    throw new ClientError('directory_activity_unavailable');
  return validateDirectoryPage(page, frozen.storeId, frozen);
}

export async function listAllWorkspaces(this: AgentClient, options: { signal?: AbortSignal } = {}) {
  this.requireConnection();
  const storeId = this.serverInfo!.storeId!,
    generation = this.connectionGeneration;
  const result = await collectDirectory(
    (page) => {
      if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
      return this.listWorkspaceDirectory({ storeId, ...page }, options);
    },
    options.signal,
    (item) => item.workspace.id,
  );
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result.map((item) => item.workspace);
}

export async function listAllSessionDirectory(
  this: AgentClient,
  options: {
    workspaceId?: string;
    signal?: AbortSignal;
    onSnapshot?: (cursor: string) => void;
  } = {},
) {
  this.requireCapability('session_directory_activity');
  const storeId = this.serverInfo!.storeId!,
    workspaceId = options.workspaceId,
    generation = this.connectionGeneration;
  let snapshotCursor: string | undefined;
  const result = await collectSnapshotDirectory(
    (page) => {
      if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
      return this.listSessionDirectory({ storeId, workspaceId, ...page }, options);
    },
    options.signal,
    (item) => item.session.id,
    0,
    (cursor) => {
      snapshotCursor = cursor;
    },
  );
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (snapshotCursor !== undefined) options.onSnapshot?.(snapshotCursor);
  return result;
}

export async function listAllSessions(
  this: AgentClient,
  options: { workspaceId?: string; signal?: AbortSignal } = {},
) {
  this.requireCapability('sessions');
  const storeId = this.serverInfo!.storeId!,
    workspaceId = options.workspaceId,
    generation = this.connectionGeneration;
  const result = await collectDirectory(
    (page) => {
      if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
      return this.listSessionDirectory({ storeId, workspaceId, ...page }, options);
    },
    options.signal,
    (item) => item.session.id,
  );
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result.map((item) => item.session);
}

export function listWorkspaces(this: AgentClient, options: { signal?: AbortSignal } = {}) {
  this.requireConnection();
  return this.fetchJSON('/v1/workspaces', 'WorkspaceList', options);
}

export function listSessions(this: AgentClient, options: { signal?: AbortSignal } = {}) {
  this.requireConnection();
  return this.fetchJSON('/v1/sessions', 'SessionList', options);
}

export async function readArtifact(
  this: AgentClient,
  sessionId: string,
  input: {
    expectedStoreId: string;
    refId: string;
    scope: { kind: 'session' | 'execution' | 'message'; id: string };
  },
  options: {
    signal?: AbortSignal;
    /** Explicit public-ref admission for complete bodies beyond the JSON response budget. */
    expectedReference?: { size: string; mediaType: string; hash?: string; storeId?: string };
  } = {},
) {
  this.requireConnection();
  input = structuredClone(input);
  const expected = options.expectedReference ? { ...options.expectedReference } : undefined;
  if (
    !input.expectedStoreId ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.refId) ||
    !['session', 'execution', 'message'].includes(input.scope.kind) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(input.scope.id)
  )
    throw new ClientError('artifact_scope_invalid');
  if (
    expected &&
    (!/^(0|[1-9][0-9]*)$/.test(expected.size) ||
      !expected.mediaType ||
      (expected.hash !== undefined && !/^[a-f0-9]{64}$/.test(expected.hash)) ||
      (expected.storeId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(expected.storeId)))
  )
    throw new ClientError('artifact_metadata_mismatch');
  const query = new URLSearchParams({
    storeId: input.expectedStoreId,
    scopeKind: input.scope.kind,
    scopeId: input.scope.id,
  });
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  options.signal?.throwIfAborted();
  options.signal?.addEventListener('abort', abort, { once: true });
  this.controllers.add(controller);
  let response: Response | undefined;
  try {
    response = await fetch(
      `${this.endpoint}/v1/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(input.refId)}?${query}`,
      {
        redirect: 'error',
        signal: controller.signal,
        headers: { authorization: `Bearer ${this.token}`, accept: 'application/octet-stream' },
      },
    );
    if (!response.ok) {
      const problem = decodeResponse('Problem', await this.responseJSON(response));
      throw new ClientError(problem.code, problem.message, response.status, problem);
    }
    const originStoreId = response.headers.get('x-artifact-store-id');
    const hash = response.headers.get('x-artifact-hash');
    const size = response.headers.get('x-artifact-size');
    const mediaType = response.headers.get('content-type');
    if (
      response.headers.get('x-artifact-id') !== input.refId ||
      !originStoreId ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(originStoreId) ||
      !hash ||
      !/^[a-f0-9]{64}$/.test(hash) ||
      !size ||
      !/^(0|[1-9][0-9]*)$/.test(size) ||
      !mediaType ||
      response.headers.get('cache-control') !== 'no-store' ||
      !response.headers.get('content-disposition')?.startsWith('attachment;')
    )
      throw new ClientError('invalid_response');
    if (
      expected &&
      ((expected.storeId !== undefined && expected.storeId !== originStoreId) ||
        expected.size !== size ||
        expected.mediaType !== mediaType ||
        (expected.hash !== undefined && expected.hash !== hash))
    )
      throw new ClientError('artifact_metadata_mismatch');
    if (!expected && BigInt(size) > BigInt(this.maximum))
      throw new ClientError('response_too_large');
    if (BigInt(size) > BigInt(Number.MAX_SAFE_INTEGER)) throw new ClientError('artifact_capacity');
    if (!response.body) throw new ClientError('invalid_response');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (
          (!expected && length > this.maximum) ||
          !Number.isSafeInteger(length) ||
          BigInt(length) > BigInt(size)
        ) {
          await reader.cancel();
          throw new ClientError('response_too_large');
        }
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
    if (BigInt(length) !== BigInt(size)) throw new ClientError('invalid_response');
    let content: Uint8Array<ArrayBuffer>;
    try {
      content = new Uint8Array(length);
    } catch {
      throw new ClientError('artifact_capacity');
    }
    let offset = 0;
    for (const chunk of chunks) {
      content.set(chunk, offset);
      offset += chunk.length;
    }
    let digest: Uint8Array;
    try {
      digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
    } catch {
      throw new ClientError('artifact_capacity');
    }
    controller.signal.throwIfAborted();
    if (Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') !== hash)
      throw new ClientError('artifact_content_mismatch');
    return {
      reference: {
        id: input.refId,
        storeId: originStoreId,
        mediaType,
        size,
        hash,
        scope: { ...input.scope },
      },
      content,
    };
  } catch (error) {
    if (error instanceof ClientError || controller.signal.aborted) throw error;
    throw new ClientError('network_unavailable');
  } finally {
    controller.abort();
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
    this.controllers.delete(controller);
    options.signal?.removeEventListener('abort', abort);
  }
}

export async function readInteractionAttachment(
  this: AgentClient,
  interaction: Interaction,
  options: { signal?: AbortSignal } = {},
) {
  this.requireConnection();
  const intent = interactionAttachment(structuredClone(interaction));
  if (!intent) throw new ClientError('attachment_missing');
  const result = await this.readArtifact(
    intent.sessionId,
    {
      expectedStoreId: this.serverInfo!.storeId!,
      refId: intent.reference.id,
      scope: intent.reference.scope,
    },
    {
      signal: options.signal,
      expectedReference: { ...intent.reference, storeId: intent.originStoreId },
    },
  );
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(result.content);
  } catch {
    throw new ClientError('attachment_encoding_invalid');
  }
  options.signal?.throwIfAborted();
  return { ...result, identity: intent.key, text };
}

export async function listFileCheckpoints(
  this: AgentClient,
  sessionId: string,
  options: { afterKey?: string; limit?: number; signal?: AbortSignal } = {},
) {
  this.requireCapability('file_recovery');
  validateFileCheckpointTarget(sessionId);
  const { signal, ...query } = options;
  validateRequest('FileCheckpointListQuery', query);
  const target = { storeId: this.lastServer!.storeId!, sessionId },
    generation = this.connectionGeneration;
  const page = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/file-checkpoints?${new URLSearchParams(
      Object.entries(query)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [key, String(value)]),
    )}`,
    'FileCheckpointPage',
    { signal },
  );
  if (generation !== this.connectionGeneration || target.storeId !== this.lastServer!.storeId)
    throw new ClientError('connection_superseded');
  return verifyFileCheckpointPage(verifyFileCheckpointObservation(page, target), query);
}

export async function getFileCheckpoint(
  this: AgentClient,
  sessionId: string,
  pointId: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('file_recovery');
  validateFileCheckpointTarget(sessionId, pointId);
  const target = { storeId: this.lastServer!.storeId!, sessionId },
    generation = this.connectionGeneration;
  const detail = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/file-checkpoints/${encodeURIComponent(pointId)}`,
    'FileCheckpointDetail',
    options,
  );
  if (generation !== this.connectionGeneration || target.storeId !== this.lastServer!.storeId)
    throw new ClientError('connection_superseded');
  return verifyFileCheckpointDetail(verifyFileCheckpointObservation(detail, target), pointId);
}

export async function getFileRestoreStatus(
  this: AgentClient,
  sessionId: string,
  pointId: string,
  restoreId: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('file_recovery');
  validateFileCheckpointTarget(sessionId, pointId, restoreId);
  const target = { storeId: this.lastServer!.storeId!, sessionId },
    generation = this.connectionGeneration;
  const status = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/file-checkpoints/${encodeURIComponent(pointId)}/restores/${encodeURIComponent(restoreId)}`,
    'FileRestoreStatus',
    options,
  );
  if (generation !== this.connectionGeneration || target.storeId !== this.lastServer!.storeId)
    throw new ClientError('connection_superseded');
  return verifyFileRestoreStatus(
    verifyFileCheckpointObservation(status, target),
    pointId,
    restoreId,
  );
}

export async function getFileCheckpointRecoveryBoundary(
  this: AgentClient,
  sessionId: string,
  pointId: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('file_recovery');
  validateFileCheckpointTarget(sessionId, pointId);
  const target = { storeId: this.lastServer!.storeId!, sessionId },
    generation = this.connectionGeneration;
  const value = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/file-checkpoints/${pointId}/recovery-boundary`,
    'FileCheckpointRecoveryBoundary',
    options,
  );
  if (generation !== this.connectionGeneration || target.storeId !== this.lastServer!.storeId)
    throw new ClientError('connection_superseded');
  return verifyFileCheckpointRecoveryBoundary(
    verifyFileCheckpointObservation(value, target),
    pointId,
  );
}

export function listExtensions(this: AgentClient, options: { signal?: AbortSignal } = {}) {
  this.requireCapability('extension_queries');
  return this.fetchJSON('/v1/extensions', 'ExtensionList', options);
}

export function queryExtension(
  this: AgentClient,
  sessionId: string,
  extensionId: string,
  queryId: string,
  input: ExtensionCommandRequest['input'],
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('extension_queries');
  validateQueryInput(input);
  let encoded: string;
  try {
    encoded = encodeURIComponent(JSON.stringify(input));
  } catch {
    throw new ClientError('invalid_query_arguments');
  }
  if (encoded.length > 8192 || encoded === undefined)
    throw new ClientError('invalid_query_arguments');
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/extensions/${encodeURIComponent(extensionId)}/queries/${encodeURIComponent(queryId)}?input=${encoded}`,
    'QueryResponse',
    options,
  );
}

export function invokeExtension(
  this: AgentClient,
  sessionId: string,
  input: ExtensionCommandRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('commands');
  this.requireCapability('extensions_actions');
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'ExtensionCommandRequest',
    'Command',
    input,
    options.signal,
  );
}
