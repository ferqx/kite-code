import type { JobContext } from '../extensions';
import { ActiveEndpoints } from '../jobs/managed-access';
import { nativeScriptEngine } from '../jobs/native-script';
import { pythonScriptEngine } from '../jobs/python-script';
import { planPreview, type ScriptEngine } from '../jobs/static-preview';
import type { ShellAccess } from '../shell-access';
import { frameworkCommand, scriptOperands } from '../shell-input';
import { acceptedScopeLeaves } from './shell-dispatch-scope';
import type { commandRequest } from './shell-invocation';

export function managedPlanner(
  cwd: string,
  supervisor: { path: string; digest: string },
  protectedRoots: readonly string[],
  fallback?: ScriptEngine,
) {
  const engineFor = (cmd: string) => {
    const operand = scriptOperands(cmd);
    if (operand) cmd = 'kite run ' + operand.file;
    return /^kite run [A-Za-z0-9_][\w-]*\.py(?: --fetch .+)?$/u.test(cmd)
      ? pythonScriptEngine(supervisor)
      : frameworkCommand(cmd) ||
          cmd.endsWith(' --project') ||
          cmd.startsWith('node ') ||
          (cmd.startsWith('kite run ') && (cmd.endsWith('.cjs') || cmd.includes('.cjs --get '))) ||
          (cmd.startsWith('kite dev ') && cmd.includes(' --node'))
        ? nativeScriptEngine(supervisor)
        : fallback;
  };
  const endpoints = new ActiveEndpoints();
  const previewFor = (
    command: string,
    access?: ShellAccess,
    owner?: Pick<JobContext, 'sessionId' | 'rootWorkCommandId' | 'executionId'>,
  ) => {
    const engine = engineFor(command);
    const preview = planPreview(cwd, command, protectedRoots, engine, access, owner, endpoints);
    return { engine, preview };
  };

  return { previewFor, endpoints };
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

// A managed operation cannot simultaneously be a verified shell read,
// literal text write or external native creation.
export function managedDigestArgs(plan: ReturnType<typeof planPreview>) {
  return [undefined, undefined, null, [] as never[], plan] as const;
}
