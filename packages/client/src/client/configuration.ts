import { ClientError, validateRequest } from '../decode';
import type {
  ConfigurationPatchRequest,
  ConfigurationRepairRequest,
  CredentialPutRequest,
  CredentialRevokeRequest,
  HostMutation,
  ModelSettingsRequest,
  ProviderDiscoveryRequest,
  ProviderSettingsRequest,
  UserMcpOperationResult,
  UserMcpSettingsRequest,
  WebSearchSettingsRequest,
  WebSearchTestRequest,
} from '../generated/api';
import { canonicalModelBody } from '../model-input';
import type { AgentClient } from './core';

export function managementStore(
  this: AgentClient,
  storeId?: string,
  diagnostic = false,
  capability: 'configuration_management' | 'web_search_settings' = 'configuration_management',
): void {
  this.requireConnection(!diagnostic);
  if (!this.lastServer!.capabilities.includes(capability))
    throw new ClientError('capability_unavailable');
  if (this.lastServer!.dataAvailability === 'available') {
    validateRequest('HostMutationQuery', { storeId });
    if (storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
  } else if (!diagnostic || storeId !== undefined) throw new ClientError('data_unavailable');
}

export function configurationScope(
  this: AgentClient,
  scope: 'user' | 'workspace',
  workspaceId?: string,
): void {
  if (
    (scope !== 'user' && scope !== 'workspace') ||
    (scope === 'user' ? workspaceId !== undefined : workspaceId === undefined)
  )
    throw new ClientError('invalid_request');
}

export async function getConfiguration(
  this: AgentClient,
  scope: 'user' | 'workspace',
  options: { storeId?: string; workspaceId?: string; signal?: AbortSignal },
) {
  const { signal, ...parameters } = options;
  const query = structuredClone(parameters);
  validateRequest('ConfigurationReadQuery', query);
  this.configurationScope(scope, query.workspaceId);
  this.managementStore(query.storeId, scope === 'user');
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(
    `/v1/config/${scope}?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined) as [string, string][])}`,
    'ConfigurationView',
    { signal },
  );
  if (
    generation !== this.connectionGeneration ||
    result.storeId !== query.storeId ||
    result.scope !== scope ||
    result.workspaceId !== query.workspaceId
  )
    throw new ClientError('configuration_scope_mismatch');
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export function verifyHostMutation(
  this: AgentClient,
  result: HostMutation,
  storeId: string,
  commandId: string,
): void {
  if (result.originStoreId !== storeId || result.commandId !== commandId)
    throw new ClientError('host_mutation_scope_mismatch');
  this.configurationScope(result.scope, result.workspaceId);
  const configuration =
    result.kind.startsWith('config.') ||
    result.kind === 'model_settings.update' ||
    result.kind === 'provider_settings.update';
  if ((result.kind === 'model_settings.update') !== (result.modelSettings !== undefined))
    throw new ClientError('invalid_response');
  if ((result.kind === 'provider_settings.update') !== (result.providerSettings !== undefined))
    throw new ClientError('invalid_response');
  if (configuration !== (typeof result.ifMatch === 'string'))
    throw new ClientError('invalid_response');
  if (result.credentialOwner !== undefined && !result.kind.startsWith('credential.'))
    throw new ClientError('invalid_response');
  if (!configuration && result.scope !== 'user') throw new ClientError('invalid_response');
  const receipt = result.receipt as Record<string, unknown>;
  const keys = Object.keys(receipt).sort().join(',');
  if (result.state === 'pending') {
    if (keys !== '') throw new ClientError('invalid_response');
  } else if (result.state === 'applied') {
    const provider = result.kind === 'provider_settings.update';
    if (
      receipt.status !== 'applied' ||
      keys !==
        (provider
          ? `configurationState,credentialState,etag,${receipt.opaqueRef === undefined ? '' : 'opaqueRef,'}status`
          : configuration
            ? result.kind === 'model_settings.update' && receipt.postReadSet !== undefined
              ? 'etag,postReadSet,status'
              : 'etag,status'
            : 'opaqueRef,persistence,status')
    )
      throw new ClientError('invalid_response');
    if (configuration && typeof receipt.etag !== 'string')
      throw new ClientError('invalid_response');
    if (receipt.postReadSet !== undefined) {
      const proof = receipt.postReadSet as Record<string, unknown>;
      if (
        result.kind !== 'model_settings.update' ||
        !proof ||
        typeof proof !== 'object' ||
        Array.isArray(proof) ||
        Object.keys(proof).sort().join(',') !==
          'effectiveDigest,explicitDigest,userEtag,workspaceEtag' ||
        ['effectiveDigest', 'explicitDigest', 'userEtag'].some(
          (key) => typeof proof[key] !== 'string' || !/^[a-f0-9]{64}$/.test(proof[key] as string),
        ) ||
        proof.userEtag !== receipt.etag ||
        (result.scope === 'user'
          ? proof.workspaceEtag !== null
          : typeof proof.workspaceEtag !== 'string' || !/^[a-f0-9]{64}$/.test(proof.workspaceEtag))
      )
        throw new ClientError('invalid_response');
    }
  } else if (
    receipt.status !== result.state ||
    keys !==
      (result.kind === 'provider_settings.update'
        ? `code,configurationState,credentialState,${receipt.opaqueRef === undefined ? '' : 'opaqueRef,'}status`
        : 'code,status')
  )
    throw new ClientError('invalid_response');
  if (result.kind === 'provider_settings.update' && result.state !== 'pending') {
    if (
      (receipt.credentialState === 'stored') !== (typeof receipt.opaqueRef === 'string') ||
      (result.state === 'failed' &&
        (receipt.credentialState === 'outcome_unknown' ||
          receipt.configurationState === 'outcome_unknown')) ||
      (result.state === 'outcome_unknown' &&
        receipt.credentialState !== 'outcome_unknown' &&
        receipt.configurationState !== 'outcome_unknown')
    )
      throw new ClientError('invalid_response');
  }
}

export async function getHostMutation(
  this: AgentClient,
  commandId: string,
  options: { storeId: string; signal?: AbortSignal },
) {
  const storeId = options.storeId;
  this.managementStore(storeId);
  validateRequest('CredentialRevokeRequest', { commandId, expectedStoreId: storeId });
  const { signal, ...query } = options;
  validateRequest('HostMutationQuery', query);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(
    `/v1/host-mutations/${encodeURIComponent(commandId)}?${new URLSearchParams({ storeId })}`,
    'HostMutation',
    { signal },
  );
  this.verifyHostMutation(result, storeId, commandId);
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export async function writeManagement(
  this: AgentClient,
  path: string,
  shape:
    | 'WebSearchSettingsRequest'
    | 'ModelSettingsRequest'
    | 'ProviderSettingsRequest'
    | 'ConfigurationPatchRequest'
    | 'ConfigurationRepairRequest'
    | 'CredentialPutRequest'
    | 'CredentialRevokeRequest',
  kind: HostMutation['kind'],
  input:
    | WebSearchSettingsRequest
    | ModelSettingsRequest
    | ProviderSettingsRequest
    | ConfigurationPatchRequest
    | ConfigurationRepairRequest
    | CredentialPutRequest
    | CredentialRevokeRequest,
  scope: 'user' | 'workspace',
  method: 'PATCH' | 'POST' | 'PUT',
  signal?: AbortSignal,
  opaqueRef?: string,
) {
  const intent = structuredClone(input);
  validateRequest(shape, intent);
  if (
    'expectedReadSet' in intent &&
    (scope === 'user'
      ? intent.expectedReadSet.workspaceEtag !== null
      : intent.expectedReadSet.workspaceEtag === null)
  )
    throw new ClientError('invalid_request');
  this.configurationScope(scope, 'workspaceId' in intent ? intent.workspaceId : undefined);
  this.managementStore(
    intent.expectedStoreId,
    false,
    shape === 'WebSearchSettingsRequest' ? 'web_search_settings' : 'configuration_management',
  );
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(path, 'HostMutation', {
    method,
    body: intent,
    signal,
  }).catch((error: unknown) => {
    if (!(error instanceof ClientError) || error.status === undefined)
      throw new ClientError('network_outcome_unknown');
    throw error;
  });
  try {
    this.verifyHostMutation(result, intent.expectedStoreId, intent.commandId);
    if (
      result.kind !== kind ||
      (kind.startsWith('credential.') &&
        (result.credentialOwner ?? 'profile') !==
          ('credentialOwner' in intent ? (intent.credentialOwner ?? 'profile') : 'profile')) ||
      result.scope !== scope ||
      result.workspaceId !== ('workspaceId' in intent ? intent.workspaceId : undefined) ||
      result.ifMatch !==
        ('expectedReadSet' in intent
          ? scope === 'user'
            ? intent.expectedReadSet.userEtag
            : intent.expectedReadSet.workspaceEtag
          : 'ifMatch' in intent
            ? intent.ifMatch
            : undefined) ||
      ('operation' in intent &&
        'expectedReadSet' in intent &&
        canonicalModelBody(
          kind === 'provider_settings.update' ? result.providerSettings : result.modelSettings,
        ) !==
          canonicalModelBody({
            expectedReadSet: intent.expectedReadSet,
            operation: intent.operation,
          }))
    )
      throw new ClientError('host_mutation_scope_mismatch');
    if (
      opaqueRef &&
      result.state === 'applied' &&
      (result.receipt as Record<string, unknown>).opaqueRef !== opaqueRef
    )
      throw new ClientError('host_mutation_scope_mismatch');
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    await this.verifyConnection({ signal });
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  } catch {
    throw new ClientError('network_outcome_unknown');
  }
  return result;
}

export async function getModelSettings(
  this: AgentClient,
  scope: 'user' | 'workspace',
  options: {
    storeId: string;
    workspaceId?: string;
    includeModelBinding?: 'true';
    checkModelCredential?: 'true';
    credentialModelId?: string;
    signal?: AbortSignal;
  },
) {
  const { signal, ...parameters } = options;
  const query = structuredClone(parameters);
  validateRequest('ModelSettingsReadQuery', query);
  this.configurationScope(scope, query.workspaceId);
  this.managementStore(query.storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(
    `/v1/config/${scope}/models?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined) as [string, string][])}`,
    'ModelSettingsView',
    { signal },
  );
  if (
    result.storeId !== query.storeId ||
    result.scope !== scope ||
    result.workspaceId !== query.workspaceId
  )
    throw new ClientError('configuration_scope_mismatch');
  if (
    result.readSet &&
    (scope === 'user'
      ? result.readSet.workspaceEtag !== null
      : result.readSet.workspaceEtag === null)
  )
    throw new ClientError('invalid_response');
  if (
    result.models.some(
      (model, index) =>
        result.models.findIndex((other) => other.id === model.id) !== index ||
        model.configured !== (model.diagnostics.length === 0),
    )
  )
    throw new ClientError('invalid_response');
  if (
    result.credentialReadiness &&
    (query.checkModelCredential !== 'true' ||
      result.credentialReadiness.modelId !== (query.credentialModelId ?? result.defaultModelId))
  )
    throw new ClientError('invalid_response');
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export function updateModelSettings(
  this: AgentClient,
  scope: 'user' | 'workspace',
  input: ModelSettingsRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.writeManagement(
    `/v1/config/${scope}/models`,
    'ModelSettingsRequest',
    'model_settings.update',
    input,
    scope,
    'POST',
    options.signal,
  );
}

export function userMcpStore(this: AgentClient, storeId: string): void {
  this.requireCapability('user_mcp_settings');
  validateRequest('UserMcpSettingsQuery', { storeId });
  if (storeId !== this.lastServer!.storeId) throw new ClientError('store_identity_mismatch');
}

export async function getWebSearchSettings(
  this: AgentClient,
  options: { storeId: string; signal?: AbortSignal },
) {
  const { signal, ...query } = options;
  validateRequest('HostMutationQuery', query);
  this.managementStore(query.storeId, false, 'web_search_settings');
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const view = await this.fetchJSON(
    `/v1/config/user/web-search?${new URLSearchParams(query)}`,
    'WebSearchSettingsView',
    { signal },
  );
  if (
    view.storeId !== query.storeId ||
    (view.readSet && view.readSet.workspaceEtag !== null) ||
    new Set(view.searchProviders.map((provider) => provider.id)).size !==
      view.searchProviders.length
  )
    throw new ClientError('configuration_scope_mismatch');
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return view;
}

export function saveWebSearchSettings(
  this: AgentClient,
  input: WebSearchSettingsRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.writeManagement(
    '/v1/config/user/web-search',
    'WebSearchSettingsRequest',
    'config.patch',
    input,
    'user',
    'PUT',
    options.signal,
  );
}

export async function testWebSearch(
  this: AgentClient,
  input: WebSearchTestRequest,
  options: { signal?: AbortSignal } = {},
) {
  this.requireCapability('web_search_test');
  if (!this.lastServer!.subjectId) throw new ClientError('connection_identity_mismatch');
  const intent = structuredClone(input);
  validateRequest('WebSearchTestRequest', intent);
  if (intent.expectedReadSet.workspaceEtag !== null) throw new ClientError('invalid_request');
  if (intent.expectedStoreId !== this.lastServer!.storeId)
    throw new ClientError('store_identity_mismatch');
  const generation = this.connectionGeneration;
  await this.verifyConnection(options);
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  const command = await this.fetchJSON('/v1/config/user/web-search/test', 'Command', {
    method: 'POST',
    body: intent,
    signal: options.signal,
  }).catch((error: unknown) => {
    if (!(error instanceof ClientError) || error.status === undefined)
      throw new ClientError('network_outcome_unknown');
    throw error;
  });
  try {
    if (
      command.originStoreId !== intent.expectedStoreId ||
      command.sessionId !== intent.sessionId ||
      command.id !== intent.commandId ||
      command.subjectId !== this.lastServer!.subjectId ||
      command.kind !== 'extension.invoke'
    )
      throw new ClientError('command_scope_mismatch');
    await this.verifyConnection(options);
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  } catch {
    throw new ClientError('network_outcome_unknown');
  }
  return command;
}

export async function getUserMcpSettings(
  this: AgentClient,
  options: { storeId: string; signal?: AbortSignal },
) {
  const { signal, ...query } = options;
  validateRequest('UserMcpSettingsQuery', query);
  this.userMcpStore(query.storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(
    `/v1/config/user/mcp?${new URLSearchParams(query)}`,
    'UserMcpSettingsView',
    { signal },
  );
  if (
    result.storeId !== query.storeId ||
    result.scope !== 'user' ||
    new Set(result.sources.map((source) => source.id)).size !== result.sources.length
  )
    throw new ClientError('configuration_scope_mismatch');
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export function verifyUserMcpOperation(
  this: AgentClient,
  result: UserMcpOperationResult,
  storeId: string,
  commandId: string,
): void {
  if (result.scope !== 'user' || result.storeId !== storeId || result.commandId !== commandId)
    throw new ClientError('host_mutation_scope_mismatch');
}

export async function updateUserMcpSettings(
  this: AgentClient,
  input: UserMcpSettingsRequest,
  options: { signal?: AbortSignal } = {},
) {
  const intent = structuredClone(input);
  validateRequest('UserMcpSettingsRequest', intent);
  this.userMcpStore(intent.storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection(options);
  let result: UserMcpOperationResult;
  try {
    result = await this.fetchJSON('/v1/config/user/mcp', 'UserMcpOperationResult', {
      method: 'POST',
      body: intent,
      signal: options.signal,
    });
  } catch (error) {
    if (!(error instanceof ClientError) || error.status === undefined)
      throw new ClientError('network_outcome_unknown');
    throw error;
  }
  try {
    this.verifyUserMcpOperation(result, intent.storeId, intent.commandId);
    if (
      result.expectedReadSet !== intent.expectedReadSet ||
      canonicalModelBody(result.operation) !== canonicalModelBody(intent.operation)
    )
      throw new ClientError('host_mutation_scope_mismatch');
    await this.verifyConnection(options);
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  } catch {
    throw new ClientError('network_outcome_unknown');
  }
  return result;
}

export async function getUserMcpOperation(
  this: AgentClient,
  commandId: string,
  options: { storeId: string; signal?: AbortSignal },
) {
  const { signal, ...query } = options;
  validateRequest('UserMcpOperationQuery', query);
  validateRequest('CredentialRevokeRequest', { commandId, expectedStoreId: query.storeId });
  this.userMcpStore(query.storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(
    `/v1/config/user/mcp/operations/${encodeURIComponent(commandId)}?${new URLSearchParams(query)}`,
    'UserMcpOperationResult',
    { signal },
  );
  this.verifyUserMcpOperation(result, query.storeId, commandId);
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export async function cancelUserMcpOperation(
  this: AgentClient,
  commandId: string,
  options: { storeId: string; signal?: AbortSignal },
) {
  const { signal, ...intent } = options;
  validateRequest('UserMcpOperationQuery', intent);
  validateRequest('CredentialRevokeRequest', { commandId, expectedStoreId: intent.storeId });
  this.userMcpStore(intent.storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  try {
    const result = await this.fetchJSON(
      `/v1/config/user/mcp/operations/${encodeURIComponent(commandId)}/cancel`,
      'UserMcpOperationResult',
      { method: 'POST', body: intent, signal },
    );
    this.verifyUserMcpOperation(result, intent.storeId, commandId);
    await this.verifyConnection({ signal });
    if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
    return result;
  } catch (error) {
    if (!(error instanceof ClientError) || error.status === undefined)
      throw new ClientError('network_outcome_unknown');
    throw error;
  }
}

export async function listUserMcpTools(
  this: AgentClient,
  input: {
    storeId: string;
    serverId: string;
    generation: number;
    afterIndex?: number;
  },
  options: { signal?: AbortSignal } = {},
) {
  const query = structuredClone(input);
  validateRequest('UserMcpToolsQuery', query);
  this.userMcpStore(query.storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection(options);
  const result = await this.fetchJSON(
    `/v1/config/user/mcp/tools?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))}`,
    'UserMcpToolsPage',
    options,
  );
  if (
    result.scope !== 'user' ||
    result.storeId !== query.storeId ||
    result.serverId !== query.serverId ||
    result.generation !== query.generation ||
    result.complete !== (result.nextAfterIndex === null) ||
    result.entries.length > 128 ||
    result.entries.some((entry, index) => entry.index !== (query.afterIndex ?? -1) + index + 1) ||
    (result.nextAfterIndex !== null &&
      (!result.entries.length || result.nextAfterIndex !== result.entries.at(-1)!.index))
  )
    throw new ClientError('invalid_response');
  await this.verifyConnection(options);
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export async function getProviderSettings(
  this: AgentClient,
  options: { storeId: string; signal?: AbortSignal },
) {
  const { signal, storeId } = options;
  this.managementStore(storeId);
  const generation = this.connectionGeneration;
  await this.verifyConnection({ signal });
  const result = await this.fetchJSON(
    `/v1/config/user/providers?${new URLSearchParams({ storeId })}`,
    'ProviderSettingsView',
    { signal },
  );
  if (result.storeId !== storeId) throw new ClientError('configuration_scope_mismatch');
  if (
    new Set(result.providers.map((provider) => provider.id)).size !== 5 ||
    result.readSet?.workspaceEtag != null ||
    result.providers.some(
      (provider) =>
        new Set(provider.connections.map((connection) => connection.id)).size !==
        provider.connections.length,
    )
  )
    throw new ClientError('invalid_response');
  await this.verifyConnection({ signal });
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export async function discoverProviderSettings(
  this: AgentClient,
  input: ProviderDiscoveryRequest,
  options: { signal?: AbortSignal } = {},
) {
  validateRequest('ProviderDiscoveryRequest', input);
  this.managementStore(input.expectedStoreId);
  const generation = this.connectionGeneration;
  await this.verifyConnection(options);
  const result = await this.fetchJSON(
    '/v1/config/user/providers/discover',
    'ProviderDiscoveryView',
    { method: 'POST', body: input, signal: options.signal },
  );
  const normalize = (url: string) => new URL(url).href.replace(/\/$/, '');
  if (
    result.storeId !== input.expectedStoreId ||
    Object.keys(input.expectedReadSet).some(
      (key) =>
        result.readSet[key as keyof typeof result.readSet] !==
        input.expectedReadSet[key as keyof typeof input.expectedReadSet],
    ) ||
    result.operation.provider !== input.operation.provider ||
    result.operation.connectionId !== input.operation.connectionId ||
    result.operation.credential !== input.operation.credential ||
    normalize(result.operation.baseURL) !== normalize(input.operation.baseURL) ||
    new Set(result.modelNames).size !== result.modelNames.length ||
    result.modelNames.some(
      (name) =>
        name.trim() !== name ||
        name.includes('\r') ||
        name.includes('\n') ||
        name.includes(String.fromCharCode(0)) ||
        new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(name)) !== name,
    )
  )
    throw new ClientError('provider_discovery_scope_mismatch');
  await this.verifyConnection(options);
  if (generation !== this.connectionGeneration) throw new ClientError('connection_superseded');
  return result;
}

export function updateProviderSettings(
  this: AgentClient,
  input: ProviderSettingsRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.writeManagement(
    '/v1/config/user/providers',
    'ProviderSettingsRequest',
    'provider_settings.update',
    input,
    'user',
    'POST',
    options.signal,
  );
}

export function patchConfiguration(
  this: AgentClient,
  scope: 'user' | 'workspace',
  input: ConfigurationPatchRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.writeManagement(
    `/v1/config/${scope}`,
    'ConfigurationPatchRequest',
    'config.patch',
    input,
    scope,
    'PATCH',
    options.signal,
  );
}

export function repairConfiguration(
  this: AgentClient,
  scope: 'user' | 'workspace',
  input: ConfigurationRepairRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.writeManagement(
    `/v1/config/${scope}/repair`,
    'ConfigurationRepairRequest',
    'config.repair',
    input,
    scope,
    'POST',
    options.signal,
  );
}

export function putCredential(
  this: AgentClient,
  input: CredentialPutRequest,
  options: { signal?: AbortSignal } = {},
) {
  return this.writeManagement(
    '/v1/credentials',
    'CredentialPutRequest',
    'credential.put',
    input,
    'user',
    'POST',
    options.signal,
  );
}

export function revokeCredential(
  this: AgentClient,
  opaqueRef: string,
  input: CredentialRevokeRequest,
  options: { signal?: AbortSignal } = {},
) {
  if (!/^credential:[0-9a-f-]{36}$/.test(opaqueRef)) throw new ClientError('invalid_request');
  return this.writeManagement(
    `/v1/credentials/${encodeURIComponent(opaqueRef)}/revoke`,
    'CredentialRevokeRequest',
    'credential.revoke',
    input,
    'user',
    'POST',
    options.signal,
    opaqueRef,
  );
}
