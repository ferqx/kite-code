import { type InlineRequest, inlineRequest, validateInlineResult } from '@kite-ai/trajectory';
import { ClientError, decodeResponse, type Responses, validateRequest } from '../decode';
import type {
  AnswerInteractionRequest,
  BeginSessionExportQuery,
  FollowUpCommandRequest,
  IncludeResultRequest,
  SelectContextRequest,
  ServerInfo,
  SessionExportManifest,
  SteerCommandRequest,
} from '../generated/api';
import { readModelInputResponse } from '../model-input';
import { readModelOutputResponse } from '../model-output';
import { sessionExportParameters, verifySessionExportManifest } from '../session-export';
import {
  parseCursorSequence,
  readSSE,
  type SSEEvent,
  SSEParseError,
  validateCursorBounds,
} from '../sse';
import { TraceExtensionClient } from '../trace-extensions';
import * as configurationOps from './configuration';
import {
  type AppliedCursor,
  admit,
  type ClientOptions,
  type ConnectionExpectation,
  type ObserveOptions,
  sameProfile,
} from './contracts';
import * as directoryAndFilesOps from './directory-and-files';
import * as historyOps from './history';
import * as permissionsAndRecoveryOps from './permissions-and-recovery';
import * as sessionInputOps from './session-input';
import * as sessionManagementOps from './session-management';

