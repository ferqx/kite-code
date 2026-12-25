import { managedNetwork } from './execution-runtime/network-scope';
import { modelIdentifier } from './model-identifier';
import { accessScope, parseAccess, type ShellAccess } from './shell-access';
import type { Json, JsonSchema } from './storage/types';

export type ShellScope = {
  filesystem: 'workspace_write' | 'full_access';
  network: 'none' | 'internet';
};

export const permissionsSchema = {
  type: 'object',
  properties: {
    filesystem: {
      enum: ['workspace_write', 'full_access'],
      description:
        'Requested write scope. workspace_write is the default workspace and permitted private temporary-directory scope. full_access requests outside writes; it does not select Full approval mode or remove protected-resource restrictions.',
    },
    network: {
      enum: ['none', 'internet'],
      description:
        'Requested network scope. none is the offline default; permission to write files does not grant network access. internet requests network access including localhost, 127.0.0.1, ::1, the local network and the Internet. Network and filesystem requests are independent.',
    },
  },
  required: ['filesystem', 'network'],
  additionalProperties: false,
};

const guiApplicationNameLimit = 128;
// Private Job metadata for computer.execute. Never part of a Shell tool.
export const computerJobAppSchema: JsonSchema = {
  type: 'string',
  minLength: 1,
  maxLength: guiApplicationNameLimit,
};

export function validShellOutputTokens(value: Json): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** The persisted logical Tool identity survives attempts; command text never selects an identity. */
export function shellOperationKey(key: Json | undefined, executionId: string): string {
  return typeof key === 'string' ? key : `sh_${modelIdentifier(executionId)}`;
}

export function frameworkCommand(command: string) {
  const match =
    /^(vite|next dev|npm run dev|(?:pnpm|bun|yarn) (?:run )?dev)(?:( --)? --port ([0-9]{4,5}))?$/u.exec(
      command,
    );
  if (!match || command !== match[0]) return;
  const entry = match[1]!;
  if (match[3] && Boolean(match[2]) !== (entry === 'npm run dev')) return;
  return { entry, port: match[3] ? Number(match[3]) : null };
}
export function backgroundService(cmd: string) {
  if (/^kite preview (?:dist|public|out|build)(?: --port [0-9]{4,5})?$/u.test(cmd))
    return 'preview' as const;
  if (
    /^(?:kite dev (?:dist|public|out|build)(?: --node)?|node server\.c?js)(?: --port [0-9]{4,5})?$/u.test(
      cmd,
    ) ||
    /^node [A-Za-z0-9_][\w-]*\.c?js --port [0-9]{4,5}$/u.test(cmd) ||
    frameworkCommand(cmd)
  )
    return 'dev' as const;
  return undefined;
}
export function scriptOperands(command: string) {
  const match = /^kite run ([A-Za-z0-9_][\w-]*\.(?:c?js|py)) (.+)$/u.exec(command);
  if (!match || match[2]!.startsWith('--')) return;
  // This is a closed operand grammar, never evaluated by a shell.
  const token = /(?:^| )(?:'([\p{L}\p{N}_./:\\ -]+)'|([\p{L}\p{N}_./:\\-]+)|>)/uy;
  const args: string[] = [];
  while (token.lastIndex < match[2]!.length) {
    const part = token.exec(match[2]!);
    if (!part || args.length >= 10) return;
    args.push(part[1] ?? part[2] ?? '>');
  }
  const redirect = args.indexOf('>');
  if (redirect >= 0 && (redirect !== args.length - 2 || args.at(-1) === '>')) return;
  const output = redirect >= 0 ? args.at(-1) : undefined;
  const paths = redirect >= 0 ? args.slice(0, redirect) : args;
  const access = parseAccess({
    ...(paths.length ? { read_paths: paths } : {}),
    ...(output ? { write_paths: [output] } : {}),
  });
  if (access) return { file: match[1]!, access };
  return undefined;
}
// URL operands are ordinary argv. Only narrow scopes select the guest
// transport. A local grant can identify exactly one task endpoint.
function fetchOperands(command: string) {
  const match =
    /^kite run ([A-Za-z0-9_][\w-]*\.py) --fetch ((?:https?:\/\/[\w.:/-]+)(?: https?:\/\/[\w.:/-]+){0,3})$/u.exec(
      command,
    ) ??
    /^node (?:\.\/)?([A-Za-z0-9_][\w-]*\.[cm]?js) ((?:https?:\/\/[\w.:/-]+)(?: https?:\/\/[\w.:/-]+){0,3})$/u.exec(
      command,
    );
  if (!match || command !== match[0]) return;
  const urls = match[2]!.split(' ');
  return { file: match[1]!, urls };
}
export function scriptFetch(command: string, access?: ShellAccess) {
  if (!['public', 'localhost'].includes(access?.network ?? '')) return;
  const fetch = fetchOperands(command);
  if (access?.network === 'localhost' && fetch?.urls.length !== 1) return;
  return fetch;
}
export function scriptGet(command: string) {
  return /^kite run ([A-Za-z0-9_][\w-]*\.cjs) --get (https?:\/\/\S+)$/u.exec(command);
}
export function scopedNodeScript(command: string, access?: ShellAccess) {
  return (
    !!(access?.read_paths || access?.write_paths) &&
    /^node [A-Za-z0-9_][\w-]*\.c?js$/u.test(command)
  );
}

