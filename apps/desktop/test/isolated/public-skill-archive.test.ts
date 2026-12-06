import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { downloadClawSkill, selectRepositorySkill } from '@kite-ai/service/agent-plugins';
import JSZip from 'jszip';
import { unpackClawSkill } from '../../electron/claw-skill-archive';

const doc = Buffer.from('---\nname: notes\ndescription: Work with notes\n---\n');
const binary = Buffer.from([0, 255, 128, 42]);
test('binds ClawHub contents to the owner-qualified version manifest, including binary resources', async () => {
  const zip = new JSZip();
  const files = [
    ['SKILL.md', doc],
    ['assets/data.bin', binary],
  ] as const;
  for (const [name, data] of files) zip.file(name, data);
  zip.file('_meta.json', '{}');
  const archive = await downloadClawSkill(
    { type: 'clawhub', owner: 'publisher', slug: 'my-notes', version: '1.2.0' },
    async (input) => {
      const url = new URL(input);
      expect(url.searchParams.get('ownerHandle')).toBe('publisher');
      if (url.pathname.endsWith('/download')) {
        expect(url.searchParams.get('version')).toBe('1.2.0');
        return new Response(await zip.generateAsync({ type: 'arraybuffer' }));
      }
      expect(url.pathname).toEndWith('/my-notes/versions/1.2.0');
      return Response.json({
        skill: { slug: 'my-notes' },
        version: {
          version: '1.2.0',
          files: files.map(([path, data]) => ({
            path,
            size: data.length,
            sha256: createHash('sha256').update(data).digest('hex'),
          })),
        },
      });
    },
    new AbortController().signal,
  );
  const selected = await unpackClawSkill(archive);
  expect(selected.name).toBe('notes');
  expect(selected.files.get('skills/notes/assets/data.bin')).toEqual(binary);
  expect(selected.files.size).toBe(2);
  const changed = archive.files.map((f) => ({ ...f, sha256: '0'.repeat(64) }));
  await expect(unpackClawSkill({ ...archive, files: changed })).rejects.toThrow(
    'marketplace_skill_archive_invalid',
  );
  zip.file('extra.txt', 'surprise');
  await expect(
    unpackClawSkill({ ...archive, bytes: await zip.generateAsync({ type: 'uint8array' }) }),
  ).rejects.toThrow('marketplace_skill_archive_invalid');
});

test('selects only the complete matching skills.sh directory and rejects ambiguous declarations', () => {
  const files = new Map([
    ['nested/other-folder/SKILL.md', doc],
    ['nested/other-folder/data.bin', binary],
    ['unrelated.bin', binary],
  ]);
  const selected = selectRepositorySkill(files, 'notes');
  expect([...selected.keys()]).toEqual(['skills/notes/SKILL.md', 'skills/notes/data.bin']);
  expect(selected.get('skills/notes/data.bin')).toEqual(binary);
  expect(() => selectRepositorySkill(files, 'other')).toThrow('marketplace_skill_missing');
  files.set('duplicate/SKILL.md', doc);
  expect(() => selectRepositorySkill(files, 'notes')).toThrow('marketplace_skill_ambiguous');
});
