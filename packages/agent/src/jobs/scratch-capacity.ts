import { lstat, opendir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { type LaunchIdentity, verifyLaunchIdentities } from './launch-identity';

const GiB = 1024 ** 3;
export const scratchLimits = {
  task: GiB,
  session: 2 * GiB,
  profile: 8 * GiB,
  reserve: 64 * 1024 ** 2,
};

/** Admission budget, not an OS quota. Never follow links or walk the user workspace. */
export async function measureScratch(root: LaunchIdentity, signal: AbortSignal) {
  verifyLaunchIdentities([root]);
  let bytes = 0,
    entries = 0;
  async function visit(path: string, depth: number) {
    if (depth > 64) throw Error('shell_scratch_capacity_exceeded');
    const dir = await opendir(path);
    for await (const entry of dir) {
      signal.throwIfAborted();
      if (++entries > 10000) throw Error('shell_scratch_capacity_exceeded');
      const child = join(path, entry.name);
      const fact = await lstat(child).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!fact || fact.isSymbolicLink()) continue;
      if (fact.isDirectory()) await visit(child, depth + 1);
      else if (fact.isFile()) bytes += fact.size;
      if (bytes >= scratchLimits.task) break;
    }
  }
  await visit(root.canonical, 0);
  verifyLaunchIdentities([root]);
  return bytes;
}

export async function scratchDiskLow(path: string) {
  const { bsize, bavail } = await statfs(path);
  return bsize * bavail < scratchLimits.reserve;
}
