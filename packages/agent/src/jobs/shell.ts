import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  JobContext,
  JobDefinition,
  JobEvent,
  JobHandle,
  Json,
  StopConfirmation,
  ToolResult,
} from '@kite-ai/agent/extensions';
import { bindRecoveryTemp } from '../execution-runtime/grants';
import { publicEgress } from '../execution-runtime/network-broker';
import { superviseProcess } from '../execution-runtime/process-supervisor';
import { JobStartError } from '../extensions';
import { spawnAsset } from '../files-native-binding';
import { MACOS_SHELL_START_TIMEOUT_MS } from '../platform/process/darwin-launchd-supervisor';
import { ownedProcessKernelState } from '../platform/process/owned-process-observation';
import { runtimeEnvironment } from '../platform/runtime';
import { AgentError } from '../storage/types';
import {
  type ConfinedPaths,
  captureConfinedLaunch,
  type PreparedMacosShellLaunch,
} from './confined-preparation';
import { captureMacosHostLaunch, type MacosHostPaths } from './host-preparation';
import type { ShellOutputCollection } from './output-collection';
import { prepareShellOutputCollection } from './output-collection';
import { usePrivateCaches } from './private-caches';
import {
  copyShellProcessEvidence,
  decodeMacosShellProcessEvidence as decodeShellProcessEvidence,
  type MacosShellProcessEvidence as ShellProcessEvidence,
  shellProcessEvidenceEnded,
} from './shell-process-evidence';
import { spawnSupervisor, startCode, startPhase } from './shell-start';

// Only host-known categories leave settlement. Never forward native errors,
// paths or child output as an explanation for a failed publication.
function publicationFailure(error: unknown) {
  if (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOSPC' || error.code === 'EDQUOT')
  )
    return 'storage';
  const code =
    error instanceof AgentError ? error.code : error instanceof Error ? error.message : '';
  switch (code) {
    case 'project_view_limit':
    case 'project_change_limit':
    case 'file_too_large':
      return 'limit';
    case 'operand_changed':
    case 'file_baseline_conflict':
    case 'project_conflict':
      return 'conflict';
    case 'project_removal_or_directory_change':
      return 'structure';
    case 'project_change_unsupported':
    case 'project_view_unsupported':
    case 'unadmitted_result':
      return 'unsupported';
    default:
      return 'unavailable';
  }
}

export { windowsGuardStatus } from '../files-native-binding';
export type { MacosHostPaths } from './host-preparation';
export {
  decodeLinuxShellProcessEvidence,
  type LinuxShellProcessEvidence,
} from './linux-shell-process-evidence';
export { bundledOfficeCliAsset } from './officecli-runtime';
export type { ShellOutputCollection } from './output-collection';
export {
  bundledRipgrepAsset,
  bundledRipgrepPath,
  ripgrepAsset,
  withBundledRipgrep,
} from './ripgrep';
export { recoverShellScratch } from './scratch-recovery';
export {
  decodeMacosShellProcessEvidence,
  decodeShellProcessEvidence,
  type MacosShellProcessEvidence,
  type ShellProcessEvidence,
  shellProcessEvidenceEnded,
} from './shell-process-evidence';
export { ProjectPublicationScope, ShellScratch } from './shell-scratch';
export { stageWindowsGitBash } from './windows-git-bash';
export { windowsGitBashPreparation } from './windows-git-bash-preparation';
export {
  readPowerShellPathAssignments,
  verifyWindowsPowerShell,
  windowsSystemDirectory,
} from './windows-powershell';
export {
  createWindowsShellJob,
  enableWindowsShellDiagnostics,
  windowsSandboxGuard,
  windowsShellAssets,
} from './windows-shell';

/** Host-only launch profile. Command payloads cannot provide environment or Bun flags. */
export interface TrustedWorkerLaunch {
  readonly version: 1;
  readonly env: Readonly<Record<string, string>>;
  readonly bunFlags: readonly string[];
  readonly digest: string;
}
export type TrustedWorkerLaunchResolver = (
  command: string,
  context: JobContext,
) => TrustedWorkerLaunch | undefined;

export interface ShellJobOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly supervisorPath?: string;
  readonly bunExecutable?: string;
  readonly shellExecutable?: string;
  readonly maxQueuedBytes?: number;
  readonly graceMs?: number;
  /** Trusted macOS host only; never supplied by the command input. */
  readonly supervision?: { readonly kind: 'macos-launchd-coalition'; readonly controlBase: string };
  readonly trustedWorkerLaunch?: TrustedWorkerLaunchResolver;
  readonly outputCollection?: ShellOutputCollection;
}
interface QueueItem {
  event: JobEvent;
  bytes: number;
}
interface State {
  nonce: string;
  process: ChildProcess;
  brokerNeverStarted?: true;
  startupCancellationProven?: true;
  queue: QueueItem[];
  queuedBytes: number;
  gaps: Map<'stdout' | 'stderr', QueueItem>;
  wake?: () => void;
  observed: boolean;
  result?: ToolResult;
  groupStopped: boolean;
  groupId?: number;
  coalitionId?: string;
  evidence?: ShellProcessEvidence;
  readyEvidence?: ShellProcessEvidence;
  pendingTerminal?: ToolResult;
  terminalTimer?: ReturnType<typeof setTimeout>;
  controlDisconnected?: true;
  controlDisconnectTimer?: ReturnType<typeof setTimeout>;
  brokerExit?: { code: number | null; signal: string | null; reaped: true };
  terminal: Promise<void>;
  stopped: Promise<void>;
  proveStop: () => void;
  settle: () => void;
  ready: Promise<void>;
  acknowledge: () => void;
  rejectReady: (error: Error) => void;
  stopping?: Promise<StopConfirmation>;
  disposed?: Promise<void>;
  signal: AbortSignal;
  aborted: () => void;
  cleanup?: () => void;
}

