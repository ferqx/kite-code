import { isWorkspaceShellPrefixGrant } from '../approval-options';
import { isChildTaskReadGrant } from '../child-task-read-grant';
import { ClientError, type Responses, validateRequest } from '../decode';
import { collectDirectory, validateDirectoryPage } from '../directory';
import type {
  ClearPermissionGrantsRequest,
  CreateSessionRequest,
  CreateWorkspaceRequest,
  JobReconcileCommand,
  PermissionMutation,
  ReconcileJobRequest,
  ReconcileSessionRequest,
  RecoverSessionRequest,
  RecoverSessionResponse,
  RemoveWorkspaceRequest,
  ResumeJobReportRequest,
  ResumeJobReportResponse,
  ResumeRunRequest,
  ResumeRunResponse,
  SessionReconciliation,
  SetPermissionModeRequest,
  SetWorkspaceTrustRequest,
  WorkspaceRemoval,
} from '../generated/api';
import { canonicalModelBody, digestModelBody } from '../model-input';
import { parseCursorSequence } from '../sse';
import { decodeSessionRecoveryCommand } from './contracts';
import type { AgentClient } from './core';

export function permissionStore(
  this: AgentClient,
  storeId: string,
  capability: 'permission_controls' | 'sessions' = 'permission_controls',
): void {
  this.requireCapability(capability);
  validateRequest('PermissionControlQuery', { storeId });
  if (storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
}

export function permissionRevision(
  this: AgentClient,
  value: string,
  code: 'invalid_request' | 'invalid_response',
): void {
  try {
    parseCursorSequence(value);
  } catch {
    throw new ClientError(code);
  }
}

export function readPermissionMode(
  this: AgentClient,
  sessionId: string,
  { storeId, signal }: { storeId: string; signal?: AbortSignal },
  generation: number,
) {
  return this.readPermissionFact(
    `/v1/sessions/${encodeURIComponent(sessionId)}/permission-mode`,
    'PermissionModeState',
    storeId,
    (result) => {
      if (result.storeId !== storeId || result.sessionId !== sessionId)
        throw new ClientError('permission_scope_mismatch');
      this.permissionRevision(result.revision, 'invalid_response');
      this.permissionRevision(result.defaultRevision, 'invalid_response');
    },
    generation,
    signal,
  );
}

export function readWorkspaceTrust(
  this: AgentClient,
  workspaceId: string,
  { storeId, signal }: { storeId: string; signal?: AbortSignal },
  generation: number,
) {
  return this.readPermissionFact(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/trust`,
    'WorkspaceTrustState',
    storeId,
    (result) => {
      if (result.storeId !== storeId || result.workspaceId !== workspaceId)
        throw new ClientError('permission_scope_mismatch');
      if (result.trusted !== (result.status === 'trusted'))
        throw new ClientError('invalid_response');
      this.permissionRevision(result.revision, 'invalid_response');
    },
    generation,
    signal,
  );
}

export function getPermissionMode(
  this: AgentClient,
  sessionId: string,
  { storeId, signal }: { storeId: string; signal?: AbortSignal },
) {
  return this.verifyPermissionRead(storeId, signal, (generation) =>
    this.readPermissionMode(sessionId, { storeId, signal }, generation),
  );
}

export function getWorkspaceTrust(
  this: AgentClient,
  workspaceId: string,
  { storeId, signal }: { storeId: string; signal?: AbortSignal },
) {
  return this.verifyPermissionRead(storeId, signal, (generation) =>
    this.readWorkspaceTrust(workspaceId, { storeId, signal }, generation),
  );
}

export function getSelectionPermissions(
  this: AgentClient,
  sessionId: string,
  workspaceId: string,
  { storeId, signal }: { storeId: string; signal?: AbortSignal },
) {
  return this.verifyPermissionRead(storeId, signal, async (generation) => {
    const reading = new AbortController();
    const options = {
      storeId,
      signal: signal ? AbortSignal.any([signal, reading.signal]) : reading.signal,
    };
    try {
      const [mode, trust] = await Promise.all([
        this.readPermissionMode(sessionId, options, generation),
        this.readWorkspaceTrust(workspaceId, options, generation).catch((error: unknown) => {
          if (error instanceof ClientError && error.code === 'workspace_identity_unavailable')
            return undefined;
          throw error;
        }),
      ]);
      return { mode, trust };
    } finally {
      reading.abort();
    }
  });
}

export function verifyPermissionMutation(
  this: AgentClient,
  result: PermissionMutation,
  commandId: string,
  kind?: PermissionMutation['kind'],
): void {
  if (result.commandId !== commandId || (kind !== undefined && result.kind !== kind))
    throw new ClientError('permission_scope_mismatch');
  if (result.state === 'applied') {
    this.permissionRevision(result.receipt.revision, 'invalid_response');
    if (result.kind === 'permission.mode') {
      this.permissionRevision(result.receipt.defaultRevision, 'invalid_response');
      if (result.receipt.makeDefault && result.receipt.defaultRevision !== result.receipt.revision)
        throw new ClientError('invalid_response');
    }
  }
}

// SHA-256 of the canonical empty list. Project-only trust always records
// zero external scopes, even if discovery returned pending profile skills.
const emptyExternalScopeDigest = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

export async function setPermission(
  this: AgentClient,
  path: string,
  shape: 'SetPermissionModeRequest' | 'SetWorkspaceTrustRequest' | 'ClearPermissionGrantsRequest',
  kind: PermissionMutation['kind'],
  input: SetPermissionModeRequest | SetWorkspaceTrustRequest | ClearPermissionGrantsRequest,
  signal?: AbortSignal,
) {
  this.permissionStore(input.expectedStoreId);
  const intent = structuredClone(input);
  validateRequest(shape, intent);
  this.permissionRevision(intent.ifRevision, 'invalid_request');
  if ('ifDefaultRevision' in intent)
    this.permissionRevision(intent.ifDefaultRevision, 'invalid_request');
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  // Send this user choice once, with its original Store, command ID and observed revisions.
  const result = await this.fetchJSON(path, 'PermissionMutation', {
    method: 'POST',
    body: intent,
    signal,
  }).catch((error: unknown) => {
    if (error instanceof ClientError && error.code === 'invalid_response')
      throw new ClientError(
        'network_outcome_unknown',
        'No valid mutation receipt was received; query the original command identity.',
      );
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  this.verifyPermissionMutation(result, intent.commandId, kind);
  if (result.state === 'applied') {
    if (
      (result.kind === 'permission.mode' &&
        (!('mode' in intent) ||
          result.receipt.mode !== intent.mode ||
          result.receipt.makeDefault !== intent.makeDefault)) ||
      (result.kind === 'workspace.trust' &&
        (!('trusted' in intent) ||
          result.receipt.trusted !== intent.trusted ||
          result.receipt.canonicalIdentity !== intent.canonicalIdentity ||
          result.receipt.externalReadScopeDigest !==
            (intent.workspaceOnly ? emptyExternalScopeDigest : intent.externalReadScopeDigest))) ||
      BigInt(result.receipt.revision) <= BigInt(intent.ifRevision)
    )
      throw new ClientError('permission_scope_mismatch');
  }
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export function setPermissionMode(
  this: AgentClient,
  sessionId: string,
  input: SetPermissionModeRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.setPermission(
    `/v1/sessions/${encodeURIComponent(sessionId)}/permission-mode`,
    'SetPermissionModeRequest',
    'permission.mode',
    input,
    options.signal,
  );
}

export function setWorkspaceTrust(
  this: AgentClient,
  workspaceId: string,
  input: SetWorkspaceTrustRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.setPermission(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/trust`,
    'SetWorkspaceTrustRequest',
    'workspace.trust',
    input,
    options.signal,
  );
}

export async function listPermissionGrants(
  this: AgentClient,
  sessionId: string,
  input: import('../generated/api').PermissionGrantQuery,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('permission_grants');
  this.permissionStore(input.storeId);
  const frozen = structuredClone(input),
    generation = this.connectionGeneration;
  validateRequest('PermissionGrantQuery', frozen);
  options.signal?.throwIfAborted();
  for (const value of [frozen.afterSeq, frozen.upperSeq])
    if (value !== undefined) this.permissionRevision(value, 'invalid_request');
  await this.verifyConnection(options);
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/permission-grants?${query}`,
    'PermissionGrantPage',
    options,
  );
  options.signal?.throwIfAborted();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  this.permissionRevision(page.revision, 'invalid_response');
  this.permissionRevision(page.snapshotCursor, 'invalid_response');
  if (
    page.sessionId !== sessionId ||
    page.items.some(
      ({ grant }) =>
        grant.originStoreId !== frozen.storeId ||
        ((grant.sessionId !== sessionId || grant.familyRootSessionId !== undefined) &&
          (grant.familyRootSessionId !== undefined || !isWorkspaceShellPrefixGrant(grant)) &&
          !isChildTaskReadGrant(grant, sessionId)) ||
        grant.id !== grant.interactionId,
    )
  )
    throw new ClientError('permission_scope_mismatch');
  for (const { grant } of page.items)
    this.permissionRevision(grant.decisionRevision, 'invalid_response');
  validateDirectoryPage(page, frozen.storeId, frozen);
  if (page.items.some(({ grant }) => grant.sessionId !== sessionId)) {
    const current = await this.getSessionState(sessionId, { signal: options.signal });
    if (
      current.storeId !== frozen.storeId ||
      current.session.id !== sessionId ||
      page.items.some(({ grant }) => grant.workspaceId !== current.session.workspaceId)
    )
      throw new ClientError('permission_scope_mismatch');
  }
  await this.verifyConnection(options);
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return page;
}

export async function listAllPermissionGrants(
  this: AgentClient,
  sessionId: string,
  input: { storeId: string },
  options: { signal?: AbortSignal } = {},
) {
  const frozen = structuredClone(input);
  this.permissionStore(frozen.storeId);
  validateRequest('PermissionControlQuery', frozen);
  let revision: string | undefined;
  return collectDirectory(
    async (page) => {
      const result = await this.listPermissionGrants(
        sessionId,
        {
          storeId: frozen.storeId,
          limit: page.limit,
          ...(page.afterSeq !== undefined ? { afterSeq: page.afterSeq } : {}),
          ...(page.upperSeq !== undefined ? { upperSeq: page.upperSeq } : {}),
        },
        options,
      );
      revision ??= result.revision;
      if (result.revision !== revision) throw new ClientError('directory_snapshot_changed');
      return result;
    },
    options.signal,
    (item) => item.grant.id,
  );
}

export async function clearPermissionGrants(
  this: AgentClient,
  sessionId: string,
  input: ClearPermissionGrantsRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('permission_grants');
  const result = await this.setPermission(
    `/v1/sessions/${encodeURIComponent(sessionId)}/permission-grants`,
    'ClearPermissionGrantsRequest',
    'permission.grants.clear',
    input,
    options.signal,
  );
  if (
    result.state === 'applied' &&
    result.kind === 'permission.grants.clear' &&
    result.receipt.sessionId !== sessionId
  )
    throw new ClientError('permission_scope_mismatch');
  return result;
}

export function getPermissionMutation(
  this: AgentClient,
  commandId: string,
  options: { storeId: string; signal?: AbortSignal },
) {
  return this.readPermission(
    `/v1/permissions/mutations/${encodeURIComponent(commandId)}`,
    'PermissionMutation',
    options.storeId,
    (result) => this.verifyPermissionMutation(result, commandId),
    options.signal,
  );
}

export function getWorkspace(
  this: AgentClient,
  workspaceId: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireConnection();
  return this.fetchJSON(`/v1/workspaces/${encodeURIComponent(workspaceId)}`, 'Workspace', options);
}

export function createWorkspace(
  this: AgentClient,
  input: CreateWorkspaceRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutate(
    '/v1/workspaces',
    'CreateWorkspaceRequest',
    'Workspace',
    input,
    options.signal,
  );
}

export async function verifyWorkspaceRemoval(
  this: AgentClient,
  result: WorkspaceRemoval,
  workspaceId: string,
  commandId: string,
  storeId: string,
) {
  const digest = await digestModelBody(
    new TextEncoder().encode(canonicalModelBody({ kind: 'workspace.remove', workspaceId })),
  );
  if (
    result.requestDigest !== digest ||
    result.workspaceId !== workspaceId ||
    result.commandId !== commandId ||
    result.originStoreId !== storeId ||
    result.subjectId !== this.lastServer?.subjectId ||
    result.deletedSessions < result.deletedRoots
  )
    throw new ClientError('workspace_scope_mismatch');
}

export async function removeWorkspace(
  this: AgentClient,
  workspaceId: string,
  input: RemoveWorkspaceRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('sessions');
  const intent = structuredClone(input);
  const result = await this.mutate(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/remove`,
    'RemoveWorkspaceRequest',
    'WorkspaceRemoval',
    intent,
    options.signal,
  );
  await this.verifyWorkspaceRemoval(result, workspaceId, intent.commandId, intent.expectedStoreId);
  return result;
}

