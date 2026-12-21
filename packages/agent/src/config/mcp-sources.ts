import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { applyEdits, modify, type ParseError, parse, visit } from 'jsonc-parser';
import {
  acquireFileLock,
  assertLiveLock,
  LockBusyError,
  type WindowsPathSecurity,
} from '../platform/locks';
import { defaultWindowsPathSecurity, privateDirectory } from '../platform/windows-path-security';
import {
  fileServerId,
  isManagedPluginMcpApprovalProof,
  isMcpRegistryCredential,
  type ManagedPluginMcpApprovalProof,
  type McpRegistryCredential,
  type McpSourceEntry,
  managedPluginMcpServerId,
  managedPluginMcpSourcePathDigest,
  mcpDocumentEntry,
  mcpReservedEnvironment,
  mcpSecretName,
  validateMcpSourceEntry,
} from './mcp-entry';
import { mcpCanonical } from './mcp-selection';
import { ConfigurationError, type Json, type JsonObject } from './types';

const hash = (value: unknown) => createHash('sha256').update(mcpCanonical(value)).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const credential = /^credential:[0-9a-f-]{36}$/;
const absent = hash({ kind: 'mcp-source-absent', version: 1 });
function fail(code: string): never {
  throw new ConfigurationError(code);
}
const record = (value: unknown): value is JsonObject =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const closed = (value: JsonObject, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const string = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 8192 && !value.includes('\0');
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export interface McpSourceScope {
  profileId: string;
  storeId: string;
  sessionId: string;
  workspaceId: string | null;
}
/** Explicit user settings owner. No Session or Workspace is created for this scope. */
export interface McpUserSourceScope {
  mode: 'user';
  profileId: string;
  storeId: string;
  sessionId: null;
  workspaceId: null;
}
/** Host-selected installed package components; never populated from Session or client input. */
export type ManagedPluginMcpSource = ManagedPluginMcpApprovalProof & { name: string } & (
    | {
        url: string;
        stdio?: never;
        credentialHeader?: McpRegistryCredential;
        registryPackageConfigRequired?: never;
      }
    | {
        stdio: Extract<McpSourceEntry, { type: 'stdio' }>;
        url?: never;
        credentialHeader?: never;
        registryPackageConfigRequired?: never;
      }
    | {
        registryPackageConfigRequired: true;
        stdio?: never;
        url?: never;
        credentialHeader?: never;
      }
  );

export interface McpSourceOptions {
  /** Trusted host roots, not client supplied paths. No home discovery. */
  profilePath: string;
  userRoot: string;
  workspacePath?: string;
  scope: McpSourceScope | McpUserSourceScope;
  /** Explicit finite non-secret variable supply; never process.env. */
  variables?: Readonly<Record<string, string>>;
  /** Synchronous current Workspace observation; reread at approval and dispatch fences. */
  managedPluginSources?: () => readonly ManagedPluginMcpSource[];
  maxBytes?: number;
  now?: () => number;
  windowsPathSecurity?: WindowsPathSecurity;
}
export interface McpSourceIdentity {
  kind: 'user' | 'workspace';
  pathDigest: string;
  rootIdentity: string;
}
export interface McpSourceDocument {
  path: string;
  identity: McpSourceIdentity;
  exists: boolean;
  etag: string | null;
  value: JsonObject | null;
  error: string | null;
}
export interface McpSourceReadSet {
  scopeDigest: string;
  user: { identity: McpSourceIdentity; etag: string | null; error: string | null };
  workspace: { identity: McpSourceIdentity; etag: string | null; error: string | null } | null;
  approvalEtag: string | null;
  bindingEtag: string | null;
  variablesDigest: string;
}

export type McpSourceEntryMutation =
  | {
      kind: 'add';
      scope: 'user' | 'workspace';
      name: string;
      entry: McpSourceEntry;
    }
  | {
      kind: 'remove';
      scope: 'user' | 'workspace';
      serverId: string;
      expectedRawEntryDigest: string;
    }
  | {
      kind: 'enabled';
      scope: 'user';
      serverId: string;
      expectedRawEntryDigest: string;
      enabled: boolean;
    };

export interface McpSourceEntryDeclaration {
  serverId: string;
  name: string;
  source: McpSourceIdentity;
  rawEntryDigest: string;
  transport: 'http' | 'stdio' | null;
  enabled: boolean;
  reason: string | null;
}
export interface McpSourceEntryPreview {
  target: McpSourceEntryDeclaration;
  /** Revealed user declaration only; never connection, credential or Tool authority. */
  fallback: McpSourceEntryDeclaration | null;
}
export interface McpSourceEntryReceipt extends McpSourceEntryPreview {
  operationId: string;
  kind: 'add' | 'remove' | 'enabled';
  oldEtag: string;
  newEtag: string;
}

/** Host-only derivation after the caller has verified an actual child activation.
 * Both Session digests are produced by complete reads. The original parent read-set is
 * never retagged, and every persistent source/approval/auth observation must agree.
 */
export function deriveMcpSourceReadSet(
  parent: McpSourceOptions,
  expectedParent: McpSourceReadSet,
  child: McpSourceOptions,
) {
  if (
    parent.scope.sessionId === child.scope.sessionId ||
    parent.scope.profileId !== child.scope.profileId ||
    parent.scope.storeId !== child.scope.storeId ||
    parent.scope.workspaceId !== child.scope.workspaceId
  )
    fail('mcp_source_scope_invalid');
  const original = readMcpSources(parent);
  if (mcpCanonical(original.readSet) !== mcpCanonical(expectedParent)) fail('mcp_source_stale');
  const derived = readMcpSources(child);
  const a = original.readSet,
    b = derived.readSet;
  if (
    mcpCanonical(a.user) !== mcpCanonical(b.user) ||
    mcpCanonical(a.workspace) !== mcpCanonical(b.workspace) ||
    a.approvalEtag !== b.approvalEtag ||
    a.bindingEtag !== b.bindingEtag ||
    a.variablesDigest !== b.variablesDigest ||
    mcpCanonical(original.registry.servers) !== mcpCanonical(derived.registry.servers)
  )
    fail('mcp_source_stale');
  return derived;
}
export interface McpSourceBinding {
  scopeDigest: string;
  sourceDigest: string;
  serverId: string;
  rawEntryDigest: string;
  transportDigest: string;
}
export interface McpSourceDecisionProof {
  decisionId: string;
  storeId: string;
  sessionId: string;
  interactionId: string;
  acceptedRevision: string;
  subjectId: string;
  requestDigest: string;
  recordedAt: number;
}
export interface McpSourceApproval extends McpSourceBinding {
  kind: 'mcp_source_approval';
  decision: 'approved' | 'rejected';
  proof: McpSourceDecisionProof;
}
export interface McpSourceCredentialBinding extends McpSourceBinding {
  kind: 'mcp_credential_binding';
  authProfile: string;
  purpose: 'mcp.http';
  vaultRef: string;
  expiresAt: number;
  revoked: boolean;
  proof: McpSourceDecisionProof;
}
export interface McpUserSourceCredentialBinding extends McpSourceBinding {
  kind: 'mcp_user_credential_binding';
  authProfile: string;
  purpose: 'mcp.http';
  vaultRef: string;
  expiresAt: number;
  revoked: boolean;
  proof: {
    kind: 'host_mutation';
    storeId: string;
    subjectId: string;
    commandId: string;
    requestDigest: string;
    recordedAt: number;
  };
}
export interface McpSourceServer {
  id: string;
  name: string;
  source: McpSourceIdentity;
  rawEntryDigest: string;
  transportDigest: string | null;
  transport: 'http' | 'stdio' | null;
  enabled: boolean;
  admitted: boolean;
  reason: string | null;
}
export interface McpPrivateSourceEntry {
  server: McpSourceServer;
  raw: Json;
  /** Managed by plugin lifecycle, never writable as a custom source entry. */
  managedPlugin?: ManagedPluginMcpApprovalProof;
  /** Accepted Host policy only. No Vault key or credential is carried by a source. */
  registryCredentialHeader?: McpRegistryCredential;
  /** Private normalized transport only; never project this to Query or Run snapshot. */
  transport: JsonObject | null;
  binding: McpSourceBinding | null;
  credentialBinding: McpSourceCredentialBinding | null;
  /** Only an explicit user HostMutation can issue this cross-Workspace user grant. */
  userCredentialBinding?: McpUserSourceCredentialBinding | null;
}

function root(path: string, security?: WindowsPathSecurity, privateRoot = true) {
  const requested = resolve(path);
  const stat = lstatSync(requested);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(requested) !== requested)
    fail('mcp_source_root_unsafe');
  if (process.platform === 'win32') {
    if (!security) fail('mcp_source_unavailable');
    const native = defaultWindowsPathSecurity()!;
    if (privateRoot) native.verifyDirectory(requested);
    else native.verifyScopeDirectory(requested);
    if (security !== native) security.verifyDirectory(requested);
  }
  return { path: requested, identity: hash({ path: requested, dev: stat.dev, ino: stat.ino }) };
}
export function mcpProfileRootIdentity(path: string) {
  return root(path, defaultWindowsPathSecurity()).identity;
}
function json(text: string): JsonObject {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  let duplicate = false;
  const stack: Set<string>[] = [];
  visit(
    text,
    {
      onObjectBegin: () => {
        stack.push(new Set());
      },
      onObjectProperty: (key) => {
        const keys = stack.at(-1)!;
        if (keys.has(key)) duplicate = true;
        keys.add(key);
      },
      onObjectEnd: () => {
        stack.pop();
      },
    },
    { allowTrailingComma: true },
  );
  const check = (entry: unknown, depth: number) => {
    if (depth > 32) fail('mcp_source_limit');
    if (
      entry === null ||
      typeof entry === 'string' ||
      typeof entry === 'boolean' ||
      (typeof entry === 'number' && Number.isFinite(entry))
    )
      return;
    if (Array.isArray(entry)) {
      for (const child of entry) check(child, depth + 1);
      return;
    }
    if (!record(entry)) fail('mcp_source_invalid');
    for (const [key, child] of Object.entries(entry)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('mcp_source_invalid');
      check(child, depth + 1);
    }
  };
  if (errors.length || duplicate || !record(value)) fail('mcp_source_invalid');
  check(value, 0);
  return value;
}
function bytes(path: string, options: McpSourceOptions, privateFile = true) {
  const max = options.maxBytes ?? 1048576;
  if (!Number.isSafeInteger(max) || max < 1 || max > 8388608) fail('mcp_source_limit');
  let fd: number | undefined;
  try {
    if (process.platform === 'win32') {
      // Classify known unsafe entries consistently; the native handle checks below
      // still own admission and detect replacement after this local observation.
      if (existsSync(path)) {
        const entry = lstatSync(path);
        if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)
          fail('mcp_source_path_unsafe');
      }
      const native = defaultWindowsPathSecurity()!;
      if (existsSync(dirname(path))) {
        if (privateFile) native.verifyDirectory(dirname(path));
        else native.verifyScopeDirectory(dirname(path));
      }
      let content: Uint8Array | null;
      try {
        content = native.readScopeFile(path, max, privateFile);
      } catch (error) {
        if (error instanceof Error && error.message === 'windows_path_size_limit')
          fail('mcp_source_limit');
        throw error;
      }
      if (content === null) return { exists: false, text: '{}', etag: absent };
      if (options.windowsPathSecurity && options.windowsPathSecurity !== native)
        options.windowsPathSecurity.verifyFile(path);
      const etag = createHash('sha256').update(content).digest('hex');
      let text: string | null;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(content);
      } catch {
        text = null;
      }
      return { exists: true, text, etag };
    }
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { exists: false, text: '{}', etag: absent };
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('mcp_source_path_unsafe');
    if (stat.size > max) fail('mcp_source_limit');
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd);
    if (
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino ||
      opened.nlink !== 1 ||
      !opened.isFile()
    )
      fail('mcp_source_path_unsafe');
    const buffer = Buffer.alloc(max + 1);
    let count = 0;
    while (count <= max) {
      const size = readSync(fd, buffer, count, buffer.length - count, null);
      if (!size) break;
      count += size;
    }
    if (count > max) fail('mcp_source_limit');
    const content = buffer.subarray(0, count);
    const etag = createHash('sha256').update(content).digest('hex');
    let text: string | null;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(content);
    } catch {
      text = null;
    }
    return { exists: true, text, etag };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function inspect(
  path: string,
  identity: McpSourceIdentity,
  options: McpSourceOptions,
): McpSourceDocument {
  let exists = false;
  let etag: string | null = null;
  try {
    // A project directory symlink must not redirect either source or lock authority.
    if (existsSync(dirname(path)) && realpathSync(dirname(path)) !== dirname(path))
      fail('mcp_source_path_unsafe');
    const raw = bytes(path, options, identity.kind !== 'workspace');
    exists = raw.exists;
    etag = raw.etag;
    if (raw.text === null) fail('mcp_source_invalid_utf8');
    const value = json(raw.text);
    if (path.endsWith('/mcp.json') || path.endsWith('\\mcp.json')) {
      try {
        JSON.parse(raw.text);
      } catch {
        fail('mcp_source_invalid');
      }
      if (
        !closed(value, ['mcpServers']) ||
        (value.mcpServers !== undefined && !record(value.mcpServers))
      )
        fail('mcp_source_invalid');
    }
    return { path, identity, exists, etag, value, error: null };
  } catch (error) {
    return {
      path,
      identity,
      exists,
      etag,
      value: null,
      error: error instanceof ConfigurationError ? error.code : 'mcp_source_unavailable',
    };
  }
}
function proof(value: unknown): value is McpSourceDecisionProof {
  return (
    record(value) &&
    closed(value, [
      'decisionId',
      'storeId',
      'sessionId',
      'interactionId',
      'acceptedRevision',
      'subjectId',
      'requestDigest',
      'recordedAt',
    ]) &&
    [value.decisionId, value.storeId, value.sessionId, value.interactionId, value.subjectId].every(
      string,
    ) &&
    typeof value.acceptedRevision === 'string' &&
    /^[1-9][0-9]{0,255}$/.test(value.acceptedRevision) &&
    typeof value.requestDigest === 'string' &&
    digest.test(value.requestDigest) &&
    typeof value.recordedAt === 'number' &&
    Number.isSafeInteger(value.recordedAt) &&
    value.recordedAt >= 0
  );
}
function userProof(value: unknown): value is McpUserSourceCredentialBinding['proof'] {
  return (
    record(value) &&
    closed(value, ['kind', 'storeId', 'subjectId', 'commandId', 'requestDigest', 'recordedAt']) &&
    value.kind === 'host_mutation' &&
    [value.storeId, value.subjectId, value.commandId].every(string) &&
    typeof value.commandId === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(value.commandId) &&
    typeof value.requestDigest === 'string' &&
    digest.test(value.requestDigest) &&
    typeof value.recordedAt === 'number' &&
    Number.isSafeInteger(value.recordedAt) &&
    value.recordedAt >= 0
  );
}
function binding(value: JsonObject) {
  return (
    ['scopeDigest', 'sourceDigest', 'rawEntryDigest', 'transportDigest'].every(
      (key) => typeof value[key] === 'string' && digest.test(value[key] as string),
    ) &&
    typeof value.serverId === 'string' &&
    /^mcp-[a-f0-9]{64}$/.test(value.serverId)
  );
}
function metadata(document: McpSourceDocument, kind: 'approval' | 'binding') {
  const values = document.value?.records;
  if (document.error || !document.value || (values !== undefined && !record(values))) return null;
  const result: Record<
    string,
    McpSourceApproval | McpSourceCredentialBinding | McpUserSourceCredentialBinding
  > = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (
      !digest.test(key) ||
      !record(value) ||
      !binding(value) ||
      !(value.kind === 'mcp_user_credential_binding' ? userProof(value.proof) : proof(value.proof))
    )
      return null;
    const base = [
      'kind',
      'scopeDigest',
      'sourceDigest',
      'serverId',
      'rawEntryDigest',
      'transportDigest',
      'proof',
    ];
    if (kind === 'approval') {
      if (
        !closed(value, [...base, 'decision']) ||
        value.kind !== 'mcp_source_approval' ||
        !['approved', 'rejected'].includes(value.decision as string)
      )
        return null;
    } else if (
      !closed(value, [...base, 'authProfile', 'purpose', 'vaultRef', 'expiresAt', 'revoked']) ||
      !['mcp_credential_binding', 'mcp_user_credential_binding'].includes(value.kind as string) ||
      !string(value.authProfile) ||
      value.purpose !== 'mcp.http' ||
      typeof value.vaultRef !== 'string' ||
      !credential.test(value.vaultRef) ||
      typeof value.expiresAt !== 'number' ||
      !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt < 0 ||
      typeof value.revoked !== 'boolean'
    )
      return null;
    if (
      key !==
      hash({
        ...pickBinding(value),
        ...(kind === 'binding' ? { authProfile: value.authProfile } : {}),
      })
    )
      return null;
    result[key] = value as unknown as
      | McpSourceApproval
      | McpSourceCredentialBinding
      | McpUserSourceCredentialBinding;
  }
  return result;
}
function pickBinding(value: JsonObject | McpSourceBinding): McpSourceBinding {
  return {
    scopeDigest: value.scopeDigest as string,
    sourceDigest: value.sourceDigest as string,
    serverId: value.serverId as string,
    rawEntryDigest: value.rawEntryDigest as string,
    transportDigest: value.transportDigest as string,
  };
}
function userOnlyFields(raw: unknown, trustedPluginStdio = false) {
  if (!record(raw)) return false;
  if ((raw.type ?? 'stdio') === 'stdio')
    return (
      (raw.commandTarget !== undefined && !trustedPluginStdio) ||
      (Array.isArray(raw.envPassthrough) && raw.envPassthrough.length > 0)
    );
  return (
    raw.type === 'http' &&
    ((record(raw.auth) &&
      (raw.auth.type === 'bearer' ||
        raw.auth.type === 'credential' ||
        raw.auth.clientSecretRef !== undefined)) ||
      raw.certificate !== undefined ||
      typeof raw.bearerTokenEnv === 'string' ||
      (record(raw.headersFromEnv) && Object.keys(raw.headersFromEnv).length > 0) ||
      (record(raw.headers) && Object.keys(raw.headers).length > 0))
  );
}
function normalize(raw: Json, variables: Readonly<Record<string, string>>) {
  if (!record(raw)) fail('mcp_server_invalid');
  const expand = (value: unknown) => {
    if (!string(value)) fail('mcp_server_invalid');
    const text = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, key: string) => {
      if (!Object.hasOwn(variables, key)) fail('mcp_variable_unavailable');
      return variables[key]!;
    });
    if (text.includes('${') || !string(text)) fail('mcp_variable_unavailable');
    return text;
  };
  const type = raw.type;
  const common = ['type', 'enabled', 'timeoutMs', 'name', '_kiteSourceCreation'];
  const fields =
    type === 'http'
      ? ['url', 'headers', 'headersFromEnv', 'certificate', 'auth']
      : ['command', 'commandTarget', 'args', 'env', 'envPassthrough', 'cwd'];
  if (
    !closed(raw, [...common, ...fields]) ||
    (raw.name !== undefined && !string(raw.name)) ||
    (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') ||
    (raw.timeoutMs !== undefined &&
      (typeof raw.timeoutMs !== 'number' ||
        !Number.isSafeInteger(raw.timeoutMs) ||
        raw.timeoutMs < 1 ||
        raw.timeoutMs > 60000))
  )
    fail('mcp_server_invalid');
  if (record(raw.auth) && raw.auth.type === 'bearer') {
    if (
      !closed(raw.auth, ['type', 'tokenEnv']) ||
      !string(raw.auth.tokenEnv) ||
      raw.headersFromEnv !== undefined
    )
      fail('mcp_auth_unavailable');
    raw = { ...raw, bearerTokenEnv: raw.auth.tokenEnv };
    delete raw.auth;
  }
  if (
    record(raw.env) &&
    Array.isArray(raw.envPassthrough) &&
    Object.keys(raw.env).some(
      (key) => Array.isArray(raw.envPassthrough) && raw.envPassthrough.includes(key),
    )
  )
    fail('mcp_server_invalid');
  let transport: JsonObject;
  if (type === 'http') {
    const url = new URL(expand(raw.url));
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      fail('mcp_transport_unavailable');
    const declaration = {
      type,
      url: url.href,
      ...(raw.certificate !== undefined ? { certificate: raw.certificate } : {}),
      ...(raw.headers !== undefined ? { headers: raw.headers } : {}),
      ...(raw.headersFromEnv !== undefined ? { headersFromEnv: raw.headersFromEnv } : {}),
      ...(raw.bearerTokenEnv !== undefined ? { bearerTokenEnv: raw.bearerTokenEnv } : {}),
    };
    validateMcpSourceEntry(declaration, { sourceDocument: true });
    transport = declaration;
  } else if (type === 'stdio') {
    const command = expand(raw.command);
    const cwd = raw.cwd === undefined ? undefined : expand(raw.cwd);
    if (!isAbsolute(command) || (cwd !== undefined && !isAbsolute(cwd)))
      fail('mcp_transport_unavailable');
    if (raw.args !== undefined && (!Array.isArray(raw.args) || raw.args.length > 128))
      fail('mcp_server_invalid');
    const args = ((raw.args as Json[] | undefined) ?? []).map((value) =>
      value === '' ? '' : expand(value),
    );
    if (raw.env !== undefined && !record(raw.env)) fail('mcp_server_invalid');
    const env: JsonObject = {};
    for (const [key, value] of Object.entries(raw.env ?? {})) {
      if (
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
        mcpSecretName.test(key) ||
        mcpReservedEnvironment.test(key)
      )
        fail('mcp_environment_unavailable');
      env[key] = value === '' ? '' : expand(value);
    }
    if (Object.keys(env).length > 128) fail('mcp_environment_unavailable');
    const declaration = {
      type,
      command,
      ...(raw.commandTarget !== undefined ? { commandTarget: raw.commandTarget } : {}),
      args,
      env,
      ...(cwd ? { cwd } : {}),
      ...(raw.envPassthrough !== undefined ? { envPassthrough: raw.envPassthrough } : {}),
    };
    validateMcpSourceEntry(declaration, { sourceDocument: true });
    transport = declaration;
  } else fail('mcp_transport_unavailable');
  const auth = raw.auth ?? { type: 'none' };
  const authText = (value: unknown, maximum: number): value is string =>
    string(value) &&
    value.length <= maximum &&
    !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
  if (!record(auth)) fail('mcp_auth_unavailable');
  if (
    type === 'http' &&
    (raw.bearerTokenEnv || (record(raw.headersFromEnv) && Object.keys(raw.headersFromEnv).length))
  ) {
    if (raw.auth !== undefined && (auth.type !== 'none' || !closed(auth, ['type'])))
      fail('mcp_auth_unavailable');
    transport.auth = { type: 'environment' };
  } else if (auth.type === 'none' && closed(auth, ['type'])) transport.auth = { type: 'none' };
  else if (
    type === 'http' &&
    auth.type === 'credential' &&
    closed(auth, ['type', 'credentialRef']) &&
    typeof auth.credentialRef === 'string' &&
    credential.test(auth.credentialRef)
  ) {
    transport.auth = {
      type: 'credential',
      credentialRef: auth.credentialRef,
      profile: 'default',
    };
  } else if (
    type === 'http' &&
    auth.type === 'oauth' &&
    closed(auth, ['type', 'scopes', 'clientId', 'clientSecretRef']) &&
    (auth.clientId === undefined || authText(auth.clientId, 2048)) &&
    (auth.clientSecretRef === undefined ||
      (typeof auth.clientSecretRef === 'string' && credential.test(auth.clientSecretRef))) &&
    (auth.scopes === undefined ||
      (Array.isArray(auth.scopes) &&
        auth.scopes.length <= 128 &&
        auth.scopes.every(
          (scope) =>
            typeof scope === 'string' &&
            scope.length > 0 &&
            scope.length <= 256 &&
            /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope),
        )))
  ) {
    transport.auth = {
      type: 'oauth',
      profile: 'oauth',
      scopes: auth.scopes ?? [],
      ...(auth.clientId === undefined ? {} : { clientId: auth.clientId }),
      ...(auth.clientSecretRef === undefined ? {} : { clientSecretRef: auth.clientSecretRef }),
    };
  } else fail('mcp_auth_unavailable');
  if (raw.timeoutMs !== undefined) transport.timeout = raw.timeoutMs;
  // No declaration may self-assert Tool effects, annotation trust or retry authority.
  for (const key of ['trust', 'enabledTools', 'disabledTools', 'tools'])
    if (raw[key] !== undefined) fail('mcp_policy_unavailable');
  return transport;
}

