import { expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareWorkspaceLocalSkill } from '../../src/skill-marketplace';

const body = '---\nname: qa-skill\ndescription: Test data.\n---\n\nPrivate fixture.\n';
async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), 'kite-workspace-local-skill-'));
  const root = await realpath(temp);
  const workspaceRoot = join(root, 'work');
  const selected = join(workspaceRoot, 'skills', 'qa-skill');
  await mkdir(join(selected, 'references'), { recursive: true });
  await writeFile(join(selected, 'SKILL.md'), body);
  await writeFile(join(selected, 'references', 'sample.md'), 'related notes');
  return {
    root,
    workspaceRoot,
    selected,
    query: { workspaceRoot, relativeDirectory: 'skills/qa-skill' },
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

test('prepares one exact workspace directory read-only; validates and freezes exact UTF-8 bytes', async () => {
  const f = await fixture();
  try {
    const observed = new Set<string>();
    const p = await prepareWorkspaceLocalSkill(f.query, {
      checkCurrent() {},
      async protectRead(absolute) {
        observed.add(absolute);
      },
    });
    expect(p).toMatchObject({
      name: 'qa-skill',
      description: 'Test data.',
      directory: 'skills/qa-skill',
    });
    expect(p.files).toHaveLength(2);
    expect(p.files.find((file) => file.path === 'SKILL.md')?.contents).toBe(body);
    expect(observed).toContain(join(f.selected, 'references', 'sample.md'));
    expect(observed).toContain(join(f.selected, 'SKILL.md'));
    expect(Object.isFrozen(p)).toBe(true);
    expect(p.files.every(Object.isFrozen)).toBe(true);
    await writeFile(join(f.selected, 'SKILL.md'), 'later unapproved edit');
    expect(p.files.find((file) => file.path === 'SKILL.md')?.contents).toBe(body);
  } finally {
    await f.dispose();
  }
});

test.each([
  '../qa-skill',
  '/tmp/qa-skill',
  'skills//qa-skill',
  'C:\\test\\qa-skill',
  'skills/.git/qa-skill',
])('rejects foreign directory selector %s before reading', async (relativeDirectory) => {
  const f = await fixture();
  try {
    let checked = 0;
    await expect(
      prepareWorkspaceLocalSkill(
        { workspaceRoot: f.workspaceRoot, relativeDirectory },
        {
          checkCurrent() {
            checked++;
          },
          protectRead() {
            checked++;
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'invalid_skill_marketplace_selection' });
    expect(checked).toBe(0);
  } finally {
    await f.dispose();
  }
});

test('a denied descendant or invalidated owner prevents source inspection from returning approval bytes', async () => {
  const f = await fixture();
  try {
    await expect(
      prepareWorkspaceLocalSkill(f.query, {
        checkCurrent() {},
        protectRead(path) {
          if (path.endsWith('sample.md')) throw Error('protected_source');
        },
      }),
    ).rejects.toThrow('protected_source');
    let active = true;
    await expect(
      prepareWorkspaceLocalSkill(f.query, {
        checkCurrent() {
          if (!active) throw Error('stale_workspace');
        },
        async protectRead(path) {
          if (path.endsWith('sample.md')) {
            await Promise.resolve();
            active = false;
          }
        },
      }),
    ).rejects.toThrow('stale_workspace');
  } finally {
    await f.dispose();
  }
});

test('the Skill declaration must identify the matching directory name', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.selected, 'SKILL.md'), body.replace('qa-skill', 'another'));
    await expect(
      prepareWorkspaceLocalSkill(f.query, {
        checkCurrent() {},
        protectRead() {},
      }),
    ).rejects.toMatchObject({ code: 'skill_marketplace_invalid_snapshot' });
  } finally {
    await f.dispose();
  }
});

test.skipIf(process.platform === 'win32')(
  'links cannot stand in for a selected directory or a regular resource',
  async () => {
    const f = await fixture();
    try {
      await symlink(f.selected, join(f.workspaceRoot, 'linked'), 'dir');
      await expect(
        prepareWorkspaceLocalSkill(
          { workspaceRoot: f.workspaceRoot, relativeDirectory: 'linked' },
          {
            checkCurrent() {},
            protectRead() {},
          },
        ),
      ).rejects.toMatchObject({ code: 'skill_marketplace_unsafe_directory' });
      await link(join(f.selected, 'SKILL.md'), join(f.selected, 'other.md'));
      await expect(
        prepareWorkspaceLocalSkill(f.query, {
          checkCurrent() {},
          protectRead() {},
        }),
      ).rejects.toMatchObject({ code: 'skill_marketplace_invalid_snapshot' });
      expect(await readFile(join(f.selected, 'SKILL.md'), 'utf8')).toBe(body);
    } finally {
      await f.dispose();
    }
  },
);
