import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type AgentRuntime, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { agentContractSource, skillCatalogueSourceIds } from '@kite-ai/agent/sources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelRequest } from '@kite-ai/ai';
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
test('instruction discovery confines paths, escapes contents, and retries a failed capture', async () => {
  const f = fixture();
  const globalDirectory = join(f.root, 'user');
  mkdirSync(globalDirectory);
  mkdirSync(join(f.workspace, 'nested'));
  writeFileSync(join(f.workspace, 'nested', 'AGENTS.md'), 'a</project-instructions> & b');
  writeFileSync(join(globalDirectory, 'CLAUDE.md'), Buffer.from([255]));
  const assembly = await createWorkspaceAssembly({
    workspaceRoot: f.workspace,
    globalInstructionDirectory: globalDirectory,
    profile: f.profile,
    knownToolIds: ['shell.execute'],
    toolIds: ['files.read', 'shell.execute'],
  });
  try {
    const files = async (definitionId: string, input: Json) =>
      (await assembly.sources.capture({ ...request, definitionId, input })).filter(
        (s) => s.kind === 'project_instruction',
      );
    await expect(files('model', null)).rejects.toMatchObject({
      code: 'context_source_unavailable',
    });
    writeFileSync(join(globalDirectory, 'CLAUDE.md'), '  ');
    expect(await files('model', null)).toEqual([]);
    expect(await files('files.read', { path: '../user/anything' })).toEqual([]);
    expect(await files('shell.execute', { command: 'cd nested' })).toEqual([]);
    const model = { ...request, runId: 'one' };
    const discover = (definitionId: string, input: Json, signal = new AbortController().signal) =>
      assembly.sources.discoverInstructions!({ ...model, definitionId, input }, signal);
    expect(await files('shell.execute', { command: 'pwd', workdir: 'nested' })).toEqual([]);
    expect(await discover('shell.execute', { command: 'cd nested' })).toBeUndefined();
    expect(await discover('files.read', { path: '../user/anything' })).toBeUndefined();
    await expect(
      discover('files.read', { path: 'nested/file.txt' }, AbortSignal.abort()),
    ).rejects.toThrow();
    const selected = async () =>
      (await assembly.sources.capture(model)).filter((s) => s.kind === 'project_instruction');
    expect(await selected()).toEqual([]);
    const shell = await discover('shell.execute', { command: 'pwd', workdir: 'nested' });
    expect(shell?.sources).toHaveLength(1);
    expect(await selected()).toEqual([]);
    shell!.activate();
    expect(shell!.sources[0]?.content).toContain('a&lt;/project-instructions&gt; &amp; b');
    expect((await discover('files.read', { path: 'nested/file.txt' }))?.sources).toEqual(
      shell!.sources,
    );
    renameSync(join(f.workspace, 'nested'), join(f.workspace, 'moved'));
    expect(await selected()).toEqual([...shell!.sources]);
    expect(await files('model', null)).toEqual([]);
  } finally {
    await assembly.dispose();
    f.close();
  }
});

