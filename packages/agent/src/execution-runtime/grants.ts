import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { JobContext, JobHandle } from '../extensions';
import { type LaunchIdentity, verifyLaunchIdentities } from '../jobs/launch-identity';
import type { ShellAction } from '../permissions/shell-risk-types';
import { AgentError } from '../storage/types';
import { createWorkspaceFileIo } from '../tools/files-io';
import { markTemporaryRoot, type RecoveryGrant } from './diagnosis';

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
export function bindRecoveryTemp(
  handle: JobHandle,
  temp: string,
  output?: LaunchIdentity,
  installations?: ReadonlyMap<string, string>,
) {
  markTemporaryRoot(handle, temp, installations);
  if (output) outputs.set(handle, output);
}
// Only on a proposed repeat. A different task's edits also invalidate the
// original view. Do not read contents, follow links or infer authorship.
export async function verifyUnchangedWorkspace(root: string, since: bigint, signal: AbortSignal) {
  const io = createWorkspaceFileIo(root, [], true);
  let remaining = 8192;
  function check(stamp: bigint) {
    // A concurrent editor can also advance ctime. Never claim the process
    // produced an output unless its own private output proves it.
    if (stamp >= since) throw new AgentError('shell_review_target_changed');
  }
  async function visit(parent: number, dir: string, depth: number, device: bigint) {
    signal.throwIfAborted();
    const stat = io.stat(parent);
    if (depth > 64 || stat.dev !== device) throw new AgentError('shell_recovery_unavailable');
    check(stat.ctimeNs);
    const entries = io.listAt(parent, remaining);
    remaining -= entries.length;
    for (const { name, kind } of entries) {
      signal.throwIfAborted();
      const path = join(dir, name);
      if (kind === 'directory') {
        const child = io.openAt(parent, name, 'directory', true);
        try {
          await visit(child, path, depth + 1, device);
        } finally {
          io.closeHandle(child);
        }
      } else {
        // lstat does not open the file or follow the final link.
        check((await lstat(path, { bigint: true })).ctimeNs);
      }
    }
    check(io.stat(parent).ctimeNs);
  }
  try {
    await visit(io.root, root, 0, io.stat(io.root).dev);
    io.verifyRoot();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AgentError && error.code === 'shell_review_target_changed') throw error;
    throw new AgentError('shell_recovery_unavailable');
  } finally {
    io.close();
  }
}
// Snapshot only literal program and workspace file operands. This is a
// change detector for the second launch, not a claim to know a script's effects.
export function captureRecoveryInputs(
  cwd: string,
  workspace: string,
  commands: readonly (readonly string[])[] | null | undefined,
  scratchActions?: readonly ShellAction[],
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
    // Directory metadata covers new entries. Existing redirected files can
    // change in place, so bind their identities too. Never enumerate scratch.
    const changedAt = () => lstatSync(cwd, { bigint: true }).mtimeNs;
    const before = scratchActions && changedAt();
    const redirects: { path: string; stamp?: string }[] = [];
    for (const action of scratchActions ?? []) {
      if (action.program !== 'redirect' && action.program !== 'append') continue;
      for (const word of action.targets) {
        if (isAbsolute(word) || word.split(sep).includes('..')) continue;
        if (redirects.length >= 128) return;
        const path = resolve(cwd, word);
        redirects.push({ path, stamp: stamp(path) });
      }
    }
    return (handle: JobHandle, grant: RecoveryGrant) => {
      const output = outputs.get(handle);
      if (output) verifyLaunchIdentities([output]);
      if (output && readdirSync(output.canonical).length)
        throw new AgentError('shell_recovery_output_exists');
      if (
        (grant.kind === 'native' || grant.installationRead) &&
        before !== undefined &&
        (before !== changedAt() || redirects.some((item) => stamp(item.path) !== item.stamp))
      )
        throw new AgentError('shell_recovery_scratch_changed');
      if (original.some((item) => stamp(item.path) !== item.stamp))
        throw new AgentError('shell_review_target_changed');
    };
  } catch {
    // A missing optional proof can only disable recovery, never an ordinary launch.
    return;
  }
}
