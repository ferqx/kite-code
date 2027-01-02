import { ClientError, validateRequest } from '../decode';
import type {
  CancelCommandRequest,
  CancelExecutionRequest,
  CancelRunRequest,
  CancelSessionRequest,
  Command,
  HostStatus,
  SkillCataloguePage,
  StartCommandRequest,
  UserSkillCataloguePage,
  UserSkillDocument,
} from '../generated/api';
import { canonicalModelBody } from '../model-input';
import {
  verifySkillCataloguePage,
  verifyUserSkillCataloguePage,
  verifyUserSkillDocument,
} from '../skill-catalogue';
import type { AgentClient } from './core';

export async function renderOutputPdfPage(
  this: AgentClient,
  target: import('../generated/api').OutputFileTarget,
  options: { page: number; signal?: AbortSignal },
) {
  this.requireCapability('output_files');
  target = {
    storeId: target.storeId,
    sessionId: target.sessionId,
    fileId: target.fileId,
    locator: structuredClone(target.locator),
  };
  const input = { expectedStoreId: target.storeId, target, page: options.page };
  validateRequest('OutputPdfPageRequest', input);
  if (target.storeId !== this.serverInfo!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(target.sessionId)}/output-files/pdf-page`,
    'OutputPdfPage',
    { method: 'POST', body: input, signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (result.page !== options.page || result.page > result.totalPages)
    throw new ClientError('invalid_response');
  return result;
}

export async function resolveOutputFile(
  this: AgentClient,
  target: import('../generated/api').OutputFileTarget,
  options: {
    signal?: AbortSignal;
    slideOrigin?: (proof: string) => void;
    outputOrigin?: (proof: string) => void;
  } = {},
) {
  this.requireCapability('output_files');
  target = {
    storeId: target.storeId,
    sessionId: target.sessionId,
    fileId: target.fileId,
    locator: structuredClone(target.locator),
  };
  validateRequest('OutputFileResolveRequest', { expectedStoreId: target.storeId, target });
  if (target.storeId !== this.serverInfo!.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  let origin: string | undefined;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(target.sessionId)}/output-files/resolve`,
    'OutputFileResolution',
    {
      method: 'POST',
      body: { expectedStoreId: target.storeId, target },
      signal: options.signal,
      outputOrigin: options.outputOrigin
        ? (value) => {
            origin = value;
          }
        : undefined,
      slideOrigin:
        !options.outputOrigin && options.slideOrigin
          ? (value) => {
              origin = value;
            }
          : undefined,
    },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.summary.fileId !== target.fileId ||
    result.summary.storeId !== target.storeId ||
    result.summary.sessionId !== target.sessionId ||
    JSON.stringify(result.summary.locator) !== JSON.stringify(target.locator) ||
    result.reference.size !== result.summary.size ||
    result.reference.mediaType !== result.summary.mediaType
  )
    throw new ClientError('output_file_scope_mismatch');
  if (origin) (options.outputOrigin ?? options.slideOrigin)?.(origin);
  return result;
}

export async function retryOutputCollection(
  this: AgentClient,
  input: {
    scope: { storeId: string; sessionId: string };
    collectionId: string;
    expectedRevision: string;
  },
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('output_files');
  input = structuredClone(input);
  if (input.scope.storeId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const body = {
    expectedStoreId: input.scope.storeId,
    collectionId: input.collectionId,
    expectedRevision: input.expectedRevision,
  };
  validateRequest('OutputCollectionRetryRequest', body);
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.scope.sessionId)}/output-files/retry`,
    'OutputFilesPage',
    { method: 'POST', body, signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.scope.storeId !== input.scope.storeId ||
    result.scope.sessionId !== input.scope.sessionId ||
    result.items.some(
      (file) => file.storeId !== input.scope.storeId || file.sessionId !== input.scope.sessionId,
    )
  )
    throw new ClientError('output_file_scope_mismatch');
  return result;
}

export async function prepareInputFromOutput(
  this: AgentClient,
  input: import('../generated/api').PrepareInputFromOutputRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('output_files');
  input = structuredClone(input);
  input.source = {
    storeId: input.source.storeId,
    sessionId: input.source.sessionId,
    fileId: input.source.fileId,
    locator: input.source.locator,
  };
  validateRequest('PrepareInputFromOutputRequest', input);
  if (input.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.targetSessionId)}/input-files/from-output`,
    'InputFileReference',
    { method: 'POST', body: input, signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.reference?.id !== `input-file-${input.importId}` ||
    result.reference.sessionId !== input.targetSessionId ||
    result.reference.storeId !== input.expectedStoreId
  )
    throw new ClientError(
      'network_outcome_unknown',
      'Query the original input file import identity.',
    );
  return result;
}

