import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createWorkspaceAssembly } from '../../src/assembly';
import { readSkillSelection } from '../../src/child-configuration';
import { SkillCataloguePageSchema } from '../../src/http/schema/skill-catalogue';
import { createConfiguredSkillSource } from '../../src/skill-source';

const source = 'example/docs';
const revision = '2'.repeat(40);
const files = new Map<string, Uint8Array>([
  [
    'plugin.json',
    Buffer.from(
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'docs',
      }),
    ),
  ],
  [
    'skills/read-docs/SKILL.md',
    Buffer.from('---\nname: read-docs\ndescription: Read the example docs.\n---\n\nData only.\n'),
  ],
  [
    'mcp.json',
    Buffer.from(
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: { docs: { type: 'streamable-http', url: 'https://docs.example/mcp' } },
      }),
    ),
  ],
]);

test('plug-in installation applies to all Workspaces; reinstall never reuses the source identity', async () => {
  const profilePath = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-managed-plugins-')));
  try {
    const store = createAgentPluginStore(profilePath);
    const installed = store.install({ source, revision, files });
    expect(installed.enabled).toBe(true);
    const reopened = createAgentPluginStore(profilePath);
    expect(reopened.list('workspace-b')).toEqual([installed]);
    expect(
      reopened.install({ source: 'EXAMPLE/docs', revision, files }, 'workspace-b').enabled,
    ).toBe(true);
    expect(reopened.skills('workspace-b')).toEqual(reopened.skills('workspace-a'));
    expect(reopened.mcpSources('workspace-b')).toEqual(reopened.mcpSources('workspace-a'));
    const [skill] = reopened.skills('workspace-a');
    expect(readFileSync(join(skill!.path, 'SKILL.md'))).toEqual(
      Buffer.from(files.get('skills/read-docs/SKILL.md')!),
    );
    const configured = createConfiguredSkillSource({
      workspaceRoot: profilePath,
      profile: { profilePath } as Parameters<typeof createConfiguredSkillSource>[0]['profile'],
      toolIds: ['skills.load'],
      installedUserSkills: reopened.skills('workspace-a'),
    });
    try {
      const catalogue = await configured.list();
      const selected = catalogue.entries.find((item) => item.name === 'read-docs');
      expect(selected?.version).toBe(skill!.digest!);
      expect(configured.configuredId(selected!)).toBe(skill!.id);
      const loaded = await configured.load({ id: selected!.id, version: selected!.version });
      expect(loaded).toBeDefined();
    } finally {
      await configured.dispose();
    }
    const [before] = reopened.mcpSources('workspace-a');
    reopened.remove(installed.id);
    expect(store.list('workspace-a')).toBeEmpty();
    expect(store.skills('workspace-a')).toBeEmpty();
    expect(store.mcpSources('workspace-a')).toBeEmpty();
    expect(store.skills('workspace-b')).toBeEmpty();
    expect(store.mcpSources('workspace-b')).toBeEmpty();
    expect(reopened.install({ source, revision, files })).toEqual(installed);
    expect(reopened.mcpSources('workspace-a')[0]?.revision).not.toBe(before?.revision);
    expect(reopened.mcpSources('later-workspace')).toEqual(reopened.mcpSources('workspace-a'));
    // A reader with a pre-existing path can still finish; new discovery can't select it.
    expect(readFileSync(join(skill!.path, 'SKILL.md'), 'utf8')).toContain('Data only.');
  } finally {
    rmSync(profilePath, { recursive: true, force: true });
  }
});

