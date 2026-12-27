import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { SpawnAsset } from '../../files-native-binding';
import {
  type LaunchIdentity,
  removeRuntimeTemp,
  verifyLaunchIdentities,
} from '../../jobs/launch-identity';
import { isolatedNodeRuntimeArgument } from '../runtime';
import {
  connectLaunchdControl,
  LaunchdStartupCancelled,
  removeLaunchdRegistration,
  startLaunchdSupervisor,
} from './darwin-launchd-supervisor';
import { type DarwinOwnedChild, startDarwinOwnedChild } from './darwin-owned-child';
import { claimDarwinOwnedCoalition } from './darwin-owned-coalition';
import { observeOwnedProcessIdentity, ownedProcessKernelState } from './owned-process-observation';

interface Request {
  spawnAsset: SpawnAsset;
  nonce: string;
  sessionId?: string;
  executionId?: string;
  executable: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  graceMs: number;
  identities?: LaunchIdentity[];
  runtimeTemp?: LaunchIdentity;
  profileDigest?: string;
  gui?: true;
  supervision?: 'macos-launchd-coalition';
  controlBase?: string;
}
const MAX_FRAME = 1024 * 1024;
const trustedWorkerRuntime = process.versions.electron
  ? process.execArgv.length === 1 && process.execArgv[0] === isolatedNodeRuntimeArgument
  : process.execArgv.length === 2 &&
    process.execArgv[0] === '--no-env-file' &&
    process.execArgv[1]?.startsWith('--config=/');
const launchdOwned = process.argv[2] === '--launchd-owned';
const coalition = launchdOwned ? claimDarwinOwnedCoalition() : undefined;
const launchdControl = launchdOwned ? await connectLaunchdControl(process.argv[3]!) : undefined;
const incoming = launchdControl?.socket ?? process.stdin;
const outgoing = launchdControl?.socket ?? process.stdout;
const brokerIdentity = launchdOwned ? undefined : observeOwnedProcessIdentity(process.pid);
let bridge: Awaited<ReturnType<typeof startLaunchdSupervisor>> | undefined;
let bridgeStarting: Promise<void> | undefined;
const bridgeStartup = new AbortController();
let request: Request | undefined;
let child: Pick<ChildProcess, 'pid' | 'stdout' | 'stderr'> | undefined;
let ownedChild: DarwinOwnedChild | undefined;
let buffer = '';
let closing: Promise<void> | undefined;
let parentGone = false;
let childExit: Promise<number | null> | undefined;
let outputDrain: Promise<unknown> | undefined;
let outputFailure: { code: string; errno: number | null } | undefined;
const pendingSends = new Set<() => void>();

function disconnectParent(): void {
  parentGone = true;
  for (const settle of pendingSends) settle();
  pendingSends.clear();
  void stop();
}