export async function prepareWorkingInputs(
  this: AgentClient,
  input: import('../generated/api').PrepareWorkingInputsRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('output_files');
  input = structuredClone(input);
  validateRequest('PrepareWorkingInputsRequest', input);
  if (input.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(input.targetSessionId)}/input-files/prepare-working`,
    'WorkingInputsResponse',
    { method: 'POST', body: input, signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (canonicalModelBody(result.files) !== canonicalModelBody(input.files))
    throw new ClientError('input_file_scope_mismatch');
  return result;
}

export async function readOutputFileStream(
  this: AgentClient,
  target: import('../generated/api').OutputFileTarget,
  options: { signal?: AbortSignal } = {},
) {
  const resolved = await this.resolveOutputFile(target, options);
  return this.openArtifactStream(target.storeId, resolved.reference, options.signal);
}

export async function readInputFileStream(
  this: AgentClient,
  reference: NonNullable<import('../generated/api').InputFileReference['reference']>,
  options: { signal?: AbortSignal } = {},
) {
  this.requireConnection();
  const expected = structuredClone(reference);
  if (
    expected.subjectId !== this.serverInfo?.subjectId ||
    expected.storeId !== this.serverInfo?.storeId ||
    expected.scope.kind !== 'session' ||
    expected.scope.id !== expected.sessionId ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(expected.id) ||
    !/^(0|[1-9][0-9]*)$/.test(expected.size) ||
    !/^[a-f0-9]{64}$/.test(expected.hash) ||
    !expected.mediaType
  )
    throw new ClientError('artifact_metadata_mismatch');
  return this.openArtifactStream(expected.storeId, expected, options.signal);
}

export async function uploadInputFile(
  this: AgentClient,
  sessionId: string,
  input: import('../generated/api').InputFileUploadQuery,
  content: ReadableStream<Uint8Array> | Uint8Array,
  options: { signal?: AbortSignal } = {},
): Promise<import('../generated/api').InputFileReference> {
  this.requireCapability('input_files');
  const intent = structuredClone(input);
  validateRequest('InputFileUploadQuery', intent);
  if (intent.expectedStoreId !== this.serverInfo!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/input-files?${new URLSearchParams(intent)}`,
    'InputFileReference',
    { method: 'POST', rawBody: content, signal: options.signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.name !== intent.name ||
    result.reference?.id !== `input-file-${intent.id}` ||
    result.reference.storeId !== intent.expectedStoreId ||
    result.reference.sessionId !== sessionId ||
    result.reference.hash !== intent.hash ||
    result.reference.size !== intent.size ||
    result.reference.mediaType !== intent.mediaType
  )
    throw new ClientError(
      'network_outcome_unknown',
      'Query the original input file import identity.',
    );
  return result;
}

export async function getInputFileImport(
  this: AgentClient,
  sessionId: string,
  id: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('input_files');
  const storeId = this.serverInfo?.storeId;
  if (!storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/input-files/${encodeURIComponent(id)}?${new URLSearchParams({ storeId })}`,
    'InputFileImport',
    options,
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.id !== id ||
    result.sessionId !== sessionId ||
    result.reference.id !== `input-file-${id}` ||
    result.reference.sessionId !== sessionId ||
    result.reference.storeId !== result.originStoreId ||
    result.reference.subjectId !== result.subjectId ||
    result.reference.scope.kind !== 'session' ||
    result.reference.scope.id !== sessionId
  )
    throw new ClientError('input_file_scope_mismatch');
  return result;
}

export async function releaseInputFileImport(
  this: AgentClient,
  sessionId: string,
  id: string,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('input_files');
  const generation = this.connectionGeneration,
    storeId = this.serverInfo!.storeId;
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/input-files/${encodeURIComponent(id)}/release`,
    'InputFileImport',
    {
      method: 'POST',
      body: { expectedStoreId: this.serverInfo!.storeId },
      signal: options.signal,
    },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.id !== id ||
    result.sessionId !== sessionId ||
    result.originStoreId !== storeId ||
    result.state !== 'released'
  )
    throw new ClientError(
      'network_outcome_unknown',
      'Query the original input file import identity.',
    );
  return result;
}

