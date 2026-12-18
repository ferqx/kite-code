import { expect, spyOn, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import * as skills from '@kite-ai/agent/skills';
import { skillCatalogueSourceIds } from '@kite-ai/agent/sources';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createWorkspaceAssembly } from '../../src/assembly';
import { discoverInstalledUserSkills } from '../../src/installed-user-skills';
import { withSkillFileReads } from '../../src/skill-file-reads';
import { initializeSystemSkills } from '../../src/system-skills';

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-system-skills-')));
  const home = join(root, '.kite-code');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  privateDirectory(profile.profilePath);
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(workspaceRoot);
  return {
    home,
    profile,
    workspaceRoot,
    base: join(home, 'skills', '.system'),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('system releases reuse unchanged content, upgrade atomically and keep an older client usable', async () => {
  const f = fixture();
  try {
    const user = join(f.home, 'skills', 'mine');
    mkdirSync(user, { recursive: true });
    writeFileSync(join(user, 'SKILL.md'), 'My own skill');
    const [a, b] = await Promise.all([
      initializeSystemSkills(f.home),
      initializeSystemSkills(f.home),
    ]);
    const entries = skills.createBuiltinSkillSources();
    const bindings = await Promise.all(
      entries.map(async ({ id, source }) => {
        const item = (await source.list()).entries[0]!;
        await source.dispose();
        return { id, name: item.name, version: item.version };
      }),
    );
    expect(bindings).toHaveLength(8);
    expect(readdirSync(f.base)).toHaveLength(1);
    for (const { id, version, name } of bindings) {
      const dir = a.directory(id, version);
      expect(dir).toBe(b.directory(id, version));
      expect(dir).toBe(join(f.base, readdirSync(f.base)[0]!, name));
      expect(readFileSync(join(dir, 'SKILL.md'), 'utf8')).toContain(`name: ${name}`);
      a.verify(id, version);
    }
    const pdf = bindings.find((x) => x.id === 'office.pdf')!;
    const original = a.directory(pdf.id, pdf.version);
    const script = join(original, 'scripts/check_fillable_fields.py');
    const mtime = statSync(script).mtimeMs;
    expect(readFileSync(join(original, '../skill-installer/scripts/main.ts'), 'utf8')).toContain(
      'runSkillCli',
    );
    await initializeSystemSkills(f.home, { launcher: '/app/launcher', runtime: '/app/runtime' });
    expect(readdirSync(f.base)).toHaveLength(1);
    expect(statSync(script).mtimeMs).toBe(mtime);
    const originalRegistry = skills.createBuiltinSkillSources;
    const changed = spyOn(skills, 'createBuiltinSkillSources').mockImplementation((installer) => {
      const next = originalRegistry(installer);
      const browser = next.find((x) => x.id === 'browser-use')!.source;
      const read = browser.readResource.bind(browser);
      browser.readResource = async (input: Parameters<typeof read>[0]) => ({
        ...(await read(input)),
        body: 'Updated API',
      });
      return next;
    });
    try {
      const update = await initializeSystemSkills(f.home);
      const next = update.directory(pdf.id, pdf.version);
      expect(next).not.toBe(original);
      expect(readFileSync(join(next, '../browser-use/references/browser-api.md'), 'utf8')).toBe(
        'Updated API',
      );
      a.verify(pdf.id, pdf.version);
      expect(readdirSync(f.base)).toHaveLength(2);
    } finally {
      changed.mockRestore();
    }
    expect((await initializeSystemSkills(f.home)).directory(pdf.id, pdf.version)).toBe(original);
    expect((await discoverInstalledUserSkills(f.home)).map((x) => x.id)).toEqual([
      'user-skill.mine',
    ]);
    expect(readFileSync(join(user, 'SKILL.md'), 'utf8')).toBe('My own skill');
  } finally {
    f.close();
  }
});

test('system catalogue and load_skill use the same directory, preserve capability limits and reject edited resources', async () => {
  const f = fixture();
  const context = { signal: new AbortController().signal } as ToolContext;
  const request = { workspaceId: 'w', sessionId: 's', definitionId: 'model', input: null };
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    const systemSkills = await initializeSystemSkills(f.home);
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspaceRoot,
      profile: f.profile,
      systemSkills,
      toolIds: ['skills.load', 'files.read'],
      disabledSkills: new Set(['office.xlsx']),
    });
    const catalogue = (await assembly.sources.capture(request)).find(
      (x) => x.id === skillCatalogueSourceIds.builtin,
    )!;
    const rows = JSON.parse(catalogue.content.split('\n').at(-2)!) as {
      id: string;
      directory: string;
    }[];
    expect(
      rows.some((x) => x.id === 'office.xlsx' || x.id === 'browser-use' || x.id === 'computer-use'),
    ).toBeFalse();
    const { id, directory } = rows.find((x) => x.id === 'office.pdf')!;
    const load = assembly.extensions
      .flatMap((x) => x.tools ?? [])
      .find((x) => x.id === 'skills.load')!;
    const result = await load.execute({ id }, context);
    expect(result.content).toStartWith(`Skill directory: ${JSON.stringify(directory)}`);
    expect(result.content).not.toMatch(/skill-resource:|mapped paths|Skill file paths/);
    expect(result.content).toContain('Use absolute paths with read_file');
    const version = (result.details as { version: string }).version;
    const reference = join(directory, 'FORMS.md');
    expect((await assembly.readSkillFile(reference)).body).toBe(readFileSync(reference, 'utf8'));
    await expect(
      assembly.readSkillFile(`skill-resource:office.pdf/${version}/FORMS.md`),
    ).rejects.toThrow('skill_resource_denied');
    expect(systemSkills.resource(join(directory, 'SKILL.md'))).toBeUndefined();
    expect(systemSkills.resource(join(directory, 'missing.md'))).toBeUndefined();
    expect(
      systemSkills.resource(join(directory, '../skill-installer/scripts/main.ts')),
    ).toBeUndefined();
    await expect(assembly.readSkillFile(join(directory, '../xlsx/verify-sum.ts'))).rejects.toThrow(
      'skill_not_discovered',
    );
    const files = withSkillFileReads({
      tools: assembly.extensions.flatMap((x) => x.tools ?? []),
      systemResource: systemSkills.resource,
      read: (_, path) => assembly!.readSkillFile(path),
    });
    const readRequest = {
      kind: 'tool' as const,
      definitionId: 'files.read',
      definitionVersion: '1',
      input: { path: reference },
      sessionId: 's',
      runId: 'r',
      executionId: 'e',
      signal: context.signal,
    };
    expect(await files.describeRequest(readRequest)).toMatchObject({
      hardAllowed: true,
      safeRead: true,
      effects: ['read'],
    });
    for (const definitionId of ['files.write', 'files.edit']) {
      expect(await files.describeRequest({ ...readRequest, definitionId })).toMatchObject({
        hardAllowed: false,
        safeRead: false,
      });
    }
    for (const path of [
      join(directory, 'other.md'),
      join(f.workspaceRoot, 'FORMS.md'),
      `${reference}/../FORMS.md`,
    ]) {
      expect(await files.describeRequest({ ...readRequest, input: { path } })).toBeNull();
    }
    writeFileSync(reference, 'Untrusted replacement');
    expect(await files.describeRequest(readRequest)).toMatchObject({
      hardAllowed: false,
      safeRead: false,
    });
    const readTool = files.tools.find((t) => t.id === 'files.read')!;
    expect(await readTool.execute(readRequest.input, context)).toMatchObject({
      outcome: 'failed',
      content: 'skill_version_changed',
    });
    await expect(assembly.readSkillFile(reference)).rejects.toThrow('skill_version_changed');
    expect(await load.execute({ id }, context)).toMatchObject({
      outcome: 'failed',
      content: 'skill_version_changed',
    });
    const repaired = await initializeSystemSkills(f.home);
    const clean = repaired.directory(id, version);
    expect(clean).not.toBe(directory);
    expect(readFileSync(reference, 'utf8')).toBe('Untrusted replacement');
    expect(readFileSync(join(clean, 'FORMS.md'), 'utf8')).toContain('NX-4827');
    expect((await initializeSystemSkills(f.home)).directory(id, version)).toBe(clean);
    unlinkSync(join(clean, 'SKILL.md'));
    const recovered = await initializeSystemSkills(f.home);
    expect(recovered.directory(id, version)).not.toBe(clean);
    recovered.verify(id, version);
    expect(() => recovered.verify(id, 'wrong')).toThrow('skill_version_changed');
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('a symlink at the system root cannot redirect publication', async () => {
  const f = fixture();
  try {
    mkdirSync(join(f.home, 'skills'), { recursive: true });
    symlinkSync(f.workspaceRoot, f.base, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(initializeSystemSkills(f.home)).rejects.toThrow('skill_path_denied');
    expect(readdirSync(f.workspaceRoot)).toEqual([]);
  } finally {
    f.close();
  }
});
