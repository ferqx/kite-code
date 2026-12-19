import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// Only the paired host can change this preference. Source files cannot opt in.
export function skipMcpCertificateVerification(
  profile: string,
  storeId: string,
  enabled?: boolean,
) {
  const marker = 'skip-mcp-tls';
  const file = join(profile, 'mcp-tls-' + createHash('sha256').update(storeId).digest('hex'));
  if (enabled === true) {
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, marker, { mode: 0o600, flag: 'wx' });
    try {
      renameSync(tmp, file);
    } catch (error) {
      unlinkSync(tmp);
      throw error;
    }
  } else if (enabled === false) {
    try {
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return (
    !!stat &&
    stat.isFile() &&
    stat.nlink === 1 &&
    stat.size === marker.length &&
    readFileSync(file, 'utf8') === marker
  );
}
