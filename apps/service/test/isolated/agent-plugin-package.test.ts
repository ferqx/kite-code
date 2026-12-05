import { describe, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { agentPluginFilesAtPath } from '../../src/agent-plugin-files';
import {
  assertAgentPluginFilePath,
  cloneGithubPlugin,
  readGitPluginArchive,
  stageMarketplaceGitPlugin,
} from '../../src/agent-plugin-github';
import {
  inspectAgentPluginPackage,
  inspectMarketplacePluginPackage,
  marketplacePluginPackageOptions,
  portableSkillMetadata,
} from '../../src/agent-plugin-package';

const manifestId = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const mcpId = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const manifest = { $schema: manifestId, name: 'example.plugin' };
const revision = '40b8796504221d2cb3ea597053101d6a9198d255';
const archiveRoot = `repo-${revision}`;
const bytes = (value: string | object) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
const skill = (name: string) =>
  `---\nname: ${name}\ndescription: A harmless sample skill.\n---\nSample instructions.\n`;
const files = (values: Record<string, string | object>) =>
  new Map(Object.entries(values).map(([path, value]) => [path, bytes(value)]));

describe('Agent Plugins 1.0 portable admission', () => {
  test('imports valid core declarations independently of optional host metadata', () => {
    const parse = (optional: string) =>
      portableSkillMetadata(
        Buffer.from(`---\nname: notes\ndescription: Write notes\n${optional}\n---\nInstructions\n`),
        'notes',
      );
    expect(
      parse(
        'metadata: {openclaw: {emoji: "🎵", requires: {bins: []}}}\nallowed-tools: [Read]\ncustom: &unused {arbitrary: true}\nother: *unused',
      ),
    ).toEqual({ name: 'notes', description: 'Write notes' });
    expect(
      parse(
        'compatibility: Python 3.11+\nmetadata: {openclaw: {os: [linux, darwin], primaryEnv: OPTIONAL_KEY, requires: {bins: [jq, jq], anyBins: [curl, wget], env: [API_KEY], config: [browser.enabled]}, install: [{kind: brew, formula: ignored}]}}',
      ),
    ).toEqual({ name: 'notes', description: 'Write notes' });
  });
  test('requires the root portable manifest, never loads legacy manifests or arbitrary schemas', () => {
    expect(() =>
      inspectAgentPluginPackage(files({ '.codex-plugin/plugin.json': manifest })),
    ).toThrow('plugin_manifest_missing');
    expect(() =>
      inspectAgentPluginPackage(
        files({ 'plugin.json': { ...manifest, $schema: 'https://example.com/schema' } }),
      ),
    ).toThrow('plugin_schema_unsupported');
    for (const invalid of [
      { ...manifest, name: '--example' },
      { ...manifest, author: { extra: true } },
    ])
      expect(() => inspectAgentPluginPackage(files({ 'plugin.json': invalid }))).toThrow(
        'plugin_manifest_invalid',
      );
  });

  test('honors manifest exceptions and reports rather than applying unknown fields', () => {
    const description = inspectAgentPluginPackage(
      files({
        'plugin.json': {
          ...manifest,
          description: 'An example',
          version: 'not-a-semver',
          homepage: 'not-a-url',
          author: { name: 'Claimed author', email: 'not-an-email' },
          skills: ['another-location'],
          extensions: 'not-an-object',
        },
        'another-location/hidden/SKILL.md': skill('hidden'),
        'skills/read/SKILL.md': skill('read'),
      }),
    );
    expect(description.manifest).toEqual({
      name: 'example.plugin',
      description: 'An example',
      version: 'not-a-semver',
      author: { name: 'Claimed author' },
    });
    expect(description.skills).toEqual([
      { name: 'read', description: 'A harmless sample skill.', path: 'skills/read/SKILL.md' },
    ]);
    expect(description.diagnostics).toEqual([
      { code: 'plugin_extensions_ignored' },
      { code: 'plugin_manifest_field_ignored', component: 'skills' },
    ]);
  });

  test('only discovers exact immediate skills and validates frontmatter locally', () => {
    const inspection = inspectAgentPluginPackage(
      files({
        'plugin.json': { ...manifest, extensions: { 'external.example': false } },
        'skills/exact/SKILL.md': '---\nname: exact\ndescription: >\n  Folded\n  summary.\n---\n',
        'skills/no-name/SKILL.md': '---\ndescription: Missing name.\n---\n',
        'skills/no-description/SKILL.md': '---\nname: no-description\n---\n',
        'skills/different/SKILL.md': skill('unrelated'),
        'skills/alias/SKILL.md': '---\nname: alias\nx: &desc hello\ndescription: *desc\n---\n',
        'skills/wrong-case/Skill.md': skill('wrong-case'),
        'skills/deep/sub/SKILL.md': skill('sub'),
      }),
    );
    expect(inspection.skills).toEqual([
      { name: 'exact', description: 'Folded summary.', path: 'skills/exact/SKILL.md' },
    ]);
    expect(inspection.diagnostics.map((item) => item.component)).toEqual([
      'no-name',
      'no-description',
      'different',
      'alias',
    ]);
  });

  test('isolates malformed MCP top-level configuration from skills', () => {
    for (const mcp of [
      'not JSON',
      { $schema: manifestId, mcpServers: {} },
      { $schema: mcpId, mcpServers: {}, additional: true },
    ]) {
      const description = inspectAgentPluginPackage(
        files({ 'plugin.json': manifest, 'skills/read/SKILL.md': skill('read'), 'mcp.json': mcp }),
      );
      expect(description.skills).toHaveLength(1);
      expect(description.mcp).toEqual([]);
      expect(description.diagnostics).toEqual([{ code: 'plugin_mcp_configuration_invalid' }]);
    }
  });

  test('validates STDIO and HTTPS Streamable HTTP without accepting managed overrides', () => {
    const description = inspectAgentPluginPackage(
      files({
        'plugin.json': manifest,
        'mcp.json': {
          $schema: mcpId,
          mcpServers: {
            remote: { type: 'streamable-http', url: 'https://example.com/mcp' },
            invalid: { type: 'streamable-http', url: 'http://example.com/mcp' },
            ambiguous: {
              type: 'streamable-http',
              url: 'https://example.com/mcp',
              headers: { X: 'a', x: 'b' },
            },
            header: {
              type: 'streamable-http',
              url: 'https://example.com/mcp',
              headers: { 'X-Example': 'example' },
            },
            stdio: { type: 'stdio', command: 'node', args: ['project.js'] },
            stdioOverride: { type: 'stdio', command: 'node', env: { PLUGIN_DATA: './other' } },
            old: { type: 'sse', url: 'https://example.com/events' },
          },
        },
      }),
    );
    expect(description.mcp).toEqual([
      { name: 'remote', transport: 'streamable-http', endpoint: 'https://example.com/mcp' },
      { name: 'header', transport: 'streamable-http' },
      {
        name: 'stdio',
        transport: 'stdio',
        stdio: { command: 'node', args: ['project.js'], env: {} },
      },
      { name: 'old', transport: 'sse' },
    ]);
    expect(description.diagnostics).toEqual([
      { code: 'plugin_mcp_entry_invalid', component: 'invalid' },
      { code: 'plugin_mcp_entry_invalid', component: 'ambiguous' },
      { code: 'plugin_mcp_headers_unsupported', component: 'header' },
      { code: 'plugin_mcp_entry_invalid', component: 'stdioOverride' },
      { code: 'plugin_mcp_transport_unsupported', component: 'old' },
    ]);
  });
});

describe('Marketplace packages', () => {
  test('prioritizes the portable manifest and refuses malformed portable packages', () => {
    const codex = { name: 'alternate-format', skills: './extra' };
    expect(() =>
      inspectMarketplacePluginPackage(
        files({ 'plugin.json': {}, '.codex-plugin/plugin.json': codex }),
      ),
    ).toThrow('plugin_manifest_invalid');
    const inspected = inspectMarketplacePluginPackage(
      files({
        'plugin.json': manifest,
        '.codex-plugin/plugin.json': codex,
        'skills/read/SKILL.md': skill('read'),
        'extra/hidden/SKILL.md': skill('hidden'),
      }),
    );
    expect(inspected.format).toBe('agent-plugins');
    expect(inspected.metadataPaths).toEqual(['plugin.json']);
    expect(inspected.skills.map(({ name }) => name)).toEqual(['read']);
  });

  test('discovers Codex skills and MCP files while ignoring host apps and hooks', () => {
    const inspected = inspectMarketplacePluginPackage(
      files({
        '.codex-plugin/plugin.json': {
          name: 'docs-helper',
          skills: ['./guides/', '../outside'],
          mcpServers: './mcp/servers.json',
          apps: './.app.json',
        },
        'guides/read/SKILL.md': skill('read'),
        'guides/read/references/example.md': 'An original supporting file.',
        'mcp/servers.json': {
          mcpServers: {
            docs: { type: 'http', url: 'https://example.com/api/mcp' },
            app: {
              type: 'http',
              url: 'https://example.com/mcp',
              oauth: { client_secret: 'secret' },
            },
          },
        },
        'hooks/hooks.json': {},
      }),
    );
    expect(inspected.format).toBe('codex');
    expect(inspected.metadataPaths).toEqual(['.codex-plugin/plugin.json', 'mcp/servers.json']);
    expect(inspected.skills.map(({ path }) => path)).toEqual(['guides/read/SKILL.md']);
    expect(inspected.mcp).toEqual([
      { name: 'docs', transport: 'streamable-http', endpoint: 'https://example.com/api/mcp' },
      { name: 'app', transport: 'streamable-http' },
    ]);
    expect(inspected.diagnostics).toEqual([
      { code: 'plugin_component_unsupported', component: 'apps' },
      { code: 'plugin_component_unsupported', component: 'hooks' },
      { code: 'plugin_skills_invalid' },
      { code: 'plugin_mcp_oauth_unsupported', component: 'app' },
    ]);
    expect(JSON.stringify(inspected)).not.toContain('client_secret');
  });

  test('anchors the compatible bare-dot MCP working directory to the original plugin root', () => {
    const server = { command: 'node', args: ['./mcp/server.mjs'], cwd: '.' };
    for (const format of ['codex', 'claude'] as const) {
      const inspected = inspectMarketplacePluginPackage(
        files({
          [`.${format}-plugin/plugin.json`]: {
            name: 'example',
            mcpServers: './.mcp.json',
          },
          '.mcp.json': { mcpServers: { local: server, outside: { ...server, cwd: '..' } } },
          'skills/read/SKILL.md': skill('read'),
        }),
        { format },
      );
      expect(inspected.skills.map(({ name }) => name)).toEqual(['read']);
      expect(inspected.mcp).toEqual([
        { name: 'local', transport: 'stdio', stdio: { ...server, cwd: './', env: {} } },
      ]);
      expect(inspected.diagnostics).toEqual([
        { code: 'plugin_mcp_entry_invalid', component: 'outside' },
      ]);
    }
    const portable = inspectMarketplacePluginPackage(
      files({
        'plugin.json': manifest,
        'mcp.json': { $schema: mcpId, mcpServers: { local: { ...server, type: 'stdio' } } },
      }),
    );
    expect(portable.mcp).toEqual([]);
    expect(portable.diagnostics).toEqual([
      { code: 'plugin_mcp_entry_invalid', component: 'local' },
    ]);
  });

  test('reads exact Claude files, applies entry Skill declarations and preserves the manifest name', () => {
    const packageFiles = files({
      '.claude-plugin/plugin.json': {
        name: 'original-name',
        version: '1.2.3',
        mcpServers: [
          './mcp/extra.json',
          { docs: { type: 'http', url: 'https://example.com/new' } },
        ],
      },
      '.mcp.json': { docs: { type: 'http', url: 'https://example.com/old' } },
      'mcp/extra.json': {
        shell: {
          command: `\${CLAUDE_PLUGIN_ROOT}/scripts/server`,
          args: [`\${CLAUDE_PLUGIN_DATA}`],
        },
        bad: { command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/script.js`] },
      },
      'guides/read/SKILL.md': '---\ndescription: Sample instructions.\n---\n',
      'skills/unselected/SKILL.md': skill('unselected'),
    });
    const options = {
      format: 'claude' as const,
      claudeSourceAtRoot: true,
      claudeEntry: {
        name: 'catalogue-rename',
        description: 'From the marketplace',
        skills: ['./guides/read'],
        mcpServers: { undisclosed: { type: 'http', url: 'https://example.com/absent' } },
      },
    };
    const inspected = inspectMarketplacePluginPackage(packageFiles, options);
    expect(inspected.manifest).toEqual({
      name: 'original-name',
      version: '1.2.3',
      description: 'From the marketplace',
    });
    expect(inspected.metadataPaths).toEqual([
      '.claude-plugin/plugin.json',
      '.mcp.json',
      'mcp/extra.json',
    ]);
    expect(inspected.skills.map(({ name, path }) => [name, path])).toEqual([
      ['read', 'guides/read/SKILL.md'],
    ]);
    expect(inspected.mcp).toEqual([
      { name: 'docs', transport: 'streamable-http', endpoint: 'https://example.com/new' },
      {
        name: 'shell',
        transport: 'stdio',
        stdio: { command: './scripts/server', args: [`\${PLUGIN_DATA}`], env: {} },
      },
    ]);
    expect(inspected.diagnostics).toEqual([{ code: 'plugin_mcp_entry_invalid', component: 'bad' }]);
    expect(() =>
      inspectMarketplacePluginPackage(packageFiles, {
        ...options,
        claudeEntry: { ...options.claudeEntry, strict: false },
      }),
    ).toThrow('plugin_manifest_conflict');
  });

  test('replays a manifestless Claude entry without persisting raw credential fields', () => {
    const options = marketplacePluginPackageOptions({
      format: 'claude',
      claudeEntry: {
        name: 'catalogue-only',
        strict: false,
        skills: './read',
        hooks: { task: 'source hook' },
        mcpServers: {
          remote: { type: 'http', url: 'https://example.com/mcp' },
          auth: { type: 'http', url: 'https://example.com/mcp', headers: { App: 'header-secret' } },
          query: { type: 'http', url: 'https://example.com/mcp?auth=query-secret' },
          local: { command: 'node', args: [`\${CLAUDE_PLUGIN_ROOT}/server.js`] },
          flag: { command: 'node', args: ['--api-key=arg-secret'] },
          literal: { command: 'node', env: { PROJECT_CONFIG: 'literal-secret' } },
        },
      },
    });
    expect(marketplacePluginPackageOptions(options)).toEqual(options);
    expect(JSON.stringify(options)).not.toContain('secret');
    expect(JSON.stringify(options)).not.toContain('source hook');
    const inspected = inspectMarketplacePluginPackage(
      files({ 'read/SKILL.md': skill('read') }),
      options,
    );
    expect(inspected.manifest.name).toBe('catalogue-only');
    expect(inspected.metadataPaths).toEqual([]);
    expect(inspected.skills.map(({ name }) => name)).toEqual(['read']);
    expect(inspected.mcp.map(({ name }) => name)).toEqual(['remote', 'auth', 'local']);
    expect(inspected.diagnostics).toContainEqual({
      code: 'plugin_component_unsupported',
      component: 'hooks',
    });
    expect(inspected.diagnostics).toContainEqual({
      code: 'plugin_mcp_headers_unsupported',
      component: 'auth',
    });
  });

  test('rejects component paths that escape the package and drops ambiguous skill identities', () => {
    const inspected = inspectMarketplacePluginPackage(
      files({
        '.claude-plugin/plugin.json': {
          name: 'guarded',
          skills: ['../../outside', './first', './second'],
          mcpServers: ['./../outside.json', 'https://example.com/setup.mcpb'],
        },
        '../outside/SKILL.md': skill('outside'),
        '../outside.json': { outside: { command: 'node' } },
        'skills/../SKILL.md': skill('invalid-location'),
        'first/SKILL.md': skill('same'),
        'second/SKILL.md': skill('same'),
      }),
    );
    expect(inspected.skills).toEqual([]);
    expect(inspected.mcp).toEqual([]);
    expect(inspected.diagnostics).toContainEqual({
      code: 'plugin_skill_duplicate',
      component: 'same',
    });
    expect(inspected.metadataPaths).toEqual(['.claude-plugin/plugin.json']);
  });
});

function tarRecord(path: string, type: string, content: string | Buffer = '', link = '') {
  const body = typeof content === 'string' ? Buffer.from(content) : content;
  const head = Buffer.alloc(512);
  head.write(path, 0, 100);
  head.write('0000644\0', 100);
  head.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  head.write('00000000000\0', 136);
  head.fill(32, 148, 156);
  head.write(type, 156);
  head.write(link, 157, 100);
  head.write('ustar\0', 257);
  head.write('00', 263);
  const checksum = head
    .reduce((a, b) => a + b, 0)
    .toString(8)
    .padStart(6, '0');
  head.write(`${checksum}\0 `, 148);
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

function record(key: string, value: string) {
  const content = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(content) + 1;
  while (String(length).length + Buffer.byteLength(content) !== length)
    length = String(length).length + Buffer.byteLength(content);
  return `${length}${content}`;
}

const globalHeader = () => tarRecord('pax_global_header', 'g', record('comment', revision));
const rootHeader = () => tarRecord(`${archiveRoot}/`, '5');
const manifestRecord = () => tarRecord(`${archiveRoot}/plugin.json`, '0', JSON.stringify(manifest));

function useArchive<T>(entries: Buffer[], verify: (file: string) => T): T {
  const directory = mkdtempSync(join(tmpdir(), 'kite-git-plugin-unit-'));
  const path = join(directory, 'package.tar');
  try {
    writeFileSync(path, Buffer.concat([...entries, Buffer.alloc(1024)]));
    return verify(path);
  } finally {
    unlinkSync(path);
    rmdirSync(directory);
  }
}

const inspectArchive = (path: string, expected = revision, name = 'repo') =>
  readGitPluginArchive(path, expected, name, new AbortController().signal).files;

describe('exact Git plugin archive', () => {
  test('scopes a pinned archive to the complete regular files within one plugin directory', () => {
    const subdirectory = 'plugins/docs';
    const asset = `${archiveRoot}/${subdirectory}/skills/read/references/source.md`;
    useArchive(
      [
        globalHeader(),
        rootHeader(),
        manifestRecord(),
        tarRecord(`${archiveRoot}/${subdirectory}/plugin.json`, '0', JSON.stringify(manifest)),
        tarRecord(`${archiveRoot}/${subdirectory}/skills/read/SKILL.md`, '0', skill('read')),
        tarRecord(asset, '0', 'reference body'),
        tarRecord(`${archiveRoot}/${subdirectory}/linked`, '2', '', '../../../../outside'),
        tarRecord(`${archiveRoot}/${subdirectory}-other/plugin.json`, '0', 'other plugin'),
      ],
      (path) => {
        const files = inspectArchive(path);
        const scoped = agentPluginFilesAtPath(files, subdirectory);
        expect([...scoped.keys()]).toEqual([
          'plugin.json',
          'skills/read/SKILL.md',
          'skills/read/references/source.md',
        ]);
        expect(inspectMarketplacePluginPackage(scoped).skills.map(({ name }) => name)).toEqual([
          'read',
        ]);
        const chunks: Buffer[] = [];
        scoped.readChunks?.('skills/read/references/source.md', (chunk) =>
          chunks.push(Buffer.from(chunk)),
        );
        expect(Buffer.concat(chunks).toString()).toBe('reference body');
        expect(scoped.fileSize?.('skills/read/references/source.md')).toBe(14);
        expect(() => agentPluginFilesAtPath(files, '../outside')).toThrow('plugin_archive_invalid');
        expect(() => agentPluginFilesAtPath(files, 'plugins/absent')).toThrow(
          'marketplace_plugin_path_missing',
        );
      },
    );
  });

  test('reads Git PAX paths and never materializes links', () => {
    const longPath = `skills/read/references/${'a'.repeat(105)}.md`;
    useArchive(
      [
        globalHeader(),
        rootHeader(),
        manifestRecord(),
        tarRecord(`${archiveRoot}/skills/read/SKILL.md`, '0', skill('read')),
        tarRecord('entry_pax_header', 'x', record('path', `${archiveRoot}/${longPath}`)),
        tarRecord('pax_file', '0', 'long path contents'),
        tarRecord(`${archiveRoot}/shortcut`, '2', '', 'plugin.json'),
      ],
      (path) => {
        const files = inspectArchive(path);
        expect([...files.keys()]).toEqual(['plugin.json', 'skills/read/SKILL.md', longPath]);
        expect(inspectAgentPluginPackage(files).skills.map(({ name }) => name)).toEqual(['read']);
      },
    );
  });

  test('rejects a mismatched or ambiguous root, commit or filesystem path', () => {
    const root = rootHeader();
    const correct = globalHeader();
    for (const entries of [
      [root],
      [tarRecord('pax_global_header', 'g', record('comment', 'main')), root],
      [correct, tarRecord(`different-${revision}/`, '5')],
      [correct, correct, root],
      [correct, root, correct],
      [correct, root, manifestRecord(), tarRecord(`${archiveRoot}/PLUGIN.JSON`, '0', 'other')],
      [correct, root, tarRecord(`${archiveRoot}/../out`, '0', 'outside')],
    ]) {
      useArchive(entries, (path) =>
        expect(() => inspectArchive(path)).toThrow('plugin_archive_invalid'),
      );
    }
    useArchive([correct, root, manifestRecord()], (path) =>
      expect(() => inspectArchive(path, 'f'.repeat(40))).toThrow('plugin_archive_invalid'),
    );
    expect(() => assertAgentPluginFilePath('skills/example/aux.md')).toThrow(
      'plugin_archive_invalid',
    );
    expect(() => assertAgentPluginFilePath('skills/example/SKILL.md')).not.toThrow();
  });

  test('reads a package beyond the former whole-archive and individual-file limits', () => {
    const file = Buffer.alloc(17 * 1024 * 1024, 65);
    useArchive(
      [
        globalHeader(),
        rootHeader(),
        manifestRecord(),
        ...Array.from({ length: 4 }, (_, i) =>
          tarRecord(`${archiveRoot}/asset-${i}.bin`, '0', file),
        ),
      ],
      (path) => {
        const files = inspectArchive(path);
        expect(files.fileSize?.('asset-0.bin')).toBe(file.length);
        expect(inspectAgentPluginPackage(files).manifest.name).toBe(manifest.name);
      },
    );
  });

  test('rejects a non-GitHub source and invalid ref before touching the filesystem', async () => {
    const opts = {
      profilePath: 'workspace-must-not-be-opened',
      signal: new AbortController().signal,
    };
    await expect(
      cloneGithubPlugin('https://git.example.org/Example/Repo', undefined, opts),
    ).rejects.toThrow('plugin_github_source_invalid');
    await expect(
      cloneGithubPlugin('Example/Repo', 'https://example.org/ref', opts),
    ).rejects.toThrow('plugin_github_ref_invalid');
    await expect(stageMarketplaceGitPlugin('file:///repo', undefined, opts)).rejects.toThrow(
      'marketplace_repository_invalid',
    );
    await expect(
      stageMarketplaceGitPlugin('https://user:pass@git.example.org/Repo', revision, opts),
    ).rejects.toThrow('marketplace_repository_invalid');
  });

  test.each([
    'missing',
    'unusable',
  ])('uses the pinned archive when Git is %s and releases the profile staging directory', (gitState) => {
    useArchive([globalHeader(), rootHeader(), manifestRecord()], (archive) => {
      const profile = dirname(archive);
      const git = join(profile, process.platform === 'win32' ? 'git.exe' : 'git');
      if (gitState === 'unusable') {
        if (process.platform === 'win32') {
          // where.exe rejects Git's CLI options and exits without touching the profile.
          copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), git);
        } else {
          writeFileSync(git, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
        }
      }
      const source = `
        import assert from 'node:assert/strict';
        import { readFileSync, readdirSync } from 'node:fs';
        import { gzipSync } from 'node:zlib';
        const [, module, profile, archive, revision, gitState] = process.argv;
        const { acquireGithubPlugin, readGitPluginArchive, stageMarketplaceGitPlugin } = await import(module);
        process.env.HTTPS_PROXY = process.env.https_proxy = 'http://127.0.0.1:1';
        const calls = [];
        const pkg = await acquireGithubPlugin('Example/Repo', revision, {
          profilePath: profile, signal: AbortSignal.timeout(10000),
          fetch: async (url, init) => {
            calls.push(url);
            assert.equal(init.credentials, 'omit');
            assert.equal(init.redirect, 'error');
            return new Response(gzipSync(readFileSync(archive)));
          },
        });
        try {
          assert.equal(pkg.revision, revision);
          assert.ok(pkg.files.has('plugin.json'));
          assert.deepEqual(calls, ['https://codeload.github.com/Example/Repo/tar.gz/' + revision]);
        } finally { await pkg.dispose(); }
        process.env.HTTPS_PROXY = process.env.https_proxy = '';
        const stage = await stageMarketplaceGitPlugin('Example/Repo', revision, {
          profilePath: profile, signal: AbortSignal.timeout(10000),
          fetch: async (url, init) => {
            assert.equal(url, 'https://codeload.github.com/example/repo/tar.gz/' + revision);
            assert.equal(init.credentials, 'omit');
            return new Response(gzipSync(readFileSync(archive)));
          },
        });
        try {
          assert.equal(stage.source, 'https://github.com/example/repo');
          assert.ok(readGitPluginArchive(stage.archive, revision, stage.archiveRoot, AbortSignal.timeout(10000)).files.has('plugin.json'));
        } finally { await stage.dispose(); }
        process.env.HTTPS_PROXY = process.env.https_proxy = 'http://127.0.0.1:1';
        await assert.rejects(stageMarketplaceGitPlugin('Example/Repo', revision, {
          profilePath: profile, signal: AbortSignal.timeout(10000),
          fetch: async () => { assert.fail('unexpected archive fallback while a Git proxy is configured'); },
        }), { message: gitState === 'missing' ? 'plugin_git_unavailable' : 'plugin_git_clone_failed' });
        const expected = gitState === 'unusable' ? [process.platform === 'win32' ? 'git.exe' : 'git', 'package.tar'] : ['package.tar'];
        assert.deepEqual(readdirSync(profile).sort(), expected);
      `;
      try {
        const result = Bun.spawnSync(
          [
            process.execPath,
            '-e',
            source,
            new URL('../../src/agent-plugin-github.ts', import.meta.url).href,
            profile,
            archive,
            revision,
            gitState,
          ],
          { env: { ...process.env, PATH: profile } },
        );
        expect(result.stderr.toString()).toBe('');
        expect(result.exitCode).toBe(0);
      } finally {
        if (gitState === 'unusable') unlinkSync(git);
      }
    });
  });
});
