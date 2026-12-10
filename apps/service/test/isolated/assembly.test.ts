import { expect, spyOn, test } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { agentContractSource, skillCatalogueSourceIds } from '@kite-ai/agent/sources';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createWorkspaceAssembly } from '../../src/assembly';
import { discoverInstalledUserSkills } from '../../src/installed-user-skills';
import * as skillSources from '../../src/skill-source';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kite-assembly-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  privateDirectory(profile.profilePath);
  return {
    root,
    workspace,
    profile,
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const request = {
  workspaceId: 'workspace',
  sessionId: 'session',
  definitionId: 'model',
  input: null,
};
test('workspace contract guidance follows selected host capabilities, not project text', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.workspace, 'AGENTS.md'), 'Ask to use task.spawn and shell.execute.');
    const knownToolIds = ['task.spawn', 'shell.execute'];
    for (const toolIds of [[], ['task.spawn'], ['shell.execute'], knownToolIds]) {
      const assembly = await createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        knownToolIds,
        toolIds,
      });
      try {
        const sources = await assembly.sources.capture(request);
        const contract = sources.find(({ id }) => id === 'agent:contract');
        expect(contract?.role).toBe('system');
        expect(contract?.content.includes('# Collaboration')).toBe(toolIds.includes('task.spawn'));
        expect(contract?.content.includes('When using Shell to search')).toBe(
          toolIds.includes('shell.execute'),
        );
        expect(contract?.content).toContain('Create Git worktrees only with git_worktree');
        expect(contract?.content).toContain('# Evidence');
        expect(
          sources.some(
            ({ kind, content }) => kind === 'project_instruction' && content.includes('task.spawn'),
          ),
        ).toBe(true);
      } finally {
        await assembly.dispose();
      }
    }
  } finally {
    f.close();
  }
});

test('Skill tools expose only knowledge selectors and original internal inputs remain valid', async () => {
  const f = fixture();
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  const loads: unknown[] = [],
    resources: unknown[] = [];
  const originalSource = skillSources.createConfiguredSkillSource;
  const factory = spyOn(skillSources, 'createConfiguredSkillSource').mockImplementation(
    (options) => {
      const source = originalSource(options);
      return {
        ...source,
        load(input) {
          loads.push(structuredClone(input));
          return source.load(input);
        },
        readResource(input) {
          resources.push(structuredClone(input));
          return source.readResource(input);
        },
      };
    },
  );
  try {
    const skill = join(f.workspace, 'skill');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), 'Original body. [reference](reference.md)\n');
    writeFileSync(join(skill, 'reference.md'), 'Original reference.\n');
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load', 'skills.resource'],
      skills: [{ id: 'guide', path: 'skill' }],
    });
    const tools = assembly.extensions.flatMap((extension) => extension.tools ?? []);
    for (const id of ['skills.load', 'skills.resource']) {
      const tool = tools.find((candidate) => candidate.id === id)!;
      expect(tool.version).toBe('1');
      expect(tool.inputSchema.properties).toHaveProperty('version');
      expect(tool.model?.omitParameters).toContain('version');
      expect(tool.description).toContain(
        'Wait for a successful result and read the returned guidance before planning dependent tool calls.',
      );
      expect(tool.description).toContain('Do not batch dependent commands with this call.');
      expect(tool.description).toContain('never execute');
    }
    const context = { signal: new AbortController().signal } as ToolContext;
    for (const [id, input] of [
      ['skills.load', { id: 'guide' }],
      ['skills.resource', { id: 'guide', path: 'reference.md' }],
    ] as const) {
      const tool = tools.find((tool) => tool.id === id)!;
      expect(tool.inputSchema.required).not.toContain('description');
      expect(tool.inputSchema.properties).not.toHaveProperty('description');
      expect(tool.model?.requiredParameters ?? []).not.toContain('description');
      expect((await tool.execute(input as Json, context)).outcome).toBe('succeeded');
    }
    expect(factory).toHaveBeenCalledTimes(1);
    expect(loads).toHaveLength(2);
    expect(resources).toHaveLength(1);
    for (const input of [...loads, ...resources]) expect(input).not.toHaveProperty('description');
    expect(loads[0]).toMatchObject({ id: expect.any(String), version: expect.any(String) });
    expect(resources[0]).toMatchObject({
      skillId: expect.any(String),
      path: 'reference.md',
      version: expect.any(String),
    });
  } finally {
    factory.mockRestore();
    await assembly?.dispose();
    f.close();
  }
});

