import { lstat, open, readlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
/** Apple's /usr/bin/git dispatcher's hash does not identify the selected Git,
 * and dispatch can write xcrun caches. Freeze a protected native binary instead. */
export async function macosGitCandidates(): Promise<string[]> {
  const rootOwnedPath = async (path: string, file = false) => {
    for (let current = path; ; current = dirname(current)) {
      const fact = await lstat(current);
      if (
        fact.isSymbolicLink() ||
        fact.uid !== 0 ||
        (fact.mode & 0o022) !== 0 ||
        (current === path && file ? !fact.isFile() : !fact.isDirectory())
      )
        return false;
      if (dirname(current) === current) return true;
    }
  };
  const candidates: string[] = [];
  try {
    const pointer = '/private/var/db/xcode_select_link';
    if (await rootOwnedPath(dirname(pointer))) {
      const fact = await lstat(pointer);
      const target = fact.isSymbolicLink() && fact.uid === 0 ? await readlink(pointer) : '';
      if (isAbsolute(target) && !target.includes('\0') && Buffer.byteLength(target) <= 4096)
        candidates.push(join(target, 'usr/bin/git'));
    }
  } catch {
    /* Missing or untrusted selection does not prevent fixed discovery. */
  }
  candidates.push(
    '/Library/Developer/CommandLineTools/usr/bin/git',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/git',
  );
  const verified: string[] = [];
  for (const candidate of new Set(candidates)) {
    try {
      if (
        candidate === '/usr/bin/git' ||
        candidate === '/bin/git' ||
        !(await rootOwnedPath(candidate, true))
      )
        continue;
      const handle = await open(candidate, 'r');
      let magic: string;
      try {
        const prefix = Buffer.alloc(4);
        const { bytesRead } = await handle.read(prefix, 0, 4, 0);
        magic = bytesRead === 4 ? prefix.toString('hex') : '';
      } finally {
        await handle.close();
      }
      if (
        [
          'cffaedfe',
          'cefaedfe',
          'feedfacf',
          'feedface',
          'cafebabe',
          'bebafeca',
          'cafebabf',
          'bfbafeca',
        ].includes(magic)
      )
        verified.push(candidate);
    } catch {
      /* Optional capability candidates fail closed. */
    }
  }
  return verified;
}
