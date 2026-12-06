/** Small integrity-only fixture, never executable/product/Electron qualification. */
import { createHash } from 'node:crypto';
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type NativeBundleManifest,
  nativeBundleEntries,
  windowsNativeElectronResources,
} from '@kite-ai/service/native-runtime-assets';
import {
  standaloneTerminalElectronLaunchers,
  type TerminalBundleManifest,
  terminalBundleEntries,
} from '@kite-ai/service/runtime-assets';
import {
  windowsBootstrapFfi,
  windowsNativeBootstrapNames,
} from '../../../packages/agent/src/platform/windows-native-frontdoors';
import {
  windowsNativeVerifierChecksumPath,
  windowsTerminalVerifierPath,
} from '../../../scripts/release/windows-verifier-assets';
import { privateDirectory } from '../test-filesystem';

import { fixtureNativeSqlite, fixtureTerminalSqlite } from './sqlite-engine-fixture';
export const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function finiteTerminalFixture(
  root: string,
  { electron = true, embedded = false }: { electron?: boolean; embedded?: boolean } = {},
) {
  privateDirectory(root);
  const entries = terminalBundleEntries(process.platform, electron);
  const files: TerminalBundleManifest['files'][number][] = [];
  const launchers =
    electron && process.platform !== 'win32'
      ? [
          'entrypoints/launch-native-cli.sh',
          'entrypoints/launch-native-tui.sh',
          ...(embedded ? [] : standaloneTerminalElectronLaunchers),
        ]
      : [];
  const version = '44.3.0';
  for (const path of [
    ...Object.values(entries).filter((path) => !embedded || path !== entries.runtime),
    ...launchers,
    ...(electron && !embedded ? ['electron/version'] : []),
  ]) {
    const body = Buffer.from(path === 'electron/version' ? version : `Inert ${root} ${path}`);
    const mode = path === entries.runtime || launchers.includes(path) ? 493 : 420;
    const target = join(root, path);
    privateDirectory(dirname(target));
    writeFileSync(target, body, { mode });
    chmodSync(target, mode);
    files.push({ path, size: body.length, sha256: hash(body), mode });
  }
  const manifest: TerminalBundleManifest = {
    version: 1,
    apiMajor: 1,
    target: { platform: process.platform, arch: process.arch },
    ...(electron
      ? { electronRuntime: { version, nodeVersion: '24.20.0' }, electronDirectories: [] }
      : { bunVersion: Bun.version }),
    sqlite: fixtureTerminalSqlite(root, files, electron ? 'sqlite3' : 'bun:sqlite', embedded),
    productVersion: '0.1.0',
    source: { commit: 'a'.repeat(40), dirty: true },
    entries,
    files,
    links: [],
  };
  writeFileSync(join(root, 'terminal-manifest.json'), JSON.stringify(manifest), { mode: 0o644 });
  return manifest;
}

export function finiteNativeFixture(
  parent: string,
  name = 'candidate',
  windowsVerifier: 'legacy' | 'shared' | 'bad-checksum' = 'legacy',
  electronRuntime = false,
) {
  const root = join(parent, name),
    terminal = join(root, 'terminal');
  const inner = finiteTerminalFixture(terminal, {
    electron: electronRuntime,
    embedded: electronRuntime,
  });
  const innerFiles = [...inner.files];
  if (process.platform === 'win32' && !electronRuntime && windowsVerifier !== 'legacy') {
    const verifier = innerFiles.find((file) => file.path === windowsTerminalVerifierPath)!;
    const path = windowsNativeVerifierChecksumPath;
    const bytes = Buffer.from(
      `${windowsVerifier === 'shared' ? verifier.sha256 : '0'.repeat(64)}\n`,
    );
    writeFileSync(join(terminal, path), bytes);
    innerFiles.push({ path, size: bytes.length, sha256: hash(bytes), mode: 420 });
  }
  const terminalBytes = Buffer.from(JSON.stringify({ ...inner, files: innerFiles }));
  writeFileSync(join(terminal, 'terminal-manifest.json'), terminalBytes, { mode: 0o644 });
  const entries = nativeBundleEntries(process.platform),
    files: NativeBundleManifest['files'][number][] = [];
  for (const path of [
    ...Object.values(entries),
    'electron/version',
    '.use-terminal.lock',
    'electron/framework/actual',
    ...(process.platform === 'win32'
      ? [
          ...windowsNativeBootstrapNames(false, electronRuntime)
            .filter(
              (name) =>
                electronRuntime || windowsVerifier === 'legacy' || name !== 'native-verifier.exe',
            )
            .map((name) => `app/${name}`),
          ...(electronRuntime ? [`electron/${windowsBootstrapFfi}`] : []),
          ...windowsNativeElectronResources,
        ]
      : []),
  ]) {
    const bytes = Buffer.from(
        path === '.use-terminal.lock'
          ? ''
          : path === 'electron/version'
            ? '44.3.0'
            : path === entries.package
              ? JSON.stringify({ name: 'kite-native', version: '0.1.0', main: 'main.cjs' })
              : path,
      ),
      mode =
        path === '.use-terminal.lock'
          ? 384
          : path === entries.electron || path.endsWith('.exe')
            ? 493
            : 420;
    privateDirectory(dirname(join(root, path)));
    writeFileSync(join(root, path), bytes, { mode });
    files.push({ path, size: bytes.length, sha256: hash(bytes), mode });
  }
  if (process.platform !== 'win32') symlinkSync('framework', join(root, 'electron/current'));
  privateDirectory(join(root, 'electron/empty-locale'));
  const manifest: NativeBundleManifest = {
    version: 1,
    apiMajor: 1,
    target: { platform: process.platform, arch: process.arch },
    electronVersion: '44.3.0',
    sqlite: fixtureNativeSqlite,
    terminalRoot: 'terminal',
    terminalManifestSha256: hash(terminalBytes),
    entries,
    files,
    links: process.platform === 'win32' ? [] : [{ path: 'electron/current', target: 'framework' }],
    directories: ['electron/empty-locale'],
  };
  writeFileSync(join(root, 'native-manifest.json'), JSON.stringify(manifest), { mode: 0o644 });
  return root;
}
