import { lstatSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { JobContext, JobDefinition, JobEvent, JobHandle } from '../extensions';
import { consoleDigest, consoleExecution } from '../files-native-binding';
import { AgentError } from '../storage/types';
import { createWorkspaceFiles } from '../tools/files';
import { acceptedScopeLeaves } from './shell-dispatch-scope';
import type { commandRequest } from './shell-invocation';
import { createTextJob, textPlanner } from './text-sandbox';
import { defaultShellScope } from './workspace-shell-read';

type Directory = { path: string; dev: string; ino: string };
type Command = NonNullable<ReturnType<typeof commandRequest>>;
const limit = 8 * 1024 * 1024;

// Selection is syntactic. No interpretation of flags, program names or file formats.
// Every existing operand is read-only, at most one absent leaf can be created.
export function operands(command: string) {
  const [name, ...args] = command.split(' ');
  if (
    !name ||
    !/^[a-z0-9_][a-z0-9_-]{0,63}\.exe$/i.test(name) ||
    command.length > 2048 ||
    args.length > 32 ||
    /[^a-zA-Z0-9._ -]/.test(command)
  )
    return;
  const files: string[] = [];
  for (const arg of args) {
    if (/^--?[a-zA-Z0-9]+$/.test(arg)) continue;
    if (
      !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,95}\.[a-zA-Z0-9]{1,16}$/.test(arg) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|credentials?|secrets?|id_rsa|id_ed25519)\./i.test(arg)
    )
      return;
    files.push(arg);
  }
  if (files.length > 16 || new Set(files.map((n) => n.toLowerCase())).size !== files.length) return;
  return { name, args, files };
}
function consolePlan(value: Command, dir: Directory, protectedRoots: readonly string[]) {
  if (
    value.gui ||
    value.access ||
    value.permissions ||
    value.background ||
    value.cancellation !== null ||
    value.timeoutMs !== null ||
    !defaultShellScope(value.executionScope) ||
    (value.workdir !== undefined && value.workdir !== '.')
  )
    return;
  const parsed = operands(value.command);
  if (!parsed) return;
  const { name, args, files } = parsed;
  const protectedPaths: string[] = [];
  for (const root of protectedRoots) {
    const rel = relative(dir.path, root);
    const up = relative(root, dir.path);
    if (!rel || (!isAbsolute(up) && up.split(sep)[0] !== '..')) return;
    if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') {
      if (files.some((f) => f.toLowerCase() === rel.split(sep)[0]!.toLowerCase())) return;
      protectedPaths.push(rel.split(sep).join('/'));
    }
  }
  const stat = (leaf: string) =>
    lstatSync(join(dir.path, leaf), { throwIfNoEntry: false, bigint: true });
  if (stat(name)) return;
  const digest = consoleDigest(name);
  if (!digest) return;
  let output: string | undefined;
  let size = 0;
  const inputs = [];
  for (const file of files) {
    const info = stat(file);
    if (!info) {
      if (output) return;
      output = file;
    } else {
      size += Number(info.size);
      if (!info.isFile() || info.nlink !== 1n || size > limit) return;
      inputs.push({
        file,
        device: String(info.dev),
        inode: String(info.ino),
        size: String(info.size),
        change: String(info.ctimeNs),
      });
    }
  }
  return {
    name,
    args,
    digest,
    inputs,
    output,
    protectedPaths,
    root: { dev: dir.dev, ino: dir.ino },
  };
}

