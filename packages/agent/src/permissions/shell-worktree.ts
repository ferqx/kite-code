import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import type { JobDefinition } from '../extensions';
import type { Store } from '../storage/port';
import { stableWorktreeIdentity } from '../tools/git-worktree/approval-scope';
import {
  inspectWorktreeExecutionRoot,
  inspectWorktreeSource,
} from '../tools/git-worktree/execution-root';
import { containsPath, exists, identity, targetPath } from '../tools/git-worktree/paths';
import type { createShellCommandPolicy, LiteralRead } from './shell-command-policy';
import { quote } from './shell-search';
import type { ShellCheckout } from './shell-worktree-command';
import {
  createReadPlanner,
  sensitive,
  simpleGitConfig,
  workspaceShellRead,
} from './workspace-shell-read';
import { captureTemporaryWorktreeRoots, isTemporaryWorktreePath } from './worktree-path-policy';

const inspectGit = promisify(execFile);

/** Prove all post-checkout file operands together, without checking anything out.
 * A literal tree path never follows a symlink or descends into a submodule. */
async function verifyCheckoutFiles(
  git: string,
  fixed: string[],
  oid: string,
  paths: string[],
  options: { cwd: string; env: Record<string, string>; signal: AbortSignal },
) {
  const { stdout } = await inspectGit(
    git,
    [...fixed, '--literal-pathspecs', 'ls-tree', '-z', oid, '--', ...paths],
    { ...options, timeout: 2500, maxBuffer: 65536 },
  );
  const ordinary = new Set<string>();
  for (const entry of stdout.split('\0')) {
    const match = /^100(?:644|755) blob [a-f0-9]+\t(.+)$/u.exec(entry);
    if (match) ordinary.add(match[1]!);
  }
  return paths.every((path) => ordinary.has(path));
}

function checkedFile(target: string, relative: string, command: string) {
  let file = target;
  const checks = ['/bin/test ! -L ' + quote(file)];
  for (const part of relative.split('/')) {
    file = join(file, part);
    checks.push('/bin/test ! -L ' + quote(file));
  }
  checks.push('/bin/test -f ' + quote(file), command);
  return checks.join(' && ');
}

