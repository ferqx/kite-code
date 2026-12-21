import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import { z } from 'zod';
import type { AgentPluginStdio } from './agent-plugin-package';
import { type McpEnvironmentReader, resolveMcpLaunchEntry } from './mcp-launch-configuration';
import {
  installRegistryPython,
  verifyInstalledRegistryPython,
} from './registry-python-installation';
import { registryPythonRelease } from './registry-python-release';

export const registryPythonPath = '/internal/desktop/registry-python';
const opaqueId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/u);
const sha = z.string().regex(/^[a-f0-9]{64}$/u);
const scope = {
  expectedStoreId: opaqueId,
  workspaceId: opaqueId,
  sessionId: opaqueId,
  pluginId: z.string().regex(/^plugin-[a-f0-9]{64}$/u),
  serverId: z.string().regex(/^mcp-[a-f0-9]{64}$/u),
};
export const registryPythonRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...scope, operation: z.literal('status') }),
  z.strictObject({ ...scope, operation: z.literal('prepare'), observation: sha }),
  z.strictObject({
    ...scope,
    operation: z.literal('cancel'),
    observation: sha,
    attemptId: z.uuid(),
  }),
]);
export type RegistryPythonRequest = z.infer<typeof registryPythonRequestSchema>;

const releaseView = z.strictObject({ version: z.string(), origin: z.string(), sha256: sha });
const populated = { release: releaseView, error: z.string().optional() };
const pythonViewSchema = z.union([
  z.strictObject({ status: z.literal('unavailable'), error: z.string().optional() }),
  z.strictObject({
    ...populated,
    status: z.enum(['missing', 'ready', 'failed', 'cancelled']),
    attemptId: z.uuid().optional(),
  }),
  z.strictObject({
    ...populated,
    status: z.enum(['preparing', 'outcome_unknown']),
    attemptId: z.uuid(),
  }),
]);
export const registryPythonResponseSchema = z.strictObject({
  python: pythonViewSchema.optional(),
  observation: sha,
});
export type RegistryPythonResponse = z.infer<typeof registryPythonResponseSchema>;
export const registryPythonErrors: readonly string[] = [
  'store_identity_mismatch',
  'service_draining',
  'mcp_registry_python_unavailable',
  'mcp_registry_python_scope_changed',
  'mcp_registry_python_busy',
  'mcp_registry_python_outcome_unknown',
];
export type RegistryPythonPort = (
  input: RegistryPythonRequest,
  signal: AbortSignal,
) => Promise<RegistryPythonResponse>;

export interface RegistryLauncherAssets {
  node: {
    executable: string;
    npxCli: string;
    npmCli?: string;
    identity: string;
    prepare?(signal: AbortSignal): Promise<void>;
    release?(): void;
  };
  uv: { uvx: string; executable?: string; identity: string };
}
type PreparationScope = {
  expectedStoreId: string;
  workspaceId: string;
  sessionId: string;
  pluginId: string;
  serverId: string;
  pluginRevision: string;
};
type Attempt = {
  owner: string;
  id: string;
  state: 'preparing' | 'failed' | 'cancelled' | 'outcome_unknown';
  error?: string;
  cancel: AbortController;
  task?: Promise<void>;
};
const knownErrors = new Set([
  'mcp_registry_python_download_failed',
  'mcp_registry_python_verification_failed',
  'mcp_registry_python_scope_changed',
]);

