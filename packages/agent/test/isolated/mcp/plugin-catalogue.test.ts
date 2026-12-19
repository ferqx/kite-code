import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ToolContext } from '../../../src/extensions';
import { createMcpAdapter, type PluginCatalogueQuery } from '../../../src/mcp';

const url = 'https://example.test/mcp';
const source =
  '---\nname: review\ndescription: Review a document\n---\n# Review\nRead the highlighted sections.';
const uri = 'skill://docs/review/SKILL.md';
const skill = {
  uri,
  frontmatter: { name: 'review', description: 'Review a document' },
  resources: [
    {
      uri,
      size: Buffer.byteLength(source),
      digest: `sha256:${createHash('sha256').update(source).digest('hex')}`,
    },
  ],
};
function fixture(
  mode:
    | 'modern'
    | 'skills-only'
    | 'legacy'
    | 'ordinary'
    | 'no-skills'
    | 'no-resources'
    | 'denied'
    | 'outage' = 'modern',
  limits?: Parameters<typeof createMcpAdapter>[0]['limits'],
  legacyVersion = '2025-11-25',
) {
  const state = {
    body: source,
    changed: false,
    dynamic: false,
    paged: false,
    invalidate: false,
    duplicate: false,
    disconnect: false,
  };
  const methods: string[] = [];
  const wire: { name: string; metadata: unknown; version: string | null; method: string | null }[] =
    [];
  const entry = () => (state.dynamic ? { ...skill, resources: 'dynamic' } : skill);
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    async fetch(_, init) {
      if (init?.method !== 'POST') return new Response(null, { status: 405 });
      const rpc = JSON.parse(String(init.body));
      const headers = new Headers(init.headers);
      methods.push(rpc.method);
      wire.push({
        name: rpc.method,
        metadata: rpc.params?._meta,
        version: headers.get('mcp-protocol-version'),
        method: headers.get('mcp-method'),
      });
      if (mode === 'denied' || mode === 'outage')
        return new Response(null, { status: mode === 'denied' ? 401 : 503 });
      const success = (payload: object) =>
        Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result:
            mode === 'legacy' || mode === 'ordinary'
              ? payload
              : { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...payload },
        });
      switch (rpc.method) {
        case 'server/discover':
          if (mode === 'legacy')
            return Response.json({
              jsonrpc: '2.0',
              id: rpc.id,
              error: { code: -32601, message: 'Method not found' },
            });
          return success({
            supportedVersions: ['2026-07-28'],
            capabilities: {
              ...(mode !== 'skills-only' && { tools: {} }),
              ...(mode !== 'no-resources' && { resources: {} }),
              ...(mode !== 'no-skills' && { extensions: { 'io.modelcontextprotocol/skills': {} } }),
            },
          });
        case 'initialize':
          return success({
            protocolVersion: legacyVersion,
            serverInfo: { name: 'legacy', version: '1' },
            capabilities: { tools: {} },
          });
        case 'notifications/initialized':
          return new Response(null, { status: 202 });
        case 'tools/list':
          return success({
            tools: Array.from({ length: 35 }, (_, i) => ({
              name: `tool_${i}`,
              description: `Description ${i}`,
              inputSchema: { type: 'object' },
              ...(i === 0
                ? { annotations: { readOnlyHint: true } }
                : i === 1
                  ? { annotations: { readOnlyHint: false } }
                  : {}),
            })),
          });
        case 'tools/call':
          expect(rpc.params.name).toBe('tool_0');
          expect(rpc.params.arguments).toEqual({ projectId: 'original' });
          return success({ content: [{ type: 'text', text: 'ok' }] });
        case 'resources/list':
          return success({ resources: [] });
        case 'skills/list':
          if (state.paged && !rpc.params?.cursor) {
            if (state.invalidate) adapter.invalidateCatalogue();
            return success({
              skills: state.duplicate ? [entry()] : [{ uri: 'skill://docs/incomplete/SKILL.md' }],
              nextCursor: 'more',
            });
          }
          if (state.paged) expect(rpc.params.cursor).toBe('more');
          return success({ skills: [entry()] });
        case 'skills/get':
          return success({
            skill: state.changed
              ? { ...entry(), frontmatter: { ...skill.frontmatter, description: 'Changed' } }
              : entry(),
          });
        case 'resources/read':
          if (state.disconnect) throw Error('connection lost');
          return success({ contents: [{ uri, mimeType: 'text/markdown', text: state.body }] });
        default:
          throw Error(`unrequested RPC ${rpc.method}`);
      }
    },
  });
  const adapter = createMcpAdapter({
    id: 'docs',
    limits,
    pluginDiscovery: mode !== 'ordinary',
    transport: { type: 'http', url },
    createTransport: async () => transport,
  });
  const scope = adapter.scope('w');
  const read = (query: PluginCatalogueQuery, connection = 'scope') =>
    adapter.readPluginCatalogue(query, connection, new AbortController().signal, () => {});
  async function open() {
    await scope.snapshotTools();
    const first = await read({ operation: 'tools' });
    if (first.kind !== 'tools' || !first.snapshot) throw Error('missing catalogue');
    return { ...first, snapshot: first.snapshot };
  }
  async function close() {
    await scope.release();
    await adapter.close();
  }
  return { state, methods, wire, open, close, read, adapter, scope };
}

