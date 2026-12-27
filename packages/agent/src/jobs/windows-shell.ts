import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { release } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import type { HostShellExecutionScopeResolver } from '../execution-runtime/sandbox';
import { bindWindowsListeners } from '../execution-runtime/windows-listeners';
import type {
  JobContext,
  JobDefinition,
  JobEvent,
  JobHandle,
  Json,
  StopConfirmation,
  ToolResult,
} from '../extensions';
import { JobStartError } from '../extensions';
import { dlopen, ptr } from '../platform/native-ffi';
import {
  startWindowsOwnedChild,
  type WindowsOwnedChild,
  WindowsOwnedChildStartError,
} from '../platform/process/windows-owned-child';
import { defaultWindowsPathExt, windowsEnvironmentPath } from '../platform/runtime';
import { defaultWindowsPathSecurity, privateDirectory } from '../platform/windows-path-security';
import type { DesktopShellPreference } from '../storage/types';
import {
  launchIdentity,
  launchIdentityAsync,
  mapAssetVerification,
  removeRuntimeTempAsync,
  verifyLaunchIdentitiesAsync,
} from './launch-identity';
import { type BundledOfficeCliInvocation, windowsBundledOfficeLaunch } from './officecli-runtime';
import { prepareShellOutputCollection, type ShellOutputCollection } from './output-collection';
import { usePrivateCaches } from './private-caches';
import { bundledRipgrepPath, verifyRipgrepDigest } from './ripgrep';
import type { TrustedWorkerLaunch } from './shell';
import { verifyWindowsBaseline } from './windows-baseline';
import { windowsCommandLookup } from './windows-command-lookup';
import {
  captureInstalledWindowsGitBashRuntime,
  captureWindowsGitBashRuntime,
  discoverInstalledWindowsGitBash,
  discoverWindowsPowerShellGit,
  type InstalledWindowsGitBashRuntime,
  isInstalledWindowsGitBashRuntimeForShell,
  matchesStagedGitBash,
  WindowsGitBashUnavailable,
  windowsGitProgram,
} from './windows-git-bash';
import {
  discoverPreferredWindowsPowerShell,
  type WindowsPowerShell,
  windowsSystemDirectory,
} from './windows-powershell';
import {
  enableWindowsShellDiagnosticPublisher,
  parseNativeShellPreparation,
  windowsShellDiagnostic,
} from './windows-shell-diagnostics';

export function runnerStamp(executable: string) {
  const stat = lstatSync(executable, { bigint: true });
  return [stat.dev, stat.ino, stat.ctimeNs, stat.size, stat.mtimeNs].join(':');
}

const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const protocol = 7;
const maximumFrame = 16 * 1024 * 1024;
const cleanupDiagnosticPrefix = 'kite-windows-runner[cleanup]: ';
const cleanupDiagnosticLimit = 4096;
const lookupOutputLimit = 4096;
const cleanupHresultKeys = [
  'exitCodeQuery',
  'initialJobQuery',
  'terminateJob',
  'lastJobQuery',
  'stdinReadClose',
  'stdinWriteClose',
  'stdoutWriteClose',
  'stderrWriteClose',
  'stdoutRead',
  'stderrRead',
  'stdoutReadClose',
  'stderrReadClose',
  'jobClose',
] as const;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const nullableInteger = (value: unknown, min: number, max: number) =>
  value === null ||
  (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max);

function validPipeDiagnostic(value: unknown): boolean {
  const pipe = record(value);
  return (
    !!pipe &&
    Object.keys(pipe).length === 2 &&
    ['eof', 'read_failed', 'forward_failed', 'timed_out', 'panicked'].includes(
      pipe.state as string,
    ) &&
    (pipe.state === 'timed_out'
      ? pipe.handleClosed === null
      : typeof pipe.handleClosed === 'boolean')
  );
}

/** Retain only a bounded observation on the original runner's private stderr. */
async function readNativeCleanup(
  stream: AsyncIterable<Uint8Array>,
  diagnostic?: ReturnType<typeof windowsShellDiagnostic>,
): Promise<Json | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size <= cleanupDiagnosticLimit) chunks.push(Buffer.from(chunk));
  }
  if (size > cleanupDiagnosticLimit) return;
  const lines = Buffer.concat(chunks).toString('utf8').split(/\r?\n/u);
  diagnostic?.setNativePreparation(parseNativeShellPreparation(lines));
  const matches = lines.filter((line) => line.startsWith(cleanupDiagnosticPrefix));
  if (matches.length !== 1) return;
  try {
    const value = record(JSON.parse(matches[0]!.slice(cleanupDiagnosticPrefix.length)));
    const hresults = record(value?.hresults);
    if (
      !value ||
      Object.keys(value).length !== 9 ||
      !['process_exited', 'timed_out', 'cancelled'].includes(value.waitReason as string) ||
      ![value.rootExitCode, value.activeBefore, value.activeAfter].every((number) =>
        nullableInteger(number, 0, 0xffffffff),
      ) ||
      !validPipeDiagnostic(value.stdout) ||
      !validPipeDiagnostic(value.stderr) ||
      typeof value.jobHandleClosed !== 'boolean' ||
      typeof value.aclCleanupConfirmed !== 'boolean' ||
      !hresults ||
      Object.keys(hresults).length !== cleanupHresultKeys.length ||
      !cleanupHresultKeys.every((key) => nullableInteger(hresults[key], -0x80000000, 0x7fffffff))
    )
      return;
    return value as Json;
  } catch {
    return;
  }
}

const capabilitySid = () =>
  `S-1-5-21-${Array.from({ length: 4 }, () => randomBytes(4).readUInt32LE()).join('-')}`;