export function directPlanner(
  windows: boolean,
  control: string | undefined,
  ...options: Parameters<typeof textPlanner>
) {
  const literal = textPlanner(...options);
  return (value: Command, dir: Directory, auto = false) => {
    if (windows && auto && control && dir.path === options[0]) {
      const plan = consolePlan(value, dir, [...options[2], control]);
      if (plan) return plan;
    }
    return literal(value, dir);
  };
}
type Plan = NonNullable<ReturnType<ReturnType<typeof directPlanner>>>;
export function startDirectJob(
  job: JobDefinition,
  context: JobContext,
  cwd: string,
  plan: Plan,
  owners: WeakMap<JobHandle, JobDefinition>,
) {
  if (!('digest' in plan)) return createTextJob(job, context, cwd, plan, owners);
  const leaves = acceptedScopeLeaves(context, 'shell.command');
  if (
    !leaves.length ||
    leaves.some(
      (l) => l.mode !== 'auto' || l.nativeUserProcess || !defaultShellScope(l.executionScope),
    )
  )
    throw new AgentError('shell_dispatch_scope_unavailable');
  const handle: JobHandle = {
    reference: {
      executor: 'offline_console',
      inputs: plan.inputs.length,
      outputs: plan.output ? 1 : 0,
    },
  };
  const stop = new AbortController();
  const signal = AbortSignal.any([context.signal, stop.signal]);
  const done = execute(cwd, plan, signal);
  owners.set(handle, {
    ...job,
    async *observe() {
      yield* await done;
    },
    async cancel() {
      stop.abort();
      const events = await done;
      return {
        status: events.some((e) => e.type === 'terminal' && e.supervision === 'unknown')
          ? 'unknown'
          : 'stopped',
      };
    },
    async dispose() {
      stop.abort();
      await done;
    },
  });
  return handle;
}
async function execute(
  cwd: string,
  plan: NonNullable<ReturnType<typeof consolePlan>>,
  signal: AbortSignal,
): Promise<JobEvent[]> {
  const started = performance.now();
  let running = false;
  let publishing = false;
  let closing = false;
  try {
    signal.throwIfAborted();
    const files = createWorkspaceFiles({
      root: cwd,
      expectedRootIdentity: plan.root,
      strictReads: true,
      protectReads: true,
      protectedPaths: plan.protectedPaths,
    });
    try {
      const bytes: Buffer[] = [];
      let size = 0;
      for (const input of plan.inputs) {
        const pinned = await files.inspectIdentity(input.file);
        const snapshot = await files.readBytes(input.file, { maxBytes: limit, signal });
        const stat = lstatSync(join(cwd, input.file), { bigint: true });
        if (
          String(stat.dev) !== input.device ||
          String(stat.ino) !== input.inode ||
          String(stat.ctimeNs) !== input.change
        )
          throw Error('operand_changed');
        if (
          snapshot.baseline.device !== pinned.file?.device ||
          snapshot.baseline.inode !== pinned.file?.inode ||
          snapshot.bytes.length !== Number(input.size)
        )
          throw Error('operand_changed');
        size += snapshot.bytes.length;
        if (size > limit) throw Error('operand_limit');
        bytes.push(Buffer.from(snapshot.bytes));
      }
      if (plan.output && (await files.inspectIdentity(plan.output)).file)
        throw Error('file_baseline_conflict');
      const child = consoleExecution();
      const cancel = () => child.stop();
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, { once: true });
      running = true;
      const result = await child
        .start(
          plan.name,
          plan.digest,
          plan.args,
          plan.inputs.map((i) => i.file),
          bytes,
          plan.output,
        )
        .finally(() => signal.removeEventListener('abort', cancel));
      running = false;
      signal.throwIfAborted();
      if (plan.output && result.code === 0) {
        if (!result.output?.length) throw Error('result_empty');
        publishing = true;
        await files.restore({
          path: plan.output,
          bytes: result.output,
          base: null,
          maxBytes: limit,
        });
        publishing = false;
      }
      const events: JobEvent[] = [];
      for (const stream of ['stdout', 'stderr'] as const) {
        if (result[stream].length)
          events.push({
            type: 'output',
            stream,
            content: Buffer.from(result[stream]).toString('utf8'),
          });
      }
      events.push({
        type: 'terminal',
        supervision: 'ended',
        result: {
          outcome: result.code === 0 ? 'succeeded' : 'failed',
          content: '',
          details: {
            exitCode: result.code,
            cleanupConfirmed: true,
            mappedBytes: size,
            mappedFiles: bytes.length,
            elapsedMs: performance.now() - started,
            profileMs: result.profileMs,
            grantMs: result.grantMs,
            revokeMs: result.revokeMs,
          },
        },
      });
      return events;
    } finally {
      closing = true;
      await files.close();
      closing = false;
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    const confirmed = [
      'process_cancelled',
      'cancelled_before_spawn',
      'process_timeout',
      'result_empty',
    ].includes(reason);
    const unknown =
      closing || (running && !confirmed) || (publishing && reason !== 'file_baseline_conflict');
    return [
      {
        type: 'terminal',
        supervision: unknown ? 'unknown' : 'ended',
        result: {
          outcome: !unknown && signal.aborted ? 'cancelled' : 'failed',
          content: unknown
            ? 'console_cleanup_unknown'
            : confirmed
              ? reason
              : 'console_request_failed',
          details: { exitCode: null, cleanupConfirmed: !unknown },
        },
      },
    ];
  }
}
