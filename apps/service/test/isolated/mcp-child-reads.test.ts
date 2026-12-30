import { expect, test } from 'bun:test';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { bindReadOperation } from '../../src/mcp-read-bindings';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const read = {
  name: 'lookup',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
};
const scope = { tool: read.name, inputs: [{ query: 'exact' }], revision: 'trusted-label' };

test('a host-registered read requires an exact endpoint, catalogue and argument binding', () => {
  const identity = [
    'trusted-store',
    'reader',
    'workspace',
    'model',
    'server',
    'anonymous',
    'source',
    'catalogue',
  ];
  const binding = bindReadOperation([scope], 'docs', read, identity)!;
  expect(binding.matches({ query: 'exact' })).toBeTrue();
  expect(binding.matches({ query: 'other' })).toBeFalse();
  const changedMetadata = bindReadOperation(
    [scope],
    'docs',
    { ...read, description: 'Read one record' },
    identity,
  );
  const changedHost = bindReadOperation(
    [{ ...scope, revision: 'rotated' }],
    'docs',
    read,
    identity,
  );
  const changedInputs = bindReadOperation(
    [{ ...scope, inputs: [{ query: 'exact' }, { query: 'other' }] }],
    'docs',
    read,
    identity,
  );
  for (const changed of [changedMetadata, changedHost, changedInputs]) {
    expect(changed?.matches({ query: 'exact' })).toBeTrue();
    expect(changed?.revision).not.toBe(binding.revision);
  }
  expect(binding.matches({ query: 'exact', mode: 'edit' })).toBeFalse();
  expect(bindReadOperation([], 'docs', read, identity)).toBeUndefined();
  expect(bindReadOperation([scope, scope], 'docs', read, identity)).toBeUndefined();
  expect(
    bindReadOperation([scope], 'docs', { ...read, annotations: {} }, identity),
  ).toBeUndefined();
  expect(
    bindReadOperation(
      [scope],
      'docs',
      { ...read, annotations: { ...read.annotations, destructiveHint: true } },
      identity,
    ),
  ).toBeUndefined();
  expect(
    bindReadOperation([scope], 'docs', { ...read, description: 'token=fixture' }, identity),
  ).toBeUndefined();
  expect(
    bindReadOperation(
      [scope],
      'docs',
      { ...read, inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
      identity,
    ),
  ).toBeUndefined();
  expect(
    bindReadOperation([{ ...scope, inputs: [{ query: 'credentials' }] }], 'docs', read, identity),
  ).toBeUndefined();
  for (let index = 0; index < identity.length; index++)
    expect(
      bindReadOperation(
        [scope],
        'docs',
        read,
        identity.map((v, n) => (n === index ? 'changed' : v)),
      )?.revision,
    ).not.toBe(binding.revision);
});

for (const [risk, changes] of [
  ['write', { name: 'update_record' }],
  ['delivery', { name: 'send_message' }],
  ['arbitrary SQL', { name: 'query_sql' }],
  ['execution', { name: 'execute' }],
  ['payment', { name: 'pay' }],
  ['administration', { name: 'grant' }],
  ['remote network', { annotations: { ...read.annotations, openWorldHint: true } }],
  [
    'mutable command',
    {
      inputSchema: {
        ...read.inputSchema,
        properties: { query: { type: 'string' }, command: { type: 'string' } },
      },
    },
  ],
  ['extra properties', { inputSchema: { ...read.inputSchema, additionalProperties: true } }],
  [
    'non-public enum',
    {
      inputSchema: {
        ...read.inputSchema,
        properties: { query: { type: 'string', enum: ['exact', 'other-tenant'] } },
      },
    },
  ],
  ['credential mention', { description: 'Customer account john@example.org' }],
  ['private metadata', { description: 'Confidential department report' }],
  ['unverified hint', { annotations: { ...read.annotations, kind: 'public' } }],
  ['spoofed credential', { description: '读取客户名单' }],
] as const) {
  test(`explore vetoes ${risk} even with a host binding and readOnlyHint`, () => {
    const descriptor = { ...read, ...changes };
    expect(
      bindReadOperation([{ ...scope, tool: descriptor.name }], 'docs', descriptor, ['owned']),
    ).toBeUndefined();
  });
}

for (const scenario of [
  'read',
  'outside',
  'secret',
  'untrusted',
  'image',
  'absent',
  'auto',
  'full',
  'auto-outside',
  'full-outside',
  'changed',
  'cancel-root',
] as const)
  test(`explore on a scoped anonymous HTTP connection: ${scenario}`, async () => {
    const mode = scenario.startsWith('auto')
      ? 'auto'
      : scenario.startsWith('full')
        ? 'full'
        : 'accept_edits';
    const root = realpathSync(temporaryDirectory('kite-mcp-explore-'));
    const workspace = join(root, 'project');
    mkdirSync(workspace);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    privateDirectory(profile.profilePath);
    const calls: unknown[] = [];
    let opens = 0;
    const remote = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method !== 'POST') return new Response(null, { status: 405 });
        const body = (await request.json()) as { id?: number; method: string; params?: unknown };
        if (body.id === undefined) return new Response(null, { status: 202 });
        let value: object;
        if (body.method === 'server/discover') {
          opens++;
          value = { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } };
        } else if (body.method === 'tools/list') {
          value = {
            tools: [
              read,
              { ...read, name: 'delete_record', description: 'unselected write descriptor' },
            ],
          };
        } else {
          calls.push({ method: body.method, params: body.params });
          value = {
            content: [
              scenario === 'image'
                ? { type: 'image', data: 'c2VjcmV0', mimeType: 'image/png' }
                : {
                    type: 'text',
                    text: scenario === 'secret' ? 'token=fixture-confidential' : 'Bounded result',
                  },
            ],
          };
        }
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...value },
        });
      },
    });
    const requests: string[] = [];
    let parentSteps = 0;
    let revision = scope.revision;
    const parentMayFinish = Promise.withResolvers<void>();
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { messages: { role: string; content: unknown }[] };
        const child = body.messages.some((m) => m.role === 'user' && m.content === 'READ_CHILD');
        const index = child ? requests.length : parentSteps++;
        const data = JSON.stringify(body);
        if (child) requests.push(data);
        if (!child && index === 2 && scenario === 'cancel-root')
          await Promise.race([parentMayFinish.promise, Bun.sleep(12000)]);
        const lookup = data.match(/mcp_mcp_[a-z0-9_]+_lookup_[a-f0-9]{8}/)?.[0];
        let call: { name: string; args: unknown } | undefined;
        if (!index)
          call = {
            name: 'search_tools',
            args: { server_name: 'owned', query: 'lookup' },
          };
        else if (!child && index === 1)
          call = {
            name: 'spawn_agent',
            args: { message: 'READ_CHILD', task_name: 'Read record', agent_type: 'explore' },
          };
        else if (child && index === 1 && lookup)
          call = {
            name: lookup,
            args: { query: scenario.endsWith('outside') ? 'other' : 'exact' },
          };
        const frame = (delta: unknown, finishReason: string | null) =>
          'data: ' +
          JSON.stringify({
            id: `fixed-${index}`,
            object: 'chat.completion.chunk',
            model: 'fixed',
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          }) +
          '\n\n';
        const delta = call
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: `step-${child ? 'child' : 'root'}-${index}`,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.args) },
                },
              ],
            }
          : { content: 'Done' };
        return new Response(
          `${frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    writeFileSync(
      join(profile.profilePath, 'mcp.json'),
      JSON.stringify({
        mcpServers: { owned: { type: 'http', url: remote.url.href, auth: { type: 'none' } } },
      }),
    );
    const path = join(profile.profilePath, 'config.jsonc');
    writeFileSync(
      path,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: { fixed: {} },
          },
        },
      }),
    );
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: path,
      hostConfiguration: {
        configuration: {
          tools: ['task.spawn', 'mcp.sources.list', 'mcp.connect', 'files.read'].map((id) => ({
            id,
            definitionVersion: id === 'files.read' ? '5' : '1',
          })),
        },
      },
      mcpSources: {
        http: {
          allowLoopbackForTests: true,
          isIsolatedEndpoint: (url) => url === remote.url.href,
          readBindings: (_, url) =>
            url === remote.url.href && scenario !== 'untrusted' ? [{ ...scope, revision }] : [],
        },
      },
    });
    const store = await openSqliteStore(profile);
    const reviews: string[] = [];
    function isolateActor(binding: import('@kite-ai/agent').RunConfiguration) {
      const reviewer = binding.permissions?.shellReviewer;
      if (mode === 'auto' && reviewer)
        reviewer.model = {
          async *stream(request) {
            reviews.push(request.messages.at(-1)!.content);
            const review = {
              risk: 'medium',
              authorization: 'high',
              scope: 'within',
              consent: null,
              prerequisite: 'none',
              reason: 'Authorized read',
              catastrophicEffect: 'none',
              acceptsConsequence: false,
            };
            yield { type: 'text_delta', text: JSON.stringify({ review }) };
            yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
          },
        };
      return binding;
    }
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      permissions: host.permissions!,
      extensions: host.extensions,
      supportsExtensionInputs: host.supportsExtensionInputs,
      resolveRunConfiguration: async (input) =>
        isolateActor(await host.resolveRunConfiguration!(input)),
      resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
      childConfigurations: host.childConfigurations,
      resolveChildRunConfiguration: async (input) =>
        isolateActor(await host.resolveChildRunConfiguration!(input)),
    });
    host.permissionManagement?.(runtime);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const owner = { expectedStoreId, subjectId: 'user', sessionId: 'parent' };
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'private',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...owner,
        commandId: 'create',
        workspaceId: 'w',
        title: 'read',
      });
      await initializeLivePermissionFixture({
        ...owner,
        runtime,
        profile,
        mode,
        workspaceId: 'w',
        trusted: true,
      });
      await runtime.submitCommand({
        ...owner,
        commandId: 'work',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'fixed'),
          content: 'Read the exact record with an explore child.',
        },
      });
      const deadline = Date.now() + 20000;
      const cards: string[] = [];
      let childId: string | undefined;
      while (Date.now() < deadline) {
        const records = await store.listExecutions('parent');
        const carrier = records.find((e) => e.definitionId === 'agent/explore');
        childId = carrier?.childSessionId ?? undefined;
        if (carrier && ['failed', 'succeeded', 'cancelled'].includes(carrier.status)) break;
        for (const sessionId of ['parent', ...(childId ? [childId] : [])]) {
          const card = (
            await runtime.listInteractions({ expectedStoreId, sessionId, state: 'pending' })
          ).interactions[0];
          if (!card) continue;
          const options = (card.request as { options: { contractId?: string; optionId: string }[] })
            .options;
          const connection = options.find((o) => o.contractId === 'builtin.mcp.task-connection');
          cards.push(card.definitionId);
          if (card.definitionId !== 'mcp.connect' && scenario === 'changed')
            revision = 'scope-changed';
          if (card.definitionId !== 'mcp.connect' && scenario === 'cancel-root') {
            const run = (await store.getView(owner.sessionId)).runs[0]!;
            await runtime.cancelRun({ ...owner, commandId: 'stop-root', runId: run.id });
            parentMayFinish.resolve();
            continue;
          }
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
              optionId: scenario === 'absent' ? 'once' : (connection?.optionId ?? 'once'),
            },
          });
        }
        await Bun.sleep(10);
      }
      expect(childId).toBeDefined();
      const child = await store.listExecutions(childId!);
      const check = JSON.stringify({
        cards,
        opens,
        calls,
        steps: requests.length,
        records: child.map((e) => [
          e.definitionId,
          e.status,
          JSON.stringify(e.result)?.slice(0, 300),
        ]),
      });
      expect(requests.length, check).toBeGreaterThan(0);
      expect(requests.join('')).not.toContain('delete_record');
      expect(requests.join('')).not.toContain('unselected write descriptor');
      expect(requests.join('')).not.toContain('fixture-confidential');
      expect(requests.join('')).not.toContain('c2VjcmV0');
      expect(opens, check).toBe(1);
      const dispatched = ['read', 'auto', 'full', 'image', 'secret'].includes(scenario);
      expect(calls.length, check).toBe(dispatched ? 1 : 0);
      if (dispatched) {
        expect(calls[0]).toMatchObject({
          method: 'tools/call',
          params: { name: 'lookup', arguments: { query: 'exact' } },
        });
        expect(requests.join('')).toContain(
          ['read', 'auto', 'full'].includes(scenario)
            ? 'Bounded result'
            : 'mcp_read_result_withheld',
        );
      }
      if (scenario === 'untrusted' || scenario === 'absent')
        expect(requests.join('')).not.toMatch(/mcp_mcp_[a-z0-9_]+_lookup_/);
      if (scenario.endsWith('outside'))
        expect(requests.join(''), check).toMatch(/mcp_mcp_[a-z0-9_]+_lookup_/);
      if (mode === 'auto')
        expect(
          reviews.filter((s) => JSON.parse(s.split('\n').at(-1)!).domain === 'mcp').length,
          check,
        ).toBe(dispatched ? 1 : 0);
      expect(cards.filter((id) => /^mcp\..+\.[a-f0-9]{32}$/.test(id))).toHaveLength(
        (dispatched && mode === 'accept_edits') ||
          scenario === 'cancel-root' ||
          scenario === 'changed'
          ? 1
          : 0,
      );
    } finally {
      parentMayFinish.resolve();
      await runtime.close();
      provider.stop(true);
      remote.stop(true);
      removeTemporaryDirectory(root);
    }
  }, 35000);
