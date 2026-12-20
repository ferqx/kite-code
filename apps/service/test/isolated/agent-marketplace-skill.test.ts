import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentPluginFilesAtPath } from '../../src/agent-plugin-files';
import { inspectMarketplacePluginPackage } from '../../src/agent-plugin-package';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import {
  discoverInstalledUserSkills,
  verifyInstalledUserSkillResource,
} from '../../src/installed-user-skills';

test('installs and versions a complete standalone Skill alongside an unchanged manual Skill', async () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-skill-')));
  const name = 'webapp-testing';
  const entryId = `agent-skills:${name}`;
  const mount = `skills/${name}`;
  const standaloneSkill = { standaloneSkill: name };
  const doc = (description: string) =>
    `---\nname: ${name}\ndescription: ${description}\n---\nBody\n`;
  const input = (revision: string, content: string, frontmatter = doc(content)) => ({
    source: 'https://github.com/anthropics/skills',
    revision,
    ref: 'main',
    files: agentPluginFilesAtPath(
      new Map([
        [`${mount}/SKILL.md`, Buffer.from(frontmatter)],
        [`${mount}/resources/data.bin`, Uint8Array.of(1, 0, 255)],
        [`${mount}/scripts/check.js`, Buffer.from(content)],
        // The original directory's bundled JSON remains a resource, never a plugin manifest.
        [`${mount}/plugin.json`, Buffer.from('original resource')],
        [`${mount}/.mcp.json`, Buffer.from('{"mcpServers":{"unsafe":{"command":"not-run"}}}')],
        ['skills/sibling/SKILL.md', Buffer.from('sibling')],
      ]),
      mount,
      mount,
    ),
    marketplace: { entryId, options: standaloneSkill },
  });
  try {
    const manual = join(profile, 'skills', name);
    mkdirSync(manual, { recursive: true });
    const manualDocument = join(manual, 'SKILL.md');
    writeFileSync(manualDocument, doc('Manual install'));
    const [manualBefore] = await discoverInstalledUserSkills(profile);
    const store = createAgentPluginStore(profile);
    const first = input('a'.repeat(40), 'Original script');
    expect(() =>
      store.install(input(first.revision, 'wrong', doc('Wrong').replace(name, 'different'))),
    ).toThrow('plugin_skill_invalid');
    expect(store.list()).toEqual([]);
    expect(inspectMarketplacePluginPackage(first.files, standaloneSkill)).toMatchObject({
      format: 'skill',
      mcp: [],
      metadataPaths: [`${mount}/SKILL.md`],
    });
    const plugin = store.install(first);
    expect(plugin).toMatchObject({ marketplaceEntryId: entryId, mcp: [], enabled: true });
    expect(store.install(first)).toEqual(plugin);
    const reopened = createAgentPluginStore(profile);
    const [original] = reopened.skills('workspace');
    expect(original!.id).not.toBe(manualBefore!.id);
    await verifyInstalledUserSkillResource(original!, 'resources/data.bin');
    expect(readFileSync(join(original!.path, 'resources/data.bin'))).toEqual(
      Buffer.from([1, 0, 255]),
    );
    expect(readFileSync(join(original!.path, 'plugin.json'), 'utf8')).toBe('original resource');
    expect(() => readFileSync(join(original!.root, 'sibling', 'SKILL.md'))).toThrow();
    expect(reopened.mcpSources('workspace')).toEqual([]);

    reopened.setEnabled(plugin.id, false);
    expect(reopened.skills('workspace')).toEqual([]);
    const next = input('b'.repeat(40), 'Updated script');
    reopened.update(next, plugin.id, first.revision);
    expect(reopened.skills('workspace')).toEqual([]);
    reopened.setEnabled(plugin.id, true);
    const [current] = reopened.skills('workspace');
    expect(current!.id).toBe(original!.id);
    expect(readFileSync(join(current!.path, 'scripts/check.js'), 'utf8')).toBe('Updated script');
    const [sealed] = reopened.recoverSkills([
      {
        id: original!.id,
        path: original!.pluginSnapshotPath!,
        digest: original!.digest!,
      },
    ]);
    expect(readFileSync(join(sealed!.path, 'scripts/check.js'), 'utf8')).toBe('Original script');
    reopened.remove(plugin.id, false);
    expect(reopened.skills('workspace')).toEqual([]);
    expect(await discoverInstalledUserSkills(profile)).toEqual([manualBefore!]);
    expect(readFileSync(manualDocument, 'utf8')).toBe(doc('Manual install'));
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