/** Built leaf resolves only the packaged guardian asset; source tests explicitly select a built asset. */
export function shellSupervisorAsset(): string {
  if (!import.meta.url.endsWith('.js')) throw new Error('shell_supervisor_asset_unavailable');
  const path = fileURLToPath(new URL('../platform/process/shell-supervisor.js', import.meta.url));
  if (!existsSync(path)) throw new Error('shell_supervisor_asset_unavailable');
  return path;
}
function object(value: Json): Record<string, Json> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_shell_input');
  return value;
}

/** Explicit assembly only. Factory/import never starts an external process. */
export function createShellJob(options: ShellJobOptions): JobDefinition {
  return shellJob(options);
}

/** Fixed macOS OS confinement; subprocess creation is denied, never silently unconfined. */
export function createMacosConfinedShellJob(
  options: ShellJobOptions & ConfinedPaths,
): JobDefinition {
  const supervisor = options.supervisorPath ?? shellSupervisorAsset();
  const bun = options.bunExecutable ?? process.execPath;
  const shell = options.shellExecutable ?? '/bin/sh';
  const prepare = captureConfinedLaunch(options, [supervisor, bun, shell]);
  return shellJob(options, prepare);
}

/** macOS host tools, inherited Seatbelt scope and a fresh launchd-owned descendant coalition. */
export function createMacosHostShellJob(options: ShellJobOptions & MacosHostPaths): JobDefinition {
  const supervisor = options.supervisorPath ?? shellSupervisorAsset();
  const prepare = captureMacosHostLaunch(options, [
    supervisor,
    options.bunExecutable ?? process.execPath,
    options.shellExecutable ?? '/bin/sh',
    ...(options.trustedExecutables ?? []),
  ]);
  return shellJob(
    {
      ...options,
      supervision: { kind: 'macos-launchd-coalition', controlBase: options.controlBase },
    },
    prepare,
  );
}

