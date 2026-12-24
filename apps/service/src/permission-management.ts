import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import { windowsGuardStatus } from '@kite-ai/agent/jobs/shell';
import type { PermissionMode } from '@kite-ai/agent/permissions';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { HostMutationRecord, PermissionGrantPage } from '@kite-ai/agent/storage';
import { decisionSession, decisionStoreId } from './permission-observation';
import { inspectExecutionRoot } from './session-execution-root';

interface Identity {
  expectedStoreId: string;
  subjectId: string;
}
export interface ModeState {
  storeId: string;
  sessionId: string;
  scopeSessionId: string;
  mode: PermissionMode;
  revision: string;
  defaultMode: PermissionMode;
  defaultRevision: string;
}
export interface TrustState {
  storeId: string;
  workspaceId: string;
  status: 'trusted' | 'untrusted' | 'scope_changed';
  trusted: boolean;
  revision: string;
  canonicalIdentity: string;
  externalReadScopeDigest: string;
  readScopes: { kind: string; description: string }[];
}
export interface PermissionMutation {
  commandId: string;
  kind: 'permission.mode' | 'workspace.trust' | 'permission.grants.clear';
  state: HostMutationRecord['state'];
  receipt: Json;
}
export interface PermissionManagementPort {
  readDefaultMode?(input: Identity): Promise<{ mode: PermissionMode; revision: string }>;
  readGrants(
    input: Identity & { sessionId: string; afterSeq?: string; upperSeq?: string; limit?: number },
  ): Promise<PermissionGrantPage>;
  clearGrants(
    input: Identity & { sessionId: string; commandId: string; ifRevision: string },
  ): Promise<PermissionMutation>;
  readMode(
    input: Identity & { sessionId: string },
    observeGuard?: (available: boolean) => void,
  ): Promise<ModeState>;
  readDesktopSkillScope?(
    input: Identity & { workspaceId: string },
  ): Promise<Pick<TrustState, 'revision' | 'canonicalIdentity' | 'externalReadScopeDigest'>>;
  readTrust(input: Identity & { workspaceId: string; workspaceOnly?: true }): Promise<TrustState>;
  setMode(
    input: Identity & {
      commandId: string;
      sessionId: string;
      mode: PermissionMode;
      ifRevision: string;
      makeDefault: boolean;
      ifDefaultRevision: string;
    },
  ): Promise<PermissionMutation>;
  setTrust(
    input: Identity & {
      commandId: string;
      workspaceId: string;
      canonicalIdentity: string;
      externalReadScopeDigest: string;
      workspaceOnly?: true;
      trusted: boolean;
      ifRevision: string;
    },
  ): Promise<PermissionMutation>;
  getMutation(input: Identity & { commandId: string }): Promise<PermissionMutation | null>;
}
// Only explicit project additions initialize trust. Never overwrite a later user decision.
export async function initializeProjectTrust(
  controls: PermissionManagementPort,
  input: Identity & { workspaceId: string; commandId: string },
) {
  const current = await controls.readTrust({ ...input, workspaceOnly: true });
  if (current.status !== 'untrusted' || current.revision !== '0') return;
  try {
    const result = await controls.setTrust({
      ...input,
      trusted: true,
      workspaceOnly: true,
      ifRevision: current.revision,
      canonicalIdentity: current.canonicalIdentity,
      externalReadScopeDigest: current.externalReadScopeDigest,
    });
    if (result.state !== 'applied') throw new AgentError('workspace_access_unavailable');
  } catch (error) {
    // A concurrent first add can win the revision-zero CAS. Never replay the grant.
    if (!(error instanceof AgentError) || error.code !== 'host_control_conflict') throw error;
    const latest = await controls.readTrust({ ...input, workspaceOnly: true });
    if (!latest.trusted || latest.canonicalIdentity !== current.canonicalIdentity) throw error;
  }
}