test('invalid packages do not publish an install record or effects', () => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-managed-plugins-')));
  try {
    const store = createAgentPluginStore(path);
    for (const rejected of [
      new Map([...files, ['plugin.json', Buffer.from('{}')]]),
      new Map([...files, ['../outside', Buffer.from('not written')]]),
      new Map([...files, ['skills/READ-docs/extra', Buffer.from('not written')]]),
    ]) {
      expect(() => store.install({ source, revision, files: rejected }, 'workspace-a')).toThrow();
      expect(store.list('workspace-a')).toEqual([]);
    }
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test('long portable names recover the exact sealed skill while a custom ID wins a name collision', async () => {
  const profilePath = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-managed-plugins-')));
  const workspaceRoot = join(profilePath, 'workspace');
  mkdirSync(workspaceRoot);
  const ownSkill = join(workspaceRoot, 'local');
  mkdirSync(ownSkill);
  writeFileSync(
    join(ownSkill, 'SKILL.md'),
    '---\nname: read-docs\ndescription: Existing custom.\n---\n',
  );
  const profile = { profilePath } as Parameters<typeof createConfiguredSkillSource>[0]['profile'];
  const name = 'a'.repeat(64);
  const bytes = new Map([
    ...files,
    [
      `skills/${name}/SKILL.md`,
      Buffer.from(`---\nname: ${name}\ndescription: Long valid name.\n---\n`),
    ],
  ]);
  try {
    const store = createAgentPluginStore(profilePath);
    const { id } = store.install({ source, revision, files: bytes }, 'workspace-a');
    const options = {
      workspaceRoot,
      profile,
      toolIds: [],
      installedUserSkills: store.skills('workspace-a'),
      skills: [{ id: 'read-docs', path: 'local' }],
    };
    const chosen = await createWorkspaceAssembly({ ...options, selectedSkills: ['read-docs'] });
    try {
      expect(chosen.snapshotFacts.skills.map((skill) => skill.id)).toEqual(['read-docs']);
    } finally {
      await chosen.dispose();
    }
    const long = store.skills('workspace-a').find((skill) => skill.path.endsWith(name))!;
    const current = await createWorkspaceAssembly({ ...options, selectedSkills: [long.id] });
    try {
      expect(long.id.length).toBeLessThanOrEqual(128);
      expect(current.snapshotFacts.skills.map((skill) => skill.id)).toEqual([long.id]);
      const sealed = readSkillSelection({
        snapshot: {
          skillSelection: { requested: [long.id], resolvedIds: [long.id] },
          configuration: { skills: current.skillConfigurations },
        },
      });
      expect(sealed.sealedPlugins?.[0]?.id).toBe(long.id);
      // The public catalogue's exact ID limit also accepts every canonical snapshot row.
      const sourceReader = createConfiguredSkillSource(options);
      try {
        const catalogue = await sourceReader.list();
        const row = catalogue.states.find((entry) => entry.id === long.id)!;
        expect(
          SkillCataloguePageSchema.safeParse({
            version: 1,
            storeId: 'store',
            workspaceId: 'workspace-a',
            revision: '0'.repeat(64),
            availability: 'available',
            reason: null,
            entries: [row],
            nextAfterId: null,
            complete: true,
          }).success,
        ).toBe(true);
      } finally {
        await sourceReader.dispose();
      }
      store.remove(id);
      expect(store.skills('workspace-a')).toBeEmpty();
      const original = store.recoverSkills(sealed.sealedPlugins ?? []);
      const restored = await createWorkspaceAssembly({
        ...options,
        installedUserSkills: original,
        inheritedSkillIds: sealed.resolvedIds,
        inheritedInstalledSkills: sealed.installed,
        selectedSkills: sealed.requested ?? undefined,
      });
      try {
        expect(restored.skillConfigurations).toEqual(current.skillConfigurations);
      } finally {
        await restored.dispose();
      }
    } finally {
      await current.dispose();
    }
  } finally {
    rmSync(profilePath, { recursive: true, force: true });
  }
});

test('updates publish globally and fence old source grants', () => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-plugin-update-')));
  try {
    const store = createAgentPluginStore(path);
    const pack = { source, revision, ref: 'stable', files };
    const current = store.install(pack, 'workspace-a');
    const [previousMcp] = store.mcpSources('workspace-a');
    const [previousSkill] = store.skills('workspace-a');
    const candidate = {
      ...pack,
      revision: '3'.repeat(40),
      files: new Map([
        ...files,
        [
          'skills/read-docs/SKILL.md',
          Buffer.from(
            '---\nname: read-docs\ndescription: Updated example docs.\n---\n\nVersion two.\n',
          ),
        ],
      ]),
    };
    expect(() => store.install(candidate, 'workspace-b')).toThrow(
      'plugin_update_requires_confirmation',
    );
    expect(() => store.update(candidate, current.id, '4'.repeat(40))).toThrow(
      'plugin_update_changed',
    );
    expect(() => store.update({ ...candidate, ref: 'other' }, current.id, revision)).toThrow(
      'plugin_update_changed',
    );
    expect(() => store.update({ ...candidate, files: new Map() }, current.id, revision)).toThrow();
    expect(store.list('workspace-a')).toEqual([current]);
    const next = store.update(candidate, current.id, revision, 'workspace-b');
    const reopened = createAgentPluginStore(path);
    expect(next).toMatchObject({
      id: current.id,
      enabled: true,
      revision: candidate.revision,
      ref: 'stable',
    });
    expect(reopened.list('workspace-a')).toEqual([{ ...next, enabled: true }]);
    expect(reopened.list('workspace-c')).toEqual([{ ...next, enabled: true }]);
    expect(reopened.mcpSources('workspace-b')).toEqual(reopened.mcpSources('workspace-a'));
    expect(reopened.mcpSources('workspace-a')[0]?.revision).not.toBe(previousMcp?.revision);
    expect(
      readFileSync(join(reopened.skills('workspace-a')[0]!.path, 'SKILL.md'), 'utf8'),
    ).toContain('Version two.');
    expect(readFileSync(join(previousSkill!.path, 'SKILL.md'), 'utf8')).toContain('Data only.');
    const root = join(path, 'agent-plugins');
    const market = join(root, current.id);
    const originalMetadata = join(market, 'provenance');
    const history = readdirSync(originalMetadata).map((name) => {
      const fact = JSON.parse(readFileSync(join(originalMetadata, name), 'utf8'));
      const snapshot = join(market, 'versions', `${fact.revision}-${fact.content}`);
      expect(fact).toMatchObject({
        format: 1,
        packageFormat: 'agent-plugins@1',
        source,
        ref: 'stable',
      });
      for (const [relativePath, hash] of fact.files) {
        const raw = readFileSync(join(snapshot, relativePath));
        expect(createHash('sha256').update(raw).digest('hex')).toBe(hash);
        expect(raw).toEqual(
          Buffer.from((fact.revision === revision ? files : candidate.files).get(relativePath)!),
        );
      }
      expect(createHash('sha256').update(JSON.stringify(fact.files)).digest('hex')).toBe(
        fact.content,
      );
      return fact.revision;
    });
    expect(history.sort()).toEqual([revision, candidate.revision].sort());
    expect(() => reopened.update(candidate, current.id, revision)).toThrow('plugin_update_changed');
    reopened.remove(current.id);
    expect(reopened.list()).toBeEmpty();
    expect(readdirSync(originalMetadata)).toHaveLength(2);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test('each same-name market owns a complete standard package tree under its stable ID', () => {
  const profilePath = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-plugin-dirs-')));
  try {
    const store = createAgentPluginStore(profilePath);
    const first = store.install(
      { source: 'first/docs', revision, ref: null, files },
      'workspace-a',
    );
    const second = store.install(
      { source: 'second/docs', revision, ref: null, files },
      'workspace-b',
    );
    const root = join(profilePath, 'agent-plugins');
    expect(first.manifest.name).toBe(second.manifest.name);
    expect(first.id).not.toBe(second.id);
    expect(readdirSync(root).sort()).toEqual([first.id, second.id].sort());

    for (const { id } of [first, second]) {
      const market = join(root, id);
      expect(readdirSync(market).sort()).toEqual(['current.json', 'provenance', 'versions']);
      const names = readdirSync(join(market, 'versions'));
      expect(names).toHaveLength(1);
      const pack = join(market, 'versions', names[0]!);
      expect(readdirSync(pack).sort()).toEqual(['mcp.json', 'plugin.json', 'skills']);
      for (const [file, bytes] of files)
        expect(readFileSync(join(pack, file))).toEqual(Buffer.from(bytes));
    }

    const prior = store.skills('workspace-a')[0]!;
    store.remove(first.id);
    const reopened = createAgentPluginStore(profilePath);
    expect(readdirSync(join(root, first.id)).sort()).toEqual(['provenance', 'versions']);
    expect(reopened.list('workspace-a')).toEqual([second]);
    expect(reopened.list('workspace-b')).toEqual([second]);
    expect(readFileSync(join(prior.path, 'SKILL.md'))).toEqual(
      Buffer.from(files.get('skills/read-docs/SKILL.md')!),
    );
  } finally {
    rmSync(profilePath, { recursive: true, force: true });
  }
});

test('unsupported or damaged current records are never treated as missing by mutations', () => {
  const profilePath = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-plugin-preserve-')));
  try {
    const store = createAgentPluginStore(profilePath);
    const pack = { source, revision, ref: 'stable', files };
    const installed = store.install(pack, 'workspace-a');
    const other = store.install({ ...pack, source: 'another/docs' }, 'workspace-b');
    const market = join(profilePath, 'agent-plugins', installed.id);
    const current = join(market, 'current.json');
    const original = JSON.parse(readFileSync(current, 'utf8'));
    expect(original).toMatchObject({ format: 1, packageFormat: 'agent-plugins@1' });
    const next = { ...pack, revision: '7'.repeat(40) };
    const beforeVersions = readdirSync(join(market, 'versions'));
    for (const [bytes, code] of [
      [JSON.stringify({ ...original, format: 2 }), 'plugin_store_current_unsupported'],
      [
        JSON.stringify({ ...original, packageFormat: 'agent-plugins@2' }),
        'plugin_store_current_unsupported',
      ],
      ['{', 'plugin_store_current_damaged'],
      [JSON.stringify({ ...original, content: 'f'.repeat(64) }), 'plugin_store_current_damaged'],
    ] as const) {
      writeFileSync(current, bytes);
      expect(store.list('workspace-b')).toEqual([other]);
      for (const mutation of [
        () => store.install(pack, 'workspace-b'),
        () => store.update(next, installed.id, revision, 'workspace-b'),
        () => store.remove(installed.id),
      ]) {
        expect(mutation).toThrow(code);
        expect(readFileSync(current, 'utf8')).toBe(bytes);
        expect(readdirSync(join(market, 'versions'))).toEqual(beforeVersions);
      }
    }
  } finally {
    rmSync(profilePath, { recursive: true, force: true });
  }
});

test('an original-format record and pre-marker provenance remain readable without overwriting the fact', () => {
  const profilePath = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-plugin-marker-')));
  try {
    const store = createAgentPluginStore(profilePath);
    const pack = { source, revision, ref: null, files };
    const installed = store.install(pack, 'workspace-a');
    const market = join(profilePath, 'agent-plugins', installed.id);
    const current = join(market, 'current.json');
    const provenance = join(market, 'provenance');
    const fact = join(provenance, readdirSync(provenance)[0]!);
    const currentOriginal = JSON.parse(readFileSync(current, 'utf8'));
    const factOriginal = JSON.parse(readFileSync(fact, 'utf8'));
    const priorActivation = currentOriginal.activation;
    delete currentOriginal.activation;
    currentOriginal.activations = { 'workspace-a': priorActivation };
    delete currentOriginal.packageFormat;
    delete factOriginal.packageFormat;
    const factBytes = JSON.stringify(factOriginal);
    writeFileSync(current, JSON.stringify(currentOriginal));
    writeFileSync(fact, factBytes);
    expect(store.list('workspace-a')).toEqual([installed]);
    expect(store.list('workspace-b')).toEqual([installed]);
    expect(store.mcpSources('workspace-a')[0]?.revision.endsWith(priorActivation)).toBe(true);
    expect(store.mcpSources('workspace-b')[0]?.revision.endsWith(priorActivation)).toBe(false);
    expect(store.mcpSources('workspace-b')).toEqual(
      createAgentPluginStore(profilePath).mcpSources('workspace-b'),
    );
    store.remove(installed.id);
    expect(store.install(pack, 'workspace-a')).toEqual(installed);
    expect(readFileSync(fact, 'utf8')).toBe(factBytes);
  } finally {
    rmSync(profilePath, { recursive: true, force: true });
  }
});

test('manual snapshot deletion silently filters the registration without rewriting it', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-plugin-delete-')));
  try {
    const store = createAgentPluginStore(profile);
    const pack = { source, revision, ref: 'stable', files };
    const current = store.install(pack, 'workspace-a');
    const other = store.install({ ...pack, source: 'another/docs' }, 'workspace-a');
    const market = join(profile, 'agent-plugins', current.id);
    const currentFile = join(market, 'current.json');
    const versions = join(market, 'versions');
    const original = readFileSync(currentFile, 'utf8');
    const snap = join(versions, readdirSync(versions)[0]!);
    expect(
      store
        .mcpSources('workspace-a')
        .map((row) => row.pluginId)
        .sort(),
    ).toEqual([current.id, other.id].sort());
    // Partial deletion also fences the cached MCP declarations.
    rmSync(join(snap, 'mcp.json'));
    expect(store.list('workspace-a')).toEqual([other]);
    expect(store.mcpSources('workspace-a').map((row) => row.pluginId)).toEqual([other.id]);
    expect(store.skills('workspace-a')).toHaveLength(1);
    for (const mutation of [
      () => store.install(pack, 'workspace-a'),
      () => store.update({ ...pack, revision: '3'.repeat(40) }, current.id, revision),
      () => store.remove(current.id),
    ]) {
      expect(mutation).toThrow('plugin_store_current_damaged');
      expect(readFileSync(currentFile, 'utf8')).toBe(original);
    }

    // Deleting the whole current version does not republish another version.
    rmSync(snap, { recursive: true });
    expect(store.list('workspace-a')).toEqual([other]);
    expect(store.mcpSources('workspace-a').map((row) => row.pluginId)).toEqual([other.id]);
    expect(readFileSync(currentFile, 'utf8')).toBe(original);
    expect(readdirSync(versions)).toBeEmpty();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('live catalogue reads ignore manual deletion of a record, market, or whole root', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-plugin-delete-root-')));
  try {
    const store = createAgentPluginStore(profile);
    const pack = { source, revision, ref: 'stable', files };
    const first = store.install(pack, 'workspace-a');
    const second = store.install({ ...pack, source: 'second/docs' }, 'workspace-a');
    const third = store.install({ ...pack, source: 'third/docs' }, 'workspace-a');
    const root = join(profile, 'agent-plugins');
    rmSync(join(root, first.id, 'current.json'));
    expect(store.list('workspace-a')).not.toContainEqual(first);
    expect(store.skills('workspace-a')).toHaveLength(2);
    expect(() => store.remove(first.id)).toThrow('plugin_not_installed');

    rmSync(join(root, second.id), { recursive: true });
    expect(store.list('workspace-a')).toEqual([third]);
    expect(store.mcpSources('workspace-a').map((row) => row.pluginId)).toEqual([third.id]);

    rmSync(root, { recursive: true });
    expect(store.list('workspace-a')).toBeEmpty();
    expect(store.skills('workspace-a')).toBeEmpty();
    expect(store.mcpSources('workspace-a')).toBeEmpty();
    expect(readdirSync(profile)).toEqual([]);

    writeFileSync(root, 'not a market directory');
    expect(store.list('workspace-a')).toBeEmpty();
    expect(store.skills('workspace-a')).toBeEmpty();
    expect(store.mcpSources('workspace-a')).toBeEmpty();
    expect(() => store.install(pack, 'workspace-a')).toThrow('plugin_store_current_damaged');
    expect(readFileSync(root, 'utf8')).toBe('not a market directory');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
