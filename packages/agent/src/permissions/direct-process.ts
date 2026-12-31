import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { acceptedScopeLeaves } from '../execution-runtime/authority';
import { publicEgress } from '../execution-runtime/network-broker';
import type { JobContext, JobDefinition, JobEvent, JobHandle } from '../extensions';
import { consoleDigest, consoleExecution } from '../files-native-binding';
import { launchIdentity } from '../jobs/launch-identity';
import { privateName, restrictedProjectName } from '../jobs/project-commit';
import { shellCompletion } from '../jobs/shell-completion';
import { AgentError } from '../storage/types';
import { createWorkspaceFiles } from '../tools/files';
import type { LiteralRead } from './shell-command-policy';
import type { commandRequest } from './shell-invocation';
import { textPlanner } from './text-sandbox';
import { defaultShellScope, sensitive } from './workspace-shell-read';

type Directory = { path: string; dev: string; ino: string };
type Command = NonNullable<ReturnType<typeof commandRequest>>;
const limit = 8 * 1024 * 1024;

type Commands = readonly (readonly string[])[] | null | undefined;
type WindowsRunner = { path: string; digest: string };

// The host only derives the file set. The existing shell evaluates the original
// command under an offline profile that cannot read or modify the workspace.
export function planOperands(cwd: string, commands: Commands, protectedRoots: readonly string[]) {
  if (!commands?.length || commands.length > 16) return;
  const leaves = new Set<string>();
  for (const [program, ...args] of commands) {
    // The flat operand copy has no Git index, refs or worktree registration.
    // Keep the entire compound command on the ordinary authorized Git path.
    if (program?.toLowerCase() === 'git') return;
    if (!program || !/^[a-zA-Z0-9_+-]+$/.test(program)) return;
    for (const word of args) {
      if (/[/\0]/u.test(word) || word.startsWith('.') || privateName.test(word)) return;
      if (/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,115}$/u.test(word)) leaves.add(word);
    }
  }
  if (leaves.size < 2 || leaves.size > 16) return;
  for (const root of protectedRoots) {
    const rel = relative(cwd, root);
    if (!rel || relative(root, cwd).split(sep)[0] !== '..') return;
    if (
      [...leaves].some(
        (name) => name.normalize().toLowerCase() === rel.split(sep)[0]!.normalize().toLowerCase(),
      )
    )
      return;
  }
  const absent: string[] = [];
  const sources = [];
  let bytes = 0;
  for (const name of leaves) {
    const path = join(cwd, name);
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat) {
      if (restrictedProjectName.test(name)) return;
      absent.push(name);
    } else {
      bytes += Number(stat.size);
      if (
        !stat.isFile() ||
        stat.nlink !== 1n ||
        (process.platform === 'win32' && bytes > limit) ||
        realpathSync.native(path) !== path
      )
        return;
      sources.push({
        name,
        dev: String(stat.dev),
        ino: String(stat.ino),
        change: String(stat.ctimeNs),
      });
    }
  }
  return absent.length && sources.length ? { sources, absent } : undefined;
}
export type FileSelection = NonNullable<ReturnType<typeof planOperands>>;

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
    const path = arg.endsWith('/') ? arg.slice(0, -1) : arg;
    if (local && localPath(path)) {
      files.push(path);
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
  runner: WindowsRunner,
) {
  const proxy = value.access?.network === 'public' && Object.keys(value.access).length === 1;
  if (
    value.gui ||
    (value.access && !proxy) ||
    value.permissions ||
    value.background ||
    (value.cancellation !== null && !(proxy && value.cancellation === 'attached')) ||
    value.timeoutMs !== null ||
    !consoleScope(value.executionScope, proxy)
  )
    return;
  const local = value.command.startsWith('./');
  const rootLaunch = local && dir.path === workspace;
  if ((proxy && !rootLaunch) || (!local && dir.path !== workspace)) return;
  const parsed = operands(
    local ? value.command.slice(2) : value.command,
    rootLaunch || (!local && value.command.includes('/')),
  );
  if (!parsed) return;
  const { name, args } = parsed;
  // Public egress never implies permission to upload a same-named file.
  // Bind only the image, even if an argument is an existing directory.
  const files = proxy ? [] : parsed.files;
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
            (!local && !args.includes(leaf + '/')) ||
            [name, ...files].some((f) => f.toLowerCase().startsWith(leaf.toLowerCase() + '/'))
          )
            return;
          members.push(leaf + '/');
        } else if (args.includes(leaf + '/') || !add(leaf)) return;
      }
    } else if (!add(name)) return;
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
      original: {
        control,
        cwd: dir.path,
        files: members.sort(),
        systemImage: !local,
        modules,
        ...(proxy ? { runner } : {}),
      },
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