const modes = new Set<PermissionMode>(['accept_edits', 'auto', 'full']);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value)
          .sort()
          .map(
            (key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
          )
          .join(',')}}`
      : (JSON.stringify(value) ?? 'null');
function object(value: Json): Record<string, Json> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AgentError('permission_control_invalid');
  return value;
}
function mode(value: Json | undefined): PermissionMode {
  if (typeof value !== 'string' || !modes.has(value as PermissionMode))
    throw new AgentError('permission_control_invalid');
  return value as PermissionMode;
}
function revision(value: string) {
  if (!/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new AgentError('invalid_permission_revision');
}
function mutation(record: HostMutationRecord): PermissionMutation {
  if (
    record.kind !== 'permission.mode' &&
    record.kind !== 'workspace.trust' &&
    record.kind !== 'permission.grants.clear'
  )
    throw new AgentError('permission_mutation_kind_mismatch');
  return { commandId: record.id, kind: record.kind, state: record.state, receipt: record.receipt };
}

/** Host-selected scope only. No configuration text can provide path identities or grants. */
export function effectiveMode(
  mode: PermissionMode,
  guard: Awaited<ReturnType<typeof windowsGuardStatus>>,
): PermissionMode {
  return mode === 'auto' && guard !== 'ready' ? 'accept_edits' : mode;
}
export function createPermissionManagement(options: {
  runtime?: AgentRuntime;
  profile: ProfileSelection;
  writable?: boolean;
  /** Keep root mode user-controlled when a trusted host owns trust and grants. */
  allowModeChanges?: boolean;
  clearSiteGrants?: (storeId: string, sessionId: string) => Promise<void>;
}): PermissionManagementPort {
  options = { ...options, profile: Object.freeze({ ...options.profile }) };
  async function runtime(input: Identity) {
    if (!options.runtime) throw new AgentError('store_unavailable');
    if ((await decisionStoreId(options.runtime)) !== input.expectedStoreId)
      throw new AgentError('store_mismatch');
    if (!input.subjectId || input.subjectId.length > 256) throw new AgentError('invalid_subject');
    return options.runtime;
  }
  async function session(input: Identity & { sessionId: string }) {
    const host = await runtime(input),
      selected = await decisionSession(host, input.sessionId);
    if (!selected || selected.deletedAt !== null) throw new AgentError('session_not_found');
    return { host, session: selected };
  }
  async function scopes(input: Identity & { workspaceId: string; workspaceOnly?: boolean }) {
    const host = await runtime(input),
      workspace = await host.getWorkspace(input.workspaceId);
    if (!workspace) throw new AgentError('workspace_missing');
    try {
      const { root, identity } = await inspectExecutionRoot(workspace.rootUri);
      // The active workspace ID permanently names one registered path. Do not
      // let an ancestor symlink redirect that registration to another project.
      if (resolve(fileURLToPath(workspace.rootUri)) !== root)
        throw new AgentError('workspace_identity_unavailable');
      // This snapshot guards a pending write and live tool dispatch only.
      const canonicalIdentity = sha(canonical({ path: root, ...identity }));
      const readScopes = [
        { kind: 'workspace', description: '当前工作区内的文件、项目指令与 Skill 资料' },
      ];
      const external: { kind: string; [key: string]: unknown }[] = [];
      if (!input.workspaceOnly) {
        const skillPath = join(options.profile.profilePath, 'skills');
        try {
          const entry = await lstat(skillPath, { bigint: true });
          if (entry.isDirectory() && !entry.isSymbolicLink()) {
            const path = await realpath(skillPath);
            const identity = await lstat(path, { bigint: true });
            external.push({
              kind: 'profile_skills',
              path,
              dev: String(identity.dev),
              ino: String(identity.ino),
            });
            readScopes.push({
              kind: 'profile_skills',
              description: '当前 profile 的宿主限定 Skill 根目录资料',
            });
          }
        } catch {
          // An unreadable optional root grants no access and cannot invalidate the project.
        }
      }
      return {
        host,
        canonicalIdentity,
        externalReadScopeDigest: sha(canonical(external)),
        scopeHashes: external.map((entry) => sha(canonical(entry))),
        readScopes,
      };
    } catch {
      throw new AgentError('workspace_identity_unavailable');
    }
  }
  async function write(
    input: Identity & { commandId: string },
    kind: PermissionMutation['kind'],
    scope: string,
    safeRequest: Json,
    check?: () => Promise<void>,
  ) {
    const host = await runtime(input);
    if (
      options.writable === false &&
      !(kind === 'permission.mode' && options.allowModeChanges === true)
    )
      throw new AgentError('permission_authority_external');
    const requestDigest = sha(canonical({ kind, scope, safeRequest }));
    const accepted = await host.beginHostMutation({
      ...input,
      kind,
      scope,
      requestDigest,
      safeRequest,
    });
    if (!accepted.created) {
      if (accepted.record.state === 'pending') throw new AgentError('mutation_incomplete');
      return mutation(accepted.record);
    }
    try {
      await check?.();
    } catch (error) {
      const code = error instanceof AgentError ? error.code : 'permission_control_unavailable';
      await host.finishHostMutation({
        ...input,
        requestDigest,
        state: 'failed',
        receipt: { status: 'failed', code },
      });
      throw error instanceof AgentError ? error : new AgentError(code);
    }
    try {
      return mutation(
        await host.finishHostMutation({
          ...input,
          requestDigest,
          state: 'applied',
          receipt: { status: 'applied' },
        }),
      );
    } catch (error) {
      if (
        !(error instanceof AgentError) ||
        ![
          'host_control_conflict',
          'host_control_scope_denied',
          'group_root_required',
          'session_deleted',
          'workspace_missing',
          'invalid_host_mutation',
        ].includes(error.code)
      )
        throw new AgentError('mutation_outcome_unknown');
      const code = error.code;
      // A known failed SQL CAS is durable failed; transport uncertainty is never called failed.
      await host.finishHostMutation({
        ...input,
        requestDigest,
        state: 'failed',
        receipt: { status: 'failed', code },
      });
      throw error instanceof AgentError ? error : new AgentError(code);
    }
  }
  async function workspaceControl(input: Identity & { workspaceId: string }) {
    const actual = await scopes(input);
    const control = await actual.host.readHostControl({
      expectedStoreId: input.expectedStoreId,
      subjectId: input.subjectId,
      kind: 'workspace.trust',
      scope: `workspace:${input.workspaceId}`,
    });
    const saved = control.record ? object(control.record.safeRequest) : null;
    return { actual, control, saved };
  }
  return {
    async readGrants(input) {
      const host = await runtime(input);
      return host.listPermissionGrants(input);
    },
    async clearGrants(input) {
      if (options.writable === false) throw new AgentError('permission_management_readonly');
      revision(input.ifRevision);
      const host = await runtime(input);
      const receipt = await host.clearPermissionGrants(input);
      await options.clearSiteGrants?.(input.expectedStoreId, input.sessionId);
      return mutation(receipt);
    },
    async readDefaultMode(input) {
      const host = await runtime(input);
      const defaults = await host.readHostControl({
        ...input,
        kind: 'permission.mode',
        scope: 'user',
      });
      return {
        mode: effectiveMode(
          defaults.record ? mode(object(defaults.record.safeRequest).mode) : 'auto',
          await windowsGuardStatus(),
        ),
        revision: defaults.revision,
      };
    },
    async readMode(input, observeGuard) {
      const { host, session: selected } = await session(input);
      const readModeAt = (scope: string) =>
        host.readHostControl({
          expectedStoreId: input.expectedStoreId,
          subjectId: input.subjectId,
          kind: 'permission.mode',
          scope,
        });
      const [local, global] = await Promise.allSettled([
        readModeAt('session:' + selected.rootSessionId),
        readModeAt('user'),
      ]);
      if (local.status === 'rejected') throw local.reason;
      if (global.status === 'rejected') throw global.reason;
      const inherited = local.value,
        defaults = global.value;
      const guard = await windowsGuardStatus();
      observeGuard?.(guard === 'ready');
      const defaultMode = effectiveMode(
        defaults.record ? mode(object(defaults.record.safeRequest).mode) : 'auto',
        guard,
      );
      return {
        storeId: input.expectedStoreId,
        sessionId: input.sessionId,
        scopeSessionId: selected.rootSessionId,
        mode: effectiveMode(
          inherited.record ? mode(object(inherited.record.safeRequest).mode) : defaultMode,
          guard,
        ),
        revision: inherited.revision,
        defaultMode,
        defaultRevision: defaults.revision,
      };
    },
    async readDesktopSkillScope(input) {
      const { actual, control, saved } = await workspaceControl(input);
      // Registration permits metadata discovery without granting execution rights.
      if ((options.writable === false && !saved) || (saved && saved.trusted !== true))
        throw new AgentError('workspace_untrusted');
      return {
        revision: control.revision,
        canonicalIdentity: actual.canonicalIdentity,
        externalReadScopeDigest: actual.externalReadScopeDigest,
      };
    },
    async readTrust(input) {
      const { actual, control, saved } = await workspaceControl(input);
      // A saved grant belongs to the Store, subject and active project. A new
      // mount or a new ordinary directory at the same path keeps that grant.
      const trusted = saved?.trusted === true;
      return {
        storeId: input.expectedStoreId,
        workspaceId: input.workspaceId,
        status: trusted ? 'trusted' : 'untrusted',
        trusted,
        revision: control.revision,
        canonicalIdentity: actual.canonicalIdentity,
        externalReadScopeDigest: actual.externalReadScopeDigest,
        readScopes: actual.readScopes.map((scope, index) => {
          if (!index || !trusted) return scope;
          const hash = actual.scopeHashes[index - 1]!;
          if (Array.isArray(saved.scopeHashes) && saved.scopeHashes.includes(hash)) return scope;
          return {
            kind: scope.kind + '_pending',
            description: '待单独确认 · ' + scope.description,
          };
        }),
      };
    },
    async setMode(input) {
      revision(input.ifRevision);
      revision(input.ifDefaultRevision);
      if (!modes.has(input.mode) || typeof input.makeDefault !== 'boolean')
        throw new AgentError('invalid_permission_request');
      const { session: selected } = await session(input);
      if (selected.id !== selected.rootSessionId) throw new AgentError('group_root_required');
      return write(
        input,
        'permission.mode',
        `session:${input.sessionId}`,
        {
          scope: 'session',
          sessionId: input.sessionId,
          mode: input.mode,
          ifRevision: input.ifRevision,
          makeDefault: input.makeDefault,
          ifDefaultRevision: input.ifDefaultRevision,
        },
        async () => {
          if (input.mode === 'auto' && (await windowsGuardStatus()) !== 'ready')
            throw new AgentError('windows_sandbox_required');
        },
      );
    },
    async setTrust(input) {
      revision(input.ifRevision);
      if (
        typeof input.trusted !== 'boolean' ||
        !/^[a-f0-9]{64}$/.test(input.canonicalIdentity) ||
        !/^[a-f0-9]{64}$/.test(input.externalReadScopeDigest)
      )
        throw new AgentError('invalid_permission_request');
      // Replay must use the original private evidence even after a directory changes.
      const prior = await (await runtime(input)).getHostMutation(input);
      const observed =
        !prior && input.trusted && !input.workspaceOnly ? await scopes(input) : undefined;
      const scopeHashes = prior
        ? object(prior.safeRequest).scopeHashes!
        : observed?.externalReadScopeDigest === input.externalReadScopeDigest
          ? observed.scopeHashes
          : [];
      return write(
        input,
        'workspace.trust',
        `workspace:${input.workspaceId}`,
        {
          scope: 'workspace',
          workspaceId: input.workspaceId,
          canonicalIdentity: input.canonicalIdentity,
          externalReadScopeDigest: input.workspaceOnly
            ? sha(canonical([]))
            : input.externalReadScopeDigest,
          ...(input.workspaceOnly ? { workspaceOnly: true } : {}),
          scopeHashes,
          trusted: input.trusted,
          ifRevision: input.ifRevision,
        },
        async () => {
          const actual = await scopes(input);
          if (
            actual.canonicalIdentity !== input.canonicalIdentity ||
            (!input.workspaceOnly &&
              actual.externalReadScopeDigest !== input.externalReadScopeDigest)
          )
            throw new AgentError('workspace_scope_changed');
        },
      );
    },
    async getMutation(input) {
      const host = await runtime(input),
        record = await host.getHostMutation(input);
      return !record ||
        (record.kind !== 'permission.mode' &&
          record.kind !== 'workspace.trust' &&
          record.kind !== 'permission.grants.clear')
        ? null
        : mutation(record);
    },
  };
}
