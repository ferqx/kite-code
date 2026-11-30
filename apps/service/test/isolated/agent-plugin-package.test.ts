import { describe, expect, test } from 'bun:test';
import { gzipSync } from 'node:zlib';
import { acquireGithubPlugin, assertAgentPluginFilePath } from '../../src/agent-plugin-github';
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

  test('qualifies only supported HTTPS Streamable HTTP and never emits configured headers', () => {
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
            old: { type: 'sse', url: 'https://example.com/events' },
          },
        },
      }),
    );
    expect(description.mcp).toEqual([
      { name: 'remote', transport: 'streamable-http', endpoint: 'https://example.com/mcp' },
      { name: 'header', transport: 'streamable-http' },
      { name: 'stdio', transport: 'stdio' },
      { name: 'old', transport: 'sse' },
    ]);
    expect(description.diagnostics).toEqual([
      { code: 'plugin_mcp_entry_invalid', component: 'invalid' },
      { code: 'plugin_mcp_entry_invalid', component: 'ambiguous' },
      { code: 'plugin_mcp_headers_unsupported', component: 'header' },
      { code: 'plugin_mcp_transport_unsupported', component: 'stdio' },
      { code: 'plugin_mcp_transport_unsupported', component: 'old' },
    ]);
  });
});

function tarRecord(path: string, type: string, content = '', link = '') {
  const body = Buffer.from(content);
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

const archive = (...entries: Buffer[]) =>
  gzipSync(
    Buffer.concat([
      tarRecord('pax_global_header', 'g', record('comment', revision)),
      tarRecord(`${archiveRoot}/`, '5'),
      ...entries,
      Buffer.alloc(1024),
    ]),
  );

function fetchFixture(archiveBytes: Uint8Array, archiveHeaders?: HeadersInit) {
  const calls: { url: string; options: RequestInit | undefined }[] = [];
  const fake = async (input: string | URL | Request, options?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, options });
    if (url.includes('codeload.github.com'))
      return new Response(Buffer.from(archiveBytes), { headers: archiveHeaders });
    if (url.includes('/commits/')) return Response.json({ sha: revision });
    throw Error('unexpected_url');
  };
  return { fetch: fake, calls };
}

