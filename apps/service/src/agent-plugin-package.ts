import { validateHeaderName, validateHeaderValue } from 'node:http';
import {
  type McpRegistryCredential,
  mcpEnvironmentName,
  mcpReservedEnvironment,
  mcpSecretName,
} from '@kite-ai/agent/mcp-entry';
import { isMap, parseDocument } from 'yaml';
import { type AgentPluginFiles, readPluginMetadata } from './agent-plugin-files';
import { documentBytes } from './skill-snapshot-limits';

const manifestSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const mcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const maximumConfigBytes = 256 * 1024;
const maximumComponents = 128;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const bidiOrControl = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;

type JsonObject = Record<string, unknown>;
export type AgentPluginDiagnostic = { code: string; component?: string };
export type AgentPluginStdio = {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
};
export type RegistryPackageArgumentInput = {
  id: string;
  name?: string;
  valueHint?: string;
  format: 'string' | 'number' | 'boolean';
  choices?: readonly string[];
};
export type RegistryPackageArgument = { literal: string } | { input: RegistryPackageArgumentInput };
export type RegistryPackageEnvironmentField = { name: string; secret: boolean };
export type AgentPluginMcp = {
  name: string;
  transport: 'streamable-http' | 'stdio' | 'sse';
  endpoint?: string;
  stdio?: AgentPluginStdio;
  registryCredential?: McpRegistryCredential;
  registryPackageArguments?: readonly RegistryPackageArgument[];
  registryPackageEnvironment?: readonly RegistryPackageEnvironmentField[];
};
export function availableMcp(component: {
  transport: AgentPluginMcp['transport'];
  stdio?: object;
  endpoint?: string;
}) {
  return component.transport === 'stdio'
    ? !!component.stdio
    : component.transport === 'streamable-http' && !!component.endpoint;
}

export interface AgentPluginPackage {
  manifest: { name: string; version?: string; description?: string; author?: { name?: string } };
  skills: readonly {
    name: string;
    description: string;
    path: string;
  }[];
  mcp: readonly AgentPluginMcp[];
  diagnostics: readonly AgentPluginDiagnostic[];
}

export type MarketplacePluginPackageOptions = {
  standaloneSkill?: string;
};

export type MarketplacePluginPackage = AgentPluginPackage & {
  format: 'agent-plugins' | 'skill';
  metadataPaths: readonly string[];
};

const object = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const stringMap = (value: unknown): value is Record<string, string> =>
  object(value) && Object.values(value).every((item) => typeof item === 'string');
const hasOnly = (value: JsonObject, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const json = (bytes: Uint8Array): unknown => {
  if (bytes.length > maximumConfigBytes) throw Error('plugin_configuration_limit');
  return JSON.parse(utf8.decode(bytes)) as unknown;
};
// Display fields are untrusted, bounded, and never used as a credential or URL.
const display = (value: string, max: number) =>
  value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, max);

function manifestFrom(files: AgentPluginFiles, diagnostics: AgentPluginDiagnostic[]) {
  if (!files.has('plugin.json')) throw Error('plugin_manifest_missing');
  let value: unknown;
  try {
    const bytes = readPluginMetadata(files, 'plugin.json', maximumConfigBytes);
    if (!bytes) throw Error('plugin_configuration_limit');
    value = json(bytes);
  } catch {
    throw Error('plugin_manifest_invalid');
  }
  if (!object(value) || typeof value.$schema !== 'string') throw Error('plugin_manifest_invalid');
  if (value.$schema !== manifestSchema) throw Error('plugin_schema_unsupported');
  if (
    typeof value.name !== 'string' ||
    value.name.length > 64 ||
    !/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(value.name)
  )
    throw Error('plugin_manifest_invalid');
  const stringKeys = ['version', 'description', 'homepage', 'repository', 'license'];
  for (const key of stringKeys)
    if (Object.hasOwn(value, key) && typeof value[key] !== 'string')
      throw Error('plugin_manifest_invalid');
  const author = value.author;
  if (
    Object.hasOwn(value, 'author') &&
    (!object(author) ||
      !hasOnly(author, ['name', 'email', 'url']) ||
      !Object.values(author).every((item) => typeof item === 'string'))
  )
    throw Error('plugin_manifest_invalid');
  if (Object.hasOwn(value, 'keywords') && !strings(value.keywords))
    throw Error('plugin_manifest_invalid');
  if (Object.hasOwn(value, 'extensions') && !object(value.extensions))
    diagnostics.push({ code: 'plugin_extensions_ignored' });
  const known = ['$schema', 'name', ...stringKeys, 'author', 'keywords', 'extensions'];
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length > maximumComponents) throw Error('plugin_configuration_limit');
  for (const key of unknown)
    diagnostics.push({ code: 'plugin_manifest_field_ignored', component: display(key, 128) });
  return {
    name: value.name,
    ...(typeof value.version === 'string' ? { version: display(value.version, 128) } : {}),
    ...(typeof value.description === 'string'
      ? { description: display(value.description, 1024) }
      : {}),
    ...(object(author) && typeof author.name === 'string'
      ? { author: { name: display(author.name, 256) } }
      : {}),
  };
}

