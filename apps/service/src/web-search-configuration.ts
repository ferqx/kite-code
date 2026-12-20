import { createHash } from 'node:crypto';
import {
  ConfigurationError,
  type createCredentialVault,
  type JsonObject,
} from '@kite-ai/agent/config';
import { isWebSearchApiKey, webSearchProviderBaseURL } from './web-search-providers';

import {
  type DirectSearchAdapter,
  directSearchService,
  isDirectSearchAdapter,
  matchesSearchPlan,
  modelSearchService,
  type SearchCredentialHint,
} from './web-search-services';

export { isWebSearchApiKey };

export function searchCredentialHint(
  baseURL: unknown,
  credentialRef: string,
  secret: unknown,
): SearchCredentialHint | undefined {
  const service = directSearchService(baseURL);
  if (!service) return;
  if (!isWebSearchApiKey(secret)) return { credentialRef, kind: 'unavailable' };
  if (service.adapter === 'minimax-search' && matchesSearchPlan(service.adapter, secret))
    return { credentialRef, kind: 'minimax-plan' };
  if (service.adapter === 'bailian-search' && !matchesSearchPlan(service.adapter, secret))
    return { credentialRef, kind: 'unavailable' };
  return undefined;
}

export type WebSearchSettings =
  | { mode: 'disabled' }
  | { mode: 'auto'; providerId?: string }
  | { mode: 'provider'; providerId: string };

export type SearchConnection =
  | { kind: 'provider'; providerAlias: string }
  | { kind: 'dedicated'; baseURL: string; credentialRef: string };

export type SearchProviderConfig<
  Direct extends DirectSearchAdapter = 'deepseek-search' | 'perplexity-search',
> = {
  id: string;
  name: string;
  connection: SearchConnection;
} & ({ adapter: Direct; maxResults?: number } | { adapter: 'openai-search'; modelId: string });

export type WebSearchConfiguration = {
  webSearch: WebSearchSettings;
  searchProviders: SearchProviderConfig[];
};
type ResolvedProvider = SearchProviderConfig<DirectSearchAdapter>;
type Adapter = ResolvedProvider['adapter'];
type Vault = ReturnType<typeof createCredentialVault>;
const ref = /^credential:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const modelId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

function fail(code = 'web_search_configuration_invalid'): never {
  throw new ConfigurationError(code);
}
function record(value: unknown, fields?: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value)) ||
    (fields && Object.keys(value).some((key) => !fields.includes(key)))
  )
    return fail();
  return value as Record<string, unknown>;
}
function identifier(value: unknown): string {
  return typeof value === 'string' && id.test(value) ? value : fail();
}
function endpoint(adapter: Adapter, value: unknown): string {
  if (typeof value !== 'string') return fail('web_search_connection_invalid');
  try {
    return webSearchProviderBaseURL(adapter, value);
  } catch {
    return fail('web_search_connection_invalid');
  }
}
// The dormant independent-account format stays closed. Extra adapters are Service-derived only.
function provider(value: unknown): SearchProviderConfig;
function provider(value: unknown, derived: true): ResolvedProvider;
function provider(value: unknown, derived = false): ResolvedProvider {
  const candidate = record(value);
  const adapter = candidate.adapter;
  if (
    adapter !== 'deepseek-search' &&
    adapter !== 'perplexity-search' &&
    adapter !== 'openai-search' &&
    !(derived && isDirectSearchAdapter(adapter))
  )
    return fail();
  record(candidate, [
    'id',
    'name',
    'adapter',
    'connection',
    adapter === 'openai-search' ? 'modelId' : 'maxResults',
  ]);
  const name = candidate.name;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name !== name.trim() ||
    name.length > 120 ||
    [...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
    Buffer.from(name, 'utf8').toString('utf8') !== name
  )
    return fail();
  const input = record(candidate.connection);
  let connection: SearchConnection;
  if (input.kind === 'provider') {
    record(input, ['kind', 'providerAlias']);
    connection = { kind: 'provider', providerAlias: identifier(input.providerAlias) };
  } else if (input.kind === 'dedicated') {
    record(input, ['kind', 'baseURL', 'credentialRef']);
    if (typeof input.credentialRef !== 'string' || !ref.test(input.credentialRef))
      return fail('web_search_connection_invalid');
    connection = {
      kind: 'dedicated',
      baseURL: endpoint(adapter, input.baseURL),
      credentialRef: input.credentialRef,
    };
  } else return fail();
  const common = { id: identifier(candidate.id), name, connection };
  if (adapter === 'openai-search') {
    if (typeof candidate.modelId !== 'string' || !modelId.test(candidate.modelId)) return fail();
    return { ...common, adapter, modelId: candidate.modelId };
  }
  const limit = candidate.maxResults;
  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 10)
  )
    return fail();
  return { ...common, adapter, ...(limit === undefined ? {} : { maxResults: limit }) };
}

