import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const archiveName = 'zstd-1.5.7.tar.gz';
const archiveUrl = `https://github.com/facebook/zstd/releases/download/v1.5.7/${archiveName}`;
const archiveSha256 = 'eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3';

function matchesRelease(bytes: Uint8Array): boolean {
  return createHash('sha256').update(bytes).digest('hex') === archiveSha256;
}

async function downloadRelease(): Promise<Uint8Array> {
  console.error(`[windows-setup] Downloading ${archiveName}...`);
  try {
    const response = await fetch(archiveUrl, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    return await response.bytes();
  } catch (cause) {
    throw Error('windows_setup_zstd_download_failed', { cause });
  }
}

export async function prepareWindowsSetupZstd(cache: string, override?: string): Promise<string> {
  const archive = override === undefined ? join(cache, archiveName) : resolve(override);
  try {
    if (matchesRelease(await readFile(archive))) return archive;
    if (override !== undefined) throw Error('windows_setup_zstd_checksum_mismatch');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (override !== undefined) throw Error('windows_setup_zstd_archive_unavailable');
  }

  const bytes = await downloadRelease();
  if (!matchesRelease(bytes)) throw Error('windows_setup_zstd_checksum_mismatch');

  await mkdir(cache, { recursive: true });
  const pending = `${archive}-${randomUUID()}.tmp`;
  try {
    await writeFile(pending, bytes, { flag: 'wx', mode: 0o600 });
    await rename(pending, archive);
  } finally {
    await rm(pending, { force: true });
  }
  return archive;
}
