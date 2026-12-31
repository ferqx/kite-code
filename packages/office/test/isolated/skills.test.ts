import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyOfficeSkillAssets, officeLicense } from '../../scripts/build-assets';
import { listOfficeSkills, officeSkillNotices } from '../../src/skills/catalog';

test('a relocated bundle reads only declared skills and rejects modified files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'kite-office-'));
  try {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, '../../src/index.ts')],
      outdir: directory,
      target: 'node',
    });
    expect(built.success).toBe(true);
    copyOfficeSkillAssets(join(directory, 'skills'));
    const office: typeof import('../../src/index') = await import(join(directory, 'index.js'));
    const skills = office.listOfficeSkills();
    expect(skills.map(({ key }) => key)).toEqual(['docx', 'pdf', 'pptx', 'xlsx']);
    for (const source of listOfficeSkills()) {
      const skill = skills.find((skill) => skill.key === source.key)!;
      expect(skill.version).toBe(source.version);
      expect(await skill.readDocument()).toBe(await source.readDocument());
      for (const { path } of source.resources)
        expect(await skill.readResource(path)).toEqual(await source.readResource(path));
      await expect(skill.readResource('../LICENSE')).rejects.toThrow('skill_resource_not_declared');
    }
    expect(await office.officeSkillNotices()).toEqual(await officeSkillNotices());
    expect(officeLicense().toString()).toBe((await office.officeSkillNotices()).get('LICENSE')!);
    const root = join(directory, 'skills/office');
    writeFileSync(join(root, 'docx/SKILL.md'), 'changed');
    await expect(skills[0]!.readDocument()).rejects.toThrow('skill_version_changed');
    writeFileSync(join(root, 'NOTICE'), 'changed');
    await expect(office.officeSkillNotices()).rejects.toThrow('skill_version_changed');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
