import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

// Inspect the same desktop dependency as release:build without requiring 'electron'
// (its JS entrypoint may download missing assets) or launching a GUI.
export function verifyBetaElectron(root: string, platform = process.platform): string {
  if (platform !== 'darwin' && platform !== 'win32') throw Error('Unsupported desktop Beta host');
  const manifest = join(root, 'apps/desktop/package.json');
  const expected = JSON.parse(readFileSync(manifest, 'utf8')).devDependencies?.electron;
  const desktopRequire = createRequire(manifest);
  const metadata = desktopRequire.resolve('electron/package.json');
  const installed = JSON.parse(readFileSync(metadata, 'utf8')).version;
  if (typeof expected !== 'string' || !/^\d+\.\d+\.\d+$/.test(expected) || installed !== expected)
    throw Error(
      `Electron package version mismatch: desktop pins ${expected}, resolved ${installed}`,
    );
  const dist = join(dirname(metadata), 'dist');
  const versionFile = join(dist, 'version');
  if (!statSync(versionFile, { throwIfNoEntry: false })?.isFile())
    throw Error(`Missing Electron ${expected} distribution version: ${versionFile}`);
  const actual = readFileSync(versionFile, 'utf8').trim();
  if (actual !== expected)
    throw Error(`Electron distribution version mismatch: expected ${expected}, found ${actual}`);
  const executable = join(
    dist,
    platform === 'win32' ? 'electron.exe' : 'Electron.app/Contents/MacOS/Electron',
  );
  const file = statSync(executable, { throwIfNoEntry: false });
  if (!file?.isFile() || !file.size)
    throw Error(`Missing Electron ${expected} executable: ${executable}`);
  return actual;
}

if (import.meta.main)
  console.log(
    `Verified desktop Electron ${verifyBetaElectron(resolve(import.meta.dir, '../..'))} distribution for ${process.platform}-${process.arch}`,
  );
