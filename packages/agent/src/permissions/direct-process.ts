import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { JobContext, JobDefinition, JobEvent, JobHandle } from '../extensions';
import { consoleDigest, consoleExecution } from '../files-native-binding';
import { launchIdentity } from '../jobs/launch-identity';
import { planOperands } from '../jobs/operand-view';
import { AgentError } from '../storage/types';
import { createWorkspaceFiles } from '../tools/files';
import { acceptedScopeLeaves } from './shell-dispatch-scope';
import { type commandRequest, isolatedProject } from './shell-invocation';
import { createTextJob, textPlanner } from './text-sandbox';
import { defaultShellScope, sensitive } from './workspace-shell-read';

type Directory = { path: string; dev: string; ino: string };
type Command = NonNullable<ReturnType<typeof commandRequest>>;
const limit = 8 * 1024 * 1024;

// Selection is syntactic. No interpretation of flags, program names or file formats.
// Every existing operand is read-only, at most one absent leaf can be created.
function localPath(path: string) {
  const parts = path.split('/');
  return (
    parts.length <= 16 &&
    parts.every(
      (part) =>
        /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,94}[a-zA-Z0-9_-]$|^[a-zA-Z0-9_]$/.test(part) &&
        !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|credentials?|secrets?|id_rsa|id_ed25519)(?:\.|$)/i.test(
          part,
        ) &&
        !sensitive.test(part),
    )
  );
}
export function operands(command: string, local = false) {
  const [name, ...args] = command.split(' ');
  if (
    !name ||
    (local
      ? !localPath(name) || !/\.exe$/i.test(name)
      : !/^[a-z0-9_][a-z0-9_-]{0,63}\.exe$/i.test(name)) ||
    command.length > 2048 ||
    args.length > 32 ||
    (!local && /[^a-zA-Z0-9._ -]/.test(command))
  )
    return;
  const files: string[] = [];
  for (const arg of args) {
    if (local && localPath(arg)) {
      files.push(arg);
      continue;
    }
    if (/^--?[a-zA-Z0-9]+$/.test(arg)) continue;
    if (
      sensitive.test(arg) ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,95}\.[a-zA-Z0-9]{1,16}$/.test(arg) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|credentials?|secrets?|id_rsa|id_ed25519)\./i.test(arg)
    )
      return;
    files.push(arg);
  }
  if (files.length > 16 || new Set(files.map((n) => n.toLowerCase())).size !== files.length) return;
  return { name, args, files };
}
function consolePlan(
  value: Command,
  dir: Directory,
  protectedRoots: readonly string[],
  workspace: string,
  control: string,
) {
  if (
    value.gui ||
    value.access ||
    value.permissions ||
    value.background ||
    value.cancellation !== null ||
    value.timeoutMs !== null ||
    !defaultShellScope(value.executionScope)
  )
    return;
  const local = value.command.startsWith('./');
  const rootLaunch = local && dir.path === workspace;
  if (!local && dir.path !== workspace) return;
  const parsed = operands(
    local ? value.command.slice(2) : value.command,
    rootLaunch || (!local && value.command.includes('/')),
  );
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
  const systemRead =
    !local &&
    !name.includes('/') &&
    !stat(name) &&
    files.length > 0 &&
    (value.command.includes('/') || files.every((leaf) => stat(leaf)?.isFile())) &&
    (value.workdir === undefined || value.workdir === '.');
  if (local || systemRead) {
    if (
      (local &&
        !rootLaunch &&
        (!value.workdir ||
          !/^[^./\\:][^/\\:]*$/u.test(value.workdir) ||
          sensitive.test(value.workdir) ||
          join(workspace, value.workdir) !== dir.path)) ||
      protectedPaths.length ||
      lstatSync(dir.path).isSymbolicLink() ||
      realpathSync.native(dir.path) !== dir.path
    )
      return;
    const members: string[] = [];
    function add(leaf: string) {
      if (
        members.length >= 128 ||
        sensitive.test(leaf) ||
        /^(?:credentials?|secrets?)(?:\.|$)/i.test(leaf.split('/').at(-1)!)
      )
        return false;
      const info = stat(leaf);
      if (!info?.isFile() || info.nlink !== 1n) return false;
      members.push(leaf);
      return true;
    }
    function enumerateCwd() {
      const path = dir.path;
      const start = members.length;
      if (!lstatSync(path).isDirectory() || realpathSync.native(path) !== path) return false;
      const folder = opendirSync(path);
      try {
        for (let entry = folder.readSync(); entry; entry = folder.readSync()) {
          if (!entry.isFile() || entry.name.startsWith('.') || !add(entry.name)) return false;
        }
        return members.length > start;
      } finally {
        folder.closeSync();
      }
    }
    if (rootLaunch || systemRead) {
      for (const operand of [name, ...files]) {
        let parent = dir.path;
        for (const segment of operand.split('/').slice(0, -1)) {
          parent = join(parent, segment);
          if (
            !lstatSync(parent, { throwIfNoEntry: false })?.isDirectory() ||
            realpathSync.native(parent) !== parent
          )
            return;
        }
      }
      if (files.some((leaf) => leaf.toLowerCase() === name.toLowerCase()) || (local && !add(name)))
        return;
      for (const leaf of files) {
        if (stat(leaf)?.isDirectory()) {
          if (
            !local ||
            [name, ...files].some((f) => f.toLowerCase().startsWith(leaf.toLowerCase() + '/'))
          )
            return;
          members.push(leaf + '/');
        } else if (!add(leaf)) return;
      }
    } else if (!enumerateCwd()) return;
    const modules: { path: string; digest: string }[] = [];
    if (rootLaunch) {
      let total = 0;
      for (const leaf of files.filter((leaf) => /\.dll$/i.test(leaf) && members.includes(leaf))) {
        total += Number(stat(leaf)?.size);
        if (total > 32 * 1024 * 1024) return;
        const module = launchIdentity(join(dir.path, leaf), true);
        if (!module.digest || module.canonical !== join(dir.path, leaf)) return;
        modules.push({ path: leaf, digest: module.digest });
      }
    }
    if (local && (!members.includes(name) || Number(stat(name)?.size) > 32 * 1024 * 1024)) return;

    const image = local ? launchIdentity(join(dir.path, name), true) : undefined;
    const digest = local ? image?.digest : consoleDigest(name);
    if (!digest || (image && image.canonical !== join(dir.path, name))) return;
    return {
      name,
      args,
      digest,
      inputs: [] as never[],
      output: undefined,
      protectedPaths,
      root: { dev: dir.dev, ino: dir.ino },
      original: { control, cwd: dir.path, files: members.sort(), systemImage: !local, modules },
    };
  }
  if (value.command.includes('/') || (value.workdir !== undefined && value.workdir !== '.')) return;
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
    original: undefined,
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
  return (
    value: Command,
    dir: Directory,
    mode: boolean | JobContext = false,
    commands?: Parameters<typeof planOperands>[1],
  ) => {
    if (
      control &&
      (typeof mode === 'boolean'
        ? mode
        : acceptedScopeLeaves(mode, 'shell.command').every((l) => l.mode === 'auto'))
    ) {
      if (windows) {
        const plan = consolePlan(value, dir, [...options[2], control], options[0], control);
        if (plan) return plan;
      } else if (
        process.platform === 'darwin' &&
        !isolatedProject(value) &&
        dir.path === options[0] &&
        value.cancellation === null &&
        !value.gui &&
        !value.access &&
        !value.permissions &&
        !value.background &&
        defaultShellScope(value.executionScope)
      ) {
        const operands = planOperands(dir.path, commands, [...options[2], control]);
        if (operands) return { operands };
      }
    }
    return literal(value, dir);
  };
}
type Plan = Exclude<
  NonNullable<ReturnType<ReturnType<typeof directPlanner>>>,
  { operands: unknown }
