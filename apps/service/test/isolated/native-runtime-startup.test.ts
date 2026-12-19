import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { releaseScratch } from '../../../../tests/fixtures/unified-agent/release-filesystem';

test('macOS Native startup resolves the selected runtime without enumerating client directories', () => {
  // macOS exposes the temporary directory through /var, while launch rejects path aliases.
  const root = releaseScratch(join(realpathSync(tmpdir()), 'kite-macos-startup-assets-'));
  const fixture = new URL(
    '../../../../tests/fixtures/unified-agent/native-artifact-fixture.ts',
    import.meta.url,
  );
  const native = new URL('../../src/native-runtime-assets.ts', import.meta.url);
  const code = `
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
const parent = ${JSON.stringify(root)};
const actualPlatform = process.platform;
const {lstatSync, readdirSync} = fs;
Object.defineProperty(process, 'platform', { value:'darwin' });
Object.defineProperty(process, 'arch', { value:'arm64' });
let candidate;
mock.module('node:fs', () => ({
  ...fs,
  // The synthetic framework link is outside the paths used for launch.
  symlinkSync: actualPlatform === 'win32' ? () => {} : fs.symlinkSync,
  lstatSync(path, ...args) {
    const stat = lstatSync(path, ...args);
    // The Windows filesystem cannot report the POSIX permissions of the fixture.
    if (actualPlatform === 'win32' && candidate && String(path).startsWith(candidate) && typeof stat.mode === 'number')
      stat.mode &= ~0o022;
    return stat;
  },
  readdirSync(path, ...args) {
    if (candidate && (path === candidate || String(path).startsWith(candidate + (actualPlatform === 'win32' ? '\\\\' : '/'))))
      throw Error('startup_enumerated_client_assets');
    return readdirSync(path, ...args);
  },
}));
const {finiteNativeFixture} = await import(${JSON.stringify(fixture.href)});
const api = await import(${JSON.stringify(native.href)});
candidate = finiteNativeFixture(parent, 'client', 'legacy', true);
fs.writeFileSync(join(candidate, 'electron', 'unrelated.log'), 'local diagnostic');
const bundle = api.verifyNativeRuntimeForStartup(candidate);
assert.equal(api.readNativeRuntimeBundleContent(candidate, true).digest, bundle.digest);
const entrypoint = join(bundle.terminal.root, bundle.terminal.manifest.entries.service);
const actual = { entrypoint, executable: join(bundle.root, bundle.manifest.entries.electron), buildId: 'native-' + bundle.digest };
const proof = {kind:'native.candidate', root:candidate, manifestSha256:bundle.digest};
assert.equal(api.verifyNativeRuntimeProtection(proof, actual).digest, bundle.digest);
fs.unlinkSync(entrypoint);
assert.throws(() => api.verifyNativeRuntimeProtection(proof, actual), /ENOENT/);
console.log('macos_launch_skipped_client_inventory');
`;
  try {
    const result = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 10000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('macos_launch_skipped_client_inventory');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
