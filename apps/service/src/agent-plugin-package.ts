import { validateHeaderName, validateHeaderValue } from 'node:http';
import {
  type McpRegistryCredential,
  mcpEnvironmentName,
  mcpReservedEnvironment,
  mcpSecretName,
} from '@kite-ai/agent/mcp-entry';
import { isMap, parseDocument } from 'yaml';
import {
  type AgentPluginFiles,
  assertAgentPluginFilePath,
  readPluginMetadata,
} from './agent-plugin-files';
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
  format?: 'codex' | 'claude';
  claudeEntry?: unknown;
  claudeSourceAtRoot?: boolean;
  standaloneSkill?: string;
};

export type MarketplacePluginPackage = AgentPluginPackage & {
  format: 'agent-plugins' | 'codex' | 'claude' | 'skill';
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

const codexManifest = '.codex-plugin/plugin.json';
const claudeManifest = '.claude-plugin/plugin.json';
const entryComponentFields = ['commands', 'agents', 'skills', 'hooks', 'outputStyles', 'themes'];
const additionalComponentFields = [
  'apps',
  'lspServers',
  'userConfig',
  'channels',
  'workflows',
  'dependencies',
  'experimental',
];
const extensionLocations: Record<string, string> = {
  '.app.json': 'apps',
  '.lsp.json': 'lspServers',
  'hooks/': 'hooks',
  'commands/': 'commands',
  'agents/': 'agents',
  'output-styles/': 'outputStyles',
  'themes/': 'themes',
  'workflows/': 'workflows',
  'bin/': 'bin',
};

function componentPath(value: unknown, directory = false) {
  if (typeof value !== 'string') return;
  if (directory && (value === '.' || value === './')) return '';
  if (!value.startsWith('./')) return;
  const path = directory ? value.slice(2).replace(/\/$/u, '') : value.slice(2);
  try {
    assertAgentPluginFilePath(path);
    return path;
  } catch {
    return undefined;
  }
}

function compatibleManifest(value: JsonObject): AgentPluginPackage['manifest'] {
  if (
    typeof value.name !== 'string' ||
    !/^[a-z\d](?:[a-z\d._-]{0,62}[a-z\d])?$/iu.test(value.name) ||
    value.name.includes('..')
  )
    throw Error('plugin_manifest_invalid');
  const author = value.author;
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

function projectInlineServer(value: unknown): unknown {
  if (!object(value)) return null;
  // Retain only a marker for host credential schemes. The original header,
  // OAuth and environment values never become durable installed metadata.
  if (
    value.credentialOptions === true ||
    Object.hasOwn(value, 'oauth') ||
    Object.hasOwn(value, 'headers')
  )
    return { credentialOptions: true, type: value.type === 'sse' ? 'sse' : 'http' };
  if (value.type === 'sse' || value.type === 'http' || value.type === 'streamable-http') {
    if (!hasOnly(value, ['type', 'url']) || typeof value.url !== 'string') return null;
    try {
      const { url } = checkHttpConfig({ type: 'streamable-http', url: value.url });
      return url.search ? null : { type: value.type, url: url.href };
    } catch {
      return null;
    }
  }
  const config = compatibleServer(value, 'inline', true, [])?.stdio;
  if (
    !config ||
    Object.values(config.env).some((text) => !/^\$\{PLUGIN_(?:ROOT|DATA)\}$/u.test(text)) ||
    config.args.some(
      (arg) => /^[\s-]*[\w-]+(?:=|$)/u.test(arg) && mcpSecretName.test(arg.split('=')[0]!),
    )
  )
    return null;
  return { type: 'stdio', ...config };
}

function projectInlineMcp(value: unknown): unknown {
  const items = Array.isArray(value) ? value : [value];
  if (items.length > maximumComponents) return null;
  const projected = items.map((item) => {
    if (typeof item === 'string') {
      const path = componentPath(item);
      return path?.endsWith('.json') ? `./${path}` : null;
    }
    if (!object(item)) return null;
    const entries = Object.entries(item);
    if (entries.length > maximumComponents) return null;
    return Object.fromEntries(
      entries
        .filter(([name]) => name.length > 0 && name.length <= 128 && !bidiOrControl.test(name))
        .map(([name, server]) => [name, projectInlineServer(server)]),
    );
  });
  return Array.isArray(value) ? projected : projected[0];
}

/** Keep the trusted Skill selector or bounded Claude declarations from a pinned entry. */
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
  const { format, claudeSourceAtRoot, claudeEntry: original } = options;
  if (!object(original)) return { format, claudeSourceAtRoot };
  const entry: JsonObject = { ...compatibleManifest(original) };
  if (typeof original.strict === 'boolean') entry.strict = original.strict;
  if (Object.hasOwn(original, 'skills')) {
    const list = Array.isArray(original.skills) ? original.skills : [original.skills];
    entry.skills =
      original.skills === null || list.length > maximumComponents
        ? null
        : list.map((item) => {
            const path = componentPath(item, true);
            return path === undefined ? null : path ? `./${path}` : '.';
          });
  }
  if (Object.hasOwn(original, 'mcpServers'))
    entry.mcpServers = projectInlineMcp(original.mcpServers);
  for (const key of [...entryComponentFields, ...additionalComponentFields]) {
    if (key !== 'skills' && Object.hasOwn(original, key)) entry[key] = true;
  }
  if (Buffer.byteLength(JSON.stringify(entry)) > maximumConfigBytes)
    throw Error('plugin_configuration_limit');
  return { format, claudeSourceAtRoot, claudeEntry: entry };
}

function compatibleSkills(
  files: AgentPluginFiles,
  paths: readonly string[],
  manifest: JsonObject,
  entry: JsonObject | undefined,
  claude: boolean,
  entryAtRoot: boolean,
  pluginName: string,
  diagnostics: AgentPluginDiagnostic[],
) {
  const roots = new Set<string>();
  const metadataHasSkills = Object.hasOwn(manifest, 'skills');
  const entryHasSkills = entry !== undefined && Object.hasOwn(entry, 'skills');
  const includeDefault = !(entryAtRoot && entryHasSkills);
  const existing = new Set(paths);
  if (includeDefault && existing.has('skills')) diagnostics.push({ code: 'plugin_skills_invalid' });
  for (const declaration of [manifest.skills, entry !== manifest ? entry?.skills : undefined]) {
    if (declaration === undefined) continue;
    const list = Array.isArray(declaration) ? declaration : [declaration];
    if (list.length > maximumComponents) {
      diagnostics.push({ code: 'plugin_skills_invalid' });
      continue;
    }
    for (const item of list) {
      const root = componentPath(item, true);
      if (root === undefined || (!root && !claude) || existing.has(root)) {
        diagnostics.push({ code: 'plugin_skills_invalid' });
        continue;
      }
      roots.add(root);
    }
  }
  const orphanRoots = new Set(roots);
  const skills = new Map<string, AgentPluginPackage['skills'][number]>();
  const duplicates = new Set<string>();
  for (const path of paths) {
    if (!(path === 'SKILL.md' || path.endsWith('/SKILL.md'))) continue;
    const folder = path === 'SKILL.md' ? '' : path.slice(0, -'/SKILL.md'.length);
    const separator = folder.lastIndexOf('/');
    const parent = separator === -1 ? '' : folder.slice(0, separator);
    const direct = roots.has(folder) && claude;
    const declaredChild = !!folder && roots.has(parent);
    const defaultChild = includeDefault && parent === 'skills';
    const defaultRoot =
      claude &&
      !folder &&
      !metadataHasSkills &&
      !entryHasSkills &&
      !paths.some((file) => file.startsWith('skills/'));
    if (!direct && !declaredChild && !defaultChild && !defaultRoot) continue;
    if (direct) orphanRoots.delete(folder);
    if (declaredChild) orphanRoots.delete(parent);
    if (skills.size + duplicates.size >= maximumComponents) {
      diagnostics.push({ code: 'plugin_configuration_limit' });
      break;
    }
    const fallbackName = folder.slice(separator + 1) || pluginName;
    try {
      assertAgentPluginFilePath(path);
      const bytes = readPluginMetadata(files, path, documentBytes);
      if (!bytes) throw Error('plugin_skill_invalid');
      let metadata: { name: string; description: string };
      if (claude) {
        const frontmatter = skillFrontmatter(bytes);
        const name = frontmatter.has('name') ? frontmatter.get('name') : fallbackName;
        const description = frontmatter.get('description') ?? '';
        if (
          typeof name !== 'string' ||
          !/^(?!.*--)[a-z\d](?:[a-z\d-]{0,62}[a-z\d])?$/u.test(name) ||
          typeof description !== 'string'
        )
          throw Error('plugin_skill_invalid');
        metadata = {
          name,
          description: display(description.trim(), 1024),
        };
      } else metadata = portableSkillMetadata(bytes, fallbackName);
      if (skills.has(metadata.name) || duplicates.has(metadata.name)) {
        skills.delete(metadata.name);
        if (!duplicates.has(metadata.name))
          diagnostics.push({ code: 'plugin_skill_duplicate', component: metadata.name });
        duplicates.add(metadata.name);
      } else skills.set(metadata.name, { ...metadata, path });
    } catch {
      diagnostics.push({ code: 'plugin_skill_invalid', component: display(fallbackName, 128) });
    }
  }
  for (const path of orphanRoots)
    diagnostics.push({ code: 'plugin_skills_invalid', component: display(path || '.', 128) });
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

function compatibleServer(
  value: unknown,
  name: string,
  claude: boolean,
  diagnostics: AgentPluginDiagnostic[],
) {
  if (!object(value)) return inspectServer(value, name, diagnostics);
  const type = value.type ?? (typeof value.command === 'string' ? 'stdio' : undefined);
  if (type === 'http' || type === 'streamable-http' || type === 'sse') {
    const transport = type === 'sse' ? 'sse' : 'streamable-http';
    if (!name || name.length > 128 || bidiOrControl.test(name))
      return inspectServer(null, name, diagnostics);
    if (Object.hasOwn(value, 'oauth') || value.credentialOptions === true) {
      diagnostics.push({
        code: Object.hasOwn(value, 'oauth')
          ? 'plugin_mcp_oauth_unsupported'
          : 'plugin_mcp_headers_unsupported',
        component: display(name, 128),
      });
      return { name, transport } satisfies AgentPluginMcp;
    }
    if (typeof value.url === 'string' && /[?$]/u.test(value.url))
      return inspectServer(null, name, diagnostics);
    return inspectServer({ ...value, type: transport }, name, diagnostics);
  }
  if (type !== 'stdio') return inspectServer(value, name, diagnostics);
  const expand = (text: string) =>
    claude
      ? text.replace(/\$\{CLAUDE_PLUGIN_(ROOT|DATA)\}/gu, (_token, scope) => `\${PLUGIN_${scope}}`)
      : text;
  const command =
    typeof value.command === 'string'
      ? expand(value.command).replace(/^\$\{PLUGIN_ROOT\}\//u, './')
      : value.command;
  const args = strings(value.args) ? value.args.map(expand) : value.args;
  const env = stringMap(value.env)
    ? Object.fromEntries(Object.entries(value.env).map(([key, text]) => [key, expand(text)]))
    : value.env;
  const cwd =
    value.cwd === '.' ? './' : typeof value.cwd === 'string' ? expand(value.cwd) : value.cwd;
  const stringsToExpand = [
    ...(typeof command === 'string' ? [command] : []),
    ...(strings(args) ? args : []),
    ...(stringMap(env) ? Object.values(env) : []),
    ...(typeof cwd === 'string' ? [cwd] : []),
  ];
  if (stringsToExpand.some((text) => /\$\{(?!PLUGIN_(?:ROOT|DATA)\})/u.test(text)))
    return inspectServer(null, name, diagnostics);
  if (typeof command === 'string' && command.startsWith('./') && !componentPath(command))
    return inspectServer(null, name, diagnostics);
  return inspectServer(
    { ...value, type, command, args, env, ...(cwd === undefined ? {} : { cwd }) },
    name,
    diagnostics,
  );
}

function compatibleMcp(
  files: AgentPluginFiles,
  declaration: unknown,
  claude: boolean,
  metadataPaths: Set<string>,
  diagnostics: AgentPluginDiagnostic[],
) {
  const servers = new Map<string, unknown>();
  const items = Array.isArray(declaration) ? declaration : [declaration];
  if (items.length > maximumComponents) {
    diagnostics.push({ code: 'plugin_mcp_configuration_limit' });
    return [];
  }
  for (const item of [
    ...(files.has('.mcp.json') && (claude || declaration === undefined) ? ['./.mcp.json'] : []),
    ...items.filter((value) => value !== undefined),
  ]) {
    let map: unknown = item;
    if (typeof item === 'string') {
      const path = componentPath(item);
      if (!path?.endsWith('.json') || !files.has(path)) {
        diagnostics.push({ code: 'plugin_mcp_configuration_invalid' });
        continue;
      }
      metadataPaths.add(path);
      try {
        const bytes = readPluginMetadata(files, path, maximumConfigBytes);
        if (!bytes) throw Error('plugin_mcp_configuration_limit');
        map = json(bytes);
      } catch {
        diagnostics.push({ code: 'plugin_mcp_configuration_invalid' });
        continue;
      }
      if (
        object(map) &&
        hasOnly(map, ['mcpServers', '$schema']) &&
        Object.hasOwn(map, 'mcpServers')
      )
        map = map.mcpServers;
    }
    if (!object(map) || (!claude && typeof item !== 'string')) {
      diagnostics.push({ code: 'plugin_mcp_configuration_invalid' });
      continue;
    }
    if (Object.keys(map).length > maximumComponents) {
      diagnostics.push({ code: 'plugin_mcp_configuration_limit' });
      return [];
    }
    for (const [name, value] of Object.entries(map)) servers.set(name, value);
    if (servers.size > maximumComponents) {
      diagnostics.push({ code: 'plugin_mcp_configuration_limit' });
      return [];
    }
  }
  return [...servers].flatMap(
    ([name, value]) => compatibleServer(value, name, claude, diagnostics) ?? [],
  );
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
  const paths = [...files.keys()];
  if (files.has('plugin.json') || paths.some((path) => path.startsWith('plugin.json/'))) {
    const inspected = inspectAgentPluginPackage(files);
    return {
      ...inspected,
      format: 'agent-plugins',
      metadataPaths: files.has('mcp.json') ? ['plugin.json', 'mcp.json'] : ['plugin.json'],
    };
  }
  const claude =
    (files.has(claudeManifest) || object(options.claudeEntry)) &&
    (options.format === 'claude' || !files.has(codexManifest));
  if (!claude && !files.has(codexManifest)) throw Error('plugin_manifest_missing');
  const manifestPath = claude ? claudeManifest : codexManifest;
  const projected = claude ? marketplacePluginPackageOptions(options).claudeEntry : undefined;
  const entry = object(projected) ? projected : undefined;
  const metadataPaths = new Set<string>();
  let rawManifest: JsonObject | undefined;
  if (paths.some((path) => path.startsWith(`${manifestPath}/`)))
    throw Error('plugin_manifest_invalid');
  if (files.has(manifestPath)) {
    try {
      const bytes = readPluginMetadata(files, manifestPath, maximumConfigBytes);
      if (!bytes) throw Error('plugin_configuration_limit');
      const raw = json(bytes);
      if (!object(raw)) throw Error('plugin_manifest_invalid');
      rawManifest = raw;
      metadataPaths.add(manifestPath);
    } catch {
      throw Error('plugin_manifest_invalid');
    }
  }
  const authority = rawManifest ?? entry;
  if (!authority) throw Error('plugin_manifest_missing');
  if (
    rawManifest &&
    entry?.strict === false &&
    entryComponentFields.some((key) => Object.hasOwn(entry, key))
  )
    throw Error('plugin_manifest_conflict');
  const manifest = compatibleManifest({
    ...authority,
    ...(entry && typeof entry.description === 'string' ? { description: entry.description } : {}),
    ...(entry && object(entry.author) ? { author: entry.author } : {}),
    ...(entry && authority.version === undefined ? { version: entry.version } : {}),
  });
  const diagnostics: AgentPluginDiagnostic[] = [];
  const unsupported = new Set<string>();
  for (const key of [...entryComponentFields, ...additionalComponentFields]) {
    if (key !== 'skills' && (Object.hasOwn(authority, key) || (entry && Object.hasOwn(entry, key))))
      unsupported.add(key);
  }
  for (const [path, key] of Object.entries(extensionLocations)) {
    if (path.endsWith('/') ? paths.some((file) => file.startsWith(path)) : files.has(path))
      unsupported.add(key);
  }
  for (const component of unsupported)
    diagnostics.push({ code: 'plugin_component_unsupported', component });
  const skills = compatibleSkills(
    files,
    paths,
    authority,
    entry,
    claude,
    options.claudeSourceAtRoot === true,
    manifest.name,
    diagnostics,
  );
  const mcp = compatibleMcp(files, authority.mcpServers, claude, metadataPaths, diagnostics);
  return {
    manifest,
    skills,
    mcp,
    diagnostics,
    format: claude ? 'claude' : 'codex',
    metadataPaths: [...metadataPaths],
  };
}