/** This is a single Shell Job. Never switch execution roots or mint a managed checkout receipt. */
export async function externalCheckout(
  checkout: ShellCheckout,
  cwd: string,
  workspace: string,
  common: string | undefined,
  git: string,
  protectedPaths: readonly string[],
  signal: AbortSignal,
) {
  const parts = checkout.path.split('/');
  const path = resolve(cwd, checkout.path);
  if (containsPath(workspace, path) || (common && containsPath(common, path))) return;
  try {
    // Do not normalize ambiguous paths across a missing directory or a symlink.
    if (
      !containsPath(workspace, cwd) ||
      parts.slice(0, parts.lastIndexOf('..') + 1).some((part) => part !== '..' && part !== '.') ||
      /[\p{Cc}\p{Cf}]/u.test(path) ||
      sensitive.test(path) ||
      path.split('/').includes('.git')
    )
      return null;
    const target = targetPath(path);
    if (
      target !== path ||
      exists(target) ||
      protectedPaths.some((root) => containsPath(root, target) || containsPath(target, root))
    )
      return null;
    const temporary = await captureTemporaryWorktreeRoots({
      platform: process.platform,
      temporaryDirectory: tmpdir(),
      environment: process.env,
    });
    if (isTemporaryWorktreePath(target, temporary)) return null;
    const source = inspectWorktreeSource(cwd, workspace);
    if (
      source.kind === 'bare' ||
      source.root !== workspace ||
      dirname(workspace).includes(':') ||
      (!containsPath(workspace, source.commonDir) && source.commonDir !== common) ||
      !simpleGitConfig(source)
    )
      return null;
    const parent = stableWorktreeIdentity(identity(dirname(target)));
    const env = {
      PATH: '/usr/bin:/bin',
      GIT_CEILING_DIRECTORIES: dirname(workspace),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
    };
    const fixed = [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'submodule.recurse=false',
      '-c',
      'gc.auto=0',
      '-c',
      'maintenance.auto=false',
    ];
    const base = checkout.ref ?? 'HEAD';
    const { stdout } = await inspectGit(
      git,
      [...fixed, 'rev-parse', '--verify', '--end-of-options', base + '^{commit}'],
      { cwd, env, signal, timeout: 2500, maxBuffer: 4096 },
    );
    const oid = stdout.trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(oid)) return null;
    // Detached and new branches can use the precise commit. Preserve Git's
    // ordinary branch selection semantics when the user asks for an existing branch.
    const pinned = checkout.options.some((opt) => ['-d', '--detach', '-b'].includes(opt));
    const paths = (checkout.queries ?? []).flatMap((check) =>
      check.kind === 'file' ? [check.relative] : [],
    );
    if (
      paths.length &&
      (!pinned ||
        !(await verifyCheckoutFiles(git, fixed, oid, paths, { cwd: source.root, env, signal })))
    )
      return null;
    const gitPrefix = [
      '/usr/bin/env',
      '-i',
      ...Object.entries(env).map(([k, v]) => k + '=' + v),
      git,
      ...fixed,
    ];
    const argv = [
      ...gitPrefix,
      'worktree',
      'add',
      ...checkout.options,
      '--',
      target,
      ...(pinned ? [oid] : checkout.ref ? [checkout.ref] : []),
    ];
    // Reserve only the new leaf, inside the supervised command. Git accepts an
    // empty directory. An entry that appeared after approval is never adopted.
    const command = [
      '/bin/mkdir -m 700 ' + quote(target),
      argv.map(quote).join(' '),
      ...(checkout.queries ?? []).map((check) => {
        if (check.kind === 'file') return checkedFile(target, check.relative, check.command);
        if (check.kind !== 'git') return check.kind + ' ' + check.argv.map(quote).join(' ');
        return [...gitPrefix, ...(check.inTarget ? ['-C', target] : []), ...check.argv]
          .map(quote)
          .join(' ');
      }),
    ].join(' && ');
    return {
      action: 'create' as const,
      target,
      anchor: parent,
      command,
      oid,
      repository: {
        root: source.root,
        commonDir: source.commonDir,
        gitDir: source.gitDir,
        rootIdentity: stableWorktreeIdentity(source.rootIdentity),
        gitIdentity: stableWorktreeIdentity(source.gitIdentity),
        commonIdentity: stableWorktreeIdentity(source.commonIdentity),
      },
    };
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

type ShellSyntax = Awaited<
  ReturnType<Awaited<ReturnType<typeof createShellCommandPolicy>>['classify']>
>;

/** Eligibility for a one-off prompt, never a grant. An unrecognized read,
 * control flow or external operand alone is not a reason to ask for writes. */
export function checkoutWriteCandidate(syntax: ShellSyntax) {
  const actions = syntax.hazards ?? [];
  if (
    actions.some(
      (h) => h.reason !== 'scope_change' && h.program !== 'redirect' && h.program !== 'append',
    )
  )
    return false;
  if (actions.some((h) => h.program === 'redirect' || h.program === 'append')) return true;
  const commands = syntax.plainCommands ?? syntax.groupedCommands ?? syntax.networkOperands;
  return (
    commands?.some(([program, ...args]) => {
      const name = program?.split('/').at(-1) ?? '';
      if (name === 'sed') return args.some((arg) => arg.startsWith('-i'));
      if (name === 'git') return args[0] === 'apply' && !args.includes('--check');
      return /^(?:python(?:3(?:\.\d+)?)?|node|bun|ruby|perl|bash|sh|zsh|patch|apply_patch|cp|mv|mkdir|touch|tee)$/u.test(
        name,
      );
    }) ?? false
  );
}

/** A later Job has no rights from creation. Revalidate both ends of the
 * registration, and ask separately before replacing its workspace write root. */
export function linkedCheckoutCommand(
  project: string,
  target: string,
  command: string,
  expression: LiteralRead | undefined,
  git: string,
  shell: string,
  rgPath: string,
  protectedPaths: readonly string[],
) {
  if (
    containsPath(project, target) ||
    containsPath(target, project) ||
    /[\p{Cc}\p{Cf}]/u.test(target) ||
    sensitive.test(target) ||
    target.split('/').includes('.git') ||
    protectedPaths.some((root) => containsPath(root, target) || containsPath(target, root))
  )
    return;
  try {
    const current = inspectWorktreeExecutionRoot(project, target);
    if (current.path !== target) return;
    // A command which can already be verified as a local read does not
    // request writes. It keeps the ordinary external-read policy.
    if (
      workspaceShellRead(
        {
          cwd: target,
          root: target,
          common: current.commonDirectory.path,
          git,
          shell,
          rgPath,
          protectedPaths,
        },
        expression,
      )
    )
      return;
    return {
      action: 'write' as const,
      target,
      command,
      anchor: { ...current.identity, birthtimeNs: current.checkoutBirthtime },
      registration: current.repositoryRevision,
    };
  } catch {
    return;
  }
}
export type CheckoutLaunch = NonNullable<
  Awaited<ReturnType<typeof externalCheckout>> | ReturnType<typeof linkedCheckoutCommand>
>;

export type ShellCreationLookup = (
  scope: Extract<Parameters<Store['hasWorktreeCreation']>[0], { shellInspection: unknown }>,
) => Promise<boolean>;

type Creation = Extract<CheckoutLaunch, { action: 'create' }>;

function observedRevision({ target, repository, anchor }: Creation) {
  try {
    const current = inspectWorktreeExecutionRoot(repository.root, target);
    const matches = (path: string, expected: typeof anchor) =>
      isDeepStrictEqual(stableWorktreeIdentity(identity(path)), expected);
    if (
      current.path === target &&
      matches(dirname(target), anchor) &&
      matches(repository.root, repository.rootIdentity) &&
      matches(repository.commonDir, repository.commonIdentity) &&
      matches(repository.gitDir, repository.gitIdentity)
    )
      return current.repositoryRevision;
  } catch {
    // Missing evidence cannot change the original command result.
  }
  return undefined;
}

/** The host records the checkout identity only after the supervised Git process has stopped. */
export function observeCheckoutCreation(job: JobDefinition, creation: Creation): JobDefinition {
  return {
    ...job,
    async *observe(handle) {
      for await (const event of job.observe(handle)) {
        if (
          event.type !== 'terminal' ||
          event.supervision !== 'ended' ||
          event.result.outcome !== 'succeeded'
        ) {
          yield event;
          continue;
        }
        const { details } = event.result;
        if (
          details &&
          typeof details === 'object' &&
          !Array.isArray(details) &&
          details.exitCode === 0
        ) {
          const revision = observedRevision(creation);
          if (revision) {
            yield {
              ...event,
              result: { ...event.result, details: { ...details, shellCheckoutRevision: revision } },
            };
            continue;
          }
        }
        yield event;
      }
    },
  };
}

export async function checkoutInspection(
  lookup: ShellCreationLookup,
  owner: { sessionId: string; rootWorkCommandId?: string },
  repositoryRevision: string,
  read: Parameters<typeof createReadPlanner>[0],
  ...args: Parameters<ReturnType<typeof createReadPlanner>>
) {
  const [, classified, target] = args;
  if (!owner.rootWorkCommandId || !classified.readExpression || classified.hazards?.length) return;
  const created = await lookup({
    sessionId: owner.sessionId,
    path: target,
    shellInspection: { rootWorkCommandId: owner.rootWorkCommandId, repositoryRevision },
  });
  if (!created) return;
  try {
    // Recheck after the Store read. Git registration alone does not establish task ownership.
    const project = read.root;
    const current = inspectWorktreeExecutionRoot(project, target);
    if (current.path !== target || current.repositoryRevision !== repositoryRevision) return;
    const common = current.commonDirectory;
    const plan = createReadPlanner({ ...read, root: target, common: common.path })(...args);
    if (!plan) return;
    return {
      ...plan,
      inspection: { project, repositoryRevision, ...(plan.linkedGitRead ? { common } : {}) },
    };
  } catch {
    return;
  }
}
