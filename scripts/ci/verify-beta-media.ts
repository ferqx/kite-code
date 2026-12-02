import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

export async function verifyBetaMedia(path: string): Promise<string> {
  const filename = basename(path);
  if (filename !== 'KiteDesktopSetup.exe' && filename !== 'KiteDesktop-arm64.dmg') {
    throw Error('Unexpected desktop release filename');
  }
  const receipt = `${path}.sha256`;
  if (!lstatSync(path).isFile() || !lstatSync(receipt).isFile() || lstatSync(receipt).size > 256) {
    throw Error('Missing or invalid desktop release media or checksum');
  }
  const match = readFileSync(receipt, 'utf8')
    .trim()
    .match(/^([a-f\d]{64})[ \t]+([^\r\n]+)$/i);
  if (!match || match[2] !== filename) throw Error('Desktop checksum must name the exact media');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const actual = hash.digest('hex');
  if (actual !== match[1]!.toLowerCase()) throw Error('Desktop release checksum mismatch');
  return actual;
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw Error('Expected one path to desktop release media');
  console.log(await verifyBetaMedia(process.argv[2]!));
}
