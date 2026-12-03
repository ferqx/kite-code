import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, sep } from 'node:path';
import { retainWindowsCandidateFiles } from '../../packages/agent/src/platform/windows-candidate-files';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../packages/agent/src/platform/windows-path-security';

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw Error('Windows Setup input download failed');
  return new Uint8Array(await response.arrayBuffer());
}

export async function prepareBetaWindowsElectron(
  repository: string,
  inputs: string,
  fetchArchive: (url: string) => Promise<Uint8Array> = download,
): Promise<string> {
  const security = defaultWindowsPathSecurity();
  if (!security || process.arch !== 'x64') throw Error('Windows Setup inputs require Windows x64');

  const workspace = join(repository, 'apps', 'desktop', 'package.json');
  const node = createRequire(workspace);
  const configured: unknown = node(workspace).devDependencies?.electron;
  const packagePath = node.resolve('electron/package.json');
  const electron = createRequire(packagePath);
  if (
    typeof configured !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(configured) ||
    electron(packagePath).version !== configured
  )
    throw Error('Windows Electron version must match the locked desktop dependency');

  const filename = `electron-v${configured}-win32-x64.zip`;
  const expected: unknown = electron('./checksums.json')[filename];
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))
    throw Error('Windows Electron checksum is not pinned');
  const archive = await fetchArchive(
    `https://github.com/electron/electron/releases/download/v${configured}/${filename}`,
  );
  if (createHash('sha256').update(archive).digest('hex') !== expected)
    throw Error('Windows Electron checksum mismatch');

  const parent = join(inputs, 'electron');
  privateDirectory(parent);
  const base = realpathSync.native(parent);
  const work = join(base, `extract-${randomUUID()}`);
  security.createDirectory(work, 'exclusive');
  try {
    const sourceZip = join(work, filename);
    const extracted = join(work, 'unpacked');
    security.writePrivateArtifactFile(sourceZip, archive);
    security.createDirectory(extracted, 'exclusive');
    const source = retainWindowsCandidateFiles(work, [filename]);
    try {
      // Use the same locked extractor as Electron, but extract verified bytes inside our scope.
      const { extract } = electron('@electron-internal/extract-zip') as {
        extract(path: string, options: { dir: string }): Promise<void>;
      };
      await extract(sourceZip, { dir: extracted });
      source.verify();
    } finally {
      source.release();
    }

    const dist = join(base, 'dist');
    security.createDirectory(dist, 'exclusive');
    try {
      const files: string[] = [];
      const empty: string[] = [];
      const copy = (from: string, to: string) => {
        const names = readdirSync(from);
        if (!names.length) empty.push(to);
        for (const name of names) {
          const input = join(from, name);
          const target = join(to, name);
          const stat = lstatSync(input);
          if (!stat.isSymbolicLink() && stat.isDirectory()) {
            security.createDirectory(target, 'exclusive');
            copy(input, target);
          } else if (stat.isFile() && stat.nlink === 1) {
            // Files created by ZIP tools can inherit a different token default owner.
            security.writePrivateArtifactFile(target, readFileSync(input));
            files.push(relative(dist, target).split(sep).join('/'));
          } else throw Error('Windows Electron archive contains a non-regular entry');
        }
      };
      copy(extracted, dist);
      const inventory = retainWindowsCandidateFiles(dist, files);
      try {
        inventory.verify();
        for (const directory of empty) {
          const pin = retainWindowsCandidateFiles(directory, []);
          try {
            pin.verify();
          } finally {
            pin.release();
          }
        }
        if (
          readFileSync(join(dist, 'version'), 'utf8').trim().replace(/^v/, '') !== configured ||
          !lstatSync(join(dist, 'electron.exe'), { throwIfNoEntry: false })?.isFile()
        )
          throw Error('Windows Electron distribution is incomplete');
      } finally {
        inventory.release();
      }
      return dist;
    } catch (error) {
      rmSync(dist, { recursive: true, force: true });
      throw error;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw Error('Windows Setup input preparation requires Windows x64');
  }
  if (basename(process.execPath).toLowerCase() !== 'bun.exe') throw Error('Expected bun.exe');
  const repository = process.cwd();
  const inputs = join(repository, '.cache', 'kite-ci-input');
  const directory = join(inputs, 'bin');
  privateDirectory(directory);
  const destination = join(directory, 'bun.exe');
  const supplied = readFileSync(process.execPath);
  defaultWindowsPathSecurity()!.writePrivateArtifactFile(destination, supplied);
  if (!supplied.equals(readFileSync(destination))) throw Error('Copied Bun bytes do not match');

  const archive = await download(
    'https://github.com/facebook/zstd/releases/download/v1.5.7/zstd-1.5.7.tar.gz',
  );
  const sha = createHash('sha256').update(archive).digest('hex');
  if (sha !== 'eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3') {
    throw Error('Zstandard source checksum mismatch');
  }
  writeFileSync(join(dirname(directory), 'zstd-1.5.7.tar.gz'), archive, { flag: 'wx' });
  await prepareBetaWindowsElectron(repository, inputs);
}