function shellJob(
  options: ShellJobOptions,
  prepare?: (command: string, shell: string, context: JobContext) => PreparedMacosShellLaunch,
): JobDefinition {
  const configuration = { ...options, env: { ...options.env } };
  const maximum = configuration.maxQueuedBytes ?? 256 * 1024;
  const grace = configuration.graceMs ?? 200;
  if (
    !isAbsolute(configuration.cwd) ||
    !Number.isSafeInteger(maximum) ||
    maximum < 1024 ||
    !Number.isSafeInteger(grace) ||
    grace < 0 ||
    grace > 5000 ||
    (configuration.supervision &&
      (process.platform !== 'darwin' ||
        configuration.supervision.kind !== 'macos-launchd-coalition' ||
        !isAbsolute(configuration.supervision.controlBase))) ||
    Object.values(configuration.env).some((value) => typeof value !== 'string')
  )
    throw new Error('invalid_shell_configuration');
  const states = new WeakMap<JobHandle, State>();
  function get(handle: JobHandle): State {
    const state = states.get(handle);
    if (!state) throw new Error('unknown_shell_handle');
    return state;
  }
  function enqueue(state: State, event: JobEvent): void {
    if (state.result && event.type !== 'terminal') return;
    if (event.type === 'output') {
      const bytes = Buffer.byteLength(event.content);
      if (!bytes) return;
      if (state.queuedBytes + bytes > maximum) {
        const existing = state.gaps.get(event.stream);
        if (existing && existing.event.type === 'output_dropped')
          existing.event.bytes = String(BigInt(existing.event.bytes) + BigInt(bytes));
        else {
          const item: QueueItem = {
            event: { type: 'output_dropped', stream: event.stream, bytes: String(bytes) },
            bytes: 0,
          };
          state.queue.push(item);
          state.gaps.set(event.stream, item);
        }
      } else {
        state.gaps.delete(event.stream);
        state.queue.push({ event, bytes });
        state.queuedBytes += bytes;
      }
    } else state.queue.push({ event, bytes: 0 });
    state.wake?.();
    state.wake = undefined;
  }
  function clearControlDisconnectTimer(state: State): void {
    if (state.controlDisconnectTimer) clearTimeout(state.controlDisconnectTimer);
    state.controlDisconnectTimer = undefined;
  }
  function finish(state: State, result: ToolResult, groupStopped: boolean): void {
    clearControlDisconnectTimer(state);
    if (groupStopped) {
      state.cleanup?.();
      state.cleanup = undefined;
      state.groupStopped = true;
      state.proveStop();
      state.signal.removeEventListener('abort', state.aborted);
      if (state.terminalTimer) clearTimeout(state.terminalTimer);
      state.terminalTimer = undefined;
    }
    if (state.result) return;
    if (!groupStopped) result = { ...result, outcome: 'outcome_unknown' };
    if (state.terminalTimer) clearTimeout(state.terminalTimer);
    state.terminalTimer = undefined;
    state.result = result;
    state.groupStopped = groupStopped;
    enqueue(state, { type: 'terminal', result, supervision: groupStopped ? 'ended' : 'unknown' });
    state.settle();
  }
  async function cancelState(state: State): Promise<StopConfirmation> {
    if (state.result && state.groupStopped)
      return {
        status: state.groupStopped ? 'already_finished' : 'unknown',
        details: { processGroupId: state.groupId ?? null },
      };
    if (state.brokerNeverStarted || state.startupCancellationProven) {
      try {
        // The original broker could not dispatch the business command. Retry only its cleanup.
        finish(
          state,
          state.result ??
            (state.startupCancellationProven
              ? { outcome: 'cancelled', content: 'Shell cancelled' }
              : { outcome: 'failed', content: 'Shell supervisor failed' }),
          true,
        );
        return { status: 'stopped', details: { processGroupId: null } };
      } catch {
        return { status: 'unknown', details: { processGroupId: null } };
      }
    }
    const brokerExited = state.process.exitCode !== null || state.process.signalCode !== null;
    if (brokerExited && !(configuration.supervision && state.readyEvidence))
      return { status: 'unknown', details: { processGroupId: state.groupId ?? null } };
    if (state.stopping) return state.stopping;
    state.stopping = (async () => {
      if (
        !brokerExited &&
        !state.pendingTerminal &&
        !state.controlDisconnected &&
        state.process.stdin?.writable
      )
        state.process.stdin.write(`${JSON.stringify({ type: 'cancel', nonce: state.nonce })}\n`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        state.stopped,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, grace + 4000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      return {
        status: state.result && state.groupStopped ? 'stopped' : 'unknown',
        details: {
          processGroupId: state.groupId ?? null,
          confirmedBySupervisor: state.groupStopped,
        },
      };
    })();
    return state.stopping;
  }
  return {
    id: 'shell.command',
    version: '1',
    description: 'POSIX shell process-group job with a private guardian',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 262144 },
        workdir: { type: 'string', minLength: 1, maxLength: 4096 },
      },
      required: ['command'],
      additionalProperties: false,
    },
    async start(input: Json, context: JobContext): Promise<JobHandle> {
      const { command, supervisor, bun, shell, workdir, asset } = (() => {
        try {
          if (process.platform !== 'darwin') throw new Error('shell_platform_unsupported');
          context.signal.throwIfAborted();
          const value = object(input);
          if (
            typeof value.command !== 'string' ||
            !value.command ||
            value.command.length > 262144 ||
            Object.keys(value).some((key) => !['command', 'workdir'].includes(key)) ||
            (value.workdir !== undefined &&
              (typeof value.workdir !== 'string' ||
                !value.workdir ||
                value.workdir.length > 4096 ||
                value.workdir.includes('\0')))
          )
            throw new Error('invalid_shell_input');
          const supervisor = configuration.supervisorPath ?? shellSupervisorAsset();
          const bun = configuration.bunExecutable ?? process.execPath;
          const shell = configuration.shellExecutable ?? '/bin/sh';
          if (![supervisor, bun, shell].every((path) => isAbsolute(path) && existsSync(path)))
            throw new Error('shell_supervisor_asset_unavailable');
          const workdir =
            value.workdir === undefined
              ? configuration.cwd
              : realpathSync(resolve(configuration.cwd, String(value.workdir)));
          if (!lstatSync(workdir).isDirectory() || (prepare && workdir !== configuration.cwd))
            throw new Error('invalid_shell_input');
          return { command: value.command, supervisor, bun, shell, workdir, asset: spawnAsset() };
        } catch (error) {
          // This boundary has not prepared a temp, called a host resolver, or spawned a broker.
          const code = context.signal.aborted
            ? 'shell_start_cancelled'
            : error instanceof Error &&
                [
                  'shell_platform_unsupported',
                  'invalid_shell_input',
                  'shell_supervisor_asset_unavailable',
                ].includes(error.message)
              ? error.message
              : 'shell_preparation_failed';
          throw new JobStartError(undefined, code, { cause: error });
        }
      })();
      const trusted = startPhase('worker', () =>
        configuration.trustedWorkerLaunch?.(command, context),
      );
      const confined = startPhase('prepare', () => prepare?.(command, shell, context));
      if (confined?.prepareView || (confined?.prepareInputs && !trusted)) {
        let preparingInputs = false;
        try {
          if (confined.prepareView) await confined.prepareView(context.signal);
          if (confined.prepareInputs && !trusted) {
            preparingInputs = true;
            await confined.prepareInputs();
          }
          context.signal.throwIfAborted();
        } catch (cause) {
          confined.cleanup();
          throw new JobStartError(
            undefined,
            context.signal.aborted
              ? 'shell_start_cancelled'
              : preparingInputs
                ? 'shell_input_changed'
                : 'project_view_unavailable',
            { cause },
          );
        }
      }
      const gui = confined?.hostScope?.gui;
      const aqua =
        gui ||
        (confined?.recoveryGrant?.kind === 'native' &&
          confined.recoveryGrant.macosSession === 'current_user_login');
      const collection =
        confined &&
        !confined.recoveryGrant &&
        !confined.prepareView &&
        configuration.outputCollection
          ? await prepareShellOutputCollection(
              configuration.outputCollection,
              context,
              confined,
              confined.scratch && !trusted ? command : undefined,
            )
          : undefined;
      let proxy: Awaited<ReturnType<typeof publicEgress>> | undefined;
      if (confined?.bindEgress) {
        try {
          proxy = await publicEgress(context.signal);
          confined.bindEgress(proxy.port);
        } catch (cause) {
          proxy?.dispose();
          if (!collection) confined.cleanup();
          throw new JobStartError(undefined, 'egress_unavailable', { cause });
        }
      }
      const launch = confined ?? {
        executable: shell,
        argv: ['-c', command],
        cwd: workdir,
      };
      const launchEnv = confined?.desktopEnv ?? {
        ...(trusted?.env ?? configuration.env),
        ...collection?.env,
        ...(confined?.recoveryOutput ? { KITE_OUTPUT_DIR: confined.recoveryOutput } : {}),
      };
      const env = confined
        ? Object.fromEntries(
            Object.entries(launchEnv).filter(
              ([key]) =>
                !/^(?:DYLD_|LD_|BASH_ENV$|ENV$|ZDOTDIR$|NODE_OPTIONS$|BUN_OPTIONS$)/.test(key),
            ),
          )
        : launchEnv;
      const childEnv = confined
        ? {
            ...env,
            ...(proxy
              ? {
                  http_proxy: proxy.url,
                  https_proxy: proxy.url,
                  HTTP_PROXY: proxy.url,
                  HTTPS_PROXY: proxy.url,
                  NO_PROXY: '',
                  no_proxy: '',
                }
              : {}),
            // Scratch intentionally strips HOME. A separately reviewed native
            // launch needs the account's home for OS services such as Keychain.
            ...(confined.preserveHostHome
              ? confined.recoveryGrant?.kind === 'native' && !env.HOME
                ? { HOME: userInfo().homedir }
                : {}
              : { HOME: confined.temp }),
            ...(confined.scratch ? { KITE_SCRATCH_DIR: confined.scratch.root.canonical } : {}),
            TMPDIR: confined.temp,
            TMP: confined.temp,
            TEMP: confined.temp,
          }
        : env;
      if (confined && !confined.preserveHostHome && !trusted && !gui)
        usePrivateCaches(childEnv, confined.temp);
      let releaseScratch: (() => void) | undefined;
      let proc: ChildProcess;
      try {
        if (collection?.documentBasesForPublish) {
          if (!confined?.bindDocumentBases)
            throw new JobStartError(undefined, 'document_source_unavailable');
          confined.bindDocumentBases(collection.documentBasesForPublish);
        }
        releaseScratch = startPhase('scratch', () =>
          confined?.scratch?.acquire(context.executionId),
        );
        proc = spawnSupervisor(
          () =>
            spawn(bun, [...(trusted?.bunFlags ?? []), supervisor], {
              cwd: workdir,
              env: runtimeEnvironment(bun, launchEnv),
              detached: true,
              stdio: ['pipe', 'pipe', 'pipe'],
            }),
          context.signal,
        );
      } catch (error) {
        try {
          releaseScratch?.();
          proxy?.dispose();
          if (!collection) confined?.cleanup();
        } catch (cleanup) {
          const cause = new AggregateError([error, cleanup], 'shell_start_cleanup_unconfirmed');
          startCode('cleanup', cause);
          throw new AgentError('shell_start_cleanup_unconfirmed', undefined, false, { cause });
        }
        if (error instanceof AgentError || error instanceof JobStartError) throw error;
        const code = startCode('spawn', error);
        throw new JobStartError(
          undefined,
          context.signal.aborted ? 'shell_start_cancelled' : code,
          { cause: error },
        );
      }
      let settle!: () => void;
      let proveStop!: () => void;
      let acknowledge!: () => void;
      let rejectReady!: (error: Error) => void;
      const nonce = crypto.randomUUID();
      const state: State = {
        nonce,
        process: proc,
        cleanup: () => {
          releaseScratch?.();
          proxy?.dispose();
          if (!collection) confined?.cleanup();
        },
        queue: [],
        queuedBytes: 0,
        gaps: new Map(),
        observed: false,
        groupStopped: false,
        terminal: new Promise((resolve) => {
          settle = resolve;
        }),
        settle: () => {
          proxy?.dispose();
          settle();
        },
        stopped: new Promise((resolve) => {
          proveStop = resolve;
        }),
        proveStop: () => proveStop(),
        ready: new Promise((resolve, reject) => {
          acknowledge = resolve;
          rejectReady = reject;
        }),
        acknowledge: () => acknowledge(),
        rejectReady: (error) => rejectReady(error),
        signal: context.signal,
        aborted: () => {
          void cancelState(state).catch(() => {});
        },
      };
      const handle: JobHandle = {
        get reference() {
          return {
            nonce,
            ...(collection?.documentOrigin
              ? { documentOrigin: collection.documentOrigin }
              : collection?.outputIdentity
                ? { outputDirectoryOnly: true }
                : {}),
            processGroupId: state.groupId ?? null,
            supervisorPid: proc.pid ?? null,
            ...(state.readyEvidence
              ? {
                  launchdGuardianPid: state.readyEvidence.guardian.pid,
                  ownedProcesses: copyShellProcessEvidence(state.readyEvidence) as unknown as Json,
                }
              : {}),
            ...(state.coalitionId ? { coalitionId: state.coalitionId } : {}),
            executionId: context.executionId,
            ...(confined
              ? {
                  confinement: {
                    backend: gui
                      ? 'macos-gui-user-process'
                      : confined.recoveryGrant?.kind === 'native'
                        ? 'macos-user-process'
                        : 'macos-seatbelt',
                    ...(confined.recoveryGrant ? { recoveryGrant: confined.recoveryGrant } : {}),
                    ...(confined.profileDigest ? { profileDigest: confined.profileDigest } : {}),
                    subprocesses: configuration.supervision ? 'coalition_owned' : 'denied',
                    ...confined.hostScope,
                    ...(confined.networkAccess ? { networkAccess: confined.networkAccess } : {}),
                  },
                }
              : {}),
          };
        },
      };
      // One output allocation belongs to the Job, never one per process.
      if (
        confined?.hostScope &&
        !gui &&
        !confined.hasSelectedInputs &&
        !confined.recoveryGrant &&
        (!collection ||
          (collection.outputIdentity &&
            !collection.privateInputs &&
            !collection.documentOrigin &&
            collection.outputIdentity.canonical === resolve(confined.temp, 'out')))
      )
        bindRecoveryTemp(handle, confined.temp, collection?.outputIdentity, confined.installations);
      states.set(handle, state);
      void state.ready.catch(() => {});
      context.signal.addEventListener('abort', state.aborted, { once: true });
      let buffer = '';
      let brokerFrames = 0;
      let startupCancelled = false;
      let spawnTooLarge = false;
      let stdoutEnded = false;
      proc.stdin!.on('error', () => {
        const disconnected = () =>
          finish(
            state,
            { outcome: 'outcome_unknown', content: 'Shell supervisor control disconnected' },
            false,
          );
        if (state.controlDisconnected || state.result) return;
        state.controlDisconnected = true;
        if (state.groupId !== undefined) {
          // The original supervisor's authenticated stdout can still prove its
          // terminal after losing stdin. Keep that exact observer, without writing
          // another control request or relaxing any terminal/cleanup proof.
          if (!state.pendingTerminal)
            state.controlDisconnectTimer = setTimeout(disconnected, grace + 4000);
          return;
        }
        disconnected();
        state.rejectReady(new Error('shell_supervisor_disconnected'));
      });
      proc.stdout!.setEncoding('utf8');
      proc.stdout!.once('end', () => {
        stdoutEnded = true;
      });
      proc.stdout!.on('data', (chunk: string) => {
        buffer += chunk;
        if (buffer.length > 512 * 1024) {
          brokerFrames++;
          buffer = '';
          finish(
            state,
            { outcome: 'outcome_unknown', content: 'Shell supervisor output exceeded frame limit' },
            false,
          );
          state.rejectReady(new Error('shell_supervisor_protocol_invalid'));
          void cancelState(state).catch(() => {});
          return;
        }
        while (buffer.includes('\n')) {
          const boundary = buffer.indexOf('\n');
          const line = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 1);
          brokerFrames++;
          try {
            const frame = JSON.parse(line) as Record<string, unknown>;
            if (frame.nonce !== nonce) throw new Error('invalid_private_identity');
            if (startupCancelled || spawnTooLarge)
              throw new Error('invalid_private_frame_after_start');
            if (frame.type === 'start_cancelled') {
              if (
                !configuration.supervision ||
                !state.stopping ||
                brokerFrames !== 1 ||
                proc.pid === undefined ||
                frame.brokerPid !== proc.pid ||
                Object.keys(frame).length !== 3
              )
                throw new Error('invalid_private_start_cancellation');
              startupCancelled = true;
              continue;
            }
            if (
              frame.type === 'ready' &&
              Number.isSafeInteger(frame.processGroupId) &&
              Number(frame.processGroupId) > 1
            ) {
              if (configuration.supervision) {
                if (
                  typeof frame.coalitionId !== 'string' ||
                  !/^[1-9][0-9]{0,19}$/.test(frame.coalitionId) ||
                  BigInt(frame.coalitionId) > 18446744073709551615n
                )
                  throw Error('invalid_private_coalition');
                const evidence = decodeShellProcessEvidence(
                  {
                    version: 1,
                    coverage: 'shell-owned-coalition',
                    binding: frame.binding,
                    ownerPid: process.pid,
                    broker: { ...(frame.broker as object), exit: null, kernelState: 'unavailable' },
                    guardian: frame.guardian,
                    root: frame.nativeRoot,
                    coalition: {
                      id: frame.coalitionId,
                      guardianUniqueId: (frame.coalition as { uniqueId?: string })?.uniqueId,
                      guardianPidVersion: (frame.coalition as { pidVersion?: number })?.pidVersion,
                      claimTaskCount: 1,
                      terminalTaskCount: null,
                      processTreeStopped: false,
                      label: (frame.registration as { label?: string })?.label,
                      domain: (frame.registration as { domain?: string })?.domain,
                      registrationRemoved: false,
                    },
                  },
                  { sessionId: context.sessionId, executionId: context.executionId, nonce },
                  process.pid,
                );
                if (
                  !evidence ||
                  evidence.coalition.domain !== `${aqua ? 'gui' : 'user'}/${process.getuid!()}` ||
                  evidence.broker.pid !== proc.pid ||
                  evidence.guardian.pid !== frame.supervisorPid ||
                  evidence.root.identity.pid !== frame.processGroupId ||
                  (frame.coalition as { pid?: number })?.pid !== evidence.guardian.pid ||
                  (frame.coalition as { coalitionId?: string })?.coalitionId !==
                    frame.coalitionId ||
                  (frame.registration as { removed?: boolean })?.removed !== false
                )
                  throw Error('invalid_private_process_evidence');
                state.evidence = evidence;
                state.readyEvidence = evidence;
                state.coalitionId = frame.coalitionId;
              }
              state.groupId = Number(frame.processGroupId);
              state.acknowledge();
            } else if (
              frame.type === 'output' &&
              ['stdout', 'stderr'].includes(String(frame.stream)) &&
              typeof frame.content === 'string' &&
              Buffer.byteLength(frame.content) <= 32 * 1024
            )
              enqueue(state, {
                type: 'output',
                stream: frame.stream as 'stdout' | 'stderr',
                content: frame.content,
              });
            else if (
              frame.type === 'terminal' &&
              ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
                String(frame.outcome),
              ) &&
              typeof frame.groupStopped === 'boolean'
            ) {
              const hasFailure =
                frame.failureCode !== undefined || frame.failureErrno !== undefined;
              if (
                hasFailure &&
                (!['failed', 'outcome_unknown'].includes(String(frame.outcome)) ||
                  typeof frame.failureCode !== 'string' ||
                  !/^[a-zA-Z0-9_]{1,128}$/.test(frame.failureCode) ||
                  (frame.failureErrno !== null && !Number.isSafeInteger(frame.failureErrno)))
              )
                throw Error('invalid_private_shell_failure');
              if (configuration.supervision && state.pendingTerminal) continue;
              // A rejected posix_spawn has no root identity. Require the authenticated
              // guardian's sole failure receipt, registration removal and clean broker EOF.
              if (
                configuration.supervision &&
                brokerFrames === 1 &&
                frame.failureCode === 'E2BIG' &&
                frame.failureErrno === 7 &&
                frame.outcome === 'failed' &&
                frame.exitCode === null &&
                frame.groupStopped === true &&
                frame.coalitionId === undefined &&
                frame.nativeRoot === undefined &&
                frame.registrationRemoved === true &&
                (frame.registration as { removed?: boolean })?.removed === true
              ) {
                spawnTooLarge = true;
                continue;
              }
              if (
                configuration.supervision &&
                frame.groupStopped &&
                frame.coalitionId !== state.coalitionId
              )
                throw Error('invalid_private_coalition');
              const result: ToolResult = {
                outcome: frame.outcome as ToolResult['outcome'],
                content: `Shell ${frame.outcome}`,
                details: {
                  ...(frame.groupStopped &&
                  typeof frame.exitCode === 'number' &&
                  Number.isSafeInteger(frame.exitCode) &&
                  !hasFailure &&
                  (frame.outcome === 'succeeded' || frame.outcome === 'failed')
                    ? {
                        executionCwd: launch.cwd,
                      }
                    : {}),
                  exitCode: typeof frame.exitCode === 'number' ? frame.exitCode : null,
                  processGroupId: state.groupId ?? null,
                  groupStopped: frame.groupStopped,
                  forced: frame.forced === true,
                  ...(hasFailure
                    ? {
                        supervisorFailure: frame.failureCode as string,
                        supervisorErrno: frame.failureErrno as number | null,
                      }
                    : {}),
                  ...(state.coalitionId
                    ? { coalitionId: state.coalitionId, processTreeStopped: frame.groupStopped }
                    : {}),
                },
              };
              if (configuration.supervision) {
                const original = state.evidence;
                const evidence =
                  original &&
                  decodeShellProcessEvidence(
                    {
                      ...original,
                      guardian: frame.guardian,
                      root: frame.nativeRoot,
                      coalition: {
                        ...original.coalition,
                        processTreeStopped: frame.processTreeStopped === true,
                        terminalTaskCount: frame.terminalTaskCount ?? null,
                        registrationRemoved: frame.registrationRemoved === true,
                      },
                    },
                    original.binding,
                    process.pid,
                  );
                if (
                  !evidence ||
                  frame.groupStopped !== evidence.coalition.processTreeStopped ||
                  JSON.stringify(evidence.root.identity) !==
                    JSON.stringify(original!.root.identity) ||
                  JSON.stringify(evidence.guardian.birth) !==
                    JSON.stringify(original!.guardian.birth) ||
                  evidence.guardian.pid !== original!.guardian.pid ||
                  JSON.stringify(frame.binding) !== JSON.stringify(original!.binding) ||
                  (frame.coalition as { uniqueId?: string })?.uniqueId !==
                    original!.coalition.guardianUniqueId ||
                  (frame.coalition as { pidVersion?: number })?.pidVersion !==
                    original!.coalition.guardianPidVersion ||
                  (frame.coalition as { coalitionId?: string })?.coalitionId !==
                    original!.coalition.id ||
                  (frame.registration as { label?: string })?.label !== original!.coalition.label ||
                  (frame.registration as { domain?: string })?.domain !==
                    original!.coalition.domain ||
                  (frame.registration as { removed?: boolean })?.removed !== true
                )
                  throw Error('invalid_private_process_evidence');
                state.evidence = evidence;
                state.pendingTerminal = result;
                // The validated terminal now has its own existing broker-close deadline.
                clearControlDisconnectTimer(state);
                state.terminalTimer ??= setTimeout(() => {
                  proc.stdin!.end();
                  finish(
                    state,
                    {
                      ...result,
                      details: {
                        ...(result.details as Record<string, Json>),
                        ownedProcesses: copyShellProcessEvidence(evidence) as unknown as Json,
                      },
                    },
                    false,
                  );
                }, grace + 4000);
              } else finish(state, result, frame.groupStopped);
              state.acknowledge();
            } else throw new Error('invalid_private_frame');
          } catch {
            finish(
              state,
              { outcome: 'outcome_unknown', content: 'Shell supervisor protocol invalid' },
              false,
            );
            state.rejectReady(new Error('shell_supervisor_protocol_invalid'));
            void cancelState(state).catch(() => {});
          }
        }
      });
      // Internal diagnostics are bounded by immediate draining; they are not business output.
      proc.stderr!.resume();
      proc.on('error', (cause) => {
        // No PID from this original spawn error certifies that no broker was created.
        if (proc.pid === undefined) state.brokerNeverStarted = true;
        let code = startCode(proc.pid === undefined ? 'spawn' : 'supervisor', cause);
        try {
          finish(
            state,
            { outcome: 'failed', content: 'Shell supervisor failed' },
            state.brokerNeverStarted === true,
          );
        } catch {
          // Preserve the original cleanup and handle until cleanup is actually confirmed.
          code = 'shell_start_cleanup_unconfirmed';
          finish(state, { outcome: 'outcome_unknown', content: code }, false);
        }
        state.rejectReady(new Error(code, { cause }));
      });
      superviseProcess(proc, (exit) => {
        state.brokerExit = exit ?? undefined;
        if (
          (startupCancelled || spawnTooLarge) &&
          brokerFrames === 1 &&
          !buffer.length &&
          stdoutEnded &&
          state.brokerExit?.code === 0 &&
          state.brokerExit.signal === null
        ) {
          if (spawnTooLarge) {
            try {
              finish(
                state,
                {
                  outcome: 'failed',
                  content:
                    'Shell arguments and environment exceed the operating system limit (E2BIG)',
                  details: { supervisorFailure: 'E2BIG', supervisorErrno: 7, exitCode: null },
                },
                true,
              );
              state.acknowledge();
            } catch {
              finish(
                state,
                { outcome: 'outcome_unknown', content: 'shell_start_cleanup_unconfirmed' },
                false,
              );
              state.rejectReady(new Error('shell_start_cleanup_unconfirmed'));
            }
            return;
          }
          state.startupCancellationProven = true;
          try {
            finish(state, { outcome: 'cancelled', content: 'Shell cancelled' }, true);
          } catch {
            finish(
              state,
              { outcome: 'outcome_unknown', content: 'shell_start_cleanup_unconfirmed' },
              false,
            );
          }
          state.rejectReady(
            new Error(
              state.groupStopped ? 'shell_start_cancelled' : 'shell_start_cleanup_unconfirmed',
            ),
          );
          return;
        }
        if (configuration.supervision && state.pendingTerminal && state.evidence) {
          const snapshot = copyShellProcessEvidence({
            ...state.evidence,
            broker: {
              ...state.evidence.broker,
              exit: state.brokerExit ?? null,
              kernelState: ownedProcessKernelState(state.evidence.broker),
            },
          });
          const evidence = decodeShellProcessEvidence(
            snapshot,
            state.evidence.binding,
            process.pid,
          );
          const stopped = !!evidence && shellProcessEvidenceEnded(evidence);
          const result = {
            ...state.pendingTerminal,
            details: {
              ...(state.pendingTerminal.details as Record<string, Json>),
              ...(confined?.prepareView ? { projectCopy: true } : {}),
              ...(evidence
                ? { ownedProcesses: evidence as unknown as Json }
                : { ownedProcessesUnavailable: 'shell_owned_process_evidence_unavailable' }),
            },
          };
          if (
            stopped &&
            !state.result &&
            (result.outcome === 'succeeded' || result.outcome === 'failed') &&
            confined?.settleView
          ) {
            // The broker is reaped. Do not let a broker-close timer race the
            // final baseline checks, publication or compensation.
            if (state.terminalTimer) clearTimeout(state.terminalTimer);
            clearControlDisconnectTimer(state);
            let revisions: Record<string, string> | undefined;
            const details = () => ({
              ...result.details,
              ...(revisions ? { projectRevisions: revisions } : {}),
            });
            // A nonzero process can only be inspected. Preserve its own exit
            // status even if the discarded private view is unreadable.
            const mode = result.outcome === 'succeeded' ? 'commit' : 'inspect';
            void confined
              .settleView(mode, (observed) => {
                revisions = observed;
              })
              .then(
                () => finish(state, { ...result, details: details() }, true),
                (error) => {
                  if (mode === 'inspect') return finish(state, result, true);
                  const unknown =
                    error instanceof Error && error.message === 'project_outcome_unknown';
                  const code = unknown
                    ? 'project_outcome_unknown'
                    : context.signal.aborted
                      ? 'project_cancelled'
                      : 'project_changes_not_published';
                  finish(
                    state,
                    {
                      ...result,
                      outcome: unknown
                        ? 'outcome_unknown'
                        : context.signal.aborted
                          ? 'cancelled'
                          : 'failed',
                      content: code,
                      details: {
                        ...details(),
                        code,
                        ...(code === 'project_changes_not_published'
                          ? { publicationFailure: publicationFailure(error) }
                          : {}),
                      },
                    },
                    true,
                  );
                },
              );
          } else finish(state, result, stopped);
          return;
        }
        finish(
          state,
          { outcome: 'outcome_unknown', content: 'Shell supervisor ended without confirmation' },
          false,
        );
        state.rejectReady(new Error('shell_supervisor_disconnected'));
      });
      const timer = setTimeout(
        () => {
          // Keep the original channel alive for a late ready/terminal stop proof.
          finish(
            state,
            { outcome: 'outcome_unknown', content: 'shell_supervisor_start_timeout' },
            false,
          );
          state.rejectReady(new Error('shell_supervisor_start_timeout'));
          void cancelState(state).catch(() => {});
        },
        configuration.supervision ? MACOS_SHELL_START_TIMEOUT_MS : 5000,
      );
      try {
        proc.stdin!.write(
          `${JSON.stringify({
            type: 'start',
            spawnAsset: asset,
            nonce,
            ...(configuration.supervision
              ? { sessionId: context.sessionId, executionId: context.executionId }
              : {}),
            executable: launch.executable,
            argv: launch.argv,
            identities: confined?.identities,
            runtimeTemp: collection || confined?.settleView ? undefined : confined?.runtimeTemp,
            profileDigest: confined?.profileDigest,
            ...(aqua ? { gui: true } : {}),
            cwd: launch.cwd,
            env: childEnv,
            graceMs: grace,
            ...(configuration.supervision
              ? {
                  supervision: configuration.supervision.kind,
                  controlBase: configuration.supervision.controlBase,
                }
              : {}),
          })}\n`,
        );
        await state.ready;
      } catch (error) {
        if (!state.result)
          finish(
            state,
            { outcome: 'outcome_unknown', content: 'Shell supervisor start failed' },
            false,
          );
        void cancelState(state).catch(() => {});
        throw new JobStartError(
          state.brokerNeverStarted && state.groupStopped ? undefined : handle,
          error instanceof Error ? error.message : 'shell_supervisor_failed',
          { cause: error },
        );
      } finally {
        clearTimeout(timer);
      }
      return handle;
    },
    async *observe(handle: JobHandle): AsyncIterable<JobEvent> {
      const state = get(handle);
      if (state.observed) throw new Error('shell_observer_already_attached');
      state.observed = true;
      while (true) {
        if (!state.queue.length)
          await new Promise<void>((resolve) => {
            state.wake = resolve;
          });
        const item = state.queue.shift();
        if (!item) continue;
        state.queuedBytes -= item.bytes;
        if (item.event.type === 'output_dropped' && state.gaps.get(item.event.stream) === item)
          state.gaps.delete(item.event.stream);
        yield item.event;
        if (item.event.type === 'terminal') return;
      }
    },
    async cancel(handle) {
      return cancelState(get(handle));
    },
    async dispose(handle) {
      const state = get(handle);
      if (state.disposed) return state.disposed;
      state.disposed = (async () => {
        const confirmation = await cancelState(state);
        if (confirmation.status !== 'stopped' && confirmation.status !== 'already_finished')
          throw new Error('shell_owned_cleanup_unconfirmed');
        state.process.stdin?.end();
        state.signal.removeEventListener('abort', state.aborted);
        state.queue = state.queue.filter((item) => item.event.type === 'terminal');
        state.queuedBytes = 0;
        state.gaps.clear();
      })();
      try {
        await state.disposed;
      } catch (error) {
        state.disposed = undefined;
        throw error;
      }
    },
  };
}
