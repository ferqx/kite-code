/** Integrity-only metadata. Fake library bytes never qualify an executable SQLite engine. */
import { createHash } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type TerminalBundleManifest,
  terminalHostEntrypoints,
  windowsNodeTerminalFrontdoorFiles,
  windowsTerminalFrontdoorFiles,
  windowsTerminalRuntimeConfigFiles,
} from '@kite-ai/service/runtime-assets';
import {
  reviewedSqliteSources,
  terminalSqliteEngineRoot,
} from '@kite-ai/service/sqlite-release-assets';
import { windowsBootstrapFfi } from '../../../packages/agent/src/platform/windows-native-frontdoors';
import { privateDirectory } from '../test-filesystem';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export function fixtureTerminalSqlite(
  root: string,
  files: TerminalBundleManifest['files'][number][],
  driver: TerminalBundleManifest['sqlite']['driver'] = 'bun:sqlite',
  embeddedElectron = false,
): TerminalBundleManifest['sqlite'] {
  const engineRoot =
    driver === 'sqlite3'
      ? terminalSqliteEngineRoot.replace(/\/engine$/, '/node-engine')
      : terminalSqliteEngineRoot;
  const directory = join(root, engineRoot);
  privateDirectory(directory);
  privateDirectory(join(root, 'entrypoints'));
  for (const path of terminalHostEntrypoints) {
    const bytes = Buffer.from(`integrity-only inert entry ${path}`);
    writeFileSync(join(root, path), bytes, { mode: 0o644 });
    chmodSync(join(root, path), 0o644);
    files.push({ path, size: bytes.length, sha256: sha(bytes), mode: 420 });
  }
  if (process.platform === 'win32') {
    const windowsAssets =
      driver === 'bun:sqlite'
        ? [...windowsTerminalFrontdoorFiles, ...windowsTerminalRuntimeConfigFiles]
        : embeddedElectron
          ? []
          : [...windowsNodeTerminalFrontdoorFiles, `electron/${windowsBootstrapFfi}`];
    for (const path of windowsAssets) {
      const bytes = Buffer.from(`integrity-only inert Windows asset ${path}`);
      privateDirectory(join(root, path, '..'));
      const mode = path.endsWith('.exe') ? 493 : 420;
      writeFileSync(join(root, path), bytes, { mode });
      files.push({ path, size: bytes.length, sha256: sha(bytes), mode });
    }
  }
  const version = driver === 'sqlite3' ? '3.53.4' : '3.51.3';
  const sqlite = { version, sourceId: reviewedSqliteSources[version] };
  const library = Buffer.from('integrity-only fake SQLite library');
  const libraryName =
    process.platform === 'darwin'
      ? 'libsqlite3.dylib'
      : process.platform === 'win32'
        ? 'sqlite3.dll'
        : 'libsqlite3.so';
  const dynamic = driver === 'sqlite3' || process.platform === 'darwin';
  const manifest = Buffer.from(
    JSON.stringify({
      version: 1,
      driver,
      target: { platform: process.platform, arch: process.arch },
      ...(dynamic
        ? { library: libraryName, size: library.length, sha256: sha(library) }
        : { linkage: 'builtin' }),
      sqlite,
    }),
  );
  const manifestSha256 = sha(manifest);
  for (const [name, bytes] of [
    ['engine-manifest.json', manifest],
    ['engine-selection.json', Buffer.from(JSON.stringify({ version: 1, manifestSha256 }))],
    ...(dynamic ? [[libraryName, library] as const] : []),
  ] as const) {
    const path = `${engineRoot}/${name}`;
    writeFileSync(join(root, path), bytes, { mode: 0o644 });
    chmodSync(join(root, path), 0o644);
    files.push({ path, size: bytes.length, sha256: sha(bytes), mode: 420 });
  }
  return {
    driver,
    linkage: dynamic ? 'dynamic' : 'builtin',
    ...sqlite,
    manifestSha256,
  };
}

export const fixtureNativeSqlite = Object.freeze({
  driver: 'node:sqlite' as const,
  linkage: 'builtin' as const,
  version: '3.53.4',
  sourceId: reviewedSqliteSources['3.53.4'],
});
