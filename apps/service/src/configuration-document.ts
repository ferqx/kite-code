import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  ConfigurationError,
  isResourceSelector,
  type JsonObject,
  type ResourceRules,
  type ResourceSelector,
  readConfigurationFile,
} from '@kite-ai/agent/config';
import { reasoningEfforts } from '@kite-ai/ai';
import { z } from 'zod';
import { parseWebSearchConfiguration } from './web-search-configuration';

const text = z
  .string()
  .min(1)
  .refine((v) => v.trim() === v);
const key = text.regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const count = z.int().positive();
const selector = z.custom<ResourceSelector>(isResourceSelector);
const effort = z.enum(reasoningEfforts);
const route = text.regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}:.+$/);
const target = z.strictObject({ model: route, reasoningEffort: effort.optional() });
const model = z
  .strictObject({
    enabled: z.boolean().optional(),
    alias: text
      .max(120)
      .refine((value) => [...value].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127))
      .optional(),
    contextWindowTokens: count.optional(),
    maxOutputTokens: count.optional(),
    imageInput: z.boolean().optional(),
    options: z
      .strictObject({
        temperature: z.number().min(0).max(2).optional(),
        topP: z.number().min(0).max(1).optional(),
        maxOutputTokens: count.optional(),
        reasoningEffort: effort.optional(),
      })
      .optional(),
  })
  .refine(
    (m) =>
      !m.maxOutputTokens ||
      !m.options?.maxOutputTokens ||
      m.options.maxOutputTokens <= m.maxOutputTokens,
  );
const credentialRef = text.regex(/^credential:[0-9a-f-]{36}$/);
const provider = z.strictObject({
  type: z.enum(['openai', 'deepseek', 'ollama', 'openai-compatible']).optional(),
  enabled: z.boolean().optional(),
  name: text.optional(),
  protocol: z.enum(['responses', 'chat-completions']).optional(),
  baseURL: z
    .url({ protocol: /^https?$/ })
    .refine((v) => {
      const u = new URL(v);
      return !u.username && !u.password && !u.search && !u.hash;
    })
    .optional(),
  searchCredential: z
    .strictObject({ credentialRef, kind: z.enum(['minimax-plan', 'unavailable']) })
    .optional(),
  efforts: z.array(effort).optional(),
  credentialRef: credentialRef.optional(),
  models: z.record(text, model).optional(),
});
const providers = z
  .record(key, provider)
  .refine((entries) =>
    Object.entries(entries).every(([id, p]) =>
      id === 'codex'
        ? Object.keys(p).every((k) => ['enabled', 'models', 'efforts'].includes(k)) &&
          Object.values(p.models ?? {}).every((m) => m.maxOutputTokens === undefined)
        : p.type !== undefined && (p.type !== 'openai-compatible' || !!p.baseURL),
    ),
  );
const workspaceAgent = z.strictObject({
  compression: z.strictObject({ thresholdTokens: count.optional() }).optional(),
  autoApproval: z.strictObject({ timeoutMs: count.max(2147483647).optional() }).optional(),
  tools: selector.optional(),
  skills: selector.optional(),
  mcp: selector
    .refine((s) =>
      (s.mode === 'selected' ? s.include : s.mode === 'all' ? (s.exclude ?? []) : []).every((id) =>
        /^(?:(?:workspace|global|plugin:[^\s]+):)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id),
      ),
    )
    .optional(),
});
const skillSources = z
  .array(
    z.strictObject({
      id: text,
      path: text,
      enabled: z.boolean().optional(),
      digest: text.optional(),
      options: z.record(text, z.json()).optional(),
    }),
  )
  .refine((items) => new Set(items.map((x) => x.id)).size === items.length);
const workspace = z.strictObject({
  skillSources: skillSources.optional(),
  $schema: z.url().optional(),
  agent: workspaceAgent.optional(),
});
const user = workspace.extend({
  sandbox: z.strictObject({ enabled: z.boolean() }).optional(),
  ui: z
    .strictObject({
      theme: z.enum(['dark', 'light']).optional(),
      language: z.enum(['system', 'zh-CN', 'en-US']).optional(),
      colorPreset: text.max(64).optional(),
      interactionMode: z.enum(['accept_edits', 'auto', 'full']).optional(),
    })
    .optional(),
  providers: providers.optional(),
  searchProviders: z.record(key, z.record(text, z.json())).optional(),
  network: z
    .strictObject({
      proxy: z.enum(['system', 'direct']).optional(),
      webFetch: z
        .strictObject({
          proxy: text.optional(),
          dns: z.strictObject({ url: z.url(), addresses: z.array(text).nonempty() }).optional(),
        })
        .optional(),
    })
    .optional(),
  agent: workspaceAgent
    .extend({
      model: route.optional(),
      maxSubagents: count.optional(),
      modelRoles: z
        .strictObject({
          fast: target
            .extend({
              purposes: z
                .strictObject({ sessionTitle: target.optional(), autoApproval: target.optional() })
                .optional(),
            })
            .optional(),
        })
        .optional(),
      webSearch: z
        .union([
          z.strictObject({ mode: z.enum(['auto', 'disabled']) }),
          z.strictObject({ mode: z.literal('provider'), providerId: key }),
        ])
        .optional(),
    })
    .optional(),
});
function parse<T>(schema: z.ZodType<T>, value: JsonObject): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const problem = result.error.issues[0]!;
    const path = [
      ...problem.path,
      ...(problem.code === 'unrecognized_keys' ? problem.keys.slice(0, 1) : []),
    ];
    const error = new ConfigurationError('invalid_configuration');
    error.message += ' ' + path.join('.');
    throw error;
  }
  return result.data;
}
export function projectSettings(raw: JsonObject) {
  return parse(workspace, raw).agent ?? {};
}
export function userSettings(raw: JsonObject) {
  const data = parse(user, raw);
  const searchProviders = Object.entries(data.searchProviders ?? {}).map(([id, item]) => {
    if (Object.hasOwn(item, 'id')) throw new ConfigurationError('invalid_search_provider');
    return { name: id, ...item, id };
  });
  const search = data.agent?.webSearch;
  const automaticBinding =
    search?.mode === 'provider' && /^bind-[a-f0-9]{64}$/.test(search.providerId);
  parseWebSearchConfiguration({
    searchProviders,
    webSearch: automaticBinding ? { mode: 'auto' } : (search ?? { mode: 'auto' }),
  });
  return { ...data, searchProviders };
}
export interface ConfigurationLayer {
  value: JsonObject;
  resources: ResourceRules;
}

export function projectDocument(raw: JsonObject): ConfigurationLayer {
  const { compression, autoApproval, ...resources } = projectSettings(raw);
  return {
    resources,
    value: {
      ...(compression?.thresholdTokens !== undefined && { compression }),
      ...(autoApproval?.timeoutMs !== undefined && { autoApproval }),
      ...(raw.skillSources && { skills: raw.skillSources }),
    },
  };
}

export function projectLayer(raw: JsonObject) {
  return projectDocument(raw).value;
}

export function projectPath(root: string, userPath: string) {
  const path = join(root, '.kite-code', 'kite-code.jsonc');
  if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isSymbolicLink())
    throw new ConfigurationError('configuration_path_unsafe');
  const same = (file: string) =>
    existsSync(dirname(file)) ? join(realpathSync(dirname(file)), basename(file)) : resolve(file);
  return same(path) === same(userPath) ? undefined : path;
}
export function readProject(root: string, userPath: string): JsonObject {
  const path = projectPath(root, userPath);
  if (!path) return {};
  return readConfigurationFile({ path }).value;
}
