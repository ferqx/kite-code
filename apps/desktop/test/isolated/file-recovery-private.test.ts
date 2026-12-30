import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';
import { acquireProfileAccess } from '@kite-ai/agent/profile-access';
import { initializeDesktopBuildEnvironment } from '../../../../scripts/development/windows-desktop-environment';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { buildWindowsAccess } from '../../scripts/build-windows-access';

test('Node validates private storage, recovery intents and strict trial admission on cold open', async () => {
  const root = realpathSync(temporaryDirectory('kite-native-files-private-'));
  try {
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    const initialized = acquireProfileAccess(profile);
    privateDirectory(profile.profilePath);
    initialized.lock.release();
    const helper = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../../electron/profile-access-helper.ts')],
      target: 'bun',
      format: 'esm',
      packages: 'bundle',
      outdir: root,
      naming: 'helper.js',
    });
    const driver = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../file-recovery-private-node.fixture.ts')],
      target: 'node',
      format: 'esm',
      packages: 'bundle',
      outdir: root,
      naming: 'driver.js',
    });
    expect(helper.success).toBe(true);
    expect(driver.success).toBe(true);
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex'),
      bun = realpathSync(process.execPath),
      helperPath = join(root, 'helper.js');
    let windowsAsset: string | undefined;
    if (process.platform === 'win32') {
      const env = { ...process.env };
      initializeDesktopBuildEnvironment({ env });
      const asset = await buildWindowsAccess(root, env.KITE_WINDOWS_MSVC, false, env);
      windowsAsset = JSON.stringify({ path: join(root, asset.relativePath), sha256: asset.sha256 });
    }
    const child = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          JSON.stringify({ dataRoot: profile.dataRoot, profile: profile.profile }),
          bun,
          sha(bun),
          helperPath,
          sha(helperPath),
          ...(windowsAsset ? [windowsAsset] : []),
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      ),
      out = new Response(child.stdout).text(),
      err = new Response(child.stderr).text(),
      timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    try {
      const code = await child.exited,
        stderr = await err;
      if (code) console.error(stderr);
      expect(code).toBe(0);
      expect(await out).toContain('file-recovery-private-node-qualified');
    } finally {
      clearTimeout(timer);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