export function uploadInputImage(
  this: AgentClient,
  sessionId: string,
  input: import('../generated/api').InputImageUploadRequest,
  options: { signal?: AbortSignal } = {},
): Promise<import('../generated/api').InputImage> {
  this.requireCapability('input_images');
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/input-images`,
    'InputImageUploadRequest',
    'InputImage',
    input,
    options.signal,
  );
}

export function startRun(
  this: AgentClient,
  sessionId: string,
  input: StartCommandRequest,
  options: { signal?: AbortSignal } = {},
): Promise<Command> {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'StartCommandRequest',
    'Command',
    input,
    options.signal,
  );
}

export function cancelCommand(
  this: AgentClient,
  sessionId: string,
  input: CancelCommandRequest,
  options: { signal?: AbortSignal } = {},
): Promise<Command> {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'CancelCommandRequest',
    'Command',
    input,
    options.signal,
  );
}

export function cancelRun(
  this: AgentClient,
  sessionId: string,
  input: CancelRunRequest,
  options: { signal?: AbortSignal } = {},
): Promise<Command> {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'CancelRunRequest',
    'Command',
    input,
    options.signal,
  );
}

export function cancelExecution(
  this: AgentClient,
  sessionId: string,
  input: CancelExecutionRequest,
  options: { signal?: AbortSignal } = {},
): Promise<Command> {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'CancelExecutionRequest',
    'Command',
    input,
    options.signal,
  );
}

export function cancelSession(
  this: AgentClient,
  sessionId: string,
  input: CancelSessionRequest,
  options: { signal?: AbortSignal } = {},
): Promise<Command> {
  return this.mutate(
    `/v1/sessions/${encodeURIComponent(sessionId)}/commands`,
    'CancelSessionRequest',
    'Command',
    input,
    options.signal,
  );
}

export function getView(
  this: AgentClient,
  sessionId: string,
  options: { signal?: AbortSignal; includeMessages?: false } = {},
) {
  this.requireConnection();
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/view${options.includeMessages === false ? '?includeMessages=false' : ''}`,
    'SessionView',
    options,
  );
}

