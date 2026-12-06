import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

test('desktop permission switching updates in place without refreshing unrelated content', async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      resolve(import.meta.dir, '../session-shell-browser-runner.fixture.ts'),
      '--permission-switch',
      ...(existsSync(chromium.executablePath()) ? ['--bundled-chromium'] : []),
    ],
    {
      cwd: resolve(import.meta.dir, '../../../..'),
      env: { ...process.env, NODE_ENV: 'production' },
      stdout: 'pipe',
      stderr: 'pipe',
      signal: AbortSignal.timeout(150_000),
    },
  );
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  expect(stdout).toContain('"permissionMenuCases":4');
}, 160_000);
