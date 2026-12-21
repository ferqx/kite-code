import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildDesktopAssets, desktopBin } from '../../scripts/build-desktop-assets';
import { desktopRuntime } from '../../src/desktop-runtime';

test('packaged desktop CLI and platform helpers are checked before host discovery', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'kite desktop ')));
  try {
    buildDesktopAssets(base);
    expect(
      Object.keys(JSON.parse(readFileSync(join(base, 'desktop-assets/manifest.json'), 'utf8'))),
    ).toEqual(['desktop']);
    const entry = join(base, 'service.js');
    const executable = desktopRuntime(entry)!.desktopCli!;
    expect(desktopRuntime(entry)!.desktopCliDigest).toBe(
      createHash('sha256').update(readFileSync(executable)).digest('hex'),
    );
    if (process.platform === 'win32' && process.arch === 'x64') {
      const disclosure = join(dirname(executable), 'kite-disclosure.exe');
      expect(desktopRuntime(entry)?.desktopDisclosureDigest).toBe(
        createHash('sha256').update(readFileSync(disclosure)).digest('hex'),
      );
      renameSync(disclosure, `${disclosure}.original`);
      expect(desktopRuntime(entry)?.desktopDisclosureDigest).toBeUndefined();
      expect(desktopRuntime(entry)?.desktopCli).toBe(executable);
      writeFileSync(disclosure, 'changed');
      expect(desktopRuntime(entry)?.desktopDisclosureDigest).toBeUndefined();
      expect(desktopRuntime(entry)?.desktopCli).toBe(executable);
    }
    const version = Bun.spawnSync([executable, '--version']);
    expect(version.exitCode).toBe(0);
    expect(version.stdout.toString().trim()).toBe('agent-desktop 1.4.1');
    // Windows can briefly retain an image lock after the version process exits.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(executable, `${executable}.original`);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EBUSY' || attempt >= 20) throw error;
        await Bun.sleep(50);
      }
    }
    expect(desktopRuntime(entry)?.desktopCli).toBeUndefined();
    writeFileSync(executable, 'changed', { mode: 0o755 });
    expect(desktopRuntime(entry)?.desktopCli).toBeUndefined();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 30000);

test('desktop build accepts a hoisted dependency but rejects missing or stale installs', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-deps-'));
  try {
    const service = join(root, 'apps/service');
    mkdirSync(service, { recursive: true });
    writeFileSync(join(service, 'package.json'), '{"devDependencies":{"agent-desktop":"1.0.0"}}');
    expect(() => desktopBin(service)).toThrow('bun install --frozen-lockfile');
    const pkg = join(root, 'node_modules/agent-desktop');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{"name":"agent-desktop","version":"1.0.0"}');
    expect(desktopBin(service)).toBe(join(pkg, 'bin'));
    const local = join(service, 'node_modules/agent-desktop');
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, 'package.json'), '{"name":"agent-desktop","version":"0.9.0"}');
    expect(() => desktopBin(service)).toThrow('agent-desktop@1.0.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