export async function getSessionExecutionRoot(
  this: AgentClient,
  sessionId: string,
  options: { storeId: string; workspaceId: string; executionId?: string; signal?: AbortSignal },
) {
  this.requireConnection();
  const { signal, ...input } = options;
  const query = structuredClone(input);
  validateRequest('SessionExecutionRootQuery', query);
  if (this.lastServer!.storeId !== query.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const result = await this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/execution-root?${new URLSearchParams(query)}`,
    'SessionExecutionRoot',
    { signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    result.storeId !== query.storeId ||
    result.sessionId !== sessionId ||
    result.workspaceId !== query.workspaceId
  )
    throw new ClientError('execution_root_scope_mismatch');
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export function getSessionState(
  this: AgentClient,
  sessionId: string,
  options: { signal?: AbortSignal; committedChild?: true } = {},
) {
  this.requireConnection();
  if (!this.serverInfo?.capabilities.includes('session_state'))
    return this.getView(sessionId, options);
  return this.fetchJSON(
    `/v1/sessions/${encodeURIComponent(sessionId)}/state`,
    'SessionView',
    options,
  );
}

export async function getPluginReadiness(
  this: AgentClient,
  workspaceId: string,
  storeId: string,
  {
    signal,
    warmOnly,
    refreshServerId,
  }: { signal?: AbortSignal; warmOnly?: boolean; refreshServerId?: string } = {},
) {
  this.requireConnection();
  validateRequest('HostStatusQuery', { workspaceId });
  const query = {
    storeId,
    ...(warmOnly ? { warmOnly: 'true' } : {}),
    ...(refreshServerId !== undefined ? { refreshServerId } : {}),
  };
  validateRequest('PluginReadinessQuery', query);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (this.lastServer?.storeId !== storeId) throw new ClientError('store_identity_mismatch');
  const result = await this.fetchJSON(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/plugin-readiness?${new URLSearchParams(query)}`,
    'PluginReadiness',
    { signal },
  );
  if (
    result.storeId !== storeId ||
    result.workspaceId !== workspaceId ||
    new Set(result.readyServerIds).size !== result.readyServerIds.length
  )
    throw new ClientError('plugin_readiness_scope_mismatch');
  await this.verifyConnection({ signal });
  signal?.throwIfAborted();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export async function readUserSkillDocument(
  this: AgentClient,
  options: {
    storeId: string;
    skillId: string;
    skillVersion: string;
    revision: string;
    signal?: AbortSignal;
  },
): Promise<UserSkillDocument> {
  this.requireCapability('user_skill_document');
  const { signal, ...input } = options;
  const frozen = structuredClone(input);
  validateRequest('UserSkillDocumentQuery', frozen);
  if (this.lastServer!.storeId !== frozen.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  signal?.throwIfAborted();
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const document = await this.fetchJSON(
    `/v1/config/user/skills/document?${new URLSearchParams(frozen)}`,
    'UserSkillDocument',
    { signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const verified = verifyUserSkillDocument(document, frozen);
  await this.verifyConnection({ signal });
  signal?.throwIfAborted();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return verified;
}

export async function listUserSkills(
  this: AgentClient,
  options: {
    storeId: string;
    afterId?: string;
    revision?: string;
    limit?: number;
    byteLimit?: number;
    signal?: AbortSignal;
  },
): Promise<UserSkillCataloguePage> {
  this.requireCapability('user_skill_catalogue');
  const { signal, ...input } = options;
  const frozen = structuredClone(input);
  validateRequest('UserSkillCatalogueQuery', frozen);
  if (frozen.afterId && !frozen.revision) throw new ClientError('invalid_skill_catalogue_query');
  if (this.lastServer!.storeId !== frozen.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  signal?.throwIfAborted();
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(`/v1/config/user/skills?${query}`, 'UserSkillCataloguePage', {
    signal,
  });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const verified = verifyUserSkillCataloguePage(page, frozen);
  await this.verifyConnection({ signal });
  signal?.throwIfAborted();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return verified;
}

export async function listSkills(
  this: AgentClient,
  workspaceId: string,
  options: {
    storeId: string;
    workflow?: 'manual';
    afterId?: string;
    revision?: string;
    limit?: number;
    byteLimit?: number;
    signal?: AbortSignal;
  },
): Promise<SkillCataloguePage> {
  this.requireCapability('skill_catalogue');
  const { signal, ...input } = options;
  const frozen = structuredClone(input);
  validateRequest('SkillCatalogueQuery', frozen);
  validateRequest('HostStatusQuery', { workspaceId });
  if (frozen.afterId && !frozen.revision) throw new ClientError('invalid_skill_catalogue_query');
  if (this.lastServer!.storeId !== frozen.storeId) throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  signal?.throwIfAborted();
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const query = new URLSearchParams(
    Object.entries(frozen)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
  const page = await this.fetchJSON(
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/skills?${query}`,
    'SkillCataloguePage',
    { signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (page.storeId !== frozen.storeId || page.workspaceId !== workspaceId)
    throw new ClientError('skill_catalogue_identity_mismatch');
  if (frozen.revision && page.revision !== frozen.revision)
    throw new ClientError('skill_catalogue_changed');
  signal?.throwIfAborted();
  this.requireConnection();
  const verified = verifySkillCataloguePage(page, { ...frozen, workspaceId });
  await this.verifyConnection({ signal });
  signal?.throwIfAborted();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return verified;
}

export async function listAllSkills(
  this: AgentClient,
  workspaceId: string,
  options: { storeId: string; workflow?: 'manual'; signal?: AbortSignal },
): Promise<SkillCataloguePage> {
  const frozen = {
    storeId: options.storeId,
    ...(options.workflow ? { workflow: options.workflow } : {}),
    signal: options.signal,
  };
  const generation = this.connectionGeneration;
  frozen.signal?.throwIfAborted();
  let page = await this.listSkills(workspaceId, frozen);
  frozen.signal?.throwIfAborted();
  const first = page;
  const entries = [...page.entries];
  while (!page.complete) {
    frozen.signal?.throwIfAborted();
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    page = await this.listSkills(workspaceId, {
      ...frozen,
      afterId: page.nextAfterId!,
      revision: first.revision,
    });
    frozen.signal?.throwIfAborted();
    if (page.availability !== first.availability || page.reason !== first.reason)
      throw new ClientError('skill_catalogue_changed');
    entries.push(...page.entries);
  }
  frozen.signal?.throwIfAborted();
  this.requireConnection();
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return { ...first, entries, complete: true, nextAfterId: null };
}

export async function getHostStatus(
  this: AgentClient,
  options: { workspaceId?: string; sessionId?: string; signal?: AbortSignal } = {},
): Promise<HostStatus> {
  this.requireConnection(false);
  if (!this.lastServer!.capabilities.includes('host_status'))
    throw new ClientError('capability_unavailable');
  const { signal, ...scope } = options;
  const target = structuredClone(scope);
  validateRequest('HostStatusQuery', target);
  const admitted = structuredClone(this.lastServer!);
  const generation = this.connectionGeneration;
  const query = new URLSearchParams();
  if (target.workspaceId !== undefined) query.set('workspaceId', target.workspaceId);
  if (target.sessionId !== undefined) query.set('sessionId', target.sessionId);
  const status = await this.fetchJSON(
    `/v1/diagnostics/host-status${query.size ? `?${query}` : ''}`,
    'HostStatus',
    { signal },
  );
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  if (
    status.identity.instanceId !== admitted.instanceId ||
    status.identity.buildId !== admitted.buildId ||
    status.identity.apiMajor !== admitted.apiMajor ||
    status.identity.profileAccessKey !== admitted.profile.accessKey
  )
    throw new ClientError('connection_identity_mismatch');
  if (
    status.identity.storeId !== (admitted.storeId ?? null) ||
    status.identity.dataAvailability !== admitted.dataAvailability
  )
    throw new ClientError('store_identity_mismatch');
  if (
    status.scope.workspaceId !== (target.workspaceId ?? null) ||
    status.scope.sessionId !== (target.sessionId ?? null)
  )
    throw new ClientError('diagnostic_scope_mismatch');
  return status;
}