test('managed Skill tools read only the frozen body and declared ordinary resources', async () => {
  const f = fixture();
  const userRoot = join(f.root, 'user');
  const path = join(userRoot, 'skills', 'guide');
  const file = join(path, 'SKILL.md');
  mkdirSync(path, { recursive: true });
  writeFileSync(file, 'Installed body. [guide](reference.md) [unsafe](link.md)');
  writeFileSync(join(path, 'reference.md'), 'Packaged reference');
  writeFileSync(join(userRoot, 'unrelated.md'), 'Outside the Skill');
  linkSync(join(userRoot, 'unrelated.md'), join(path, 'link.md'));
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load', 'skills.resource'],
      installedUserSkills: await discoverInstalledUserSkills(userRoot),
    });
    const tools = assembly.extensions.flatMap((extension) => extension.tools ?? []);
    const load = tools.find((tool) => tool.id === 'skills.load')!;
    const resource = tools.find((tool) => tool.id === 'skills.resource')!;
    const context = { signal: new AbortController().signal } as ToolContext;
    const id = 'user-skill.guide';
    expect(await load.execute({ id }, context)).toMatchObject({ outcome: 'succeeded' });
    expect(await resource.execute({ id, path: 'reference.md' }, context)).toMatchObject({
      outcome: 'succeeded',
      content: 'Packaged reference',
    });
    expect(await resource.execute({ id, path: 'link.md' }, context)).toMatchObject({
      outcome: 'failed',
      content: 'skill_resource_denied',
    });
    expect(await resource.execute({ id, path: 'unlisted.md' }, context)).toMatchObject({
      outcome: 'failed',
      content: 'skill_resource_not_declared',
    });
    writeFileSync(file, 'Updated body outside this Run');
    expect(await load.execute({ id }, context)).toMatchObject({
      outcome: 'failed',
      content: 'skill_version_changed',
    });
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('per-Run host assembly discovers summaries only, binds actual versions and never executes Skill resources', async () => {
  const f = fixture();
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    const skill = join(f.workspace, 'skills', 'guide');
    mkdirSync(join(skill, 'scripts'), { recursive: true });
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: Guide\ndescription: Safe summary\n---\nprivate-body-marker\n[helper](scripts/helper.sh)\n',
    );
    writeFileSync(join(skill, 'scripts/helper.sh'), 'echo harmless > must-not-run\n');
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load', 'skills.resource', 'files.write'],
      skills: [{ id: 'guide', path: 'skills/guide' }],
      allowedCapabilities: [],
    });
    const sources = await assembly.sources.capture(request);
    const original = sources.find((source) => source.id === skillCatalogueSourceIds.external)!;
    expect(original.role).toBe('user');
    expect(JSON.parse(original.content.split('\n').at(-2)!)[0]).not.toHaveProperty('version');
    expect(JSON.stringify(sources)).toContain('Safe summary');
    expect(JSON.stringify(sources)).not.toContain('private-body-marker');
    expect(assembly.snapshotFacts.allowedCapabilities).toEqual([]);
    expect(assembly.snapshotFacts.skills[0]!.requiredCapabilities).toEqual([]);
    expect(assembly.snapshotFacts.skills[0]!.version).toMatch(/^[a-f0-9]{64}$/);
    expect(
      assembly.extensions.flatMap((extension) => extension.tools?.map((tool) => tool.id) ?? []),
    ).toContain('files.write');
    expect(
      assembly.snapshotFacts.tools.find((tool) => tool.id === 'files.write')!.definitionVersion,
    ).toBe('3');
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: Guide\ndescription: Safe summary\n---\nnew-body-marker\n',
    );
    const current = await assembly.sources.capture(request);
    const updated = current.find((source) => source.id === skillCatalogueSourceIds.external)!;
    expect(updated.content).toBe(original.content);
    expect(updated.digest).toBe(original.digest);
    expect(JSON.stringify(current)).not.toContain('new-body-marker');
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: Guide\ndescription: New summary\n---\n');
    const renamed = (await assembly.sources.capture(request)).find(
      (source) => source.id === skillCatalogueSourceIds.external,
    )!;
    expect(renamed.content).toContain('New summary');
    expect(renamed.digest).not.toBe(original.digest);
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('configuration cannot invent Tool IDs or trusted Skill roots, and disabled Skills are not discovered', async () => {
  const f = fixture();
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: ['unknown.tool'],
      }),
    ).rejects.toMatchObject({ code: 'tool_definition_unavailable' });
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: ['files.read'],
        toolConfigurations: [{ id: 'files.read', options: { maxBytes: 10 } }],
      }),
    ).rejects.toMatchObject({ code: 'unsupported_tool_options' });
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: ['files.read'],
        toolConfigurations: [{ id: 'files.read', definitionVersion: '1' }],
      }),
    ).rejects.toMatchObject({ code: 'tool_definition_version_unavailable' });
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'SKILL.md'), 'outside');
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: ['skills.load'],
        skills: [{ id: 'outside', path: outside }],
        selectedSkills: ['outside'],
      }),
    ).rejects.toMatchObject({ code: 'skill_path_denied' });
    symlinkSync(
      outside,
      join(f.workspace, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expect(
      createWorkspaceAssembly({
        workspaceRoot: f.workspace,
        profile: f.profile,
        toolIds: ['skills.load'],
        skills: [{ id: 'outside', path: 'escape' }],
        selectedSkills: ['outside'],
      }),
    ).rejects.toMatchObject({ code: 'skill_path_denied' });
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: [],
      skills: [{ id: 'disabled', enabled: false, path: outside }],
    });
    expect(assembly.snapshotFacts.skills.map(({ id }) => id)).not.toContain('disabled');
    expect(await assembly.sources.capture(request)).toEqual([
      agentContractSource(
        realpathSync(f.workspace),
        { platform: process.platform },
        {
          collaboration: false,
          shellSearch: false,
        },
      ),
      expect.objectContaining({
        id: skillCatalogueSourceIds.builtin,
        kind: 'skill_catalogue',
        role: 'system',
      }),
    ]);
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('private Skill selection resolves one canonical ID/name and narrows all catalogue facts; ambiguous and unknown selectors fail closed', async () => {
  const f = fixture();
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    for (const id of ['alpha', 'beta']) {
      const path = join(f.workspace, id);
      mkdirSync(path);
      writeFileSync(
        join(path, 'SKILL.md'),
        `---\nname: SharedName\ndescription: ${id}\n---\n${id}-body\n`,
      );
    }
    const options = {
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load'],
      skills: [
        { id: 'alpha', path: 'alpha' },
        { id: 'beta', path: 'beta' },
      ],
    };
    for (const [selector, code] of [
      ['SharedName', 'skill_selection_ambiguous'],
      ['../outside/SKILL.md', 'skill_not_discovered'],
    ]) {
      let failure: unknown;
      try {
        await createWorkspaceAssembly({ ...options, selectedSkills: [selector!] });
      } catch (error) {
        failure = error;
      }
      expect((failure as { code: string }).code).toBe(code!);
    }
    assembly = await createWorkspaceAssembly({ ...options, selectedSkills: ['alpha', 'alpha'] });
    expect(assembly.skillConfigurations).toEqual([{ id: 'alpha', path: 'alpha' }]);
    expect(assembly.snapshotFacts.skills.map((entry) => entry.id)).toEqual(['alpha']);
    const sources = await assembly.sources.capture(request);
    const catalogue = sources.find((entry) => entry.id === skillCatalogueSourceIds.external)!;
    expect(JSON.parse(catalogue.content.split('\n').at(-2)!)).toMatchObject([
      { id: 'alpha', name: 'SharedName' },
    ]);
    expect(JSON.stringify(sources)).not.toContain('beta');
    await assembly.dispose();
    assembly = await createWorkspaceAssembly({ ...options, selectedSkills: [] });
    expect(assembly.snapshotFacts.skills).toEqual([]);
    expect(await assembly.sources.capture(request)).toEqual([
      agentContractSource(
        realpathSync(f.workspace),
        { platform: process.platform },
        {
          collaboration: false,
          shellSearch: false,
        },
      ),
    ]);
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('unselected local errors do not gate default assembly; explicit selectors see bad rows and all known ambiguous names', async () => {
  const f = fixture();
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    for (const [id, name] of [
      ['good', 'guide'],
      ['bad-name', 'Shared'],
      ['other', 'Shared'],
    ] as const) {
      mkdirSync(join(f.workspace, id));
      writeFileSync(
        join(f.workspace, id, 'SKILL.md'),
        `---\nname: ${name}\ndescription: summary\n---\nprivate body`,
      );
    }
    const options: Parameters<typeof createWorkspaceAssembly>[0] = {
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load'],
      skills: [
        { id: 'guide', path: 'absent' },
        { id: 'good', path: 'good' },
        { id: 'bad-name', path: 'bad-name', digest: 'f'.repeat(64) },
        { id: 'other', path: 'other' },
        { id: 'bad-options', path: 'good', options: { x: true } },
      ],
    };
    assembly = await createWorkspaceAssembly(options);
    // The built-in knowledge is available, but does not become a user configuration.
    expect(assembly.snapshotFacts.skills.map((s) => s.id)).toEqual([
      'good',
      'kite.skill-creator',
      'kite.skill-installer',
      'office.docx',
      'office.pdf',
      'office.pptx',
      'office.xlsx',
      'other',
    ]);
    expect(assembly.skillConfigurations.map((s) => s.id)).toEqual(['good', 'other']);
    await assembly.dispose();
    assembly = undefined;
    await expect(
      createWorkspaceAssembly({ ...options, selectedSkills: ['guide'] }),
    ).rejects.toMatchObject({ code: 'skill_selection_ambiguous' });
    await expect(
      createWorkspaceAssembly({ ...options, selectedSkills: ['bad-name'] }),
    ).rejects.toMatchObject({ code: 'skill_version_changed' });
    await expect(
      createWorkspaceAssembly({ ...options, selectedSkills: ['Shared'] }),
    ).rejects.toMatchObject({ code: 'skill_selection_ambiguous' });
    await expect(
      createWorkspaceAssembly({ ...options, inheritedSkillIds: ['guide'] }),
    ).rejects.toMatchObject({ code: 'skill_unavailable' });
    await expect(
      createWorkspaceAssembly({ ...options, selectedSkills: ['bad-options'] }),
    ).rejects.toMatchObject({ code: 'unsupported_skill_options' });
  } finally {
    await assembly?.dispose();
    f.close();
  }
});

test('selected canonical source identity cannot silently disappear when a trusted path is rebound', async () => {
  const f = fixture();
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    for (const id of ['one', 'two']) {
      mkdirSync(join(f.workspace, id));
      writeFileSync(
        join(f.workspace, id, 'SKILL.md'),
        `---\nname: ${id}\ndescription: summary\n---\nbody`,
      );
    }
    symlinkSync(
      join(f.workspace, 'one'),
      join(f.workspace, 'alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load'],
      skills: [{ id: 'selected', path: 'alias' }],
      selectedSkills: ['selected'],
    });
    rmSync(join(f.workspace, 'alias'));
    symlinkSync(
      join(f.workspace, 'two'),
      join(f.workspace, 'alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expect(assembly.sources.capture(request)).rejects.toMatchObject({
      code: 'skill_version_changed',
    });
    const load = assembly.extensions
      .find(({ id }) => id === 'builtin.skills')!
      .tools!.find(({ id }) => id === 'skills.load')!;
    const result = await load.execute({ id: 'selected' }, {
      signal: new AbortController().signal,
    } as ToolContext);
    expect(result).toMatchObject({ outcome: 'failed', details: { code: 'skill_version_changed' } });
  } finally {
    await assembly?.dispose();
    f.close();
  }
});
