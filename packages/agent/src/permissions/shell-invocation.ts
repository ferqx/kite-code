import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AuthorizationRequest } from '../extensions';
import { sandboxRoute } from '../files-native-binding';
import { projectScript, projectTest } from '../jobs/project-view';
import { absoluteAccessPath } from '../shell-access';
import { parseShellCommandInput, scopedNodeScript, scriptFetch, scriptGet } from '../shell-input';
import type { ShellConfigurationOptions } from './shell';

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

export function managedShellEnvironment(
  options: ShellConfigurationOptions,
  cwd: string,
  hasScratch: boolean,
  omitDesktop: boolean,
  scratchOnly: boolean,
  publicationTarget: string | undefined,
  bunDigest: string,
) {
  const windows = options.windows;
  const env = { ...options.env };
  if (publicationTarget) {
    for (const key of Object.keys(env))
      if (!['KITE_DOCUMENTS_BUN', 'KITE_DOCUMENTS_HELPER', 'KITE_DOCUMENTS_NODE'].includes(key))
        delete env[key];
    env.PATH = '/usr/bin:/bin';
    env.KITE_WORKSPACE_DIR = cwd;
  } else if (scratchOnly) {
    for (const key of Object.keys(env))
      if (
        ![
          'PATH',
          'LANG',
          'LC_ALL',
          'LC_CTYPE',
          'KITE_OFFICE_CLI',
          'KITE_OFFICE_SKILLS_DIR',
          'OFFICECLI_SKIP_UPDATE',
        ].includes(key)
      )
        delete env[key];
    // /usr/bin/python3 is an xcrun shim. Resolve only an installed, already
    // readable developer runtime ahead of the shim in isolated scratch Jobs.
    const locations = [
      '/Applications/Xcode.app/Contents/Developer',
      '/Library/Developer/CommandLineTools',
    ];
    const developer = locations.find((path) => existsSync(path + '/usr/bin/python3'));
    if (developer && env.PATH)
      env.PATH = env.PATH.split(':')
        .flatMap((entry) => (entry === '/usr/bin' ? [developer + '/usr/bin', entry] : [entry]))
        .join(':');
  } else if (hasScratch) env.KITE_WORKSPACE_DIR = cwd;
  if (windows && env.KITE_DOCUMENTS_NODE === options.bunExecutable)
    env.KITE_DOCUMENTS_NODE_SHA256 = bunDigest;
  if (windows || omitDesktop)
    for (const key of Object.keys(env))
      if (key.toUpperCase() === 'KITE_AGENT_DESKTOP') delete env[key];
  return env;
}

export function isolatedProject(value: NonNullable<ReturnType<typeof commandRequest>>) {
  return (
    (value.workdir === undefined || value.workdir === '.') &&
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
