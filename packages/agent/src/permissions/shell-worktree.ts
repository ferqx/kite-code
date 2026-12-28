import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { stableWorktreeIdentity } from '../tools/git-worktree/approval-scope';
import {
  inspectWorktreeExecutionRoot,
  inspectWorktreeSource,
} from '../tools/git-worktree/execution-root';
import { containsPath, exists, identity, targetPath } from '../tools/git-worktree/paths';
import type { createShellCommandPolicy, LiteralRead } from './shell-command-policy';
import { quote } from './shell-search';
import type { ShellCheckout } from './shell-worktree-command';
import { sensitive, simpleGitConfig, workspaceShellRead } from './workspace-shell-read';
import { captureTemporaryWorktreeRoots, isTemporaryWorktreePath } from './worktree-path-policy';

const inspectGit = promisify(execFile);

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
    const argv = [
      '/usr/bin/env',
      '-i',
      ...Object.entries(env).map(([k, v]) => k + '=' + v),
      git,
      ...fixed,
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
      ...(checkout.report ? ['printf ' + checkout.report.map(quote).join(' ')] : []),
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
