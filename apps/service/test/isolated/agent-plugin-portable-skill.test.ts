import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { skillKnowledgeSourceId } from '@kite-ai/agent/sources';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createWorkspaceAssembly } from '../../src/assembly';
import { readSkillSelection } from '../../src/child-configuration';
import { inheritEnabledPluginSkills } from '../../src/installed-user-skills';
import { createConfiguredSkillSource } from '../../src/skill-source';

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
    toolIds: ['skills.load', 'skills.resource'],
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
      expect(originalKnowledge).toHaveLength(2);
      expect(originalKnowledge.find(({ kind }) => kind === 'skill_catalogue')).toMatchObject({
        role: 'user',
        content: expect.stringContaining('<available_skills source="kite">'),
      });
      expect(originalKnowledge.find(({ kind }) => kind === 'skill')?.content).toBe(oldText);

      const legacy = { ...saved, path: binding.path };
      expect(store.recoverSkills([legacy])[0]?.pluginSnapshotPath).toBeUndefined();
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
        expect(knowledge).toEqual(originalKnowledge);
        const restoredDirectory = installedUserSkills[0]!.path;
        const auxiliary = join(restoredDirectory, 'data.md');
        const resource = {
          skillId: saved.id,
          version: createHash('sha256').update('Original auxiliary knowledge').digest('hex'),
          path: 'data.md',
          catalogueDigest: select.skillReads[0]!.catalogueDigest,
        };
        const withResource = {
          skillReads: [...select.skillReads, resource],
          skillResourceIds: new Set([skillKnowledgeSourceId(saved.id, resource.path)]),
        };
        const resourceCapture = () => restored.sources.capture(request, withResource);
        expect(
          (await resourceCapture()).find(({ kind }) => kind === 'skill_resource')?.content,
        ).toBe('Original auxiliary knowledge');
        unlinkSync(auxiliary);
        const withoutResource = await resourceCapture();
        expect(withoutResource.some(({ kind }) => kind === 'skill_resource')).toBe(false);
        expect(
          withoutResource.some(({ kind, content }) => kind === 'skill' && content === oldText),
        ).toBe(true);
        writeFileSync(auxiliary, 'Replaced auxiliary bytes');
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