function skillFrontmatter(bytes: Uint8Array) {
  const body = utf8.decode(bytes);
  if (body.includes('\0')) throw Error('plugin_skill_invalid');
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(body)?.[1];
  if (front === undefined || Buffer.byteLength(front) > maximumConfigBytes)
    throw Error('plugin_skill_invalid');
  const doc = parseDocument(front, { schema: 'core', uniqueKeys: true });
  if (doc.errors.length || !isMap(doc.contents)) throw Error('plugin_skill_invalid');
  // Read literal fields from the syntax tree without expanding YAML aliases.
  return doc.contents;
}

export function portableSkillMetadata(bytes: Uint8Array, expectedName?: string) {
  const meta = skillFrontmatter(bytes);
  const name: unknown = meta.get('name');
  const description: unknown = meta.get('description');
  if (
    typeof name !== 'string' ||
    (expectedName !== undefined && expectedName !== name) ||
    name.length > 64 ||
    !/^(?!.*--)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(name) ||
    typeof description !== 'string' ||
    !description.trim() ||
    [...description.trimEnd()].length > 1024
  )
    throw Error('plugin_skill_invalid');
  return { name, description: display(description.trim(), 1024) };
}

export function portableSkillDescription(name: string, bytes: Uint8Array) {
  return portableSkillMetadata(bytes, name).description;
}

