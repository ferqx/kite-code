/** Fixed Windows host actuator. The private stdin carries one exact Worker invocation. */
import { mkdtempSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  startWindowsOwnedChild,
  type WindowsOwnedChild,
  WindowsOwnedChildStartError,
} from '../platform/process/windows-owned-child';
import { isolatedNodeRuntimeArgument } from '../platform/runtime';
import { privateDirectory } from '../platform/windows-path-security';
import { decodeWorkerInvocation, limits } from '../tools/git-worktree/protocol';
import {
  desktopStartupWorktreeCleanupEnvironment,
  desktopStartupWorktreeGateEnvironment,
  openWindowsStartupWorktreeGuardian,
} from '../tools/git-worktree/startup-gate';
import {
  launchIdentity,
  removeRuntimeTempAsync,
  verifyLaunchIdentitiesAsync,
} from './launch-identity';
import { requireUnelevatedWindowsUser } from './windows-shell';
import {
  windowsStartupWorktreeGuardianExit as outcome,
  type WindowsStartupWorktreeLaunch,
  windowsStartupWorktreeLaunchBytes,
} from './windows-startup-worktree';

function readInvocation(onClose: () => void): Promise<WindowsStartupWorktreeLaunch> {
  return new Promise((resolve, reject) => {
    let input = Buffer.alloc(0);
    let received = false;
    const finish = () => {
      onClose();
      if (!received) reject(Error('worktree_guardian_input_incomplete'));
    };
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.on('data', (raw: Buffer) => {
      try {
        if (received || input.length + raw.length > windowsStartupWorktreeLaunchBytes)
          throw Error('worktree_guardian_input_invalid');
        input = Buffer.concat([input, raw]);
        const end = input.indexOf(10);
        if (end === -1) return;
        if (end !== input.length - 1) throw Error('worktree_guardian_input_invalid');
        const text = new TextDecoder('utf-8', { fatal: true }).decode(input.subarray(0, end));
        received = true;
        input = Buffer.alloc(0);
        resolve(JSON.parse(text));
      } catch (error) {
        onClose();
        reject(error);
      }
    });
  });
}

function verifyInvocation(launch: WindowsStartupWorktreeLaunch) {
  const allowedEnvironment = new Set([
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'USERPROFILE',
    'LOCALAPPDATA',
    'HOMEDRIVE',
    'HOMEPATH',
    'HOME',
    'TEMP',
    'TMP',
    'PATH',
    'ELECTRON_RUN_AS_NODE',
    desktopStartupWorktreeGateEnvironment,
    desktopStartupWorktreeCleanupEnvironment,
  ]);
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    !launch?.executable ||
    !launch.worker ||
    typeof launch.stateRoot !== 'string' ||
    !isAbsolute(launch.stateRoot) ||
    !Array.isArray(launch.argv) ||
    !launch.env ||
    typeof launch.env !== 'object' ||
    Object.entries(launch.env).some(
      ([key, value]) =>
        !allowedEnvironment.has(key) || typeof value !== 'string' || value.includes('\0'),
    ) ||
    (process.versions.electron
      ? launch.env.ELECTRON_RUN_AS_NODE !== '1'
      : 'ELECTRON_RUN_AS_NODE' in launch.env)
  )
    throw Error('worktree_guardian_input_invalid');
  const directory = dirname(fileURLToPath(import.meta.url));
  const packaged = realpathSync.native(
    join(directory, '..', '..', 'tools', 'git-worktree', 'worker.js'),
  );
  if (
    relative(launch.executable.canonical, realpathSync.native(process.execPath)) !== '' ||
    relative(launch.worker.canonical, packaged) !== '' ||
    launch.executable.digest === null ||
    launch.worker.digest === null
  )
    throw Error('worktree_guardian_input_invalid');
  const flags = process.versions.electron
    ? [isolatedNodeRuntimeArgument]
    : ['--no-env-file', `--config=${join(dirname(packaged), 'empty-bunfig.toml')}`];
  if (
    flags.some((flag, index) => launch.argv[index] !== flag) ||
    launch.argv[flags.length] !== launch.worker.canonical
  )
    throw Error('worktree_guardian_input_invalid');
  const { request, desktopStartup } = decodeWorkerInvocation(launch.argv.slice(flags.length + 1));
  if (
    (request.phase === 'create' || request.phase === 'remove') !== desktopStartup ||
    desktopStartup !== !!launch.gate ||
    (launch.gate &&
      (!request.plan ||
        launch.gate.token !== request.operationToken ||
        launch.env[desktopStartupWorktreeGateEnvironment] !== launch.gate.directory))
  )
    throw Error('worktree_guardian_input_invalid');
  return request.plan;
}

