import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { JobContext, JobHandle } from '../extensions';
import { markTemporaryRoot, type RecoveryGrant } from '../permissions/shell-recovery';
import { AgentError } from '../storage/types';
import { type LaunchIdentity, verifyLaunchIdentities } from './launch-identity';

// The capability exists only on the fresh, single-use host context. It
// never enters the tool schema or the original dispatch proof.
const liveGrants = new WeakMap<JobContext, { grant: RecoveryGrant; output?: LaunchIdentity }>();
const outputs = new WeakMap<JobHandle, LaunchIdentity>();
export function recoveryContext(context: JobContext, grant: RecoveryGrant, original: JobHandle) {
  const fresh = { ...context };
  liveGrants.set(fresh, { grant, output: outputs.get(original) });
  return fresh;
}
export function consumeGrant(context: JobContext) {
  const grant = liveGrants.get(context);
  liveGrants.delete(context);
  return grant;
}
export function bindRecoveryTemp(handle: JobHandle, temp: string, output?: LaunchIdentity) {
  markTemporaryRoot(handle, temp);
  if (output) outputs.set(handle, output);
}
// Snapshot only literal program and workspace file operands. This is a
// change detector for the second launch, not a claim to know a script's effects.
export function captureRecoveryInputs(
  cwd: string,
  workspace: string,
  commands: readonly (readonly string[])[] | null | undefined,
) {
  const paths = new Set<string>();
  for (const argv of commands ?? []) {
    for (const [index, word] of argv.entries()) {
      if (!word || word.startsWith('-') || word.length > 4096) continue;
      const path = resolve(cwd, word);
      const rel = relative(workspace, path);
      if (
        (index === 0 && isAbsolute(word)) ||
        (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
      )
        paths.add(path);
      if (paths.size > 128) return;
    }
  }
  function stamp(path: string) {
    const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!entry) return;
    const origin = entry.isSymbolicLink() ? realpathSync.native(path) : path;
    const stat = entry.isSymbolicLink() ? lstatSync(origin, { bigint: true }) : entry;
    return [
      origin,
      stat.dev,
      stat.ino,
      stat.isDirectory() ? 'dir' : stat.ctimeNs,
      stat.isDirectory() ? 0 : stat.size,
    ].join('\0');
  }
  try {
    const original = Array.from(paths, (path) => ({ path, stamp: stamp(path) }));
    return (handle: JobHandle) => {
      const output = outputs.get(handle);
      if (output) verifyLaunchIdentities([output]);
      if (output && readdirSync(output.canonical).length)
        throw new AgentError('shell_recovery_output_exists');
      if (original.some((item) => stamp(item.path) !== item.stamp))
        throw new AgentError('shell_review_target_changed');
    };
  } catch {
    // A missing optional proof can only disable recovery, never an ordinary launch.
    return;
  }
}