const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.entries(value)
          // Rust string ordering compares UTF-8 bytes, including supplementary characters.
          .sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
          .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
          .join(',')}}`
      : JSON.stringify(value);

export type WindowsShellBackend =
  | { kind?: 'bash'; fullShellExecutable: string; bashVersion?: string }
  | {
      kind: 'native-git-bash';
      fullShellExecutable: string;
      bashVersion?: string;
    }
  | {
      kind: 'powershell';
      powerShell: WindowsPowerShell;
      gitExecutable?: string;
      fullShellExecutable?: never;
    };

// Program evidence and ordinary execution must see the same search order.
export function windowsShellSearchPath(
  inherited: string | undefined,
  ripgrep: string | undefined,
  runtime: { powerShell: WindowsPowerShell } | { bash: string; git: string },
) {
  return [
    ...(ripgrep ? [dirname(ripgrep)] : []),
    ...('powerShell' in runtime
      ? [
          ...(runtime.powerShell.installation ? [runtime.powerShell.installation.root] : []),
          runtime.powerShell.systemDirectory,
        ]
      : [dirname(runtime.bash), dirname(runtime.git)]),
    ...(inherited ? [inherited] : []),
  ].join(';');
}

// The supervisor owns a separate environment from the command in its request.
// Keep the Win32 profile and proxy inputs used by build_network_authorized_env_block.
function runnerEnvironment(stateRoot: string) {
  const system = windowsSystemDirectory();
  const env: Record<string, string> = {
    SystemRoot: dirname(system),
    windir: dirname(system),
    SystemDrive: system.slice(0, 2),
    PATH: system,
    ComSpec: join(system, 'cmd.exe'),
    KITE_WINDOWS_RESTRICTED_TOKEN_STATE_DIR: stateRoot,
  };
  const allowed = new Set([
    'TEMP',
    'TMP',
    'APPDATA',
    'LOCALAPPDATA',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'USERNAME',
    'USERDOMAIN',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'KITE_WINDOWS_RUNNER_DEBUG',
  ]);
  for (const [key, value] of Object.entries(process.env)) {
    const name = key.toUpperCase();
    if (value !== undefined && allowed.has(name)) env[name] = value;
  }
  return env;
}

/** Installed assets only. Source callers must explicitly select their built fixture. */
export async function windowsShellAssets(
  stateRoot: string,
  preference: DesktopShellPreference = 'git-bash',
  searchPath?: string,
): Promise<{
  runner: string;
  shell: string;
  windows: WindowsShellBackend & { stateRoot: string };
}> {
  const runner = runnerAsset('shell');
  const powerShellAssets = async (gitExecutable?: string) => {
    const powerShell = await discoverPreferredWindowsPowerShell();
    if (gitExecutable) {
      try {
        gitExecutable = windowsGitProgram(gitExecutable);
      } catch {
        // Optional Git integration must not prevent PowerShell from starting.
        gitExecutable = undefined;
      }
    }
    privateDirectory(stateRoot);
    return {
      runner,
      shell: powerShell.executable.canonical,
      windows: { kind: 'powershell' as const, stateRoot, powerShell, gitExecutable },
    };
  };
  if (preference === 'powershell' || preference === 'powershell-7') {
    return powerShellAssets(discoverWindowsPowerShellGit(searchPath));
  }
  try {
    const bash = discoverInstalledWindowsGitBash(searchPath);
    privateDirectory(stateRoot);
    return {
      runner,
      shell: bash.shell,
      windows: {
        kind: 'native-git-bash',
        stateRoot,
        fullShellExecutable: bash.fullShell,
        // No process may run merely because Settings inspected this installation.
      },
    };
  } catch (error) {
    if (preference !== 'auto' || !(error instanceof WindowsGitBashUnavailable)) throw error;
    return powerShellAssets(error.gitExecutable);
  }
}

/** Refuse to inherit an elevated Service token, even when a caller has administrator membership. */
export function requireUnelevatedWindowsUser() {
  const kernel = dlopen('kernel32.dll', {
    GetCurrentProcess: { args: [], returns: 'u64' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
  });
  try {
    const security = dlopen('advapi32.dll', {
      OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'bool' },
      GetTokenInformation: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
    });
    const handle = new BigUint64Array(1);
    try {
      if (!security.symbols.OpenProcessToken(kernel.symbols.GetCurrentProcess(), 8, ptr(handle)))
        throw Error('windows_native_shell_token_unavailable');
      const elevated = new Uint32Array(1),
        length = new Uint32Array(1);
      if (
        !security.symbols.GetTokenInformation(handle[0]!, 20, ptr(elevated), 4, ptr(length)) ||
        length[0] !== 4
      )
        throw Error('windows_native_shell_token_unavailable');
      if (elevated[0] !== 0) throw Error('windows_native_shell_elevated');
    } finally {
      if (handle[0]) kernel.symbols.CloseHandle(handle[0]);
      security.close();
    }
  } finally {
    kernel.close();
  }
}

export function windowsUserLocale(): string | undefined {
  try {
    const kernel = dlopen('kernel32.dll', {
      GetUserDefaultLocaleName: { args: ['ptr', 'i32'], returns: 'i32' },
    });
    try {
      const buffer = new Uint16Array(85); // LOCALE_NAME_MAX_LENGTH
      const length = kernel.symbols.GetUserDefaultLocaleName(ptr(buffer), buffer.length);
      if (length <= 1 || length > buffer.length) return;
      const locale = Buffer.from(buffer.buffer, 0, (length - 1) * 2).toString('utf16le');
      return /^[a-z0-9][a-z0-9_-]*$/iu.test(locale) ? locale : undefined;
    } finally {
      kernel.close();
    }
  } catch {
    return undefined;
  }
}
type PendingFrame = { event: JobEvent; bytes: number };

/** Only adjacent bytes still waiting for the observer can share a Store write. */
export function pushWindowsShellFrame(queue: PendingFrame[], event: JobEvent, bytes: number) {
  const tail = queue.at(-1);
  if (
    event.type === 'output' &&
    tail?.event.type === 'output' &&
    tail.event.stream === event.stream &&
    tail.bytes + bytes <= 32 * 1024
  ) {
    tail.event.content += event.content;
    tail.bytes += bytes;
  } else {
    queue.push({ event, bytes });
  }
}

interface State {
  queue: PendingFrame[];
  bytes: number;
  gaps: Map<'stdout' | 'stderr', JobEvent & { type: 'output_dropped' }>;
  wake?: () => void;
  observed: boolean;
  ended: boolean;
  discardFailedOutput?: () => Promise<void>;
  cancel: () => Promise<StopConfirmation>;
}
export type WindowsShellOptions = WindowsShellBackend & {
  cwd: string;
  workspaceRoot?: string;
  worktreeRoots?: readonly { path: string; dev: string; ino: string }[];
  /** Frozen original installation identity from the command authorization owner. */
  expectedNativeRuntimeIdentity?: string;
  /** Exact manifest produced by trusted staging, never a command argument. */
  expectedStagedManifestDigest?: string;
  confinedOnly?: boolean;
  nativeWorktreePowerShell?: WindowsPowerShell;
  env: Readonly<Record<string, string>>;
  supervisorPath: string;
  expectedSupervisorDigest?: string;
  expectedSupervisorStamp?: string;
  shellExecutable: string;
  stateRoot: string;
  controlBase: string;
  executionScope: (context: JobContext) =>
    | ReturnType<HostShellExecutionScopeResolver>
    | {
        filesystem: 'read_only';
        network: 'none';
      };
  maxQueuedBytes?: number;
  /** Bundled rg digest bound by the outer Shell configuration. */
  expectedRipgrep?: { path: string; digest: string };
  expectedGit?: { path: string; digest: string };
  /** Host-verified read execution details, never taken from Job input. */
  readOnlyLaunch?: (context: JobContext) =>
    | {
        continuation?: boolean;
        queryWorker?: string;
        command?: string;
        pinRipgrep?: 'command' | 'script';
        usesRipgrep?: boolean;
        officeCli?: BundledOfficeCliInvocation;
        git?: { path: string; digest: string; argv?: readonly string[] };
      }
    | undefined;
  trustedWorkerLaunch?: (
    command: string,
    context: JobContext,
  ) => (TrustedWorkerLaunch & { readonly powerShellCommand?: string }) | undefined;
  scratch?: import('./shell-scratch').ShellScratch;
  outputCollection?: ShellOutputCollection;
};
/** Live native Job/HANDLE owner; durable references never reconstruct a process from a PID. */
export async function createWindowsShellJob(
  input: WindowsShellOptions,
  signal?: AbortSignal,
  /** The trusted capture from this Shell configuration. The Runner pins the interpreter. */
  installedRuntime?: InstalledWindowsGitBashRuntime,
  stagedRuntime?: Awaited<ReturnType<typeof captureWindowsGitBashRuntime>>,
): Promise<JobDefinition> {
  const regular = await createWindowsShellJobBackend(
    input,
    signal,
    installedRuntime,
    stagedRuntime,
  );
  if (input.kind !== 'native-git-bash' || !input.trustedWorkerLaunch) return regular;
  const owners = new WeakMap<JobHandle, JobDefinition>();
  // Only the typed worktree phase and host-built read-only operations use this
  // worker. A user script or failed Bash invocation is never sent to PowerShell.
  return {
    ...regular,
    async start(value, context) {
      const command =
        value && typeof value === 'object' && !Array.isArray(value) ? value.command : undefined;
      const worker =
        typeof command === 'string' ? input.trustedWorkerLaunch?.(command, context) : undefined;
      const read = input.readOnlyLaunch?.(context);
      if (!worker && !read?.queryWorker) return regular.start(value, context);
      if (
        read?.queryWorker &&
        (worker ||
          read.command !== command ||
          input.executionScope(context).filesystem !== 'read_only')
      )
        throw new JobStartError(undefined, 'shell_dispatch_scope_unavailable');
      if (worker && !worker.powerShellCommand)
        throw new JobStartError(undefined, 'worktree_worker_unavailable');
      const selected = input.nativeWorktreePowerShell;
      if (!selected) throw new JobStartError(undefined, 'worktree_worker_unavailable');
      const confined = await createWindowsShellJobBackend(
        {
          ...input,
          kind: 'powershell',
          fullShellExecutable: undefined,
          powerShell: selected,
          shellExecutable: selected.executable.canonical,
        },
        context.signal,
      );
      try {
        const handle = await confined.start(value, context);
        owners.set(handle, confined);
        return handle;
      } catch (error) {
        if (error instanceof JobStartError && error.handle) owners.set(error.handle, confined);
        throw error;
      }
    },
    observe(handle) {
      return (owners.get(handle) ?? regular).observe(handle);
    },
    cancel(handle) {
      return (owners.get(handle) ?? regular).cancel(handle);
    },
    dispose(handle) {
      return (owners.get(handle) ?? regular).dispose(handle);
    },
  };
}

async function createWindowsShellJobBackend(
  input: WindowsShellOptions,
  signal?: AbortSignal,
  installedRuntime?: InstalledWindowsGitBashRuntime,
  stagedRuntime?: Awaited<ReturnType<typeof captureWindowsGitBashRuntime>>,
): Promise<JobDefinition> {
  const options = { ...input, env: { ...input.env } };
  const workspaceRoot = options.workspaceRoot ?? options.cwd;
  const powerShell = options.kind === 'powershell' ? options.powerShell : undefined;
  const search = options.expectedRipgrep?.path ?? bundledRipgrepPath();
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    ![
      options.cwd,
      workspaceRoot,
      options.supervisorPath,
      options.shellExecutable,
      ...(options.kind === 'powershell'
        ? [options.powerShell.executable.canonical, options.powerShell.engine.canonical]
        : [options.fullShellExecutable]),
      options.stateRoot,
      options.controlBase,
    ].every(isAbsolute)
  )
    throw Error('windows_shell_unqualified');
  const roots = await mapAssetVerification(
    [...new Set([options.cwd, workspaceRoot, options.controlBase])],
    (path, signal) => launchIdentityAsync(path, false, signal),
    signal,
  );
  if (
    stagedRuntime &&
    options.kind !== 'powershell' &&
    !matchesStagedGitBash(
      stagedRuntime,
      options.shellExecutable,
      options.fullShellExecutable,
      options.expectedStagedManifestDigest,
    )
  )
    throw Error('windows_git_bash_asset_changed');
  const bashRuntime =
    options.kind === 'powershell'
      ? undefined
      : options.kind === 'native-git-bash'
        ? (installedRuntime ??
          (await captureInstalledWindowsGitBashRuntime(options.shellExecutable, signal)))
        : (stagedRuntime ??
          (await captureWindowsGitBashRuntime(
            options.shellExecutable,
            options.fullShellExecutable,
            signal,
            options.expectedStagedManifestDigest,
          )));
  if (
    options.kind === 'native-git-bash' &&
    (!bashRuntime ||
      !('identity' in bashRuntime) ||
      !isInstalledWindowsGitBashRuntimeForShell(bashRuntime, options.shellExecutable) ||
      options.expectedNativeRuntimeIdentity !== bashRuntime.identity)
  )
    throw Error('windows_git_bash_identity_required');
  const nativeFacts = bashRuntime && 'identity' in bashRuntime ? bashRuntime.launchIdentities : [];
  const confined = options.confinedOnly;
  if (
    confined &&
    (options.kind !== 'bash' ||
      !stagedRuntime ||
      !options.expectedStagedManifestDigest ||
      !options.expectedSupervisorDigest ||
      !options.expectedRipgrep)
  )
    throw Error('windows_git_bash_asset_invalid');
  const supervisorStamp = options.expectedSupervisorStamp ?? runnerStamp(options.supervisorPath);
  if (
    confined &&
    !options.expectedSupervisorStamp &&
    digest(options.supervisorPath) !== options.expectedSupervisorDigest
  )
    throw Error('shell_asset_changed');
  const paths = confined
    ? []
    : [
        options.supervisorPath,
        options.shellExecutable,
        ...(options.kind === 'powershell' ? [] : [options.fullShellExecutable]),
        ...(options.expectedRipgrep ? [] : [search]),
      ];
  const captured = await mapAssetVerification(
    [...new Set(paths)],
    async (path, signal) => {
      const bound =
        path === options.supervisorPath &&
        options.expectedSupervisorStamp &&
        options.expectedSupervisorDigest
          ? { canonical: path, digest: options.expectedSupervisorDigest }
          : nativeFacts.find((fact) => fact.path === path);
      return [
        path,
        bound ??
          (path === powerShell?.executable.canonical
            ? powerShell.executable
            : await launchIdentityAsync(path, true, signal)),
      ] as const;
    },
    signal,
  );
  const byPath = new Map(captured);
  const assets = paths.map((path) => byPath.get(path)!);
  if (
    !confined &&
    options.expectedSupervisorDigest !== undefined &&
    assets[0]!.digest !== options.expectedSupervisorDigest
  )
    throw Error('shell_asset_changed');
  if (!options.expectedRipgrep) {
    const searchIdentity = assets.at(-1)!;
    if (searchIdentity.canonical !== search || !searchIdentity.digest)
      throw Error('ripgrep_asset_changed');
    await verifyRipgrepDigest(searchIdentity.digest, signal);
  }
  if (powerShell && assets[1]!.canonical !== powerShell.executable.canonical)
    throw Error('windows_powershell_asset_invalid');
  const states = new WeakMap<JobHandle, State>();
  const get = (handle: JobHandle) => {
    const state = states.get(handle);
    if (!state) throw Error('unknown_shell_handle');
    return state;
  };
  return {
    id: 'shell.command',
    version: '1',
    description:
      options.kind === 'native-git-bash'
        ? 'Installed Git Bash with normal Windows user filesystem and network access in an owned Job (no workspace sandbox)'
        : `${powerShell ? `PowerShell ${powerShell.version}` : 'Git Bash'} with unelevated write-restricted filesystem access and owned Job supervision`,
    resources: { slot: 'process' },
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string', minLength: 1, maxLength: 262144 } },
      required: ['command'],
      additionalProperties: false,
    },
    async start(value, context: JobContext) {
      const diagnostic = windowsShellDiagnostic(context);
      diagnostic?.setKind(powerShell ? 'powershell' : 'git-bash');
      const { scope, shell, command, trusted, readOnly } = await (async () => {
        try {
          context.signal.throwIfAborted();
          if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            Object.keys(value).join(',') !== 'command' ||
            typeof value.command !== 'string' ||
            !value.command ||
            value.command.length > 262144
          )
            throw Error('invalid_shell_input');
          // The Runner pins the executable using the digest from the binding.
          // Keep path authority and the out-of-sandbox supervisor separate.
          await verifyLaunchIdentitiesAsync(roots, context.signal);
          if (runnerStamp(options.supervisorPath) !== supervisorStamp)
            throw Error('shell_asset_changed');
          diagnostic?.mark('hostAssetsVerified');
          const scope = options.executionScope(context);
          if (options.kind === 'native-git-bash') {
            if (
              scope.filesystem !== 'full_access' ||
              scope.network !== 'internet' ||
              options.shellExecutable !== options.fullShellExecutable
            )
              throw Error('windows_native_shell_authority_missing');
            requireUnelevatedWindowsUser();
          }
          const readOnly =
            scope.filesystem === 'read_only' ? options.readOnlyLaunch?.(context) : undefined;
          if (confined && scope.filesystem !== 'workspace_write' && !readOnly)
            throw Error('shell_dispatch_scope_unavailable');
          // Only legacy, unbound copies need a full tree check. Warm copies
          // already carry the interpreter digest from the accepted manifest.
          if (
            bashRuntime &&
            !('identity' in bashRuntime) &&
            (!stagedRuntime ||
              !options.expectedStagedManifestDigest ||
              scope.filesystem === 'full_access')
          )
            await bashRuntime.verify(scope.filesystem === 'full_access', context.signal);
          diagnostic?.mark('launchRuntimeVerified');
          if (
            readOnly?.git &&
            !(
              options.expectedGit?.path === readOnly.git.path &&
              options.expectedGit.digest === readOnly.git.digest
            ) &&
            !nativeFacts.some(
              (fact) => fact.path === readOnly.git!.path && fact.digest === readOnly.git!.digest,
            ) &&
            !(
              options.expectedStagedManifestDigest &&
              stagedRuntime &&
              readOnly.git.path === stagedRuntime.git &&
              readOnly.git.digest === stagedRuntime.gitDigest
            )
          ) {
            const git = readOnly.git;
            const current = await launchIdentityAsync(git.path, true, context.signal);
            if (current.canonical !== git.path || current.digest !== git.digest)
              throw Error('shell_asset_changed');
          }
          if (readOnly?.officeCli) {
            const office = readOnly.officeCli;
            const current = await launchIdentityAsync(office.path, true, context.signal);
            if (current.canonical !== office.path || current.digest !== office.digest)
              throw Error('shell_asset_changed');
          }
          context.signal.throwIfAborted();
          const fullBash = !powerShell && scope.filesystem === 'full_access';
          const shell = fullBash ? assets[2]! : (stagedRuntime?.interpreter ?? assets[1]!);
          if (!powerShell && basename(shell.canonical).toLowerCase() !== 'bash.exe')
            throw Error('windows_git_bash_required');
          const trusted = options.trustedWorkerLaunch?.(value.command, context);
          return { scope, shell, command: value.command, trusted, readOnly };
        } catch (error) {
          throw new JobStartError(
            undefined,
            error instanceof Error ? error.message : 'windows_shell_preparation_failed',
          );
        }
      })();
      const invocation = `kitecode.${randomBytes(16).toString('hex')}`;
      // Scratch admission precedes runner creation. A refusal here cannot
      // leave an unobserved command running or require a process stop proof.
      let scratch: ReturnType<NonNullable<typeof options.scratch>['directory']> | undefined;
      try {
        scratch =
          scope.filesystem !== 'read_only' && !trusted
            ? options.scratch?.directory(
                context.sessionId,
                workspaceRoot,
                realpathSync.native(options.controlBase),
              )
            : undefined;
      } catch (error) {
        throw new JobStartError(
          undefined,
          error instanceof Error && /^shell_scratch_[a-z_]+$/u.test(error.message)
            ? error.message
            : 'windows_shell_preparation_failed',
        );
      }
      const temp = realpathSync.native(mkdtempSync(join(options.controlBase, 'shell-')));
      const tempIdentity = launchIdentity(temp);
      const collection =
        options.outputCollection && !readOnly?.continuation
          ? await prepareShellOutputCollection(
              options.outputCollection,
              context,
              {
                scratch,
                runtimeTemp: tempIdentity,
                cleanup: () => removeRuntimeTempAsync(tempIdentity),
              },
              scratch ? command : undefined,
            )
          : undefined;
      const cleanup = collection ? async () => {} : () => removeRuntimeTempAsync(tempIdentity);
      const env = { ...(trusted?.env ?? options.env), ...collection?.env };
      const inheritedPath = windowsEnvironmentPath(env);
      const extensions =
        !trusted && !readOnly
          ? Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1]
          : undefined;
      const replaced = new Set([
        'PATH',
        'TEMP',
        'TMP',
        'TMPDIR',
        'BASH_ENV',
        'ENV',
        'KITE_SCRATCH_DIR',
      ]);
      if (powerShell)
        for (const key of [
          'SYSTEMROOT',
          'WINDIR',
          'COMSPEC',
          'PATHEXT',
          'PSMODULEPATH',
          'POWERSHELL_TELEMETRY_OPTOUT',
          'POWERSHELL_UPDATECHECK',
          'RIPGREP_CONFIG_PATH',
        ])
          replaced.add(key);
      for (const name of Object.keys(env)) if (replaced.has(name.toUpperCase())) delete env[name];
      Object.assign(env, {
        ...(scratch ? { KITE_SCRATCH_DIR: scratch.root.canonical } : {}),
        TEMP: temp,
        TMP: temp,
        HOME: env.HOME ?? env.USERPROFILE ?? temp,
        PATH: windowsShellSearchPath(
          inheritedPath,
          readOnly?.usesRipgrep === false ? undefined : search,
          bashRuntime
            ? {
                bash: shell.canonical,
                git: scope.filesystem === 'full_access' ? bashRuntime.fullGit : bashRuntime.git,
              }
            : { powerShell: powerShell! },
        ),
      });
      if (powerShell)
        Object.assign(env, {
          SystemRoot: dirname(powerShell.systemDirectory),
          windir: dirname(powerShell.systemDirectory),
          ComSpec: join(powerShell.systemDirectory, 'cmd.exe'),
          PATHEXT: extensions || defaultWindowsPathExt,
          PSModulePath: join(dirname(shell.canonical), 'Modules'),
          POWERSHELL_TELEMETRY_OPTOUT: '1',
          POWERSHELL_UPDATECHECK: 'Off',
          TMPDIR: temp,
        });
      else env.TMPDIR = temp.replaceAll('\\', '/');
      if (!trusted && scope.filesystem !== 'full_access') usePrivateCaches(env, temp);
      const git = readOnly?.git;
      if (git) {
        for (const key of Object.keys(env)) {
          if (/^(?:GIT_|GNUPGHOME$|MSYS2_ARG_CONV_EXCL$)/iu.test(key)) delete env[key];
        }
        Object.assign(env, {
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
          MSYS2_ARG_CONV_EXCL: '*',
        });
      }
      if (scope.network === 'none') {
        // The approved offline scope supplies conventional application hints.
        // Commands are never replaced by failing stubs or a second policy.
        const defaults = {
          HTTP_PROXY: 'http://127.0.0.1:9',
          HTTPS_PROXY: 'http://127.0.0.1:9',
          ALL_PROXY: 'http://127.0.0.1:9',
          NO_PROXY: 'localhost,127.0.0.1,::1',
          PIP_NO_INDEX: '1',
          PIP_DISABLE_PIP_VERSION_CHECK: '1',
          NPM_CONFIG_OFFLINE: 'true',
          CARGO_NET_OFFLINE: 'true',
        };
        for (const [key, value] of Object.entries(defaults)) {
          const inherited = Object.keys(env).find((name) => name.toUpperCase() === key);
          if (powerShell && inherited) delete env[inherited];
          if (powerShell || !inherited) env[key] = value;
        }
      }
      const shellLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;
      const gitCommand =
        git?.argv && powerShell
          ? [
              `& ${shellLiteral(git.path)} ${git.argv.map(shellLiteral).join(' ')}`,
              'exit $LASTEXITCODE',
            ].join('\n')
          : undefined;
      const powerShellCommand = readOnly?.pinRipgrep
        ? [
            ...['rg', 'rg.exe'].map(
              (name) => `Set-Alias -Name ${name} -Value ${shellLiteral(search)}`,
            ),
            command,
            ...(readOnly.pinRipgrep === 'command' ? ['exit $LASTEXITCODE'] : []),
          ].join('\n')
        : command;
      const office =
        readOnly?.officeCli &&
        windowsBundledOfficeLaunch(
          readOnly.officeCli,
          powerShell ? 'powershell' : 'bash',
          temp,
          powerShell?.systemDirectory ?? windowsSystemDirectory(),
          powerShell ? undefined : dirname(shell.canonical),
        );
      const request = {
        version: protocol,
        directWorkspace: {
          runtimeCapabilitySid: capabilitySid(),
          ...(scratch
            ? {
                scratchRoot: {
                  path: scratch.root.canonical,
                  dev: scratch.root.device,
                  ino: scratch.root.inode,
                },
              }
            : {}),
          ...(scope.filesystem === 'workspace_write' && options.worktreeRoots?.length
            ? { worktreeRoots: options.worktreeRoots }
            : {}),
          ...(scope.filesystem === 'full_access'
            ? { approvedFilesystemGuardSid: capabilitySid() }
            : {}),
        },
        invocationName: invocation,
        commandLine:
          office?.command ??
          (powerShell ? (gitCommand ?? trusted?.powerShellCommand ?? powerShellCommand) : command),
        cwd: options.cwd,
        env: office?.env ?? env,
        filesystemScope: scope.filesystem,
        workspaceRoot,
        runtimeRoot: temp,
        shellRuntime: powerShell ? 'powershell' : 'bash',
        shellRuntimeDigest: `sha256:${shell.digest}`,
        ...(!powerShell || powerShell.installation
          ? { shellRuntimeRoot: dirname(shell.canonical) }
          : {}),
        // PowerShell and Windows MSYS exec both retain the interpreter while
        // the pinned Git runs. Its configured helpers have no third slot.
        maxProcesses: git ? 2 : 64,
        timeoutMs: null,
        networkMode: scope.network === 'none' ? 'off' : 'allow_all',
      };
      const releaseScratch = scratch?.acquire(context.executionId);
      let owner: WindowsOwnedChild;
      try {
        owner = startWindowsOwnedChild({
          executable: options.supervisorPath,
          argv: [],
          cwd: options.cwd,
          env: runnerEnvironment(options.stateRoot),
          stdin: 'pipe',
        });
        diagnostic?.mark('runnerSpawned');
      } catch (error) {
        if (error instanceof WindowsOwnedChildStartError) {
          await error.cleanup;
        }
        releaseScratch?.();
        await cleanup();
        throw error;
      }
      let sequence = 0,
        expected = 0,
        ready = false,
        released = false,
        cancelRequested = false,
        terminal: Record<string, unknown> | undefined,
        protocolFailed = false,
        stopping: Promise<StopConfirmation> | undefined;
      let confirmAdmission!: (admitted: boolean) => void;
      const admission = new Promise<boolean>((resolve) => {
        confirmAdmission = resolve;
      });
      const encode = (type: string, payload: unknown) => {
        const body = Buffer.from(
          canonical({
            type,
            version: protocol,
            invocationId: invocation,
            peerId: 'host',
            sequence: sequence++,
            payloadBase64: Buffer.from(canonical(payload)).toString('base64'),
          }),
        );
        const frame = Buffer.alloc(4 + body.length);
        frame.writeUInt32LE(body.length);
        body.copy(frame, 4);
        return frame;
      };
      const maximum = options.maxQueuedBytes ?? 256 * 1024;
      const state: State = {
        queue: [],
        bytes: 0,
        gaps: new Map(),
        observed: false,
        ended: false,
        cancel,
      };
      const abort = () => {
        void cancel();
      };
      const enqueue = (event: JobEvent) => {
        const bytes = event.type === 'output' ? Buffer.byteLength(event.content) : 0;
        if (bytes && state.bytes + bytes > maximum) {
          diagnostic?.dropped(bytes);
          const stream = (event as JobEvent & { type: 'output' }).stream;
          const previous = state.gaps.get(stream);
          if (previous) previous.bytes = String(BigInt(previous.bytes) + BigInt(bytes));
          else {
            const gap: JobEvent & { type: 'output_dropped' } = {
              type: 'output_dropped',
              stream,
              bytes: String(bytes),
            };
            state.gaps.set(stream, gap);
            state.queue.push({ event: gap, bytes: 0 });
          }
        } else {
          if (event.type === 'output') state.gaps.delete(event.stream);
          pushWindowsShellFrame(state.queue, event, bytes);
          state.bytes += bytes;
        }
        state.wake?.();
        state.wake = undefined;
      };
      const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
      const strictDecoders = trusted
        ? {
            stdout: new TextDecoder('utf-8', { fatal: true }),
            stderr: new TextDecoder('utf-8', { fatal: true }),
          }
        : undefined;
      let outputInvalid = false;
      // Admission has the same finite startup window as the other host backends.
      // A late READY must never release a request after that window has closed.
      const startupTimer = setTimeout(() => {
        protocolFailed = true;
        void owner.stop({ graceMs: 0 }).catch(() => {});
      }, 5000);
      let lookupOutput = '';
      const protocolReader = (async () => {
        let pending = Buffer.alloc(0);
        for await (const chunk of owner.stdout) {
          pending = Buffer.concat([pending, chunk]);
          while (pending.length >= 4) {
            const length = pending.readUInt32LE();
            if (length < 1 || length > maximumFrame) throw Error('windows_shell_frame_invalid');
            if (pending.length < 4 + length) break;
            const frameBytes = pending.subarray(4, 4 + length);
            const frame = JSON.parse(
              trusted
                ? new TextDecoder('utf-8', { fatal: true }).decode(frameBytes)
                : frameBytes.toString('utf8'),
            );
            pending = pending.subarray(4 + length);
            if (
              frame.version !== protocol ||
              frame.invocationId !== invocation ||
              frame.peerId !== 'runner' ||
              frame.sequence !== expected++ ||
              typeof frame.payloadBase64 !== 'string' ||
              terminal
            )
              throw Error('windows_shell_frame_invalid');
            const payloadBytes = Buffer.from(frame.payloadBase64, 'base64');
            const payload = JSON.parse(
              trusted
                ? new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes)
                : payloadBytes.toString('utf8'),
            );
            if (!ready) {
              if (
                frame.type !== 'ready' ||
                payload.invocationName !== invocation ||
                payload.runtimeValidated !== true
              )
                throw Error('windows_shell_ready_invalid');
              ready = true;
              diagnostic?.mark('runnerReady');
              clearTimeout(startupTimer);
              // Only the original live owner can release this request; a cancelled start never executes.
              if (!protocolFailed && !context.signal.aborted && !cancelRequested) {
                released = true;
                await owner.writeStdin(
                  encode('go', { invocationName: invocation, supervisorAcknowledged: true }),
                );
                diagnostic?.mark('goSent');
                confirmAdmission(true);
              }
            } else if (frame.type === 'stdout' || frame.type === 'stderr') {
              if (typeof payload.data !== 'string') throw Error('windows_shell_output_invalid');
              const stream = frame.type as 'stdout' | 'stderr';
              const bytes = Buffer.from(payload.data, 'base64');
              if (bytes.length) {
                diagnostic?.mark('firstOutput');
                diagnostic?.output(bytes.length);
              }
              let content = '';
              try {
                if (!outputInvalid)
                  content = strictDecoders
                    ? strictDecoders[stream].decode(bytes, { stream: true })
                    : decoders[stream].write(bytes);
              } catch {
                outputInvalid = true;
                void cancel().catch(() => {});
              }
              if (content) {
                if (stream === 'stderr' && !trusted)
                  lookupOutput = (lookupOutput + content.slice(-lookupOutputLimit)).slice(
                    -lookupOutputLimit,
                  );
                enqueue({ type: 'output', stream: frame.type, content });
              }
            } else if (frame.type === 'exit') {
              if (
                payload.version !== protocol ||
                payload.invocationName !== invocation ||
                !Number.isInteger(payload.exitCode) ||
                typeof payload.cleanupConfirmed !== 'boolean' ||
                typeof payload.cancelled !== 'boolean'
              )
                throw Error('windows_shell_exit_invalid');
              terminal = payload;
              diagnostic?.mark('exitFrame');
            } else throw Error('windows_shell_frame_invalid');
          }
        }
        if (pending.length) throw Error('windows_shell_frame_incomplete');
      })().catch(() => {
        protocolFailed = true;
        void owner.stop({ graceMs: 0 }).catch(() => {});
      });
      // Never interpret diagnostics as command output or as a completion proof.
      const diagnostics = readNativeCleanup(owner.stderr, diagnostic).catch(() => undefined);
      void owner.exited.finally(() => clearTimeout(startupTimer)).catch(() => {});
      const done = (async () => {
        const code = await owner.exited;
        diagnostic?.mark('runnerExited');
        const [, nativeCleanup] = await Promise.all([protocolReader, diagnostics]);
        let evidence = await owner.stop({ graceMs: 0 });
        if (diagnostic) {
          try {
            diagnostic.setUsage(owner.readResourceUsage());
          } catch {}
        }
        let confirmed =
          evidence.job.treeStopped &&
          !protocolFailed &&
          // Before GO, the pinned runner only validates assets. The original
          // process wait and empty owned Job prove cancellation without user
          // dispatch, even when its GO read exits on our stdin EOF.
          ((!released && cancelRequested) ||
            (code === 0 && terminal?.cleanupConfirmed === true && terminal.version === protocol));
        if (confirmed) {
          try {
            await owner.close();
            evidence = owner.readEvidence();
            if (!evidence.closed || evidence.closeUnknown)
              throw Error('windows_shell_close_unconfirmed');
            releaseScratch?.();
            await cleanup();
          } catch {
            confirmed = false;
          }
        }
        diagnostic?.mark('runnerCleanupDone');
        state.ended = confirmed;
        for (const stream of ['stdout', 'stderr'] as const) {
          try {
            const content = strictDecoders
              ? strictDecoders[stream].decode()
              : decoders[stream].end();
            if (content) enqueue({ type: 'output', stream, content });
          } catch {
            outputInvalid = true;
          }
        }
        const commandLookup =
          released &&
          confirmed &&
          !trusted &&
          !outputInvalid &&
          !context.signal.aborted &&
          terminal &&
          terminal.error !== 'process_exit_status_unconfirmed' &&
          !terminal.cancelled
            ? windowsCommandLookup(
                {
                  stderr: lookupOutput,
                  powerShell: !!powerShell,
                  command,
                  exitCode: terminal.exitCode as number,
                  emptyStdout: terminal.stdoutBytes === 0,
                },
                env,
                { cwd: options.cwd, workspaceRoot },
              )
            : undefined;
        const result: ToolResult = {
          outcome: !confirmed
            ? 'outcome_unknown'
            : outputInvalid
              ? 'failed'
              : terminal?.cancelled || (!released && cancelRequested)
                ? 'cancelled'
                : terminal?.exitCode === 0
                  ? 'succeeded'
                  : 'failed',
          content: !confirmed
            ? 'windows_shell_cleanup_unconfirmed'
            : outputInvalid
              ? 'shell_output_invalid_utf8'
              : released
                ? 'Shell completed'
                : 'windows_shell_not_dispatched',
          details: {
            ...(released &&
            confirmed &&
            !outputInvalid &&
            terminal &&
            !terminal.cancelled &&
            terminal.error !== 'process_exit_status_unconfirmed' &&
            typeof terminal.exitCode === 'number'
              ? { executionCwd: request.cwd }
              : {}),
            exitCode:
              terminal?.error === 'process_exit_status_unconfirmed'
                ? null
                : ((terminal?.exitCode ?? code) as Json),
            cleanupConfirmed: confirmed,
            processTreeStopped: evidence.job.treeStopped,
            ownedProcesses: evidence as unknown as Json,
            ...(released && nativeCleanup ? { nativeCleanup } : {}),
            ...(commandLookup ? { commandLookup } : {}),
          },
        };
        if (result.outcome === 'failed' || result.outcome === 'cancelled')
          state.discardFailedOutput = collection?.discardAfterFailedProducer;
        enqueue({ type: 'terminal', result, supervision: confirmed ? 'ended' : 'unknown' });
        if (confirmed) context.signal.removeEventListener('abort', abort);
      })()
        .catch(() => {
          enqueue({
            type: 'terminal',
            result: { outcome: 'outcome_unknown', content: 'windows_shell_cleanup_unconfirmed' },
            supervision: 'unknown',
          });
        })
        .finally(() => confirmAdmission(false));
      function cancel(): Promise<StopConfirmation> {
        if (stopping) return stopping;
        stopping = (async () => {
          if (state.ended) return { status: 'already_finished' };
          cancelRequested = true;
          try {
            if (released) await owner.writeStdin(encode('cancel', {}));
            else await owner.endStdin();
          } catch {}
          const timer = setTimeout(() => {
            void owner.stop({ graceMs: 0 });
          }, 3000);
          try {
            await done;
          } finally {
            clearTimeout(timer);
          }
          return { status: state.ended ? 'stopped' : 'unknown' };
        })();
        return stopping;
      }
      context.signal.addEventListener('abort', abort, { once: true });
      if (context.signal.aborted) abort();
      try {
        const frame = encode('request', request);
        // Keep each write within the owned pipe queue while preserving one V7 frame.
        const chunkSize = 512 * 1024;
        for (let offset = 0; offset < frame.length; offset += chunkSize)
          await owner.writeStdin(frame.subarray(offset, offset + chunkSize));
      } catch {
        await owner.stop({ graceMs: 0 });
      }
      const handle: JobHandle = {
        reference: {
          ...(collection?.documentOrigin ? { documentOrigin: collection.documentOrigin } : {}),
          nonce: invocation,
          executionId: context.executionId,
          supervisorPid: owner.pid,
          confinement: {
            backend:
              options.kind === 'native-git-bash'
                ? 'windows-native-git-bash-job'
                : scope.filesystem === 'full_access'
                  ? 'windows-full-job'
                  : 'windows-restricted-token-job',
            filesystem: scope.filesystem,
            network: scope.network,
          },
        },
      };
      states.set(handle, state);
      bindWindowsListeners(handle, owner);
      if (!(await admission)) throw new JobStartError(handle);
      return handle;
    },
    async *observe(handle) {
      const state = get(handle);
      if (state.observed) throw Error('shell_observer_already_attached');
      state.observed = true;
      for (;;) {
        if (!state.queue.length)
          await new Promise<void>((resolve) => {
            state.wake = resolve;
          });
        const item = state.queue.shift();
        if (!item) continue;
        state.bytes -= item.bytes;
        if (
          item.event.type === 'output_dropped' &&
          state.gaps.get(item.event.stream) === item.event
        )
          state.gaps.delete(item.event.stream);
        yield item.event;
        if (item.event.type === 'terminal') return;
      }
    },
    cancel: (handle) => get(handle).cancel(),
    async dispose(handle) {
      const state = get(handle);
      await state.cancel();
      if (!state.ended) throw Error('windows_shell_cleanup_unconfirmed');
      await state.discardFailedOutput?.();
    },
  };
}

export function enableWindowsShellDiagnostics(stateRoot: string) {
  if (process.platform !== 'win32') return () => {};
  const base = join(stateRoot, 'shell-diagnostics');
  const destination = join(base, 'latest.jsonl');
  const pending = join(base, 'latest.pending');
  return enableWindowsShellDiagnosticPublisher((bytes) => {
    const windows = defaultWindowsPathSecurity()!;
    privateDirectory(base);
    const file = windows.writePrivateRecordFile(pending, bytes);
    try {
      windows.movePrivateEntry(pending, destination, true);
    } catch (error) {
      try {
        file.remove();
      } catch {}
      throw error;
    }
  });
}

const shellFiles = ['kite-windows-runner.exe', 'ktipc.dll'];
const guardFiles = {
  install: 'Install Kite Sandbox Server.exe',
  remove: 'Uninstall Kite Sandbox Server.exe',
};
const runtimeFiles = [...shellFiles, ...Object.values(guardFiles)];

function runnerAsset(kind: 'shell' | 'install' | 'remove', desktopRuntimeRoot?: string) {
  if (process.platform !== 'win32' || (!desktopRuntimeRoot && !import.meta.url.endsWith('.js')))
    throw Error('windows_shell_asset_unavailable');
  // Electron Main bundles this module into main.cjs. Only its verified runtime
  // owns the runner, never the source URL inlined by the bundler.
  const module = desktopRuntimeRoot
    ? join(desktopRuntimeRoot, 'code/@kite-ai/agent')
    : dirname(fileURLToPath(import.meta.url));
  const root = join(
    basename(module) === 'jobs' ? dirname(module) : module,
    'platform/process/windows-shell',
  );
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const required = kind === 'shell' ? shellFiles : [...shellFiles, guardFiles[kind]];
  if (
    manifest.protocol !== protocol ||
    manifest.runtime !== 'windows-restricted-token' ||
    !manifest.files ||
    Object.keys(manifest.files).some((file) => !runtimeFiles.includes(file)) ||
    required.some((file) => !Object.hasOwn(manifest.files, file))
  )
    throw Error('windows_shell_asset_invalid');
  verifyWindowsBaseline(manifest.minimumWindowsVersion, release());
  for (const file of required)
    if (digest(join(root, file)) !== manifest.files[file])
      throw Error('windows_shell_asset_changed');
  return join(root, kind === 'shell' ? 'kite-windows-runner.exe' : guardFiles[kind]);
}

export function windowsSandboxGuard(
  action: 'enable' | 'request' | 'status' | 'remove',
  desktopRuntimeRoot?: string,
) {
  if (process.platform !== 'win32' || process.arch !== 'x64') return Promise.resolve(1);
  const result = new Promise<number>((resolve) => {
    const kind = action === 'status' ? 'shell' : action === 'remove' ? 'remove' : 'install';
    const guard = runnerAsset(kind, desktopRuntimeRoot);
    const child = spawn(guard, [`--guard-${action}`], {
      cwd: dirname(guard),
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', () => resolve(1));
    child.once('exit', (code) => resolve(code ?? 1));
  }).catch(() => 1);
  return result;
}
