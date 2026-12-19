import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import {
  type ConfigurationDocument,
  type ConfigurationEdit,
  ConfigurationError,
  type JsonObject,
  type ModelRoleConfiguration,
  type ModelRoleMapConfiguration,
  type ModelRoleTargetConfiguration,
  readConfigurationFile,
  updateConfigurationFile,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { type ReasoningEffort, reasoningEfforts } from '@kite-ai/ai';
import type { createCodexLocalSource } from './codex-auth';
import type { ProviderParameterSource } from './model-parameters';
import { providerConnectionId } from './model-providers';
import { userConfigurationPath } from './user-configuration-path';
import { searchCredentialHint } from './web-search-configuration';
import type { SearchCredentialHint } from './web-search-services';

const object = (value: Json | undefined): JsonObject => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ConfigurationError('invalid_user_configuration');
  return value;
};
const routeId = (provider: string, name: string) =>
  `model-${createHash('sha256')
    .update(JSON.stringify([provider, name]))
    .digest('hex')
    .slice(0, 40)}`;
const secretReference = (provider: string, secret: string) => {
  const hash = createHash('sha256')
    .update(JSON.stringify(['user-config-key-v1', provider, secret]))
    .digest('hex');
  return `credential:${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
};
const nameOf = (entry: Json) => (typeof entry === 'string' ? entry : object(entry).name);
const assemblyForm = (raw: JsonObject) =>
  raw.provider === undefined && (raw.models !== undefined || raw.modelId !== undefined);
const roleObject = (value: Json | undefined): JsonObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
function roleEffort(value: Json | undefined): ReasoningEffort | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !reasoningEfforts.includes(value as ReasoningEffort))
    throw new ConfigurationError('invalid_user_model_role');
  return value as ReasoningEffort;
}
function parseModelRoleTarget(
  value: Json | undefined,
  resolveModel: (value: Json | undefined) => string | undefined,
): ModelRoleTargetConfiguration {
  if (typeof value === 'string') {
    const model = resolveModel(value);
    if (!model) throw new ConfigurationError('invalid_user_model_role');
    return { model };
  }
  const target = roleObject(value);
  if (!target || Object.keys(target).some((key) => !['model', 'reasoningEffort'].includes(key)))
    throw new ConfigurationError('invalid_user_model_role');
  const model = resolveModel(target.model);
  if (!model) throw new ConfigurationError('invalid_user_model_role');
  const reasoningEffort = roleEffort(target.reasoningEffort);
  return { model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}
function roleEffortAllowed(
  raw: JsonObject,
  models: readonly JsonObject[],
  target: ModelRoleTargetConfiguration | undefined,
) {
  if (!target?.reasoningEffort) return true;
  const choices = roleObject(raw.providerEfforts);
  if (!choices) return true;
  const model = models.find((entry) => entry.id === target.model);
  if (!model) return false;
  let connection: string;
  try {
    connection = providerConnectionId(model);
  } catch {
    return false;
  }
  const allowed = choices[connection];
  return !Array.isArray(allowed) || allowed.includes(target.reasoningEffort);
}
function assertRoleEfforts(
  raw: JsonObject,
  models: readonly JsonObject[],
  roles: ModelRoleMapConfiguration | undefined,
) {
  const fast = roles?.fast;
  if (!fast) return;
  if (
    !roleEffortAllowed(raw, models, fast) ||
    !roleEffortAllowed(raw, models, fast.purposes?.sessionTitle) ||
    !roleEffortAllowed(raw, models, fast.purposes?.autoApproval)
  )
    throw new ConfigurationError('invalid_user_model_role');
}
function parseModelRoles(
  value: Json | undefined,
  resolveModel: (value: Json | undefined) => string | undefined,
): ModelRoleMapConfiguration | undefined {
  if (value === undefined) return undefined;
  const roles = roleObject(value);
  if (!roles || Object.keys(roles).some((key) => key !== 'fast'))
    throw new ConfigurationError('invalid_user_model_role');
  const rawFast = roles.fast;
  if (rawFast === undefined) return undefined;
  if (typeof rawFast === 'string') {
    const model = resolveModel(rawFast);
    if (!model) throw new ConfigurationError('invalid_user_model_role');
    return { fast: { model } };
  }
  const fast = roleObject(rawFast);
  if (
    !fast ||
    Object.keys(fast).some((key) => !['model', 'reasoningEffort', 'purposes'].includes(key))
  )
    throw new ConfigurationError('invalid_user_model_role');
  const model = resolveModel(fast.model);
  if (!model) throw new ConfigurationError('invalid_user_model_role');
  const reasoningEffort = roleEffort(fast.reasoningEffort);
  let purposes: ModelRoleConfiguration['purposes'];
  if (fast.purposes !== undefined) {
    const rawPurposes = roleObject(fast.purposes);
    if (
      !rawPurposes ||
      Object.keys(rawPurposes).some((key) => !['sessionTitle', 'autoApproval'].includes(key))
    )
      throw new ConfigurationError('invalid_user_model_role');
    purposes = {
      ...(rawPurposes.sessionTitle === undefined
        ? {}
        : { sessionTitle: parseModelRoleTarget(rawPurposes.sessionTitle, resolveModel) }),
      ...(rawPurposes.autoApproval === undefined
        ? {}
        : { autoApproval: parseModelRoleTarget(rawPurposes.autoApproval, resolveModel) }),
    };
  }
  return {
    fast: {
      model,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(purposes && Object.keys(purposes).length ? { purposes } : {}),
    },
  };
}
function route(value: Json | undefined): { provider: string; name: string } | undefined {
  if (value === undefined || value === null) return;
  if (typeof value === 'string') {
    const separator = value.indexOf(':');
    if (separator > 0 && value.slice(separator + 1).trim())
      return {
        provider: value.slice(0, separator).trim(),
        name: value.slice(separator + 1).trim(),
      };
  } else {
    const entry = object(value);
    if (entry.default !== undefined) return route(entry.default);
    if (typeof entry.provider === 'string' && typeof entry.name === 'string')
      return { provider: entry.provider, name: entry.name };
  }
  throw new ConfigurationError('invalid_user_model_selection');
}
/** One user document. Raw keys stay private; callers receive the neutral assembly shape. */
export function createUserConfiguration(
  path = userConfigurationPath(homedir()),
  codex?: Pick<ReturnType<typeof createCodexLocalSource>, 'discover'>,
) {
  const readRaw = () => readConfigurationFile({ path, windowsPathPolicy: 'private' });
  function localProviders(raw: JsonObject): JsonObject {
    const providers = raw.provider === undefined ? {} : object(raw.provider);
    const local = codex?.discover();
    if (!local || Object.hasOwn(providers, local.alias)) return providers;
    return {
      ...providers,
      [local.alias]: {
        type: 'codex',
        name: local.name,
        protocol: 'responses',
        baseURL: 'https://chatgpt.com/backend-api/codex',
        models: local.models.map((model) => ({ ...model })),
        ...(local.defaultModel ? { model: local.defaultModel } : {}),
        ...(local.reasoningEffort === undefined ? {} : { effort: local.reasoningEffort }),
      },
    };
  }
  function connection(alias: string, provider: JsonObject): JsonObject {
    const family =
      provider.type === 'openai-compatible' ||
      (provider.type === undefined && !['openai', 'deepseek', 'ollama'].includes(alias))
        ? 'compatible'
        : (provider.type ?? alias);
    const endpoint =
      provider.baseURL ??
      (
        {
          openai: 'https://api.openai.com/v1',
          deepseek: 'https://api.deepseek.com/v1',
          ollama: 'http://localhost:11434/v1',
        } as Record<string, string>
      )[String(family)];
    return {
      provider: family,
      providerName: alias,
      ...(provider.enabled === false ? { enabled: false } : {}),
      ...(typeof provider.name === 'string' ? { providerLabel: provider.name } : {}),
      ...(provider.protocol === undefined ? {} : { protocol: provider.protocol }),
      ...(endpoint === undefined ? {} : { baseURL: endpoint }),
      ...(typeof provider.credentialRef === 'string'
        ? { credentialRef: provider.credentialRef }
        : typeof provider.apiKey === 'string' && provider.apiKey
          ? { credentialRef: secretReference(alias, provider.apiKey) }
          : {}),
    };
  }
  function readProviderConnections(): JsonObject[] {
    const raw = readRaw().value;
    if (assemblyForm(raw)) return [];
    const providers = localProviders(raw);
    return Object.entries(providers).map(([alias, value]) =>
      connection(
        alias,
        value && typeof value === 'object' && !Array.isArray(value)
          ? value
          : { type: 'unsupported' },
      ),
    );
  }
  function normalize(raw: JsonObject, sources?: Map<string, ProviderParameterSource>): JsonObject {
    // The assembly form remains valid in this same file for explicitly configured hosts.
    if (assemblyForm(raw)) {
      const ids = new Set(
        Array.isArray(raw.models)
          ? raw.models.flatMap((entry) => {
              const model = roleObject(entry);
              return model && model.remove !== true && typeof model.id === 'string'
                ? [model.id]
                : [];
            })
          : [],
      );
      const roles = parseModelRoles(raw.modelRoles, (value) =>
        typeof value === 'string' && ids.has(value) ? value : undefined,
      );
      const result = {
        ...structuredClone(raw),
        _providerConnections: [],
        _declaredDefaultModelIds: typeof raw.modelId === 'string' ? [raw.modelId] : [],
      } as JsonObject;
      if (roles) {
        const assemblyModels = Array.isArray(raw.models)
          ? raw.models.flatMap((entry) => {
              const model = roleObject(entry);
              return model && model.remove !== true ? [model] : [];
            })
          : [];
        assertRoleEfforts(raw, assemblyModels, roles);
        result.modelRoles = roles as unknown as Json;
      } else delete result.modelRoles;
      return result;
    }
    const providers = localProviders(raw);
    const disabled = raw.disabledModels ?? [];
    if (!Array.isArray(disabled)) throw new ConfigurationError('invalid_user_configuration');
    const overrides = raw.modelOptions === undefined ? {} : object(raw.modelOptions);
    const models: JsonObject[] = [];
    const connections: JsonObject[] = [];
    const declaredDefaults: string[] = [];
    let preferred: string | undefined;
    let localPreferred: string | undefined;
    for (const [alias, value] of Object.entries(providers)) {
      const provider = object(value);
      const metadataConnection = connection(alias, provider);
      const hint =
        provider.credentialRef === undefined && typeof metadataConnection.credentialRef === 'string'
          ? searchCredentialHint(
              metadataConnection.baseURL,
              metadataConnection.credentialRef,
              provider.apiKey,
            )
          : provider.searchCredential;
      const kind =
        hint &&
        typeof hint === 'object' &&
        !Array.isArray(hint) &&
        hint.credentialRef === metadataConnection.credentialRef
          ? hint.kind
          : undefined;
      // Search metadata is deliberately absent from model rows and their SDK options.
      connections.push({
        ...metadataConnection,
        ...(kind === 'unavailable' ? { searchUnavailable: true } : {}),
        ...(kind === 'minimax-plan' ? { miniMaxPlan: true } : {}),
      });
      const entries =
        provider.models ?? (typeof provider.model === 'string' ? [provider.model] : []);
      if (!Array.isArray(entries)) throw new ConfigurationError('invalid_user_configuration');
      const names = new Set<string>();
      const kwargs = provider.modelKwargs === undefined ? {} : object(provider.modelKwargs);
      for (const entry of entries) {
        const name = nameOf(entry);
        if (typeof name !== 'string' || !name.trim() || names.has(name))
          throw new ConfigurationError('invalid_user_model');
        names.add(name);
        const id = routeId(alias, name);
        const metadata = typeof entry === 'string' ? {} : object(entry);
        const inheritedWindow =
          metadata.contextWindowTokens === undefined
            ? metadata.contextWindow
            : metadata.contextWindowTokens;
        // Keep route preferences separate from the provider's catalogue (including local Codex).
        // A window is a local capacity fact and must never enter the SDK request options.
        const override = overrides[id] === undefined ? {} : object(overrides[id]);
        const { contextWindowTokens = inheritedWindow, ...requestOptions } = override;
        const enabled = !disabled.some((item) => {
          const selected = route(item);
          return selected?.provider === alias && selected.name === name;
        });
        const defaults: JsonObject = {
          ...(typeof provider.effort === 'string' ? { reasoningEffort: provider.effort } : {}),
          ...(typeof metadata.maxOutputTokens === 'number'
            ? { maxOutputTokens: metadata.maxOutputTokens }
            : {}),
          ...(kwargs.maxTokens === undefined ? {} : { maxOutputTokens: kwargs.maxTokens }),
          ...Object.fromEntries(
            ['temperature', 'topP', 'maxOutputTokens'].flatMap((key) =>
              kwargs[key] === undefined ? [] : [[key, kwargs[key]!]],
            ),
          ),
        };
        sources?.set(id, { inheritedWindow });
        const options: JsonObject = { ...defaults, ...requestOptions };
        models.push({
          id,
          ...metadataConnection,
          model: name,
          enabled,
          ...(contextWindowTokens !== undefined || typeof metadata.maxOutputTokens === 'number'
            ? {
                modelCapabilities: {
                  ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
                  ...(typeof metadata.maxOutputTokens === 'number'
                    ? { maxOutputTokens: metadata.maxOutputTokens }
                    : {}),
                },
              }
            : {}),
          ...(Object.keys(options).length ? { options } : {}),
        });
        if (enabled && (provider.model === name || metadata.default === true)) {
          declaredDefaults.push(id);
          if (metadataConnection.provider === 'codex') localPreferred ??= id;
          else preferred ??= id;
        }
      }
    }
    const selection = route(raw.model);
    const selectedId = selection && routeId(selection.provider, selection.name);
    const modelIds = new Set(models.map((model) => String(model.id)));
    const roles = parseModelRoles(raw.modelRoles, (value) => {
      if (value === undefined) return;
      try {
        const selected = route(value);
        if (!selected) return;
        const id = routeId(selected.provider, selected.name);
        return modelIds.has(id) ? id : undefined;
      } catch {
        return undefined;
      }
    });
    const result = structuredClone(raw);
    for (const key of ['provider', 'model', 'disabledModels', 'modelOptions']) delete result[key];
    if (roles) {
      assertRoleEfforts(raw, models, roles);
      result.modelRoles = roles as unknown as Json;
    } else delete result.modelRoles;
    return {
      ...result,
      models,
      _providerConnections: connections,
      // The legacy modelId may be a list-order fallback. Only declared defaults can select a paid search account.
      _declaredDefaultModelIds: selectedId ? [selectedId] : declaredDefaults,
      modelId:
        selectedId ??
        preferred ??
        models.find((model) => model.enabled && model.provider !== 'codex')?.id ??
        localPreferred ??
        models.find((model) => model.enabled)?.id ??
        null,
    };
  }
  const read = (sources?: Map<string, ProviderParameterSource>): ConfigurationDocument => {
    const document = readRaw();
    return { ...document, value: normalize(document.value, sources) };
  };
  function createModels(
    provider: string,
    names: readonly string[],
    related: readonly JsonObject[],
  ) {
    if (!names.length) return [];
    const raw = readRaw().value;
    if (assemblyForm(raw))
      return names.map((model) => ({ id: `model-${crypto.randomUUID()}`, model }));
    const providers = raw.provider === undefined ? {} : object(raw.provider);
    let alias = related.find((model) => typeof model.providerName === 'string')?.providerName as
      | string
      | undefined;
    if (!alias) {
      // Never recycle a deleted route namespace: saved sessions must not rebind to a new account.
      do {
        alias = `${provider}-${crypto.randomUUID()}`;
      } while (Object.hasOwn(providers, alias));
    }
    return names.map((model) => ({ id: routeId(alias, model), providerName: alias, model }));
  }
  function adaptEdits(
    raw: JsonObject,
    operations: readonly ConfigurationEdit[],
    removeProviderConnection?: string,
    searchCredential?: SearchCredentialHint,
  ) {
    const createsAssemblyModels =
      raw.provider === undefined &&
      operations.some(
        (edit) =>
          edit.kind === 'set' &&
          edit.path.length === 1 &&
          edit.path[0] === 'models' &&
          Array.isArray(edit.value) &&
          edit.value.every((model) => object(model).providerName === undefined),
      );
    if (assemblyForm(raw) || createsAssemblyModels) {
      let modelEdit: Extract<ConfigurationEdit, { kind: 'set' }> | undefined;
      for (const edit of operations)
        if (
          edit.kind === 'set' &&
          edit.path.length === 1 &&
          edit.path[0] === 'models' &&
          Array.isArray(edit.value)
        ) {
          modelEdit = edit;
          break;
        }
      if (!modelEdit) return operations;
      const before = Array.isArray(raw.models) ? (raw.models as JsonObject[]) : [];
      const after = modelEdit.value as Json[];
      const afterIds = new Set(
        after.map((entry) =>
          entry && typeof entry === 'object' && !Array.isArray(entry)
            ? String((entry as JsonObject).id)
            : typeof entry === 'string'
              ? entry
              : '',
        ),
      );
      const removed = before.filter((model) => !afterIds.has(String(model.id)));
      if (!removed.length) return operations;
      const edits = [...operations];
      const removedKeys = new Set<string>();
      for (const model of removed) {
        if (typeof model.model === 'string') {
          if (typeof model.provider === 'string')
            removedKeys.add(JSON.stringify([model.provider, model.model]));
          if (typeof model.providerName === 'string')
            removedKeys.add(JSON.stringify([model.providerName, model.model]));
        }
      }
      if (Array.isArray(raw.disabledModels)) {
        const disabled = raw.disabledModels.filter((item) => {
          const selected = route(item);
          return !selected || !removedKeys.has(JSON.stringify([selected.provider, selected.name]));
        });
        if (JSON.stringify(disabled) !== JSON.stringify(raw.disabledModels))
          edits.push({ kind: 'set', path: ['disabledModels'], value: disabled });
      }
      if (
        raw.modelOptions &&
        typeof raw.modelOptions === 'object' &&
        !Array.isArray(raw.modelOptions)
      ) {
        const modelOptions = structuredClone(raw.modelOptions);
        let changed = false;
        for (const model of removed) {
          const id = String(model.id);
          if (id in modelOptions) {
            delete modelOptions[id];
            changed = true;
          }
        }
        if (changed) edits.push({ kind: 'set', path: ['modelOptions'], value: modelOptions });
      }
      return edits;
    }
    const original = normalize(raw);
    const removedAlias =
      removeProviderConnection === undefined
        ? undefined
        : (original._providerConnections as JsonObject[]).find(
            (entry) => providerConnectionId(entry) === removeProviderConnection,
          )?.providerName;
    if (removeProviderConnection !== undefined && typeof removedAlias !== 'string')
      throw new ConfigurationError('provider_settings_override');
    const desired = structuredClone(original);
    for (const edit of operations) {
      let parent: JsonObject | Json[] = desired;
      for (let i = 0; i < edit.path.length - 1; i++) {
        const key = edit.path[i]!;
        const target = parent as Record<string | number, Json>;
        target[key] ??= typeof edit.path[i + 1] === 'number' ? [] : {};
        parent = target[key] as JsonObject | Json[];
      }
      const key = edit.path.at(-1)!;
      if (edit.kind === 'remove') {
        if (Array.isArray(parent) && typeof key === 'number') parent.splice(key, 1);
        else delete (parent as Record<string | number, Json>)[key];
      } else (parent as Record<string | number, Json>)[key] = structuredClone(edit.value);
    }
    const edits: ConfigurationEdit[] = operations.filter(
      (edit) => !['models', 'modelId', 'modelRoles'].includes(String(edit.path[0])),
    );
    if (operations.some((edit) => edit.path[0] === 'models' || edit.path[0] === 'modelId')) {
      const models = (desired.models ?? []) as JsonObject[];
      const providers = raw.provider === undefined ? {} : object(raw.provider);
      const originalModels = original.models as JsonObject[];
      const removedModels = originalModels.filter(
        (model) => !models.some((entry) => entry.id === model.id),
      );
      const removedRoutes = new Set(
        removedModels.map((model) => JSON.stringify([model.providerName, model.model])),
      );
      const disabled = ((raw.disabledModels ?? []) as Json[]).filter((item) => {
        const selected = route(item);
        if (selected?.provider === removedAlias) return false;
        if (selected && removedRoutes.has(JSON.stringify([selected.provider, selected.name])))
          return false;
        const model = models.find(
          (entry) => entry.providerName === selected?.provider && entry.model === selected?.name,
        );
        return !model || model.enabled === false;
      });
      const modelOptions: JsonObject =
        raw.modelOptions === undefined ? {} : structuredClone(object(raw.modelOptions));
      for (const removed of originalModels.filter(
        (model) =>
          model.providerName === removedAlias ||
          removedRoutes.has(JSON.stringify([model.providerName, model.model])),
      ))
        delete modelOptions[String(removed.id)];
      const grouped = new Map<string, JsonObject[]>();
      for (const model of models) {
        if (typeof model.providerName !== 'string')
          throw new ConfigurationError('user_model_route_missing');
        const entries = grouped.get(model.providerName) ?? [];
        entries.push(model);
        grouped.set(model.providerName, entries);
        if (
          model.enabled === false &&
          !disabled.some((item) => {
            const selected = route(item);
            return selected?.provider === model.providerName && selected?.name === model.model;
          })
        )
          disabled.push({ provider: model.providerName, name: model.model! });
        const before = (original.models as JsonObject[]).find((entry) => entry.id === model.id);
        // A new route gets its ID during provider creation. Publish its window with
        // the same JSONC edit so returning to the catalogue default remains possible.
        if (!before && model.modelCapabilities) {
          const { contextWindowTokens } = object(model.modelCapabilities);
          if (contextWindowTokens !== undefined) {
            const id = String(model.id);
            modelOptions[id] = { ...object(modelOptions[id] ?? {}), contextWindowTokens };
          }
        }
        if (JSON.stringify(before?.options) !== JSON.stringify(model.options)) {
          const id = String(model.id);
          const prior = object(modelOptions[id] ?? {});
          const next = object(model.options ?? {});
          const preferences = {
            ...(prior.contextWindowTokens === undefined
              ? {}
              : { contextWindowTokens: prior.contextWindowTokens }),
          };
          if (!Object.keys(preferences).length && model.options === undefined)
            delete modelOptions[id];
          else modelOptions[id] = { ...next, ...preferences };
        }
      }
      for (const [alias, entries] of grouped) {
        // Local Codex owns its account, endpoint and catalogue. Only the ordinary
        // model/default/effort preferences below are written to the user document.
        if (entries[0]?.provider === 'codex') {
          const before = (original.models as JsonObject[]).filter(
            (item) => item.providerName === alias,
          );
          if (
            entries.length !== before.length ||
            entries.some((entry, index) =>
              ['id', 'provider', 'providerName', 'model', 'baseURL', 'protocol'].some(
                (key) => entry[key] !== before[index]?.[key],
              ),
            )
          )
            throw new ConfigurationError('provider_settings_override');
          continue;
        }
        const originalModels = (original.models as JsonObject[]).filter(
          (item) => item.providerName === alias,
        );
        if (JSON.stringify(entries) === JSON.stringify(originalModels)) continue;
        const model = entries[0]!;
        if (
          entries.some((item) =>
            ['provider', 'protocol', 'baseURL', 'credentialRef', 'providerLabel'].some(
              (key) => item[key] !== model[key],
            ),
          )
        )
          throw new ConfigurationError('user_model_connection_conflict');
        const rawProvider = providers[alias] === undefined ? {} : object(providers[alias]);
        const originalModel =
          (original.models as JsonObject[]).find((item) => item.providerName === alias) ??
          (original._providerConnections as JsonObject[]).find(
            (item) => item.providerName === alias,
          );
        const originalEntries = Array.isArray(rawProvider.models)
          ? rawProvider.models
          : typeof rawProvider.model === 'string'
            ? [rawProvider.model]
            : [];
        const names = entries.map(
          (item) => originalEntries.find((entry) => nameOf(entry) === item.model) ?? item.model!,
        );
        if (JSON.stringify(originalEntries) !== JSON.stringify(names))
          edits.push({ kind: 'set', path: ['provider', alias, 'models'], value: names });
        if (!originalModel || originalModel.provider !== model.provider)
          edits.push({
            kind: 'set',
            path: ['provider', alias, 'type'],
            value: model.provider === 'compatible' ? 'openai-compatible' : model.provider!,
          });
        if (originalModel?.providerLabel !== model.providerLabel)
          edits.push(
            model.providerLabel === undefined
              ? { kind: 'remove', path: ['provider', alias, 'name'] }
              : { kind: 'set', path: ['provider', alias, 'name'], value: model.providerLabel },
          );
        if (originalModel?.protocol !== model.protocol)
          edits.push(
            model.protocol === undefined
              ? { kind: 'remove', path: ['provider', alias, 'protocol'] }
              : { kind: 'set', path: ['provider', alias, 'protocol'], value: model.protocol },
          );
        if (!originalModel || originalModel.baseURL !== model.baseURL)
          edits.push({ kind: 'set', path: ['provider', alias, 'baseURL'], value: model.baseURL! });
        if (!originalModel || originalModel.credentialRef !== model.credentialRef) {
          edits.push(
            model.credentialRef === undefined
              ? { kind: 'remove', path: ['provider', alias, 'credentialRef'] }
              : {
                  kind: 'set',
                  path: ['provider', alias, 'credentialRef'],
                  value: model.credentialRef,
                },
          );
          if (rawProvider.apiKey !== undefined)
            edits.push({ kind: 'remove', path: ['provider', alias, 'apiKey'] });
          if (searchCredential && searchCredential.credentialRef === model.credentialRef) {
            edits.push({
              kind: 'set',
              path: ['provider', alias, 'searchCredential'],
              value: searchCredential,
            });
          } else if (rawProvider.searchCredential !== undefined) {
            edits.push({ kind: 'remove', path: ['provider', alias, 'searchCredential'] });
          }
        }
      }
      for (const alias of Object.keys(providers)) {
        if (alias === removedAlias) {
          edits.push({ kind: 'remove', path: ['provider', alias] });
          continue;
        }
        if (
          !grouped.has(alias) &&
          (original.models as JsonObject[]).some((model) => model.providerName === alias)
        )
          edits.push({ kind: 'set', path: ['provider', alias, 'models'], value: [] });
        const rawProvider = object(providers[alias]);
        if (
          typeof rawProvider.model === 'string' &&
          removedModels.some(
            (model) => model.providerName === alias && model.model === rawProvider.model,
          )
        )
          edits.push({ kind: 'remove', path: ['provider', alias, 'model'] });
      }
      const selected = models.find((model) => model.id === desired.modelId);
      if (desired.modelId && !selected) throw new ConfigurationError('user_model_route_missing');
      const setsDefault = operations.some(
        (edit) => edit.kind === 'set' && edit.path.length === 1 && edit.path[0] === 'modelId',
      );
      if (
        selected &&
        (desired.modelId !== original.modelId || (setsDefault && !route(raw.model)))
      ) {
        const selection = raw.model;
        const nested =
          selection &&
          typeof selection === 'object' &&
          !Array.isArray(selection) &&
          selection.default !== undefined;
        const previous = nested ? selection.default : selection;
        edits.push({
          kind: 'set',
          path: nested ? ['model', 'default'] : ['model'],
          value:
            previous && typeof previous === 'object'
              ? { provider: selected.providerName!, name: selected.model! }
              : `${selected.providerName}:${selected.model}`,
        });
      } else if (!selected && raw.model !== undefined)
        edits.push({ kind: 'remove', path: ['model'] });
      if (JSON.stringify(raw.disabledModels ?? []) !== JSON.stringify(disabled))
        edits.push({ kind: 'set', path: ['disabledModels'], value: disabled });
      if (JSON.stringify(raw.modelOptions ?? {}) !== JSON.stringify(modelOptions))
        edits.push({ kind: 'set', path: ['modelOptions'], value: modelOptions });
    }
    if (
      JSON.stringify(desired.modelRoles ?? null) !== JSON.stringify(original.modelRoles ?? null)
    ) {
      if (desired.modelRoles === undefined) {
        if (raw.modelRoles !== undefined) edits.push({ kind: 'remove', path: ['modelRoles'] });
      } else {
        const desiredModels = new Map(
          ((desired.models ?? []) as JsonObject[]).map((model) => [String(model.id), model]),
        );
        const modelRef = (id: Json | undefined) => {
          const model = typeof id === 'string' ? desiredModels.get(id) : undefined;
          if (!model || typeof model.providerName !== 'string' || typeof model.model !== 'string')
            throw new ConfigurationError('invalid_user_model_role');
          return { provider: model.providerName, name: model.model };
        };
        const rawTarget = (value: Json | undefined) => {
          const target = roleObject(value);
          if (!target) throw new ConfigurationError('invalid_user_model_role');
          return {
            model: modelRef(target.model),
            ...(target.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: target.reasoningEffort }),
          };
        };
        const roles = roleObject(desired.modelRoles);
        const fast = roles && roleObject(roles.fast);
        if (fast) {
          const purposes = roleObject(fast.purposes);
          edits.push({
            kind: 'set',
            path: ['modelRoles'],
            value: {
              fast: {
                model: modelRef(fast.model),
                ...(fast.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: fast.reasoningEffort }),
                ...(purposes && Object.keys(purposes).length
                  ? {
                      purposes: {
                        ...(purposes.sessionTitle === undefined
                          ? {}
                          : { sessionTitle: rawTarget(purposes.sessionTitle) }),
                        ...(purposes.autoApproval === undefined
                          ? {}
                          : { autoApproval: rawTarget(purposes.autoApproval) }),
                      },
                    }
                  : {}),
              },
            },
          });
        }
      }
    }
    return edits;
  }
  function update(
    options: Omit<Parameters<typeof updateConfigurationFile>[0], 'path' | 'adaptEdits'> & {
      path?: string;
      removeProviderConnection?: string;
      searchCredential?: SearchCredentialHint;
    },
  ) {
    const result = updateConfigurationFile({
      ...options,
      path,
      windowsPathPolicy: 'private',
      adaptEdits: (raw) =>
        adaptEdits(
          raw,
          options.operations,
          options.removeProviderConnection,
          options.searchCredential,
        ),
      validateCandidate: (candidate) => options.validateCandidate?.(normalize(candidate)),
    });
    return { ...result, value: normalize(result.value) };
  }
  function resolveCredential(reference: string): string | undefined {
    const raw = readRaw().value;
    if (raw.provider === undefined) return;
    for (const [alias, value] of Object.entries(object(raw.provider))) {
      const provider = object(value);
      if (
        typeof provider.apiKey === 'string' &&
        provider.apiKey &&
        secretReference(alias, provider.apiKey) === reference
      )
        return provider.apiKey;
    }
    return undefined;
  }
  return {
    path,
    read,
    readChildConcurrency: () => readRaw().value.maxSubagents,
    normalize,
    update,
    createModels,
    resolveCredential,
    readProviderConnections,
  };
}
export type UserConfiguration = ReturnType<typeof createUserConfiguration>;

/** Projects can select tools and extensions; model routes belong to the user document. */
export function withoutProjectModels(value: JsonObject): JsonObject {
  const result = { ...value };
  delete result.models;
  delete result.modelId;
  delete result.modelRoles;
  delete result.provider;
  delete result.model;
  delete result.webSearch;
  delete result.searchProviders;
  delete result._providerConnections;
  delete result._declaredDefaultModelIds;
  return result;
}
