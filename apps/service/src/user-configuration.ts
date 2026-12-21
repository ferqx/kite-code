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
import { type ConfigurationLayer, projectLayer, userSettings } from './configuration-document';
import type { ProviderParameterSource } from './model-parameters';
import { providerConnectionId } from './model-providers';
import { userConfigurationPath } from './user-configuration-path';
import { searchDeclarationKey } from './web-search-configuration';
import type { SearchCredentialHint } from './web-search-services';

const object = (value: Json | undefined): JsonObject => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ConfigurationError('invalid_user_configuration');
  return value;
};
export const routeId = (provider: string, name: string) =>
  `model-${createHash('sha256')
    .update(JSON.stringify([provider, name]))
    .digest('hex')
    .slice(0, 40)}`;
const roleObject = (value: Json | undefined): JsonObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
// Apply the same reference changes to the preflight projection and the JSONC write.
export function projectModelReferences(
  original: JsonObject,
  models: JsonObject[],
  priorNames?: ReadonlyMap<string, string>,
) {
  const result: JsonObject = { ...original, models };
  const retained = new Set(models.map((row) => String(row.id)));
  const removed = new Set(
    (original.models as JsonObject[])
      .map((row) => String(row.id))
      .filter((id) => !retained.has(id)),
  );
  if (!removed.size) return result;
  const renamed = new Map<string, string>();
  for (const row of models) {
    const prior = priorNames?.get(String(row.id));
    if (prior) renamed.set(routeId(String(row.providerName), prior), String(row.id));
  }
  const selected = String(original.modelId);
  if (removed.has(selected)) result.modelId = renamed.get(selected) ?? null;
  const roles = roleObject(structuredClone(original.modelRoles));
  const fast = roleObject(roles?.fast);
  if (!roles || !fast) return result;
  const update = (target: JsonObject) => {
    const id = String(target.model);
    if (!removed.has(id)) return true;
    const replacement = renamed.get(id);
    if (!replacement) return false;
    target.model = replacement;
    return true;
  };
  // An absent fast role follows the default, including its normal effort policy.
  if (!update(fast)) {
    delete result.modelRoles;
    return result;
  }
  const purposes = roleObject(fast.purposes);
  if (purposes) {
    for (const key of ['sessionTitle', 'autoApproval']) {
      const target = roleObject(purposes[key]);
      if (target && !update(target)) delete purposes[key];
    }
    if (!Object.keys(purposes).length) delete fast.purposes;
  }
  result.modelRoles = roles;
  return result;
}

