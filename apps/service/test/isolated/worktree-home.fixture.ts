import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
export function nativeWithDefaultHome(
  file: string,
  name: string,
  run: () => Promise<void>,
  timeoutMs: number,
) {
  (process.platform === 'darwin' ? test : test.skip)(
    name,
    async () => {
      if (process.env.KITE_WORKTREE_HOME_CASE === name) return run();
      const root = persistentWorktreeDirectory('kite-worktree-default-home-');
      const home = join(root, 'home');
      privateDirectory(join(home, '.kite-code'));
      const child = Bun.spawn(
        [
          process.execPath,
          'test',
          '--parallel=1',
          '--max-concurrency=1',
          file,
          '--test-name-pattern',
          `^${name}$`,
        ],
        {
          env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            KITE_WORKTREE_HOME_CASE: name,
            KITE_WORKTREE_HOME_ROOT: root,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(code, `${stdout}\n${stderr}`).toBe(0);
      expect(stderr).toMatch(/\b1 pass\b/);
      expect(stderr).toMatch(/\b0 fail\b/);
    },
    timeoutMs,
  );
}
