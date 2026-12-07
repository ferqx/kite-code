import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkillSource } from '@kite-ai/agent/skills';
import { loadRegisteredSkillKnowledge } from '../../src/registered-skill-knowledge';

const body =
  '---\nname: qa-skill\ndescription: Test knowledge.\n---\n\nRead [reference](references/guide.md) if needed.\n';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

async function fixture(contents = body) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'kite-registered-skill-knowledge-')));
  const userSkillRoot = join(temp, 'skills');
  const directory = join(userSkillRoot, 'qa-skill');
  const document = join(directory, 'SKILL.md');
  await mkdir(directory, { recursive: true });
  await writeFile(document, contents);
  return {
    temp,
    directory,
    document,
    input: { userSkillRoot, name: 'qa-skill', approvedDocumentSha256: sha256(contents) },
    dispose: () => rm(temp, { recursive: true, force: true }),
  };
}

test('returns the same body and resource identities as the ordinary Skill loader', async () => {
  const f = await fixture();
  try {
    const source = createSkillSource({ trustedRoots: [f.directory], locations: [f.document] });
    const entry = (await source.list()).entries[0]!;
    expect(await loadRegisteredSkillKnowledge(f.input)).toEqual({
      ...(await source.load({ id: entry.id, version: entry.version, availableCapabilities: [] })),
      installedId: 'user-skill.qa-skill',
    });
  } finally {
    await f.dispose();
  }
});

test('source requirements use only capabilities already available to this run', async () => {
  const f = await fixture(
    body.replace(
      'description: Test knowledge.',
      'description: Test knowledge.\nrequired-capabilities: [shell.execute]',
    ),
  );
  try {
    await expect(loadRegisteredSkillKnowledge(f.input)).rejects.toMatchObject({
      code: 'skill_capability_missing',
    });
    await expect(
      loadRegisteredSkillKnowledge({ ...f.input, availableCapabilities: ['files.read'] }),
    ).rejects.toMatchObject({
      code: 'skill_capability_missing',
    });
    expect(
      (await loadRegisteredSkillKnowledge({ ...f.input, availableCapabilities: ['shell.execute'] }))
        .requiredCapabilities,
    ).toEqual(['shell.execute']);
  } finally {
    await f.dispose();
  }
});

test('changed bytes, including a BOM the ordinary loader would strip, are never loaded', async () => {
  const f = await fixture();
  try {
    for (const changed of ['\uFEFF' + body, body + 'after approval']) {
      await writeFile(f.document, changed);
      await expect(loadRegisteredSkillKnowledge(f.input)).rejects.toMatchObject({
        code: 'skill_version_changed',
      });
    }
  } finally {
    await f.dispose();
  }
});

test('registered Skill text can link outside its directory without declaring a resource', async () => {
  const contents = `${body}\nSee [repository rules](../../../AGENTS.md).\n`;
  const f = await fixture(contents);
  try {
    expect(await loadRegisteredSkillKnowledge(f.input)).toMatchObject({
      body: contents,
      resources: [{ path: 'references/guide.md' }],
    });
  } finally {
    await f.dispose();
  }
});

test('invalid names, over-limit files and cancellation fail closed without removing the installed skill', async () => {
  const f = await fixture();
  try {
    await expect(
      loadRegisteredSkillKnowledge({ ...f.input, name: '../qa-skill' }),
    ).rejects.toMatchObject({
      code: 'invalid_skill_configuration',
    });
    const cancellation = new AbortController();
    cancellation.abort(Error('cancelled_before_inline'));
    await expect(
      loadRegisteredSkillKnowledge({ ...f.input, signal: cancellation.signal }),
    ).rejects.toThrow('cancelled_before_inline');
    await truncate(f.document, 1024 * 1024 + 1);
    await expect(loadRegisteredSkillKnowledge(f.input)).rejects.toMatchObject({
      code: 'skill_text_limit',
    });
  } finally {
    await f.dispose();
  }
});

test.skipIf(process.platform === 'win32')(
  'links cannot stand in for the installed SKILL.md',
  async () => {
    const f = await fixture();
    try {
      const other = join(f.temp, 'other.md');
      await writeFile(other, body);
      await rm(f.document);
      await symlink(other, f.document);
      await expect(loadRegisteredSkillKnowledge(f.input)).rejects.toMatchObject({
        code: 'skill_path_denied',
      });
      await rm(f.document);
      await link(other, f.document);
      await expect(loadRegisteredSkillKnowledge(f.input)).rejects.toMatchObject({
        code: 'skill_path_denied',
      });
    } finally {
      await f.dispose();
    }
  },
);
