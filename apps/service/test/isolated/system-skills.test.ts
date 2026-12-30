import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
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
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import * as skills from '@kite-ai/agent/skills';
import { skillCatalogueSourceIds } from '@kite-ai/agent/sources';
import { Database } from '@kite-ai/agent/sqlite-database';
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

test('development replaces changed skills at stable paths and preserves personal skills', async () => {
  const f = fixture();
  try {
    const user = join(f.home, 'skills', 'mine');
    mkdirSync(user, { recursive: true });
    writeFileSync(join(user, 'SKILL.md'), 'My own skill');
    const legacy = join(f.base, 'a'.repeat(64), 'computer-use');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'SKILL.md'), 'Old');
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
    expect(readdirSync(f.base)).not.toContain('a'.repeat(64));
    for (const { id, version, name } of bindings) {
      const dir = a.directory(id, version);
      expect(dir).toBe(b.directory(id, version));
      expect(dir).toBe(join(f.base, name));
      expect(readFileSync(join(dir, 'SKILL.md'), 'utf8')).toContain(`name: ${name}`);
      a.verify(id, version);
    }
    const pdf = bindings.find((x) => x.id === 'office.pdf')!;
    const original = a.directory(pdf.id, pdf.version);
    const script = join(original, 'scripts/check_fillable_fields.py');
    utimesSync(script, 1, 1);
    const installer = join(original, '../skill-installer');
    expect(readdirSync(installer).sort()).toEqual(['SKILL.md', 'scripts']);
    expect(readdirSync(join(installer, 'scripts'))).toEqual(['install.py']);
    expect(a.resource(join(installer, 'scripts/install.py'))).toMatchObject({
      id: 'kite.skill-installer',
      path: 'scripts/install.py',
    });
    const helper = a.installerScript!;
    expect(helper.path).toBe(join(installer, 'scripts/install.py'));
    const originalHelper = readFileSync(helper.path, 'utf8');
    expect(helper.read()).toBe(originalHelper);
    writeFileSync(helper.path, 'changed');
    expect(() => helper.read()).toThrow();
    writeFileSync(helper.path, originalHelper);
    await initializeSystemSkills(f.home);
    expect(statSync(script).mtimeMs).toBe(1000);
    const originalRegistry = skills.createBuiltinSkillSources;
    const changed = spyOn(skills, 'createBuiltinSkillSources').mockImplementation(() => {
      const next = originalRegistry();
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
      expect(next).toBe(original);
      expect(readFileSync(join(next, '../browser-use/references/browser-api.md'), 'utf8')).toBe(
        'Updated API',
      );
      a.verify(pdf.id, pdf.version);
      expect(statSync(script).mtimeMs).toBeGreaterThan(1000);
      const browser = bindings.find((x) => x.id === 'browser-use')!;
      expect(() => a.verify(browser.id, browser.version)).toThrow('skill_version_changed');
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
    const originalForms = readFileSync(reference, 'utf8');
    expect(originalForms.length).toBeGreaterThan(0);
    expect((await assembly.readSkillFile(reference)).body).toBe(originalForms);
    await expect(
      assembly.readSkillFile(`skill-resource:office.pdf/${version}/FORMS.md`),
    ).rejects.toThrow('skill_resource_denied');
    expect(systemSkills.resource(join(directory, 'SKILL.md'))).toBeUndefined();
    expect(systemSkills.resource(join(directory, 'missing.md'))).toBeUndefined();
    expect(
      systemSkills.resource(join(directory, '../skill-installer/scripts/main.ts')),
    ).toBeUndefined();
    await expect(assembly.readSkillFile(join(directory, '../xlsx/verify-sum.ts'))).rejects.toThrow(
      'skill_resource_denied',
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
    expect(clean).toBe(directory);
    expect(readFileSync(join(clean, 'FORMS.md'), 'utf8')).toBe(originalForms);
    expect((await initializeSystemSkills(f.home)).directory(id, version)).toBe(clean);
    unlinkSync(join(clean, 'SKILL.md'));
    const recovered = await initializeSystemSkills(f.home);
    expect(recovered.directory(id, version)).toBe(clean);
    recovered.verify(id, version);
    expect(() => recovered.verify(id, 'wrong')).toThrow('skill_version_changed');
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('installed builds sync once, upgrade and downgrade even with identical skills', async () => {
  const f = fixture();
  try {
    const start = (build: string) => initializeSystemSkills(f.home, build);
    const file = join(f.base, 'computer-use', 'SKILL.md');
    const receipt = join(f.base, '.installed-build');
    for (const build of ['native-one', 'native-two', 'native-one']) {
      await start(build);
      expect(statSync(file).mtimeMs).toBeGreaterThan(1000);
      expect(readFileSync(receipt, 'utf8')).toBe(build);
      utimesSync(file, 1, 1);
      utimesSync(receipt, 1, 1);
      await start('development-a');
      await start('development-b');
      await start(build);
      expect(statSync(file).mtimeMs).toBe(1000);
      expect(statSync(receipt).mtimeMs).toBe(1000);
    }
    writeFileSync(join(f.base, 'obsolete.py'), 'obsolete');
    await start('native-one');
    expect(readdirSync(f.base)).not.toContain('obsolete.py');
    expect(statSync(file).mtimeMs).toBeGreaterThan(1000);
  } finally {
    f.close();
  }
});

test('independent publishers wait for the writer and recheck the installed build', async () => {
  const f = fixture();
  const state = join(f.home, '.system-skill-sync');
  mkdirSync(state, { recursive: true });
  const lock = new Database(join(state, 'lock.sqlite'), { create: true });
  const children: Bun.Subprocess[] = [];
  try {
    lock.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < 3; i++) {
        const script = `
          import { initializeSystemSkills } from './system-skills.ts';
          console.log('ready');
          await initializeSystemSkills(${JSON.stringify(f.home)}, 'native-shared');
        `;
        children.push(
          Bun.spawn([process.execPath, '-e', script], {
            cwd: join(import.meta.dir, '../../src'),
            stdout: 'pipe',
            stderr: 'inherit',
          }),
        );
      }
      await Promise.all(
        children.map(async (child) => {
          const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
          expect(new TextDecoder().decode((await reader.read()).value)).toContain('ready');
          reader.releaseLock();
        }),
      );
      await Bun.sleep(400);
      expect(fs.existsSync(f.base)).toBeFalse();
      expect(children.every((child) => child.exitCode === null)).toBeTrue();
    } finally {
      lock.close();
    }
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0, 0]);
    expect(readFileSync(join(f.base, '.installed-build'), 'utf8')).toBe('native-shared');
    expect(readdirSync(state)).toEqual(['lock.sqlite']);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    await Promise.all(children.map((child) => child.exited));
    f.close();
  }
}, 20000);

