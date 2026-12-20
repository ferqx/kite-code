import { isAbsolute } from 'node:path';
import { type JsonObject, readSelector, validateMcpMigration } from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { fileServerId } from '@kite-ai/agent/mcp-entry';
import { providerConnectionId } from '../src/model-providers';
import { routeId } from '../src/user-configuration';

export class MigrationError extends Error {}
export function check(ok: unknown, field: string): asserts ok {
  if (!ok) throw new MigrationError(field);
}
export function record(v: Json | undefined, field: string): JsonObject {
  check(v && typeof v === 'object' && !Array.isArray(v), field);
  return v;
}
function list(v: Json, field: string) {
  check(Array.isArray(v), field);
  return v;
}
function text(v: Json | undefined, field: string) {
  check(typeof v === 'string' && v.trim().length, field);
  return v;
}
function route(v: Json): string {
  if (typeof v === 'string') return v;
  const r = record(v, 'model');
  return r.default !== undefined
    ? route(r.default)
    : text(r.provider, 'model.provider') + ':' + text(r.name, 'model.name');
}

export function convertMcp(raw: JsonObject, project: boolean) {
  check(
    Object.keys(raw).every((k) => k === 'mcpServers'),
    'mcp.json: mcpServers',
  );
  const servers = structuredClone(
    record(raw.mcpServers === undefined ? {} : raw.mcpServers, 'mcpServers'),
  );
  for (const value of Object.values(servers)) {
    const entry = record(value, 'mcpServers');
    if (entry.type === undefined && entry.command !== undefined) entry.type = 'stdio';
    if (entry.timeout !== undefined) {
      check(entry.timeoutMs === undefined, 'timeout / timeoutMs');
      entry.timeoutMs = entry.timeout;
      delete entry.timeout;
    }
    if (entry.required !== undefined) {
      check(typeof entry.required === 'boolean', 'required');
      delete entry.required;
    }
    if (entry.type === 'stdio') {
      check(isAbsolute(text(entry.command, 'command')), 'stdio.command 需要绝对路径');
      if (entry.auth !== undefined) {
        const auth = record(entry.auth, 'stdio.auth');
        check(auth.type === 'none' && Object.keys(auth).length === 1, 'stdio.auth');
        delete entry.auth;
      }
    }
    if (entry.bearerTokenEnv !== undefined) {
      check(
        entry.auth === undefined || record(entry.auth, 'auth').type === 'none',
        'bearerTokenEnv / auth',
      );
      entry.auth = { type: 'bearer', tokenEnv: entry.bearerTokenEnv };
      delete entry.bearerTokenEnv;
    }
    if (entry.auth !== undefined) {
      const auth = record(entry.auth, 'auth');
      if (auth.type === 'credential') {
        check(
          (auth.header === undefined || auth.header === 'Authorization') &&
            (auth.scheme === undefined || auth.scheme === 'Bearer'),
          'auth.header / auth.scheme',
        );
        delete auth.profile;
        delete auth.header;
        delete auth.scheme;
      }
      if (auth.type === 'oauth') delete auth.credentialRef;
    }
  }
  validateMcpMigration(servers, project ? 'workspace' : 'user');
  return { mcpServers: servers };
}

export function convertSelection(
  raw: JsonObject,
  agent: JsonObject,
  names: string[],
  project: boolean,
) {
  const mapped = new Map(names.map((name) => [fileServerId(name, 'user'), name]));
  function reference(id: Json | undefined, global = false) {
    const value = text(id, 'mcp.id');
    const name = mapped.get(value) ?? value;
    check(!/^mcp-[0-9a-f]{64}$/.test(name), 'MCP 来源 ID 无法解析');
    return global ? 'global:' + name : name;
  }
  for (const field of ['tools', 'mcp', 'skills']) {
    const rows = raw[field];
    if (rows === undefined) continue;
    if (field === 'skills' && Array.isArray(rows)) {
      check(raw.skillSources === undefined, 'skillSources / skills');
      raw.skillSources = rows;
      delete raw.skills;
      continue;
    }
    check(agent[field] === undefined, 'agent.' + field);
    if (Array.isArray(rows)) {
      const include: string[] = [],
        exclude: string[] = [];
      for (const item of rows) {
        const row = typeof item === 'string' ? { id: item } : record(item, field);
        check(
          Object.keys(row).every((k) => ['id', 'enabled', 'remove'].includes(k)) &&
            (row.enabled === undefined || typeof row.enabled === 'boolean') &&
            (row.remove === undefined || typeof row.remove === 'boolean'),
          field + '.options / version',
        );
        const id = field === 'mcp' ? reference(row.id) : text(row.id, field + '.id');
        (row.enabled === false || row.remove === true ? exclude : include).push(id);
      }
      agent[field] =
        field === 'mcp'
          ? { mode: 'selected', include: include.filter((id) => !exclude.includes(id)) }
          : { mode: 'all', exclude };
      if (field === 'tools' && include.length)
        agent.tools = { mode: 'selected', include: include.filter((id) => !exclude.includes(id)) };
    } else agent[field] = readSelector(rows)!;
    delete raw[field];
  }
  if (project) return;
  for (const [field, key] of [
    ['disabledSkillIds', 'skills'],
    ['disabledUserMcpSources', 'mcp'],
  ] as const) {
    if (raw[field] === undefined) continue;
    const exclude = list(raw[field], field).map((id) =>
      key === 'mcp' ? reference(id, true) : text(id, field),
    );
    // An explicit old MCP allowlist already took precedence over the disabled defaults.
    if (agent[key] === undefined) agent[key] = { mode: 'all', exclude };
    else check(key === 'mcp' || exclude.length === 0, field);
    delete raw[field];
  }
}

