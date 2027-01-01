import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const result = await read();
    if (result !== null) return result;
    if (Date.now() > deadline) throw new Error('mcp_parallel_connect_deadline');
    await Bun.sleep(5);
  }
}

const servers = ['ap-inventory-a', 'ap-inventory-b'];
const missingSource = `mcp-${'f'.repeat(64)}`;
async function fixture(withHeaders = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-parallel-mcp-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  let connections = 0;
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { id?: number; method: string };
      if (body.id === undefined) return new Response(null, { status: 202 });
      let result: unknown;
      if (body.method === 'server/discover') {
        connections++;
        result = { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } };
      } else if (body.method === 'tools/list') {
        result = {
          tools: [
            {
              name: 'inventory_get',
              description: 'Read one synthetic record',
              annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
              inputSchema: {
                type: 'object',
                properties: { record: { type: 'string', enum: ['R01', 'R02'] } },
                required: ['record'],
                additionalProperties: false,
              },
            },
          ],
        };
      } else throw Error(`unexpected synthetic operation: ${body.method}`);
      return Response.json({
        jsonrpc: '2.0',
        id: body.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...(result as object) },
      });
    },
  });
  const sourcePath = join(profile.profilePath, 'mcp.json');
  writeFileSync(
    sourcePath,
    JSON.stringify({
      mcpServers: Object.fromEntries(
        servers.map((id) => [
          id,
          {
            type: 'http',
            url: new URL(id, remote.url).href,
            ...(withHeaders ? { headers: { 'x-workspace': 'fixture-only' } } : {}),
          },
        ]),
      ),
    }),
  );
  let step = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = await request.json();
      const text = JSON.stringify(body.messages);
      const current = step++;
      let calls: { name: string; input: unknown }[] = [];
      if (current === 0) calls = [{ name: 'search_tools', input: { type: 'source' } }];
      else if (current === 1) {
        const ids = [...new Set(text.match(/mcp-[a-f0-9]{64}/g))];
        expect(ids).toHaveLength(2);
        calls = [...ids, missingSource].map((id) => ({
          name: 'search_tools',
          input: { server_id: id, query: 'inventory_get' },
        }));
      }
      const chunk = {
        id: 'reply',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'local',
        choices: [
          {
            index: 0,
            delta: calls.length
              ? {
                  tool_calls: calls.map((call, index) => ({
                    index,
                    id: `call-${current}-${index}`,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.input) },
                  })),
                }
              : { content: 'done' },
            finish_reason: null,
          },
        ],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    configurationPath,
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          models: { local: {} },
        },
      },
      agent: {},
    }),
  );
  const host = createDefaultProcessConfiguration({
    hostConfiguration: { configuration: { tools: [{ id: 'mcp.connect' }] } },
    userConfigurationPath: configurationPath,
    profile,
    mcpSources: { http: { allowLoopbackForTests: true } },
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    extensions: host.extensions,
    permissions: host.permissions!,
    resolveRunConfiguration: host.resolveRunConfiguration,
  });
  host.permissionManagement?.(runtime);
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'fixture',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    expectedStoreId,
    sessionId: 'a',
    commandId: 'create-a',
    subjectId: 'user',
    workspaceId: 'w',
    title: 'fixture',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId,
    sessionId: 'a',
    subjectId: 'user',
    workspaceId: 'w',
    mode: 'auto',
    trusted: true,
  });
  return {
    runtime,
    store,
    expectedStoreId,
    sourcePath,
    get connections() {
      return connections;
    },
    async run() {
      return runtime.submitCommand({
        expectedStoreId,
        sessionId: 'a',
        subjectId: 'user',
        commandId: 'connect-a',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'local'),
          content: 'Read both synthetic inventories only; do not modify data.',
        },
      });
    },
    async pending() {
      return until(
        async () =>
          (await store.listInteractions({ expectedStoreId, sessionId: 'a', state: 'pending' }))
            .interactions[0] ?? null,
      );
    },
    async approve(
      card: Awaited<ReturnType<typeof runtime.listInteractions>>['interactions'][number],
    ) {
      await runtime.answerInteraction({
        expectedStoreId,
        subjectId: 'user',
        commandId: `answer-${card.id}`,
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: {
          kind: 'approval',
          decision: 'approve',
          optionId: (card.request as { options: { optionId: string }[] }).options[0]!.optionId,
        },
      });
    },
    async close() {
      await runtime.close();
      remote.stop(true);
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

for (const outcome of ['approve', 'deny', 'changed', 'revoked', 'sibling'] as const)
  test(`same-step distinct MCP connection approvals survive sibling catalogue publication (${outcome})`, async () => {
    const f = await fixture();
    try {
      await f.run();
      const cards = await until(async () => {
        const rows = (
          await f.store.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 'a',
            state: 'pending',
          })
        ).interactions;
        return rows.length === 2 ? rows : null;
      });
      const first = cards[1]!,
        second = cards[0]!;
      expect(f.connections).toBe(0);
      expect(first.definitionId).toBe('mcp.connect');
      await f.approve(first);
      expect((await f.pending()).id).toBe(second.id);
      expect(second.definitionId).toBe('mcp.connect');
      expect(second.executionId).not.toBe(first.executionId);
      await until(async () =>
        (await f.store.getExecution(first.executionId))?.status === 'succeeded' ? true : null,
      );
      expect(f.connections).toBe(1);
      expect((await f.pending()).id).toBe(second.id);
      const proceed = outcome === 'approve' || outcome === 'sibling';
      if (outcome === 'sibling' || outcome === 'changed' || outcome === 'revoked') {
        const target = (
          await f.store.getExecution((outcome === 'sibling' ? first : second).executionId)
        )?.input as {
          serverId: string;
        };
        const listing = (await f.store.listExecutions('a')).find(
          (r) => r.definitionId === 'mcp.sources.list',
        );
        const row = JSON.parse((listing?.result as { content: string }).content).items.find(
          (entry: { id?: string; serverId?: string }) =>
            (entry.id ?? entry.serverId) === target.serverId,
        );
        expect(row?.name).toBeDefined();
        const config = JSON.parse(readFileSync(f.sourcePath, 'utf8'));
        if (outcome === 'revoked') delete config.mcpServers[row.name];
        else config.mcpServers[row.name].url += '/changed';
        writeFileSync(f.sourcePath, JSON.stringify(config));
      }
      if (outcome === 'deny')
        await f.runtime.answerInteraction({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'user',
          commandId: 'deny-second',
          presentationSessionId: second.presentationSessionId,
          interactionId: second.id,
          expectedRevision: second.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
      else await f.approve(second);
      await f.runtime.waitForCommand('connect-a', { timeoutMs: 9000 });
      const records = [
        await f.store.getExecution(first.executionId),
        await f.store.getExecution(second.executionId),
      ];
      expect(records[0]?.status).toBe('succeeded');
      expect(records[0]?.authorization?.dispatched).toBe(true);
      expect(records[0]?.input).not.toEqual(records[1]?.input);
      expect(records[1]?.status).toBe(proceed ? 'succeeded' : 'failed');
      expect(records[1]?.authorization?.dispatched ?? false).toBe(proceed);
      expect(f.connections).toBe(proceed ? 2 : 1);
      const rows = await f.store.listExecutions('a');
      const unknown = rows.filter(
        (row) =>
          ((row.input as { serverId?: string; server_id?: string }).serverId ??
            (row.input as { serverId?: string; server_id?: string }).server_id) === missingSource,
      );
      expect(unknown).toHaveLength(1);
      expect(unknown[0]?.status).toBe('failed');
      expect(unknown[0]?.authorization?.dispatched ?? false).toBe(false);
      expect(
        rows.filter(
          (row) => row.definitionId === 'mcp.source.connection' && row.authorization?.dispatched,
        ),
      ).toHaveLength(proceed ? 2 : 1);
    } finally {
      await f.close();
    }
  }, 20000);

test('two header-bound endpoints preserve independent consent while each Tool covers its own Job', async () => {
  const f = await fixture(true);
  try {
    await f.run();
    const pendingPair = async (definitionId: string) =>
      until(async () => {
        const rows = (
          await f.store.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 'a',
            state: 'pending',
          })
        ).interactions;
        return rows.length === 2 && rows.every((r) => r.definitionId === definitionId)
          ? rows
          : null;
      });
    const parents = await pendingPair('mcp.connect');
    expect(f.connections).toBe(0);
    await f.approve(parents[1]!);
    await until(async () =>
      (await f.store.getExecution(parents[1]!.executionId))?.status === 'succeeded' ? true : null,
    );
    expect(f.connections).toBe(1);
    expect((await f.pending()).id).toBe(parents[0]!.id);
    await f.approve(parents[0]!);
    await f.runtime.waitForCommand('connect-a', { timeoutMs: 9000 });
    for (const parent of parents)
      expect((await f.store.getExecution(parent.executionId))?.status).toBe('succeeded');
    expect(f.connections).toBe(2);
  } finally {
    await f.close();
  }
}, 20000);