/** Shared request interpretation, not an authorization result. Jobs retain their historical input. */
export function parseShellCommandInput(
  input: Json,
  kind: 'execute' | 'launch' | 'job',
  scoped: boolean,
):
  | {
      command: string;
      cancellation: 'attached' | 'detached' | null;
      timeoutMs: number | null;
      background: boolean;
      gui: boolean;
      guiApplicationName?: string;
      executionScope: ShellScope;
      permissions?: ShellScope;
      access?: ShellAccess;
      workdir?: string;
    }
  | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const tool = kind !== 'job';
  const allowed = [
    'command',
    'workdir',
    ...(tool ? ['key', 'cancellation', 'description'] : []),
    ...(kind === 'execute'
      ? ['background', 'execution_timeout_ms', 'timeoutMs', 'max_output_tokens', 'yield_time_ms']
      : []),
    ...(scoped ? ['permissions', 'access', ...(tool ? ['filesystem', 'network'] : ['gui'])] : []),
  ];
  if (
    Object.keys(input).some((key) => !allowed.includes(key)) ||
    typeof input.command !== 'string' ||
    !input.command ||
    input.command.length > 262144 ||
    (input.workdir !== undefined &&
      (typeof input.workdir !== 'string' ||
        !input.workdir ||
        input.workdir.length > 4096 ||
        input.workdir.includes('\0'))) ||
    (input.key !== undefined &&
      (typeof input.key !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(input.key))) ||
    (input.description !== undefined && typeof input.description !== 'string') ||
    (input.background !== undefined && typeof input.background !== 'boolean') ||
    (input.gui !== undefined && typeof input.gui !== 'string') ||
    (input.yield_time_ms !== undefined &&
      (typeof input.yield_time_ms !== 'number' ||
        !Number.isInteger(input.yield_time_ms) ||
        input.yield_time_ms < 0 ||
        input.yield_time_ms > 30000)) ||
    (input.max_output_tokens !== undefined && !validShellOutputTokens(input.max_output_tokens)) ||
    (input.cancellation !== undefined &&
      input.cancellation !== 'attached' &&
      input.cancellation !== 'detached') ||
    (input.timeoutMs !== undefined && input.execution_timeout_ms !== undefined)
  )
    return;
  const timeoutMs =
    input.execution_timeout_ms === undefined ? input.timeoutMs : input.execution_timeout_ms;
  const background = kind === 'launch' || input.background === true;
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 3600000 ||
      background)
  )
    return;
  const narrow = input.network === 'local' || input.network === 'public';
  if (
    narrow &&
    (input.filesystem !== undefined ||
      input.permissions !== undefined ||
      input.gui !== undefined ||
      input.access !== undefined)
  )
    return;
  const flat = input.filesystem !== undefined || (!narrow && input.network !== undefined);
  if (flat && input.permissions !== undefined) return;
  const implicit =
    scoped &&
    !flat &&
    !narrow &&
    input.access === undefined &&
    input.permissions === undefined &&
    input.gui === undefined;
  const service = implicit && background ? backgroundService(input.command) : undefined;
  const operands = scriptOperands(input.command);
  const get = scriptGet(input.command);
  const fetch = implicit && tool ? fetchOperands(input.command) : undefined;
  const urls =
    fetch?.urls ??
    (get
      ? [get[2]!]
      : input.command.startsWith('kite get ')
        ? [input.command.slice('kite get '.length)]
        : undefined);
  const inferred = implicit && tool && urls ? managedNetwork(urls) : undefined;
  if (fetch && !inferred) return;
  const access =
    input.access !== undefined
      ? parseAccess(input.access)
      : narrow
        ? parseAccess({ network: input.network! })
        : service
          ? { service }
          : implicit
            ? (operands?.access ?? inferred)
            : undefined;
  if (operands && (!access || JSON.stringify(access) !== JSON.stringify(operands.access))) return;
  if (
    input.access !== undefined &&
    (!access || flat || input.permissions !== undefined || input.gui !== undefined)
  )
    return;
  const nodeService =
    access?.service === 'dev' &&
    (!!frameworkCommand(input.command) ||
      /^node [A-Za-z0-9_][\w-]*\.c?js(?: --port [0-9]{4,5})?$/u.test(input.command));
  if (
    (access?.network === 'preview' || access?.service) &&
    (input.cancellation === 'detached' ||
      (input.workdir !== undefined && input.workdir !== '.') ||
      timeoutMs !== undefined ||
      (!nodeService &&
        !/^kite (?:preview (?:dist|public|out|build)|dev (?:dist|public|out|build)(?: --node)?)( --port [0-9]{4,5})?$/u.test(
          input.command,
        )))
  )
    return;
  if (
    /^kite (preview|dev)(?: |$)/u.test(input.command) &&
    access?.network !== 'preview' &&
    !access?.service
  )
    return;
  const project = /^kite run [A-Za-z0-9_][\w-]*\.[cm]?js --project$/u.test(input.command);
  if (project && access) return;
  const proxy = scriptFetch(input.command, access);
  const nodeScript = scopedNodeScript(input.command, access);
  if (
    (nodeScript || input.command.startsWith('kite run ')) &&
    (!scoped ||
      (!get && !proxy && access?.network) ||
      access?.service ||
      flat ||
      input.permissions !== undefined ||
      input.gui !== undefined ||
      input.workdir !== undefined ||
      input.cancellation === 'detached' ||
      timeoutMs !== undefined ||
      (!operands &&
        !project &&
        !get &&
        !proxy &&
        !nodeScript &&
        !/^kite run [A-Za-z0-9_][\w-]*\.(?:c?js|py)$/u.test(input.command)))
  )
    return;
  if (
    (get || proxy || input.command.startsWith('kite get ')) &&
    (!scoped ||
      !['public', 'localhost'].includes(access?.network ?? '') ||
      access?.read_paths ||
      access?.write_paths ||
      input.workdir !== undefined ||
      timeoutMs !== undefined ||
      input.cancellation === 'detached')
  )
    return;
  if (access?.network === 'preview' && !input.command.startsWith('kite preview ')) return;
  if (access?.service && !nodeService && !input.command.startsWith('kite ' + access.service + ' '))
    return;
  if (
    !nodeScript &&
    !input.command.startsWith('kite run ') &&
    (access?.read_paths || access?.write_paths?.some((p) => !p.startsWith('/')))
  )
    return;
  const scope = flat
    ? {
        filesystem: input.filesystem === undefined ? 'workspace_write' : input.filesystem,
        network: input.network === undefined ? 'none' : input.network,
      }
    : input.permissions;
  if (
    scope !== undefined &&
    (!scope ||
      typeof scope !== 'object' ||
      Array.isArray(scope) ||
      Object.keys(scope).some((key) => !['filesystem', 'network'].includes(key)) ||
      (scope.filesystem !== 'workspace_write' && scope.filesystem !== 'full_access') ||
      (scope.network !== 'none' && scope.network !== 'internet'))
  )
    return;
  const permissions = scope as ShellScope | undefined;
  let guiApplicationName: string | undefined;
  if (typeof input.gui === 'string') {
    if (
      input.gui.length > guiApplicationNameLimit * 2 ||
      [...input.gui].length > guiApplicationNameLimit ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(input.gui)
    )
      return;
    guiApplicationName = input.gui.trim();
    if (!guiApplicationName) return;
  }
  const gui = guiApplicationName !== undefined;
  if (
    gui &&
    (kind !== 'job' ||
      !input.command.startsWith('computer_execute ') ||
      input.workdir !== undefined ||
      permissions?.filesystem !== 'full_access' ||
      permissions.network !== 'internet' ||
      input.cancellation === 'detached')
  )
    return;
  return {
    command: input.command,
    ...(typeof input.workdir === 'string' ? { workdir: input.workdir } : {}),
    cancellation: tool ? (input.cancellation === 'detached' ? 'detached' : 'attached') : null,
    timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : null,
    background,
    gui,
    ...(guiApplicationName !== undefined ? { guiApplicationName } : {}),
    ...(access ? { access } : {}),
    executionScope: access
      ? accessScope(access)
      : (permissions ?? { filesystem: 'workspace_write', network: 'none' }),
    ...(permissions ? { permissions } : {}),
  };
}