async function send(frame: object): Promise<void> {
  if (parentGone) return;
  await new Promise<void>((resolve) => {
    const settle = () => {
      pendingSends.delete(settle);
      resolve();
    };
    pendingSends.add(settle);
    outgoing.write(`${JSON.stringify({ nonce: request?.nonce, ...frame })}\n`, (error) => {
      if (error) disconnectParent();
      settle();
    });
  });
}
outgoing.on('error', disconnectParent);
incoming.setEncoding('utf8');
incoming.on('data', (chunk: string) => {
  buffer += chunk;
  while (true) {
    const boundary = buffer.indexOf('\n');
    // The private first frame may contain an arbitrarily large Shell environment.
    // Keep subsequent controls bounded even when coalesced with that frame.
    if (request && (boundary < 0 ? buffer.length : boundary) > MAX_FRAME) return disconnectParent();
    if (boundary < 0) return;
    const line = buffer.slice(0, boundary);
    buffer = buffer.slice(boundary + 1);
    try {
      const frame = JSON.parse(line) as Record<string, unknown>;
      if (!request) {
        if (
          frame.type !== 'start' ||
          (line.length > MAX_FRAME && JSON.stringify({ ...frame, env: {} }).length > MAX_FRAME) ||
          !frame.spawnAsset ||
          typeof frame.nonce !== 'string' ||
          typeof frame.executable !== 'string' ||
          !frame.executable.startsWith('/') ||
          !Array.isArray(frame.argv) ||
          frame.argv.length > 256 ||
          frame.argv.some((value) => typeof value !== 'string' || value.includes('\0')) ||
          typeof frame.cwd !== 'string' ||
          typeof frame.env !== 'object' ||
          !frame.env ||
          Array.isArray(frame.env) ||
          Object.values(frame.env).some((value) => typeof value !== 'string') ||
          !Number.isSafeInteger(frame.graceMs) ||
          Number(frame.graceMs) < 0 ||
          Number(frame.graceMs) > 5000 ||
          (frame.supervision !== undefined && frame.supervision !== 'macos-launchd-coalition') ||
          (frame.gui !== undefined &&
            (frame.gui !== true ||
              frame.profileDigest !== undefined ||
              frame.supervision !== 'macos-launchd-coalition' ||
              !Array.isArray(frame.identities))) ||
          (launchdControl &&
            launchdControl.registration.domain.startsWith('gui/') !== (frame.gui === true)) ||
          (frame.supervision === 'macos-launchd-coalition' &&
            (typeof frame.controlBase !== 'string' ||
              !frame.controlBase.startsWith('/') ||
              typeof frame.sessionId !== 'string' ||
              !frame.sessionId ||
              typeof frame.executionId !== 'string' ||
              !frame.executionId)) ||
          (launchdOwned && frame.supervision !== 'macos-launchd-coalition') ||
          process.platform === 'win32'
        )
          throw new Error('invalid_private_start');
        request = frame as unknown as Request;
        void start();
      } else if (frame.type === 'cancel' && frame.nonce === request.nonce) void stop();
      else throw new Error('invalid_private_control');
    } catch {
      return disconnectParent();
    }
  }
});
incoming.on('end', disconnectParent);
incoming.on('error', disconnectParent);
process.on('SIGTERM', disconnectParent);

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
async function waitGroup(pid: number, milliseconds: number): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (groupAlive(pid) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  return !groupAlive(pid);
}
async function terminateGroup(pid: number): Promise<{ confirmed: boolean; forced: boolean }> {
  if (!groupAlive(pid)) return { confirmed: true, forced: false };
  try {
    process.kill(-pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
      return { confirmed: false, forced: false };
  }
  if (await waitGroup(pid, request?.graceMs ?? 200)) return { confirmed: true, forced: false };
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
      return { confirmed: false, forced: true };
  }
  return { confirmed: await waitGroup(pid, 2000), forced: true };
}
async function drain(stream: Readable, name: 'stdout' | 'stderr'): Promise<void> {
  const decoder = new TextDecoder('utf-8', { fatal: trustedWorkerRuntime });
  async function output(text: string) {
    let piece = '';
    let bytes = 0;
    for (const character of text) {
      const size = Buffer.byteLength(character);
      if (bytes + size > 32 * 1024) {
        await send({ type: 'output', stream: name, content: piece });
        piece = '';
        bytes = 0;
      }
      piece += character;
      bytes += size;
    }
    if (piece) await send({ type: 'output', stream: name, content: piece });
  }
  try {
    for await (const chunk of stream)
      await output(decoder.decode(chunk as Uint8Array, { stream: true }));
    await output(decoder.decode());
  } finally {
    stream.destroy();
  }
}
async function start(): Promise<void> {
  const input = request!;
  if (input.supervision === 'macos-launchd-coalition' && !launchdOwned) {
    bridgeStarting = (async () => {
      bridge = await startLaunchdSupervisor({
        frame: input as unknown as Record<string, unknown>,
        controlBase: input.controlBase!,
        ...(input.gui ? { aqua: true as const } : {}),
        includeRegistration: true,
        startSignal: bridgeStartup.signal,
        // The only caller which supplies these exact interpreter flags is the
        // trusted worker Job resolver. Preserve them across the launchd hop;
        // env -i in the launcher excludes launchd's ambient preload variables.
        ...(trustedWorkerRuntime
          ? {
              trustedRuntime: {
                bunFlags: [...process.execArgv],
                env: Object.fromEntries(
                  Object.entries(process.env).filter(
                    (entry): entry is [string, string] => typeof entry[1] === 'string',
                  ),
                ),
              },
            }
          : {}),
        cancelled: () => parentGone,
        async onFrame(frame) {
          if (frame.type === 'start_cancelled') throw Error('invalid_private_guardian_frame');
          if (frame.type === 'ready') await send({ ...frame, broker: brokerIdentity });
          else if (frame.type === 'terminal' && frame.guardian) {
            const guardian = frame.guardian as ReturnType<typeof observeOwnedProcessIdentity>;
            await send({
              ...frame,
              guardian: { ...guardian, kernelState: ownedProcessKernelState(guardian) },
            });
          } else await send(frame);
        },
      });
      if (parentGone) bridge.stop();
    })();
    try {
      await bridgeStarting;
      await bridge!.finished;
      process.exit(0);
    } catch (error) {
      if (error instanceof LaunchdStartupCancelled) {
        await send({ type: 'start_cancelled', brokerPid: process.pid });
        process.exit(0);
      }
      await send({
        type: 'terminal',
        outcome: 'outcome_unknown',
        exitCode: null,
        groupStopped: false,
      });
      process.exit(125);
    }
  }
  try {
    if (input.identities) verifyLaunchIdentities(input.identities);
    if (
      input.profileDigest &&
      (input.executable !== '/usr/bin/sandbox-exec' ||
        input.argv[0] !== '-p' ||
        createHash('sha256')
          .update(input.argv[1] ?? '')
          .digest('hex') !== input.profileDigest)
    )
      throw Error('confined_profile_changed');
    if (process.platform === 'darwin') {
      ownedChild = startDarwinOwnedChild({
        asset: input.spawnAsset,
        executable: input.executable,
        argv: input.argv,
        cwd: input.cwd,
        env: input.env,
      });
      child = ownedChild;
      childExit = ownedChild.exited;
    } else {
      const spawned = spawn(input.executable, input.argv, {
        cwd: input.cwd,
        env: input.env,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = spawned;
      childExit = new Promise((resolve) => {
        spawned.once('exit', (code) => resolve(code));
        spawned.once('error', () => resolve(null));
      });
      await new Promise<void>((resolve, reject) => {
        spawned.once('spawn', resolve);
        spawned.once('error', reject);
      });
    }
    const processChild = child;
    await send({
      type: 'ready',
      processGroupId: processChild.pid,
      supervisorPid: process.pid,
      ...(coalition && ownedChild
        ? {
            coalitionId: coalition.id,
            coalition: coalition.identity,
            binding: {
              sessionId: input.sessionId,
              executionId: input.executionId,
              nonce: input.nonce,
            },
            guardian: {
              ...observeOwnedProcessIdentity(process.pid),
              exit: null,
              kernelState: 'alive',
            },
            nativeRoot: ownedChild.readProcessEvidence(),
          }
        : {}),
    });
    const drains = [drain(processChild.stdout!, 'stdout'), drain(processChild.stderr!, 'stderr')];
    // A failed stream must not abandon the other owned drain or masquerade as
    // a user cancellation. Keep the first failure through the shared cleanup.
    outputDrain = Promise.allSettled(
      drains.map((pending) =>
        pending.catch((error: unknown) => {
          const code =
            error instanceof Error && /^[a-zA-Z0-9_]{1,128}$/.test(error.message)
              ? error.message
              : 'shell_output_read_failed';
          const errno = (error as { errno?: unknown } | null)?.errno;
          outputFailure ??= {
            code,
            errno: typeof errno === 'number' && Number.isSafeInteger(errno) ? errno : null,
          };
          void close('failed', null, true);
        }),
      ),
    );
    const code = await childExit;
    // A shell can exit with background descendants. Its terminal includes group cleanup, not pid-only exit.
    await close(code === 0 ? 'succeeded' : 'failed', code);
  } catch (error) {
    // Darwin posix_spawn returned E2BIG before a child or process group existed.
    if (!child && error instanceof Error && error.message === 'darwin_owned_child_spawn:7')
      outputFailure = { code: 'E2BIG', errno: 7 };
    await close('failed', null, true);
  }
}
function stop(): Promise<void> {
  if (bridgeStarting) {
    bridgeStartup.abort();
    return bridgeStarting
      .then(() => {
        bridge!.stop();
        return bridge!.finished;
      })
      .catch(() => {});
  }
  if (closing) return closing;
  if (!child?.pid) process.exit(125);
  return close('cancelled', null);
}
function close(
  outcome: 'succeeded' | 'failed' | 'cancelled',
  exitCode: number | null,
  helperFailure = false,
): Promise<void> {
  if (closing) return closing;
  closing = (async () => {
    const orphaned = parentGone;
    const stopped = child?.pid
      ? await (ownedChild && coalition
          ? coalition.stop(ownedChild, request?.graceMs ?? 200)
          : ownedChild
            ? ownedChild.terminateGroup(request?.graceMs ?? 200)
            : terminateGroup(child.pid))
      : { confirmed: true, forced: false };
    if (stopped.confirmed) await childExit;
    else {
      child?.stdout?.destroy();
      child?.stderr?.destroy();
    }
    await outputDrain?.catch(() => {});
    if (stopped.confirmed && ownedChild) {
      try {
        ownedChild.reapAfterConfirmedStop();
      } catch {
        stopped.confirmed = false;
      }
    }
    if (stopped.confirmed && request?.runtimeTemp) {
      try {
        removeRuntimeTemp(request.runtimeTemp);
      } catch {
        stopped.confirmed = false;
      }
    }
    await send({
      type: 'terminal',
      outcome: stopped.confirmed ? (outputFailure ? 'failed' : outcome) : 'outcome_unknown',
      exitCode,
      groupStopped: stopped.confirmed,
      forced: stopped.forced,
      ...(outputFailure
        ? { failureCode: outputFailure.code, failureErrno: outputFailure.errno }
        : {}),
      ...(coalition && ownedChild
        ? {
            coalitionId: coalition.id,
            coalition: coalition.identity,
            binding: {
              sessionId: request!.sessionId,
              executionId: request!.executionId,
              nonce: request!.nonce,
            },
            guardian: {
              ...observeOwnedProcessIdentity(process.pid),
              exit: null,
              kernelState: 'alive',
            },
            nativeRoot: ownedChild.readProcessEvidence(),
            processTreeStopped: stopped.confirmed,
            terminalTaskCount: stopped.confirmed ? 1 : null,
          }
        : {}),
    });
    coalition?.close();
    if (launchdControl && orphaned && stopped.confirmed) {
      try {
        // Self-bootout may terminate this guardian before launchctl returns.
        // Remove only its original private directory after the business subtree
        // and temp are proven stopped, then remove the exact registration.
        removeRuntimeTemp(launchdControl.registration.root);
        await removeLaunchdRegistration(launchdControl.registration);
      } catch {
        process.exit(125);
      }
    }
    process.exit(stopped.confirmed && !helperFailure && !outputFailure ? 0 : 125);
  })();
  return closing;
}