export function parseWebSearchConfiguration(raw: unknown): WebSearchConfiguration {
  const input = record(raw);
  const items = input.searchProviders === undefined ? [] : input.searchProviders;
  if (!Array.isArray(items) || items.length > 128) return fail();
  const searchProviders = items.map((item) => provider(item));
  const ids = new Set(searchProviders.map((p) => p.id));
  if (ids.size !== searchProviders.length) return fail();
  const settings = record(input.webSearch === undefined ? { mode: 'auto' } : input.webSearch);
  const mode = settings.mode;
  if (mode !== 'auto' && mode !== 'provider' && mode !== 'disabled') return fail();
  record(settings, mode === 'disabled' ? ['mode'] : ['mode', 'providerId']);
  if (mode === 'disabled' || (mode === 'auto' && settings.providerId === undefined))
    return { webSearch: { mode }, searchProviders };
  const providerId = identifier(settings.providerId);
  if (!ids.has(providerId)) return fail('web_search_provider_unavailable');
  return { webSearch: { mode, providerId }, searchProviders };
}

export function webSearchCredentialScope(
  profileAccessKey: string,
  configured: SearchProviderConfig,
) {
  const item = provider(configured);
  if (!profileAccessKey || item.connection.kind !== 'dedicated')
    return fail('web_search_connection_invalid');
  return {
    namespace: 'web.search' as const,
    ownerDigest: createHash('sha256')
      .update(
        JSON.stringify([
          profileAccessKey,
          item.id,
          item.adapter,
          item.connection.baseURL,
          item.connection.credentialRef,
        ]),
      )
      .digest('hex'),
  };
}

function userConnections(user: JsonObject) {
  const aliases = new Map<string, JsonObject[]>();
  const owners = new Map<string, Set<unknown>>();
  for (const list of [user._providerConnections, user.models]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      if (typeof entry.credentialRef === 'string') {
        const observed = owners.get(entry.credentialRef) ?? new Set();
        observed.add(entry.providerName);
        owners.set(entry.credentialRef, observed);
      }
      if (typeof entry.providerName !== 'string' || !id.test(entry.providerName)) continue;
      const group = aliases.get(entry.providerName) ?? [];
      group.push(entry);
      aliases.set(entry.providerName, group);
    }
  }
  return { aliases, owners };
}
function aliasBinding(
  alias: string,
  adapter: Adapter,
  connections: ReturnType<typeof userConnections>,
) {
  const group = connections.aliases.get(alias);
  const first = group?.[0];
  const direct = modelSearchService(first?.provider, first?.baseURL);
  if (
    !first ||
    !group ||
    (adapter === 'openai-search' ? first.provider !== 'openai' : adapter !== direct?.adapter) ||
    (adapter === 'minimax-search' && first.miniMaxPlan !== true) ||
    typeof first.credentialRef !== 'string' ||
    !ref.test(first.credentialRef) ||
    connections.owners.get(first.credentialRef)?.size !== 1
  )
    return fail('web_search_connection_invalid');
  const baseURL = endpoint(adapter, first.baseURL);
  if (
    group.some(
      (entry) =>
        entry.provider !== first.provider ||
        entry.credentialRef !== first.credentialRef ||
        endpoint(adapter, entry.baseURL) !== baseURL,
    )
  )
    return fail('web_search_connection_invalid');
  return { baseURL, credentialRef: first.credentialRef };
}
function connectionLabel(entry: JsonObject, alias: string) {
  const label = entry.providerLabel;
  return typeof label === 'string' &&
    label.trim() &&
    label.length <= 120 &&
    !/[\p{Cc}\p{Cf}]/u.test(label) &&
    Buffer.from(label, 'utf8').toString('utf8') === label
    ? label.trim().replace(/\s+/gu, ' ')
    : // ASCII identifiers may be 128 characters. The provider name and status allow only 120.
      alias.slice(0, 120);
}

type DerivedDeepSeek =
  | { status: 'configured'; label: string }
  | { status: 'unavailable' | 'ambiguous'; label?: never };

export type SearchBindingChoice = { id: string; name: string };

export const isSearchBindingId = (value: unknown): value is string =>
  typeof value === 'string' && /^bind-[0-9a-f]{64}$/.test(value);

