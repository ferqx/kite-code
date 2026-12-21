import { createHash, createHmac, randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { clearTimeout as clearTimer, setTimeout as setTimer } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { createCredentialVault } from '@kite-ai/agent/config';
import {
  type ConfigurationEdit,
  ConfigurationError,
  createConfigurationSnapshot,
  inspectConfigurationFile,
  type JsonObject,
  type ModelRoleConfiguration,
  type ModelRoleTargetConfiguration,
  readConfigurationFile,
  repairConfigurationFile,
  resolveConfiguration,
  updateConfigurationFile,
  validInitialModelSettings,
  validRemovedModelNames,
} from '@kite-ai/agent/config';
import { effectiveModelInputCapacity } from '@kite-ai/agent/context-estimate';
import type { Json } from '@kite-ai/agent/extensions';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import { type ReasoningEffort, reasoningEffortLevels, reasoningEfforts } from '@kite-ai/ai';
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from './compression-configuration';
import { projectPath } from './configuration-document';
import { modelBindingDigest, parseModelPreset } from './model-options';
import {
  contextSettings,
  contextWindowEdit,
  type ProviderEfforts,
  type ProviderParameterSource,
  providerEffortEdit,
  providerEfforts,
  verifyContextWindow,
  verifyProviderEfforts,
} from './model-parameters';
import {
  discoverProviderModels,
  isSupportedModelProvider,
  type ModelProtocol,
  modelProtocol,
  modelProviders,
  type ProviderDiscoveryOperation,
  type ProviderSettingsOperation,
  providerConnectionId,
  providerConnectionName,
  providerModelNames,
  providerRenameTargets,
  providerSettingsFacts,
  safeProviderEndpoint,
} from './model-providers';
import { modelRoleModelIds } from './model-roles';
import type { NetworkPolicy } from './network-policy';
import {
  projectModelReferences,
  routeId,
  type UserConfiguration,
  withoutProjectModels,
} from './user-configuration';
import {
  automaticWebSearchConfiguration,
  isSearchBindingId,
  registeredSearchBindings,
  type SearchBindingChoice,
  searchCredentialHint,
  type WebSearchConfiguration,
  webSearchPreference,
} from './web-search-configuration';

export type ConfigurationScope = 'user' | 'workspace';
export interface ConfigurationLocation {
  scope: ConfigurationScope;
  workspaceId?: string;
}
export interface ManagementMutation {
  commandId: string;
  originStoreId: string;
  scope: ConfigurationScope;
  workspaceId?: string;
  ifMatch?: string;
  kind:
    | 'config.patch'
    | 'config.repair'
    | 'credential.put'
    | 'credential.revoke'
    | 'model_settings.update'
    | 'provider_settings.update';
  credentialOwner?: 'models' | 'profile';
  modelSettings?: { expectedReadSet: ModelSettingsReadSet; operation: ModelSettingsOperation };
  providerSettings?: {
    expectedReadSet: ModelSettingsReadSet;
    operation: ProviderSettingsOperation;
  };
  state: 'pending' | 'applied' | 'failed' | 'outcome_unknown';
  receipt: Json;
}
export interface ConfigurationRead {
  storeId?: string;
  scope: ConfigurationScope;
  workspaceId?: string;
  etag: string;
  raw: Json | null;
  effective: Json | null;
  snapshot: Json | null;
  errors: string[];
}
export interface ModelSettingsReadSet {
  userEtag: string;
  workspaceEtag: string | null;
  explicitDigest: string;
  effectiveDigest: string;
}
export type ModelSettingsOperation =
  | { kind: 'enabled'; modelId: string; enabled: boolean }
  | { kind: 'default'; modelId: string }
  | { kind: 'contextWindow'; modelId: string; contextWindowTokens: number | null }
  | ({ kind: 'providerEfforts' } & ProviderEfforts)
  | { kind: 'effort'; modelId: string; reasoningEffort: ReasoningEffort | null }
  | { kind: 'modelRole'; role: 'fast'; value: ModelRoleConfiguration | null };
export interface ModelSettingsView extends ConfigurationLocation {
  storeId: string;
  readSet: ModelSettingsReadSet | null;
  defaultModelId: string | null;
  credentialReadiness?: {
    modelId: string;
    status: 'available' | 'not_required' | 'unavailable';
  };
  providerEfforts?: ProviderEfforts[];
  modelRoles?: { fast?: ModelRoleConfiguration };
  models: {
    id: string;
    enabled: boolean;
    configured: boolean;
    provider?: string;
    protocol?: ModelProtocol;
    model?: string;
    alias?: string;
    connectionId?: string;
    modelBindingDigest?: string;
    contextWindowTokens?: number;
    usableInputTokens?: number;
    contextWindowDefaultTokens?: number;
    contextWindowEditable?: boolean;
    reasoningEffort?: ReasoningEffort | null;
    reasoningEffortChoices?: ReasoningEffort[];
    reasoningEffortSupport?: 'compatible_wire' | 'unsupported';
    reasoningEffortReadonlyReason?:
      | 'model_settings_override'
      | 'model_reasoning_effort_unsupported'
      | null;
    diagnostics: string[];
  }[];
  errors: string[];
}
interface MutationIdentity {
  commandId: string;
  expectedStoreId: string;
  subjectId: string;
}
export type WebSearchSettingsView = WebSearchConfiguration & {
  /** Omitted by older Services and when the host controls this preference. */
  bindingChoices?: SearchBindingChoice[];
  /** Previous Services may still return this list. New reads report derivedDeepSeek. */
  eligibleConnections?: {
    providerAlias: string;
    name: string;
    adapter: WebSearchConfiguration['searchProviders'][number]['adapter'];
  }[];
  derivedDeepSeek?: ReturnType<typeof automaticWebSearchConfiguration>['derivedDeepSeek'];
  storeId: string;
  readSet: ModelSettingsReadSet | null;
  errors: string[];
};
type WithNewCredential<P> = P extends { connection: infer C }
  ? Omit<P, 'connection'> & {
      connection: C | { kind: 'dedicated'; baseURL: string; credentialRef?: never };
    }
  : never;
type WebSearchUpdate = MutationIdentity & {
  expectedReadSet: ModelSettingsReadSet;
  webSearch: WebSearchConfiguration['webSearch'];
  searchProviders: WithNewCredential<WebSearchConfiguration['searchProviders'][number]>[];
  credential?: { providerId: string; secret: string };
};
export interface ProviderSettingsView {
  storeId: string;
  readSet: ModelSettingsReadSet | null;
  providers: ReturnType<typeof providerSettingsFacts>;
  errors: string[];
}
export interface ProviderDiscoveryView {
  storeId: string;
  readSet: ModelSettingsReadSet;
  operation: ProviderDiscoveryOperation;
  modelNames: string[];
}
type CredentialState = 'unchanged' | 'stored' | 'outcome_unknown';
type ConfigurationState = 'not_attempted' | 'published' | 'outcome_unknown';
class ProviderMutationFailure extends AgentError {
  readonly credentialState: CredentialState;
  readonly configurationState: ConfigurationState;
  readonly opaqueRef?: string;
  constructor(
    code: string,
    credentialState: CredentialState,
    configurationState: ConfigurationState,
    opaqueRef?: string,
  ) {
    super(code);
    this.credentialState = credentialState;
    this.configurationState = configurationState;
    this.opaqueRef = opaqueRef;
  }
}
export interface ConfigurationManagementPort {
  read(input: ConfigurationLocation & { expectedStoreId?: string }): Promise<ConfigurationRead>;
  readModels(
    input: ConfigurationLocation & {
      expectedStoreId: string;
      includeModelBinding?: boolean;
      checkModelCredential?: { modelId?: string };
    },
  ): Promise<ModelSettingsView>;
  updateModels(
    input: ConfigurationLocation &
      MutationIdentity & {
        expectedReadSet: ModelSettingsReadSet;
        operation: ModelSettingsOperation;
      },
  ): Promise<ManagementMutation>;
  readWebSearch?(input: { expectedStoreId: string }): Promise<WebSearchSettingsView>;
  updateWebSearch?(input: WebSearchUpdate): Promise<ManagementMutation>;
  readProviders(input: { expectedStoreId: string }): Promise<ProviderSettingsView>;
  discoverProviders(input: {
    expectedStoreId: string;
    expectedReadSet: ModelSettingsReadSet;
    operation: ProviderDiscoveryOperation;
    secret?: string;
    signal?: AbortSignal;
  }): Promise<ProviderDiscoveryView>;
  updateProviders(
    input: MutationIdentity & {
      expectedReadSet: ModelSettingsReadSet;
      operation: ProviderSettingsOperation;
      secret?: string;
    },
  ): Promise<ManagementMutation>;
  patch(
    input: ConfigurationLocation &
      MutationIdentity & { ifMatch: string; operations: readonly ConfigurationEdit[] },
  ): Promise<ManagementMutation>;
  repair(
    input: ConfigurationLocation & MutationIdentity & { ifMatch: string; value: JsonObject },
  ): Promise<ManagementMutation>;
  putCredential(
    input: MutationIdentity & { secret: string; credentialOwner?: 'models' | 'profile' },
  ): Promise<ManagementMutation>;
  revokeCredential(
    input: MutationIdentity & { opaqueRef: string; credentialOwner?: 'models' | 'profile' },
  ): Promise<ManagementMutation>;
  getMutation(input: MutationIdentity): Promise<ManagementMutation | null>;
}
function publicMutation(
  record: NonNullable<Awaited<ReturnType<AgentRuntime['getHostMutation']>>>,
): ManagementMutation {
  const request = record.safeRequest as JsonObject;
  if (request.mcpSettings !== undefined) throw new AgentError('mutation_unavailable');
  const kind =
    request.providerSettings !== undefined
      ? 'provider_settings.update'
      : request.modelSettings !== undefined
        ? 'model_settings.update'
        : record.kind === 'config.user.write' || record.kind === 'config.workspace.write'
          ? 'config.patch'
          : (record.kind as ManagementMutation['kind']);
  const scope = request.scope;
  if (scope !== 'user' && scope !== 'workspace') throw new AgentError('mutation_unavailable');
  const value = record.receipt as JsonObject;
  let receipt: Json = {};
  if (kind === 'provider_settings.update' && record.state !== 'pending')
    receipt = {
      status: record.state,
      ...(record.state === 'applied' ? { etag: value.etag! } : { code: value.code! }),
      credentialState: value.credentialState!,
      configurationState: value.configurationState!,
      ...(typeof value.opaqueRef === 'string' ? { opaqueRef: value.opaqueRef } : {}),
    };
  else if (record.state === 'applied')
    receipt =
      kind.startsWith('config.') || kind === 'model_settings.update'
        ? {
            status: 'applied',
            etag: value.etag!,
            ...(kind === 'model_settings.update' && value.postReadSet !== undefined
              ? { postReadSet: structuredClone(value.postReadSet) }
              : {}),
          }
        : { status: 'applied', opaqueRef: value.opaqueRef!, persistence: value.persistence! };
  else if (record.state !== 'pending') receipt = { status: record.state, code: value.code! };
  return {
    commandId: record.id,
    originStoreId: record.originStoreId,
    kind,
    scope,
    ...(scope === 'workspace' ? { workspaceId: record.scope } : {}),
    ...(typeof request.ifMatch === 'string' ? { ifMatch: request.ifMatch } : {}),
    ...(request.credentialOwner === 'models' ? { credentialOwner: 'models' as const } : {}),
    ...(kind === 'model_settings.update'
      ? {
          modelSettings: structuredClone(request.modelSettings) as unknown as NonNullable<
            ManagementMutation['modelSettings']
          >,
        }
      : {}),
    ...(kind === 'provider_settings.update'
      ? {
          providerSettings: structuredClone(request.providerSettings) as unknown as NonNullable<
            ManagementMutation['providerSettings']
          >,
        }
      : {}),
    state: record.state,
    receipt,
  };
}
/** Unknown data are preserved on disk but are never promoted to HTTP-visible execution inputs. */
function redacted(value: JsonObject, userSource = false): JsonObject {
  const result: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith('_')) continue;
    // Desktop certificate checks need the same route as the paired transport.
    // Expose only the selected mode, never proxy addresses or credentials.
    if (
      userSource &&
      key === 'network' &&
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      Object.keys(entry).every((k) => k === 'proxy' || k === 'webFetch') &&
      (entry.proxy === undefined || entry.proxy === 'direct' || entry.proxy === 'system')
    ) {
      result[key] = { proxy: entry.proxy ?? 'system' };
      continue;
    }
    if (key === 'modelId')
      result[key] = typeof entry === 'string' || entry === null ? entry : '[invalid]';
    else if (
      ['models', 'tools', 'skills', 'skillSources', 'mcp'].includes(key) &&
      Array.isArray(entry)
    )
      result[key] = entry.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return '[unsupported]';
        const projected: JsonObject = {};
        for (const [field, data] of Object.entries(item)) {
          if (field === 'credentialRef')
            projected[field] =
              typeof data === 'string' && /^credential:[0-9a-f-]{36}$/.test(data)
                ? data
                : '[redacted]';
          else if (
            [
              'id',
              'enabled',
              'remove',
              'provider',
              'protocol',
              'model',
              'definitionVersion',
              'path',
              'digest',
              'transport',
            ].includes(field)
          )
            projected[field] = ['enabled', 'remove'].includes(field)
              ? typeof data === 'boolean'
                ? data
                : '[invalid]'
              : typeof data === 'string'
                ? data
                : '[invalid]';
          else if ((field === 'baseURL' || field === 'url') && typeof data === 'string') {
            try {
              const url = new URL(data);
              url.username = '';
              url.password = '';
              url.search = '';
              url.hash = '';
              projected[field] = url.href;
            } catch {
              projected[field] = '[invalid]';
            }
          } else if (
            field === 'options' &&
            data &&
            typeof data === 'object' &&
            !Array.isArray(data)
          )
            projected[field] = Object.fromEntries(
              Object.entries(data).map(([option, actual]) => [
                option,
                ['temperature', 'topP', 'maxOutputTokens'].includes(option) &&
                typeof actual === 'number'
                  ? actual
                  : option === 'reasoningEffort' &&
                      typeof actual === 'string' &&
                      reasoningEfforts.includes(actual as ReasoningEffort)
                    ? actual
                    : '[unsupported]',
              ]),
            );
          else projected[field] = '[unsupported]';
        }
        return projected;
      });
    else result[key] = '[unsupported]';
  }
  return result;
}
function publicError(error: unknown): AgentError {
  return error instanceof AgentError
    ? error
    : new AgentError(
        error instanceof ConfigurationError ? error.code : 'configuration_unavailable',
      );
}
function modelRoleTargetValue(value: unknown): ModelRoleTargetConfiguration | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entry = value as Record<string, unknown>;
  if (
    Object.keys(entry).some((key) => !['model', 'reasoningEffort'].includes(key)) ||
    typeof entry.model !== 'string' ||
    !entry.model ||
    (entry.reasoningEffort !== undefined &&
      (typeof entry.reasoningEffort !== 'string' ||
        !reasoningEfforts.includes(entry.reasoningEffort as ReasoningEffort)))
  )
    return undefined;
  return {
    model: entry.model,
    ...(entry.reasoningEffort === undefined
      ? {}
      : { reasoningEffort: entry.reasoningEffort as ReasoningEffort }),
  };
}
function normalizeModelRoleValue(value: unknown): ModelRoleConfiguration {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ConfigurationError('invalid_user_model_role');
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).some((key) => !['model', 'reasoningEffort', 'purposes'].includes(key)))
    throw new ConfigurationError('invalid_user_model_role');
  const base = modelRoleTargetValue({
    model: entry.model,
    ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
  });
  if (!base) throw new ConfigurationError('invalid_user_model_role');
  let purposes: ModelRoleConfiguration['purposes'];
  if (entry.purposes !== undefined) {
    if (!entry.purposes || typeof entry.purposes !== 'object' || Array.isArray(entry.purposes))
      throw new ConfigurationError('invalid_user_model_role');
    const raw = entry.purposes as Record<string, unknown>;
    if (Object.keys(raw).some((key) => !['sessionTitle', 'autoApproval'].includes(key)))
      throw new ConfigurationError('invalid_user_model_role');
    const sessionTitle =
      raw.sessionTitle === undefined ? undefined : modelRoleTargetValue(raw.sessionTitle);
    const autoApproval =
      raw.autoApproval === undefined ? undefined : modelRoleTargetValue(raw.autoApproval);
    if (
      (raw.sessionTitle !== undefined && !sessionTitle) ||
      (raw.autoApproval !== undefined && !autoApproval)
    )
      throw new ConfigurationError('invalid_user_model_role');
    purposes = {
      ...(sessionTitle ? { sessionTitle } : {}),
      ...(autoApproval ? { autoApproval } : {}),
    };
  }
  return { ...base, ...(purposes && Object.keys(purposes).length ? { purposes } : {}) };
}
function writableWebSearchMode(
  settings: unknown,
  providers: unknown,
  allowBinding = false,
): { mode: 'auto' | 'disabled' } | { mode: 'provider'; bindingId: string } {
  if (
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    !('mode' in settings) ||
    !Array.isArray(providers) ||
    providers.length !== 0
  )
    throw new AgentError('web_search_configuration_invalid');
  const keys = Object.keys(settings).sort().join(',');
  if (keys === 'mode' && (settings.mode === 'auto' || settings.mode === 'disabled'))
    return { mode: settings.mode };
  if (
    allowBinding &&
    keys === 'mode,providerId' &&
    settings.mode === 'provider' &&
    'providerId' in settings &&
    isSearchBindingId(settings.providerId)
  )
    return { mode: 'provider', bindingId: settings.providerId };
  throw new AgentError('web_search_configuration_invalid');
}
function stableKey(profile: ProfileSelection): Buffer {
  const path = join(profile.coordinationPath, 'host-mutation-key.jsonc');
  const initial = readConfigurationFile({ path, windowsPathPolicy: 'private' });
  if (!initial.exists) {
    try {
      updateConfigurationFile({
        path,
        windowsPathPolicy: 'private',
        ifMatch: initial.etag,
        operations: [{ kind: 'set', path: ['hmacKey'], value: randomBytes(32).toString('hex') }],
      });
    } catch (error) {
      if (
        !(error instanceof ConfigurationError) ||
        !['configuration_conflict', 'configuration_busy'].includes(error.code)
      )
        throw error;
    }
  }
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new ConfigurationError('configuration_path_unsafe');
  const key = readConfigurationFile({ path, windowsPathPolicy: 'private' }).value.hmacKey;
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key))
    throw new ConfigurationError('configuration_unavailable');
  return Buffer.from(key, 'hex');
}
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

