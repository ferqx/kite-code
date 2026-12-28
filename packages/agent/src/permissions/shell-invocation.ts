import { createHash } from 'node:crypto';
import { acceptedScopeLeaves } from '../execution-runtime/authority';
import type { AuthorizationRequest, JobContext } from '../extensions';
import { sandboxRoute } from '../files-native-binding';
import { editableProjectPath } from '../jobs/project-commit';
import { absoluteAccessPath } from '../shell-access';
import { parseShellCommandInput, scopedNodeScript, scriptFetch, scriptGet } from '../shell-input';
import * as winComputer from '../tools/windows-computer';
import type { ShellConfigurationOptions } from './shell';
import { defaultShellScope } from './workspace-shell-read';

export function shellCommandKind(request: AuthorizationRequest): 'tool' | 'job' | undefined {
  if (request.definitionVersion !== '1') return undefined;
  if (request.kind === 'tool' && ['shell.execute', 'shell.launch'].includes(request.definitionId))
    return 'tool';
  if (request.kind === 'job' && request.definitionId === 'shell.command') return 'job';
  return undefined;
}
export function commandRequest(request: AuthorizationRequest, scoped: boolean) {
  const kind = shellCommandKind(request);
  if (!kind) return undefined;
  return parseShellCommandInput(
    request.input,
    kind === 'job' ? 'job' : request.definitionId === 'shell.execute' ? 'execute' : 'launch',
    scoped,
  );
}

export function isolatedProject(
  value: NonNullable<ReturnType<typeof commandRequest>>,
  atRoot = false,
) {
  return (
    (atRoot || value.workdir === undefined || value.workdir === '.') &&
    !value.gui &&
    value.executionScope.filesystem === 'workspace_write' &&
    value.executionScope.network === 'none' &&
    value.cancellation === null &&
    (projectTest(value.command) || projectScript(value.command))
  );
}

export const shellToolIds = [
  'computer.execute',
  'shell.execute',
  'shell.launch',
  'shell.read',
  'shell.wait',
  'shell.stop',
  'git.worktree',
] as const;

export function worktreeCommandDigest(
  request: AuthorizationRequest,
  worktree: { profile?: unknown; configuration: unknown; assets: unknown } | undefined,
  options: ShellConfigurationOptions,
) {
  if (!worktree?.profile) return undefined;
  return createHash('sha256')
    .update(
      JSON.stringify({
        namespace: 'builtin.shell.git-worktree-permission',
        version: 1,
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        input: request.input,
        configuration: worktree.configuration,
        assets: worktree.assets,
        launchProfile: worktree.profile,
        host: options.host ?? null,
      }),
    )
    .digest('hex');
}

type Parsed = NonNullable<ReturnType<typeof commandRequest>>;
export function managedShell(value: Parsed) {
  return Boolean(
    value.access?.service ||
      value.access?.network === 'preview' ||
      value.command.startsWith('kite get ') ||
      value.command.startsWith('kite run ') ||
      scriptFetch(value.command, value.access) ||
      scopedNodeScript(value.command, value.access),
  );
}
export function unsupportedAccess({ command, access }: Parsed) {
  return (
    !!access &&
    sandboxRoute(
      command,
      access.service ? 'preview' : (access.network ?? 'none'),
      access.read_paths ?? [],
      access.write_paths ?? [],
    ) !== 'process'
  );
}

export function managedEffects(value: Parsed, job: boolean, full: boolean, sameTask = false) {
  const outside = [...(value.access?.read_paths ?? []), ...(value.access?.write_paths ?? [])].some(
    absoluteAccessPath,
  );
  const download = scriptGet(value.command) ?? scriptFetch(value.command, value.access);
  const local =
    (download || value.command.startsWith('kite get ')) && value.access?.network === 'localhost';
  const effects = download
    ? (['read', 'network', 'process'] as const)
    : outside
      ? (['read', 'process', 'external'] as const)
      : value.command.startsWith('kite run ') || scopedNodeScript(value.command, value.access)
        ? value.access?.write_paths
          ? (['read', 'workspace_write', 'process'] as const)
          : (['read', 'process'] as const)
        : (['read', 'network'] as const);
  return {
    effects,
    ...(job && !full && (outside || (local && !sameTask))
      ? { requiresApproval: true as const }
      : { autoReview: 'none' as const }),
  };
}

// These select an isolated execution environment, never direct host access.
// A test can change its private tree but nothing is published. Scripts use
// the same OS boundary and only the bounded, validated diff can leave it.
// Match only simple literal environment assignments. Classification, review and
// dispatch always use the full original command, including all assignments.
function taskCommand(command: string) {
  return command.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=[a-zA-Z0-9_.-]+[ \t]+)+/u, '');
}

export function packageTask(input: string) {
  const command = taskCommand(input);
  const match = /^(?:npm|bun|pnpm|yarn) (?:run (build|format|test|lint|typecheck)|(test))$/u.exec(
    command,
  );
  return match?.[0] === command ? (match[1] ?? match[2]) : undefined;
}