// MSYS requires a global object directory inaccessible to a strict AppContainer.
// Only the closed set below has a native equivalent over the selected byte streams.
export function literalFileExpression(node: LiteralRead): boolean {
  if (!('argv' in node))
    return literalFileExpression(node.left) && literalFileExpression(node.right);
  const [program, ...args] = node.argv;
  const leaf = (a: string) =>
    /^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,115}$/u.test(a) && !a.endsWith(' ') && !a.endsWith('.');
  if (program === 'true' || program === 'false') return !args.length;
  if (program === 'cp') return args.length === 2 && args.every(leaf);
  if (program === 'cat') return args.length <= 1 && args.every(leaf);
  if (program === 'cmp')
    return (
      args.length === 3 && args[0] === '-s' && (args[1] === '-' || leaf(args[1]!)) && leaf(args[2]!)
    );
  return false;
}

export function directPlanner(
  windows: WindowsRunner | undefined,
  control: string | undefined,
  ...options: Parameters<typeof textPlanner>
) {
  const literal = textPlanner(...options);
  return (
    value: Command,
    dir: Directory,
    mode: boolean | JobContext = false,
    commands?: Parameters<typeof planOperands>[1],
    interpreter?: { path: string; digest: string; powerShell: boolean; expression?: LiteralRead },
  ) => {
    if (
      control &&
      (typeof mode === 'boolean'
        ? mode
        : acceptedScopeLeaves(mode, 'shell.command').every((l) => l.mode === 'auto'))
    ) {
      if (windows) {
        const plan = consolePlan(
          value,
          dir,
          [...options[2], control],
          options[0],
          control,
          windows,
        );
        if (plan) return plan;
        if (
          interpreter &&
          (interpreter.powerShell ||
            (interpreter.expression && literalFileExpression(interpreter.expression))) &&
          commands?.length &&
          !value.access &&
          !value.gui &&
          !value.background &&
          value.cancellation === null &&
          !value.permissions &&
          value.timeoutMs === null &&
          defaultShellScope(value.executionScope) &&
          dir.path === options[0] &&
          Buffer.byteLength(value.command) < 7000
        ) {
          const selection = planOperands(dir.path, commands, [...options[2], control]);
          if (selection?.absent.length === 1) {
            const args = interpreter.powerShell
              ? [
                  '-NoLogo',
                  '-NoProfile',
                  '-NonInteractive',
                  '-Command',
                  "$ErrorActionPreference='Stop'; $env:PSModulePath=$PSHOME+'\\Modules'; Import-Module Microsoft.PowerShell.Management -ErrorAction Stop;\n" +
                    value.command,
                ]
              : ['--file-expression', JSON.stringify(interpreter.expression)];
            if (Buffer.byteLength(args.join(' ')) > 7500) return;
            return {
              name: interpreter.powerShell ? interpreter.path : windows.path,
              digest: interpreter.powerShell ? interpreter.digest : windows.digest,
              args,
              interpreter: true as const,
              inputs: selection.sources.map(({ name, dev, ino, change }) => ({
                file: name,
                device: dev,
                inode: ino,
                change,
                size: String(lstatSync(join(dir.path, name)).size),
              })),
              original: undefined,
              output: selection.absent[0]!,
              root: { dev: dir.dev, ino: dir.ino },
              protectedPaths: [] as string[],
            };
          }
        }
      } else if (
        process.platform === 'darwin' &&
        commands?.length &&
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
export function publicConsole(plan: ReturnType<ReturnType<typeof directPlanner>>) {
  return !!plan && 'original' in plan && !!plan.original?.runner;
}
// Called both before consent and with the final Store-bound scope.
export function confinedConsole(
  mode: string | undefined,
  scope: unknown,
  proxy: boolean,
  query: boolean,
) {
  return (mode === 'auto' || (mode === 'accept_edits' && query)) && consoleScope(scope, proxy);
}
export function consoleScope(scope: unknown, proxy: boolean) {
  return proxy
    ? !!scope &&
        typeof scope === 'object' &&
        'filesystem' in scope &&
        scope.filesystem === 'workspace_write' &&
        'network' in scope &&
        scope.network === 'internet'
    : defaultShellScope(scope);
}
type Plan = Exclude<
  NonNullable<ReturnType<ReturnType<typeof directPlanner>>>,
  { operands: unknown }
>;
export async function startDirectJob(
  job: JobDefinition,
  context: JobContext,
  cwd: string,
  plan: Plan,
  owners: WeakMap<JobHandle, JobDefinition>,
) {
  if ('path' in plan) {
    const events = await execute(cwd, plan, context.signal);
    return shellCompletion(
      job,
      owners,
      { reference: { executor: 'workspace_text', path: plan.path } },
      events,
    );
  }
  const leaves = acceptedScopeLeaves(context, 'shell.command');
  if (
    !leaves.length ||
    leaves.some(
      (l) =>
        l.mode !== 'auto' ||
        l.nativeUserProcess ||
        !consoleScope(l.executionScope, publicConsole(plan)),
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
  return shellCompletion(job, owners, handle, execute(cwd, plan, signal), stop);
}
async function execute(cwd: string, plan: Plan, signal: AbortSignal): Promise<JobEvent[]> {
  const started = performance.now();
  let running = false;
  let publishing = false;
  let closing = false;
  let proxy: Awaited<ReturnType<typeof publicEgress>> | undefined;
  try {
    signal.throwIfAborted();
    const base = 'original' in plan ? (plan.original?.cwd ?? cwd) : cwd;
    const files = createWorkspaceFiles({
      root: base,
      expectedRootIdentity: plan.root,
      strictReads: true,
      protectReads: true,
      protectedPaths: plan.protectedPaths,
    });
    try {
      if ('path' in plan) {
        signal.throwIfAborted();
        publishing = true;
        await files.write({ path: plan.path, content: plan.content, base: null });
        publishing = false;
        return [
          {
            type: 'terminal',
            supervision: 'ended',
            result: {
              outcome: 'succeeded',
              content: '',
              details: { exitCode: 0, executionCwd: cwd, cleanupConfirmed: true },
            },
          },
        ];
      }
      const bytes: Buffer[] = [];
      const identities: { device: string; inode: string }[] = [];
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
        identities.push(snapshot.baseline);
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
        const runner = plan.original.runner;
        if (runner) proxy = await publicEgress(signal);
        view = {
          ...(proxy && runner
            ? { proxy: proxy.url, runnerDigest: runner.digest, runnerPath: runner.path }
            : {}),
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
          'interpreter' in plan && plan.interpreter,
        )
        .finally(() => signal.removeEventListener('abort', cancel));
      running = false;
      signal.throwIfAborted();
      if (plan.output && result.output && result.code === 0) {
        for (const [index, input] of plan.inputs.entries()) {
          const actual = await files.readBytes(input.file, { maxBytes: limit, signal });
          if (
            actual.baseline.device !== identities[index]!.device ||
            actual.baseline.inode !== identities[index]!.inode ||
            String(lstatSync(join(cwd, input.file), { bigint: true }).ctimeNs) !== input.change ||
            !Buffer.from(actual.bytes).equals(bytes[index]!)
          )
            throw Error('operand_changed');
        }
        signal.throwIfAborted();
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
            networkGuard: result.networkGuard,
            mappedBytes: result.projected ? result.mappedBytes : size,
            mappedFiles: result.projected ? result.mappedFiles : bytes.length,
            ...(result.projected ? { directoryView: 'projected' } : {}),
            inspectedEntries: result.inspectedEntries,
            ...(plan.original
              ? {
                  directoryEntries: result.directoryEntries,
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
      proxy?.dispose();
      closing = true;
      await files.close();
      closing = false;
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    const confirmed = [
      'process_cancelled',
      'cancelled_before_spawn',
      'worker_image_changed',
      'invalid_operands',
      'directory_limit',
      'directory_scope_denied',
      'process_timeout',
      'network_lease_lost',
      'result_empty',
      'unadmitted_result',
    ].includes(reason);
    const text = 'path' in plan;
    const conflict = reason === 'file_baseline_conflict';
    const unknown =
      closing ||
      (running && !confirmed) ||
      (publishing && !conflict) ||
      (text && !signal.aborted && !conflict);
    let content = confirmed ? reason : 'console_request_failed';
    if (text) content = signal.aborted ? 'cancelled' : reason;
    if (unknown) content = text ? 'text_creation_unconfirmed' : 'console_cleanup_unknown';
    return [
      {
        type: 'terminal',
        supervision: unknown ? 'unknown' : 'ended',
        result: {
          outcome: !unknown && signal.aborted ? 'cancelled' : 'failed',
          content,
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
