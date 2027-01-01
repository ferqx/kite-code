import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from '@babel/parser';
import type { Json } from '../../../extensions';
import {
  launchIdentity,
  removeRuntimeTemp,
  verifyLaunchIdentities,
} from '../../../jobs/launch-identity';
import {
  electronFrameworks,
  isolatedNodeRuntimeArgument,
  runtimeEnvironment,
} from '../../../platform/runtime';
import { startDarwinBrowserOwner } from '../darwin-owner';
import type { BrowserCodeExecutor, BrowserCodeResult } from '../execute';
import { BrowserExecutorFailure } from '../executor-failure';
import { createExecutorCpuBudget } from './cpu-budget';
import {
  browserScriptCodeBytes,
  browserScriptFragmentBytes,
  browserScriptFrameBytes,
  browserScriptOutputBytes,
  browserScriptPendingCalls,
  browserScriptResultBytes,
  browserScriptWireBytes,
} from './limits';
import { browserFacade, localCell, scriptCells } from './script-browser';

export { browserExecutorWorkerAsset } from './assets';
export { computerBatchApi, computerScriptMethods } from './computer-methods';
export type { BrowserCodeExecutor };
export function browserGuestSource() {
  return browserFacade.toString();
}
export const prepareBrowserCells = () => scriptCells(parse);
export { roleText as browserRoleText } from '../snapshot-text';
export const computerScriptCell = (source: string) => localCell(source, parse);

/** Startup always reports whether its exact owned resources were confirmed closed. */
export class BrowserExecutorStartupError extends BrowserExecutorFailure {
  readonly cleanupConfirmed: boolean;
  constructor(
    code: string,
    cleanupConfirmed: boolean,
    stage: BrowserExecutorFailure['startupStage'] = 'assets',
  ) {
    super(Error(code), '', stage);
    this.name = 'BrowserExecutorStartupError';
    this.cleanupConfirmed = cleanupConfirmed;
  }
}

