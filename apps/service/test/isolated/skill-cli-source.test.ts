import { afterEach, expect, test } from 'bun:test';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import {
  readSkillDirectory,
  resolveSkillSource,
} from '../../../../packages/agent/assets/skills/skill-installer/scripts/source';

const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-cli-source-')));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const doc = Buffer.from('---\nname: weekly\ndescription: Summarize the week.\n---\nUse notes.md');
const binary = Buffer.from([0, 255, 13, 10, 33]);

function zipped(entries: [string, Buffer, number?][]) {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [path, body, mode] of entries) {
    const name = Buffer.from(path),
      bytes = deflateRawSync(body);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(body), 14);
    h.writeUInt32LE(bytes.length, 18);
    h.writeUInt32LE(body.length, 22);
    h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50);
    h.copy(c, 6, 4, 30);
    c.writeUInt16LE(mode ?? 0x81a4, 40);
    c.writeUInt32LE(offset, 42);
    local.push(h, name, bytes);
    offset += h.length + name.length + bytes.length;
    central.push(c, name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

test('local discovery and exact reads preserve binary data and select the requested subtree', async () => {
  const root = fixture();
  for (const name of ['a', 'b']) {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'SKILL.md'), doc);
    writeFileSync(join(dir, 'notes.md'), binary);
  }
  const all = await resolveSkillSource({ source: root });
  expect(all).toHaveLength(2);
  const selected = await resolveSkillSource({ source: root, path: 'b' });
  expect(selected).toEqual([await readSkillDirectory(join(root, 'b'))]);
  expect(selected[0]?.files.find((f) => f.path === 'notes.md')?.bytes).toEqual(binary);
  await expect(resolveSkillSource({ source: root, path: '../a' })).rejects.toThrow();
  await expect(readSkillDirectory(root)).rejects.toThrow('skill_document_missing');
  linkSync(join(root, 'b', 'notes.md'), join(root, 'alias'));
  await expect(readSkillDirectory(join(root, 'b'))).rejects.toThrow('skill_source_unsafe_file');
});

test('ZIP and tar snapshots preserve complete original file bytes with no text re-encoding', async () => {
  const root = fixture();
  const source = join(root, 'skills.zip');
  const entries: [string, Buffer][] = [
    ['nested/weekly/SKILL.md', doc],
    ['nested/weekly/notes.md', binary],
  ];
  const tar = await new Bun.Archive(Object.fromEntries(entries)).bytes();
  for (const data of [tar, gzipSync(tar), zipped(entries)]) {
    writeFileSync(source, data);
    const snapshots = await resolveSkillSource({ source });
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.name).toBe('weekly');
    expect(snapshots[0]?.files.find((f) => f.path === 'notes.md')?.bytes).toEqual(binary);
    expect(snapshots[0]?.files.find((f) => f.path === 'SKILL.md')?.bytes).toEqual(doc);
  }
});

test('unsafe archive members, ambiguous paths and checksum mismatches are refused', async () => {
  const root = fixture();
  const source = join(root, 'skills.zip');
  for (const extra of [
    [['../outside', binary]],
    [['SKILL.md', doc]],
    [['skill.md', doc]],
    [['x', binary, 0xa1ff]],
    [
      ['a/b', binary],
      ['a', doc],
    ],
  ] as [string, Buffer, number?][][]) {
    writeFileSync(source, zipped([['SKILL.md', doc], ...extra]));
    await expect(resolveSkillSource({ source })).rejects.toThrow();
  }
  const damaged = zipped([['SKILL.md', doc]]);
  damaged.writeUInt32LE(0, damaged.indexOf(Buffer.from([80, 75, 1, 2])) + 16);
  writeFileSync(source, damaged);
  await expect(resolveSkillSource({ source })).rejects.toThrow('skill_source_checksum');
});

test('invalid URLs and ambiguous GitHub selectors fail before network access', async () => {
  for (const source of [
    'http://example.test/SKILL.md',
    'https://user:pass@example.test/SKILL.md',
    'https://github.com/a/b/issues/1',
    'https://github.com/a/b/blob/main/file.txt',
  ]) {
    await expect(resolveSkillSource({ source })).rejects.toThrow();
  }
  await expect(
    resolveSkillSource({ source: 'https://github.com/a/b/tree/main/a', path: 'b' }),
  ).rejects.toThrow('skill_path_conflict');
});
test('per-file PAX timestamps are safe but path escapes and special tar entries fail', async () => {
  const root = fixture();
  const source = join(root, 'bundle.tar');
  const original = Buffer.from(await new Bun.Archive({ 'SKILL.md': doc }).bytes());
  function header(type: string, size: number) {
    const block = Buffer.from(original.subarray(0, 512));
    block[156] = type.charCodeAt(0);
    block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    block.fill(32, 148, 156);
    block.write(
      `${block
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, '0')}\0 `,
      148,
    );
    return block;
  }
  function pax(value: string) {
    const block = Buffer.alloc(512);
    const record = Buffer.from(`${String(value.length + 3)} ${value}`);
    block.set(record);
    return Buffer.concat([header('x', record.length), block, original]);
  }
  writeFileSync(source, pax('mtime=1.25\n'));
  expect((await resolveSkillSource({ source }))[0]?.name).toBe('weekly');
  for (const input of [
    pax('path=../escape\n'),
    pax('linkpath=foo\n'),
    Buffer.concat([header('2', 0), original]),
  ]) {
    writeFileSync(source, input);
    await expect(resolveSkillSource({ source })).rejects.toThrow();
  }
});