/** Validate host-projected declarations without changing legacy HTTP source identities. */
function managedPlugins(options: McpSourceOptions): ManagedPluginMcpSource[] {
  let selected: readonly ManagedPluginMcpSource[];
  try {
    selected = options.managedPluginSources?.() ?? [];
  } catch {
    // Unavailable managed state exposes no plugin authority. Its own settings
    // owner reports the error; unrelated existing MCP configuration still works.
    return [];
  }
  const candidates = new Map<string, ManagedPluginMcpSource>();
  const duplicates = new Set<string>();
  for (const item of selected) {
    if (
      !item ||
      !isManagedPluginMcpApprovalProof({ pluginId: item.pluginId, revision: item.revision }) ||
      typeof item.name !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.name)
    )
      continue;
    const identity = { pluginId: item.pluginId, revision: item.revision, name: item.name };
    let source: ManagedPluginMcpSource;
    try {
      if (item.registryPackageConfigRequired !== undefined) {
        if (
          item.registryPackageConfigRequired !== true ||
          item.stdio !== undefined ||
          item.url !== undefined ||
          item.credentialHeader !== undefined
        )
          continue;
        source = { ...identity, registryPackageConfigRequired: true };
      } else if (item.stdio) {
        if (
          item.stdio.type !== 'stdio' ||
          !item.stdio.cwd ||
          item.stdio.envPassthrough !== undefined ||
          item.credentialHeader !== undefined
        )
          continue;
        validateMcpSourceEntry(item.stdio, { literalStdio: true, sourceDocument: true });
        source = { ...identity, stdio: structuredClone(item.stdio) };
      } else {
        if (typeof item.url !== 'string' || item.url.length > 2048 || item.url.includes('${'))
          continue;
        const url = new URL(item.url);
        if (
          url.protocol !== 'https:' ||
          !url.hostname ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          continue;
        const credentialHeader = item.credentialHeader;
        if (credentialHeader !== undefined && !isMcpRegistryCredential(credentialHeader)) continue;
        source = { ...identity, url: url.href, ...(credentialHeader ? { credentialHeader } : {}) };
      }
    } catch {
      continue;
    }
    const id = managedPluginMcpServerId(item.pluginId, item.name);
    if (candidates.has(id)) duplicates.add(id);
    candidates.set(id, source);
  }
  return [...candidates]
    .filter(([id]) => !duplicates.has(id))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, plugin]) => plugin);
}

