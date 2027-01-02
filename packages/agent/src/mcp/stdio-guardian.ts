import { type ChildProcess, spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { removeRuntimeTemp } from '../jobs/launch-identity';
import {
  connectLaunchdControl,
  LaunchdStartupCancelled,
  removeLaunchdRegistration,
  startLaunchdSupervisor,
} from '../platform/process/darwin-launchd-supervisor';
import { claimDarwinOwnedCoalition } from '../platform/process/darwin-owned-coalition';
import { assertMcpLaunchCommandIdentity } from './launch-command-identity';
import {
  type McpStdioProcessRecord,
  mcpStdioKernelState,
  observeMcpStdioIdentity,
} from './stdio-process-evidence';

interface Start {
  type: 'start';
  nonce: string;
  command: string;
  commandTarget?: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  controlBase: string;
  graceMs: number;
  stderrBytes: number;
  frameBytes: number;
  /** Optional stricter combined output stopguard for raw owned-program consumers. */
  outputBytes?: number;
}
const launchdOwned = process.argv[2] === '--launchd-owned';
// Same sealed raw-program guardian; Browser keeps its own launchd identity.
const purpose = process.argv.includes('--browser-owner') ? 'browser' : 'mcp';
// The Service's direct child only brokers the private launchd channel.
const coalition = launchdOwned ? claimDarwinOwnedCoalition() : undefined;
const control = launchdOwned
  ? await connectLaunchdControl(process.argv[3]!, purpose, async (registration) => {
      // A broker can die between bootstrap and authentication. No business
      // child exists here; only the original exclusive guardian may clean up.
      if (!(await coalition!.stopTree(0)).confirmed) return;
      removeRuntimeTemp(registration.root);
      await removeLaunchdRegistration(registration);
    })
  : undefined;
const incoming = control?.socket ?? process.stdin;
const outgoing = control?.socket ?? process.stdout;
const brokerIdentity = launchdOwned ? undefined : observeMcpStdioIdentity(process.pid);
let start: Start | undefined,
  child: ChildProcess | undefined,
  buffer = Buffer.alloc(0),
  closing: Promise<void> | undefined,
  parentGone = false,
  sequence = 0,
  exited: Promise<void> | undefined,
  drained: Promise<unknown> | undefined,
  cancelling = false;
let bridge: Awaited<ReturnType<typeof startLaunchdSupervisor>> | undefined;
let bridgeStarting: Promise<void> | undefined;
const bridgeStartup = new AbortController();
let guardianSequence = 0;
let serverEvidence: McpStdioProcessRecord | null = null;
let serverExit: McpStdioProcessRecord['exit'] = null;
let guardianEvidence: McpStdioProcessRecord | undefined;
function evidence() {
  if (serverEvidence) serverEvidence.kernelState = mcpStdioKernelState(serverEvidence);
  return serverEvidence;
}
const CONTROL = 2 * 1024 * 1024 + 64 * 1024;
async function send(value: object) {
  if (parentGone) return;
  await new Promise<void>((resolve) =>
    outgoing.write(
      `${JSON.stringify({ ...value, nonce: start?.nonce, sequence: ++sequence })}\n`,
      (error) => {
        if (error) {
          parentGone = true;
          void stop();
        }
        resolve();
      },
    ),
  );
}
async function stopTree() {
  const proof = await coalition!.stopTree(start?.graceMs ?? 200);
  return {
    groupStopped: proof.confirmed,
    processTreeStopped: proof.confirmed,
    terminalTaskCount: proof.confirmed ? 1 : null,
    forced: proof.forced,
  };
}
function stop(): Promise<void> {
  cancelling = true;
  if (closing) return closing;
  closing = (async () => {
    if (!launchdOwned) {
      if (bridgeStarting) {
        if (purpose === 'mcp') bridgeStartup.abort();
        try {
          await bridgeStarting;
          bridge!.stop();
          await bridge!.finished;
        } catch {
          // run() owns the single terminal frame for startup and bridge failure.
          return;
        }
      } else process.exit(0);
      return;
    }
    const proof = await stopTree();
    if (proof.groupStopped) await exited;
    else {
      child?.stdout?.destroy();
      child?.stderr?.destroy();
    }
    await drained?.catch(() => {});
    await send({ type: 'terminal', ...proof, server: evidence(), guardian: guardianEvidence });
    coalition!.close();
    if (parentGone && proof.groupStopped) {
      try {
        removeRuntimeTemp(control!.registration.root);
        await removeLaunchdRegistration(control!.registration);
      } catch {
        process.exit(125);
      }
    }
    process.exit(proof.groupStopped ? 0 : 125);
  })();
  return closing;
}
async function run() {
  const input = start!;
  if (!launchdOwned) {
    bridgeStarting = (async () => {
      bridge = await startLaunchdSupervisor({
        kind: purpose,
        frame: input as unknown as Record<string, unknown>,
        controlBase: input.controlBase,
        cancelled: () => cancelling || parentGone,
        startSignal: bridgeStartup.signal,
        async onFrame(frame) {
          if (frame.type === 'start_cancelled') throw Error('invalid_private_guardian_frame');
          if (frame.sequence !== guardianSequence + 1) throw Error('mcp_guardian_sequence_invalid');
          guardianSequence++;
          if (frame.type === 'ready') await send({ ...frame, broker: brokerIdentity });
          else if (frame.type === 'terminal') {
            const guardian = frame.guardian as McpStdioProcessRecord | undefined;
            await send({
              ...frame,
              ...(guardian
                ? { guardian: { ...guardian, kernelState: mcpStdioKernelState(guardian) } }
                : {}),
            });
          } else await send(frame);
        },
      });
    })();
    try {
      await bridgeStarting;
      await bridge!.finished;
      process.exit(0);
    } catch (error) {
      if (purpose === 'mcp' && error instanceof LaunchdStartupCancelled) {
        // The supervisor verified both an unsent start and registration removal.
        await send({ type: 'start_cancelled', brokerPid: process.pid });
        process.exit(0);
      }
      await send({ type: 'terminal', groupStopped: false, server: null });
      process.exit(125);
    }
  }
  try {
    assertMcpLaunchCommandIdentity(input.command, input.commandTarget);
    child = spawn(input.command, input.args, {
      cwd: input.cwd,
      env: input.env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const current = child;
    current.stdin!.on('error', () => void stop());
    exited = new Promise((resolve) => {
      current.once('exit', (code, signal) => {
        serverExit = { code, signal, reaped: true };
        if (serverEvidence) serverEvidence.exit = serverExit;
        resolve();
      });
      current.once('error', () => resolve());
    });
    await new Promise<void>((resolve, reject) => {
      current.once('spawn', resolve);
      current.once('error', reject);
    });
    serverEvidence = {
      ...observeMcpStdioIdentity(current.pid!),
      exit: serverExit,
      kernelState: 'unavailable',
    };
    let stderrBytes = 0,
      outputBytes = 0;
    drained = Promise.all([
      (async () => {
        for await (const raw of current.stdout!) {
          const chunk = raw as Buffer;
          outputBytes += chunk.length;
          if (input.outputBytes !== undefined && outputBytes > input.outputBytes) {
            void stop();
            return;
          }
          for (let offset = 0; offset < chunk.length; offset += 16384)
            await send({
              type: 'rpc',
              content: chunk.subarray(offset, offset + 16384).toString('base64'),
            });
        }
      })(),
      (async () => {
        for await (const raw of current.stderr!) {
          stderrBytes += (raw as Buffer).length;
          outputBytes += (raw as Buffer).length;
          if (input.outputBytes !== undefined && outputBytes > input.outputBytes) {
            void stop();
            return;
          }
          if (stderrBytes > input.stderrBytes) {
            void stop();
            return;
          }
        }
      })(),
    ]);
    void drained.catch(() => void stop());
    guardianEvidence = {
      ...observeMcpStdioIdentity(process.pid),
      exit: null,
      kernelState: 'alive',
    };
    await send({
      type: 'ready',
      processGroupId: current.pid,
      guardianPid: process.pid,
      guardian: guardianEvidence,
      server: evidence(),
      coalition: coalition!.identity,
    });
    if (cancelling) {
      closing = undefined;
      await stop();
      return;
    }
    await exited;
    if (closing) await closing;
    else await stop();
  } catch {
    await stop();
  }
}
incoming.on('data', (chunk: Buffer) => {
  try {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset),
        end = newline < 0 ? chunk.length : newline;
      if (buffer.length + end - offset > CONTROL) throw new Error('control_limit');
      buffer = Buffer.concat([buffer, chunk.subarray(offset, end)]);
      if (newline < 0) break;
      const frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
      buffer = Buffer.alloc(0);
      offset = newline + 1;
      if (!start) {
        if (
          frame.type !== 'start' ||
          typeof frame.nonce !== 'string' ||
          !isAbsolute(frame.command) ||
          (frame.commandTarget !== undefined &&
            (typeof frame.commandTarget !== 'string' || !isAbsolute(frame.commandTarget))) ||
          !isAbsolute(frame.cwd) ||
          !isAbsolute(frame.controlBase) ||
          !Array.isArray(frame.args) ||
          frame.args.some((x: unknown) => typeof x !== 'string') ||
          !frame.env ||
          typeof frame.env !== 'object' ||
          Array.isArray(frame.env) ||
          Object.values(frame.env).some((x) => typeof x !== 'string') ||
          !Number.isSafeInteger(frame.graceMs) ||
          frame.graceMs < 0 ||
          frame.graceMs > 5000 ||
          !Number.isSafeInteger(frame.stderrBytes) ||
          frame.stderrBytes < 1 ||
          !Number.isSafeInteger(frame.frameBytes) ||
          frame.frameBytes < 1 ||
          (frame.outputBytes !== undefined &&
            (!Number.isSafeInteger(frame.outputBytes) ||
              frame.outputBytes < 1 ||
              frame.outputBytes > 65536)) ||
          process.platform !== 'darwin'
        )
          throw new Error('start_invalid');
        start = frame;
        void run();
      } else if (frame.nonce !== start.nonce) throw new Error('control_identity');
      else if (frame.type === 'cancel') void stop();
      else if (
        frame.type === 'rpc' &&
        typeof frame.content === 'string' &&
        Buffer.byteLength(frame.content) <= start.frameBytes + 1 &&
        !cancelling
      ) {
        if (!launchdOwned) {
          incoming.pause();
          void bridgeStarting!
            .then(() => bridge!.send(frame))
            .then(
              () => incoming.resume(),
              () => void stop(),
            );
        } else if (child?.stdin?.writable) {
          if (!child.stdin.write(frame.content)) {
            incoming.pause();
            child.stdin.once('drain', () => incoming.resume());
          }
        } else throw new Error('control_closed');
      } else throw new Error('control_invalid');
    }
  } catch {
    parentGone = true;
    void stop();
  }
});
for (const event of ['end', 'error'] as const)
  incoming.on(event, () => {
    parentGone = true;
    void stop();
  });
outgoing.on('error', () => {
  parentGone = true;
  void stop();
});
process.on('SIGTERM', () => {
  parentGone = true;
  void stop();
});
