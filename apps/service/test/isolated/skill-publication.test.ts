import { expect, test } from 'bun:test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  publishSkill,
  readProjectSkills,
} from '../../../../packages/agent/assets/skills/skill-installer/scripts/publication';

const fixture = () => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'kite-skill-publication-')));
  const root = join(project, '.agents', 'skills');
  mkdirSync(join(project, '.kite-code'));
  const config = join(project, '.kite-code', 'kite-code.jsonc');
  const name = 'local-notes';
  const files = [
    {
      path: 'SKILL.md',
      bytes: Buffer.from(
        '---\nname: local-notes\ndescription: Manage local notes.\n---\nUse notes.',
      ),
    },
    { path: 'assets/a.bin', bytes: Buffer.from([0, 150, 255]) },
  ];
  return {
    project,
    root,
    config,
    input: { project, root, name, files },
    clear: () => rmSync(project, { recursive: true, force: true }),
  };
};
test('project publication preserves JSONC and exact binary resources, repairs missing registration without replacing files', async () => {
  const f = fixture();
  try {
    writeFileSync(
      f.config,
      '{ // preserve this\n"skillSources":[{"id":"other","path":"other"},],}',
    );
    expect((await publishSkill(f.input)).status).toBe('installed');
    expect(readFileSync(f.config, 'utf8')).toContain('// preserve this');
    expect(await readProjectSkills(f.project)).toEqual([
      { id: 'other', path: 'other' },
      { id: 'local-notes', path: '.agents/skills/local-notes' },
    ]);
    const asset = join(f.root, f.input.name, 'assets', 'a.bin');
    expect(readFileSync(asset)).toEqual(f.input.files[1]!.bytes);
    expect((await publishSkill(f.input)).status).toBe('already-installed');
    unlinkSync(f.config);
    expect((await publishSkill(f.input)).status).toBe('installed');
    expect(await readProjectSkills(f.project)).toHaveLength(1);
    writeFileSync(asset, 'changed');
    expect((await publishSkill(f.input)).status).toBe('conflict');
    expect(readFileSync(asset, 'utf8')).toBe('changed');
  } finally {
    f.clear();
  }
});
test('disabled or conflicting project IDs and invalid snapshots never publish', async () => {
  const f = fixture();
  try {
    for (const row of [
      { id: 'local-notes', path: 'elsewhere' },
      { id: 'local-notes', path: '.agents/skills/local-notes', enabled: false },
      { id: 'other', path: '.agents/skills/local-notes' },
    ]) {
      writeFileSync(f.config, JSON.stringify({ skillSources: [row] }));
      expect((await publishSkill(f.input)).status).toBe('conflict');
      expect(existsSync(f.root)).toBe(false);
    }
    await expect(
      publishSkill({
        ...f.input,
        files: [...f.input.files, { path: '../escape', bytes: Buffer.from('') }],
      }),
    ).rejects.toThrow('invalid_skill_snapshot');
    expect(existsSync(f.root)).toBe(false);
  } finally {
    f.clear();
  }
});

test.each([
  false,
  true,
])('config contention rolls back only original directory (identical replacement=%s)', async (replace) => {
  const f = fixture();
  mkdirSync(f.root, { recursive: true });
  const target = join(f.root, f.input.name);
  const other = '// changed concurrently\n{"skillSources":[]}';
  const files = [
    ...f.input.files,
    ...Array.from({ length: 90 }, (_, id) => ({ path: `refs/${id}`, bytes: Buffer.from('test') })),
  ];
  let replacement: bigint | undefined;
  let observed = false;
  const watcher = setInterval(() => {
    if (observed || !existsSync(join(target, 'SKILL.md'))) return;
    observed = true;
    writeFileSync(f.config, other, { flag: 'wx' });
    if (replace) {
      const backup = join(f.project, 'original');
      renameSync(target, backup);
      cpSync(backup, target, { recursive: true });
      replacement = statSync(target, { bigint: true }).ino;
    }
  }, 1);
  try {
    const result = await publishSkill({ ...f.input, files }).catch((error: Error) => error.message);
    expect(observed).toBeTrue();
    expect(readFileSync(f.config, 'utf8')).toBe(other);
    if (replace) {
      expect(statSync(target, { bigint: true }).ino).toBe(replacement!);
      expect(typeof result).toBe('string');
    } else {
      expect(result).toMatchObject({ status: 'conflict' });
      expect(existsSync(target)).toBeFalse();
    }
  } finally {
    clearInterval(watcher);
    f.clear();
  }
});
