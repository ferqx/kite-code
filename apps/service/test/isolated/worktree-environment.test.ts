import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createWorkspaceAssembly } from '../../src/assembly';

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

test('Host labels two distinct registered worktrees without following the most recent Shell cwd', async () => {
  const temporary = temporaryDirectory('kite-worktree-environment-');
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    const project = join(temporary, 'project');
    const a = join(temporary, 'a');
    const b = join(temporary, 'b');
    const foreign = join(temporary, 'foreign');
    const nested = join(a, 'nested');
    const sourceNested = join(project, 'ordinary');
    mkdirSync(project);
    mkdirSync(foreign);
    mkdirSync(sourceNested);
    git(project, 'init', '-b', 'main');
    git(
      project,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'base',
    );
    git(project, 'worktree', 'add', '--detach', a, 'HEAD');
    git(project, 'worktree', 'add', '--detach', b, 'HEAD');
    // Same commit, independently identified directory paths.
    expect(git(a, 'rev-parse', 'HEAD')).toBe(git(b, 'rev-parse', 'HEAD'));
    mkdirSync(nested);
    writeFileSync(join(nested, 'where.txt'), 'A');
    writeFileSync(join(b, 'where.txt'), 'B');
    git(foreign, 'init', '-b', 'foreign');
    assembly = await createWorkspaceAssembly({
      workspaceRoot: project,
      profile: selectProfile({ dataRoot: join(temporary, 'data'), profile: 'test' }),
      toolIds: [],
    });
    const originalA = assembly.sources.verifyWorktreeActivity?.(a, false);
    const originalB = assembly.sources.verifyWorktreeActivity?.(b, false);
    expect(originalA?.directory).toBe(a);
    expect(originalB?.directory).toBe(b);
    expect(assembly.sources.verifyWorktreeActivity?.(nested, false)).toEqual(originalA);
    expect(assembly.sources.verifyWorktreeActivity?.(sourceNested, false)).toBeUndefined();
    expect(assembly.sources.verifyWorktreeActivity?.(foreign, false)).toBeUndefined();
    const read = assembly.sources.modelEnvironment!;
    const result = await read(project, [
      { directory: foreign, status: 'used' },
      { directory: b, status: 'created', checkoutIdentity: originalB?.checkoutIdentity },
      { directory: nested, status: 'used', checkoutIdentity: originalA?.checkoutIdentity },
      { directory: a, status: 'created', checkoutIdentity: originalA?.checkoutIdentity },
      { directory: project, status: 'used' },
    ]);
    expect(result.cwd).toBe(project);
    expect(result.checkout).toEqual({ directory: project, branch: 'main' });
    expect(result.taskWorktrees).toEqual([
      { directory: b, branch: null, status: 'created' },
      { directory: a, branch: null, status: 'used' },
    ]);
    // Current task evidence is scoped by the caller; assembly never inventories siblings
    // or borrows facts from a previous invocation.
    expect((await read(project)).taskWorktrees).toBeUndefined();
    rmSync(join(b, 'where.txt'));
    git(project, 'worktree', 'remove', b);
    expect(
      (await read(project, [{ directory: b, status: 'created' }])).taskWorktrees,
    ).toBeUndefined();
    git(project, 'worktree', 'add', '-b', 'replacement', b, 'HEAD');
    const replacement = assembly.sources.verifyWorktreeActivity?.(b, false);
    expect(replacement?.checkoutIdentity).not.toBe(originalB?.checkoutIdentity);
    expect(
      (
        await read(project, [
          { directory: b, status: 'used', checkoutIdentity: originalB?.checkoutIdentity },
        ])
      ).taskWorktrees,
    ).toBeUndefined();
    expect(
      (
        await read(project, [
          { directory: b, status: 'used', checkoutIdentity: replacement?.checkoutIdentity },
        ])
      ).taskWorktrees,
    ).toEqual([{ directory: b, branch: 'replacement', status: 'used' }]);
  } finally {
    await assembly?.dispose();
    removeTemporaryDirectory(temporary);
  }
});