export type SecretImport = { provider: JsonObject; inline?: string; reference?: string };
export function convertModels(raw: JsonObject, agent: JsonObject) {
  const imports: SecretImport[] = [];
  const providers: JsonObject = Object.create(null);
  const ids = new Map<string, string>();
  const disabled = new Set(list(raw.disabledModels ?? [], 'disabledModels').map(route));
  const overrides = record(raw.modelOptions ?? {}, 'modelOptions');
  const efforts = record(raw.providerEfforts ?? {}, 'providerEfforts');
  let preferred: string | undefined, first: string | undefined;
  function addProvider(alias: string, source: JsonObject) {
    check(!Object.hasOwn(providers, alias), 'provider 别名冲突');
    const { apiKey, model, models, modelKwargs, effort, reasoning: _, ...p } = source;
    const family =
      p.type ?? (['deepseek', 'openai', 'ollama'].includes(alias) ? alias : 'openai-compatible');
    p.type = family === 'compatible' ? 'openai-compatible' : family;
    if (p.type === 'codex') {
      check(alias === 'codex', 'codex');
      delete p.type;
    }
    const effortKey = providerConnectionId({ providerName: alias });
    if (efforts[effortKey] !== undefined) {
      p.efforts = efforts[effortKey];
      delete efforts[effortKey];
    }
    check(apiKey === undefined || typeof apiKey === 'string', 'apiKey');
    if (p.credentialRef !== undefined || apiKey) {
      if (p.credentialRef !== undefined)
        imports.push({ provider: p, reference: text(p.credentialRef, 'credentialRef') });
      else {
        imports.push({ provider: p, inline: text(apiKey, 'apiKey') });
        p.credentialRef = 'credential:' + crypto.randomUUID();
      }
    }
    const catalogue: JsonObject = Object.create(null);
    p.models = catalogue;
    providers[alias] = p;
    const kwargs = record(modelKwargs ?? {}, 'modelKwargs');
    check(
      Object.keys(kwargs).every((k) =>
        ['temperature', 'topP', 'maxTokens', 'maxOutputTokens'].includes(k),
      ),
      'modelKwargs 含无法迁移的选项',
    );
    for (const value of list(models ?? (model ? [model] : []), 'provider.models')) {
      const row = typeof value === 'string' ? { name: value } : record(value, 'provider.models');
      const name = text(row.name, 'models.name'),
        ref = alias + ':' + name,
        id = routeId(alias, name);
      check(!Object.hasOwn(catalogue, name), '重复模型名');
      ids.set(id, ref);
      const { contextWindowTokens, ...options } = record(overrides[id] ?? {}, 'modelOptions');
      delete overrides[id];
      check(
        Object.keys(row).every((k) =>
          [
            'name',
            'enabled',
            'default',
            'contextWindowTokens',
            'contextWindow',
            'maxOutputTokens',
            'options',
            'tokenizerFamily',
            'supportsUsageMetadata',
            'supportsPromptCache',
            'streaming',
          ].includes(k),
        ),
        'provider.models 含无法迁移的字段',
      );
      check(row.enabled === undefined || typeof row.enabled === 'boolean', 'models.enabled');
      const entry: JsonObject = {};
      const window = contextWindowTokens ?? row.contextWindowTokens ?? row.contextWindow;
      if (window !== undefined) entry.contextWindowTokens = window;
      if (row.maxOutputTokens !== undefined) entry.maxOutputTokens = row.maxOutputTokens;
      const params: JsonObject = {};
      const limit =
        kwargs.maxOutputTokens ??
        kwargs.maxTokens ??
        (raw.models === undefined ? row.maxOutputTokens : undefined);
      if (limit !== undefined) params.maxOutputTokens = limit;
      if (effort !== undefined) params.reasoningEffort = effort;
      for (const key of ['temperature', 'topP'])
        if (kwargs[key] !== undefined) params[key] = kwargs[key]!;
      Object.assign(params, record(row.options ?? {}, 'options'), options);
      if (Object.keys(params).length) entry.options = params;
      if (disabled.delete(ref) || row.enabled === false) entry.enabled = false;
      if (entry.enabled !== false && p.enabled !== false) {
        first ??= ref;
        if (model === name || row.default === true) preferred ??= ref;
      }
      catalogue[name] = entry;
    }
  }
  check(!(raw.provider !== undefined && raw.models !== undefined), 'provider / models');
  if (raw.provider !== undefined) {
    for (const [alias, value] of Object.entries(record(raw.provider, 'provider')))
      addProvider(alias, record(value, 'provider'));
  } else if (raw.models !== undefined) {
    const groups = new Map<string, JsonObject>();
    for (const item of list(raw.models, 'models')) {
      const row = record(item, 'models');
      check(
        Object.keys(row).every((k) =>
          [
            'id',
            'model',
            'provider',
            'providerName',
            'providerLabel',
            'credentialRef',
            'baseURL',
            'protocol',
            'apiKey',
            'modelCapabilities',
            'options',
            'remove',
            'enabled',
            'connectionId',
          ].includes(k),
        ),
        'models 含无法迁移的字段',
      );
      if (row.remove === true) continue;
      const id = text(row.id, 'models.id'),
        model = text(row.model, 'models.model');
      const alias = text(row.providerName ?? id, 'providerName');
      const provider: JsonObject = { type: text(row.provider, 'models.provider') };
      for (const key of ['protocol', 'baseURL', 'credentialRef', 'apiKey'])
        if (row[key] !== undefined) provider[key] = row[key]!;
      if (row.providerLabel !== undefined) provider.name = row.providerLabel;
      const prev = groups.get(alias);
      if (prev) {
        const { models, ...connection } = prev;
        check(JSON.stringify(connection) === JSON.stringify(provider), 'models 连接冲突');
      } else groups.set(alias, { ...provider, models: [] });
      const entry: JsonObject = {
        ...record(row.modelCapabilities ?? {}, 'modelCapabilities'),
        name: model,
      };
      if (row.options !== undefined) entry.options = row.options;
      if (row.enabled !== undefined) entry.enabled = row.enabled;
      (groups.get(alias)!.models as Json[]).push(entry);
      check(!ids.has(id), 'models.id 重复');
      ids.set(id, alias + ':' + model);
    }
    for (const [alias, provider] of groups) addProvider(alias, provider);
  }
  check(
    !disabled.size && !Object.keys(overrides).length && !Object.keys(efforts).length,
    'disabledModels / modelOptions / providerEfforts 存在未知引用',
  );
  if (raw.provider !== undefined || raw.models !== undefined) {
    check(raw.providers === undefined, 'provider / providers');
    raw.providers = providers;
  }
  const resolve = (v: Json) => (typeof v === 'string' && ids.has(v) ? ids.get(v)! : route(v));
  const selected = raw.model ?? raw.modelId;
  const target =
    selected !== undefined && selected !== null ? resolve(selected) : (preferred ?? first);
  if (target && raw.models !== undefined)
    check([...ids.values()].includes(target), '未知的 modelId');
  if (target) {
    check(agent.model === undefined, 'agent.model');
    agent.model = target;
  }
  if (raw.modelRoles !== undefined) {
    const roles = record(raw.modelRoles, 'modelRoles');
    const convert = (v: Json): JsonObject => {
      if (typeof v === 'string') return { model: resolve(v) };
      const target = record(v, 'modelRoles.fast');
      check(target.model !== undefined, 'modelRoles.fast.model');
      target.model = resolve(target.model);
      if (target.purposes !== undefined) {
        const purposes = record(target.purposes, 'purposes');
        for (const [name, value] of Object.entries(purposes)) purposes[name] = convert(value);
      }
      return target;
    };
    if (roles.fast !== undefined) roles.fast = convert(roles.fast);
    check(agent.modelRoles === undefined, 'agent.modelRoles');
    agent.modelRoles = roles;
  }
  for (const k of [
    'model',
    'models',
    'modelId',
    'provider',
    'modelRoles',
    'providerEfforts',
    'disabledModels',
    'modelOptions',
  ])
    delete raw[k];
  return imports;
}