function inspectSkills(files: AgentPluginFiles, diagnostics: AgentPluginDiagnostic[]) {
  const skills: AgentPluginPackage['skills'][number][] = [];
  if (files.has('skills')) {
    diagnostics.push({ code: 'plugin_skills_invalid' });
    return skills;
  }
  for (const path of files.keys()) {
    const name = /^skills\/([^/]+)\/SKILL\.md$/u.exec(path)?.[1];
    if (!name) continue;
    try {
      const bytes = readPluginMetadata(files, path, documentBytes);
      if (!bytes) throw Error('plugin_skill_invalid');
      skills.push({ ...portableSkillMetadata(bytes, name), path });
    } catch {
      diagnostics.push({ code: 'plugin_skill_invalid', component: display(name, 128) });
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

function checkHttpConfig(value: JsonObject) {
  if (
    !hasOnly(value, ['type', 'url', 'headers']) ||
    typeof value.url !== 'string' ||
    !/^https?:\/\/[^/?#]+/iu.test(value.url) ||
    value.url.length > 2048 ||
    /[\p{Cc} #\\]/u.test(value.url)
  )
    throw Error('invalid_remote');
  const url = new URL(value.url);
  if (url.username || url.password || url.hash || /^https?:\/\/[^/?#]*@/iu.test(value.url))
    throw Error('invalid_remote');
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/u.test(url.hostname);
  // HTTPS is mandatory for remote hosts; plain HTTP remains a recognized but
  // unsupported plugin transport in Kite, including literal loopback endpoints.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw Error('invalid_remote');
  if (!Object.hasOwn(value, 'headers')) return { url, hasHeaders: false };
  if (!stringMap(value.headers)) throw Error('invalid_remote');
  const names = new Set<string>();
  for (const [key, header] of Object.entries(value.headers)) {
    validateHeaderName(key);
    validateHeaderValue(key, header);
    const lower = key.toLowerCase();
    if (names.has(lower)) throw Error('invalid_remote');
    names.add(lower);
  }
  return { url, hasHeaders: names.size > 0 };
}

function inspectServer(
  value: unknown,
  name: string,
  diagnostics: AgentPluginDiagnostic[],
): AgentPluginMcp | null {
  const component = display(name, 128);
  try {
    if (!object(value) || !name || name.length > 128 || bidiOrControl.test(name))
      throw Error('invalid_mcp_entry');
    const type = value.type;
    if (type === 'stdio') {
      const args = value.args === undefined ? [] : value.args;
      const env = value.env === undefined ? {} : value.env;
      if (
        !hasOnly(value, ['type', 'command', 'args', 'cwd', 'env']) ||
        typeof value.command !== 'string' ||
        !value.command ||
        value.command.length > 4096 ||
        /[\\\p{Cc}]/u.test(value.command) ||
        (!value.command.startsWith('./') && /[/\s]/u.test(value.command)) ||
        !strings(args) ||
        args.length > 128 ||
        args.some((arg) => arg.length > 8192 || /\p{Cc}/u.test(arg)) ||
        !stringMap(env) ||
        Object.keys(env).length > 120 ||
        Object.entries(env).some(
          ([key, text]) =>
            !mcpEnvironmentName.test(key) ||
            /^(?:PLUGIN_ROOT|PLUGIN_DATA|__proto__|constructor|prototype)$/iu.test(key) ||
            mcpReservedEnvironment.test(key) ||
            mcpSecretName.test(key) ||
            text.length > 8192 ||
            /\p{Cc}/u.test(text),
        ) ||
        (Object.hasOwn(value, 'cwd') &&
          (typeof value.cwd !== 'string' ||
            value.cwd.length > 4096 ||
            /[\\\p{Cc}]/u.test(value.cwd) ||
            !/^(?:\.\/|\$\{PLUGIN_(?:ROOT|DATA)\}(?:\/|$))/u.test(value.cwd)))
      )
        throw Error('invalid_mcp_entry');
      return {
        name,
        transport: type,
        stdio: {
          command: value.command,
          args,
          env,
          ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
        },
      };
    }
    if (type !== 'streamable-http' && type !== 'sse') throw Error('invalid_mcp_entry');
    const { url, hasHeaders } = checkHttpConfig(value);
    if (type !== 'streamable-http' || url.protocol !== 'https:') {
      diagnostics.push({ code: 'plugin_mcp_transport_unsupported', component });
      return { name, transport: type };
    }
    if (hasHeaders) {
      diagnostics.push({ code: 'plugin_mcp_headers_unsupported', component });
      return { name, transport: type };
    }
    return { name, transport: type, endpoint: url.href };
  } catch {
    diagnostics.push({ code: 'plugin_mcp_entry_invalid', component });
    return null;
  }
}

export function inspectAgentPluginMcp(
  files: AgentPluginFiles,
  diagnostics: AgentPluginDiagnostic[] = [],
) {
  if (!files.has('mcp.json')) {
    if ([...files.keys()].some((name) => name.startsWith('mcp.json/')))
      diagnostics.push({ code: 'plugin_mcp_configuration_invalid' });
    return [];
  }
  let value: unknown;
  try {
    const bytes = readPluginMetadata(files, 'mcp.json', maximumConfigBytes);
    if (!bytes) throw Error('plugin_mcp_configuration_limit');
    value = json(bytes);
  } catch {
    value = undefined;
  }
  if (
    !object(value) ||
    !hasOnly(value, ['$schema', 'mcpServers']) ||
    value.$schema !== mcpSchema ||
    !object(value.mcpServers)
  ) {
    diagnostics.push({ code: 'plugin_mcp_configuration_invalid' });
    return [];
  }
  const entries = Object.entries(value.mcpServers);
  if (entries.length > maximumComponents) {
    diagnostics.push({ code: 'plugin_mcp_configuration_limit' });
    return [];
  }
  return entries.flatMap(([name, config]) => inspectServer(config, name, diagnostics) ?? []);
}

/** Offline inspection reads only the metadata of regular package files. */
export function inspectAgentPluginPackage(files: AgentPluginFiles): AgentPluginPackage {
  const diagnostics: AgentPluginDiagnostic[] = [];
  const manifest = manifestFrom(files, diagnostics);
  const skills = inspectSkills(files, diagnostics);
  const mcp = inspectAgentPluginMcp(files, diagnostics);
  return { manifest, skills, mcp, diagnostics };
}

/** Keep the validated Skill selector in a sealed import context. */
export function marketplacePluginPackageOptions(
  options: MarketplacePluginPackageOptions,
): MarketplacePluginPackageOptions {
  if (options.standaloneSkill !== undefined) {
    if (
      typeof options.standaloneSkill !== 'string' ||
      !/^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u.test(options.standaloneSkill)
    )
      throw Error('plugin_skill_invalid');
    return { standaloneSkill: options.standaloneSkill };
  }
  return {};
}

/** Inspect trusted archive metadata, without starting any component or rewriting original files. */
export function inspectMarketplacePluginPackage(
  files: AgentPluginFiles,
  options: MarketplacePluginPackageOptions = {},
): MarketplacePluginPackage {
  if (options.standaloneSkill !== undefined) {
    const prefix = `skills/${options.standaloneSkill}/`;
    for (const file of files.keys()) {
      if (!file.startsWith(prefix)) throw Error('plugin_skill_invalid');
    }
    const path = `${prefix}SKILL.md`;
    const document = readPluginMetadata(files, path, documentBytes);
    if (!document) throw Error('plugin_skill_invalid');
    const skill = portableSkillMetadata(document, options.standaloneSkill);
    return {
      manifest: { name: skill.name, description: skill.description },
      skills: [{ ...skill, path }],
      mcp: [],
      diagnostics: [],
      format: 'skill',
      metadataPaths: [path],
    };
  }
  const inspected = inspectAgentPluginPackage(files);
  return {
    ...inspected,
    format: 'agent-plugins',
    metadataPaths: files.has('mcp.json') ? ['plugin.json', 'mcp.json'] : ['plugin.json'],
  };
}