/** Pure filesystem/catalogue observation: no connection, Model or vault API exists here. */
export function readMcpSources(
  options: McpSourceOptions,
  pendingUserEntry?: { name: string; raw: JsonObject },
) {
  options = {
    ...options,
    windowsPathSecurity: options.windowsPathSecurity ?? defaultWindowsPathSecurity(),
  };
  const globalUser = 'mode' in options.scope && options.scope.mode === 'user';
  if (
    globalUser
      ? !closed(options.scope as unknown as JsonObject, [
          'mode',
          'profileId',
          'storeId',
          'sessionId',
          'workspaceId',
        ]) ||
        ![options.scope.profileId, options.scope.storeId].every(string) ||
        options.scope.sessionId !== null ||
        options.scope.workspaceId !== null ||
        options.workspacePath !== undefined
      : !closed(options.scope as unknown as JsonObject, [
          'profileId',
          'storeId',
          'sessionId',
          'workspaceId',
        ]) ||
        ![options.scope.profileId, options.scope.storeId, options.scope.sessionId].every(string) ||
        (options.scope.workspaceId !== null && !string(options.scope.workspaceId)) ||
        !!options.workspacePath !== (options.scope.workspaceId !== null)
  )
    fail('mcp_source_scope_invalid');
  const profile = root(options.profilePath, options.windowsPathSecurity);
  const workspace = options.workspacePath
    ? root(options.workspacePath, options.windowsPathSecurity, false)
    : null;
  // Resolve ancestor aliases (notably macOS /var) without following the configuration directory itself.
  const requested = options.userRoot;
  const userRoot = existsSync(dirname(requested))
    ? join(realpathSync(dirname(requested)), basename(requested))
    : requested;
  const persistentScopeDigest = hash({
    profileId: options.scope.profileId,
    storeId: options.scope.storeId,
    workspaceId: options.scope.workspaceId,
    profile: profile.identity,
    workspace:
      workspace && join(workspace.path, '.kite-code') !== userRoot ? workspace.identity : null,
  });
  const scopeDigest = globalUser
    ? hash({ domain: 'kite-user-mcp-source-read-v1', persistentScopeDigest })
    : hash({ persistentScopeDigest, sessionId: options.scope.sessionId });
  const variables = structuredClone(options.variables ?? {});
  if (Object.keys(variables).length > 128) fail('mcp_variables_invalid');
  for (const [key, value] of Object.entries(variables)) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      !string(value) ||
      /secret|token|api.?key|password|credential/i.test(key)
    )
      fail('mcp_variables_invalid');
  }
  const identity = (kind: McpSourceIdentity['kind'], path: string, rootIdentity: string) => ({
    kind,
    pathDigest: hash(path),
    rootIdentity,
  });
  const userPath = join(userRoot, 'mcp.json');
  const directory = existsSync(userRoot) ? root(userRoot, options.windowsPathSecurity) : undefined;
  // Taking the first write lock may create the directory. For an absent declaration
  // bind absence to its canonical path, then pin the directory as soon as a file exists.
  const userIdentity =
    directory && existsSync(userPath) ? directory.identity : hash({ path: userRoot, absent: true });
  const workspacePath =
    workspace && join(workspace.path, '.kite-code') !== userRoot
      ? join(workspace.path, '.kite-code', 'mcp.json')
      : null;
  const user = inspect(userPath, identity('user', userPath, userIdentity), options);
  const project =
    workspace && workspacePath
      ? inspect(workspacePath, identity('workspace', workspacePath, workspace.identity), options)
      : null;
  const approvalPath = join(profile.path, 'mcp-approvals.json');
  const bindingPath = join(profile.path, 'mcp-auth-bindings.json');
  // Project approvals have no authority in the global user owner. Keep the
  // shared private result shape without opening that file or binding its bytes.
  const approvals: McpSourceDocument = globalUser
    ? {
        path: approvalPath,
        identity: identity('user', approvalPath, profile.identity),
        exists: false,
        etag: null,
        value: {},
        error: null,
      }
    : inspect(approvalPath, identity('user', approvalPath, profile.identity), options);
  const bindings = inspect(bindingPath, identity('user', bindingPath, profile.identity), options);
  const approvalRecords = metadata(approvals, 'approval');
  const bindingRecords = metadata(bindings, 'binding');
  // Bind every active managed declaration into the original read-set fence. An
  // empty projection preserves the exact legacy digest and custom source ABI.
  const plugins = workspace && !globalUser ? managedPlugins(options) : [];
  const readSet: McpSourceReadSet = {
    scopeDigest,
    user: { identity: user.identity, etag: user.etag, error: user.error },
    workspace: project
      ? { identity: project.identity, etag: project.etag, error: project.error }
      : null,
    approvalEtag: approvals.etag,
    bindingEtag: bindings.etag,
    variablesDigest: hash(plugins.length ? { variables, managedPlugins: plugins } : variables),
  };
  const names = (document: McpSourceDocument | null) => {
    if (!document || document.error) return null;
    const servers = document.value?.mcpServers;
    return servers === undefined ? {} : record(servers) ? servers : null;
  };
  let userServers = names(user);
  // Preview against the real profile identity without publishing a source or changing its file etag.
  if (pendingUserEntry) {
    if (!globalUser || !userServers || Object.hasOwn(userServers, pendingUserEntry.name))
      fail('mcp_source_entry_conflict');
    userServers = { ...userServers, [pendingUserEntry.name]: pendingUserEntry.raw };
  }
  const projectServers = names(project);
  const entries: McpPrivateSourceEntry[] = [];
  const allNames = new Set([
    ...Object.keys(userServers ?? {}),
    ...Object.keys(projectServers ?? {}),
  ]);
  const declarations: {
    id: string;
    name: string;
    raw: Json;
    source: McpSourceIdentity;
    plugin?: ManagedPluginMcpSource;
  }[] = [...allNames].map((name) => {
    const document = projectServers && Object.hasOwn(projectServers, name) ? project! : user;
    return {
      id: fileServerId(name, document.identity.kind),
      name,
      raw: document === project ? projectServers![name]! : userServers![name]!,
      source: document.identity,
    };
  });
  for (const [name, raw] of Object.entries(userServers ?? {})) {
    if (projectServers && Object.hasOwn(projectServers, name))
      declarations.push({ id: fileServerId(name, 'user'), name, raw, source: user.identity });
  }
  for (const plugin of plugins) {
    declarations.push({
      id: managedPluginMcpServerId(plugin.pluginId, plugin.name),
      name: plugin.name,
      raw: plugin.registryPackageConfigRequired
        ? { type: 'stdio' }
        : (plugin.stdio ?? {
            type: 'http',
            url: plugin.url,
            ...(plugin.credentialHeader ? { auth: { type: 'none' } } : {}),
          }),
      source: {
        // Keep decisions and credentials bound to this workspace and installed version.
        kind: 'workspace',
        pathDigest: managedPluginMcpSourcePathDigest(plugin.pluginId, plugin.revision),
        rootIdentity: workspace!.identity,
      },
      plugin,
    });
  }
  for (const { id, name, raw, source, plugin } of declarations) {
    const server: McpSourceServer = {
      id,
      name: /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) ? name : `invalid-${hash(name)}`,
      source,
      rawEntryDigest: hash({ version: 1, name, raw, ...(plugin ? { plugin } : {}) }),
      transportDigest: null,
      transport: null,
      enabled: record(raw) && raw.enabled !== false,
      admitted: false,
      reason: null,
    };
    let transport: JsonObject | null = null;
    let exactBinding: McpSourceBinding | null = null;
    let authBinding: McpSourceCredentialBinding | null = null;
    let userAuthBinding: McpUserSourceCredentialBinding | null = null;
    try {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)) fail('mcp_server_invalid');
      if (plugin?.registryPackageConfigRequired) {
        server.transport = 'stdio';
        fail('mcp_registry_package_config_required');
      }
      if (source.kind !== 'user' && userOnlyFields(raw, !!plugin?.stdio))
        fail('mcp_user_configuration_required');
      // The host already expanded only the two portable plugin placeholders.
      transport = plugin?.stdio
        ? {
            ...plugin.stdio,
            args: plugin.stdio.args ?? [],
            env: plugin.stdio.env ?? {},
            auth: { type: 'none' },
          }
        : normalize(raw, variables);
      server.transport = transport.type as 'http' | 'stdio';
      server.transportDigest = hash({ version: 1, transport });
      exactBinding = {
        scopeDigest: persistentScopeDigest,
        sourceDigest: hash(source),
        serverId: server.id,
        rawEntryDigest: server.rawEntryDigest,
        transportDigest: server.transportDigest,
      };
      if (project && !projectServers) fail('mcp_project_source_unavailable');
      if (!server.enabled) fail('mcp_server_disabled');
      if (source.kind === 'workspace') {
        if (!approvalRecords) fail('mcp_approval_unavailable');
        const saved = approvalRecords[hash(exactBinding)] as McpSourceApproval | undefined;
        if (saved) {
          if (saved.proof.storeId !== options.scope.storeId) fail('mcp_approval_unavailable');
          if (saved.decision !== 'approved') fail('mcp_project_approval_rejected');
        } else if (!plugin) {
          fail('mcp_project_approval_pending');
        }
      }
      const auth = transport.auth as JsonObject;
      if (auth.type === 'credential') {
        if (!bindingRecords) fail('mcp_credential_binding_unavailable');
        const userBinding =
          source.kind === 'user'
            ? userMcpSourceBinding(options, { server, binding: exactBinding })
            : null;
        const savedUser = userBinding
          ? bindingRecords[hash({ ...userBinding, authProfile: auth.profile })]
          : undefined;
        const saved =
          (savedUser?.kind === 'mcp_user_credential_binding' ? savedUser : undefined) ??
          (bindingRecords[hash({ ...exactBinding, authProfile: auth.profile })] as
            | McpSourceCredentialBinding
            | McpUserSourceCredentialBinding
            | undefined);
        if (!saved || saved.vaultRef !== auth.credentialRef)
          fail('mcp_credential_binding_required');
        if (saved.proof.storeId !== options.scope.storeId)
          fail('mcp_credential_binding_unavailable');
        if (saved.revoked) fail('mcp_credential_binding_revoked');
        const now = options.now?.() ?? Date.now();
        if (!Number.isSafeInteger(now) || now < 0) fail('mcp_credential_clock_unavailable');
        if (now >= saved.expiresAt) fail('mcp_credential_binding_expired');
        if (saved.kind === 'mcp_user_credential_binding') userAuthBinding = saved;
        else authBinding = saved;
      }
      server.admitted = true;
    } catch (error) {
      server.reason = error instanceof ConfigurationError ? error.code : 'mcp_server_invalid';
    }
    entries.push({
      server,
      raw,
      ...(plugin
        ? { managedPlugin: { pluginId: plugin.pluginId, revision: plugin.revision } }
        : {}),
      ...(plugin?.credentialHeader ? { registryCredentialHeader: plugin.credentialHeader } : {}),
      transport,
      binding: exactBinding,
      credentialBinding: authBinding,
      userCredentialBinding: userAuthBinding,
    });
  }
  const servers = entries.map((entry) => entry.server);
  const registry = {
    revision: hash({ version: 1, readSet, servers }),
    servers,
    errors: {
      user: user.error ?? (!userServers ? 'mcp_source_invalid' : null),
      workspace: project?.error ?? (project && !projectServers ? 'mcp_source_invalid' : null),
      approval: approvalRecords ? null : 'mcp_approval_unavailable',
      binding: bindingRecords ? null : 'mcp_credential_binding_unavailable',
    },
  };
  return freeze({ user, workspace: project, approvals, bindings, readSet, registry, entries });
}