export function getWorkspaceRemoval(
  this: AgentClient,
  workspaceId: string,
  commandId: string,
  options: { storeId: string; signal?: AbortSignal },
) {
  const { storeId, signal } = options;
  return this.readPermission(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/removals/${encodeURIComponent(commandId)}`,
    'WorkspaceRemoval',
    storeId,
    (result) => this.verifyWorkspaceRemoval(result, workspaceId, commandId, storeId),
    signal,
    'sessions',
  );
}

export function createSession(
  this: AgentClient,
  input: CreateSessionRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.mutate('/v1/sessions', 'CreateSessionRequest', 'Session', input, options.signal);
}

export async function resumeRun(
  this: AgentClient,
  sessionId: string,
  input: ResumeRunRequest,
  options: { signal?: AbortSignal } = {},
): Promise<ResumeRunResponse> {
  this.requireCapability('run_resume');
  const target = structuredClone({ sessionId }),
    intent = structuredClone(input);
  validateRequest('ResumeRunTarget', target);
  validateRequest('ResumeRunRequest', intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(target.sessionId)}/commands`,
    'ResumeRunRequest',
    'ResumeRunResponse',
    intent,
    options.signal,
  ).catch((error: unknown) => {
    if (
      error instanceof ClientError &&
      ['invalid_response', 'response_too_large'].includes(error.code)
    )
      throw new ClientError(
        'network_outcome_unknown',
        'Query the original Run resume command identity.',
      );
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.id !== intent.commandId ||
    result.sessionId !== target.sessionId ||
    result.originStoreId !== intent.expectedStoreId ||
    (result.status === 'applied' && result.receipt.runId !== intent.runId)
  )
    throw new ClientError(
      'network_outcome_unknown',
      'The original Run resume receipt did not verify.',
    );
  return result;
}

export async function recoverSession(
  this: AgentClient,
  sessionId: string,
  input: RecoverSessionRequest,
  options: { signal?: AbortSignal } = {},
): Promise<RecoverSessionResponse> {
  this.requireCapability('session_recovery');
  const target = structuredClone({ sessionId }),
    intent = structuredClone(input);
  validateRequest('RecoverSessionTarget', target);
  validateRequest('RecoverSessionRequest', intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(target.sessionId)}/commands`,
    'RecoverSessionRequest',
    'RecoverSessionResponse',
    intent,
    options.signal,
  )
    .then(decodeSessionRecoveryCommand)
    .catch((error: unknown) => {
      if (
        error instanceof ClientError &&
        ['invalid_response', 'response_too_large'].includes(error.code)
      )
        throw new ClientError(
          'network_outcome_unknown',
          'Query the original Session recovery command identity.',
        );
      throw error;
    });
  if (
    generation !== this.connectionGeneration ||
    result.id !== intent.commandId ||
    result.sessionId !== target.sessionId ||
    result.originStoreId !== intent.expectedStoreId ||
    result.receipt.sessionId !== target.sessionId ||
    result.receipt.storeId !== intent.expectedStoreId
  )
    throw new ClientError(
      'network_outcome_unknown',
      'The original Session recovery receipt did not verify.',
    );
  return result;
}

export async function reconcileSession(
  this: AgentClient,
  sessionId: string,
  input: ReconcileSessionRequest,
  options: { signal?: AbortSignal } = {},
): Promise<SessionReconciliation> {
  this.requireCapability('session_reconciliation');
  const target = structuredClone({ sessionId }),
    intent = structuredClone(input);
  validateRequest('ReconcileSessionTarget', target);
  validateRequest('ReconcileSessionRequest', intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const unknown = () => {
    const error = new ClientError(
      'network_outcome_unknown',
      `Query original Session reconciliation command ${intent.commandId}.`,
    );
    return Object.assign(error, { commandId: intent.commandId });
  };
  let result: SessionReconciliation;
  try {
    result = await this.mutate(
      `/v1/sessions/${encodeURIComponent(target.sessionId)}/reconcile`,
      'ReconcileSessionRequest',
      'SessionReconciliation',
      intent,
      options.signal,
    );
  } catch (error) {
    if (
      error instanceof ClientError &&
      !error.problem &&
      ['network_outcome_unknown', 'invalid_response', 'response_too_large'].includes(error.code)
    )
      throw unknown();
    throw error;
  }
  if (
    generation !== this.connectionGeneration ||
    result.storeId !== intent.expectedStoreId ||
    result.sessionId !== target.sessionId ||
    (result.outcome === 'reconciled' &&
      (result.commandId !== intent.commandId ||
        result.report.storeId !== intent.expectedStoreId ||
        result.report.sessionId !== target.sessionId))
  )
    throw unknown();
  return result;
}

export async function reconcileSessionState(
  this: AgentClient,
  sessionId: string,
  options: {
    signal?: AbortSignal;
    lightweight?: boolean;
    onOriginalView?: (view: Responses['SessionView']) => void;
  } = {},
): Promise<Responses['SessionView']> {
  this.requireCapability('session_reconciliation');
  const generation = this.connectionGeneration,
    storeId = this.serverInfo!.storeId!;
  const check = (view: Responses['SessionView'], id: string) => {
    options.signal?.throwIfAborted();
    if (
      generation !== this.connectionGeneration ||
      view.storeId !== storeId ||
      view.session.id !== id
    )
      throw new ClientError('connection_superseded');
  };
  const read = (id: string) =>
    options.lightweight ? this.getSessionState(id, options) : this.getView(id, options);
  const original = await read(sessionId);
  check(original, sessionId);
  const rootId =
    original.session.rootSessionId ??
    (original.session.parentSessionId === null ? original.session.id : undefined);
  if (!rootId) throw new ClientError('session_identity_mismatch');
  const root = rootId === sessionId ? original : await read(rootId);
  check(root, rootId);
  if (
    root.session.parentSessionId !== null ||
    (root.session.rootSessionId !== undefined && root.session.rootSessionId !== rootId) ||
    original.session.workspaceId !== root.session.workspaceId
  )
    throw new ClientError('session_identity_mismatch');
  const expectedOwnerGeneration = root.session.ownerGeneration;
  if (expectedOwnerGeneration === undefined) throw new ClientError('session_identity_mismatch');
  options.onOriginalView?.(original);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([storeId, rootId, expectedOwnerGeneration])),
  );
  options.signal?.throwIfAborted();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const commandId = `session-reconcile-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  await this.reconcileSession(
    rootId,
    { expectedStoreId: storeId, commandId, expectedOwnerGeneration },
    options,
  );
  const current = await read(sessionId);
  check(current, sessionId);
  if (
    (current.session.rootSessionId ??
      (current.session.parentSessionId === null ? current.session.id : undefined)) !== rootId ||
    current.session.workspaceId !== original.session.workspaceId
  )
    throw new ClientError('session_identity_mismatch');
  return current;
}

export async function reconcileJob(
  this: AgentClient,
  sessionId: string,
  input: ReconcileJobRequest,
  options: { signal?: AbortSignal } = {},
): Promise<JobReconcileCommand> {
  this.requireCapability('job_reconcile');
  const target = structuredClone({ sessionId }),
    intent = structuredClone(input);
  validateRequest('ReconcileJobTarget', target);
  validateRequest('ReconcileJobRequest', intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(target.sessionId)}/commands`,
    'ReconcileJobRequest',
    'JobReconcileCommand',
    intent,
    options.signal,
  ).catch((error: unknown) => {
    if (
      error instanceof ClientError &&
      ['invalid_response', 'response_too_large'].includes(error.code)
    )
      throw new ClientError(
        'network_outcome_unknown',
        'Query the original Job reconcile command identity.',
      );
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.id !== intent.commandId ||
    result.sessionId !== target.sessionId ||
    result.originStoreId !== intent.expectedStoreId ||
    (result.status === 'applied' &&
      (result.receipt.executionId !== intent.executionId ||
        result.receipt.resultRevision !== intent.expectedResultRevision))
  )
    throw new ClientError(
      'network_outcome_unknown',
      'The original Job reconcile receipt did not verify.',
    );
  return result;
}

export async function resumeJobReport(
  this: AgentClient,
  sessionId: string,
  reportCommandId: string,
  input: ResumeJobReportRequest,
  options: { signal?: AbortSignal } = {},
): Promise<ResumeJobReportResponse> {
  this.requireCapability('job_report_resume');
  const target = structuredClone({ sessionId, reportCommandId }),
    intent = structuredClone(input);
  validateRequest('ResumeJobReportTarget', target);
  validateRequest('ResumeJobReportRequest', intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.mutate(
    `/v1/sessions/${encodeURIComponent(target.sessionId)}/job-reports/${encodeURIComponent(target.reportCommandId)}/resume`,
    'ResumeJobReportRequest',
    'ResumeJobReportResponse',
    intent,
    options.signal,
  ).catch((error: unknown) => {
    if (
      error instanceof ClientError &&
      ['invalid_response', 'response_too_large'].includes(error.code)
    )
      throw new ClientError(
        'network_outcome_unknown',
        'Query the original Job report resume command identity.',
      );
    throw error;
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.id !== intent.commandId ||
    result.sessionId !== target.sessionId ||
    result.originStoreId !== intent.expectedStoreId ||
    result.receipt.reportCommandId !== target.reportCommandId
  )
    throw new ClientError(
      'network_outcome_unknown',
      'The original Job report resume receipt did not verify.',
    );
  return result;
}

export async function listOutputLibrary(
  this: AgentClient,
  input: {
    storeId: string;
    search?: string;
    category?: import('../generated/api').OutputLibraryQuery['category'];
    before?: import('../generated/api').OutputLibraryPage['next'];
  },
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('output_library');
  const { storeId, search, category, before } = structuredClone(input);
  if (storeId !== this.serverInfo!.storeId) throw new ClientError('store_identity_mismatch');
  const query = {
    storeId,
    ...(search ? { search } : {}),
    ...(category ? { category } : {}),
    ...(before ? { before: JSON.stringify(before) } : {}),
  };
  validateRequest('OutputLibraryQuery', query);
  const generation = this.connectionGeneration;
  const page = await this.fetchJSON(
    `/v1/output-library?${new URLSearchParams(query)}`,
    'OutputLibraryPage',
    options,
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (page.storeId !== storeId || page.items.some((item) => item.storeId !== storeId))
    throw new ClientError('output_file_scope_mismatch');
  return page;
}

export async function removeOutputLibraryFile(
  this: AgentClient,
  target: import('../generated/api').OutputFileTarget,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('output_library_removal');
  const { storeId, sessionId, fileId, locator } = target;
  target = { storeId, sessionId, fileId, locator: structuredClone(locator) };
  const body = { expectedStoreId: storeId, target };
  validateRequest('OutputFileResolveRequest', body);
  if (storeId !== this.serverInfo!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON('/v1/output-library/remove', 'OutputLibraryRemoval', {
    method: 'POST',
    body,
    signal: options.signal,
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const removed = result.target;
  if (
    removed.storeId !== storeId ||
    removed.sessionId !== sessionId ||
    removed.fileId !== fileId ||
    JSON.stringify(removed.locator) !== JSON.stringify(target.locator)
  )
    throw new ClientError('output_file_scope_mismatch');
  return removed;
}

export async function queryOutputFiles(
  this: AgentClient,
  input: {
    scope: { storeId: string; sessionId: string };
    generatedImagesOnly?: boolean;
    includePathKey?: boolean;
    includeContentHash?: boolean;
    runId?: string;
    beforeKey?: string;
    collectionBeforeKey?: string;
    limit?: number;
  },
  options: { signal?: AbortSignal; includeStagingKey?: boolean } = {},
) {
  this.requireCapability('output_files');
  if (input.generatedImagesOnly) this.requireCapability('generated_image_outputs');
  input = structuredClone(input);
  if (input.scope.storeId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const query = {
    storeId: input.scope.storeId,
    ...(input.generatedImagesOnly ? { generatedImagesOnly: 'true' } : {}),
    ...(input.includePathKey && this.serverInfo!.capabilities.includes('output_file_path_keys')
      ? { includePathKey: 'true' }
      : {}),
    ...(input.includeContentHash &&
    this.serverInfo!.capabilities.includes('output_file_content_hashes')
      ? { includeContentHash: 'true' }
      : {}),
    ...(input.runId ? { runId: input.runId } : {}),
    ...(input.beforeKey ? { beforeKey: input.beforeKey } : {}),
    ...(input.collectionBeforeKey ? { collectionBeforeKey: input.collectionBeforeKey } : {}),
    ...(input.limit !== undefined ? { limit: String(input.limit) } : {}),
  };
  validateRequest('OutputFilesQuery', query);
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.scope.sessionId)}/output-files?${new URLSearchParams(query)}`,
    'OutputFilesPage',
    options,
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.scope.storeId !== input.scope.storeId ||
    result.scope.sessionId !== input.scope.sessionId ||
    result.items.some(
      (item) =>
        item.storeId !== input.scope.storeId ||
        item.sessionId !== input.scope.sessionId ||
        (input.runId !== undefined && item.ownerRunId !== input.runId),
    ) ||
    result.collections.some((item) => input.runId !== undefined && item.ownerRunId !== input.runId)
  )
    throw new ClientError('output_file_scope_mismatch');
  return result;
}

export async function renderLocalPdfSnapshot(
  this: AgentClient,
  input: {
    expectedStoreId: string;
    sessionId: string;
    sourceHash: string;
    page: number;
  } & ({ data: string } | { refId: string }),
  signal?: AbortSignal,
) {
  const endpoint = new URL(this.endpoint);
  if (!['127.0.0.1', '[::1]'].includes(endpoint.hostname))
    throw new ClientError('local_preview_service_required');
  this.requireCapability('output_files');
  if (input.expectedStoreId !== this.serverInfo?.storeId)
    throw new ClientError('store_identity_mismatch');
  if (
    !input.sessionId ||
    !/^[a-f0-9]{64}$/.test(input.sourceHash) ||
    !Number.isSafeInteger(input.page) ||
    input.page < 1 ||
    ('data' in input
      ? input.data.length > Math.ceil((64 * 1024 * 1024) / 3) * 4
      : !/^[A-Za-z0-9_-]{1,128}$/.test(input.refId))
  )
    throw new ClientError('invalid_request');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.sessionId)}/preview/pdf-snapshot`,
    'OutputPdfPage',
    { method: 'POST', body: input, signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (result.page !== input.page || result.page > result.totalPages)
    throw new ClientError('invalid_response');
  return result;
}
