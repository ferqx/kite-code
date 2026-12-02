import { describe, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  assertAgentPluginFilePath,
  cloneGithubPlugin,
  readGitPluginArchive,
} from '../../src/agent-plugin-github';
import { inspectAgentPluginPackage } from '../../src/agent-plugin-package';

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
        const { acquireGithubPlugin } = await import(module);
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