/** Separate user grant domain. Existing Workspace/Interaction bindings keep their original scope. */
export function userMcpSourceBinding(
  options: Pick<McpSourceOptions, 'scope'>,
  entry: Pick<McpPrivateSourceEntry, 'server' | 'binding'>,
): McpSourceBinding | null {
  if (entry.server.source.kind !== 'user' || !entry.binding) return null;
  return {
    ...entry.binding,
    scopeDigest: hash({
      domain: 'kite-user-mcp-credential-v1',
      profileId: options.scope.profileId,
      storeId: options.scope.storeId,
      source: entry.server.source,
    }),
  };
}

/** Exact host-approved metadata only. Never accepts a config ref as credential authority. */
export function writeMcpSourceMetadata(
  options: McpSourceOptions & {
    expectedReadSet: McpSourceReadSet;
    value: McpSourceApproval | McpSourceCredentialBinding;
    /** Caller verifies the actual accepted ordinary user decision; policy allow is insufficient. */
    validateDecision: (proof: McpSourceDecisionProof, binding: McpSourceBinding) => boolean;
    /** Host notification after durable publication. Failure is publication_unknown, never retry. */
    afterPublication?: (receipt: { etag: string; recordKey: string }) => void;
  },
) {
  return writeMcpMetadata(options);
}
export function writeUserMcpSourceCredentialBinding(
  options: McpSourceOptions & {
    expectedReadSet: McpSourceReadSet;
    value: McpUserSourceCredentialBinding;
    validateUserDecision: (
      proof: McpUserSourceCredentialBinding['proof'],
      binding: McpSourceBinding,
    ) => boolean;
    afterPublication?: (receipt: { etag: string; recordKey: string }) => void;
  },
) {
  if (!('mode' in options.scope) || options.scope.mode !== 'user') fail('mcp_source_scope_invalid');
  return writeMcpMetadata(options);
}
function writeMcpMetadata(
  options: McpSourceOptions & {
    expectedReadSet: McpSourceReadSet;
    value: McpSourceApproval | McpSourceCredentialBinding | McpUserSourceCredentialBinding;
    validateDecision?: (proof: McpSourceDecisionProof, binding: McpSourceBinding) => boolean;
    validateUserDecision?: (
      proof: McpUserSourceCredentialBinding['proof'],
      binding: McpSourceBinding,
    ) => boolean;
    afterPublication?: (receipt: { etag: string; recordKey: string }) => void;
  },
) {
  options = {
    ...options,
    windowsPathSecurity: options.windowsPathSecurity ?? defaultWindowsPathSecurity(),
  };
  const original = readMcpSources(options);
  const value = freeze(structuredClone(options.value));
  const check = () => {
    const current = readMcpSources(options);
    if (mcpCanonical(current.readSet) !== mcpCanonical(options.expectedReadSet))
      fail('mcp_source_conflict');
    const entry = current.entries.find((candidate) => candidate.server.id === value.serverId);
    const selectedBinding =
      entry && value.kind === 'mcp_user_credential_binding'
        ? userMcpSourceBinding(options, entry)
        : entry?.binding;
    if (
      !entry ||
      !selectedBinding ||
      mcpCanonical(selectedBinding) !== mcpCanonical(pickBinding(value))
    )
      fail('mcp_source_binding_conflict');
    if (
      value.proof.storeId !== options.scope.storeId ||
      (value.kind === 'mcp_user_credential_binding'
        ? options.validateUserDecision?.(value.proof, selectedBinding) !== true
        : value.proof.sessionId !== options.scope.sessionId ||
          options.validateDecision?.(value.proof, selectedBinding) !== true)
    )
      fail('mcp_source_decision_invalid');
    if (value.kind === 'mcp_source_approval' && entry.server.source.kind !== 'workspace')
      fail('mcp_source_approval_not_required');
    if (value.kind === 'mcp_credential_binding' || value.kind === 'mcp_user_credential_binding') {
      const auth = entry.transport?.auth as JsonObject | undefined;
      if (
        auth?.type !== 'credential' ||
        auth.profile !== value.authProfile ||
        auth.credentialRef !== value.vaultRef
      )
        fail('mcp_source_binding_conflict');
    }
    if (mcpCanonical(readMcpSources(options).readSet) !== mcpCanonical(current.readSet))
      fail('mcp_source_conflict');
    return current;
  };
  const isApproval = value.kind === 'mcp_source_approval';
  const recordKey = hash({
    ...pickBinding(value),
    ...(!isApproval ? { authProfile: value.authProfile } : {}),
  });
  const probe: McpSourceDocument = {
    ...(isApproval ? original.approvals : original.bindings),
    error: null,
    value: { records: { [recordKey]: value as unknown as Json } },
  };
  if (!metadata(probe, isApproval ? 'approval' : 'binding')) fail('mcp_source_metadata_invalid');
  check();
  const target = isApproval ? original.approvals : original.bindings;
  const paths = [
    ...new Set(
      [
        original.user.path,
        original.workspace?.path,
        'mode' in options.scope && options.scope.mode === 'user'
          ? undefined
          : original.approvals.path,
        original.bindings.path,
      ].filter((path): path is string => !!path),
    ),
  ].sort();
  const locks: ReturnType<typeof acquireFileLock>[] = [];
  let temporary: string | undefined;
  let published = false;
  try {
    for (const path of paths) {
      if (
        process.platform === 'win32' &&
        path === original.workspace?.path &&
        existsSync(dirname(path))
      )
        defaultWindowsPathSecurity()!.verifyScopeDirectory(dirname(path));
      else privateDirectory(dirname(path), options.windowsPathSecurity);
      if (realpathSync(dirname(path)) !== dirname(path)) fail('mcp_source_path_unsafe');
      locks.push(acquireFileLock(`${path}.lock`, 'exclusive', options.windowsPathSecurity));
    }
    const current = check();
    const document = isApproval ? current.approvals : current.bindings;
    if (
      document.error ||
      !document.value ||
      !metadata(document, isApproval ? 'approval' : 'binding')
    )
      fail('mcp_source_metadata_invalid');
    const old = bytes(target.path, options);
    if (old.text === null) fail('mcp_source_metadata_invalid');
    const text = applyEdits(
      old.text,
      modify(old.text, ['records', recordKey], value, {
        formattingOptions: {
          insertSpaces: true,
          tabSize: 2,
          eol: old.text.includes('\r\n') ? '\r\n' : '\n',
        },
      }),
    );
    if (Buffer.byteLength(text) > (options.maxBytes ?? 1048576)) fail('mcp_source_limit');
    json(text);
    temporary = join(dirname(target.path), `.${basename(target.path)}.${randomUUID()}.tmp`);
    if (process.platform === 'win32')
      defaultWindowsPathSecurity()!.writePrivateFile(temporary, Buffer.from(text, 'utf8'));
    else {
      const fd = openSync(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        writeFileSync(fd, text, 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    check(); // final original read-set/decision while every canonical lock remains held
    if (bytes(target.path, options).etag !== old.etag) fail('mcp_source_conflict');
    options.windowsPathSecurity?.secureFile(temporary);
    renameSync(temporary, target.path);
    published = true;
    temporary = undefined;
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(target.path), constants.O_RDONLY);
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    }
    const receipt = { etag: bytes(target.path, options).etag, recordKey };
    options.afterPublication?.(receipt);
    return freeze(receipt);
  } catch (error) {
    if (published) fail('mcp_source_publication_unknown');
    if (error instanceof ConfigurationError) throw error;
    if (error instanceof LockBusyError) fail('mcp_source_busy');
    throw new ConfigurationError('mcp_source_unavailable');
  } finally {
    if (temporary)
      try {
        unlinkSync(temporary);
      } catch {
        /* preserve original */
      }
    for (const lock of locks.reverse()) lock.release();
  }
}

function sourceEntryState(options: McpSourceOptions, expectedReadSet: McpSourceReadSet) {
  const state = readMcpSources(options);
  if (mcpCanonical(state.readSet) !== mcpCanonical(expectedReadSet)) fail('mcp_source_conflict');
  if ([state.user, state.workspace, state.approvals, state.bindings].some((v) => v?.error))
    fail('mcp_source_unavailable');
  for (const document of [state.user, state.workspace]) {
    if (document?.value?.mcpServers !== undefined && !record(document.value.mcpServers))
      fail('mcp_source_invalid');
  }
  return state;
}

function entryDeclaration(
  document: McpSourceDocument,
  name: string,
  raw: Json,
  variables: Readonly<Record<string, string>>,
): McpSourceEntryDeclaration {
  let transport: 'http' | 'stdio' | null = null;
  let reason: string | null = null;
  try {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)) fail('mcp_server_invalid');
    transport = normalize(raw, variables).type as 'http' | 'stdio';
  } catch (error) {
    reason = error instanceof ConfigurationError ? error.message : 'mcp_server_invalid';
  }
  return {
    serverId: fileServerId(name, document.identity.kind),
    name,
    source: document.identity,
    rawEntryDigest: hash({ version: 1, name, raw }),
    transport,
    enabled: record(raw) && raw.enabled !== false,
    reason,
  };
}

