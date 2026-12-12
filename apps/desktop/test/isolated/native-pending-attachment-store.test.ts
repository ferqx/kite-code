import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { acquireProfileAccess } from '@kite-ai/agent/profile-access';
import { initializeDesktopBuildEnvironment } from '../../../../scripts/development/windows-desktop-environment';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { buildWindowsAccess } from '../../scripts/build-windows-access';

test('actual Node pending attachments survive restart and preserve receipt and revision boundaries', async () => {
  const root = resolve(
    import.meta.dir,
    '../../../../.cache',
    `pending-attachment-store-${randomUUID()}`,
  );
  privateDirectory(root);
  const profile = { dataRoot: join(root, 'data'), profile: 'pending-attachments' };
  const initial = acquireProfileAccess(profile);
  privateDirectory(initial.profilePath);
  initial.lock.release();
  initializeDesktopBuildEnvironment();
  const asset = process.platform === 'win32' ? await buildWindowsAccess(root) : undefined;
  const helper = await Bun.build({
    entrypoints: [resolve(import.meta.dir, '../../electron/profile-access-helper.ts')],
    target: 'bun',
    format: 'esm',
    packages: 'bundle',
    outdir: root,
    naming: 'access.js',
  });
  expect(helper.success).toBe(true);
  const fixture = await Bun.build({
    entrypoints: [resolve(import.meta.dir, '../native-pending-attachment-store.fixture.ts')],
    target: 'node',
    format: 'esm',
    packages: 'bundle',
    outdir: root,
    naming: 'check.js',
  });
  expect(fixture.success).toBe(true);
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const bunExecutable = realpathSync(process.execPath),
    helperPath = join(root, 'access.js');
  const child = Bun.spawn(
    [
      realpathSync(Bun.which('node')!),
      join(root, 'check.js'),
      JSON.stringify({
        profile,
        bunExecutable,
        bunSha256: hash(bunExecutable),
        helperPath,
        helperSha256: hash(helperPath),
        ...(asset
          ? { windowsAsset: { path: join(root, asset.relativePath), sha256: asset.sha256 } }
          : {}),
      }),
    ],
    { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  );
  const stdout = new Response(child.stdout).text(),
    stderr = new Response(child.stderr).text();
  const timeout = setTimeout(() => child.kill(), 20000);
  try {
    const exit = await child.exited;
    const output = await stdout,
      error = await stderr;
    if (exit !== 0) console.error(error);
    expect(exit).toBe(0);
    expect(JSON.parse(output).checked).toHaveLength(24);
    expect(JSON.parse(output).checked).toContain(
      'withdrawal-of-unacknowledged-input-consumes-exact-draft-and-attachments-only',
    );
    expect(JSON.parse(output).checked).toContain(
      'worktree-staging-survives-edits-and-cold-reopen-until-cancelled',
    );
    await Bun.write(join(root, 'result.json'), output);
  } finally {
    clearTimeout(timeout);
  }
}, 45000);