test('workspace contract uses the same Kite template across tool selections', async () => {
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
        expect(contract?.content).toStartWith('You are Kite.');
        expect(contract?.content).toContain('# Autonomy and persistence');
        expect(contract?.content).toContain('## Changes to system instructions');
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

test('a session keeps its entire first system across tools, turns, changed environment and restart', async () => {
  const f = fixture();
  const rootAgents = join(f.workspace, 'AGENTS.md');
  const rootClaude = join(f.workspace, 'CLAUDE.md');
  mkdirSync(join(f.workspace, 'nested'));
  writeFileSync(rootAgents, 'original AGENT rules' + 'x'.repeat(65536));
  writeFileSync(rootClaude, 'original CLAUDE rules');
  writeFileSync(join(f.workspace, 'nested/AGENTS.md'), 'nested scoped instruction');
  const requests: ModelRequest[] = [];
  const open = async (legacy = false) => {
    const store = await openSqliteStore(f.profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    let runtime: AgentRuntime;
    const assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['files.write'],
      workingEnvironment: { platform: requests.length && !legacy ? 'win32' : 'linux' },
      selectedSkills: requests.length && !legacy ? [] : undefined,
      sessionProjectInstructions: legacy
        ? async (_request, capture) =>
            (await capture()).map(({ placement: _, ...source }) => ({
              ...source,
              role: 'system' as const,
            }))
        : (request, capture, snapshotKey, instructionRun) =>
            runtime.sessionProjectInstructions(
              {
                expectedStoreId,
                snapshotKey,
                instructionRun,
                sessionId: request.sessionId,
                workspaceId: request.workspaceId,
              },
              capture,
            ),
    });
    runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile: f.profile, store }),
      extensions: assembly.extensions,
      sources: assembly.sources,
      permissions: { authorize: async () => ({ allowed: true, revision: 'owned-fixture' }) },
      model: {
        async *stream(request) {
          requests.push(structuredClone(request));
          const usage = { inputTokens: 1, outputTokens: 1 };
          if (requests.length === 1) {
            writeFileSync(rootAgents, 'changed AGENT rules');
            rmSync(rootClaude);
            yield {
              type: 'tool_call',
              id: 'new-file',
              name: 'write_file',
              arguments: JSON.stringify({ path: 'handoff.txt', content: 'written once' }),
            };
            yield { type: 'finish', reason: 'tool_calls', usage };
          } else {
            yield { type: 'finish', reason: 'stop', usage };
          }
        },
      },
    });
    return {
      store,
      async session(sessionId: string) {
        await runtime.createSession({
          expectedStoreId,
          sessionId,
          subjectId: 'owner',
          commandId: `create-${sessionId}`,
          workspaceId: 'workspace',
          title: sessionId,
        });
      },
      async run(sessionId: string, commandId: string) {
        await runtime.submitCommand({
          expectedStoreId,
          sessionId,
          commandId,
          subjectId: 'owner',
          request: { kind: 'run.start', content: 'Write or verify the handoff.' },
        });
        expect((await runtime.waitForCommand(commandId, { timeoutMs: 5000 })).status).toBe(
          'applied',
        );
      },
      async workspace() {
        await runtime.createWorkspace({
          expectedStoreId,
          id: 'workspace',
          name: 'Workspace',
          rootUri: pathToFileURL(f.workspace).href,
        });
      },
      async close() {
        await runtime.close();
        await assembly.dispose();
        await store.close();
      },
    };
  };
  try {
    const first = await open();
    try {
      await first.workspace();
      await first.session('one');
      await first.run('one', 'write');
      expect(
        (await first.store.listExecutions('one')).find((e) => e.kind === 'model')?.decisionSource,
      ).toHaveProperty('sourceBody');
      await first.run('one', 'same-session');
      const tools = (await first.store.listExecutions('one')).filter(({ kind }) => kind === 'tool');
      expect(tools.map(({ status, authorization }) => [status, authorization?.dispatched])).toEqual(
        [['succeeded', true]],
      );
    } finally {
      await first.close();
    }
    const reopened = await open();
    try {
      await reopened.run('one', 'after-restart');
      await reopened.session('two');
      await reopened.run('two', 'new-session');
    } finally {
      await reopened.close();
    }
    const projectMessages = (request: ModelRequest) =>
      request.messages.filter(({ sourceIds }) =>
        sourceIds?.some((id) => id.startsWith('project:')),
      );
    const legacy = await open(true);
    try {
      await legacy.session('legacy');
      await legacy.run('legacy', 'legacy-first');
    } finally {
      await legacy.close();
    }
    writeFileSync(rootAgents, 'AGENT rules changed since legacy run');
    const migrated = await open();
    try {
      await migrated.run('legacy', 'legacy-migrated');
    } finally {
      await migrated.close();
    }
    expect(requests).toHaveLength(7);
    const systems = requests.map((request) => request.messages.filter((m) => m.role === 'system'));
    expect(JSON.stringify(systems[0])).toContain('skills.catalogue.builtin');
    for (const messages of systems.slice(1, 4)) expect(messages).toEqual(systems[0]!);
    expect(systems[4]).not.toEqual(systems[0]!);
    expect(JSON.stringify(systems[4])).not.toContain('skills.catalogue.builtin');
    expect(systems[6]).toEqual(systems[5]!);
    for (const request of requests.slice(0, 4)) {
      const sources = projectMessages(request);
      expect(sources.map(({ role }) => role)).toEqual(['user', 'user']);
      expect(sources[1]?.content).toContain('original AGENT rules');
      expect(sources[0]?.content).toContain('original CLAUDE rules');
      expect(JSON.stringify(request.messages)).not.toContain('changed AGENT rules');
    }
    const fresh = projectMessages(requests[4]!);
    expect(fresh.map(({ role }) => role)).toEqual(['user']);
    expect(fresh[0]?.content).toContain('changed AGENT rules');
    expect(projectMessages(requests[6]!)).toEqual(projectMessages(requests[5]!));
    expect(JSON.stringify(requests)).not.toContain('nested scoped instruction');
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
    writeFileSync(
      join(skill, 'SKILL.md'),
      '---\nname: skill\ndescription: test\n---\nOriginal body. [reference](reference.md)\n',
    );
    writeFileSync(join(skill, 'reference.md'), 'Original reference.\n');
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load', 'skills.search'],
      skills: [{ id: 'guide', path: 'skill' }],
    });
    const tools = assembly.extensions.flatMap((extension) => extension.tools ?? []);
    for (const id of ['skills.load']) {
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
      ['skills.search', { query: 'guide' }],
    ] as const) {
      const tool = tools.find((tool) => tool.id === id)!;
      expect(tool.inputSchema.required ?? []).not.toContain('description');
      expect(tool.inputSchema.properties).not.toHaveProperty('description');
      expect(tool.model?.requiredParameters ?? []).not.toContain('description');
      const result = await tool.execute(input as Json, context);
      expect(result.outcome).toBe('succeeded');
      if (id === 'skills.load') {
        expect(result.content).toStartWith(
          `Skill directory: ${JSON.stringify(realpathSync(skill))}\n`,
        );
        expect(result.content).toEndWith('Original body. [reference](reference.md)\n');
      }
    }
    expect(factory).toHaveBeenCalledTimes(1);
    expect(loads).toHaveLength(1);
    expect(resources).toHaveLength(0);
    for (const input of [...loads, ...resources]) expect(input).not.toHaveProperty('description');
    expect(loads[0]).toMatchObject({ id: expect.any(String), version: expect.any(String) });

    const read = { skillId: 'guide', version: assembly.snapshotFacts.skills[0]!.version };
    const selection = { skillReads: [read, read], skillResourceIds: new Set<string>() };
    const captured = await assembly.sources.capture(request, selection);
    expect(captured.filter((entry) => entry.kind === 'skill')).toHaveLength(1);
    expect(loads).toHaveLength(2);
    await assembly.sources.capture(request, selection);
    expect(loads).toHaveLength(3);
  } finally {
    factory.mockRestore();
    await assembly?.dispose();
    f.close();
  }
});