function sourceEntryPreview(
  state: ReturnType<typeof readMcpSources>,
  input: { scope: 'user' | 'workspace'; serverId: string },
  variables: Readonly<Record<string, string>>,
): McpSourceEntryPreview {
  if (!['user', 'workspace'].includes(input.scope)) fail('mcp_source_scope_invalid');
  const entry = state.entries.find((v) => v.server.id === input.serverId);
  if (!entry || entry.managedPlugin || entry.server.source.kind !== input.scope)
    fail('mcp_source_entry_conflict');
  const document = input.scope === 'workspace' ? state.workspace : state.user;
  if (!document) fail('mcp_source_scope_invalid');
  const originalName = originalEntryName(document, input.serverId);
  const target = {
    ...entryDeclaration(document, originalName, entry.raw, variables),
    name: entry.server.name,
    transport: entry.server.transport,
    reason: entry.server.reason,
  };
  const users = state.user.value?.mcpServers;
  const fallback =
    input.scope === 'workspace' && record(users) && Object.hasOwn(users, originalName)
      ? {
          ...entryDeclaration(state.user, originalName, users[originalName]!, variables),
          name: entry.server.name,
        }
      : null;
  return { target, fallback };
}

function originalEntryName(document: McpSourceDocument, serverId: string): string {
  const names = document.value?.mcpServers;
  const matches = record(names)
    ? Object.keys(names).filter((name) => fileServerId(name, document.identity.kind) === serverId)
    : [];
  if (matches.length !== 1) fail('mcp_source_entry_conflict');
  return matches[0]!;
}

