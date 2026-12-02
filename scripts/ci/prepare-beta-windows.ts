import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../packages/agent/src/platform/windows-path-security';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw Error('Windows Setup input preparation requires Windows x64');
}
if (basename(process.execPath).toLowerCase() !== 'bun.exe') throw Error('Expected bun.exe');
const directory = join(process.cwd(), '.cache', 'kite-ci-input', 'bin');
privateDirectory(directory);
const destination = join(directory, 'bun.exe');
const supplied = readFileSync(process.execPath);
defaultWindowsPathSecurity()!.writePrivateArtifactFile(destination, supplied);
if (!supplied.equals(readFileSync(destination))) throw Error('Copied Bun bytes do not match');

const response = await fetch(
  'https://github.com/facebook/zstd/releases/download/v1.5.7/zstd-1.5.7.tar.gz',
  { signal: AbortSignal.timeout(120_000) },
);
if (!response.ok) throw Error('Zstandard source download failed');
const archive = Buffer.from(await response.arrayBuffer());
const sha = createHash('sha256').update(archive).digest('hex');
if (sha !== 'eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3') {
  throw Error('Zstandard source checksum mismatch');
}
writeFileSync(join(directory, '..', 'zstd-1.5.7.tar.gz'), archive, { flag: 'wx' });