test('blocked cleanup leaves the new build usable and retries without republishing', async () => {
  const f = fixture();
  const state = join(f.home, '.system-skill-sync');
  try {
    await initializeSystemSkills(f.home, 'native-old');
    const remove = fs.rmSync;
    const failure = spyOn(fs, 'rmSync').mockImplementation((path, options) => {
      if (String(path).startsWith(join(state, 'work-')))
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      remove(path, options);
    });
    const warning = spyOn(process, 'emitWarning').mockImplementation(() => {});
    try {
      await initializeSystemSkills(f.home, 'native-new');
      expect(warning).toHaveBeenCalledWith('System skill cleanup deferred', { code: 'EBUSY' });
    } finally {
      warning.mockRestore();
      failure.mockRestore();
    }
    const receipt = join(f.base, '.installed-build');
    expect(readFileSync(receipt, 'utf8')).toBe('native-new');
    const work = readdirSync(state).find((name) => name.startsWith('work-'))!;
    expect(readFileSync(join(state, work, 'previous', '.installed-build'), 'utf8')).toBe(
      'native-old',
    );
    utimesSync(receipt, 1, 1);
    await initializeSystemSkills(f.home, 'native-new');
    expect(statSync(receipt).mtimeMs).toBe(1000);
    expect(readdirSync(state)).toEqual(['lock.sqlite']);
  } finally {
    f.close();
  }
});

test('failed publication restores the previous system tree', async () => {
  const f = fixture();
  const rename = fs.renameSync;
  try {
    mkdirSync(f.base, { recursive: true });
    writeFileSync(join(f.base, 'old'), 'original');
    const failure = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === f.base && String(from).endsWith('next')) throw new Error('publish failed');
      rename(from, to);
    });
    try {
      await expect(initializeSystemSkills(f.home)).rejects.toThrow('publish failed');
    } finally {
      failure.mockRestore();
    }
    expect(readFileSync(join(f.base, 'old'), 'utf8')).toBe('original');
    expect(readdirSync(join(f.home, 'skills'))).toEqual(['.system']);
  } finally {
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
