import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { skillKnowledgeSourceId } from '@kite-ai/agent/sources';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createWorkspaceAssembly } from '../../src/assembly';
import { readSkillSelection } from '../../src/child-configuration';
import { controlSettings } from '../../src/control-settings';
import { inheritEnabledPluginSkills } from '../../src/installed-user-skills';
import { createConfiguredSkillSource } from '../../src/skill-source';

test('an installed plugin exposes its declared shared files from the original verified package', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-shared-plugin-skill-')));
  const profilePath = join(root, 'profile');
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(profilePath);
  mkdirSync(workspaceRoot);
  const shared = '../../references/pre-flight.md';
  const linked = '../../references/second.md';
  const outside = '../../../outside.md';
  const absent = '../../references/absent.md';
  const body = `---\nname: guide\ndescription: A reading guide.\n---\nRead \`${shared}\`. [Second](${linked}) [Missing](${absent}) [Outside](${outside})\n`;
  const store = createAgentPluginStore(profilePath);
  try {
    const installed = store.install(
      {
        source: 'https://github.com/example/shared-guide',
        revision: 'a'.repeat(40),
        marketplace: { entryId: 'codex:shared-guide', options: {} },
        files: new Map([
          [
            'plugin.json',
            Buffer.from(
              JSON.stringify({
                $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
                name: 'shared-guide',
              }),
            ),
          ],
          ['skills/guide/SKILL.md', Buffer.from(body)],
          ['references/pre-flight.md', Buffer.from('Shared first step.')],
          ['references/second.md', Buffer.from('Shared second step.')],
          ['references/unlisted.md', Buffer.from('No reference in the guide.')],
        ]),
      },
      'w',
    );
    const binding = store.skills('w')[0]!;
    const { id } = binding;
    const controls = controlSettings(() => ({ value: {}, resources: {} }));
    const skillRefusal = (target: string) =>
      controls.refusal(target, () => store.skills('w').some((skill) => skill.id === target));
    const assembly = await createWorkspaceAssembly({
      workspaceRoot,
      profile: { profilePath } as Parameters<typeof createConfiguredSkillSource>[0]['profile'],
      toolIds: ['skills.load', 'skills.search'],
      skillRefusal,
      installedUserSkills: [binding],
      selectedSkills: [id],
    });
    let current: Awaited<ReturnType<typeof createWorkspaceAssembly>> | undefined;
    try {
      const tools = assembly.extensions.flatMap((extension) => extension.tools ?? []);
      const load = tools.find((tool) => tool.id === 'skills.load')!;
      const context = { signal: new AbortController().signal } as ToolContext;
      const loaded = await load.execute({ id }, context);
      expect(loaded).toMatchObject({
        outcome: 'succeeded',
        details: {
          resources: [],
        },
      });
      expect(loaded.content).toStartWith(`Skill directory: ${JSON.stringify(binding.path)}\n`);
      expect(loaded.content).toEndWith(body);
      const read = async (path: string) => {
        try {
          const target = resolve(binding.path, path);
          const scope = await assembly.skillDirectory(target);
          if (!scope) return { outcome: 'failed', content: 'skill_resource_denied' };
          const bytes = readFileSync(target);
          if (scope.digest && scope.digest !== createHash('sha256').update(bytes).digest('hex'))
            return { outcome: 'failed', content: 'skill_resource_changed' };
          return { outcome: 'succeeded', content: bytes.toString() };
        } catch (error) {
          return { outcome: 'failed', content: (error as { code: string }).code };
        }
      };
      const sharedRead = await read(shared);
      expect(sharedRead).toMatchObject({ outcome: 'succeeded', content: 'Shared first step.' });
      expect(await read(linked)).toMatchObject({
        outcome: 'succeeded',
        content: 'Shared second step.',
      });
      const loadedDetails = loaded.details as { version: string; catalogueDigest: string };
      current = await createWorkspaceAssembly({
        workspaceRoot,
        profile: { profilePath } as Parameters<typeof createConfiguredSkillSource>[0]['profile'],
        toolIds: ['skills.load', 'files.read'],
        skillRefusal,
        installedUserSkills: [binding],
        selectedSkills: [id],
      });
      const currentLoad = current.extensions
        .flatMap(({ tools }) => tools ?? [])
        .find(({ id }) => id === 'skills.load')!;
      const currentBody = await currentLoad.execute({ id }, context);
      const path = resolve(binding.path, shared);
      expect(currentBody.content).not.toContain('skill-resource:');
      expect(currentBody.content).not.toContain('read_skill_resource');
      expect(await current.skillDirectory(path)).toMatchObject({
        root: binding.pluginResourceSnapshot!.root,
      });
      expect(await current.skillDirectory(resolve(binding.path, outside))).toBeUndefined();
      const toggle = (enabled: boolean) =>
        store.prepareMarketplaceWithdrawal(
          store.stageComponentToggle(installed.id, installed.revision, 'skill', 'guide', enabled)!,
        )();
      toggle(false);
      expect(store.skills('w')).toEqual([]);
      expect(store.skills('w', 'catalogue')).toEqual([binding]);
      expect(await load.execute({ id }, context)).toMatchObject({
        outcome: 'failed',
        content: 'skill_disabled',
      });
      expect(await read(shared)).toMatchObject({ outcome: 'failed', content: 'skill_disabled' });
      await expect(current.skillDirectory(path)).rejects.toMatchObject({ code: 'skill_disabled' });
      const retained = await assembly.sources.capture(
        {
          sessionId: 's',
          workspaceId: 'w',
          definitionId: 'runtime.workspace_context',
          input: null,
        },
        { skillResourceIds: new Set(), skillReads: [{ skillId: id, ...loadedDetails }] },
      );
      expect(retained.some((source) => source.kind === 'skill')).toBe(false);
      expect(
        retained.some((source) => source.kind === 'skill_catalogue' && source.content.includes(id)),
      ).toBe(false);
      toggle(true);
      expect(await current.skillDirectory(path)).toMatchObject({
        root: binding.pluginResourceSnapshot!.root,
      });
      const knowledge = await assembly.sources.capture(
        {
          sessionId: 's',
          workspaceId: 'w',
          definitionId: 'runtime.workspace_context',
          input: null,
        },
        {
          skillReads: [{ skillId: id, ...loadedDetails }],
          skillResourceIds: new Set([skillKnowledgeSourceId(id, shared)]),
        },
      );
      expect(
        knowledge.find(({ id: sourceId }) => sourceId === skillKnowledgeSourceId(id))?.content,
      ).toBe(loaded.content);
      expect(knowledge.some(({ kind }) => kind === 'skill_resource')).toBe(false);
      expect(
        store.recoverSkills([{ id, path: binding.pluginSnapshotPath!, digest: binding.digest! }])[0]
          ?.pluginResourceSnapshot,
      ).toEqual(binding.pluginResourceSnapshot);
      expect(await read('../../references/unlisted.md')).toMatchObject({
        outcome: 'succeeded',
        content: 'No reference in the guide.',
      });
      expect(await read(absent)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_missing',
      });
      expect(await read(outside)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_denied',
      });
      expect(await read('../../.kite-plugin/marketplace.json')).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_denied',
      });
      const snapshot = binding.pluginResourceSnapshot!;
      const manifest = readFileSync(snapshot.manifestPath);
      // JSON whitespace preserves the file list and digest; only the byte budget should reject it.
      appendFileSync(snapshot.manifestPath, Buffer.alloc(16 * 1024 * 1024 - manifest.length, 0x20));
      expect(await read(shared)).toMatchObject({
        outcome: 'succeeded',
        content: 'Shared first step.',
      });
      appendFileSync(snapshot.manifestPath, ' ');
      expect(await load.execute({ id }, context)).toMatchObject({
        outcome: 'succeeded',
        content: loaded.content,
        details: { resources: [] },
      });
      expect(await read(shared)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_snapshot_unavailable',
      });
      writeFileSync(snapshot.manifestPath, manifest);
      expect(await read(shared)).toMatchObject({
        outcome: 'succeeded',
        content: 'Shared first step.',
      });
      const target = join(snapshot.root, 'references', 'pre-flight.md');
      writeFileSync(target, 'Modified after installation.');
      expect((await current.skillDirectory(path))?.digest).not.toBe(
        createHash('sha256').update(readFileSync(path)).digest('hex'),
      );
      expect(await read(shared)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_changed',
      });
      unlinkSync(target);
      expect(await read(shared)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_missing',
      });
      linkSync(join(snapshot.root, 'references', 'second.md'), target);
      expect(await read(shared)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_denied',
      });
      unlinkSync(snapshot.manifestPath);
      expect(await load.execute({ id }, context)).toMatchObject({
        outcome: 'succeeded',
        content: loaded.content,
      });
      expect(await read(shared)).toMatchObject({
        outcome: 'failed',
        content: 'skill_resource_snapshot_unavailable',
      });
    } finally {
      await current?.dispose();
      await assembly.dispose();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a sealed Run resolves the old market Skill and knowledge identity after relocating its profile', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-portable-market-skill-')));
  const initial = join(root, 'profile-a');
  const relocated = join(root, 'profile-b');
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(initial);
  mkdirSync(workspaceRoot);
  const source = 'https://github.com/example/docs';
  const marketplace = { entryId: 'codex:docs', options: {} };
  const ref = 'stable';
  const revision = '1'.repeat(40);
  const newer = '2'.repeat(40);
  const updateWithSameBody = '3'.repeat(40);
  const oldText =
    '---\nname: guide\ndescription: Original instructions.\n---\n\nOriginal. [Auxiliary](data.md)\n';
  const newText = oldText.replaceAll('Original', 'Replaced');
  const files = (body: string) =>
    new Map([
      [
        'plugin.json',
        Buffer.from(
          JSON.stringify({
            $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
            name: 'docs',
          }),
        ),
      ],
      ['skills/guide/SKILL.md', Buffer.from(body)],
      ['skills/guide/data.md', Buffer.from('Original auxiliary knowledge')],
    ]);
  const options = (profilePath: string) => ({
    workspaceRoot,
    profile: { profilePath } as Parameters<typeof createConfiguredSkillSource>[0]['profile'],
    toolIds: ['skills.load', 'skills.search'],
  });
  const request = {
    sessionId: 'original-session',
    workspaceId: 'w',
    definitionId: 'runtime.workspace_context',
    input: null,
  };
  try {
    const store = createAgentPluginStore(initial);
    const installed = store.install(
      { source, revision, ref, marketplace, files: files(oldText) },
      'w',
    );
    const binding = store.skills('w')[0]!;
    const available = createConfiguredSkillSource({
      ...options(initial),
      installedUserSkills: [binding],
    });
    const original = await createWorkspaceAssembly({
      ...options(initial),
      installedUserSkills: [binding],
      selectedSkills: [binding.id],
    });
    try {
      expect((await available.list()).states.find(({ id }) => id === binding.id)).toMatchObject({
        source: { scope: 'user', origin: 'configured' },
        state: 'available',
      });
      const sealed = readSkillSelection({
        snapshot: {
          skillSelection: { requested: [binding.id], resolvedIds: [binding.id] },
          configuration: { skills: original.skillConfigurations },
        },
      });
      const saved = sealed.sealedPlugins![0]!;
      expect(saved.path).toContain(`/${installed.id}/${revision}/`);
      expect(isAbsolute(saved.path)).toBe(false);
      expect(saved.path).not.toContain(initial);
      const entry = (await available.list()).entries.find(
        (entry) => available.configuredId(entry) === saved.id,
      )!;
      const select = {
        skillReads: [
          {
            skillId: saved.id,
            version: entry.version,
            catalogueDigest: createHash('sha256').update(entry.id).digest('hex'),
          },
        ],
        skillResourceIds: new Set<string>(),
      };
      const originalKnowledge = (await original.sources.capture(request, select)).filter(
        ({ kind }) => kind === 'skill' || kind === 'skill_catalogue',
      );
      expect(originalKnowledge).toHaveLength(1);
      const originalBody = originalKnowledge[0]!.content;
      expect(originalBody).toStartWith(`Skill directory: ${JSON.stringify(binding.path)}\n`);
      expect(originalBody).toEndWith(oldText);

      const legacy = { ...saved, path: binding.path };
      expect(() => store.recoverSkills([legacy])).toThrow('plugin_skill_snapshot_unavailable');
      expect(inheritEnabledPluginSkills(store.skills('w'), [saved])).toEqual([binding]);
      store.update(
        {
          source,
          revision: updateWithSameBody,
          ref,
          marketplace,
          files: new Map([...files(oldText), ['skills/guide/data.md', Buffer.from('New data')]]),
        },
        installed.id,
        revision,
      );
      expect(store.skills('w')[0]?.digest).toBe(saved.digest);
      expect(inheritEnabledPluginSkills(store.skills('w'), [saved])).toEqual([]);
      expect(inheritEnabledPluginSkills(store.skills('w'), [legacy])).toEqual([]);
      store.update(
        { source, revision: newer, ref, marketplace, files: files(newText) },
        installed.id,
        updateWithSameBody,
      );
      await original.dispose();
      await available.dispose();
      renameSync(initial, relocated);

      const moved = createAgentPluginStore(relocated);
      expect(moved.skills('w')[0]?.digest).not.toBe(entry.version);
      expect(() => moved.recoverSkills([legacy])).toThrow('plugin_skill_snapshot_unavailable');
      const installedUserSkills = moved.recoverSkills([saved]);
      expect(installedUserSkills[0]?.path).not.toBe(binding.path);
      const restored = await createWorkspaceAssembly({
        ...options(relocated),
        installedUserSkills,
        inheritedSkillIds: sealed.resolvedIds,
        inheritedInstalledSkills: sealed.installed,
        selectedSkills: sealed.requested ?? undefined,
      });
      try {
        expect(restored.skillConfigurations).toEqual(original.skillConfigurations);
        expect(restored.snapshotFacts.skills).toEqual(original.snapshotFacts.skills);
        const knowledge = (await restored.sources.capture(request, select)).filter(
          ({ kind }) => kind === 'skill' || kind === 'skill_catalogue',
        );
        const restoredDirectory = installedUserSkills[0]!.path;
        const restoredBody = originalBody.replace(
          JSON.stringify(binding.path),
          JSON.stringify(restoredDirectory),
        );
        expect(knowledge).toEqual([
          {
            ...originalKnowledge[0]!,
            content: restoredBody,
            digest: createHash('sha256').update(restoredBody).digest('hex'),
          },
        ]);
        const auxiliary = join(restoredDirectory, 'data.md');
        const resourceCapture = () => restored.sources.capture(request, select);
        const readAuxiliary = async () => {
          const loaded = await restored.extensions
            .flatMap((e) => e.tools ?? [])
            .find((t) => t.id === 'skills.load')!
            .execute({ id: saved.id }, { signal: AbortSignal.timeout(5000) } as ToolContext);
          expect(loaded.outcome).toBe('succeeded');
          expect(await restored.skillDirectory(auxiliary)).toEqual({ root: restoredDirectory });
          return { body: readFileSync(auxiliary, 'utf8') };
        };
        expect((await readAuxiliary()).body).toBe('Original auxiliary knowledge');
        unlinkSync(auxiliary);
        await expect(readAuxiliary()).rejects.toThrow();
        expect(
          (await resourceCapture()).some(
            ({ kind, content }) => kind === 'skill' && content === restoredBody,
          ),
        ).toBe(true);
        writeFileSync(auxiliary, 'Replaced auxiliary bytes');
        expect((await readAuxiliary()).body).toBe('Replaced auxiliary bytes');
        expect((await resourceCapture()).some(({ kind }) => kind === 'skill_resource')).toBe(false);
        const originalDocument = join(restoredDirectory, 'SKILL.md');
        writeFileSync(originalDocument, newText);
        expect(
          (await resourceCapture()).filter(
            ({ kind }) => kind === 'skill' || kind === 'skill_catalogue',
          ),
        ).toEqual([]);
        writeFileSync(originalDocument, oldText);
      } finally {
        await restored.dispose();
      }
      const oldPath = installedUserSkills[0]!.path;
      const oldDocument = join(oldPath, 'SKILL.md');
      const checkFilteredRecovery = async () => {
        // Supply today's live version as a decoy: recovery must not rebind it.
        const filtered = await createWorkspaceAssembly({
          ...options(relocated),
          installedUserSkills: moved.skills('w'),
          selectedSkills: sealed.requested ?? undefined,
          inheritedSkillIds: sealed.resolvedIds,
          inheritedInstalledSkills: sealed.installed,
          recoveredPluginSkills: {
            pins: sealed.sealedPlugins ?? [],
            actualCapabilities: original.snapshotFacts,
          },
        });
        try {
          expect(filtered.skillConfigurations).toEqual(original.skillConfigurations);
          expect(filtered.snapshotFacts).toEqual(original.snapshotFacts);
          expect(
            (await filtered.sources.capture(request, select)).filter(
              ({ kind }) => kind === 'skill' || kind === 'skill_catalogue',
            ),
          ).toEqual([]);
        } finally {
          await filtered.dispose();
        }
      };
      const assertUnavailable = () => {
        try {
          moved.recoverSkills([saved]);
        } catch (error) {
          expect(error).toMatchObject({
            code: 'plugin_skill_snapshot_unavailable',
            retryable: false,
          });
          return;
        }
        throw Error('missing_snapshot_was_rebound');
      };
      unlinkSync(oldDocument);
      assertUnavailable();
      await checkFilteredRecovery();
      writeFileSync(oldDocument, oldText);
      rmSync(resolve(oldPath, '..', '..'), { recursive: true });
      assertUnavailable();
      await checkFilteredRecovery();
      const latest = moved.skills('w')[0]!;
      const fresh = createConfiguredSkillSource({
        ...options(relocated),
        installedUserSkills: [latest],
      });
      try {
        const entry = (await fresh.list()).entries.find(
          (entry) => fresh.configuredId(entry) === latest.id,
        )!;
        expect((await fresh.load({ id: entry.id, version: entry.version }))?.body).toBe(newText);
      } finally {
        await fresh.dispose();
      }
      moved.remove(installed.id);
      const stale = await createWorkspaceAssembly({
        ...options(relocated),
        installedUserSkills: moved.skills('w'),
        selectedSkills: [saved.id],
      });
      try {
        expect(stale.snapshotFacts.skills).toEqual([]);
      } finally {
        await stale.dispose();
      }
      await expect(
        createWorkspaceAssembly({ ...options(relocated), selectedSkills: ['deleted-user-skill'] }),
      ).rejects.toMatchObject({ code: 'skill_not_discovered' });
    } finally {
      await original.dispose();
      await available.dispose();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