>;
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
      executor: plan.original ? 'original_console' : 'offline_console',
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
    const base = plan.original?.cwd ?? cwd;
    const files = createWorkspaceFiles({
      root: base,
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
      let view: Parameters<ReturnType<typeof consoleExecution>['start']>[6];
      if (plan.original) {
        const root = await files.inspectRootIdentity!();
        const identities = [root.device + ':' + root.inode];
        const paths = [''];
        for (const leaf of plan.original.files) {
          signal.throwIfAborted();
          const file = leaf.endsWith('/')
            ? await files.inspectRootIdentity!(leaf.slice(0, -1))
            : (await files.inspectIdentity(leaf)).file;
          if (!file) throw Error('operand_changed');
          paths.push(leaf);
          identities.push(file.device + ':' + file.inode);
        }
        view = {
          control: plan.original.control,
          systemImage: plan.original.systemImage,
          modules: plan.original.modules,
          root: cwd,
          cwd: base,
          files: paths,
          identities,
        };
      }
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
          view,
        )
        .finally(() => signal.removeEventListener('abort', cancel));
      running = false;
      signal.throwIfAborted();
      if (plan.output && result.output && result.code === 0) {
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
            inspectedEntries: result.inspectedEntries,
            ...(plan.original
              ? {
                  directoryEntries:
                    result.directoryEntries + (base === cwd ? 0 : plan.original.files.length),
                  leasedObjects: result.leasedObjects,
                  resourceHandles: result.resourceHandles,
                }
              : {}),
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
      'directory_limit',
      'directory_scope_denied',
      'process_timeout',
      'result_empty',
      'unadmitted_result',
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
          details: {
            exitCode: null,
            cleanupConfirmed: !unknown,
            reason: /^[a-z_]{1,70}$/.test(reason) ? reason : 'unconfirmed',
          },
        },
      },
    ];
  }
}