test('loaded Skill directories include unlisted files and exclude siblings', async () => {
  const f = fixture();
  const userRoot = join(f.root, 'user');
  const path = join(userRoot, 'skills', 'guide');
  const file = join(path, 'SKILL.md');
  mkdirSync(path, { recursive: true });
  writeFileSync(file, '---\nname: guide\ndescription: Test\n---\nInstalled body.');
  writeFileSync(join(path, 'reference.md'), 'Packaged reference');
  writeFileSync(join(userRoot, 'unrelated.md'), 'Outside the Skill');
  linkSync(join(userRoot, 'unrelated.md'), join(path, 'link.md'));
  let assembly: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
  try {
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load', 'skills.search', 'files.read'],
      installedUserSkills: await discoverInstalledUserSkills(userRoot),
    });
    const tools = assembly.extensions.flatMap((extension) => extension.tools ?? []);
    const load = tools.find((tool) => tool.id === 'skills.load')!;
    const context = { signal: new AbortController().signal } as ToolContext;
    const id = 'user-skill.guide';
    const loaded = await load.execute({ id }, context);
    expect(loaded.outcome).toBe('succeeded');
    expect(loaded.content).toStartWith(`Skill directory: ${JSON.stringify(realpathSync(path))}\n`);
    expect(loaded.content).not.toContain('skill-resource:');
    expect(await assembly.skillDirectory(join(path, 'reference.md'))).toEqual({ root: path });
    expect(await assembly.skillDirectory(join(path, 'new.md'))).toEqual({ root: path });
    expect(await assembly.skillDirectory(join(userRoot, 'unrelated.md'))).toBeUndefined();
    writeFileSync(file, '---\nname: guide\ndescription: Test\n---\nUpdated body outside this Run');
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
      '---\nname: guide\ndescription: Safe summary\n---\nprivate-body-marker\n[helper](scripts/helper.sh)\n',
    );
    writeFileSync(join(skill, 'scripts/helper.sh'), 'echo harmless > must-not-run\n');
    assembly = await createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load', 'skills.search', 'files.write'],
      skills: [{ id: 'guide', path: 'skills/guide' }],
      allowedCapabilities: [],
    });
    const sources = await assembly.sources.capture(request);
    expect(JSON.stringify(sources)).not.toContain('Safe summary');
    const search = assembly.extensions
      .flatMap((ext) => ext.tools ?? [])
      .find((t) => t.id === 'skills.search')!;
    const lookup = async (query: string) =>
      JSON.parse(
        (await search.execute({ query }, { signal: AbortSignal.timeout(5000) } as ToolContext))
          .content,
      ).items;
    const original = await lookup('safe SUMMARY');
    expect(original).toMatchObject([
      { skill_id: 'guide', description: 'Safe summary', directory: realpathSync(skill) },
    ]);
    expect(original[0]).not.toHaveProperty('version');
    expect(JSON.stringify(original)).not.toContain('private-body-marker');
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
      '---\nname: guide\ndescription: Safe summary\n---\nnew-body-marker\n',
    );
    const current = await assembly.sources.capture(request);
    // An unchanged description cannot keep a replaced document in this Run's results.
    expect(await lookup('safe summary')).toEqual([]);
    expect(JSON.stringify(current)).not.toContain('new-body-marker');
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: guide\ndescription: New summary\n---\n');
    expect(await lookup('safe summary')).toEqual([]);
    expect(await lookup('new summary')).toEqual([]);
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
      agentContractSource(realpathSync(f.workspace), { platform: process.platform }),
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
      const path = join(f.workspace, id, 'shared-name');
      mkdirSync(path, { recursive: true });
      writeFileSync(
        join(path, 'SKILL.md'),
        `---\nname: shared-name\ndescription: ${id}\n---\n${id}-body\n`,
      );
    }
    const options = {
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load'],
      skills: [
        { id: 'alpha', path: 'alpha/shared-name' },
        { id: 'beta', path: 'beta/shared-name' },
      ],
    };
    for (const [selector, code] of [
      ['shared-name', 'skill_selection_ambiguous'],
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
    expect(assembly.skillConfigurations).toEqual([{ id: 'alpha', path: 'alpha/shared-name' }]);
    expect(assembly.snapshotFacts.skills.map((entry) => entry.id)).toEqual(['alpha']);
    const sources = await assembly.sources.capture(request);
    expect(sources.some((entry) => entry.id === skillCatalogueSourceIds.external)).toBe(false);
    const search = assembly.extensions
      .flatMap((ext) => ext.tools ?? [])
      .find((t) => t.id === 'skills.search')!;
    const page = await search.execute({}, { signal: AbortSignal.timeout(5000) } as ToolContext);
    expect(JSON.parse(page.content).items).toMatchObject([
      { skill_id: 'alpha', name: 'shared-name' },
    ]);
    expect(JSON.stringify(sources)).not.toContain('beta');
    await assembly.dispose();
    assembly = await createWorkspaceAssembly({ ...options, selectedSkills: [] });
    expect(assembly.snapshotFacts.skills).toEqual([]);
    expect(await assembly.sources.capture(request)).toEqual([
      agentContractSource(realpathSync(f.workspace), { platform: process.platform }),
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
      ['bad-name', 'shared'],
      ['other', 'shared'],
    ] as const) {
      mkdirSync(join(f.workspace, id, name), { recursive: true });
      writeFileSync(
        join(f.workspace, id, name, 'SKILL.md'),
        `---\nname: ${name}\ndescription: summary\n---\nprivate body`,
      );
    }
    const options: Parameters<typeof createWorkspaceAssembly>[0] = {
      workspaceRoot: f.workspace,
      profile: f.profile,
      toolIds: ['skills.load'],
      skills: [
        { id: 'guide', path: 'absent' },
        { id: 'good', path: 'good/guide' },
        { id: 'bad-name', path: 'bad-name/shared', digest: 'f'.repeat(64) },
        { id: 'other', path: 'other/shared' },
        { id: 'bad-options', path: 'good/guide', options: { x: true } },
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
      createWorkspaceAssembly({ ...options, selectedSkills: ['shared'] }),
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

test.each([
  'update',
  'remove',
] as const)('personal Skill %s leaves unrelated tools and the system prefix intact', async (change) => {
  const f = fixture();
  const kite = join(f.root, '.kite-code');
  const agents = join(f.root, '.agents');
  const shared = join(agents, 'skills', 'guide');
  const id = 'agents-skill.guide';
  const local = 'user-skill.guide';
  const open = async (selectedSkills?: string[]) =>
    createWorkspaceAssembly({
      workspaceRoot: f.workspace,
      profile: f.profile,
      selectedSkills,
      toolIds: ['skills.search', 'skills.load', 'files.read'],
      installedUserSkills: await discoverInstalledUserSkills(kite, agents),
    });
  const assemblies: Awaited<ReturnType<typeof open>>[] = [];
  try {
    for (const root of [kite, agents]) {
      const dir = join(root, 'skills', 'guide');
      mkdirSync(join(dir, 'references'), { recursive: true });
      mkdirSync(join(dir, 'scripts'));
      writeFileSync(
        join(dir, 'SKILL.md'),
        '---\nname: guide\ndescription: test\n---\n' +
          (root === kite ? 'Local marker' : 'Shared marker') +
          ' [doc](references/doc.md) [script](scripts/example.sh)',
      );
      writeFileSync(join(dir, 'references', 'doc.md'), 'reference');
      writeFileSync(join(dir, 'scripts', 'example.sh'), 'echo example');
    }
    const assembly = await open();
    assemblies.push(assembly);
    const strict = await open([id]);
    assemblies.push(strict);
    const before = await assembly.sources.capture(request);
    const tools = assembly.extensions.flatMap((ext) => ext.tools ?? []);
    const context = { signal: AbortSignal.timeout(5000) } as ToolContext;
    const load = (id: string) =>
      tools.find((t) => t.id === 'skills.load')!.execute({ id }, context);
    const search = async () =>
      JSON.parse(
        (await tools.find((t) => t.id === 'skills.search')!.execute({ query: 'guide' }, context))
          .content,
      ).items.map((row: { skill_id: string }) => row.skill_id);
    expect(await search()).toEqual([id, local]);
    expect((await load(local)).content).toContain('Local marker');
    expect((await load(id)).content).toContain('Shared marker');
    const version = assembly.snapshotFacts.skills.find((s) => s.id === id)!.version;
    expect(await assembly.skillDirectory(join(shared, 'references/doc.md'))).toEqual({
      root: shared,
    });
    expect(await assembly.skillDirectory(join(shared, 'scripts/example.sh'))).toEqual({
      root: shared,
    });
    expect(await assembly.skillDirectory(join(shared, '../outside.md'))).toBeUndefined();
    if (change === 'update')
      writeFileSync(
        join(shared, 'SKILL.md'),
        '---\nname: guide\ndescription: test\n---\nNew version',
      );
    else rmSync(join(shared, 'SKILL.md'));
    expect(await assembly.sources.capture(request)).toEqual(before);
    expect(await search()).toEqual([local]);
    expect((await load(local)).content).toContain('Local marker');
    expect(await load(id)).toMatchObject({ outcome: 'failed', content: 'skill_version_changed' });
    expect(await assembly.skillDirectory(join(shared, 'references/doc.md'))).toEqual({
      root: shared,
    });
    await expect(strict.sources.capture(request)).rejects.toMatchObject({
      code: 'skill_version_changed',
    });
    const fresh = await open();
    assemblies.push(fresh);
    expect(fresh.snapshotFacts.skills.find((s) => s.id === id)?.version).not.toBe(version);
    expect(fresh.snapshotFacts.skills.some((s) => s.id === id)).toBe(change === 'update');
  } finally {
    for (const item of assemblies) await item.dispose();
    f.close();
  }
});

test('a legacy flat snapshot pins only the original checkout, including a root with no files', async () => {
  const f = fixture();
  const checkout = join(f.root, 'checkout');
  mkdirSync(checkout);
  writeFileSync(join(checkout, 'AGENTS.md'), 'checkout instructions');
  const store = await openSqliteStore(f.profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const runtime = createRuntime({
    store,
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
  });
  const open = (workspaceRoot: string) =>
    createWorkspaceAssembly({
      workspaceRoot,
      profile: f.profile,
      toolIds: [],
      alternateInstructionRoot: workspaceRoot === checkout,
      sessionProjectInstructions: (input, capture, snapshotKey, instructionRun) =>
        runtime.sessionProjectInstructions(
          {
            expectedStoreId,
            sessionId: input.sessionId,
            workspaceId: input.workspaceId,
            snapshotKey,
            instructionRun,
          },
          capture,
        ),
    });
  const original = await open(f.workspace),
    alternate = await open(checkout);
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'workspace',
      rootUri: pathToFileURL(f.workspace).href,
      name: 'legacy',
    });
    for (const sessionId of ['empty', 'existing']) {
      await runtime.createSession({
        expectedStoreId,
        sessionId,
        commandId: 'create-' + sessionId,
        subjectId: 'owner',
        workspaceId: 'workspace',
        title: 'legacy',
      });
      const saved =
        sessionId === 'empty'
          ? []
          : [
              {
                kind: 'project_instruction',
                role: 'system' as const,
                scope: realpathSync(f.workspace),
                digest: 'legacy',
                id: 'project:workspace:AGENTS.md',
                content: 'original instructions',
              },
            ];
      const db = new Database(f.profile.databasePath);
      try {
        db.run('INSERT INTO session_project_instructions(session_id,sources_json) VALUES(?,?)', [
          sessionId,
          JSON.stringify(saved),
        ]);
      } finally {
        db.close();
      }
      const read = async (instance: typeof original) =>
        (await instance.sources.capture({ ...request, sessionId, runId: 'run' })).filter(
          (s) => s.kind === 'project_instruction',
        );
      expect(await read(original)).toEqual(saved);
      expect(await read(alternate)).toMatchObject([
        {
          role: 'system',
          scope: realpathSync(checkout),
          content: expect.stringContaining('checkout instructions'),
        },
      ]);
      expect(await read(original)).toEqual(saved);
      expect(
        await store.sessionProjectInstructions({
          expectedStoreId,
          sessionId,
          workspaceId: 'workspace',
        }),
      ).toEqual(saved);
    }
  } finally {
    await original.dispose();
    await alternate.dispose();
    await runtime.close();
    f.close();
  }
});