async function readOutput(stream: AsyncIterable<Uint8Array>, limit: number) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.byteLength;
    if (length <= limit) chunks.push(Buffer.from(chunk));
  }
  return length <= limit ? Buffer.concat(chunks) : undefined;
}

async function finishOwnedChild(owner: WindowsOwnedChild, output: Promise<unknown>) {
  let retry = 100;
  for (;;) {
    try {
      await owner.stop({ graceMs: 0 });
      await output;
      await owner.close();
      const proof = owner.readEvidence();
      if (
        proof.closed &&
        !proof.closeUnknown &&
        proof.root.waitConfirmed &&
        proof.job.treeStopped &&
        proof.job.activeProcesses === 0
      )
        return;
    } catch {
      // Keep the original handles and launch gate until stop is provable.
    }
    await delay(retry);
    retry = Math.min(retry * 2, 5000);
  }
}

async function removeScratch(scratch: ReturnType<typeof launchIdentity>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await removeRuntimeTempAsync(scratch);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      await delay(100 * 2 ** attempt);
    }
  }
}

let failureExit: number = outcome.invocation;

async function run() {
  const stop = new AbortController();
  const interrupted = new Promise<undefined>((resolve) =>
    stop.signal.addEventListener('abort', () => resolve(undefined), { once: true }),
  );
  const launch = await readInvocation(() => stop.abort());
  const plan = verifyInvocation(launch);
  failureExit = outcome.unelevatedToken;
  try {
    requireUnelevatedWindowsUser();
  } catch (error) {
    if (error instanceof Error && error.message === 'windows_native_shell_elevated')
      failureExit = outcome.elevatedToken;
    throw error;
  }
  failureExit = outcome.identity;
  await verifyLaunchIdentitiesAsync([launch.executable, launch.worker], stop.signal);
  failureExit = outcome.scratch;
  privateDirectory(launch.stateRoot);
  failureExit = outcome.gate;
  const gate =
    launch.gate && openWindowsStartupWorktreeGuardian(launch.gate, dirname(plan!.targetPath));
  let scratch: ReturnType<typeof launchIdentity> | undefined;
  let started = false;
  let stopped = false;
  let output: Buffer | undefined;
  const cleanup = async () => {
    try {
      try {
        if (stopped) gate?.finish();
        if (scratch && (!started || stopped)) await removeScratch(scratch);
      } finally {
        gate?.release();
      }
    } catch (error) {
      failureExit = outcome.cleanup;
      throw error;
    }
  };
  try {
    failureExit = outcome.scratch;
    scratch = launchIdentity(
      realpathSync.native(mkdtempSync(join(launch.stateRoot, 'startup-git-'))),
    );
    stop.signal.throwIfAborted();
    failureExit = outcome.gate;
    gate?.start();
    started = true;
    let owner: WindowsOwnedChild;
    try {
      failureExit = outcome.jobAdmission;
      owner = startWindowsOwnedChild({
        executable: launch.executable.canonical,
        argv: launch.argv,
        cwd: dirname(launch.executable.canonical),
        env: {
          ...launch.env,
          TEMP: scratch.canonical,
          TMP: scratch.canonical,
          TMPDIR: scratch.canonical,
        },
        stdin: 'ignore',
        atomicJobAssignment: true,
      });
    } catch (error) {
      if (error instanceof WindowsOwnedChildStartError) await error.cleanup;
      stopped = true;
      throw error;
    }
    failureExit = outcome.workerResult;
    const streams = Promise.allSettled([
      readOutput(owner.stdout, limits.frameBytes + 1),
      readOutput(owner.stderr, 0),
    ]);
    let exit: number | undefined;
    try {
      exit = await Promise.race([owner.exited, interrupted]);
    } finally {
      await finishOwnedChild(owner, streams);
      stopped = true;
    }
    const outcomes = await streams;
    if (exit === 0 && outcomes.every((result) => result.status === 'fulfilled'))
      output = outcomes[0].status === 'fulfilled' ? outcomes[0].value : undefined;
  } finally {
    await cleanup();
  }
  if (!output || stop.signal.aborted) throw Error('worktree_guardian_output_unavailable');
  failureExit = outcome.output;
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(output, (error) => (error ? reject(error) : resolve()));
  });
}

process.stdout.on('error', () => {});
try {
  await run();
} catch {
  process.exitCode = failureExit;
} finally {
  process.stdin.destroy();
}