export function createRegistryRuntime(
  profilePath: string,
  assets: RegistryLauncherAssets,
  environment?: McpEnvironmentReader,
  options: { fetch?: typeof fetch; applicationLauncher?: string } = {},
) {
  const release = registryPythonRelease();
  const root = join(profilePath, 'registry-runtime');
  const stagingRoot = join(root, 'apps');
  const installed = release ? join(root, `python-${release.archive}`) : undefined;
  const observationKey = randomBytes(32);
  const active = new Map<string, Attempt>();
  let pending: Attempt | undefined;
  let verified = false;
  let damaged = false;
  let closed = false;

  function managedPython() {
    if (!release || !installed) return;
    const executable = join(installed, release.executable);
    try {
      const entry = lstatSync(executable, { throwIfNoEntry: false });
      if (
        entry?.isFile() &&
        entry.nlink === 1 &&
        !relative(executable, realpathSync.native(executable))
      )
        return { executable, identity: release.archive, managed: true };
    } catch {
      // Invalid local material must pass the full verification before it can launch.
    }
    return undefined;
  }

  function systemPython() {
    for (const command of ['python3.13', 'python3.14', 'python3', 'python']) {
      try {
        const found = resolveMcpLaunchEntry({ type: 'stdio', command }, environment);
        if (found.type !== 'stdio') continue;
        // Registry-managed Python discovery explicitly identifies the real
        // host interpreter, unlike user-configured STDIO invocation paths.
        const executable = found.commandTarget ?? found.command;
        if (/[\\/]Microsoft[\\/]WindowsApps[\\/]|^\/usr\/bin\/python3?$/iu.test(executable))
          continue;
        const info = lstatSync(executable);
        if (info.isFile())
          return {
            executable,
            identity: createHash('sha256')
              .update(JSON.stringify([executable, info.dev, info.ino, info.size, info.mtimeMs]))
              .digest('hex'),
            managed: false,
          };
      } catch {
        // Missing candidate. Leave publisher input and program discovery independent.
      }
    }
    return undefined;
  }

  function launcher(name: 'npx' | 'uvx', data: string) {
    // Keep shared immutable runtimes and isolated dependency slots close to the Profile root.
    // Native Windows DLL loading still has path limits even when JS file operations can open the file.
    const cacheSlot = createHash('sha256').update(data).digest('hex').slice(0, 16);
    if (name === 'npx') {
      const user = join(data, 'npm-user.config');
      const global = join(data, 'npm-global.config');
      return {
        command: assets.node.executable,
        args: [
          assets.node.npxCli,
          `--cache=${join(root, 'npm', cacheSlot)}`,
          `--userconfig=${user}`,
          `--globalconfig=${global}`,
        ],
        identity: assets.node.identity,
        async verify(signal: AbortSignal) {
          await assets.node.prepare?.(signal);
          for (const path of [user, global]) {
            const file = lstatSync(path, { throwIfNoEntry: false });
            if (
              file &&
              (!file.isFile() ||
                file.nlink !== 1 ||
                file.size !== 0 ||
                relative(path, realpathSync.native(path)))
            )
              throw new AgentError('plugin_mcp_stdio_preparation_failed');
          }
        },
      };
    }
    const python = (!damaged && managedPython()) || systemPython();
    if (!python) return;
    return {
      command: assets.uv.uvx,
      args: ['--python', python.executable, '--cache-dir', join(root, 'uv', cacheSlot)],
      env: { PYTHONDONTWRITEBYTECODE: '1' },
      identity: `${assets.uv.identity}:${python.identity}`,
      ...(python.managed && installed && release
        ? {
            async verify(signal: AbortSignal) {
              try {
                await verifyInstalledRegistryPython(installed, release, signal);
                verified = true;
              } catch (error) {
                signal.throwIfAborted();
                verified = false;
                damaged = true;
                throw error;
              }
            },
          }
        : {}),
    };
  }

  function applicationLauncher(
    stdio: AgentPluginStdio,
    data: string,
    environmentNames: readonly string[],
  ) {
    const helper = options.applicationLauncher;
    if (!helper || (stdio.command !== 'npx' && stdio.command !== 'uvx')) return;
    const npm = stdio.command === 'npx';
    const base = launcher(stdio.command, data);
    if (!base || (npm ? !assets.node.npmCli : !assets.uv.executable)) return;
    const reference = stdio.args[npm ? 4 : 5];
    const split = npm ? reference?.lastIndexOf('@') : reference?.indexOf('==');
    const index = npm ? stdio.args[2]?.slice('--registry='.length) : stdio.args[3];
    if (!reference || split === undefined || split < 1 || !index) return;
    const cacheSlot = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const spec = {
      kind: npm ? 'npm' : 'pypi',
      name: reference.slice(0, split),
      version: reference.slice(split + (npm ? 1 : 2)),
      stagingRoot,
      index,
      cache: join(root, npm ? 'npm' : 'uv', cacheSlot),
      environmentNames,
      ...(npm
        ? { npmCli: assets.node.npmCli }
        : { uv: assets.uv.executable, python: base.args[1] }),
    };
    return {
      command: assets.node.executable,
      args: [helper, JSON.stringify(spec), ...stdio.args.slice(npm ? 5 : 8)],
      identity: `${assets.node.identity}:${base.identity}:application`,
      async verify(signal: AbortSignal) {
        await base.verify?.(signal);
        signal.throwIfAborted();
        for (const folder of [root, stagingRoot]) {
          if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 });
          if (!lstatSync(folder).isDirectory() || relative(folder, realpathSync.native(folder)))
            throw new AgentError('plugin_mcp_stdio_preparation_failed');
        }
      },
    };
  }

  function ownApplicationStage() {
    function owned(path: string) {
      const stat = lstatSync(path, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, realpathSync.native(path)))
        throw new AgentError('plugin_mcp_stdio_preparation_failed');
      return `${stat.dev}:${stat.ino}`;
    }
    const rootIdentity = owned(stagingRoot);
    const directory = mkdtempSync(join(stagingRoot, 'install-'));
    const identity = owned(directory);
    return {
      name: basename(directory),
      reclaim() {
        if (owned(stagingRoot) !== rootIdentity || owned(directory) !== identity)
          throw new AgentError('plugin_mcp_stdio_preparation_failed');
        rmSync(directory, { recursive: true, maxRetries: 3, retryDelay: 100 });
      },
    };
  }

  function view(owner: string): RegistryPythonResponse {
    const attempt = active.get(owner);
    let python: RegistryPythonResponse['python'];
    if (!release) {
      if (!systemPython())
        python = { status: 'unavailable', error: 'mcp_registry_python_unavailable' };
    } else {
      const details = { version: release.version, origin: release.origin, sha256: release.archive };
      if (verified && managedPython() && attempt?.state !== 'preparing')
        python = { status: 'ready', release: details };
      else if (attempt) {
        python = {
          status: attempt.state,
          release: details,
          attemptId: attempt.id,
          ...(attempt.error ? { error: attempt.error } : {}),
        };
      } else if (damaged) {
        python = {
          status: 'failed',
          release: details,
          error: 'mcp_registry_python_verification_failed',
        };
      } else if (!systemPython()) python = { status: 'missing', release: details };
    }
    const observation = createHmac('sha256', observationKey)
      .update(JSON.stringify([owner, python ?? null]))
      .digest('hex');
    return { ...(python ? { python } : {}), observation };
  }

  return {
    launcher,
    applicationLauncher,
    ownApplicationStage,
    async manage(
      input: RegistryPythonRequest,
      scope: PreparationScope,
      signal: AbortSignal,
      assertCurrent: () => Promise<void>,
    ): Promise<RegistryPythonResponse> {
      const owner = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
      await assertCurrent();
      signal.throwIfAborted();
      if (!pending && release && installed) {
        if (!managedPython()) {
          verified = false;
          damaged = !!lstatSync(installed, { throwIfNoEntry: false });
        } else if (!verified) {
          try {
            await verifyInstalledRegistryPython(installed, release, signal);
            await assertCurrent();
            verified = true;
            damaged = false;
          } catch {
            signal.throwIfAborted();
            await assertCurrent();
            damaged = true;
          }
        }
      }
      const original = view(owner);
      if (input.operation === 'status') return original;
      if (closed) throw new AgentError('service_draining');
      if (original.observation !== input.observation)
        throw new AgentError('mcp_registry_python_scope_changed');
      if (input.operation === 'cancel') {
        if (pending?.owner !== owner || pending.id !== input.attemptId)
          throw new AgentError('mcp_registry_python_scope_changed');
        pending.cancel.abort();
        return view(owner);
      }
      if (!release || !installed) throw new AgentError('mcp_registry_python_unavailable');
      if (pending) throw new AgentError('mcp_registry_python_busy');
      if (!original.python || original.python.status === 'ready') return original;
      const attempt: Attempt = {
        owner,
        id: randomUUID(),
        state: 'preparing',
        cancel: new AbortController(),
      };
      pending = attempt;
      active.delete(owner);
      if (active.size >= 64) active.delete(active.keys().next().value!);
      active.set(owner, attempt);
      const deadline = AbortSignal.any([attempt.cancel.signal, AbortSignal.timeout(180000)]);
      attempt.task = installRegistryPython(
        root,
        installed,
        release,
        deadline,
        assertCurrent,
        options.fetch,
      )
        .then(
          () => {
            verified = true;
            damaged = false;
            active.delete(owner);
          },
          (error: unknown) => {
            const code = error instanceof Error ? error.message : '';
            if (code === 'mcp_registry_python_outcome_unknown' || (!damaged && managedPython())) {
              attempt.state = 'outcome_unknown';
              return;
            }
            attempt.state = attempt.cancel.signal.aborted ? 'cancelled' : 'failed';
            if (attempt.state === 'failed')
              attempt.error = knownErrors.has(code) ? code : 'mcp_registry_python_prepare_failed';
          },
        )
        .finally(() => {
          if (pending === attempt) pending = undefined;
        });
      return view(owner);
    },
    async close() {
      closed = true;
      pending?.cancel.abort();
      await pending?.task;
    },
    releasePreparedAssets() {
      assets.node.release?.();
    },
  };
}
export type RegistryRuntime = ReturnType<typeof createRegistryRuntime>;