/** Safe removal impact only. No raw entry, filesystem path, credential or connection access. */
export function readMcpSourceEntryPreview(
  options: McpSourceOptions,
  input: { scope: 'user' | 'workspace'; serverId: string; expectedReadSet: McpSourceReadSet },
): McpSourceEntryPreview {
  const state = sourceEntryState(options, input.expectedReadSet);
  return freeze(sourceEntryPreview(state, input, options.variables ?? {}));
}

/** One source declaration, with complete original Source CAS. Never modifies approval or vault. */
export function writeMcpSourceEntry(
  options: McpSourceOptions & {
    expectedReadSet: McpSourceReadSet;
    mutation: McpSourceEntryMutation;
    /** Trusted actual Action Execution ID; not a caller's declaration field. */
    operationId: string;
    /** Only the trusted user launch resolver may add a resolved command target. */
    allowResolvedCommandTarget?: boolean;
    validatePublication: () => void;
    afterPublication?: (receipt: McpSourceEntryReceipt) => void;
  },
): McpSourceEntryReceipt {
  options = {
    ...options,
    windowsPathSecurity: options.windowsPathSecurity ?? defaultWindowsPathSecurity(),
  };
  if (
    typeof options.operationId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(options.operationId)
  )
    fail('mcp_source_operation_invalid');
  const mutation = freeze(structuredClone(options.mutation));
  if (!record(mutation)) fail('mcp_source_mutation_invalid');
  if (!['user', 'workspace'].includes(mutation.scope)) fail('mcp_source_scope_invalid');
  const exact = (v: unknown, keys: string[]) => {
    if (!record(v) || Object.keys(v).length !== keys.length || !closed(v, keys))
      fail('mcp_source_mutation_invalid');
  };
  if (mutation.kind === 'add') {
    exact(mutation, ['kind', 'scope', 'name', 'entry']);
    if (
      typeof mutation.name !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(mutation.name) ||
      ['constructor', 'prototype'].includes(mutation.name)
    )
      fail('mcp_server_invalid');
    if (!record(mutation.entry)) fail('mcp_source_mutation_invalid');
    if (mutation.scope !== 'user' && userOnlyFields(mutation.entry))
      fail('mcp_user_configuration_required');
    try {
      validateMcpSourceEntry(mutation.entry, {
        allowResolvedCommandTarget:
          options.allowResolvedCommandTarget === true && mutation.scope === 'user',
      });
    } catch (error) {
      if (
        error instanceof ConfigurationError &&
        ['mcp_absolute_command_required', 'mcp_http_url_invalid'].includes(error.code)
      )
        fail('mcp_transport_unavailable');
      throw error;
    }
    try {
      normalize(mcpDocumentEntry(mutation.entry), {});
    } catch (error) {
      if (error instanceof ConfigurationError) throw error;
      fail('mcp_server_invalid');
    }
  } else if (mutation.kind === 'remove' || mutation.kind === 'enabled') {
    exact(mutation, [
      'kind',
      'scope',
      'serverId',
      'expectedRawEntryDigest',
      ...(mutation.kind === 'enabled' ? ['enabled'] : []),
    ]);
    if (
      !/^mcp-[a-f0-9]{64}$/.test(mutation.serverId) ||
      !digest.test(mutation.expectedRawEntryDigest) ||
      (mutation.kind === 'enabled' &&
        (mutation.scope !== 'user' || typeof mutation.enabled !== 'boolean'))
    )
      fail('mcp_source_mutation_invalid');
  } else fail('mcp_source_mutation_invalid');
  const original = sourceEntryState(options, options.expectedReadSet);
  const target = mutation.scope === 'user' ? original.user : original.workspace;
  if (!target) fail('mcp_source_scope_invalid');
  const added =
    mutation.kind === 'add'
      ? {
          ...mcpDocumentEntry(mutation.entry),
          _kiteSourceCreation: { version: 1, operationId: options.operationId },
        }
      : null;
  const preview = (state: ReturnType<typeof readMcpSources>): McpSourceEntryPreview => {
    const document = mutation.scope === 'user' ? state.user : state.workspace;
    if (!document) fail('mcp_source_scope_invalid');
    if (mutation.kind !== 'add') {
      const impact = sourceEntryPreview(state, mutation, options.variables ?? {});
      if (impact.target.rawEntryDigest !== mutation.expectedRawEntryDigest)
        fail('mcp_source_entry_conflict');
      return impact;
    }
    const entries = document.value?.mcpServers;
    if (record(entries) && Object.hasOwn(entries, mutation.name)) fail('mcp_source_entry_exists');
    return { target: entryDeclaration(document, mutation.name, added!, {}), fallback: null };
  };
  const originalPreview = preview(original);
  // Original JSONC key stays private; sanitized display labels are never used to locate a write.
  const editName =
    mutation.kind === 'add' ? mutation.name : originalEntryName(target, mutation.serverId);
  const paths = [
    ...new Set(
      [
        original.user.path,
        original.workspace?.path,
        'mode' in options.scope && options.scope.mode === 'user'
          ? undefined
          : original.approvals.path,
        original.bindings.path,
      ].filter((v): v is string => !!v),
    ),
  ].sort();
  const locks: ReturnType<typeof acquireFileLock>[] = [];
  let temporary: string | undefined;
  let published = false;
  try {
    for (const path of paths) {
      if (
        process.platform === 'win32' &&
        path === original.workspace?.path &&
        existsSync(dirname(path))
      )
        defaultWindowsPathSecurity()!.verifyScopeDirectory(dirname(path));
      else privateDirectory(dirname(path), options.windowsPathSecurity);
      if (realpathSync(dirname(path)) !== dirname(path)) fail('mcp_source_path_unsafe');
      locks.push(acquireFileLock(`${path}.lock`, 'exclusive', options.windowsPathSecurity));
    }
    const current = sourceEntryState(options, options.expectedReadSet);
    if (mcpCanonical(preview(current)) !== mcpCanonical(originalPreview))
      fail('mcp_source_conflict');
    const old = bytes(target.path, options, mutation.scope !== 'workspace');
    if (old.text === null || old.etag !== target.etag) fail('mcp_source_conflict');
    const text = applyEdits(
      old.text,
      modify(
        old.text,
        mutation.kind === 'enabled'
          ? ['mcpServers', editName, 'enabled']
          : ['mcpServers', editName],
        mutation.kind === 'add'
          ? added
          : mutation.kind === 'enabled'
            ? mutation.enabled
            : undefined,
        {}, // Minimal syntax edit: do not reformat unrelated declarations or their raw env.
      ),
    );
    if (Buffer.byteLength(text) > (options.maxBytes ?? 1048576)) fail('mcp_source_limit');
    json(text);
    temporary = join(dirname(target.path), `.${basename(target.path)}.${randomUUID()}.tmp`);
    if (process.platform === 'win32') {
      const native = defaultWindowsPathSecurity()!;
      if (mutation.scope === 'workspace')
        native.writeScopeFile(temporary, Buffer.from(text, 'utf8'));
      else native.writePrivateFile(temporary, Buffer.from(text, 'utf8'));
    } else {
      const fd = openSync(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        writeFileSync(fd, text, 'utf8');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    options.validatePublication();
    sourceEntryState(options, options.expectedReadSet);
    for (let i = 0; i < paths.length; i++)
      assertLiveLock(locks[i]!, `${paths[i]!}.lock`, 'exclusive');
    if (bytes(target.path, options, mutation.scope !== 'workspace').etag !== old.etag)
      fail('mcp_source_conflict');
    options.windowsPathSecurity?.secureFile(temporary);
    renameSync(temporary, target.path);
    published = true;
    temporary = undefined;
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(target.path), constants.O_RDONLY);
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    }
    const actual = bytes(target.path, options, mutation.scope !== 'workspace');
    const expectedEtag = createHash('sha256').update(text, 'utf8').digest('hex');
    if (actual.etag !== expectedEtag) fail('mcp_source_publication_unknown');
    const receipt: McpSourceEntryReceipt = freeze({
      ...originalPreview,
      operationId: options.operationId,
      kind: mutation.kind,
      oldEtag: old.etag,
      newEtag: actual.etag,
    });
    options.afterPublication?.(receipt);
    return receipt;
  } catch (error) {
    if (published) fail('mcp_source_publication_unknown');
    if (error instanceof ConfigurationError) throw error;
    if (error instanceof LockBusyError) fail('mcp_source_busy');
    return fail('mcp_source_unavailable');
  } finally {
    if (temporary)
      try {
        unlinkSync(temporary);
      } catch {
        /* preserve original failure */
      }
    let releaseFailed = false;
    for (const lock of locks.reverse())
      try {
        lock.release();
      } catch {
        releaseFailed = true;
      }
    // A release failure cannot turn a published declaration into a known zero-effect failure.
    // Before publication the original finite error remains authoritative.
    if (releaseFailed && published) fail('mcp_source_publication_unknown');
  }
}