const MAX_FRAME = browserScriptFrameBytes;
const quote = (path: string) => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
/** No Workspace, Profile, network, subprocess or arbitrary executable grant. */
export function browserExecutorProfile(
  bun: string,
  worker: string,
  cwd: string = dirname(worker),
): string {
  const systems = ['/System/Library', '/usr/lib', '/usr/share']
    .filter(existsSync)
    .map((path) => realpathSync.native(path));
  const frameworks = electronFrameworks(bun);
  if (frameworks) systems.push(frameworks);
  const ancestors = new Set<string>();
  for (const root of [bun, worker, join(cwd, 'placeholder'), ...systems]) {
    for (let current = dirname(root); ; current = dirname(current)) {
      ancestors.add(current);
      if (dirname(current) === current) break;
    }
  }
  return `(version 1)
(import "system.sb")
(deny default)
(deny network*)
(deny process-fork)
(allow process-exec (literal ${quote(bun)}))
(allow signal (target same-sandbox))
(allow file-read* ${systems.map((path) => `(subpath ${quote(path)})`).join(' ')} (literal ${quote(bun)}) (literal ${quote(worker)}))
(allow file-read* (literal ${quote(cwd)}) (literal ${quote(dirname(worker))}))
(allow file-read-metadata ${[...ancestors].map((path) => `(literal ${quote(path)})`).join(' ')})
(allow file-map-executable ${systems.map((path) => `(subpath ${quote(path)})`).join(' ')} (literal ${quote(bun)}))
(allow file-read* file-write* (literal "/dev/null"))
(allow file-read* (literal "/dev/random") (literal "/dev/urandom"))
(allow sysctl-read (sysctl-name "hw.*") (sysctl-name "kern.*") (sysctl-name "machdep.cpu.*") (sysctl-name "sysctl.proc_translated"))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.logd"))
(allow ipc-posix-sem)`;
}
export interface BrowserExecutor extends BrowserCodeExecutor {
  readonly scope: string;
  readProcessEvidence(): ReturnType<
    ReturnType<typeof startDarwinBrowserOwner>['readProcessEvidence']
  >;
  execute(
    input: Parameters<BrowserCodeExecutor['execute']>[0] & { timeoutMs?: number },
  ): Promise<BrowserCodeResult>;
  close(): Promise<{ confirmed: boolean }>;
}
/** One hot environment for one immutable host scope. Never reconstructed from records. */
export async function createBrowserExecutor(options: {
  scope: string;
  computer?: boolean;
  workerPath: string;
  guardianPath: string;
  bunExecutable?: string;
}): Promise<BrowserExecutor> {
  if (process.platform !== 'darwin')
    throw new BrowserExecutorStartupError('browser_executor_unavailable', true);
  if (
    !options.scope ||
    options.scope.length > 1024 ||
    !options.workerPath.endsWith('.js') ||
    !options.guardianPath.endsWith('.js')
  )
    throw new BrowserExecutorStartupError('browser_executor_configuration', true);
  let facts: ReturnType<typeof launchIdentity>[];
  try {
    facts = [
      launchIdentity(options.bunExecutable ?? process.execPath, true),
      launchIdentity(options.workerPath, true),
      launchIdentity(options.guardianPath, true),
      launchIdentity('/usr/bin/sandbox-exec', true),
    ];
    verifyLaunchIdentities(facts);
  } catch {
    throw new BrowserExecutorStartupError('browser_executor_unavailable', true);
  }
  const [bun, worker, guardian, sandbox] = facts;
  const node = !!runtimeEnvironment(bun!.canonical, {}).ELECTRON_RUN_AS_NODE;
  const root = launchIdentity(
    realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-browser-executor-'))),
  );
  const owner = startDarwinBrowserOwner({
    guardianPath: guardian!.canonical,
    bunExecutable: bun!.canonical,
    executable: sandbox!.canonical,
    argv: [
      '-p',
      browserExecutorProfile(bun!.canonical, worker!.canonical, root.canonical),
      bun!.canonical,
      ...(node ? [isolatedNodeRuntimeArgument, '--no-addons'] : ['--no-env-file', '--no-install']),
      worker!.canonical,
    ],
    cwd: root.canonical,
    env: runtimeEnvironment(bun!.canonical, {
      HOME: root.canonical,
      TMPDIR: root.canonical,
      TZ: 'UTC',
    }),
    nonce: randomUUID(),
    graceMs: 50,
    startupTimeoutMs: 5000,
    ...(options.computer ? {} : { streamedOutput: true as const }),
  });
  let closed = false,
    closePromise: Promise<{ confirmed: boolean }> | undefined,
    buffer = Buffer.alloc(0),
    sequence = 0,
    apiSequence = 0,
    didReady = false;
  let cpu: ReturnType<typeof createExecutorCpuBudget> | undefined;
  let active:
    | {
        id: number;
        calls: number;
        output: string;
        outputBytes: number;
        fragment?: { total: number; received: number; chunks: Buffer[] };
        failed?: Error;
        apiFailure?: { message: string };
        pending: number;
        pendingBytes: number;
        sealed: boolean;
        input: Parameters<BrowserExecutor['execute']>[0];
        resolve(value: BrowserCodeResult): void;
        reject(error: Error): void;
        timer: ReturnType<typeof setInterval>;
        waiting: number;
        wallLeft: number;
        lastTick: number;
        cpuStart: bigint;
        timeout: number;
        abort(): void;
        chain: Promise<void>;
      }
    | undefined;
  let resolveReady!: () => void, rejectReady!: (error: Error) => void;
  const workerReady = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  void workerReady.catch(() => {});
  const close = () =>
    (closePromise ??= (async () => {
      closed = true;
      const original = active;
      if (original) {
        active = undefined;
        clearInterval(original.timer);
        original.input.signal.removeEventListener('abort', original.abort);
      }
      let result: { confirmed: boolean };
      try {
        result = await owner.cancel();
        if (result.confirmed) removeRuntimeTemp(root);
      } catch {
        result = { confirmed: false };
      }
      try {
        cpu?.close();
      } catch {
        result = { confirmed: false };
      }
      const failure = Error(
        result.confirmed ? 'browser_executor_closed' : 'browser_executor_cleanup_unknown',
      );
      rejectReady(failure);
      if (original)
        original.reject(new BrowserExecutorFailure(original.failed ?? failure, original.output));
      return result;
    })());
  const fail = (error: Error) => {
    if (active) active.failed ??= error;
    rejectReady(error);
    void close();
  };
  async function writeResult(content: string, batchId: number) {
    const bytes = Buffer.from(content);
    if (bytes.length <= 131000) return owner.write(`${content}\n`);
    if (options.computer || bytes.length > browserScriptWireBytes)
      throw Error('browser_executor_result_limit');
    for (let offset = 0; offset < bytes.length; offset += browserScriptFragmentBytes)
      await owner.write(
        `${JSON.stringify({
          type: 'fragment',
          batch: batchId,
          offset,
          total: bytes.length,
          content: bytes.subarray(offset, offset + browserScriptFragmentBytes).toString('base64'),
        })}\n`,
      );
  }
  owner.stdout.on('data', (chunk: Buffer) => {
    try {
      buffer = Buffer.concat([buffer, chunk]);
      for (let end = buffer.indexOf(10); end >= 0; end = buffer.indexOf(10)) {
        if (end >= MAX_FRAME) throw Error('browser_executor_frame_limit');
        let frame = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, end)),
        );
        buffer = buffer.subarray(end + 1);
        if (frame.type === 'ready' && !didReady && !active && sequence === 0) {
          didReady = true;
          resolveReady();
          continue;
        }
        const batch = active;
        if (!batch || frame.batch !== batch.id || closed) throw Error('browser_executor_protocol');
        if (batch.sealed) throw Error('browser_executor_protocol');
        if (frame.type === 'fragment') {
          if (
            options.computer ||
            !Number.isSafeInteger(frame.total) ||
            frame.total < MAX_FRAME ||
            frame.total > browserScriptWireBytes ||
            typeof frame.content !== 'string' ||
            frame.content.length > Math.ceil(browserScriptFragmentBytes / 3) * 4 ||
            !Number.isSafeInteger(frame.offset)
          )
            throw Error('browser_executor_frame_limit');
          const chunk = Buffer.from(frame.content, 'base64');
          batch.fragment ??= { total: frame.total, received: 0, chunks: [] };
          const fragment = batch.fragment;
          if (
            frame.total !== fragment.total ||
            frame.offset !== fragment.received ||
            chunk.toString('base64') !== frame.content ||
            !chunk.length ||
            chunk.length !==
              Math.min(browserScriptFragmentBytes, fragment.total - fragment.received)
          )
            throw Error('browser_executor_protocol');
          fragment.chunks.push(chunk);
          fragment.received += chunk.length;
          if (fragment.received !== fragment.total) continue;
          batch.fragment = undefined;
          frame = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(
              Buffer.concat(fragment.chunks, fragment.total),
            ),
          );
          if (frame.batch !== batch.id || !['call', 'output', 'done'].includes(frame.type))
            throw Error('browser_executor_protocol');
        } else if (batch.fragment) throw Error('browser_executor_protocol');
        if (frame.type === 'call') {
          const callBytes = Buffer.byteLength(JSON.stringify(frame));
          if (
            (options.computer ? ++batch.calls > 32 : batch.pending >= browserScriptPendingCalls) ||
            batch.pendingBytes + callBytes > browserScriptWireBytes * 2 ||
            typeof frame.method !== 'string' ||
            frame.method.length > 64 ||
            !Number.isSafeInteger(frame.id) ||
            frame.id !== ++apiSequence
          )
            throw Error('browser_executor_call_limit');
          batch.pending++;
          batch.pendingBytes += callBytes;
          // Serialize dynamic actions. Sticky failure blocks calls already queued by Promise.all
          // and calls attempted after generated code catches a rejection.
          batch.chain = batch.chain
            .then(async () => {
              if (closed || active !== batch || batch.input.signal.aborted)
                throw Error('browser_executor_cancelled');
              if (batch.apiFailure) {
                batch.pending--;
                batch.pendingBytes -= callBytes;
                await owner.write(
                  `${JSON.stringify({
                    type: 'result',
                    batch: batch.id,
                    id: frame.id,
                    error: 'browser_executor_batch_stopped',
                  })}\n`,
                );
                return;
              }
              try {
                await cpu!.suspend();
                batch.waiting++;
                let value: Json = null;
                try {
                  value = await batch.input.call(frame.method, frame.args ?? null);
                } catch (error) {
                  const known = batch.input.recoverableFailure?.(error);
                  if (!known) throw error;
                  batch.apiFailure = known;
                } finally {
                  batch.waiting--;
                }
                batch.lastTick = performance.now();
                if (closed || active !== batch || batch.input.signal.aborted)
                  throw Error('browser_executor_cancelled');
                const content = JSON.stringify({
                  type: 'result',
                  batch: batch.id,
                  id: frame.id,
                  ...(batch.apiFailure
                    ? { error: batch.apiFailure.message.slice(0, 512) }
                    : { value }),
                });
                batch.pending--;
                batch.pendingBytes -= callBytes;
                cpu!.resume();
                await writeResult(content, batch.id);
              } catch (error) {
                batch.failed ??=
                  error instanceof Error ? error : Error('browser_executor_api_failed');
                fail(batch.failed);
              }
            })
            .catch((error) => fail(error));
        } else if (frame.type === 'output' && typeof frame.content === 'string') {
          const bytes = Buffer.byteLength(frame.content) + 1;
          if (batch.outputBytes + bytes > (options.computer ? 16384 : browserScriptOutputBytes))
            throw Error('browser_executor_output_limit');
          batch.outputBytes += bytes;
          batch.output += `${frame.content}\n`;
        } else if (frame.type === 'done') {
          // The worker can only veto reuse. Its idle claim cannot settle Host calls
          // or prove that the exact process has actually stopped.
          if (frame.pending !== 0 || batch.pending !== 0)
            throw Error('browser_executor_unawaited_calls');
          if (
            frame.error !== undefined &&
            (typeof frame.error !== 'string' || Buffer.byteLength(frame.error) > 512)
          )
            throw Error('browser_executor_protocol');
          if (
            Buffer.byteLength(JSON.stringify(frame.value ?? null)) >
            (options.computer ? 16384 : browserScriptResultBytes)
          )
            throw Error('browser_executor_result_limit');
          batch.sealed = true;
          batch.chain = batch.chain
            .then(async () => {
              if (active !== batch || closed) return;
              // The worker's done frame is untrusted. Confirm the actual process
              // is suspended before returning or dropping its execution budget.
              await cpu!.suspend();
              if (active !== batch || closed) return;
              if (batch.pending !== 0 || batch.waiting !== 0 || batch.input.signal.aborted)
                throw Error('browser_executor_cancelled');
              active = undefined;
              clearInterval(batch.timer);
              batch.input.signal.removeEventListener('abort', batch.abort);
              const failure = batch.apiFailure
                ? { kind: 'api' as const, message: batch.apiFailure.message }
                : frame.error
                  ? { kind: 'evaluation' as const, message: frame.error }
                  : undefined;
              batch.resolve(
                failure
                  ? { value: null, output: batch.output, failure }
                  : { value: frame.value ?? null, output: batch.output },
              );
            })
            .catch((error) => fail(error));
        } else throw Error('browser_executor_protocol');
      }
      if (buffer.length >= MAX_FRAME) throw Error('browser_executor_frame_limit');
    } catch (error) {
      fail(error instanceof Error ? error : Error('browser_executor_protocol'));
    }
  });
  owner.stderr.resume();
  owner.stdout.on('error', (error) => fail(error));
  owner.stderr.on('error', (error) => fail(error));
  void owner.completion.then(() => {
    if (!closed) fail(Error('browser_executor_ended'));
  });
  let stage: BrowserExecutorFailure['startupStage'] = 'ready';
  try {
    await Promise.all([
      owner.ready,
      Promise.race([
        workerReady,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(Error('browser_executor_unavailable')), 5000);
          void workerReady.finally(() => clearTimeout(timer)).catch(() => {});
        }),
      ]),
    ]);
    stage = 'identity';
    const identity = owner.readProcessEvidence().root;
    if (!identity) throw Error('browser_executor_budget_unavailable');
    stage = 'budget';
    cpu = createExecutorCpuBudget(identity);
    cpu.read();
    stage = 'suspend';
    await cpu.suspend();
  } catch {
    const stopped = await close();
    throw new BrowserExecutorStartupError(
      stopped.confirmed ? 'browser_executor_unavailable' : 'browser_executor_cleanup_unknown',
      stopped.confirmed,
      stage,
    );
  }
  return {
    scope: options.scope,
    readProcessEvidence: () => owner.readProcessEvidence(),
    close,
    async execute(input) {
      if (closed) throw Error('browser_executor_closed');
      if (active) throw Error('browser_executor_busy');
      if (
        typeof input.code !== 'string' ||
        !input.code.trim() ||
        Buffer.byteLength(input.code) > (options.computer ? 16384 : browserScriptCodeBytes)
      )
        throw Error('browser_executor_code_limit');
      // The input wire remains bounded independently of raw source length.
      const encoded = JSON.stringify({
        type: 'execute',
        batch: sequence + 1,
        code: input.code,
        computer: options.computer,
      });
      if (Buffer.byteLength(encoded) >= 131072) throw Error('browser_executor_code_limit');
      const timeout = input.timeoutMs ?? 15000;
      if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30000)
        throw Error('browser_executor_timeout_invalid');
      if (input.signal.aborted) throw Error('browser_executor_cancelled');
      return new Promise((resolve, reject) => {
        const abort = () => fail(Error('browser_executor_cancelled'));
        const cpuStart = cpu!.read();
        active = {
          id: ++sequence,
          calls: 0,
          pending: 0,
          pendingBytes: 0,
          sealed: false,
          output: '',
          outputBytes: 0,
          input,
          resolve,
          reject,
          abort,
          chain: Promise.resolve(),
          waiting: 0,
          wallLeft: timeout,
          lastTick: performance.now(),
          cpuStart,
          timeout,
          timer: setInterval(
            () => {
              const batch = active;
              if (!batch || closed) return;
              try {
                const now = performance.now();
                if (!batch.waiting) batch.wallLeft -= now - batch.lastTick;
                batch.lastTick = now;
                if (
                  batch.wallLeft <= 0 ||
                  cpu!.read() - batch.cpuStart > BigInt(batch.timeout) * 1000000n
                )
                  fail(Error('browser_executor_timeout'));
              } catch (error) {
                fail(error instanceof Error ? error : Error('browser_executor_budget_unavailable'));
              }
            },
            Math.min(25, timeout),
          ),
        };
        input.signal.addEventListener('abort', abort, { once: true });
        void owner
          .write(`${encoded}\n`)
          .then(() => cpu!.resume())
          .catch((error) => fail(error));
        if (input.signal.aborted) abort();
      });
    },
  };
}

export {
  browserScriptCodeBytes,
  browserScriptOutputBytes,
  browserScriptPendingCalls,
  browserScriptResultBytes,
  browserScriptWireBytes,
} from './limits';