test('modern plugin discovery reads cached tools and verified server skills without any tool call', async () => {
  const f = fixture();
  try {
    const first = await f.open();
    expect(f.methods).toEqual(['server/discover', 'tools/list']);
    expect(first.protocol).toBe('2026-07-28');
    expect(first.supportsSkills).toBe(true);
    expect(first.tools.slice(0, 3).map((t) => t.access)).toEqual(['read', 'write', 'unknown']);
    expect(first.tools[0]).toEqual({
      name: 'tool_0',
      description: 'Description 0',
      access: 'read',
    });
    expect(first.total).toBe(35);
    expect(first.next).toBe(32);
    const { snapshot } = first;
    expect(await f.read({ operation: 'tools', snapshot, start: 32 })).toMatchObject({
      next: null,
      total: 35,
    });
    await expect(f.read({ operation: 'skills', snapshot }, 'other')).rejects.toThrow(
      'mcp_plugin_catalogue_unavailable',
    );
    expect(f.methods).toHaveLength(2);
    const listing = await f.read({ operation: 'skills', snapshot });
    if (listing.kind !== 'skills') throw Error('missing skills');
    expect(listing.invalid).toBe(0);
    expect(listing.skills).toEqual([
      {
        id: expect.stringMatching(/^[a-f0-9]{64}$/),
        name: 'review',
        description: 'Review a document',
        dynamic: false,
      },
    ]);
    await expect(f.read({ operation: 'skill', snapshot, skillId: 'a'.repeat(64) })).rejects.toThrow(
      'mcp_plugin_catalogue_unavailable',
    );
    const skillId = listing.skills[0]!.id;
    const other = await f.read({ operation: 'tools' }, 'other');
    if (other.kind !== 'tools' || !other.snapshot) throw Error('missing second snapshot');
    await expect(
      f.read({ operation: 'skill', snapshot: other.snapshot, skillId }, 'other'),
    ).rejects.toThrow('mcp_plugin_catalogue_unavailable');
    expect(f.methods.at(-1)).toBe('skills/list');
    const body = await f.read({ operation: 'skill', snapshot, skillId });
    expect(body).toMatchObject({ verified: true, body: expect.stringContaining('# Review') });
    expect(f.methods).toEqual([
      'server/discover',
      'tools/list',
      'skills/list',
      'skills/get',
      'resources/read',
    ]);
    for (const row of f.wire) {
      expect(row.metadata).toMatchObject({
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      });
      expect(row.method).toBe(row.name);
      expect(row.version).toBe('2026-07-28');
    }
    f.state.changed = true;
    await expect(f.read({ operation: 'skill', snapshot, skillId })).rejects.toThrow(
      'mcp_plugin_skill_changed',
    );
    expect(f.methods.at(-1)).toBe('skills/get');
    f.state.changed = false;
    f.state.body = source.replace('Read', 'Edit');
    await expect(f.read({ operation: 'skill', snapshot, skillId })).rejects.toBeDefined();
    f.adapter.invalidateCatalogue();
    await expect(f.read({ operation: 'skills', snapshot })).rejects.toBeDefined();
    expect(f.methods).not.toContain('tools/call');
  } finally {
    await f.close();
  }
});

const legacyVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];

for (const version of legacyVersions) {
  test(`ordinary ${version} connections use initialize without probing or exposing the plugin catalogue`, async () => {
    const f = fixture('ordinary', undefined, version);
    try {
      const [tool] = await f.scope.snapshotTools();
      await expect(f.read({ operation: 'tools' })).rejects.toThrow(
        'mcp_plugin_catalogue_unavailable',
      );
      const result = await tool!.execute({ projectId: 'original' }, {
        signal: new AbortController().signal,
      } as ToolContext);
      expect(result.outcome).toBe('succeeded');
      expect(f.methods).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/call',
      ]);
      expect(f.wire.at(-1)?.version).toBe(version);
    } finally {
      await f.close();
    }
  });
}

for (const version of ['2026-07-28', ...legacyVersions]) {
  test(`a managed ${version} connection preserves a single explicit tool dispatch after inspection`, async () => {
    const modern = version === '2026-07-28';
    const f = fixture(modern ? 'modern' : 'legacy', undefined, version);
    try {
      const catalogue = await f.open();
      expect(catalogue.protocol).toBe(version);
      expect(catalogue.supportsSkills).toBe(modern);
      expect(f.methods).toEqual(
        modern
          ? ['server/discover', 'tools/list']
          : ['server/discover', 'initialize', 'notifications/initialized', 'tools/list'],
      );
      const tool = f.scope.getCachedTools()[0]!;
      const result = await tool.execute({ projectId: 'original' }, {
        signal: new AbortController().signal,
      } as ToolContext);
      expect(result.outcome).toBe('succeeded');
      expect(f.methods.filter((m) => m === 'tools/call')).toHaveLength(1);
      expect(f.wire.at(-1)?.version).toBe(catalogue.protocol);
    } finally {
      await f.close();
    }
  });
}

test('paged skill listings skip invalid entries, enforce scope limits and retire old choices on failure', async () => {
  for (const limit of [2, 1]) {
    const f = fixture('skills-only', { maxItems: limit });
    try {
      const { snapshot } = await f.open();
      const initial = await f.read({ operation: 'skills', snapshot });
      if (initial.kind !== 'skills') throw Error('missing skills');
      const skillId = initial.skills[0]!.id;
      f.state.paged = true;
      const next = f.read({ operation: 'skills', snapshot });
      if (limit === 2) {
        expect(await next).toMatchObject({ kind: 'skills', invalid: 1, skills: initial.skills });
      } else {
        await expect(next).rejects.toThrow('mcp_plugin_catalogue_unavailable');
        await expect(f.read({ operation: 'skill', snapshot, skillId })).rejects.toThrow(
          'mcp_plugin_catalogue_unavailable',
        );
      }
      expect(f.methods).toEqual(['server/discover', 'skills/list', 'skills/list', 'skills/list']);
    } finally {
      await f.close();
    }
  }
});

test('dynamic skills are identified and their content is never reported as digest-verified', async () => {
  const f = fixture();
  f.state.dynamic = true;
  try {
    const { snapshot } = await f.open();
    const result = await f.read({ operation: 'skills', snapshot });
    if (result.kind !== 'skills') throw Error('missing skills');
    expect(result.skills[0]?.dynamic).toBe(true);
    expect(
      await f.read({ operation: 'skill', snapshot, skillId: result.skills[0]!.id }),
    ).toMatchObject({ verified: false });
  } finally {
    await f.close();
  }
});

for (const mode of ['legacy', 'no-skills', 'no-resources'] as const)
  test(`no Skills requests on ${mode} services`, async () => {
    const f = fixture(mode);
    try {
      const { snapshot, supportsSkills } = await f.open();
      expect(supportsSkills).toBe(false);
      await expect(f.read({ operation: 'skills', snapshot })).rejects.toBeDefined();
      expect(f.methods).toEqual(
        mode === 'legacy'
          ? ['server/discover', 'initialize', 'notifications/initialized', 'tools/list']
          : ['server/discover', 'tools/list'],
      );
    } finally {
      await f.close();
    }
  });
for (const mode of ['denied', 'outage'] as const)
  test(`discovery ${mode} cannot trigger legacy initialization`, async () => {
    const f = fixture(mode);
    try {
      await expect(f.open()).rejects.toBeDefined();
      expect(f.methods).toEqual(['server/discover']);
    } finally {
      await f.close();
    }
  });