// The public settings protocol uses opaque binding IDs. Files use the declaration key.
function namedSearchId(id: string) {
  return (
    'bind-' +
    createHash('sha256')
      .update(JSON.stringify(['searchProviders', id]))
      .digest('hex')
  );
}
export function webSearchPreference(user: JsonObject): WebSearchSettings {
  const settings = record(user.webSearch === undefined ? { mode: 'auto' } : user.webSearch, [
    'mode',
    'providerId',
    'bindingId',
  ]);
  if (
    settings.mode === 'provider' &&
    typeof settings.providerId === 'string' &&
    settings.bindingId === undefined
  )
    return {
      mode: 'provider',
      providerId: isSearchBindingId(settings.providerId)
        ? settings.providerId
        : namedSearchId(settings.providerId),
    };
  if (Object.hasOwn(settings, 'bindingId')) {
    if (
      settings.mode !== 'provider' ||
      !isSearchBindingId(settings.bindingId) ||
      'providerId' in settings
    )
      return fail();
    return { mode: 'provider', providerId: settings.bindingId };
  }
  if (settings.mode !== 'auto' && settings.mode !== 'provider' && settings.mode !== 'disabled')
    return fail();
  return { mode: settings.mode === 'disabled' ? 'disabled' : 'auto' };
}

function directChoices(user: JsonObject, connections: ReturnType<typeof userConnections>) {
  const modelRows = new Set(Array.isArray(user.models) ? user.models : []);
  const declarations = new Set(
    Array.isArray(user._providerConnections) ? user._providerConnections : [],
  );
  const choices = new Map<string, ResolvedProvider>();
  const defaultAliases = new Set<string>();
  const declaredDefaults = new Set(
    Array.isArray(user._declaredDefaultModelIds) ? user._declaredDefaultModelIds : [user.modelId],
  );
  for (const [alias, group] of connections.aliases) {
    const service = modelSearchService(group[0]!.provider, group[0]!.baseURL);
    if (
      !service ||
      group.some(
        (entry) =>
          entry.searchUnavailable ||
          (entry.protocol !== undefined &&
            entry.protocol !== 'chat-completions' &&
            !(entry.protocol === 'responses' && service.provider === 'compatible')),
      ) ||
      group.some(
        (entry) => declarations.has(entry) && (entry.enabled === false || entry.remove === true),
      )
    )
      continue;
    const models = group.filter((entry) => modelRows.has(entry));
    const enabled = models.filter(
      (model) =>
        (model.enabled === undefined || model.enabled === true) &&
        model.remove !== true &&
        typeof model.id === 'string' &&
        model.id.length > 0 &&
        typeof model.model === 'string' &&
        model.model.trim(),
    );
    // An explicit connection needs no selected model; an account whose models are all disabled is dormant.
    if (models.length && !enabled.length) continue;
    try {
      aliasBinding(alias, service.adapter, connections);
    } catch (error) {
      if (error instanceof ConfigurationError) continue;
      throw error;
    }
    if (enabled.some((model) => declaredDefaults.has(model.id))) defaultAliases.add(alias);
    choices.set(alias, {
      id: alias,
      name: connectionLabel(group[0]!, alias),
      adapter: service.adapter,
      connection: { kind: 'provider', providerAlias: alias },
    });
  }
  return { choices, defaultAliases };
}

/** Derive paid search only from an enabled official user-owned model account. Discovery never opens the vault. */
export function automaticWebSearchConfiguration(
  user: JsonObject,
  preferredProviderAlias?: string,
  currentProviderAlias?: string,
) {
  const settings = webSearchPreference(user);
  const { choices, defaultAliases } = directChoices(user, userConnections(user));
  const all = [...choices.values()];
  // Only the historic DeepSeek fallback can apply to a different Chat Completions provider.
  const deepSeek = all.filter((entry) => entry.adapter === 'deepseek-search');
  const defaults = deepSeek.filter((entry) => defaultAliases.has(entry.id));
  const selected =
    deepSeek.find((entry) => entry.id === preferredProviderAlias) ??
    (defaults.length === 1 ? defaults[0] : undefined) ??
    (deepSeek.length === 1 ? deepSeek[0] : undefined);
  const derivedDeepSeek: DerivedDeepSeek = selected
    ? { status: 'configured', label: selected.name }
    : { status: deepSeek.length > 1 ? 'ambiguous' : 'unavailable' };
  const current = choices.get(currentProviderAlias ?? '');
  if (settings.mode !== 'disabled' && current && current.adapter !== 'deepseek-search') {
    // An implicit first model is not permission to choose between accounts for the same service.
    const confirmed =
      current.id === preferredProviderAlias ||
      (defaultAliases.has(current.id) &&
        all.filter((other) => other.adapter === current.adapter && defaultAliases.has(other.id))
          .length === 1) ||
      !all.some((other) => other.adapter === current.adapter && other.id !== current.id);
    return {
      webSearch: { mode: 'provider', providerId: current.id } as const,
      searchProviders: confirmed ? [current] : [],
      derivedDeepSeek,
    };
  }
  return {
    webSearch:
      settings.mode === 'disabled'
        ? { mode: 'disabled' as const }
        : { mode: 'auto' as const, ...(selected ? { providerId: selected.id } : {}) },
    searchProviders: selected ? [selected] : [],
    derivedDeepSeek,
  };
}