describe('public, pinned GitHub package download', () => {
  test('accepts Git archive PAX and does not materialize link entries', async () => {
    const longPath = `skills/read/references/${'a'.repeat(105)}.md`;
    const f = fetchFixture(
      archive(
        tarRecord(`${archiveRoot}/plugin.json`, '0', JSON.stringify(manifest)),
        tarRecord(`${archiveRoot}/skills/read/SKILL.md`, '0', skill('read')),
        tarRecord('entry_pax_header', 'x', record('path', `${archiveRoot}/${longPath}`)),
        tarRecord('pax_file', '0', 'long path contents'),
        tarRecord(`${archiveRoot}/shortcut`, '2', '', 'plugin.json'),
      ),
    );
    const result = await acquireGithubPlugin('https://github.com/Example/Repo', revision, f);
    expect(result.source).toBe('Example/Repo');
    expect(result.revision).toBe(revision);
    expect([...result.files.keys()]).toEqual(['plugin.json', 'skills/read/SKILL.md', longPath]);
    expect(inspectAgentPluginPackage(result.files).skills.map((item) => item.name)).toEqual([
      'read',
    ]);
    expect(f.calls.map(({ url }) => url)).toEqual([
      `https://codeload.github.com/Example/Repo/tar.gz/${revision}`,
    ]);
    for (const { options } of f.calls) {
      expect(options?.redirect).toBe('error');
      expect(options?.credentials).toBe('omit');
      expect(new Headers(options?.headers).has('authorization')).toBe(false);
    }
  });

  test('resolves default branch and acquires the exact preview bytes in the same HEAD archive', async () => {
    const f = fetchFixture(
      gzipSync(
        Buffer.concat([
          tarRecord('pax_global_header', 'g', record('comment', revision)),
          tarRecord('repo-HEAD/', '5'),
          tarRecord('repo-HEAD/plugin.json', '0', JSON.stringify(manifest)),
          Buffer.alloc(1024),
        ]),
      ),
    );
    const result = await acquireGithubPlugin('Example/Repo', ' ', f);
    expect(result.revision).toBe(revision);
    expect(inspectAgentPluginPackage(result.files).manifest).toEqual({ name: manifest.name });
    expect(f.calls.map(({ url }) => url)).toEqual([
      'https://codeload.github.com/Example/Repo/tar.gz/HEAD',
    ]);
  });

  test('rejects HEAD archives without one valid initial commit and an exact repo-HEAD root', async () => {
    const correct = tarRecord('pax_global_header', 'g', record('comment', revision));
    const malformed = tarRecord('pax_global_header', 'g', record('comment', 'main'));
    const root = tarRecord('repo-HEAD/', '5');
    for (const entries of [
      [root],
      [malformed, root],
      [correct, tarRecord('another-HEAD/', '5')],
      [correct, correct, root],
      [correct, root, correct],
    ]) {
      const f = fetchFixture(gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])));
      await expect(acquireGithubPlugin('Example/Repo', undefined, f)).rejects.toThrow(
        'plugin_archive_invalid',
      );
      expect(f.calls).toHaveLength(1);
    }
  });

  test('pins a named revision without fetching user-controlled endpoints', async () => {
    const f = fetchFixture(
      archive(tarRecord(`${archiveRoot}/plugin.json`, '0', JSON.stringify(manifest))),
    );
    await acquireGithubPlugin('Example/Repo', 'release/v1', f);
    expect(f.calls.map(({ url }) => url)).toEqual([
      'https://api.github.com/repos/Example/Repo/commits/release%2Fv1',
      `https://codeload.github.com/Example/Repo/tar.gz/${revision}`,
    ]);
    await expect(
      acquireGithubPlugin('https://git.example.com/Example/Repo', undefined, f),
    ).rejects.toThrow('plugin_github_source_invalid');
    await expect(acquireGithubPlugin('Example/Repo', 'https://example.com', f)).rejects.toThrow(
      'plugin_github_ref_invalid',
    );
    expect(f.calls).toHaveLength(2);
  });

  test('rejects ambiguous archive names instead of letting a platform resolve duplicates', async () => {
    const f = fetchFixture(
      archive(
        tarRecord(`${archiveRoot}/plugin.json`, '0', JSON.stringify(manifest)),
        tarRecord(`${archiveRoot}/PLUGIN.JSON`, '0', 'a different file'),
      ),
    );
    await expect(acquireGithubPlugin('Example/Repo', 'main', f)).rejects.toThrow(
      'plugin_archive_invalid',
    );
    expect(() => assertAgentPluginFilePath('skills/example/aux.md')).toThrow(
      'plugin_archive_invalid',
    );
    expect(() => assertAgentPluginFilePath('skills/example/SKILL.md')).not.toThrow();
  });

  test('rejects an over-limit download at response admission', async () => {
    const f = fetchFixture(archive(), { 'content-length': '16777217' });
    await expect(acquireGithubPlugin('Example/Repo', 'main', f)).rejects.toThrow(
      'plugin_github_download_limit',
    );
  });

  test('checks exact archive identity when a full SHA needs no REST resolution', async () => {
    const good = fetchFixture(
      archive(tarRecord(`${archiveRoot}/plugin.json`, '0', JSON.stringify(manifest))),
    );
    expect((await acquireGithubPlugin('Example/Repo', revision.toUpperCase(), good)).revision).toBe(
      revision,
    );
    expect(good.calls.map(({ url }) => url)).toEqual([
      `https://codeload.github.com/Example/Repo/tar.gz/${revision}`,
    ]);
    const mismatched = fetchFixture(
      gzipSync(
        Buffer.concat([
          tarRecord('pax_global_header', 'g', record('comment', revision)),
          tarRecord(`other-${revision}/`, '5'),
          Buffer.alloc(1024),
        ]),
      ),
    );
    await expect(acquireGithubPlugin('Example/Repo', revision, mismatched)).rejects.toThrow(
      'plugin_archive_invalid',
    );
  });
});