test('skills-only servers never receive an unsupported tools/list', async () => {
  const f = fixture('skills-only');
  try {
    const info = await f.open();
    expect(info.total).toBe(0);
    expect(info.supportsSkills).toBe(true);
    await f.read({ operation: 'skills', snapshot: info.snapshot });
    expect(f.methods).toEqual(['server/discover', 'skills/list']);
  } finally {
    await f.close();
  }
});

test('a silent older STDIO server gets one legacy handshake on the same channel', async () => {
  const seen: string[] = [];
  let starts = 0;
  const channel: import('@modelcontextprotocol/client').Transport = {
    async start() {
      starts++;
    },
    async send(message) {
      if (!('method' in message)) return;
      seen.push(message.method);
      if (message.method === 'server/discover' || !('id' in message)) return;
      const result =
        message.method === 'initialize'
          ? {
              protocolVersion: '2025-11-25',
              serverInfo: { name: 'legacy', version: '1' },
              capabilities: { tools: {} },
            }
          : { tools: [] };
      queueMicrotask(() => channel.onmessage?.({ jsonrpc: '2.0', id: message.id, result }));
    },
    async close() {
      channel.onclose?.();
    },
  };
  const adapter = createMcpAdapter({
    id: 'legacy',
    pluginDiscovery: true,
    transport: { type: 'stdio', command: process.execPath, cwd: process.cwd(), args: [], env: {} },
    createTransport: async () => channel,
    initializeTimeoutMs: 300,
  });
  const scope = adapter.scope('legacy');
  try {
    expect(await scope.snapshotTools()).toEqual([]);
    expect(starts).toBe(1);
    expect(seen).toEqual([
      'server/discover',
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
  } finally {
    await scope.release();
    await adapter.close();
  }
});

test.each([
  'invalidate',
  'limit',
  'duplicate',
  'credential',
] as const)('Run Skills check each page before continuing (%s)', async (mode) => {
  const f = fixture('skills-only', { maxItems: mode === 'limit' ? 1 : 4 });
  try {
    await f.open();
    f.state.paged = true;
    f.state.invalidate = mode === 'invalidate';
    f.state.duplicate = mode === 'duplicate';
    const reader = f.adapter.captureSkillReader()!;
    const result = reader.list(AbortSignal.timeout(3000), {
      attempted: false,
      unconfirmed: false,
      async assertFresh() {
        if (mode === 'credential' && f.methods.includes('skills/list'))
          throw Error('credential_expired');
      },
    });
    if (mode === 'duplicate') expect(await result).toEqual([]);
    else
      await expect(result).rejects.toThrow(
        mode === 'invalidate'
          ? 'mcp_catalogue_stale'
          : mode === 'limit'
            ? 'mcp_catalogue_limit'
            : 'credential_expired',
      );
    expect(f.methods.filter((m) => m === 'skills/list')).toHaveLength(mode === 'duplicate' ? 2 : 1);
  } finally {
    await f.close();
  }
});

test('an empty resource directory does not hide paged Skills and a lost file reply remains unconfirmed', async () => {
  const f = fixture('skills-only');
  try {
    await f.open();
    expect(await f.scope.listResources()).toEqual([]);
    f.state.paged = true;
    const reader = f.adapter.captureSkillReader()!;
    const attempt = { attempted: false, unconfirmed: false, async assertFresh() {} };
    const signal = AbortSignal.timeout(3000);
    const [skill] = await reader.list(signal, attempt);
    expect(skill?.uri).toBe(uri);
    const loaded = await reader.read({ skill: skill! }, signal, attempt);
    expect(loaded.verified).toBe(true);
    expect(attempt.unconfirmed).toBe(false);
    f.state.disconnect = true;
    await expect(reader.read({ skill: skill! }, signal, attempt)).rejects.toThrow();
    expect(attempt.unconfirmed).toBe(true);
    expect(f.methods).toEqual([
      'server/discover',
      'resources/list',
      'skills/list',
      'skills/list',
      'skills/get',
      'resources/read',
      'skills/get',
      'resources/read',
    ]);
  } finally {
    await f.close();
  }
});