export class AgentClient {
  async editInline(
    input: InlineRequest,
    signal: AbortSignal,
    onCache?: (input: number, cached: number) => void,
  ) {
    const { hostname } = new URL(this.endpoint);
    if (
      !['127.0.0.1', '[::1]'].includes(hostname) ||
      !this.connected ||
      input.expectedStoreId !== this.serverInfo?.storeId
    )
      throw new ClientError('local_preview_service_required');
    const body = inlineRequest.parse(input);
    const generation = this.connectionGeneration;
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const response = await fetch(
        this.endpoint + '/v1/sessions/' + encodeURIComponent(body.sessionId) + '/inline-edit',
        {
          method: 'POST',
          signal: AbortSignal.any([signal, controller.signal, AbortSignal.timeout(50000)]),
          redirect: 'error',
          headers: {
            authorization: 'Bearer ' + this.token,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      const result = await this.responseJSON(response, 192 * 1024);
      if (generation !== this.connectionGeneration) throw new ClientError('inline_edit_failed');
      if (!response.ok) {
        const problem = decodeResponse('Problem', result);
        throw new ClientError(problem.code, problem.code, response.status);
      }
      const checked = validateInlineResult(body.context, result);
      const receipt = /^(\d+)\/(\d+)$/.exec(response.headers.get('x-kite-inline-cache') ?? '');
      if (receipt && !signal.aborted) {
        const cached = Number(receipt[1]),
          total = Number(receipt[2]);
        if (Number.isSafeInteger(total) && total > 0 && cached <= total) onCache?.(total, cached);
      }
      return checked;
    } finally {
      this.controllers.delete(controller);
    }
  }
  readonly traceExtensions = new TraceExtensionClient({
    request: async (path, response, body, signal) => {
      this.requireCapability('trace_extensions');
      const generation = this.connectionGeneration;
      const result = await this.fetchJSON(path, response, {
        method: body === undefined ? 'GET' : 'POST',
        body,
        signal,
      });
      if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
      return result;
    },
  });
  readonly endpoint: string;
  readonly eventEndpoint?: string;
  readonly expected: ConnectionExpectation;
  readonly maximum: number;
  readonly controllers = new Set<AbortController>();
  token: string;
  bootstrap: ServerInfo | undefined;
  connected = false;
  lastServer: ServerInfo | undefined;
  connectionGeneration = 0;
  observing = false;
  observationScope: string | undefined;
  applied: AppliedCursor | undefined;

  constructor(options: ClientOptions) {
    const endpoint = new URL(options.endpoint);
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    )
      throw new ClientError('invalid_endpoint');
    this.endpoint = endpoint.href.replace(/\/$/, '');
    if (options.eventEndpoint) {
      const events = new URL(options.eventEndpoint);
      if (
        endpoint.hostname !== '127.0.0.1' ||
        events.hostname !== endpoint.hostname ||
        events.protocol !== 'http:' ||
        events.username ||
        events.password ||
        events.pathname !== '/' ||
        events.search ||
        events.hash
      )
        throw new ClientError('invalid_endpoint');
      this.eventEndpoint = events.origin;
    }
    this.token = options.token;
    this.expected = structuredClone(options.expected);
    this.bootstrap = options.bootstrap ? structuredClone(options.bootstrap) : undefined;
    this.maximum = options.maxResponseBytes ?? 8 * 1024 * 1024;
    if (!Number.isSafeInteger(this.maximum) || this.maximum < 1)
      throw new ClientError('invalid_response_limit');
  }

  get serverInfo(): ServerInfo | undefined {
    return this.lastServer ? structuredClone(this.lastServer) : undefined;
  }
  get lastAppliedCursor(): AppliedCursor | undefined {
    return this.applied ? { ...this.applied } : undefined;
  }
  get hasCommittedEventHost() {
    return this.eventEndpoint !== undefined;
  }

  /** Every fresh connection is checked against the choice made before startup, never against itself. */
  async connect(
    options: {
      readonly token?: string;
      readonly bootstrap?: ServerInfo;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<ServerInfo> {
    this.disposeNetwork();
    const generation = this.connectionGeneration;
    const token = options.token ?? this.token;
    const bootstrap = options.bootstrap ?? this.bootstrap;
    if (bootstrap) admit(decodeResponse('ServerInfo', bootstrap), this.expected);
    const info = await this.fetchJSON('/v1/server', 'ServerInfo', {
      token,
      signal: options.signal,
    });
    admit(info, this.expected);
    if (
      bootstrap &&
      (!sameProfile(bootstrap.profile, info.profile) ||
        bootstrap.instanceId !== info.instanceId ||
        bootstrap.buildId !== info.buildId ||
        bootstrap.apiMajor !== info.apiMajor)
    )
      throw new ClientError('bootstrap_identity_mismatch');
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    this.token = token;
    this.bootstrap = bootstrap ? structuredClone(bootstrap) : undefined;
    this.lastServer = structuredClone(info);
    this.connected = true;
    return structuredClone(info);
  }

  /** Recheck the admitted target without resetting concurrent reads or the observation stream. */
  async verifyConnection(options: { readonly signal?: AbortSignal } = {}): Promise<ServerInfo> {
    this.requireConnection(false);
    const original = this.lastServer!;
    const generation = this.connectionGeneration;
    const info = await this.fetchJSON('/v1/server', 'ServerInfo', { signal: options.signal });
    admit(info, this.expected);
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    if (
      !sameProfile(original.profile, info.profile) ||
      original.instanceId !== info.instanceId ||
      original.buildId !== info.buildId ||
      original.apiMajor !== info.apiMajor
    )
      throw new ClientError('connection_identity_mismatch');
    if (original.storeId !== info.storeId) throw new ClientError('store_identity_mismatch');
    return structuredClone(info);
  }

  requireConnection(data = true): void {
    if (!this.connected) throw new ClientError('connection_not_admitted');
    if (data && this.lastServer?.dataAvailability !== 'available')
      throw new ClientError('data_unavailable');
  }

  requireCapability(capability: string): void {
    this.requireConnection();
    if (!this.lastServer?.capabilities.includes(capability))
      throw new ClientError('capability_unavailable');
  }

  async fetchJSON<K extends keyof Responses>(
    path: string,
    shape: K,
    options: {
      method?: string;
      body?: unknown;
      rawBody?: ReadableStream<Uint8Array> | Uint8Array;
      token?: string;
      signal?: AbortSignal;
      committedChild?: true;
      slideOrigin?: (proof: string) => void;
      outputOrigin?: (proof: string) => void;
      includeStagingKey?: boolean;
    } = {},
  ): Promise<Responses[K]> {
    const controller = new AbortController();
    const abort = () => controller.abort(options.signal?.reason);
    options.signal?.throwIfAborted();
    options.signal?.addEventListener('abort', abort, { once: true });
    this.controllers.add(controller);
    try {
      const send = (endpoint: string) =>
        fetch(`${endpoint}${path}`, {
          method: options.method ?? 'GET',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            authorization: `Bearer ${options.token ?? this.token}`,
            accept: 'application/json',
            ...(shape === 'ConversationWindow' ? { 'x-kite-conversation-output-files': '1' } : {}),
            ...(shape === 'ConversationWindow' || shape === 'OutputFilesPage'
              ? { 'x-kite-reply-links': '1' }
              : {}),
            ...(shape === 'OutputFilesPage' && options.includeStagingKey
              ? { 'x-kite-staging-link': '1' }
              : {}),
            ...(shape === 'OutputFileResolution' && options.slideOrigin
              ? { 'x-kite-slide-origin': '1' }
              : {}),
            ...(shape === 'OutputFileResolution' && options.outputOrigin
              ? { 'x-kite-output-origin': '1' }
              : {}),
            ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(options.rawBody === undefined
              ? {}
              : { 'content-type': 'application/octet-stream' }),
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          ...(options.rawBody === undefined
            ? {}
            : { body: options.rawBody as BodyInit, duplex: 'half' }),
        });
      const response =
        options.committedChild && this.eventEndpoint
          ? await send(this.eventEndpoint).then(
              async (candidate) => {
                const olderWindowHost =
                  candidate.status === 404 &&
                  shape === 'ConversationWindow' &&
                  (
                    await candidate
                      .clone()
                      .json()
                      .catch(() => null)
                  )?.code === 'not_found';
                if (candidate.status !== 503 && !olderWindowHost) return candidate;
                controller.signal.throwIfAborted();
                await candidate.body?.cancel().catch(() => {});
                return send(this.endpoint);
              },
              () => {
                controller.signal.throwIfAborted();
                return send(this.endpoint);
              },
            )
          : await send(this.endpoint);
      if (response.ok && shape === 'ModelInputSnapshot')
        return (await readModelInputResponse(response, controller.signal)) as Responses[K];
      if (response.ok && shape === 'ModelOutputSnapshot')
        return (await readModelOutputResponse(response, controller.signal)) as Responses[K];
      const value = await this.responseJSON(
        response,
        shape === 'SessionLogPage' || shape === 'TrajectoryPage'
          ? Math.min(this.maximum, 512 * 1024)
          : shape === 'WebSearchEvidence'
            ? Math.min(this.maximum, 1024 * 1024)
            : this.maximum,
      );
      if (!response.ok) {
        const problem = decodeResponse('Problem', value);
        throw new ClientError(problem.code, problem.message, response.status, problem);
      }
      const result = decodeResponse(shape, value);
      if (shape === 'OutputFileResolution') {
        const receive = options.outputOrigin ?? options.slideOrigin;
        const proof =
          receive &&
          response.headers.get(
            options.outputOrigin ? 'x-kite-output-origin' : 'x-kite-slide-origin',
          );
        if (proof && proof.length <= 4161) receive(proof);
      }
      return result;
    } catch (error) {
      if (error instanceof ClientError || controller.signal.aborted) throw error;
      throw new ClientError(
        'network_outcome_unknown',
        'Request outcome is unknown; query the original command identity.',
      );
    } finally {
      this.controllers.delete(controller);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  async responseJSON(response: Response, maximum = this.maximum): Promise<unknown> {
    if (!response.body) throw new ClientError('invalid_response');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > maximum) throw new ClientError('response_too_large');
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
      try {
        return JSON.parse(text);
      } catch {
        throw new ClientError('invalid_response');
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  mutate<K extends keyof Responses>(
    path: string,
    requestShape: Parameters<typeof validateRequest>[0],
    responseShape: K,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Responses[K]> {
    this.requireCapability(
      requestShape === 'SelectContextRequest' ||
        requestShape === 'IncludeResultRequest' ||
        requestShape === 'CompressContextRequest' ||
        requestShape === 'ResetCompressionRequest'
        ? 'context'
        : requestShape === 'WithdrawPendingInputRequest' ||
            requestShape === 'ReorderPendingInputsRequest'
          ? 'pending_input_queue'
          : requestShape === 'AnswerInteractionRequest'
            ? 'interactions'
            : requestShape === 'SteerCommandRequest' || requestShape === 'FollowUpCommandRequest'
              ? 'inputs'
              : requestShape === 'ReconcileJobRequest' ||
                  requestShape === 'ResumeJobReportRequest' ||
                  requestShape === 'ResumeRunRequest' ||
                  requestShape === 'RecoverSessionRequest' ||
                  requestShape === 'ReconcileSessionRequest' ||
                  requestShape === 'StartCommandRequest' ||
                  requestShape === 'CancelCommandRequest' ||
                  requestShape === 'CancelRunRequest' ||
                  requestShape === 'CancelExecutionRequest' ||
                  requestShape === 'CancelSessionRequest' ||
                  requestShape === 'ExtensionCommandRequest'
                ? 'commands'
                : 'sessions',
    );
    const intent = structuredClone(input);
    validateRequest(requestShape, intent);
    if (
      (requestShape === 'StartCommandRequest' || requestShape === 'FollowUpCommandRequest') &&
      Object.hasOwn(intent as object, 'selectedSkills')
    )
      this.requireCapability('run_skill_selection');
    if (
      (requestShape === 'StartCommandRequest' || requestShape === 'FollowUpCommandRequest') &&
      Object.hasOwn(intent as object, 'extensionInputs')
    )
      this.requireCapability('run_extension_inputs');

    if (
      requestShape === 'SelectContextRequest' &&
      (intent as SelectContextRequest).boundary !== null
    )
      parseCursorSequence((intent as SelectContextRequest).boundary!.seq);
    if (requestShape === 'IncludeResultRequest')
      parseCursorSequence((intent as IncludeResultRequest).resultRevision);
    if (requestShape === 'AnswerInteractionRequest')
      parseCursorSequence((intent as AnswerInteractionRequest).expectedRevision);
    if (requestShape === 'SteerCommandRequest' || requestShape === 'FollowUpCommandRequest') {
      const { content, images, files } = intent as SteerCommandRequest | FollowUpCommandRequest;
      if (!content.trim() && !images?.length && !files?.length)
        throw new ClientError('invalid_request', 'Invalid input content.');
    }
    // No mutation retry, no ID regeneration and no expectedStoreId rebinding.
    return this.fetchJSON(path, responseShape, { method: 'POST', body: intent, signal });
  }
  managementStore(...args: Parameters<typeof configurationOps.managementStore>) {
    return configurationOps.managementStore.call(this, ...args);
  }

  configurationScope(...args: Parameters<typeof configurationOps.configurationScope>) {
    return configurationOps.configurationScope.call(this, ...args);
  }

  getConfiguration(...args: Parameters<typeof configurationOps.getConfiguration>) {
    return configurationOps.getConfiguration.call(this, ...args);
  }

  verifyHostMutation(...args: Parameters<typeof configurationOps.verifyHostMutation>) {
    return configurationOps.verifyHostMutation.call(this, ...args);
  }

  getHostMutation(...args: Parameters<typeof configurationOps.getHostMutation>) {
    return configurationOps.getHostMutation.call(this, ...args);
  }

  writeManagement(...args: Parameters<typeof configurationOps.writeManagement>) {
    return configurationOps.writeManagement.call(this, ...args);
  }

  getModelSettings(...args: Parameters<typeof configurationOps.getModelSettings>) {
    return configurationOps.getModelSettings.call(this, ...args);
  }

  updateModelSettings(...args: Parameters<typeof configurationOps.updateModelSettings>) {
    return configurationOps.updateModelSettings.call(this, ...args);
  }

  userMcpStore(...args: Parameters<typeof configurationOps.userMcpStore>) {
    return configurationOps.userMcpStore.call(this, ...args);
  }

  getWebSearchSettings(...args: Parameters<typeof configurationOps.getWebSearchSettings>) {
    return configurationOps.getWebSearchSettings.call(this, ...args);
  }

  saveWebSearchSettings(...args: Parameters<typeof configurationOps.saveWebSearchSettings>) {
    return configurationOps.saveWebSearchSettings.call(this, ...args);
  }

  testWebSearch(...args: Parameters<typeof configurationOps.testWebSearch>) {
    return configurationOps.testWebSearch.call(this, ...args);
  }

  getUserMcpSettings(...args: Parameters<typeof configurationOps.getUserMcpSettings>) {
    return configurationOps.getUserMcpSettings.call(this, ...args);
  }

  verifyUserMcpOperation(...args: Parameters<typeof configurationOps.verifyUserMcpOperation>) {
    return configurationOps.verifyUserMcpOperation.call(this, ...args);
  }

  updateUserMcpSettings(...args: Parameters<typeof configurationOps.updateUserMcpSettings>) {
    return configurationOps.updateUserMcpSettings.call(this, ...args);
  }

  getUserMcpOperation(...args: Parameters<typeof configurationOps.getUserMcpOperation>) {
    return configurationOps.getUserMcpOperation.call(this, ...args);
  }

  cancelUserMcpOperation(...args: Parameters<typeof configurationOps.cancelUserMcpOperation>) {
    return configurationOps.cancelUserMcpOperation.call(this, ...args);
  }

  listUserMcpTools(...args: Parameters<typeof configurationOps.listUserMcpTools>) {
    return configurationOps.listUserMcpTools.call(this, ...args);
  }

  getProviderSettings(...args: Parameters<typeof configurationOps.getProviderSettings>) {
    return configurationOps.getProviderSettings.call(this, ...args);
  }

  /** Explicit read-only network discovery. No Command, mutation or credential publication is created. */
  discoverProviderSettings(...args: Parameters<typeof configurationOps.discoverProviderSettings>) {
    return configurationOps.discoverProviderSettings.call(this, ...args);
  }

  updateProviderSettings(...args: Parameters<typeof configurationOps.updateProviderSettings>) {
    return configurationOps.updateProviderSettings.call(this, ...args);
  }

  patchConfiguration(...args: Parameters<typeof configurationOps.patchConfiguration>) {
    return configurationOps.patchConfiguration.call(this, ...args);
  }

  repairConfiguration(...args: Parameters<typeof configurationOps.repairConfiguration>) {
    return configurationOps.repairConfiguration.call(this, ...args);
  }

  putCredential(...args: Parameters<typeof configurationOps.putCredential>) {
    return configurationOps.putCredential.call(this, ...args);
  }

  revokeCredential(...args: Parameters<typeof configurationOps.revokeCredential>) {
    return configurationOps.revokeCredential.call(this, ...args);
  }

  permissionStore(...args: Parameters<typeof permissionsAndRecoveryOps.permissionStore>) {
    return permissionsAndRecoveryOps.permissionStore.call(this, ...args);
  }

  permissionRevision(...args: Parameters<typeof permissionsAndRecoveryOps.permissionRevision>) {
    return permissionsAndRecoveryOps.permissionRevision.call(this, ...args);
  }

  async verifyPermissionRead<T>(
    storeId: string,
    signal: AbortSignal | undefined,
    read: (generation: number) => Promise<T>,
    capability: 'permission_controls' | 'sessions' = 'permission_controls',
  ): Promise<T> {
    this.permissionStore(storeId, capability);
    const generation = this.connectionGeneration;
    await this.verifyConnection({ signal });
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    const result = await read(generation);
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    await this.verifyConnection({ signal });
    signal?.throwIfAborted();
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    return result;
  }

  async readPermissionFact<
    K extends
      | 'PermissionModeState'
      | 'WorkspaceTrustState'
      | 'PermissionMutation'
      | 'WorkspaceRemoval',
  >(
    path: string,
    shape: K,
    storeId: string,
    verify: (result: Responses[K]) => void | Promise<void>,
    generation: number,
    signal: AbortSignal | undefined,
  ): Promise<Responses[K]> {
    const result = await this.fetchJSON(`${path}?${new URLSearchParams({ storeId })}`, shape, {
      signal,
    });
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    await verify(result);
    return result;
  }

  readPermission<K extends 'PermissionMutation' | 'WorkspaceRemoval'>(
    path: string,
    shape: K,
    storeId: string,
    verify: (result: Responses[K]) => void | Promise<void>,
    signal?: AbortSignal,
    capability: 'permission_controls' | 'sessions' = 'permission_controls',
  ): Promise<Responses[K]> {
    return this.verifyPermissionRead(
      storeId,
      signal,
      (generation) => this.readPermissionFact(path, shape, storeId, verify, generation, signal),
      capability,
    );
  }
  readPermissionMode(...args: Parameters<typeof permissionsAndRecoveryOps.readPermissionMode>) {
    return permissionsAndRecoveryOps.readPermissionMode.call(this, ...args);
  }

  readWorkspaceTrust(...args: Parameters<typeof permissionsAndRecoveryOps.readWorkspaceTrust>) {
    return permissionsAndRecoveryOps.readWorkspaceTrust.call(this, ...args);
  }

  getPermissionMode(...args: Parameters<typeof permissionsAndRecoveryOps.getPermissionMode>) {
    return permissionsAndRecoveryOps.getPermissionMode.call(this, ...args);
  }

  getWorkspaceTrust(...args: Parameters<typeof permissionsAndRecoveryOps.getWorkspaceTrust>) {
    return permissionsAndRecoveryOps.getWorkspaceTrust.call(this, ...args);
  }

  /** Check both facts under one fresh connection fence, independently of their resource scopes. */
  getSelectionPermissions(
    ...args: Parameters<typeof permissionsAndRecoveryOps.getSelectionPermissions>
  ) {
    return permissionsAndRecoveryOps.getSelectionPermissions.call(this, ...args);
  }

  verifyPermissionMutation(
    ...args: Parameters<typeof permissionsAndRecoveryOps.verifyPermissionMutation>
  ) {
    return permissionsAndRecoveryOps.verifyPermissionMutation.call(this, ...args);
  }

  setPermission(...args: Parameters<typeof permissionsAndRecoveryOps.setPermission>) {
    return permissionsAndRecoveryOps.setPermission.call(this, ...args);
  }

  setPermissionMode(...args: Parameters<typeof permissionsAndRecoveryOps.setPermissionMode>) {
    return permissionsAndRecoveryOps.setPermissionMode.call(this, ...args);
  }

  setWorkspaceTrust(...args: Parameters<typeof permissionsAndRecoveryOps.setWorkspaceTrust>) {
    return permissionsAndRecoveryOps.setWorkspaceTrust.call(this, ...args);
  }

  listPermissionGrants(...args: Parameters<typeof permissionsAndRecoveryOps.listPermissionGrants>) {
    return permissionsAndRecoveryOps.listPermissionGrants.call(this, ...args);
  }

  listAllPermissionGrants(
    ...args: Parameters<typeof permissionsAndRecoveryOps.listAllPermissionGrants>
  ) {
    return permissionsAndRecoveryOps.listAllPermissionGrants.call(this, ...args);
  }

  clearPermissionGrants(
    ...args: Parameters<typeof permissionsAndRecoveryOps.clearPermissionGrants>
  ) {
    return permissionsAndRecoveryOps.clearPermissionGrants.call(this, ...args);
  }

  getPermissionMutation(
    ...args: Parameters<typeof permissionsAndRecoveryOps.getPermissionMutation>
  ) {
    return permissionsAndRecoveryOps.getPermissionMutation.call(this, ...args);
  }

  getWorkspace(...args: Parameters<typeof permissionsAndRecoveryOps.getWorkspace>) {
    return permissionsAndRecoveryOps.getWorkspace.call(this, ...args);
  }

  createWorkspace(...args: Parameters<typeof permissionsAndRecoveryOps.createWorkspace>) {
    return permissionsAndRecoveryOps.createWorkspace.call(this, ...args);
  }

  verifyWorkspaceRemoval(
    ...args: Parameters<typeof permissionsAndRecoveryOps.verifyWorkspaceRemoval>
  ) {
    return permissionsAndRecoveryOps.verifyWorkspaceRemoval.call(this, ...args);
  }

  removeWorkspace(...args: Parameters<typeof permissionsAndRecoveryOps.removeWorkspace>) {
    return permissionsAndRecoveryOps.removeWorkspace.call(this, ...args);
  }

  getWorkspaceRemoval(...args: Parameters<typeof permissionsAndRecoveryOps.getWorkspaceRemoval>) {
    return permissionsAndRecoveryOps.getWorkspaceRemoval.call(this, ...args);
  }

  createSession(...args: Parameters<typeof permissionsAndRecoveryOps.createSession>) {
    return permissionsAndRecoveryOps.createSession.call(this, ...args);
  }

  resumeRun(...args: Parameters<typeof permissionsAndRecoveryOps.resumeRun>) {
    return permissionsAndRecoveryOps.resumeRun.call(this, ...args);
  }

  recoverSession(...args: Parameters<typeof permissionsAndRecoveryOps.recoverSession>) {
    return permissionsAndRecoveryOps.recoverSession.call(this, ...args);
  }

  /** Reconcile only the observed root owner generation; this never resumes effects. */
  reconcileSession(...args: Parameters<typeof permissionsAndRecoveryOps.reconcileSession>) {
    return permissionsAndRecoveryOps.reconcileSession.call(this, ...args);
  }

  /** Explicit lifecycle handoff. Ordinary history reads never invoke reconciliation. */
  reconcileSessionState(
    ...args: Parameters<typeof permissionsAndRecoveryOps.reconcileSessionState>
  ) {
    return permissionsAndRecoveryOps.reconcileSessionState.call(this, ...args);
  }

  reconcileJob(...args: Parameters<typeof permissionsAndRecoveryOps.reconcileJob>) {
    return permissionsAndRecoveryOps.reconcileJob.call(this, ...args);
  }

  resumeJobReport(...args: Parameters<typeof permissionsAndRecoveryOps.resumeJobReport>) {
    return permissionsAndRecoveryOps.resumeJobReport.call(this, ...args);
  }

  listOutputLibrary(...args: Parameters<typeof permissionsAndRecoveryOps.listOutputLibrary>) {
    return permissionsAndRecoveryOps.listOutputLibrary.call(this, ...args);
  }

  removeOutputLibraryFile(
    ...args: Parameters<typeof permissionsAndRecoveryOps.removeOutputLibraryFile>
  ) {
    return permissionsAndRecoveryOps.removeOutputLibraryFile.call(this, ...args);
  }

  queryOutputFiles(...args: Parameters<typeof permissionsAndRecoveryOps.queryOutputFiles>) {
    return permissionsAndRecoveryOps.queryOutputFiles.call(this, ...args);
  }

  /** UI PDF page from local bytes or a verified session artifact reference. */
  renderLocalPdfSnapshot(
    ...args: Parameters<typeof permissionsAndRecoveryOps.renderLocalPdfSnapshot>
  ) {
    return permissionsAndRecoveryOps.renderLocalPdfSnapshot.call(this, ...args);
  }

  renderOutputPdfPage(...args: Parameters<typeof sessionInputOps.renderOutputPdfPage>) {
    return sessionInputOps.renderOutputPdfPage.call(this, ...args);
  }

  resolveOutputFile(...args: Parameters<typeof sessionInputOps.resolveOutputFile>) {
    return sessionInputOps.resolveOutputFile.call(this, ...args);
  }

  retryOutputCollection(...args: Parameters<typeof sessionInputOps.retryOutputCollection>) {
    return sessionInputOps.retryOutputCollection.call(this, ...args);
  }

  prepareInputFromOutput(...args: Parameters<typeof sessionInputOps.prepareInputFromOutput>) {
    return sessionInputOps.prepareInputFromOutput.call(this, ...args);
  }

  prepareWorkingInputs(...args: Parameters<typeof sessionInputOps.prepareWorkingInputs>) {
    return sessionInputOps.prepareWorkingInputs.call(this, ...args);
  }

  /** Stream only to a temporary host-owned sink. The sink must verify the full SHA before publication. */
  readOutputFileStream(...args: Parameters<typeof sessionInputOps.readOutputFileStream>) {
    return sessionInputOps.readOutputFileStream.call(this, ...args);
  }

  /** The caller supplies the exact reference from an admitted user message. */
  readInputFileStream(...args: Parameters<typeof sessionInputOps.readInputFileStream>) {
    return sessionInputOps.readInputFileStream.call(this, ...args);
  }

  async openArtifactStream<
    Reference extends {
      id: string;
      storeId: string;
      sessionId: string;
      hash: string;
      size: string;
      mediaType: string;
      scope: { kind: string; id: string };
    },
  >(storeId: string, expected: Reference, signal?: AbortSignal) {
    const generation = this.connectionGeneration;
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort, { once: true });
    this.controllers.add(controller);
    let response: Response | undefined;
    const cleanup = async () => {
      controller.abort();
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
      this.controllers.delete(controller);
      signal?.removeEventListener('abort', abort);
    };
    try {
      const query = new URLSearchParams({
        storeId,
        scopeKind: expected.scope.kind,
        scopeId: expected.scope.id,
      });
      response = await fetch(
        `${this.endpoint}/v1/sessions/${encodeURIComponent(expected.sessionId)}/artifacts/${encodeURIComponent(expected.id)}?${query}`,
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
      if (
        response.headers.get('x-artifact-id') !== expected.id ||
        response.headers.get('x-artifact-store-id') !== expected.storeId ||
        response.headers.get('x-artifact-hash') !== expected.hash ||
        response.headers.get('x-artifact-size') !== expected.size ||
        response.headers.get('content-type') !== expected.mediaType ||
        response.headers.get('cache-control') !== 'no-store' ||
        !response.body
      )
        throw new ClientError('artifact_metadata_mismatch');
      const body = response.body;
      let consumed = false;
      const client = this;
      return {
        reference: expected,
        cancel: cleanup,
        content: {
          async *[Symbol.asyncIterator]() {
            if (consumed) throw new ClientError('artifact_stream_consumed');
            consumed = true;
            const reader = body.getReader();
            let size = 0n;
            try {
              for (;;) {
                controller.signal.throwIfAborted();
                if (generation !== client.connectionGeneration)
                  throw new ClientError('connection_superseded');
                const item = await reader.read();
                if (item.done) break;
                size += BigInt(item.value.byteLength);
                if (size > BigInt(expected.size))
                  throw new ClientError('artifact_content_mismatch');
                yield item.value;
              }
              controller.signal.throwIfAborted();
              if (generation !== client.connectionGeneration)
                throw new ClientError('connection_superseded');
              if (size !== BigInt(expected.size))
                throw new ClientError('artifact_content_mismatch');
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
              await cleanup();
            }
          },
        },
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }
  uploadInputFile(...args: Parameters<typeof sessionInputOps.uploadInputFile>) {
    return sessionInputOps.uploadInputFile.call(this, ...args);
  }

  getInputFileImport(...args: Parameters<typeof sessionInputOps.getInputFileImport>) {
    return sessionInputOps.getInputFileImport.call(this, ...args);
  }

  releaseInputFileImport(...args: Parameters<typeof sessionInputOps.releaseInputFileImport>) {
    return sessionInputOps.releaseInputFileImport.call(this, ...args);
  }

  uploadInputImage(...args: Parameters<typeof sessionInputOps.uploadInputImage>) {
    return sessionInputOps.uploadInputImage.call(this, ...args);
  }

  startRun(...args: Parameters<typeof sessionInputOps.startRun>) {
    return sessionInputOps.startRun.call(this, ...args);
  }

  cancelCommand(...args: Parameters<typeof sessionInputOps.cancelCommand>) {
    return sessionInputOps.cancelCommand.call(this, ...args);
  }

  cancelRun(...args: Parameters<typeof sessionInputOps.cancelRun>) {
    return sessionInputOps.cancelRun.call(this, ...args);
  }

  cancelExecution(...args: Parameters<typeof sessionInputOps.cancelExecution>) {
    return sessionInputOps.cancelExecution.call(this, ...args);
  }

  cancelSession(...args: Parameters<typeof sessionInputOps.cancelSession>) {
    return sessionInputOps.cancelSession.call(this, ...args);
  }

  getView(...args: Parameters<typeof sessionInputOps.getView>) {
    return sessionInputOps.getView.call(this, ...args);
  }

  /** Observe the current physical execution directory without changing Session membership. */
  getSessionExecutionRoot(...args: Parameters<typeof sessionInputOps.getSessionExecutionRoot>) {
    return sessionInputOps.getSessionExecutionRoot.call(this, ...args);
  }

  getSessionState(...args: Parameters<typeof sessionInputOps.getSessionState>) {
    return sessionInputOps.getSessionState.call(this, ...args);
  }

  /** Local managed-plugin observations; does not contact a provider or grant authorization. */
  getPluginReadiness(...args: Parameters<typeof sessionInputOps.getPluginReadiness>) {
    return sessionInputOps.getPluginReadiness.call(this, ...args);
  }

  /** Read knowledge and optional manual Workflow metadata; never activates or authorizes a Skill. */
  readUserSkillDocument(...args: Parameters<typeof sessionInputOps.readUserSkillDocument>) {
    return sessionInputOps.readUserSkillDocument.call(this, ...args);
  }

  listUserSkills(...args: Parameters<typeof sessionInputOps.listUserSkills>) {
    return sessionInputOps.listUserSkills.call(this, ...args);
  }

  /** Read knowledge and optional manual Workflow metadata; never activates or authorizes a Skill. */
  listSkills(...args: Parameters<typeof sessionInputOps.listSkills>) {
    return sessionInputOps.listSkills.call(this, ...args);
  }

  listAllSkills(...args: Parameters<typeof sessionInputOps.listAllSkills>) {
    return sessionInputOps.listAllSkills.call(this, ...args);
  }

  /** Read actual host composition without creating work or changing the observation stream. */
  getHostStatus(...args: Parameters<typeof sessionInputOps.getHostStatus>) {
    return sessionInputOps.getHostStatus.call(this, ...args);
  }

  async readExport<K extends keyof Responses>(
    sessionId: string,
    operation: 'manifest' | 'records' | 'text' | 'verify',
    requestShape: Parameters<typeof validateRequest>[0],
    responseShape: K,
    input: BeginSessionExportQuery & { manifest?: SessionExportManifest },
    options: { signal?: AbortSignal },
  ): Promise<Responses[K]> {
    this.requireCapability('session_exports');
    const query = structuredClone(input),
      generation = this.connectionGeneration;
    validateRequest(requestShape, query);
    if (query.storeId !== this.lastServer!.storeId)
      throw new ClientError('store_identity_mismatch');
    if (query.manifest) verifySessionExportManifest(query.manifest, query.storeId, sessionId);
    const response = await this.fetchJSON(
      `/v1/sessions/${encodeURIComponent(sessionId)}/export/${operation}?${sessionExportParameters(query)}`,
      responseShape,
      options,
    );
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    return response;
  }
  beginSessionExport(...args: Parameters<typeof sessionManagementOps.beginSessionExport>) {
    return sessionManagementOps.beginSessionExport.call(this, ...args);
  }

  readSessionExportPage(...args: Parameters<typeof sessionManagementOps.readSessionExportPage>) {
    return sessionManagementOps.readSessionExportPage.call(this, ...args);
  }

  readSessionExportText(...args: Parameters<typeof sessionManagementOps.readSessionExportText>) {
    return sessionManagementOps.readSessionExportText.call(this, ...args);
  }

  verifySessionExport(...args: Parameters<typeof sessionManagementOps.verifySessionExport>) {
    return sessionManagementOps.verifySessionExport.call(this, ...args);
  }

  /** Explicit raw-record stream; media are original-scope references, never a backup claim. */
  exportSession(...args: Parameters<typeof sessionManagementOps.exportSession>) {
    return sessionManagementOps.exportSession.call(this, ...args);
  }

  getContextEstimate(...args: Parameters<typeof sessionManagementOps.getContextEstimate>) {
    return sessionManagementOps.getContextEstimate.call(this, ...args);
  }

  getContext(...args: Parameters<typeof sessionManagementOps.getContext>) {
    return sessionManagementOps.getContext.call(this, ...args);
  }

  rewind(...args: Parameters<typeof sessionManagementOps.rewind>) {
    return sessionManagementOps.rewind.call(this, ...args);
  }

  compressContext(...args: Parameters<typeof sessionManagementOps.compressContext>) {
    return sessionManagementOps.compressContext.call(this, ...args);
  }

  resetCompressionContext(
    ...args: Parameters<typeof sessionManagementOps.resetCompressionContext>
  ) {
    return sessionManagementOps.resetCompressionContext.call(this, ...args);
  }

  maintainContext(...args: Parameters<typeof sessionManagementOps.maintainContext>) {
    return sessionManagementOps.maintainContext.call(this, ...args);
  }

  forkSession(...args: Parameters<typeof sessionManagementOps.forkSession>) {
    return sessionManagementOps.forkSession.call(this, ...args);
  }

  renameSession(...args: Parameters<typeof sessionManagementOps.renameSession>) {
    return sessionManagementOps.renameSession.call(this, ...args);
  }

  deleteSession(...args: Parameters<typeof sessionManagementOps.deleteSession>) {
    return sessionManagementOps.deleteSession.call(this, ...args);
  }

  manageSession(...args: Parameters<typeof sessionManagementOps.manageSession>) {
    return sessionManagementOps.manageSession.call(this, ...args);
  }

  includeResult(...args: Parameters<typeof sessionManagementOps.includeResult>) {
    return sessionManagementOps.includeResult.call(this, ...args);
  }

  steer(...args: Parameters<typeof sessionManagementOps.steer>) {
    return sessionManagementOps.steer.call(this, ...args);
  }

  followUp(...args: Parameters<typeof sessionManagementOps.followUp>) {
    return sessionManagementOps.followUp.call(this, ...args);
  }

  listPendingInputs(...args: Parameters<typeof sessionManagementOps.listPendingInputs>) {
    return sessionManagementOps.listPendingInputs.call(this, ...args);
  }

  getPendingInputQueue(...args: Parameters<typeof sessionManagementOps.getPendingInputQueue>) {
    return sessionManagementOps.getPendingInputQueue.call(this, ...args);
  }

  withdrawPendingInput(...args: Parameters<typeof sessionManagementOps.withdrawPendingInput>) {
    return sessionManagementOps.withdrawPendingInput.call(this, ...args);
  }

  reorderPendingInputs(...args: Parameters<typeof sessionManagementOps.reorderPendingInputs>) {
    return sessionManagementOps.reorderPendingInputs.call(this, ...args);
  }

  mutatePendingInputQueue(
    ...args: Parameters<typeof sessionManagementOps.mutatePendingInputQueue>
  ) {
    return sessionManagementOps.mutatePendingInputQueue.call(this, ...args);
  }

  listInteractions(...args: Parameters<typeof sessionManagementOps.listInteractions>) {
    return sessionManagementOps.listInteractions.call(this, ...args);
  }

  getInteraction(...args: Parameters<typeof sessionManagementOps.getInteraction>) {
    return sessionManagementOps.getInteraction.call(this, ...args);
  }

  answerInteraction(...args: Parameters<typeof sessionManagementOps.answerInteraction>) {
    return sessionManagementOps.answerInteraction.call(this, ...args);
  }

  getCommand(...args: Parameters<typeof sessionManagementOps.getCommand>) {
    return sessionManagementOps.getCommand.call(this, ...args);
  }

  getRun(...args: Parameters<typeof sessionManagementOps.getRun>) {
    return sessionManagementOps.getRun.call(this, ...args);
  }

  getExecution(...args: Parameters<typeof sessionManagementOps.getExecution>) {
    return sessionManagementOps.getExecution.call(this, ...args);
  }

  openTrajectory(...args: Parameters<typeof historyOps.openTrajectory>) {
    return historyOps.openTrajectory.call(this, ...args);
  }

  readTrajectoryEvents(...args: Parameters<typeof historyOps.readTrajectoryEvents>) {
    return historyOps.readTrajectoryEvents.call(this, ...args);
  }

  openTrajectoryEvidence(...args: Parameters<typeof historyOps.openTrajectoryEvidence>) {
    return historyOps.openTrajectoryEvidence.call(this, ...args);
  }

  readTrajectoryEvidenceChunk(...args: Parameters<typeof historyOps.readTrajectoryEvidenceChunk>) {
    return historyOps.readTrajectoryEvidenceChunk.call(this, ...args);
  }

  closeTrajectoryEvidence(...args: Parameters<typeof historyOps.closeTrajectoryEvidence>) {
    return historyOps.closeTrajectoryEvidence.call(this, ...args);
  }

  listSessionLogs(...args: Parameters<typeof historyOps.listSessionLogs>) {
    return historyOps.listSessionLogs.call(this, ...args);
  }

  listModelInputs(...args: Parameters<typeof historyOps.listModelInputs>) {
    return historyOps.listModelInputs.call(this, ...args);
  }

  getModelInput(...args: Parameters<typeof historyOps.getModelInput>) {
    return historyOps.getModelInput.call(this, ...args);
  }

  getWebSearchEvidence(...args: Parameters<typeof historyOps.getWebSearchEvidence>) {
    return historyOps.getWebSearchEvidence.call(this, ...args);
  }

  getModelOutput(...args: Parameters<typeof historyOps.getModelOutput>) {
    return historyOps.getModelOutput.call(this, ...args);
  }

  listExecutionOutput(...args: Parameters<typeof historyOps.listExecutionOutput>) {
    return historyOps.listExecutionOutput.call(this, ...args);
  }

  listMessages(...args: Parameters<typeof historyOps.listMessages>) {
    return historyOps.listMessages.call(this, ...args);
  }

  readMessageText(...args: Parameters<typeof historyOps.readMessageText>) {
    return historyOps.readMessageText.call(this, ...args);
  }

  listSessionHistoryEntries(...args: Parameters<typeof historyOps.listSessionHistoryEntries>) {
    return historyOps.listSessionHistoryEntries.call(this, ...args);
  }

  readConversationWindow(...args: Parameters<typeof historyOps.readConversationWindow>) {
    return historyOps.readConversationWindow.call(this, ...args);
  }

  listMessageChanges(...args: Parameters<typeof historyOps.listMessageChanges>) {
    return historyOps.listMessageChanges.call(this, ...args);
  }

  listBackgroundExecutions(
    ...args: Parameters<typeof directoryAndFilesOps.listBackgroundExecutions>
  ) {
    return directoryAndFilesOps.listBackgroundExecutions.call(this, ...args);
  }

  listAllBackgroundExecutions(
    ...args: Parameters<typeof directoryAndFilesOps.listAllBackgroundExecutions>
  ) {
    return directoryAndFilesOps.listAllBackgroundExecutions.call(this, ...args);
  }

  listWorkspaceDirectory(...args: Parameters<typeof directoryAndFilesOps.listWorkspaceDirectory>) {
    return directoryAndFilesOps.listWorkspaceDirectory.call(this, ...args);
  }

  listSessionDirectory(...args: Parameters<typeof directoryAndFilesOps.listSessionDirectory>) {
    return directoryAndFilesOps.listSessionDirectory.call(this, ...args);
  }

  listAllWorkspaces(...args: Parameters<typeof directoryAndFilesOps.listAllWorkspaces>) {
    return directoryAndFilesOps.listAllWorkspaces.call(this, ...args);
  }

  listAllSessionDirectory(
    ...args: Parameters<typeof directoryAndFilesOps.listAllSessionDirectory>
  ) {
    return directoryAndFilesOps.listAllSessionDirectory.call(this, ...args);
  }

  listAllSessions(...args: Parameters<typeof directoryAndFilesOps.listAllSessions>) {
    return directoryAndFilesOps.listAllSessions.call(this, ...args);
  }

  listWorkspaces(...args: Parameters<typeof directoryAndFilesOps.listWorkspaces>) {
    return directoryAndFilesOps.listWorkspaces.call(this, ...args);
  }

  listSessions(...args: Parameters<typeof directoryAndFilesOps.listSessions>) {
    return directoryAndFilesOps.listSessions.call(this, ...args);
  }

  /** Reads immutable scoped content; it never acknowledges or advances an event cursor. */
  readArtifact(...args: Parameters<typeof directoryAndFilesOps.readArtifact>) {
    return directoryAndFilesOps.readArtifact.call(this, ...args);
  }

  readInteractionAttachment(
    ...args: Parameters<typeof directoryAndFilesOps.readInteractionAttachment>
  ) {
    return directoryAndFilesOps.readInteractionAttachment.call(this, ...args);
  }

  listFileCheckpoints(...args: Parameters<typeof directoryAndFilesOps.listFileCheckpoints>) {
    return directoryAndFilesOps.listFileCheckpoints.call(this, ...args);
  }

  getFileCheckpoint(...args: Parameters<typeof directoryAndFilesOps.getFileCheckpoint>) {
    return directoryAndFilesOps.getFileCheckpoint.call(this, ...args);
  }

  getFileRestoreStatus(...args: Parameters<typeof directoryAndFilesOps.getFileRestoreStatus>) {
    return directoryAndFilesOps.getFileRestoreStatus.call(this, ...args);
  }

  getFileCheckpointRecoveryBoundary(
    ...args: Parameters<typeof directoryAndFilesOps.getFileCheckpointRecoveryBoundary>
  ) {
    return directoryAndFilesOps.getFileCheckpointRecoveryBoundary.call(this, ...args);
  }

  listExtensions(...args: Parameters<typeof directoryAndFilesOps.listExtensions>) {
    return directoryAndFilesOps.listExtensions.call(this, ...args);
  }

  queryExtension(...args: Parameters<typeof directoryAndFilesOps.queryExtension>) {
    return directoryAndFilesOps.queryExtension.call(this, ...args);
  }

  invokeExtension(...args: Parameters<typeof directoryAndFilesOps.invokeExtension>) {
    return directoryAndFilesOps.invokeExtension.call(this, ...args);
  }

  /** One observation stream. A successful callback is the application acknowledgement. */
  async observe(options: ObserveOptions): Promise<void> {
    this.requireCapability('events');
    if (this.observing) throw new ClientError('observation_already_active');
    const sessions = [...new Set(options.sessionIds ?? [])].sort();
    if (sessions.length > 32) throw new ClientError('invalid_observation_scope');
    const scope = JSON.stringify(sessions);
    if (
      this.observationScope !== undefined &&
      this.observationScope !== scope &&
      !options.cursor &&
      !options.startAfter
    )
      throw new ClientError('scope_checkpoint_required');
    if (options.cursor && options.startAfter) throw new ClientError('invalid_observation_start');
    const previous = this.observationScope === scope ? this.applied : undefined;
    const initial = options.startAfter ??
      options.cursor ??
      previous ?? {
        storeId: this.lastServer!.storeId!,
        sequence: '0',
      };
    if (!initial.storeId || initial.storeId !== this.lastServer?.storeId)
      throw new ClientError('store_identity_mismatch');
    parseCursorSequence(initial.sequence);
    if (
      options.startAfter &&
      previous &&
      parseCursorSequence(initial.sequence) < parseCursorSequence(previous.sequence)
    )
      throw new ClientError('observation_start_regressed');
    const retryDelay = options.retryDelayMs ?? 250;
    if (!Number.isSafeInteger(retryDelay) || retryDelay < 0 || retryDelay > 60_000)
      throw new ClientError('invalid_retry_delay');
    this.observationScope = scope;
    this.applied = options.startAfter ? (previous ? { ...previous } : undefined) : { ...initial };
    let scanCursor = { ...initial };
    this.observing = true;
    const controller = new AbortController();
    const abort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', abort, { once: true });
    this.controllers.add(controller);
    try {
      let reconnect = false;
      while (true) {
        options.signal?.throwIfAborted();
        controller.signal.throwIfAborted();
        if (reconnect) {
          const info = await this.fetchJSON('/v1/server', 'ServerInfo', {
            signal: controller.signal,
          });
          this.connected = false;
          admit(info, this.expected);
          if (
            this.bootstrap &&
            (info.instanceId !== this.bootstrap.instanceId ||
              info.buildId !== this.bootstrap.buildId ||
              !sameProfile(info.profile, this.bootstrap.profile))
          )
            throw new ClientError('bootstrap_identity_mismatch');
          this.lastServer = structuredClone(info);
          this.connected = true;
          if (info.storeId !== scanCursor.storeId) {
            try {
              await options.onReset?.('store_changed');
            } catch {
              throw new ClientError('event_application_failed');
            }
            return;
          }
          if (info.dataAvailability !== 'available') throw new ClientError('data_unavailable');
        }
        const query: URLSearchParams = new URLSearchParams({
          storeId: scanCursor.storeId,
          after: scanCursor.sequence,
        });
        for (const sessionId of sessions) query.append('sessionId', sessionId);
        let ready = false;
        try {
          const subscribe = (endpoint: string) =>
            fetch(`${endpoint}/v1/events?${query}`, {
              redirect: 'error',
              signal: controller.signal,
              headers: { authorization: `Bearer ${this.token}`, accept: 'text/event-stream' },
            });
          const response = this.eventEndpoint
            ? await subscribe(this.eventEndpoint).then(
                async (candidate) => {
                  if (candidate.status !== 503) return candidate;
                  await candidate.body?.cancel().catch(() => {});
                  controller.signal.throwIfAborted();
                  return subscribe(this.endpoint);
                },
                () => {
                  controller.signal.throwIfAborted();
                  return subscribe(this.endpoint);
                },
              )
            : await subscribe(this.endpoint);
          if (!response.ok) {
            const problem = decodeResponse('Problem', await this.responseJSON(response));
            if (response.status === 410) {
              try {
                await options.onReset?.(problem.code);
              } catch {
                throw new ClientError('event_application_failed');
              }
              return;
            }
            throw new ClientError(problem.code, problem.message, response.status, problem);
          }
          if (
            !response.body ||
            !response.headers.get('content-type')?.startsWith('text/event-stream')
          )
            throw new ClientError('invalid_sse_response');
          const stream: AsyncGenerator<SSEEvent> = readSSE(response.body, {
            signal: controller.signal,
          });
          for await (const event of stream) {
            if (event.event === 'heartbeat') continue;
            if (event.event === 'reset') {
              try {
                await options.onReset?.('server_reset');
              } catch {
                throw new ClientError('event_application_failed');
              }
              return;
            }
            let value: unknown;
            try {
              value = JSON.parse(event.data);
            } catch {
              throw new ClientError('invalid_sse_response');
            }
            if (event.event === 'ready') {
              const frame = decodeResponse('StreamReady', value);
              if (
                event.id !== undefined ||
                frame.storeId !== scanCursor.storeId ||
                validateCursorBounds({
                  sequence: scanCursor.sequence,
                  replayFloor: frame.replayFloor,
                  lastChangeCursor: frame.highWaterCursor,
                }) !== 'valid'
              )
                throw new ClientError('invalid_sse_ready');
              try {
                await options.onReady?.(frame);
              } catch {
                throw new ClientError('event_application_failed');
              }
              controller.signal.throwIfAborted();
              ready = true;
              continue;
            }
            if (!ready) throw new ClientError('sse_not_ready');
            if (event.event === 'change') {
              const change = decodeResponse('Change', value);
              if (event.id === undefined || event.id !== change.cursor)
                throw new ClientError('invalid_sse_cursor');
              const next = parseCursorSequence(event.id);
              if (next < parseCursorSequence(scanCursor.sequence))
                throw new ClientError('sse_cursor_regressed');
              try {
                await options.onChange(change);
              } catch {
                throw new ClientError('event_application_failed');
              }
              scanCursor = { storeId: scanCursor.storeId, sequence: event.id };
              this.applied = { ...scanCursor };
            } else if (event.event === 'checkpoint') {
              const checkpoint = decodeResponse('StreamCheckpoint', value);
              if (
                checkpoint.storeId !== scanCursor.storeId ||
                event.id !== checkpoint.cursor ||
                parseCursorSequence(checkpoint.cursor) < parseCursorSequence(scanCursor.sequence)
              )
                throw new ClientError('invalid_sse_cursor');
              try {
                await options.onCheckpoint?.(checkpoint);
              } catch {
                throw new ClientError('event_application_failed');
              }
              scanCursor = { storeId: checkpoint.storeId, sequence: checkpoint.cursor };
              this.applied = { ...scanCursor };
            } else throw new ClientError('sse_resync_required');
          }
        } catch (error) {
          if (error instanceof SSEParseError || error instanceof RangeError)
            throw new ClientError('invalid_sse_response');
          if (
            controller.signal.aborted ||
            error instanceof ClientError ||
            options.reconnect === false
          )
            throw error;
          // Transport failure alone never implies an execution cancellation or safe mutation retry.
        }
        if (options.reconnect === false) return;
        controller.signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const aborted = () => {
            clearTimeout(timer);
            reject(controller.signal.reason);
          };
          const timer = setTimeout(
            () => {
              controller.signal.removeEventListener('abort', aborted);
              resolve();
            },
            retryDelay + Math.floor(Math.random() * Math.max(1, retryDelay / 4)),
          );
          controller.signal.addEventListener('abort', aborted, { once: true });
        });
        reconnect = true;
      }
    } finally {
      this.observing = false;
      this.controllers.delete(controller);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  disposeNetwork(): void {
    this.connected = false;
    this.connectionGeneration++;
    for (const controller of this.controllers)
      controller.abort(new ClientError('network_disposed'));
    this.controllers.clear();
  }
}
