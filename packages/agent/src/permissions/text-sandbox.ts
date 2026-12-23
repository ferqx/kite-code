import { lstatSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { JobContext, JobDefinition, JobEvent, JobHandle } from '../extensions';
import { sandboxText } from '../files-native-binding';
import { createWorkspaceFiles } from '../tools/files';
import type { commandRequest } from './shell-invocation';
import { defaultShellScope } from './workspace-shell-read';

type Directory = { path: string; dev: string; ino: string };
type Plan = {
  path: string;
  content: string;
  root: { dev: string; ino: string };
  protectedPaths: string[];
};
export function textPlanner(
  cwd: string,
  powerShell: boolean,
  protectedRoots: readonly string[],
  enabled: boolean,
  major = 0,
) {
  return (
    value: NonNullable<ReturnType<typeof commandRequest>>,
    directory: Directory,
  ): Plan | null => {
    if (
      !enabled ||
      value.gui ||
      value.cancellation !== null ||
      !defaultShellScope(value.executionScope) ||
      directory.path !== cwd ||
      (value.workdir !== undefined && value.workdir !== '.')
    )
      return null;
    try {
      const text = sandboxText(value.command, powerShell, major);
      if (!text || lstatSync(join(cwd, text.path), { throwIfNoEntry: false })) return null;
      const protectedPaths: string[] = [];
      for (const root of protectedRoots) {
        const rel = relative(cwd, root);
        if (
          !rel ||
          (relative(root, cwd).split(sep)[0] !== '..' && !isAbsolute(relative(root, cwd)))
        )
          return null;
        if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') {
          if (rel.toLowerCase() === text.path.toLowerCase()) return null;
          protectedPaths.push(rel.split(sep).join('/'));
        }
      }
      const stat = lstatSync(cwd, { bigint: true });
      if (!stat.isDirectory()) return null;
      return { ...text, protectedPaths, root: { dev: String(stat.dev), ino: String(stat.ino) } };
    } catch {
      return null;
    }
  };
}

// The accepted Job owns the effect. No child process, shell expansion or fallback.
export async function createTextJob(
  job: JobDefinition,
  context: JobContext,
  cwd: string,
  plan: Plan,
  owners: WeakMap<JobHandle, JobDefinition>,
) {
  const handle: JobHandle = { reference: { executor: 'workspace_text', path: plan.path } };
  let event: JobEvent = {
    type: 'terminal',
    supervision: 'unknown',
    result: { outcome: 'failed', content: 'text_creation_unconfirmed' },
  };
  let cancelled = false;
  owners.set(handle, {
    ...job,
    async *observe() {
      yield event;
    },
    async cancel() {
      return { status: 'already_finished' };
    },
    async dispose() {},
  });
  try {
    const files = createWorkspaceFiles({
      root: cwd,
      expectedRootIdentity: plan.root,
      strictReads: true,
      protectReads: true,
      protectedPaths: plan.protectedPaths,
    });
    try {
      cancelled = context.signal.aborted;
      context.signal.throwIfAborted();
      await files.write({ path: plan.path, content: plan.content, base: null });
    } finally {
      await files.close();
    }
    event = {
      type: 'terminal',
      supervision: 'ended',
      result: {
        outcome: 'succeeded',
        content: '',
        details: { exitCode: 0, executionCwd: cwd, cleanupConfirmed: true },
      },
    };
  } catch (error) {
    if (cancelled || (error instanceof Error && error.message === 'file_baseline_conflict')) {
      event = {
        type: 'terminal',
        supervision: 'ended',
        result: cancelled
          ? { outcome: 'cancelled', content: 'cancelled' }
          : { outcome: 'failed', content: 'file_baseline_conflict' },
      };
    }
  }
  return handle;
}