function accountLabel(provider: ResolvedProvider) {
  const label = `${provider.name}（${provider.id}）`;
  return label.length <= 128 ? label : provider.id;
}

/** Manual search uses only a configured direct search API. Never expose model or credential details. */
export function registeredSearchBindings(user: JsonObject) {
  const connections = userConnections(user);
  const bindings: { choice: SearchBindingChoice; provider: ResolvedProvider }[] = [];
  if (Array.isArray(user.searchProviders)) {
    for (const raw of user.searchProviders) {
      const entry = provider(raw);
      bindings.push({ choice: { id: namedSearchId(entry.id), name: entry.name }, provider: entry });
    }
  }
  const labels = new Set<string>();
  const reserved = new Set(['自动', '已关闭', '绑定不可用']);
  for (const provider of directChoices(user, connections).choices.values()) {
    const { baseURL, credentialRef } = aliasBinding(provider.id, provider.adapter, connections);
    const digest = createHash('sha256')
      .update(JSON.stringify([provider.adapter, provider.id, baseURL, credentialRef]))
      .digest('hex');
    bindings.push({ choice: { id: `bind-${digest}`, name: provider.name }, provider });
    if (labels.has(provider.name)) reserved.add(provider.name);
    labels.add(provider.name);
    // A custom name can itself match the disambiguated label of a different account.
    // Reserve every fallback up front so the result is independent of declaration order.
    reserved.add(accountLabel(provider));
  }
  for (const { choice, provider } of bindings) {
    if (reserved.has(choice.name)) choice.name = accountLabel(provider);
  }
  return bindings;
}

export function searchDeclarationKey(user: JsonObject, id: string) {
  if (Array.isArray(user.searchProviders)) {
    for (const raw of user.searchProviders) {
      const entry = provider(raw);
      if (namedSearchId(entry.id) === id) return entry.id;
    }
  }
  return id;
}
export function manualWebSearchConfiguration(user: JsonObject, bindingId: string) {
  const provider = registeredSearchBindings(user).find(
    ({ choice }) => choice.id === bindingId,
  )?.provider;
  return {
    webSearch: { mode: 'provider' as const, providerId: provider?.id ?? bindingId },
    searchProviders: provider ? [provider] : [],
  };
}

export function freezeWebSearchProvider(
  configured: ResolvedProvider,
  options: {
    user: JsonObject;
    profileAccessKey: string;
    modelVault: Pick<Vault, 'resolve'>;
  },
): Readonly<{
  bindingDigest: string;
  adapter: Adapter;
  baseURL: string;
  maxResults?: number;
  modelId?: string;
  resolveApiKey(): Promise<string>;
}> {
  const { profileAccessKey, modelVault } = options;
  const item = provider(configured, true);
  const connection = item.connection;
  if (connection.kind !== 'provider') return fail('web_search_connection_invalid');
  const { baseURL, credentialRef } = aliasBinding(
    connection.providerAlias,
    item.adapter,
    userConnections(options.user),
  );
  return Object.freeze({
    bindingDigest: createHash('sha256')
      .update(
        JSON.stringify([
          'kite-web-search-binding-v1',
          profileAccessKey,
          item.id,
          item.adapter,
          baseURL,
          connection.kind,
          connection.providerAlias,
          credentialRef,
          item.adapter === 'openai-search' ? item.modelId : (item.maxResults ?? 5),
        ]),
      )
      .digest('hex'),
    adapter: item.adapter,
    baseURL,
    ...(item.adapter === 'openai-search'
      ? { modelId: item.modelId }
      : { maxResults: item.maxResults ?? 5 }),
    async resolveApiKey(): Promise<string> {
      try {
        const secret = await modelVault.resolve(credentialRef);
        if (isWebSearchApiKey(secret)) return secret;
      } catch {
        /* Keep backend and credential diagnostics private. */
      }
      return fail('web_search_credential_unavailable');
    },
  });
}