export function projectTest(input: string) {
  const command = taskCommand(input);
  if (['test', 'lint', 'typecheck'].includes(packageTask(command) ?? '')) return true;
  return (
    /^(?:python3 -m (?:unittest(?: discover)?|pytest)|bun test)(?: [\w./-]+)*$/u.test(command) &&
    !command.includes('..') &&
    !command.includes(' /') &&
    !command.includes('\n')
  );
}
function literalWrite(command: string) {
  const line =
    /^(?:echo|printf)(?:[ \t]+(?:'[^'\n]*'|"[^"$\x60\\\n]*"|[\w.,:%/-]+))+[ \t]*>>?[ \t]*(\S+)$/u.exec(
      command,
    );
  const block = /^cat[ \t]+<<[ \t]*'([A-Za-z_]\w*)'[ \t]*>>?[ \t]*(\S+)[ \t]*\n/u.exec(command);
  const path = line?.[1] ?? block?.[2];
  if (
    !path ||
    !/^(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(path) ||
    !editableProjectPath(path)
  )
    return false;
  return block ? completeBlock(command, block) : line?.[0] === command;
}
function namedProjectScript(command: string) {
  const script =
    /^(?:python3 (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.py|node (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.[cm]?js|bun run (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.[jt]s|(?:sh|bash) (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.sh)(?: [\w.-]+)*$/u.exec(
      command,
    );
  return script?.[0] === command;
}

// Reading a build result in the same invocation must not narrow the script's
// inputs to just the filenames in argv. Keep the full command in the offline
// project sandbox. Only one script and literal local checks qualify.
function checkedProjectScript(command: string) {
  if (!command.includes('&&') || /[\r\n]/u.test(command)) return false;
  const parts = command.split('&&');
  if (parts.length > 16) return false;
  let scripts = 0;
  for (const part of parts) {
    const step = part.trim();
    if (namedProjectScript(step)) {
      if (++scripts > 1 || step.split(' ').includes('..')) return false;
    } else if (
      !/^(?:node|bun|python3) --version$/u.test(step) &&
      !/^printf '[^'&]*'$/u.test(step) &&
      !/^(?:cat|test -[efs]|ls(?: -l)?) (?:[\w-]+\/)*\w[\w.-]*$/u.test(step)
    )
      return false;
  }
  return scripts === 1;
}

export function projectScript(command: string) {
  if (literalWrite(command) || ['build', 'format'].includes(packageTask(command) ?? ''))
    return true;
  if (namedProjectScript(command) || checkedProjectScript(command)) return true;
  // The entire interpreter program is opaque. The outer shell must pass a
  // single literal argument. No unquoted redirects, extra steps or expansions.
  const inline =
    /^(?:python3 -c|(?:node|bun) -[ep]|(?:sh|bash) -c) (?:'[^']+'|"[^"\x60$\\]+")$/u.exec(command);
  if (inline?.[0] === command) return true;
  const heredoc = /^python3(?:[ \t]+-)?[ \t]*<<[ \t]*'([A-Za-z_]\w*)'\n/u.exec(command);
  return !!heredoc && completeBlock(command, heredoc);
}
function completeBlock(command: string, heredoc: RegExpExecArray) {
  const lines = command.slice(heredoc[0].length).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.length > 1 && lines.pop() === heredoc[1] && !lines.includes(heredoc[1]!);
}

// Preserve the original command in the authorization digest. Only a plain
// single entry at the root can select the offline project execution route.
export function automaticProject(
  value: NonNullable<ReturnType<typeof commandRequest>>,
  enabled: boolean,
  context?: JobContext,
) {
  if (
    !enabled ||
    value.gui ||
    value.access ||
    value.permissions ||
    value.timeoutMs !== null ||
    value.cancellation === 'detached' ||
    (value.workdir && value.workdir !== '.')
  )
    return;
  const match = /^node (?:\.\/)?([A-Za-z0-9_][\w-]*\.[cm]?js)$/u.exec(value.command);
  if (!match || match[0] !== value.command) return;
  if (
    context &&
    !acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto')
  )
    return;
  return 'kite run ' + match[1] + ' --project';
}

export function desktopChecks(
  options: ShellConfigurationOptions,
  scratch: boolean,
  trustedWorkerLaunch: (command: string) => unknown,
  desktopEnabled?: () => boolean,
) {
  const { host, windows } = options;
  const desktopCli = options.env.KITE_AGENT_DESKTOP ?? host?.desktopCli;
  const usesDesktop = (command: string) =>
    command.startsWith('computer_execute ') ||
    /\$(?:\{)?(?:env:)?KITE_AGENT_DESKTOP\b|%KITE_AGENT_DESKTOP%/i.test(command) ||
    (!!desktopCli && command.includes(desktopCli));
  const legacyDesktop = (command: string) =>
    !!windows && (usesDesktop(command) || winComputer.invokesWindowsDesktop(command));
  const desktopDisabled = () => !!desktopEnabled && !desktopEnabled();
  // Eligibility only selects a tighter OS profile. Access to the workspace
  // always requires a separate decision, even for indirect file operations.
  const usesManagedScratch = (value: NonNullable<ReturnType<typeof commandRequest>>) =>
    !!scratch &&
    !!host &&
    options.platform === 'darwin' &&
    value.workdir === '$KITE_SCRATCH_DIR' &&
    defaultShellScope(value.executionScope) &&
    !value.gui &&
    !usesDesktop(value.command) &&
    !value.command.includes('KITE_WORKSPACE_DIR') &&
    !trustedWorkerLaunch(value.command);

  return { desktopCli, usesDesktop, legacyDesktop, desktopDisabled, usesManagedScratch };
}