// Preserve comments inside a provider when editing an unrelated model or option.
function providerEdits(
  path: string[],
  before: Json | undefined,
  after: Json | undefined,
): ConfigurationEdit[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const previous = roleObject(before),
    current = roleObject(after);
  if (!previous || !current)
    return [after === undefined ? { kind: 'remove', path } : { kind: 'set', path, value: after }];
  const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
  return [...keys].flatMap((key) => providerEdits([...path, key], previous[key], current[key]));
}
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
  }
  throw new ConfigurationError('invalid_user_model_selection');
}
/** One user document. Raw keys stay private; callers receive the neutral assembly shape. */
export function createUserConfiguration(
  path = userConfigurationPath(homedir()),
  codex?: Pick<ReturnType<typeof createCodexLocalSource>, 'discover'>,
) {
  const readRaw = () => readConfigurationFile({ path, windowsPathPolicy: 'private' });
  function localProviders(data: ReturnType<typeof userSettings>): JsonObject {
    const { providers = {} } = data;
    const { codex: preferences, ...ordinary } = providers;
    const local = codex?.discover();
    if (!local) return ordinary;
    return {
      ...ordinary,
      [local.alias]: {
        ...preferences,
        type: 'codex',
        name: local.name,
        protocol: 'responses',
        baseURL: 'https://chatgpt.com/backend-api/codex',
        models: Object.fromEntries(
          local.models.map(({ name, ...metadata }) => [
            name,
            { ...metadata, ...preferences?.models?.[name] },
          ]),
        ),
        ...(local.defaultModel ? { model: local.defaultModel } : {}),
        ...(local.reasoningEffort ? { effort: local.reasoningEffort } : {}),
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
        : {}),
    };
  }
  function readProviderConnections(): JsonObject[] {
    const raw = readRaw().value;

    const providers = localProviders(userSettings(raw));
    return Object.entries(providers).map(([alias, value]) =>
      connection(
        alias,
        value && typeof value === 'object' && !Array.isArray(value)
          ? value
          : { type: 'unsupported' },
      ),
    );
  }
  function decode(
    raw: JsonObject,
    sources?: Map<string, ProviderParameterSource>,
  ): ConfigurationLayer {
    const data = userSettings(raw);
    const providers = localProviders(data);
    const { tools, skills, mcp, ...agent } = data.agent ?? {};
    const efforts: JsonObject = {};
    const models: JsonObject[] = [];
    const connections: JsonObject[] = [];
    const declaredDefaults: string[] = [];

    let localPreferred: string | undefined;
    for (const [alias, value] of Object.entries(providers)) {
      const provider = object(value);
      const metadataConnection = connection(alias, provider);
      const hint = provider.searchCredential ? object(provider.searchCredential) : undefined;
      connections.push({
        ...metadataConnection,
        ...(hint?.credentialRef === metadataConnection.credentialRef &&
        hint?.kind === 'minimax-plan'
          ? { miniMaxPlan: true }
          : {}),
        ...(hint?.credentialRef === metadataConnection.credentialRef && hint?.kind === 'unavailable'
          ? { searchUnavailable: true }
          : {}),
      });
      if (provider.efforts) efforts[providerConnectionId(metadataConnection)] = provider.efforts;
      for (const [name, entry] of Object.entries(object(provider.models ?? {}))) {
        const id = routeId(alias, name);
        const metadata = object(entry);
        const contextWindowTokens = metadata.contextWindowTokens;
        const enabled = provider.enabled !== false && metadata.enabled !== false;
        sources?.set(id, {
          inheritedWindow: undefined,
          alias: typeof metadata.alias === 'string' ? metadata.alias : undefined,
        });
        const options = {
          ...(provider.effort ? { reasoningEffort: provider.effort } : {}),
          ...object(metadata.options ?? {}),
        };
        models.push({
          id,
          ...metadataConnection,
          model: name,
          enabled,
          ...(contextWindowTokens !== undefined ||
          typeof metadata.maxOutputTokens === 'number' ||
          typeof metadata.imageInput === 'boolean'
            ? {
                modelCapabilities: {
                  ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
                  ...(typeof metadata.maxOutputTokens === 'number'
                    ? { maxOutputTokens: metadata.maxOutputTokens }
                    : {}),
                  ...(typeof metadata.imageInput === 'boolean'
                    ? { imageInput: metadata.imageInput }
                    : {}),
                },
              }
            : {}),
          ...(Object.keys(options).length ? { options } : {}),
        });
        if (
          enabled &&
          metadataConnection.provider === 'codex' &&
          (provider.model === name || metadata.default === true)
        ) {
          declaredDefaults.push(id);
          localPreferred ??= id;
        }
      }
    }
    const selection = route(agent.model);
    const selectedId = selection && routeId(selection.provider, selection.name);
    const modelIds = new Set(models.map((model) => String(model.id)));
    const roles = parseModelRoles(agent.modelRoles, (value) => {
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
    const result: JsonObject = {
      ...agent,
      ...(data.skillSources && { skills: data.skillSources }),
      ...(data.network && { network: { proxy: data.network.proxy ?? 'system' } }),
      providerEfforts: efforts,
      searchProviders: data.searchProviders,
      ...(data.network?.webFetch ? { webFetch: data.network.webFetch } : {}),
      ...(skills?.mode === 'all' ? { disabledSkillIds: skills.exclude ?? [] } : {}),
    };
    delete result.model;
    delete result.modelRoles;
    const fallback = models
      .filter(
        (m) =>
          m.enabled &&
          m.provider !== 'codex' &&
          (m.credentialRef || (m.provider !== 'deepseek' && m.provider !== 'openai')),
      )
      .sort((a, b) => {
        const left = String(a.providerName) + ':' + String(a.model),
          right = String(b.providerName) + ':' + String(b.model);
        return left < right ? -1 : left > right ? 1 : 0;
      })[0];
    if (roles) {
      assertRoleEfforts(result, models, roles);
      result.modelRoles = roles as unknown as Json;
    } else delete result.modelRoles;
    return {
      resources: { tools, skills, mcp },
      value: {
        ...result,
        models,
        _providerConnections: connections,
        // The inferred default may change when the catalogue changes. Only declared defaults can select a paid search account.
        _declaredDefaultModelIds: selectedId ? [selectedId] : declaredDefaults,
        modelId:
          selectedId ??
          fallback?.id ??
          localPreferred ??
          models.find((model) => model.enabled && model.provider === 'codex')?.id ??
          null,
      },
    };
  }
  function normalize(raw: JsonObject, sources?: Map<string, ProviderParameterSource>) {
    return decode(raw, sources).value;
  }
  const read = (
    sources?: Map<string, ProviderParameterSource>,
  ): ConfigurationDocument & ConfigurationLayer => {
    const document = readRaw();
    return { ...document, ...decode(document.value, sources) };
  };
  function createModels(
    provider: string,
    names: readonly string[],
    related: readonly JsonObject[],
  ) {
    if (!names.length) return [];
    const raw = readRaw().value;
    const providers = userSettings(raw).providers ?? {};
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
    aliases?: ReadonlyMap<string, string | null>,
    priorNames?: ReadonlyMap<string, string>,
  ) {
    const data = userSettings(raw);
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
    const edits: ConfigurationEdit[] = [];
    for (const op of operations) {
      const [field, key] = op.path;
      if (['models', 'modelId', 'modelRoles'].includes(String(field))) continue;
      if (field === 'modelOptions') {
        const row = (original.models as JsonObject[]).find((m) => m.id === key);
        if (!row || op.path[2] !== 'contextWindowTokens')
          throw new ConfigurationError('invalid_model_options');
        edits.push({
          ...op,
          path: [
            'providers',
            row.provider === 'codex' ? 'codex' : String(row.providerName),
            'models',
            String(row.model),
            'contextWindowTokens',
          ],
        });
      } else if (field === 'providerEfforts') {
        const owner = (original._providerConnections as JsonObject[]).find(
          (row) => providerConnectionId(row) === key,
        );
        if (!owner) throw new ConfigurationError('provider_settings_override');
        edits.push({
          ...op,
          path: [
            'providers',
            owner.provider === 'codex' ? 'codex' : String(owner.providerName),
            'efforts',
          ],
        });
      } else if (field === 'webSearch' && op.kind === 'set') {
        const settings = object(op.value);
        edits.push({
          kind: 'set',
          path: ['agent', 'webSearch'],
          value:
            settings.mode === 'provider'
              ? {
                  mode: 'provider',
                  providerId: searchDeclarationKey(original, String(settings.bindingId)),
                }
              : settings,
        });
      } else edits.push(op);
    }
    const models = desired.models as JsonObject[];
    if (operations.some((op) => op.path[0] === 'models')) {
      const refs = projectModelReferences(original, models, priorNames);
      // Catalogue remaps are defaults for untouched references, not overrides of
      // explicit choices made in the same atomic edit.
      if (operations.some((op) => op.path[0] === 'modelId')) {
        if (desired.modelId != null && !models.some((model) => model.id === desired.modelId))
          throw new ConfigurationError('invalid_user_model_selection');
      } else if (data.agent?.model) desired.modelId = refs.modelId!;
      if (!operations.some((op) => op.path[0] === 'modelRoles')) {
        if (refs.modelRoles === undefined) delete desired.modelRoles;
        else desired.modelRoles = refs.modelRoles;
      }
      if (typeof removedAlias === 'string')
        edits.push({ kind: 'remove', path: ['providers', removedAlias] });
      const groups = new Map<string, JsonObject[]>();
      for (const row of models) {
        if (
          typeof row.providerName !== 'string' ||
          typeof row.model !== 'string' ||
          row.id !== routeId(row.providerName, row.model)
        )
          throw new ConfigurationError('provider_settings_override');
        const rows = groups.get(row.providerName) ?? [];
        rows.push(row);
        groups.set(row.providerName, rows);
      }
      // Removing the final model keeps its connection available for later imports.
      const previousOwners = new Set(
        (original.models as JsonObject[]).map((row) => String(row.providerName)),
      );
      for (const owner of previousOwners) {
        if (owner !== removedAlias && !groups.has(owner))
          edits.push({ kind: 'set', path: ['providers', owner, 'models'], value: {} });
      }
      for (const [alias, rows] of groups) {
        const previous = (original.models as JsonObject[]).filter((m) => m.providerName === alias);
        if (
          JSON.stringify(previous) === JSON.stringify(rows) &&
          !rows.some((row) => aliases?.has(String(row.id)))
        )
          continue;
        const first = rows[0]!;
        const key = first.provider === 'codex' ? 'codex' : alias;
        const old = data.providers?.[key];
        const provider: JsonObject = { ...old };
        if (key !== 'codex') {
          if (old?.credentialRef !== first.credentialRef) {
            if (searchCredential && searchCredential.credentialRef === first.credentialRef)
              provider.searchCredential = { ...searchCredential };
            else delete provider.searchCredential;
          }
          provider.type = first.provider === 'compatible' ? 'openai-compatible' : first.provider!;
          for (const [key, source] of [
            ['name', 'providerLabel'],
            ['protocol', 'protocol'],
            ['baseURL', 'baseURL'],
            ['credentialRef', 'credentialRef'],
          ] as const) {
            if (first[source] === undefined) delete provider[key];
            else provider[key] = first[source]!;
          }
        }
        const catalogue: JsonObject = Object.create(null);
        for (const row of rows) {
          const name = String(row.model);
          const priorName = priorNames?.get(String(row.id)) ?? name;
          const entry: JsonObject = { ...old?.models?.[priorName] };
          // Presentation metadata stays out of effective models and their binding digests.
          const display = aliases?.get(String(row.id));
          if (display === null) delete entry.alias;
          else if (display !== undefined) entry.alias = display;
          const before = previous.find((m) => m.model === priorName);
          if (before?.enabled !== row.enabled) entry.enabled = row.enabled !== false;
          const caps = object(row.modelCapabilities ?? {});
          const beforeCaps = object(before?.modelCapabilities ?? {});
          if (caps.contextWindowTokens !== beforeCaps.contextWindowTokens) {
            if (caps.contextWindowTokens === undefined) delete entry.contextWindowTokens;
            else entry.contextWindowTokens = caps.contextWindowTokens;
          }
          if (caps.imageInput !== beforeCaps.imageInput) {
            if (caps.imageInput === undefined) delete entry.imageInput;
            else entry.imageInput = caps.imageInput;
          }
          if (JSON.stringify(row.options) !== JSON.stringify(before?.options)) {
            if (row.options === undefined) delete entry.options;
            else entry.options = row.options;
          }
          if (key !== 'codex' || Object.keys(entry).length) catalogue[name] = entry;
        }
        provider.models = catalogue;
        const path = ['providers', key];
        const changes = providerEdits(path, old as JsonObject | undefined, provider);
        // Large catalogue imports must still fit the atomic edit limit.
        if (changes.length > 48) {
          // Fold sibling effort edits into a whole-provider replacement as well.
          const i = edits.findIndex(
            (edit) =>
              edit.path[0] === 'providers' && edit.path[1] === key && edit.path[2] === 'efforts',
          );
          if (i >= 0) {
            const [edit] = edits.splice(i, 1);
            if (edit!.kind === 'remove') delete provider.efforts;
            else provider.efforts = edit!.value;
          }
          edits.push({ kind: 'set', path, value: provider });
        } else edits.push(...changes);
      }
    }
    if (
      desired.modelId !== original.modelId ||
      (!data.agent?.model && operations.some((op) => op.path[0] === 'modelId'))
    ) {
      const selected = models.find((m) => m.id === desired.modelId);
      if (selected)
        edits.push({
          kind: 'set',
          path: ['agent', 'model'],
          value: String(selected.providerName) + ':' + String(selected.model),
        });
      else if (data.agent?.model) edits.push({ kind: 'remove', path: ['agent', 'model'] });
    }
    if (
      JSON.stringify(desired.modelRoles ?? null) !== JSON.stringify(original.modelRoles ?? null)
    ) {
      if (desired.modelRoles === undefined) {
        if (data.agent?.modelRoles !== undefined)
          edits.push({ kind: 'remove', path: ['agent', 'modelRoles'] });
      } else {
        const desiredModels = new Map(
          ((desired.models ?? []) as JsonObject[]).map((model) => [String(model.id), model]),
        );
        const modelRef = (id: Json | undefined) => {
          const model = typeof id === 'string' ? desiredModels.get(id) : undefined;
          if (!model || typeof model.providerName !== 'string' || typeof model.model !== 'string')
            throw new ConfigurationError('invalid_user_model_role');
          return model.providerName + ':' + model.model;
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
            path: ['agent', 'modelRoles'],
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
      aliases?: ReadonlyMap<string, string | null>;
      priorNames?: ReadonlyMap<string, string>;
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
          options.aliases,
          options.priorNames,
        ),
      validateCandidate: (candidate) => options.validateCandidate?.(normalize(candidate)),
    });
    return { ...result, ...decode(result.value) };
  }
  return {
    path,
    read,
    readChildConcurrency: () => userSettings(readRaw().value).agent?.maxSubagents,
    decode,
    normalize,
    update,
    createModels,
    readProviderConnections,
  };
}
export type UserConfiguration = ReturnType<typeof createUserConfiguration>;

export const withoutProjectModels = projectLayer;
