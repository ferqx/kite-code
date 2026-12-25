import { lstat, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ShellRiskPreparation } from '../shell-risk-review';
import { AgentError } from '../storage/types';
import { inspectWorktreeExecutionRoot } from '../tools/git-worktree/execution-root';
import { containsPath } from '../tools/git-worktree/paths';
import { digest } from '../tools/git-worktree/protocol';

type GitWrites = { path: string; dev: string; ino: string }[] | undefined;

export function shellReviewDirectory(
  cwd: string,
  gitWrites: GitWrites,
  powerShell: boolean,
  project: string | undefined,
  protectedPaths: readonly string[],
) {
  return async (workdir?: string) => {
    const requested = workdir === undefined ? cwd : resolve(cwd, workdir);
    if (powerShell && workdir !== undefined && requested.startsWith('\\\\'))
      throw new AgentError('shell_workdir_unavailable');
    const path = workdir === undefined ? cwd : await realpath(requested);
    // The Files dispatcher checks the original directory using bigint stats.
    // An NTFS file index can exceed the exact integer range of a JS number.
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory()) throw new AgentError('shell_workdir_unavailable');
    const identity = { dev: String(stat.dev), ino: String(stat.ino) };
    let reviewWorktree:
      | { cwd: string; projectRoot: string; repositoryRevision: string }
      | undefined;
    if (
      workdir !== undefined &&
      project &&
      path !== cwd &&
      !protectedPaths.some((root) => containsPath(root, path) || containsPath(root, project))
    ) {
      try {
        const verified = inspectWorktreeExecutionRoot(project, requested);
        if (verified.path === path && isDeepStrictEqual(verified.identity, identity))
          reviewWorktree = {
            cwd: path,
            projectRoot: project,
            repositoryRevision: verified.repositoryRevision,
          };
      } catch {
        // Ordinary permissions continue; unverified paths contribute no relationship.
      }
    }
    return {
      path,
      ...identity,
      ...(gitWrites ? { gitWrites } : {}),
      ...(reviewWorktree ? { reviewWorktree } : {}),
    };
  };
}

type Directory = Awaited<ReturnType<ReturnType<typeof shellReviewDirectory>>>;

export async function verifyShellReviewDirectory(
  directory: Directory,
  readDirectory: () => Promise<Directory>,
  workspaceWriteRoot: string | undefined,
  readWrites: () => GitWrites,
  reportRelationship: boolean,
) {
  const hostWriteBoundary = workspaceWriteRoot
    ? {
        workspaceRoot: workspaceWriteRoot,
        linkedGitMetadataWriteRoots: (directory.gitWrites ?? []).map(({ path }) => path),
        notUserAuthorization: true,
      }
    : undefined;
  const reviewWorktree = reportRelationship ? directory.reviewWorktree : undefined;
  if (
    (hostWriteBoundary && !isDeepStrictEqual(readWrites(), directory.gitWrites)) ||
    (reviewWorktree && !isDeepStrictEqual(await readDirectory(), directory))
  )
    throw new AgentError('shell_workdir_changed');
  return { hostWriteBoundary, reviewWorktree };
}

export function shellReviewWithDirectory<T extends object>(
  prepared: Omit<ShellRiskPreparation, 'material'> & { material: T },
  { hostWriteBoundary, reviewWorktree }: Awaited<ReturnType<typeof verifyShellReviewDirectory>>,
) {
  return {
    material: {
      ...prepared.material,
      ...(hostWriteBoundary ? { hostWriteBoundary } : {}),
      ...(reviewWorktree
        ? {
            worktreeRelationship: {
              kind: 'registered_linked_checkout',
              cwd: reviewWorktree.cwd,
              projectRoot: reviewWorktree.projectRoot,
              notUserAuthorization: true,
            },
          }
        : {}),
    },
    fingerprint: reviewWorktree
      ? digest({
          base: prepared.fingerprint,
          hostWriteBoundary: hostWriteBoundary ?? null,
          reviewWorktree,
        })
      : hostWriteBoundary
        ? digest({ base: prepared.fingerprint, hostWriteBoundary })
        : prepared.fingerprint,
    reusable: prepared.reusable,
  };
}
