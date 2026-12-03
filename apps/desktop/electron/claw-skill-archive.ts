import { createHash } from 'node:crypto';
import { type ClawSkillArchive, portableSkillMetadata } from '@kite-ai/service/agent-plugins';
import JSZip from 'jszip';

/** Consume only regular files in the pinned release manifest, verifying decompressed bytes. */
export async function unpackClawSkill(archive: ClawSkillArchive) {
  const zip = await JSZip.loadAsync(archive.bytes);
  const expected = new Set(archive.files.map((file) => file.path));
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    if (
      entry.unsafeOriginalName !== entry.name ||
      (!expected.has(entry.name) && entry.name !== '_meta.json')
    )
      throw Error('marketplace_skill_archive_invalid');
  }
  const raw = new Map<string, Uint8Array>();
  for (const file of archive.files) {
    const entry = zip.file(file.path);
    if (
      !entry ||
      (typeof entry.unixPermissions === 'number' &&
        entry.unixPermissions & 0o170000 &&
        (entry.unixPermissions & 0o170000) !== 0o100000)
    )
      throw Error('marketplace_skill_archive_invalid');
    let size = 0;
    const chunks: Buffer[] = [];
    const stream = entry.nodeStream();
    await new Promise<void>((resolve, reject) => {
      stream.on('error', reject);
      stream.on('end', resolve);
      stream.on('data', (bytes: Buffer) => {
        size += bytes.length;
        if (size > file.size) {
          stream.pause();
          reject(Error('marketplace_skill_archive_invalid'));
        } else chunks.push(bytes);
      });
    });
    const data = Buffer.concat(chunks, size);
    if (size !== file.size || createHash('sha256').update(data).digest('hex') !== file.sha256)
      throw Error('marketplace_skill_archive_invalid');
    raw.set(file.path, data);
  }
  const { name } = portableSkillMetadata(raw.get('SKILL.md')!);
  return { name, files: new Map([...raw].map(([path, data]) => [`skills/${name}/${path}`, data])) };
}