/** Journal must be the current Store's durable finite audit API, never an in-memory cache. */
export function createConfigurationManagement(options: {
  profile: ProfileSelection;
  userConfiguration: UserConfiguration;
  runtime?: AgentRuntime;
  modelVault: ReturnType<typeof createCredentialVault>;
  profileVault: ReturnType<typeof createCredentialVault>;
  persistence: 'os' | 'temporary';
  explicit: () => JsonObject;
  checkLocalCodexAuth?: (alias: string) => void;
  /** Paired desktop user-only transport snapshot; never from workspace input. */
  networkPolicy?: () => Promise<NetworkPolicy>;
}): ConfigurationManagementPort &
  Required<Pick<ConfigurationManagementPort, 'readWebSearch' | 'updateWebSearch'>> {
  const userConfiguration = options.userConfiguration;
  const userPath = userConfiguration.path;
  async function pathFor(input: ConfigurationLocation): Promise<string> {
    if (input.scope === 'user') {
      if (input.workspaceId !== undefined) throw new AgentError('invalid_configuration_scope');
      return userPath;
    }
    if (!input.workspaceId || !options.runtime) throw new AgentError('workspace_missing');
    const workspace = await options.runtime.getWorkspace(input.workspaceId);
    if (!workspace) throw new AgentError('workspace_missing');
    try {
      const uri = new URL(workspace.rootUri);
      if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
        throw new Error();
      const path = projectPath(fileURLToPath(uri), userPath);
      if (!path) throw new AgentError('workspace_configuration_unavailable');
      return path;
    } catch {
      throw new AgentError('workspace_configuration_unavailable');
    }
  }
  function configured(model: JsonObject): string[] {
    try {
      if (!isSupportedModelProvider(model.provider))
        throw new ConfigurationError('model_provider_unsupported');
      if (
        typeof model.model !== 'string' ||
        !model.model.trim() ||
        typeof model.baseURL !== 'string' ||
        !model.baseURL
      )
        throw new ConfigurationError('invalid_model_configuration');
      createConfigurationSnapshot(resolveConfiguration({ defaults: { models: [model] } }));
      if ((model.provider === 'openai' || model.provider === 'deepseek') && !model.credentialRef)
        throw new ConfigurationError('credential_unavailable');
      const preset = parseModelPreset(model.options);
      if (model.provider === 'codex' && preset.maxOutputTokens !== undefined)
        throw new ConfigurationError('codex_model_options_unsupported');
      return [];
    } catch (error) {
      return [publicError(error).code];
    }
  }
  async function localCredentialReadiness(
    model: JsonObject,
  ): Promise<NonNullable<ModelSettingsView['credentialReadiness']>['status']> {
    try {
      if (model.provider === 'codex') {
        if (!options.checkLocalCodexAuth || typeof model.providerName !== 'string')
          return 'unavailable';
        options.checkLocalCodexAuth(model.providerName);
        return 'available';
      }
      if (typeof model.credentialRef === 'string') {
        await options.modelVault.resolve(model.credentialRef);
        return 'available';
      }
      if (model.credentialRef !== undefined) return 'unavailable';
      const provider = modelProviders.find(
        ({ id, requiresCredential }) => id === model.provider && requiresCredential,
      );
      // Public API routes need a key; a custom gateway using the same
      // wire family may deliberately run without one, as can Ollama.
      if (
        provider &&
        typeof model.baseURL === 'string' &&
        new URL(model.baseURL).origin === new URL(provider.defaultBaseURL).origin
      )
        return 'unavailable';
      return 'not_required';
    } catch {
      // This is a local observation, never a remote authentication verdict.
      return 'unavailable';
    }
  }
  function rawModels() {
    const sources = new Map<string, ProviderParameterSource>();
    const user = userConfiguration.read(sources);
    const explicit = structuredClone(options.explicit());
    const effective = resolveConfiguration({
      defaults: { modelId: null, models: [], tools: [], skills: [], mcp: [] },
      user: user.value,
      explicit,
    });
    const sealed = createConfigurationSnapshot(effective);
    const readSet: ModelSettingsReadSet = {
      userEtag: user.etag,
      workspaceEtag: null,
      explicitDigest: createHash('sha256').update(canonical(explicit)).digest('hex'),
      effectiveDigest: sealed.digest,
    };
    const explicitModels = new Map<string, JsonObject>();
    if (Array.isArray(explicit.models)) {
      for (const item of explicit.models) {
        if (item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string')
          explicitModels.set(item.id, item);
      }
    }
    return { user, explicit, effective, readSet, sources, explicitModels };
  }
  function assertReadSet(expected: ModelSettingsReadSet) {
    const observed = rawModels();
    if (canonical(observed.readSet) !== canonical(expected))
      throw new ConfigurationError('configuration_read_set_conflict');
    return observed;
  }
  function prepareProvider(input: {
    expectedReadSet: ModelSettingsReadSet;
    operation: ProviderDiscoveryOperation & { kind?: 'upsert' | 'remove' };
    secret?: string;
  }) {
    const operation = input.operation;
    const state = assertReadSet(input.expectedReadSet);
    const provider = modelProviders.find((entry) => entry.id === operation.provider);
    if (!provider || input.expectedReadSet.workspaceEtag !== null)
      throw new AgentError('invalid_request');
    if (provider.id === 'codex') throw new AgentError('provider_settings_override');
    if (operation.name !== undefined) providerConnectionName(operation.name);
    modelProtocol(operation.provider, operation.protocol);
    const baseURL = safeProviderEndpoint(operation.baseURL);
    const facts = providerSettingsFacts(
      state.user.value,
      state.effective.models ?? [],
      state.effective.modelId ?? null,
    );
    const connection = facts
      .find((entry) => entry.id === provider.id)
      ?.connections.find((entry) => entry.id === operation.connectionId);
    if (operation.connectionId !== null && !connection?.canWrite)
      throw new AgentError('provider_settings_override');
    const raw = (state.user.value.models ?? []) as JsonObject[];
    const existing =
      operation.connectionId === null
        ? []
        : raw.filter((entry) => providerConnectionId(entry) === operation.connectionId);
    const declaration = Array.isArray(state.user.value._providerConnections)
      ? (state.user.value._providerConnections as JsonObject[]).find(
          (entry) => providerConnectionId(entry) === operation.connectionId,
        )
      : undefined;
    const originalRef = existing[0]?.credentialRef ?? declaration?.credentialRef;
    if (operation.kind === 'remove') {
      if (
        operation.connectionId === null ||
        operation.credential !== 'none' ||
        input.secret !== undefined
      )
        throw new AgentError('invalid_request');
    } else if (
      (operation.credential === 'replace') !== (input.secret !== undefined) ||
      (operation.credential === 'replace' && !input.secret?.trim()) ||
      (operation.credential === 'keep' && typeof originalRef !== 'string') ||
      (provider.requiresCredential && operation.credential === 'none')
    )
      throw new AgentError('provider_credential_required');
    return { state, provider, baseURL, connection, raw, existing, originalRef, declaration };
  }
  async function mutate(
    input: MutationIdentity,
    kind: ManagementMutation['kind'],
    scope: string,
    safeRequest: Json,
    body: Json,
    effect: () => Promise<Json>,
  ): Promise<ManagementMutation> {
    if (!options.runtime) throw new AgentError('store_unavailable');
    if ((await options.runtime.getMetadata()).storeId !== input.expectedStoreId)
      throw new AgentError('store_mismatch');
    const requestDigest = createHmac('sha256', stableKey(options.profile))
      .update(canonical(body))
      .digest('hex');
    const storageKind =
      kind === 'config.patch' ||
      kind === 'model_settings.update' ||
      kind === 'provider_settings.update'
        ? (safeRequest as JsonObject).scope === 'user'
          ? 'config.user.write'
          : 'config.workspace.write'
        : kind;
    const accepted = await options.runtime.beginHostMutation({
      commandId: input.commandId,
      expectedStoreId: input.expectedStoreId,
      subjectId: input.subjectId,
      kind: storageKind,
      scope,
      safeRequest,
      requestDigest,
    });
    if (!accepted.created) {
      if (accepted.record.state === 'pending') throw new AgentError('mutation_incomplete');
      return publicMutation(accepted.record);
    }
    let receipt: Json;
    try {
      receipt = { status: 'applied', ...((await effect()) as JsonObject) };
    } catch (error) {
      const failure = publicError(error);
      const uncertain =
        (error instanceof ProviderMutationFailure &&
          (error.credentialState === 'outcome_unknown' ||
            error.configurationState === 'outcome_unknown')) ||
        failure.code === 'configuration_publication_uncertain' ||
        (kind.startsWith('credential.') && failure.code === 'credential_unavailable');
      const final = await options.runtime.finishHostMutation({
        expectedStoreId: input.expectedStoreId,
        requestDigest,
        commandId: input.commandId,
        subjectId: input.subjectId,
        state: uncertain ? 'outcome_unknown' : 'failed',
        receipt: {
          status: uncertain ? 'outcome_unknown' : 'failed',
          code: failure.code,
          ...(kind === 'provider_settings.update'
            ? {
                credentialState:
                  error instanceof ProviderMutationFailure ? error.credentialState : 'unchanged',
                configurationState:
                  error instanceof ProviderMutationFailure
                    ? error.configurationState
                    : 'not_attempted',
                ...(error instanceof ProviderMutationFailure && error.opaqueRef
                  ? { opaqueRef: error.opaqueRef }
                  : {}),
              }
            : {}),
        },
      });
      if (kind === 'provider_settings.update') return publicMutation(final);
      throw failure;
    }
    try {
      const final = await options.runtime.finishHostMutation({
        expectedStoreId: input.expectedStoreId,
        requestDigest,
        commandId: input.commandId,
        subjectId: input.subjectId,
        state: 'applied',
        receipt,
      });
      return publicMutation(final);
    } catch {
      throw new AgentError('mutation_outcome_unknown');
    }
  }
  return {
    async read(input) {
      try {
        const storeId = options.runtime ? (await options.runtime.getMetadata()).storeId : undefined;
        if (storeId !== input.expectedStoreId) throw new AgentError('store_mismatch');
        const path = await pathFor(input);
        const inspected = inspectConfigurationFile({
          path,
          windowsPathPolicy: input.scope === 'user' ? 'private' : 'scope',
        });
        const inspectedUser =
          input.scope === 'user'
            ? inspected
            : inspectConfigurationFile({ path: userPath, windowsPathPolicy: 'private' });
        let user = inspectedUser;
        if (inspectedUser.value) {
          try {
            user = { ...inspectedUser, value: userConfiguration.normalize(inspectedUser.value) };
          } catch (error) {
            user = { ...inspectedUser, value: null, error: publicError(error).code };
          }
        }
        const selected = input.scope === 'user' ? user : inspected;
        const errors = [selected.error, user.error].filter(
          (error): error is string => error !== null,
        );
        let effective: JsonObject | null = null;
        let snapshot: Json | null = null;
        if (errors.length === 0) {
          try {
            const resolved = resolveConfiguration({
              defaults: { modelId: null, models: [], tools: [], skills: [], mcp: [] },
              user: user.value ?? {},
              workspace:
                input.scope === 'workspace' ? withoutProjectModels(selected.value ?? {}) : {},
              explicit: options.explicit(),
            });
            const sealed = createConfigurationSnapshot(resolved);
            effective = redacted(resolved);
            snapshot = {
              version: sealed.version,
              digest: sealed.digest,
              configuration: redacted(sealed.configuration as JsonObject),
            };
          } catch (error) {
            errors.push(publicError(error).code);
          }
        }
        return {
          scope: input.scope,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ...(storeId ? { storeId } : {}),
          etag: selected.etag,
          raw: selected.value === null ? null : redacted(selected.value, input.scope === 'user'),
          effective,
          snapshot,
          errors: [...new Set(errors)],
        };
      } catch (error) {
        throw publicError(error);
      }
    },
    async readModels(input) {
      if (input.scope !== 'user') throw new AgentError('model_settings_user_scope_required');
      if (
        !options.runtime ||
        (await options.runtime.getMetadata()).storeId !== input.expectedStoreId
      )
        throw new AgentError('store_mismatch');
      await pathFor(input);
      try {
        const state = rawModels();
        const localIds = new Set(
          (state.user.value.models as JsonObject[] | undefined)?.map((m) => m.id),
        );
        let credentialReadiness: ModelSettingsView['credentialReadiness'];
        if (input.checkModelCredential) {
          const modelId = input.checkModelCredential.modelId ?? state.effective.modelId;
          const selected = state.effective.models?.find((model) => model.id === modelId);
          if (selected && selected.enabled !== false && configured(selected).length === 0) {
            const status = await localCredentialReadiness(selected);
            credentialReadiness = { modelId: selected.id, status };
          }
        }
        return {
          storeId: input.expectedStoreId,
          scope: input.scope,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          readSet: state.readSet,
          defaultModelId: state.effective.modelId ?? null,
          ...(credentialReadiness === undefined ? {} : { credentialReadiness }),
          providerEfforts: providerEfforts(state.user.value),
          ...(state.effective.modelRoles ? { modelRoles: state.effective.modelRoles } : {}),
          models: (state.effective.models ?? []).map((model) => {
            const diagnostics = configured(model);
            const preset = diagnostics.length ? undefined : parseModelPreset(model.options);
            const capacity = effectiveModelInputCapacity(
              model.modelCapabilities,
              preset?.maxOutputTokens,
              DEFAULT_CONTEXT_WINDOW_TOKENS,
            );
            const explicitModel = state.explicitModels.get(model.id);
            return {
              id: model.id,
              ...(state.sources.get(model.id)?.alias
                ? { alias: state.sources.get(model.id)?.alias }
                : {}),
              protocol: modelProtocol(model.provider, model.protocol),
              enabled: model.enabled !== false,
              configured: diagnostics.length === 0,
              ...(typeof model.provider === 'string'
                ? {
                    provider:
                      typeof model.providerLabel === 'string'
                        ? model.providerLabel
                        : typeof model.providerName === 'string'
                          ? model.providerName
                          : model.provider,
                  }
                : {}),
              ...(typeof model.model === 'string' ? { model: model.model } : {}),
              ...(typeof model.baseURL === 'string' && isSupportedModelProvider(model.provider)
                ? { connectionId: providerConnectionId(model) }
                : {}),
              ...(preset
                ? {
                    ...(input.includeModelBinding
                      ? { modelBindingDigest: modelBindingDigest(model) }
                      : {}),
                    contextWindowTokens:
                      capacity.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
                    ...contextSettings(
                      model,
                      explicitModel,
                      state.sources.get(model.id),
                      localIds.has(model.id),
                    ),
                    ...(capacity.usableInputTokens === undefined
                      ? {}
                      : { usableInputTokens: capacity.usableInputTokens }),
                  }
                : {}),
              reasoningEffort: preset?.reasoningEffort ?? null,
              // Every configured family uses the same wire; remote support is the Provider's decision.
              reasoningEffortChoices: diagnostics.length === 0 ? [...reasoningEffortLevels] : [],
              reasoningEffortSupport: diagnostics.length === 0 ? 'compatible_wire' : 'unsupported',
              reasoningEffortReadonlyReason: diagnostics.length
                ? 'model_reasoning_effort_unsupported'
                : explicitModel && Object.hasOwn(explicitModel, 'options')
                  ? 'model_settings_override'
                  : null,
              diagnostics,
            };
          }),
          errors: [],
        };
      } catch (error) {
        return {
          storeId: input.expectedStoreId,
          scope: input.scope,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          readSet: null,
          defaultModelId: null,
          models: [],
          errors: [publicError(error).code],
        };
      }
    },
    async readWebSearch(input) {
      if (
        !options.runtime ||
        (await options.runtime.getMetadata()).storeId !== input.expectedStoreId
      )
        throw new AgentError('store_mismatch');
      let readSet: ModelSettingsReadSet | null = null;
      try {
        const state = rawModels();
        readSet = state.readSet;
        const { derivedDeepSeek } = automaticWebSearchConfiguration(state.user.value);
        const webSearch = webSearchPreference(state.user.value);
        const policy = state.explicit.webSearch;
        const disabled =
          webSearch.mode === 'disabled' ||
          (policy !== null &&
            typeof policy === 'object' &&
            !Array.isArray(policy) &&
            policy.mode === 'disabled');

        return {
          storeId: input.expectedStoreId,
          readSet,
          webSearch: disabled ? { mode: 'disabled' } : webSearch,
          ...(policy === undefined
            ? {
                bindingChoices: registeredSearchBindings(state.user.value).map(
                  ({ choice }) => choice,
                ),
              }
            : {}),
          searchProviders: [],
          derivedDeepSeek,
          errors: [],
        };
      } catch (error) {
        return {
          storeId: input.expectedStoreId,
          readSet,
          webSearch: { mode: 'auto' },
          searchProviders: [],
          derivedDeepSeek: { status: 'unavailable' },
          errors: [publicError(error).code],
        };
      }
    },
    async updateWebSearch(input) {
      const { webSearch, searchProviders, expectedReadSet } = structuredClone(input);
      if (
        Object.keys(input).some(
          (key) =>
            ![
              'expectedStoreId',
              'subjectId',
              'commandId',
              'expectedReadSet',
              'webSearch',
              'searchProviders',
            ].includes(key),
        ) ||
        !expectedReadSet ||
        Object.keys(expectedReadSet).sort().join(',') !==
          'effectiveDigest,explicitDigest,userEtag,workspaceEtag' ||
        expectedReadSet.workspaceEtag !== null ||
        ![
          expectedReadSet.userEtag,
          expectedReadSet.explicitDigest,
          expectedReadSet.effectiveDigest,
        ].every((digest) => typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest))
      )
        throw new AgentError('web_search_configuration_invalid');
      const setting = writableWebSearchMode(webSearch, searchProviders, true);
      const ifMatch = expectedReadSet.userEtag;
      const prior = await options.runtime?.getHostMutation(input);
      // Existing mode-only Commands also recorded a write of the empty provider list.
      const operationCount =
        prior?.kind === 'config.user.write' &&
        (prior.safeRequest as JsonObject).operationCount === 2
          ? 2
          : 1;
      return mutate(
        input,
        'config.patch',
        'user',
        { scope: 'user', ifMatch, operationCount },
        { webSearch, searchProviders, credential: null, expectedReadSet } as unknown as Json,
        async () => {
          const state = assertReadSet(expectedReadSet);
          if (
            state.explicit.webSearch !== undefined &&
            canonical(state.explicit.webSearch) !== canonical(setting)
          )
            throw new AgentError('web_search_settings_override');
          if (
            setting.mode === 'provider' &&
            !registeredSearchBindings(state.user.value).some(
              ({ choice }) => choice.id === setting.bindingId,
            )
          )
            throw new AgentError('web_search_configuration_invalid');
          const result = userConfiguration.update({
            ifMatch,
            // Old search provider declarations and vault entries remain dormant.
            operations: [{ kind: 'set', path: ['webSearch'], value: setting }],
            validatePublication() {
              assertReadSet(expectedReadSet);
            },
          });
          return { etag: result.etag };
        },
      );
    },
    async readProviders(input) {
      if (
        !options.runtime ||
        (await options.runtime.getMetadata()).storeId !== input.expectedStoreId
      )
        throw new AgentError('store_mismatch');
      try {
        const state = rawModels();
        const providers = providerSettingsFacts(
          state.user.value,
          state.effective.models ?? [],
          state.effective.modelId ?? null,
        );
        const sources = [
          ...(Array.isArray(state.user.value._providerConnections)
            ? (state.user.value._providerConnections as JsonObject[])
            : []),
          ...((state.user.value.models ?? []) as JsonObject[]),
        ];
        // Settings is an explicit local inspection, not a model-start gate.
        // Resolve at most once per exact reference, never once per model row.
        type Readiness = NonNullable<ModelSettingsView['credentialReadiness']>['status'];
        const checked = new Map<string, Promise<Readiness | undefined>>();
        const inspections: Promise<void>[] = [];
        // The OS may be locked or ask for user presence. Return unverified rather
        // than holding the settings panel indefinitely or claiming a missing key.
        async function inspect(source: JsonObject): Promise<Readiness | undefined> {
          let timeout: number | NodeJS.Timeout | undefined;
          try {
            return await Promise.race([
              localCredentialReadiness(source),
              new Promise<undefined>((resolve) => {
                timeout = setTimer(resolve, 3000);
              }),
            ]);
          } finally {
            if (timeout !== undefined) clearTimer(timeout);
          }
        }
        for (const provider of providers) {
          for (const connection of provider.connections) {
            if (!connection.canWrite && provider.id !== 'codex') continue;
            const source = sources.find((entry) => providerConnectionId(entry) === connection.id);
            if (!source) continue;
            const key =
              typeof source.credentialRef === 'string' && provider.id !== 'codex'
                ? source.credentialRef
                : connection.id;
            let result = checked.get(key);
            if (!result) {
              result = inspect(source);
              checked.set(key, result);
            }
            inspections.push(
              result.then((status) => {
                if (status !== undefined) connection.credentialReadiness = status;
              }),
            );
          }
        }
        await Promise.all(inspections);
        assertReadSet(state.readSet);
        return {
          storeId: input.expectedStoreId,
          readSet: state.readSet,
          providers,
          errors: [],
        };
      } catch (error) {
        return {
          storeId: input.expectedStoreId,
          readSet: null,
          providers: (() => {
            try {
              const facts = providerSettingsFacts(
                { _providerConnections: userConfiguration.readProviderConnections() },
                [],
              );
              for (const provider of facts)
                for (const connection of provider.connections) connection.canWrite = false;
              return facts;
            } catch {
              return providerSettingsFacts({}, []);
            }
          })(),
          errors: [publicError(error).code],
        };
      }
    },
    async discoverProviders(input) {
      try {
        if (
          !options.runtime ||
          (await options.runtime.getMetadata()).storeId !== input.expectedStoreId
        )
          throw new AgentError('store_mismatch');
        input.signal?.throwIfAborted();
        const { baseURL, connection, originalRef } = prepareProvider(input);
        // A read cannot send an existing Vault key to a newly supplied endpoint.
        if (
          input.operation.credential === 'keep' &&
          safeProviderEndpoint(connection!.baseURL) !== baseURL
        )
          throw new AgentError('provider_discovery_endpoint_mismatch');
        const secret =
          input.operation.credential === 'replace'
            ? input.secret
            : input.operation.credential === 'keep'
              ? await options.modelVault.resolve(originalRef as string)
              : undefined;
        input.signal?.throwIfAborted();
        assertReadSet(input.expectedReadSet);
        const modelNames = await discoverProviderModels(
          baseURL,
          secret,
          input.signal,
          undefined,
          await options.networkPolicy?.(),
        );
        input.signal?.throwIfAborted();
        const actual = assertReadSet(input.expectedReadSet);
        return {
          storeId: input.expectedStoreId,
          readSet: actual.readSet,
          operation: { ...input.operation, baseURL },
          modelNames,
        };
      } catch (error) {
        if (input.signal?.aborted) throw new AgentError('provider_discovery_cancelled');
        throw publicError(error);
      }
    },
    async updateProviders(input) {
      const ifMatch = input.expectedReadSet.userEtag;
      const operation = structuredClone(input.operation);
      if (!validInitialModelSettings(operation) || !validRemovedModelNames(operation))
        throw new AgentError('invalid_request');
      if (operation.initialModelSettings && options.runtime) {
        if ((await options.runtime.getMetadata()).storeId !== input.expectedStoreId)
          throw new AgentError('store_mismatch');
        // State-dependent draft validation applies only to fresh commands.
        // A successful add has already made its draft rows existing; replay
        // must consult the original mutation identity, not reject that state.
        const prior = await options.runtime.getHostMutation(input);
        if (!prior) {
          const fresh = rawModels();
          // Stale candidates belong to the normal durable read-set conflict
          // path, not to a misleading invalid-draft error.
          if (canonical(fresh.readSet) === canonical(input.expectedReadSet)) {
            const existingNames = new Set(
              ((fresh.user.value.models ?? []) as JsonObject[])
                .filter((entry) => providerConnectionId(entry) === operation.connectionId)
                .map((entry) => entry.model),
            );
            if (operation.initialModelSettings.some((row) => existingNames.has(row.name)))
              throw new AgentError('invalid_request');
          }
        }
      }
      return mutate(
        input,
        'provider_settings.update',
        'user',
        {
          scope: 'user',
          ifMatch,
          operationCount: 1,
          providerSettings: {
            expectedReadSet: input.expectedReadSet as unknown as Json,
            operation,
          },
        },
        {
          expectedReadSet: input.expectedReadSet as unknown as Json,
          operation,
          secret: input.secret ?? null,
        },
        async () => {
          let credentialState: CredentialState = 'unchanged';
          let configurationState: ConfigurationState = 'not_attempted';
          let storedRef: string | undefined;
          try {
            const {
              state,
              provider,
              baseURL,
              raw,
              existing,
              originalRef,
              declaration,
              connection,
            } = prepareProvider({
              ...input,
              operation,
            });
            if (operation.kind === 'remove') {
              const removedIds = new Set(existing.map((model) => model.id));
              const models = raw.filter((model) => !removedIds.has(model.id));
              const validateRemoval = (candidate: JsonObject) => {
                const fresh = assertReadSet(input.expectedReadSet);
                const effective = resolveConfiguration({
                  defaults: { modelId: null, models: [], tools: [], skills: [], mcp: [] },
                  user: candidate,
                  explicit: fresh.explicit,
                });
                createConfigurationSnapshot(effective);
                if (effective.models?.some((model) => removedIds.has(model.id)))
                  throw new AgentError('provider_settings_override');
                if (effective.modelId && removedIds.has(effective.modelId))
                  throw new AgentError('provider_default_model_in_use');
                if (modelRoleModelIds(effective.modelRoles).some((id) => removedIds.has(id)))
                  throw new AgentError('provider_model_role_in_use');
              };
              validateRemoval(projectModelReferences(state.user.value, models));
              configurationState = 'outcome_unknown';
              let result: ReturnType<typeof updateConfigurationFile>;
              try {
                result = userConfiguration.update({
                  ifMatch,
                  operations: [
                    { kind: 'set', path: ['models'], value: models },
                    ...(operation.connectionId &&
                    providerEfforts(state.user.value).some(
                      (p) => p.connectionId === operation.connectionId && p.choices,
                    )
                      ? [
                          {
                            kind: 'remove' as const,
                            path: ['providerEfforts', operation.connectionId],
                          },
                        ]
                      : []),
                  ],
                  ...(declaration ? { removeProviderConnection: operation.connectionId! } : {}),
                  validateCandidate: validateRemoval,
                  validatePublication() {
                    assertReadSet(input.expectedReadSet);
                  },
                });
              } catch (error) {
                if (
                  !(error instanceof ConfigurationError) ||
                  error.code !== 'configuration_publication_uncertain'
                )
                  configurationState = 'not_attempted';
                throw error;
              }
              configurationState = 'published';
              return { etag: result.etag, credentialState, configurationState };
            }
            const removeNames = operation.removeModelNames
              ? providerModelNames(operation.removeModelNames)
              : [];
            const removedModels =
              removeNames.length > 0
                ? existing.filter((model) => removeNames.includes(String(model.model)))
                : [];
            const removedIds = new Set(removedModels.map((model) => String(model.id)));
            if (removeNames.length) {
              if (!connection || operation.connectionId === null)
                throw new AgentError('provider_settings_override');
              if (removedModels.length !== removeNames.length)
                throw new AgentError('provider_settings_override');
            }
            // A directory refresh never changes an existing protocol implicitly.
            const protocol = modelProtocol(provider.id, operation.protocol ?? connection?.protocol);
            if (connection && provider.id === 'openai' && protocol !== connection.protocol)
              throw new AgentError('provider_protocol_locked');
            let names = providerModelNames(operation.modelNames);
            if (
              !names.length &&
              !removeNames.length &&
              !operation.modelChanges &&
              operation.effortChoices === undefined
            ) {
              const secret =
                operation.credential === 'replace'
                  ? input.secret
                  : operation.credential === 'keep'
                    ? await options.modelVault.resolve(originalRef as string)
                    : undefined;
              names = await discoverProviderModels(
                baseURL,
                secret,
                undefined,
                undefined,
                await options.networkPolicy?.(),
              );
            }
            // Discovery may take time. A stale read never consumes a new credential.
            assertReadSet(input.expectedReadSet);
            let opaqueRef =
              operation.credential === 'keep'
                ? (originalRef as string)
                : operation.credential === 'replace'
                  ? `credential:${crypto.randomUUID()}`
                  : undefined;
            const connectionId = operation.connectionId ?? randomBytes(32).toString('hex');
            const name =
              operation.name === undefined ? undefined : providerConnectionName(operation.name);
            const models = structuredClone(raw).filter(
              (model) => !removedIds.has(String(model.id)),
            );
            const changed: JsonObject[] = [];
            for (const model of models) {
              if (!existing.some((entry) => entry.id === model.id)) continue;
              model.connectionId = connectionId;
              if (name !== undefined) model.providerLabel = name;
              model.baseURL = baseURL;
              model.protocol = protocol;
              if (opaqueRef) model.credentialRef = opaqueRef;
              else delete model.credentialRef;
              changed.push(model);
            }
            const aliases = new Map<string, string | null>();
            const priorNames = new Map<string, string>();
            const preferences = new Map(operation.modelChanges?.map((row) => [row.modelId, row]));
            const originalRows = new Map(changed.map((row) => [row.id, row]));
            const targets = providerRenameTargets(operation, existing, names);
            for (const [id, patch] of preferences) {
              const model = originalRows.get(id);
              if (!model) throw new AgentError('provider_settings_override');
              const next = targets.get(id);
              if (next) {
                if (typeof model.providerName !== 'string')
                  throw new AgentError('provider_settings_override');
                removedIds.add(id);
                const newId = routeId(model.providerName, next);
                priorNames.set(newId, String(model.model));
                model.id = newId;
                model.model = next;
              }
              if (patch.alias !== undefined) aliases.set(String(model.id), patch.alias);
              if (patch.enabled !== undefined) model.enabled = patch.enabled;
              const value = patch.contextWindowTokens;
              if (value !== undefined) {
                const selected = state.effective.models?.find((entry) => entry.id === id);
                if (
                  !selected ||
                  !contextSettings(
                    selected,
                    state.explicitModels.get(id),
                    state.sources.get(id),
                    true,
                  ).contextWindowEditable
                )
                  throw new ConfigurationError('model_settings_override');
                const caps: JsonObject = { ...(model.modelCapabilities as JsonObject | undefined) };
                if (value === null) delete caps.contextWindowTokens;
                else caps.contextWindowTokens = value;
                if (Object.keys(caps).length) model.modelCapabilities = caps;
                else delete model.modelCapabilities;
              }
            }
            const effort =
              operation.effortChoices === undefined
                ? undefined
                : { connectionId, choices: operation.effortChoices };
            const effortEdit = effort ? providerEffortEdit(state.user.value, effort) : undefined;
            const existingNames = new Set(existing.map((model) => model.model));
            if (operation.initialModelSettings?.some((row) => existingNames.has(row.name)))
              throw new AgentError('invalid_request');
            const additions = userConfiguration.createModels(
              provider.id,
              names.filter((name) => !existingNames.has(name)),
              changed.length ? changed : declaration ? [declaration] : [],
            );
            const initial = new Map(operation.initialModelSettings?.map((row) => [row.name, row]));
            for (const identity of additions) {
              const preference = initial.get(identity.model);
              if (preference?.alias) aliases.set(identity.id, preference.alias);
              const model: JsonObject = {
                ...identity,
                provider: provider.id,
                connectionId,
                ...(name !== undefined
                  ? { providerLabel: name }
                  : typeof changed[0]?.providerLabel === 'string'
                    ? { providerLabel: changed[0].providerLabel }
                    : typeof declaration?.providerLabel === 'string'
                      ? { providerLabel: declaration.providerLabel }
                      : operation.connectionId === null &&
                          'providerName' in identity &&
                          typeof identity.providerName === 'string'
                        ? { providerLabel: provider.label }
                        : {}),
                protocol,
                baseURL,
                enabled: preference?.enabled ?? false,
                ...(preference?.contextWindowTokens === undefined
                  ? {}
                  : { modelCapabilities: { contextWindowTokens: preference.contextWindowTokens } }),
                ...(opaqueRef ? { credentialRef: opaqueRef } : {}),
              };
              models.push(model);
              changed.push(model);
            }
            const validate = (candidate: JsonObject) => {
              const fresh = assertReadSet(input.expectedReadSet);
              const effective = resolveConfiguration({
                defaults: { modelId: null, models: [], tools: [], skills: [], mcp: [] },
                user: candidate,
                explicit: fresh.explicit,
              });
              createConfigurationSnapshot(effective);
              if (effective.models?.some((model) => removedIds.has(String(model.id))))
                throw new AgentError('provider_settings_override');
              if (modelRoleModelIds(effective.modelRoles).some((id) => removedIds.has(id)))
                throw new AgentError('provider_model_role_in_use');
              for (const model of changed) {
                const actual = effective.models?.find((entry) => entry.id === model.id);
                if (
                  !actual ||
                  ['provider', 'protocol', 'model', 'baseURL', 'credentialRef'].some(
                    (key) => actual[key] !== model[key],
                  ) ||
                  configured(actual).length
                )
                  throw new AgentError('provider_settings_override');
                const priorName = priorNames.get(String(model.id));
                const patch = preferences.get(
                  priorName ? routeId(String(model.providerName), priorName) : String(model.id),
                );
                if (patch?.enabled !== undefined && (actual.enabled !== false) !== patch.enabled)
                  throw new AgentError('provider_settings_override');
                if (patch?.contextWindowTokens !== undefined)
                  verifyContextWindow(actual, patch.contextWindowTokens);
                const preference = initial.get(String(model.model));
                if (preference && (actual.enabled !== false) !== preference.enabled)
                  throw new AgentError('provider_settings_override');
                if (preference?.contextWindowTokens !== undefined)
                  verifyContextWindow(actual, preference.contextWindowTokens);
              }
              const defaultModel = effective.models?.find(
                (model) => model.id === effective.modelId,
              );
              if (effective.modelId && (!defaultModel || configured(defaultModel).length))
                throw new AgentError('model_settings_default_unconfigured');
            };
            // Preflight the complete candidate before either publication medium is touched.
            validate(projectModelReferences(state.user.value, models, priorNames));
            if (operation.credential === 'replace') {
              credentialState = 'outcome_unknown';
              const stored = await options.modelVault.put(input.secret!);
              // Do not publish a reference merely because the backend accepted
              // a write. Verify the exact value via the same Vault read path
              // that model admission will use. On failure preserve the prior
              // configuration and report the uncertain write; never auto-delete.
              if ((await options.modelVault.resolve(stored)) !== input.secret)
                throw new ConfigurationError('credential_unavailable');
              credentialState = 'stored';
              storedRef = stored.id;
              opaqueRef = stored.id;
              for (const model of changed) model.credentialRef = stored.id;
            }
            configurationState = 'outcome_unknown';
            let result: ReturnType<typeof updateConfigurationFile>;
            try {
              result = userConfiguration.update({
                ifMatch,
                aliases,
                priorNames,
                searchCredential:
                  storedRef && input.secret
                    ? searchCredentialHint(baseURL, storedRef, input.secret)
                    : undefined,
                operations: [
                  { kind: 'set', path: ['models'], value: models },
                  ...(effortEdit ? [effortEdit] : []),
                ],
                validateCandidate(candidate) {
                  validate(candidate);
                  if (effort) verifyProviderEfforts(candidate, effort);
                },
                validatePublication() {
                  assertReadSet(input.expectedReadSet);
                },
              });
            } catch (error) {
              if (
                !(error instanceof ConfigurationError) ||
                error.code !== 'configuration_publication_uncertain'
              )
                configurationState = 'not_attempted';
              throw error;
            }
            configurationState = 'published';
            return {
              etag: result.etag,
              credentialState,
              configurationState,
              ...(storedRef ? { opaqueRef: storedRef } : {}),
            };
          } catch (error) {
            throw new ProviderMutationFailure(
              publicError(error).code,
              credentialState,
              configurationState,
              storedRef,
            );
          }
        },
      );
    },
    async updateModels(input) {
      if (input.scope !== 'user') throw new AgentError('model_settings_user_scope_required');
      await pathFor(input);
      const ifMatch = input.expectedReadSet.userEtag;
      return mutate(
        input,
        'model_settings.update',
        'user',
        {
          scope: input.scope,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ifMatch,
          operationCount: 1,
          modelSettings: {
            expectedReadSet: input.expectedReadSet as unknown as Json,
            operation: input.operation,
          },
        },
        {
          scope: input.scope,
          workspaceId: input.workspaceId ?? null,
          expectedReadSet: input.expectedReadSet as unknown as Json,
          operation: input.operation,
        },
        async () => {
          const state = assertReadSet(input.expectedReadSet);
          const operation = input.operation;
          let operations: ConfigurationEdit[];
          let roleValue: ModelRoleConfiguration | null | undefined;
          if (operation.kind === 'providerEfforts') {
            operations = [providerEffortEdit(state.user.value, operation)];
          } else if (operation.kind === 'modelRole') {
            if (operation.role !== 'fast') throw new ConfigurationError('invalid_user_model_role');
            if (operation.value === null) {
              roleValue = null;
              if (state.user.value.modelRoles === undefined) {
                if (state.effective.modelRoles?.fast)
                  throw new ConfigurationError('model_settings_override');
                return { etag: ifMatch, postReadSet: { ...input.expectedReadSet } };
              }
              operations = [{ kind: 'remove', path: ['modelRoles'] }];
            } else {
              const normalized = normalizeModelRoleValue(operation.value);
              const validateTarget = (target: ModelRoleTargetConfiguration) => {
                const model = state.effective.models?.find((entry) => entry.id === target.model);
                if (!model) throw new AgentError('model_settings_model_missing');
                if (model.enabled === false) throw new AgentError('model_settings_model_disabled');
                if (configured(model).length)
                  throw new AgentError('model_settings_model_unconfigured');
                if (target.reasoningEffort !== undefined) {
                  const connection = providerEfforts(state.user.value).find(
                    (entry) => entry.connectionId === providerConnectionId(model),
                  );
                  if (
                    connection?.choices &&
                    !connection.choices.some((choice) => choice === target.reasoningEffort)
                  )
                    throw new ConfigurationError('invalid_user_model_role');
                }
              };
              validateTarget(normalized);
              if (normalized.purposes?.sessionTitle)
                validateTarget(normalized.purposes.sessionTitle);
              if (normalized.purposes?.autoApproval)
                validateTarget(normalized.purposes.autoApproval);
              roleValue = normalized;
              operations = [
                {
                  kind: 'set',
                  path: ['modelRoles'],
                  value: { fast: normalized as unknown as Json },
                },
              ];
            }
          } else {
            const selected = state.effective.models?.find(
              (model) => model.id === operation.modelId,
            );
            if (!selected) throw new AgentError('model_settings_model_missing');
            if (
              (operation.kind === 'default' ||
                operation.kind === 'contextWindow' ||
                (operation.kind === 'enabled' && operation.enabled)) &&
              configured(selected).length
            )
              throw new AgentError('model_settings_model_unconfigured');
            if (operation.kind === 'default' && selected.enabled === false)
              throw new AgentError('model_settings_model_disabled');
            const target = state.user.value;
            const index = Array.isArray(target.models)
              ? target.models.findIndex(
                  (model) =>
                    !!model &&
                    typeof model === 'object' &&
                    !Array.isArray(model) &&
                    model.id === selected.id,
                )
              : -1;
            const explicitModel = state.explicitModels.get(selected.id);
            if (operation.kind === 'contextWindow') {
              operations = [
                contextWindowEdit(
                  selected,
                  index,
                  state.sources.get(selected.id),
                  explicitModel,
                  operation.contextWindowTokens,
                ),
              ];
            } else if (operation.kind === 'default') {
              operations = [{ kind: 'set', path: ['modelId'], value: selected.id }];
            } else if (operation.kind === 'enabled') {
              const { enabled } = operation;
              const entry = { id: selected.id, enabled };
              operations = [
                index >= 0
                  ? { kind: 'set', path: ['models', index, 'enabled'], value: enabled }
                  : Array.isArray(target.models)
                    ? { kind: 'set', path: ['models', target.models.length], value: entry }
                    : { kind: 'set', path: ['models'], value: [entry] },
              ];
            } else {
              let edit: ConfigurationEdit;
              if (configured(selected).length)
                throw new AgentError('model_reasoning_effort_unsupported');
              if (
                operation.reasoningEffort !== null &&
                !reasoningEfforts.includes(operation.reasoningEffort)
              )
                throw new AgentError('invalid_model_options');
              if (explicitModel && Object.hasOwn(explicitModel, 'options'))
                throw new ConfigurationError('model_settings_override');
              const localModel = index >= 0 ? (target.models as JsonObject[])[index]! : undefined;
              if (operation.reasoningEffort === null) {
                const localOptions = localModel?.options;
                if (
                  localOptions &&
                  typeof localOptions === 'object' &&
                  !Array.isArray(localOptions) &&
                  Object.hasOwn(localOptions, 'reasoningEffort')
                ) {
                  const remaining = { ...localOptions };
                  delete remaining.reasoningEffort;
                  edit = Object.keys(remaining).length
                    ? { kind: 'set', path: ['models', index, 'options'], value: remaining }
                    : { kind: 'remove', path: ['models', index, 'options'] };
                } else {
                  // A clear without a local override is an idempotent metadata intent.
                  edit = {
                    kind: 'set',
                    path: [
                      'models',
                      index >= 0 ? index : Array.isArray(target.models) ? target.models.length : 0,
                    ],
                    value: localModel ?? { id: selected.id },
                  };
                  if (!Array.isArray(target.models))
                    edit = { kind: 'set', path: ['models'], value: [{ id: selected.id }] };
                }
              } else {
                const value = {
                  ...(selected.options as JsonObject | undefined),
                  reasoningEffort: operation.reasoningEffort,
                };
                edit =
                  index >= 0
                    ? { kind: 'set', path: ['models', index, 'options'], value }
                    : Array.isArray(target.models)
                      ? {
                          kind: 'set',
                          path: ['models', target.models.length],
                          value: { id: selected.id, options: value },
                        }
                      : {
                          kind: 'set',
                          path: ['models'],
                          value: [{ id: selected.id, options: value }],
                        };
              }
              operations = [edit];
            }
          }
          let candidateDigest: string | undefined;
          const result = userConfiguration.update({
            ifMatch,
            operations,
            validateCandidate(candidate) {
              const fresh = assertReadSet(input.expectedReadSet);
              const effective = resolveConfiguration({
                defaults: { modelId: null, models: [], tools: [], skills: [], mcp: [] },
                user: candidate,
                explicit: fresh.explicit,
              });
              const candidateSnapshot = createConfigurationSnapshot(effective);
              if (operation.kind === 'providerEfforts') verifyProviderEfforts(candidate, operation);
              else if (operation.kind === 'modelRole') {
                if (canonical(effective.modelRoles?.fast ?? null) !== canonical(roleValue ?? null))
                  throw new ConfigurationError('model_settings_override');
              } else {
                const actual = effective.models?.find((model) => model.id === operation.modelId);
                if (operation.kind === 'contextWindow') {
                  if (!actual || configured(actual).length)
                    throw new ConfigurationError('model_settings_model_unconfigured');
                  verifyContextWindow(actual, operation.contextWindowTokens);
                } else if (
                  !actual ||
                  (operation.kind === 'default'
                    ? effective.modelId !== operation.modelId
                    : operation.kind === 'effort'
                      ? operation.reasoningEffort !== null &&
                        parseModelPreset(actual.options).reasoningEffort !==
                          operation.reasoningEffort
                      : actual.enabled !== operation.enabled &&
                        !(operation.enabled && actual.enabled === undefined))
                )
                  throw new ConfigurationError('model_settings_override');
              }
              const defaultModel = effective.models?.find(
                (model) => model.id === effective.modelId,
              );
              if (
                effective.modelId !== null &&
                effective.modelId !== undefined &&
                (!defaultModel || configured(defaultModel).length)
              )
                throw new ConfigurationError('model_settings_default_unconfigured');
              // Capture this validated publication candidate, never a later dynamic-source read.
              candidateDigest = candidateSnapshot.digest;
            },
            validatePublication() {
              assertReadSet(input.expectedReadSet);
            },
          });
          return {
            etag: result.etag,
            ...(candidateDigest === undefined
              ? {}
              : {
                  postReadSet: {
                    userEtag: result.etag,
                    workspaceEtag: null,
                    explicitDigest: input.expectedReadSet.explicitDigest,
                    effectiveDigest: candidateDigest,
                  },
                }),
          };
        },
      );
    },
    async patch(input) {
      if (
        input.scope === 'workspace' &&
        input.operations.some((operation) =>
          ['modelId', 'models', 'modelRoles'].includes(String(operation.path[0])),
        )
      )
        throw new AgentError('model_settings_user_scope_required');
      const path = await pathFor(input);
      if (
        input.operations.some(
          (operation) =>
            !(input.scope === 'workspace' && operation.path[0] === 'skillSources') &&
            !(
              operation.path[0] === 'agent' &&
              ['tools', 'skills', 'mcp', 'model'].includes(String(operation.path[1]))
            ) &&
            !(input.scope === 'user' && operation.path[0] === 'providers'),
        )
      )
        throw new AgentError('unsupported_configuration_field');
      return mutate(
        input,
        'config.patch',
        input.scope === 'workspace' ? input.workspaceId! : 'user',
        {
          scope: input.scope,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ifMatch: input.ifMatch,
          operationCount: input.operations.length,
        },
        {
          scope: input.scope,
          workspaceId: input.workspaceId ?? null,
          ifMatch: input.ifMatch,
          operations: input.operations as unknown as Json,
        },
        async () => ({
          etag: (input.scope === 'user' ? userConfiguration.update : updateConfigurationFile)({
            path,
            windowsPathPolicy: input.scope === 'user' ? 'private' : 'scope',
            ifMatch: input.ifMatch,
            operations: input.operations,
            ...(input.scope === 'workspace' ? { validateCandidate: withoutProjectModels } : {}),
          }).etag,
        }),
      );
    },
    async repair(input) {
      if (
        input.scope === 'workspace' &&
        [
          'models',
          'modelId',
          'modelRoles',
          'provider',
          'model',
          'disabledModels',
          'modelOptions',
        ].some((key) => Object.hasOwn(input.value, key))
      )
        throw new AgentError('model_settings_user_scope_required');
      if (input.scope === 'workspace') withoutProjectModels(input.value);
      else userConfiguration.normalize(input.value);
      const path = await pathFor(input);
      return mutate(
        input,
        'config.repair',
        input.scope === 'workspace' ? input.workspaceId! : 'user',
        {
          scope: input.scope,
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ifMatch: input.ifMatch,
        },
        {
          scope: input.scope,
          workspaceId: input.workspaceId ?? null,
          ifMatch: input.ifMatch,
          value: input.value,
        },
        async () => {
          const result = repairConfigurationFile({
            path,
            windowsPathPolicy: input.scope === 'user' ? 'private' : 'scope',
            ifMatch: input.ifMatch,
            value: input.value,
          });
          return { etag: result.etag };
        },
      );
    },
    async putCredential(input) {
      const owner: JsonObject =
        input.credentialOwner === 'models' ? { credentialOwner: 'models' } : {};
      const vault = input.credentialOwner === 'models' ? options.modelVault : options.profileVault;
      return mutate(
        input,
        'credential.put',
        'user',
        { scope: 'user', persistence: options.persistence, ...owner },
        { secret: input.secret, ...owner },
        async () => {
          const ref = await vault.put(input.secret);
          if ((await vault.resolve(ref)) !== input.secret)
            throw new ConfigurationError('credential_unavailable');
          return { opaqueRef: ref.id, persistence: ref.persistence };
        },
      );
    },
    async revokeCredential(input) {
      const owner: JsonObject =
        input.credentialOwner === 'models' ? { credentialOwner: 'models' } : {};
      const vault = input.credentialOwner === 'models' ? options.modelVault : options.profileVault;
      return mutate(
        input,
        'credential.revoke',
        'user',
        { scope: 'user', opaqueRef: input.opaqueRef, persistence: options.persistence, ...owner },
        { opaqueRef: input.opaqueRef, ...owner },
        async () => {
          await vault.revoke(input.opaqueRef);
          return { opaqueRef: input.opaqueRef, persistence: options.persistence };
        },
      );
    },
    async getMutation(input) {
      if (!options.runtime) throw new AgentError('store_unavailable');
      const record = await options.runtime.getHostMutation({
        ...input,
        expectedStoreId: input.expectedStoreId,
      });
      if (!record) return null;
      if (
        record.kind !== 'config.user.write' &&
        record.kind !== 'config.workspace.write' &&
        record.kind !== 'config.repair' &&
        record.kind !== 'credential.put' &&
        record.kind !== 'credential.revoke'
      )
        return null;
      return publicMutation(record);
    },
  };
}
