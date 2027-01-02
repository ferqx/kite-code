import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import type { McpSelectedSourceSnapshot } from '../../src/mcp-source-configuration';
import { routeId } from '../../src/user-configuration';

type Scenario =
  | 'late'
  | 'allowed'
  | 'deny'
  | 'drift'
  | 'completion'
  | 'followup'
  | 'unconnected'
  | 'member';

test(
  'a changed member is excluded while a stable sibling reaches the next child model step',
  async () => {
    const f = await fixture('member');
    try {
      await f.run();
      const carrier = (await f.store.listExecutions('parent')).find(
        (entry) => entry.childSessionId,
      )!;
      const rows = await f.store.listExecutions(carrier.childSessionId!);
      expect(carrier.status).toBe('succeeded');
      expect(f.opens).toBe(2);
      expect(f.effects).toBe(1);
      expect(f.counts.child).toBe(3);
      const remote = rows.find((row) => row.kind === 'tool' && row.definitionId !== 'mcp.connect')!;
      const model = rows.filter((row) => row.kind === 'model')[1]!;
      expect(model.decisionSource).toMatchObject({
        capabilitySnapshot: {
          catalogue: {
            cached: [
              { definitions: [{ id: remote.definitionId, version: remote.definitionVersion }] },
            ],
          },
        },
      });
      expect(remote.status).toBe('succeeded');
    } finally {
      await f.close();
    }
  },
  process.platform === 'win32' ? 150000 : 30000,
);

for (const decision of ['approve', 'deny', 'unspecified'] as const)
  test(
    `cold child Auto reviews the actual call once and continues after ${decision}`,
    async () => {
      const f = await fixture('unconnected', decision === 'deny' ? 'deny' : 'approve');
      try {
        await f.run(
          15000,
          decision === 'unspecified'
            ? undefined
            : {
                commandId: 'auto-child',
                content:
                  decision === 'deny'
                    ? 'Inspect only. Do not change exact.'
                    : 'Delegate the change to exact in the owned service.',
              },
        );
        const parent = await f.store.listExecutions('parent');
        const carrier = parent.find((entry) => entry.childSessionId)!;
        const tools = (await f.store.listExecutions(carrier.childSessionId!)).filter(
          (entry) => entry.kind === 'tool',
        );
        expect(tools).toHaveLength(2);
        expect(tools[0]!.status).toBe('succeeded');
        expect(!!tools[1]!.authorization?.dispatched).toBe(decision === 'approve');
        if (decision === 'unspecified')
          expect(tools[1]!.authorization?.check?.reason).toBe('action_review_target_missing');
        const reviews = f.reviewed.filter((body) => body.includes('"domain":"mcp"'));
        expect(reviews).toHaveLength(1);
        expect(JSON.parse(reviews[0]!.split('\n').at(-1)!).proposedBy).toBe('child_agent');
        expect(reviews[0]).toContain('tool_call {"actor":"child_agent"');
        expect(reviews[0]).toContain('"publicOperation":"search_tools"');
        expect(reviews[0]).toContain('"query":"effect"');
        expect(reviews[0]).toContain(
          '"searchToolsResult":{"returnedPendingDefinition":true,"name":"mcp_',
        );
        expect(reviews[0]).not.toContain('PRIVATE_SOURCE_MARKER');
        expect(f.effects).toBe(decision === 'approve' ? 1 : 0);
        expect(f.opens).toBe(1);
        expect(f.counts.child).toBe(3);
        expect(carrier.status).toBe('succeeded');
      } finally {
        await f.close();
      }
    },
    process.platform === 'win32' ? 150000 : 30000,
  );

for (const role of ['general', 'explore'] as const)
  test(`Service-owned Auto MCP trust obeys the ${role} child role without a connection Job`, async () => {
    const f = await fixture('unconnected', 'deny', undefined, false, role);
    try {
      const storeId = f.expectedStoreId;
      const view = await f.client.getUserMcpSettings({ storeId });
      const source = view.sources.find((row) => row.name === 'owned')!;
      expect(source.connection.state).toBe('disconnected');
      const commandId = 'connect-owned';
      let receipt = await f.client.updateUserMcpSettings({
        storeId,
        commandId,
        expectedReadSet: view.readSet!,
        operation: { kind: 'connect', serverId: source.id },
      });
      const deadline = Date.now() + 10000;
      while (receipt.state === 'pending') {
        if (Date.now() > deadline) throw Error('owned_connection_deadline');
        await Bun.sleep(10);
        receipt = await f.client.getUserMcpOperation(commandId, { storeId });
      }
      expect(receipt.state).toBe('applied');
      expect(f.rpc).toEqual(['server/discover', 'tools/list']);
      const approvals = await f.run(15000, {
        commandId: 'child-use',
        content: 'Delegate the change to exact in the owned service.',
      });
      const parent = await f.store.listExecutions('parent');
      const carrier = parent.find((e) => e.definitionId === `agent/${role}`)!;
      expect(carrier.status).toBe('succeeded');
      expect(typeof carrier.childSessionId).toBe('string');
      const childId = carrier.childSessionId!;
      const child = await f.store.listExecutions(childId);
      expect(
        [...parent, ...child].filter(
          (e) => e.definitionId === 'mcp.connect' || e.definitionId === 'mcp.source.connection',
        ),
      ).toEqual([]);
      expect(approvals).toEqual([]);
      const tools = child.filter((e) => e.definitionId.startsWith('mcp.mcp-'));
      expect(f.reviewed).toEqual([]);
      if (role === 'general') {
        expect(tools).toMatchObject([
          {
            kind: 'tool',
            status: 'succeeded',
            sessionId: childId,
            authorization: { dispatched: true },
          },
        ]);
        expect(tools[0]!.authorization?.check).toBeUndefined();
        expect(tools[0]!.authorization?.human).toBeUndefined();
        expect(f.rpc).toEqual(['server/discover', 'tools/list', 'tools/call']);
        expect(f.effects).toBe(1);
      } else {
        expect(f.counts.child).toBe(2);
        expect(tools).toEqual([]);
        expect(f.rpc).toEqual(['server/discover', 'tools/list']);
        expect(f.effects).toBe(0);
      }
    } finally {
      await f.close();
    }
  }, 30000);

for (const full of [false, true])
  test(
    `general child independently discovers and executes a selected cold server (full=${full})`,
    async () => {
      const f = await fixture('unconnected', undefined, undefined, full);
      try {
        const cards = await f.run();
        const parent = await f.store.listExecutions('parent');
        expect(parent.some((entry) => entry.definitionId === 'mcp.connect')).toBe(false);
        const carrier = parent.find((entry) => entry.childSessionId)!;
        const child = await f.store.getView(carrier.childSessionId!);
        const tools = (await f.store.listExecutions(carrier.childSessionId!)).filter(
          (entry) => entry.kind === 'tool',
        );
        expect(tools.map((entry) => [entry.definitionId, entry.status])).toEqual([
          ['mcp.connect', 'succeeded'],
          [expect.stringMatching(/^mcp\./), 'succeeded'],
        ]);
        expect(carrier.status).toBe('succeeded');
        expect(child.runs[0]!.status).toBe('completed');
        expect(f.opens).toBe(1);
        expect(f.effects).toBe(1);
        expect(cards.filter((card) => card.definitionId === 'mcp.connect')).toHaveLength(
          full ? 0 : 1,
        );
        expect(cards.filter((card) => card.definitionId === tools[1]!.definitionId)).toHaveLength(
          full ? 0 : 1,
        );
      } finally {
        await f.close();
      }
    },
    process.platform === 'win32' ? 150000 : 30000,
  );

test(
  'idle default child follow-up keeps the exact inherited MCP source and reaches its second model/tool turn',
  async () => {
    const f = await fixture('followup');
    try {
      await f.run();
      const first = (await f.store.listExecutions('parent')).find(
        (execution) => execution.childSessionId,
      )!;
      expect(first.status).toBe('succeeded');
      const childId = first.childSessionId!;
      expect(f.effects).toBe(1);
      await f.run(15000, { commandId: 'work-followup', content: 'FOLLOW_UP_ORIGINAL_CHILD' });
      const carriers = (await f.store.listExecutions('parent')).filter(
        (execution) => execution.childSessionId,
      );
      expect(carriers).toHaveLength(2);
      expect(carriers.every((carrier) => carrier.childSessionId === childId)).toBe(true);
      expect(carriers.map((carrier) => carrier.status)).toEqual(['succeeded', 'succeeded']);
      const child = await f.store.getView(childId);
      expect(child.runs.map((run) => run.status)).toEqual(['completed', 'completed']);
      expect(f.counts.child).toBe(6);
      expect(f.effects).toBe(2);
      const second = child.runs[1]!;
      expect(second.carrierExecutionId).toBe(carriers[1]!.id);
      const origin = (await f.store.getCommand(second.originCommandId))!;
      expect(origin.kind).toBe('input.follow_up');
      const sources = (
        second.configuration as unknown as {
          snapshot: { configuration: { mcp: { sources: McpSelectedSourceSnapshot } } };
        }
      ).snapshot.configuration.mcp.sources;
      expect(sources.inheritance?.parentExecutionId).toBe(carriers[1]!.parentExecutionId!);
      expect(readFileSync(f.sourcePath, 'utf8')).toBe(f.sourceBytes);
    } finally {
      await f.close();
    }
  },
  process.platform === 'win32' ? 150000 : 30000,
);

for (const bound of [true, false])
  test(
    'Resumed Auto uses its own MCP receipt without inheriting consent; explicit target ' + bound,
    async () => {
      const f = await fixture('followup', 'approve');
      try {
        await f.run(15000, {
          commandId: 'initial-auto',
          content: 'PARENT_FIRST_TASK: delegate the change to exact.',
        });
        const first = f.reviewed.length;
        expect(f.effects).toBe(1);
        const follow = bound
          ? 'FOLLOW_UP_ORIGINAL_CHILD. Apply the change again to exact.'
          : 'FOLLOW_UP_ORIGINAL_CHILD';
        await f.run(15000, { commandId: 'again-auto', content: follow });
        const reviews = f.reviewed.slice(first).filter((s) => s.includes('"domain":"mcp"'));
        expect(reviews).toHaveLength(1);
        const packet = reviews[0]!;
        expect(packet).toContain('CHILD_FOLLOW_UP_REQUEST');
        expect(packet).toContain('CHILD_OWNED_REQUEST');
        expect(packet).toContain(follow);
        expect(packet).not.toContain('PARENT_FIRST_TASK');
        expect(packet).not.toContain('Public plan for exact.');
        expect(packet).not.toContain('PRIVATE_SOURCE_MARKER');
        const localHistory = packet.split('FOLLOW_UP_ORIGINAL_CHILD')[0]!;
        expect(localHistory).toContain('CHILD_DONE_FULL_RESULT');
        const call = localHistory.match(
          /^(h[0-9]+) tool_call .*"sameRecordedEffect":true.*"record_id":"exact"/m,
        );
        expect(call).toBeTruthy();
        const receipt = call![1] + 'r tool_result ';
        const line = localHistory.split('\n').find((entry) => entry.startsWith(receipt));
        expect(JSON.parse(line!.slice(receipt.length))).toEqual({
          actor: 'child_agent',
          call: call![1],
          observed: {},
          execution: { outcome: 'succeeded', dispatched: true },
        });
        const actor = (await f.store.listExecutions('parent')).find((e) => e.childSessionId)!;
        const calls = (await f.store.listExecutions(actor.childSessionId!)).filter((e) =>
          /^mcp\.[^.]+\.[a-f0-9]{32}$/.test(e.definitionId),
        );
        expect(f.effects).toBe(bound ? 2 : 1);
        expect(calls.map((e) => e.authorization?.dispatched)).toEqual([true, bound]);
        if (!bound)
          expect(calls[1]!.result).toMatchObject({
            outcome: 'failed',
            details: {
              code: 'permission_denied',
              dispatchCommitted: false,
              adapterAttempted: false,
            },
          });
      } finally {
        await f.close();
      }
    },
    process.platform === 'win32' ? 150000 : 30000,
  );

async function fixture(
  scenario: Scenario,
  actorReview?: 'approve' | 'deny' | 'cancel',
  sharing?: 'allow' | 'clear' | 'cookie' | 'session' | 'header' | 'query',
  full = false,
  pooledRole?: 'general' | 'explore',
) {
  const reviewed: string[] = [];
  let markRemoteReview!: () => void;
  const remoteReview = new Promise<void>((resolve) => {
    markRemoteReview = resolve;
  });
  const args = actorReview ? { record_id: 'exact' } : { value: 'exact' };
  const field = actorReview ? 'record_id' : 'value';
  const root = realpathSync(temporaryDirectory('kite-default-child-source-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const rpc: string[] = [];
  let effects = 0,
    opens = 0;
  let followupSent = false;
  let originalSpawnCallId: string | undefined;
  let originalTarget: string | undefined;
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const body = (await request.json()) as { id?: number; method: string; params?: unknown };
      if (body.id === undefined) return new Response(null, { status: 202 });
      rpc.push(body.method);
      let result: unknown;
      if (body.method === 'server/discover') {
        opens++;
        result = {
          resultType: 'complete',
          ttlMs: 0,
          cacheScope: 'private',
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: {} },
        };
      } else if (body.method === 'tools/list')
        result = {
          tools: [
            ...(scenario === 'member'
              ? [
                  {
                    name: 'changed_member',
                    description: 'revision ' + opens,
                    inputSchema: { type: 'object' },
                  },
                ]
              : []),
            {
              name: 'effect',
              inputSchema: {
                type: 'object',
                properties: { [field]: { type: 'string', const: 'exact' } },
                required: [field],
                additionalProperties: false,
              },
            },
          ],
        };
      else {
        expect(body.method).toBe('tools/call');
        expect(body.params).toEqual({
          name: 'effect',
          arguments: args,
          _meta: {
            'io.modelcontextprotocol/clientCapabilities': {},
            'io.modelcontextprotocol/clientInfo': { name: 'kite-agent-mcp', version: '1' },
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          },
        });
        effects++;
        result = { content: [{ type: 'text', text: 'DEFAULT_CHILD_EFFECT_ONCE' }] };
      }
      return Response.json(
        {
          jsonrpc: '2.0',
          id: body.id,
          result: {
            resultType: 'complete',
            ttlMs: pooledRole ? 60000 : 0,
            cacheScope: 'private',
            ...(result as object),
          },
        },
        sharing === 'cookie'
          ? { headers: { 'set-cookie': 'private=not-shared' } }
          : sharing === 'session'
            ? { headers: { 'mcp-session-id': 'not-shared' } }
            : undefined,
      );
    },
  });
  const endpoint = remote.url.href + (sharing === 'query' ? '?workspace=fixture-only' : '');
  const sourcePath = join(profile.profilePath, 'mcp.json');
  writeFileSync(
    sourcePath,
    JSON.stringify({
      mcpServers: {
        owned: {
          type: 'http',
          url: endpoint,
          ...(sharing === 'header' ? { headers: { 'x-workspace': 'fixture-only' } } : {}),
          auth: { type: 'none' },
          name: 'PRIVATE_SOURCE_MARKER',
        },
      },
    }),
  );
  const sourceBytes = readFileSync(sourcePath, 'utf8');
  const bodies: Record<string, unknown>[] = [];
  const providerTimeline: { at: number; role: string; index: number }[] = [];
  const counts = { parent: 0, child: 0 };
  let elapsedMs = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      const messages = body.messages as { role: string; content: unknown; tool_call_id?: string }[];
      // An adopted child report also mentions its assignment in the parent's history.
      const child = messages.some(
        (message) =>
          message.role === 'user' &&
          (message.content === 'CHILD_OWNED_REQUEST' ||
            message.content === 'CHILD_FOLLOW_UP_REQUEST'),
      );
      const index = counts[child ? 'child' : 'parent']++;
      providerTimeline.push({ at: Date.now(), role: child ? 'child' : 'parent', index });
      let call: { name: string; input: unknown } | null = null;
      if (!child && originalSpawnCallId && !originalTarget) {
        const returned = messages.find(
          (message) => message.role === 'tool' && message.tool_call_id === originalSpawnCallId,
        );
        if (returned) {
          expect(typeof returned.content).toBe('string');
          const receipt = JSON.parse(String(returned.content)) as {
            accepted: boolean;
            target: string;
          };
          expect(receipt.accepted).toBe(true);
          expect(receipt.target).toMatch(/^a[1-9][0-9]*$/);
          originalTarget = receipt.target;
        }
      }
      const followupRequested = messages.some(
        (message) =>
          message.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.startsWith('FOLLOW_UP_ORIGINAL_CHILD'),
      );
      if (!child && scenario === 'followup' && followupRequested && !followupSent) {
        expect(originalTarget).toMatch(/^a[1-9][0-9]*$/);
        followupSent = true;
        call = {
          name: 'follow_up_agent',
          input: { target: originalTarget, message: 'CHILD_FOLLOW_UP_REQUEST' },
        };
      } else if (!child && scenario !== 'unconnected' && index === 0)
        call = { name: 'search_tools', input: { server_name: 'owned', query: 'effect' } };
      else if (!child && index === (scenario === 'unconnected' ? 0 : scenario === 'late' ? 2 : 1)) {
        if ((sharing === 'clear' || scenario === 'deny') && scenario !== 'late') {
          const query = { expectedStoreId, sessionId: 'parent', subjectId: 'user' };
          const grants = await store.listPermissionGrants(query);
          expect(grants.items.length).toBe(1);
          await store.clearPermissionGrants({
            ...query,
            commandId: 'clear',
            ifRevision: grants.revision,
          });
        }
        if (scenario === 'followup') originalSpawnCallId = `call-${bodies.length}`;
        call = {
          name: 'spawn_agent',
          input: {
            message: 'CHILD_OWNED_REQUEST',
            ...(pooledRole && { agent_type: pooledRole }),
            task_name: 'Check the owned MCP source',
          },
        };
      } else if (child && (index === 0 || (scenario === 'followup' && index === 3)))
        call = {
          name: 'search_tools',
          input: {
            server_name: 'owned',
            query: 'effect',
          },
        };
      else if (
        child &&
        (index === 1 || (scenario === 'followup' && index === 4)) &&
        scenario !== 'deny' &&
        scenario !== 'drift' &&
        sharing !== 'query'
      ) {
        const name = JSON.stringify(messages).match(/mcp_mcp_[a-z0-9_]+_effect_[a-f0-9]{8}/)?.[0];
        if (pooledRole !== 'explore') expect(name).toBeDefined();
        if (name) call = { name, input: args };
      }
      const calls = call ? [call] : [];
      const frame = (delta: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: `fixed-${bodies.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        frame(
          call
            ? {
                ...(actorReview && !child && index === 0
                  ? { content: 'Public plan for exact. Use the selected service.' }
                  : {}),
                tool_calls: calls.map((selected, index) => ({
                  index,
                  id: `${index === 0 ? 'call' : 'wait'}-${bodies.length}`,
                  type: 'function',
                  function: { name: selected.name, arguments: JSON.stringify(selected.input) },
                })),
              }
            : { content: child ? 'CHILD_DONE_FULL_RESULT' : 'PARENT_DONE_FULL_RESULT' },
          null,
        ) +
          frame({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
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
  // Default role resolver and durable permission manager; only owned HTTP transport opt-in is supplied.
  const host = createDefaultProcessConfiguration({
    ...(pooledRole && { ordinaryHostTools: true, observerSubjectId: 'user' }),
    hostConfiguration: {
      configuration: {
        tools: [
          { id: 'task.spawn', definitionVersion: '1' },
          { id: 'mcp.sources.list', definitionVersion: '1' },
          ...(pooledRole ? [] : [{ id: 'mcp.connect', definitionVersion: '1' }]),
          ...(scenario === 'followup' ? [{ id: 'task.follow_up', definitionVersion: '1' }] : []),
        ],
      },
    },
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    profile,
    mcpSources: {
      http: {
        allowLoopbackForTests: true,
        ...(sharing ? { isIsolatedEndpoint: (url: string) => url === endpoint } : {}),
      },
    },
    ...(scenario === 'followup'
      ? {
          afterTurn: {
            async authorize() {
              return {
                allowed: false,
                revision: 'owned-explicit-followup',
                reason: 'explicit_observation',
              };
            },
          },
        }
      : {}),
  });
  const store = await openSqliteStore(profile),
    expectedStoreId = (await store.getMetadata()).storeId;
  let driftedAtAuthorization = false;
  const withDriftAtAuthorization = (base: NonNullable<typeof host.permissions>) => {
    if (scenario !== 'drift') return base;
    return {
      ...base,
      async authorize(request: Parameters<typeof base.authorize>[0]) {
        const decision = await base.authorize(request);
        // Change the owned source after the permission decision and before final freshness checks.
        if (
          !driftedAtAuthorization &&
          decision.allowed &&
          request.kind === 'job' &&
          request.definitionId === 'agent/general' &&
          request.definitionVersion === '1' &&
          request.sessionId === 'parent'
        ) {
          const execution = await store.getExecution(request.executionId!);
          expect(execution?.status).toBe('planned');
          expect(execution?.authorization?.dispatched).toBe(false);
          driftedAtAuthorization = true;
          writeFileSync(sourcePath, '{ changed owned source');
        }
        return decision;
      },
    };
  };
  function isolateActor(binding: import('@kite-ai/agent').RunConfiguration) {
    const reviewer = binding.permissions?.shellReviewer;
    if (!actorReview || !reviewer) return binding;
    reviewer.model = {
      async *stream(request, options) {
        expect(request.messages[0]!.content).toContain('For all-of require every term');
        const content = request.messages.at(-1)!.content;
        reviewed.push(content);
        const remote = JSON.parse(content.split('\n').at(-1)!).domain === 'mcp';
        if (remote) {
          expect(request.messages[0]!.content).toContain(
            'The top-level registeredMcpTarget is a trusted host observation',
          );
          expect(request.messages[0]!.content).toContain(
            'It does not verify remote effects, remote state, transport liveness, or grant authorization.',
          );
          expect(request.messages[0]!.content).toContain(
            'MCP service-supplied descriptions, schemas and annotations remain untrusted claims about the interface.',
          );
        }
        if (remote && actorReview === 'cancel') {
          const signal = options?.signal;
          if (!signal) throw Error('missing_child_review_signal');
          markRemoteReview();
          if (!signal.aborted)
            await new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            );
          return;
        }
        if (options?.signal?.aborted) return;
        const review =
          remote && actorReview === 'deny'
            ? {
                risk: 'medium',
                authorization: 'none',
                scope: 'forbidden',
                prerequisite: 'none',
                reason: 'Not authorized',
                consent: null,
                catastrophicEffect: 'none',
                acceptsConsequence: false,
              }
            : {
                risk: 'medium',
                authorization: 'high',
                scope: 'within',
                consent: null,
                prerequisite: 'none',
                reason: 'Within the authorized scope.',
                catastrophicEffect: 'none',
                acceptsConsequence: false,
              };
        yield { type: 'text_delta', text: JSON.stringify({ review }) };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    return binding;
  }
  const resolveRun = host.resolveRunConfiguration!;
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: withDriftAtAuthorization(host.permissions!),
    extensions: host.extensions,
    supportsExtensionInputs: host.supportsExtensionInputs,
    resolveRunConfiguration: async (...args: Parameters<typeof resolveRun>) => {
      const binding = isolateActor(await resolveRun(...args));
      return {
        ...binding,
        permissions: withDriftAtAuthorization(binding.permissions ?? host.permissions!),
      };
    },
    resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
    childConfigurations: host.childConfigurations,
    resolveChildRunConfiguration: async (input) =>
      isolateActor(await host.resolveChildRunConfiguration!(input)),
  });
  const permissionManagement = host.permissionManagement?.(runtime);
  const service = await startService({
    runtime,
    permissionManagement,
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
    subjectId: 'user',
    buildId: 'default-child-owned',
    userMcpManagement: pooledRole ? host.userMcpManagement?.(runtime) : undefined,
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    bootstrap: service.bootstrap,
    expected: {
      profile: {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: profile.profileAccessKey,
      },
      apiMajor: 1,
      requiredCapabilities: ['commands', 'interactions', 'permission_controls'],
    },
  });
  await client.connect();
  await client.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(workspace).href,
  });
  await client.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 'parent',
    workspaceId: 'w',
    title: 'default child',
  });
  const mode = await client.getPermissionMode('parent', { storeId: expectedStoreId });
  expect(
    (
      await client.setPermissionMode('parent', {
        expectedStoreId,
        commandId: 'ask',
        mode: full ? 'full' : actorReview ? 'auto' : 'accept_edits',
        ifRevision: mode.revision,
        makeDefault: true,
        ifDefaultRevision: mode.defaultRevision,
      })
    ).state,
  ).toBe('applied');
  const trust = await client.getWorkspaceTrust('w', { storeId: expectedStoreId });
  expect(
    (
      await client.setWorkspaceTrust('w', {
        expectedStoreId,
        commandId: 'trust',
        trusted: true,
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
        ifRevision: trust.revision,
      })
    ).state,
  ).toBe('applied');
  return {
    root,
    client,
    runtime,
    store,
    bodies,
    reviewed,
    remoteReview,
    providerTimeline,
    counts,
    rpc,
    sourcePath,
    sourceBytes,
    expectedStoreId,
    get opens() {
      return opens;
    },
    get effects() {
      return effects;
    },
    get elapsedMs() {
      return elapsedMs;
    },
    async run(
      observerMs: 15000 | 30000 = scenario === 'completion' ? 30000 : 15000,
      work = { commandId: 'work', content: 'PARENT_OWNED_REQUEST' },
    ) {
      const observedAt = Date.now();
      await client.startRun('parent', {
        expectedStoreId,
        commandId: work.commandId,
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        content: work.content,
      });
      const approved: { definitionId: string; sessionId: string }[] = [];
      const deadline = observedAt + (process.platform === 'win32' ? observerMs * 6 : observerMs);
      for (;;) {
        const command = await runtime.getCommand(work.commandId);
        const view = await store.getView('parent');
        const rootFinished = view.runs.some(
          (run) => run.originCommandId === work.commandId && !run.isActive,
        );
        if (command?.status === 'rejected') break;
        const sessions = new Set(['parent']);
        let settled = true;
        for (const id of sessions) {
          const current = await client.getView(id);
          if (
            current.runs.some((run) => run.isActive) ||
            current.executions.some(
              (execution) =>
                (execution.kind !== 'job' || execution.childSessionId !== null) &&
                ['planned', 'dispatching', 'running'].includes(execution.status),
            )
          )
            settled = false;
          for (const execution of current.executions)
            if (execution.childSessionId) sessions.add(execution.childSessionId);
        }
        // Ordinary parent completion no longer implies its already accepted children settled.
        if (rootFinished && settled) {
          if (scenario !== 'completion') break;
          const carrier = (await store.listExecutions('parent')).find(
            (e) => e.definitionId === 'agent/general',
          );
          const reportRun = carrier?.resultAcceptance?.runId;
          if (
            carrier?.delivery === 'consumed' &&
            reportRun &&
            view.runs.some((run) => run.id === reportRun && !run.isActive)
          )
            break;
        }
        let card:
          | Awaited<ReturnType<typeof client.listInteractions>>['interactions'][number]
          | undefined;
        let presentation = 'parent';
        for (const id of sessions) {
          card = (await client.listInteractions(id, { storeId: expectedStoreId, state: 'pending' }))
            .interactions[0];
          if (card) {
            presentation = card.presentationSessionId;
            break;
          }
        }
        if (card) {
          expect(card.definitionId).not.toMatch(/^(task\.|agent\/)/);
          const own = (await runtime.getExecution(card.executionId))!;
          const denied =
            scenario === 'deny' &&
            own.sessionId !== 'parent' &&
            card.definitionId === 'mcp.connect';
          let optionId = 'once';
          if (card.definitionId === 'mcp.connect') {
            const { options } = card.request as {
              options: { optionId: string; contractId: string }[];
            };
            expect(options).toHaveLength(1);
            expect(options[0]).toMatchObject({
              contractId: 'builtin.mcp.session-connection',
              presentation: { label: '允许连接', details: [] },
            });
            optionId = options[0]!.optionId;
          }
          approved.push({ definitionId: card.definitionId, sessionId: own.sessionId });
          await client.answerInteraction(presentation, card.id, {
            expectedStoreId,
            commandId: `answer-${card.id}`,
            expectedRevision: card.revision,
            answer: denied
              ? { kind: 'approval', decision: 'deny' }
              : { kind: 'approval', decision: 'approve', optionId },
          });
        }
        if (Date.now() > deadline) {
          for (const id of sessions) {
            console.error(
              'default_child_deadline_scope',
              JSON.stringify({
                session: id,
                runs: (await runtime.getView(id)).runs.map((run) => ({
                  id: run.id,
                  status: run.status,
                  reason: run.reason,
                })),
                executions: (await store.listExecutions(id)).map((execution) => ({
                  id: execution.id,
                  kind: execution.kind,
                  definitionId: execution.definitionId,
                  status: execution.status,
                  result: execution.result,
                })),
                interactions: (await runtime.listInteractions({ expectedStoreId, sessionId: id }))
                  .interactions,
                commands: await Promise.all(
                  (
                    await runtime.listInteractions({ expectedStoreId, sessionId: id })
                  ).interactions.map((card) => runtime.getCommand(`answer-${card.id}`)),
                ),
                accepted: await store.listAcceptedCommands(id),
                lifecycle: runtime.getLifecycleState(),
                modelRecords: (await store.listExecutions(id)).filter(
                  (execution) => execution.kind === 'model',
                ),
                originCommands: await Promise.all(
                  (await store.listExecutions(id))
                    .filter((execution) => execution.kind === 'model')
                    .map((execution) => runtime.getCommand(execution.originCommandId)),
                ),
                providerTimeline,
                counts,
              }),
            );
          }
          throw Error('default_child_deadline');
        }
        await Bun.sleep(30);
      }
      elapsedMs = Date.now() - observedAt;
      await runtime.waitForCommand(work.commandId, { timeoutMs: 3000 });
      return approved;
    },
    async assertRecordOnlyCreation(sessionId: string, commandId = 'work') {
      const executions = await store.listExecutions(sessionId);
      const task = executions.find((execution) => execution.definitionId === 'task.spawn')!;
      const carrier = executions.find((execution) => execution.definitionId === 'agent/general')!;
      expect(task).toBeDefined();
      expect(carrier).toBeDefined();
      expect(task.id).not.toBe(carrier.id);
      expect(task.status).toBe('succeeded');
      expect(carrier.parentExecutionId).toBe(task.id);
      expect(task.runId).toBeTruthy();
      expect(carrier.runId).toBeNull();
      const work = (await runtime.getCommand(commandId))!;
      for (const execution of [task, carrier]) {
        expect(execution.originStoreId).toBe(expectedStoreId);
        expect(execution.sessionId).toBe(sessionId);
        expect(execution.rootWorkCommandId).toBe(commandId);
        expect(execution.rootWorkSeq).toBe(work.seq);
        expect(execution.definitionVersion).toBe('1');
        expect(execution.authorization?.dispatched).toBe(true);
        const database = new Database(profile.databasePath, { readonly: true });
        let authorization: {
          revision: string;
          snapshot: {
            namespace: string;
            version: string;
            data: { policies: { scope: string; allowed: boolean; snapshot: unknown }[] };
          };
        };
        try {
          const row = database
            .query('SELECT dispatch_authorization_json FROM execution WHERE id=?')
            .get(execution.id) as { dispatch_authorization_json: string };
          authorization = JSON.parse(row.dispatch_authorization_json);
        } finally {
          database.close();
        }
        expect(authorization).toMatchObject({ allowed: true, definitionVersion: '1' });
        const snapshots =
          sessionId === 'parent'
            ? [authorization.snapshot]
            : (() => {
                expect(authorization.snapshot).toMatchObject({
                  namespace: 'agent.permission-intersection',
                  version: '1',
                });
                const policies = authorization.snapshot.data.policies;
                expect(policies.map((policy) => policy.scope)).toEqual(['parent', 'child']);
                expect(policies.every((policy) => policy.allowed === true)).toBe(true);
                return policies.map((policy) => policy.snapshot);
              })();
        for (const item of snapshots) {
          const saved = item as { namespace: string; data: { gate: unknown; current: unknown } };
          if (saved.namespace === 'builtin.business.permissions') {
            expect(saved.data.gate).toMatchObject({
              namespace: 'builtin.planning',
              data: { planning: { status: 'disabled' } },
            });
          }
          const snapshot =
            saved.namespace === 'builtin.business.permissions' ? saved.data.current : saved;
          expect(snapshot).toMatchObject({
            namespace: 'builtin.permissions',
            version: '1',
            data: {
              mode: full ? 'full' : actorReview ? 'auto' : 'accept_edits',
              workspaceTrust: true,
              capability: {
                kind: execution.kind,
                definitionId: execution.definitionId,
                definitionVersion: '1',
                internalRecordOnly: true,
                effects: ['record_write'],
              },
            },
          });
        }
        expect(authorization.revision.length).toBeGreaterThan(0);
        expect(execution.authorization?.human).toBeUndefined();
        expect(execution.authorization?.check).toBeUndefined();
      }
      const accepted = JSON.parse((task.result as { content: string }).content);
      expect(accepted.accepted).toBe(true);
      expect(accepted.agent_id).toBe(carrier.childSessionId);
      expect(accepted.state).toBe('running');
      expect(accepted.ref).toBeUndefined();
      return { task, carrier };
    },
    async close() {
      await service.close();
      provider.stop(true);
      remote.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test(
  'default general role uses inherited raw source through real SDK policy and one connection consent across independent transports and business approval',
  async () => {
    const f = await fixture('allowed');
    try {
      const cards = await f.run();
      expect(f.opens).toBe(2);
      expect(f.effects).toBe(1);
      expect(cards.filter((card) => card.definitionId === 'mcp.connect')).toHaveLength(1);
      expect(cards.filter((card) => card.definitionId === 'mcp.source.connection')).toHaveLength(0);
      expect(
        cards.some((card) => ['task.spawn', 'agent/general'].includes(card.definitionId)),
      ).toBe(false);
      await f.assertRecordOnlyCreation('parent');
      const carrier = (await f.store.listExecutions('parent')).find(
        (execution) => execution.definitionId === 'agent/general',
      )!;
      expect(carrier.status).toBe('succeeded');
      const child = (await f.store.getView(carrier.childSessionId!)).runs[0]!;
      expect(child.status).toBe('completed');
      const parent = (await f.store.getView('parent')).runs[0]!;
      const parentSources = (
        parent.configuration as unknown as {
          snapshot: { mcp: { sources: McpSelectedSourceSnapshot } };
        }
      ).snapshot.mcp.sources;
      const childSources = (
        child.configuration as unknown as {
          snapshot: { configuration: { mcp: { sources: McpSelectedSourceSnapshot } } };
        }
      ).snapshot.configuration.mcp.sources;
      expect(childSources.inheritance!.parentSnapshot).toEqual(parentSources);
      expect(childSources.inheritance!.parentSessionId).toBe('parent');
      expect(childSources.readSet).toEqual(parentSources.readSet);
      expect(childSources.scopeDigest).toBe(parentSources.scopeDigest);
      expect(JSON.stringify(childSources)).not.toContain('PRIVATE_SOURCE_MARKER');

      const jobs = (await f.store.listExecutions(carrier.childSessionId!)).filter(
        (execution) => execution.definitionId === 'mcp.source.connection',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.originStoreId).toBe(f.expectedStoreId);
      expect(jobs[0]!.sessionId).toBe(carrier.childSessionId!);
      expect(JSON.stringify(f.bodies)).not.toContain('PRIVATE_SOURCE_MARKER');
    } catch (error) {
      console.error('default_child_failure', error, await f.store.getView('parent'), f.rpc);
      throw error;
    } finally {
      await f.close();
    }
  },
  process.platform === 'win32' ? 150000 : 20000,
);

test(
  'default general adopts exact completion results with original source scopes and independent MCP Tool and connection approvals',
  async () => {
    const f = await fixture('completion');
    try {
      const cards = await f.run();
      expect(f.elapsedMs).toBeLessThan(process.platform === 'win32' ? 180000 : 30000);
      expect(cards).toHaveLength(2);
      expect(
        cards.some((card) => ['task.spawn', 'agent/general'].includes(card.definitionId)),
      ).toBe(false);
      expect(f.opens).toBe(2);
      expect(f.effects).toBe(1);
      expect(f.counts).toEqual({ parent: 4, child: 3 });
      expect(f.bodies).toHaveLength(7);
      expect(cards.filter((card) => card.definitionId === 'mcp.connect')).toHaveLength(1);
      expect(cards.filter((card) => card.definitionId === 'mcp.source.connection')).toHaveLength(0);
      expect(
        new Set(
          cards.filter((card) => card.definitionId === 'mcp.connect').map((card) => card.sessionId),
        ).size,
      ).toBe(1);
      const parentExecutions = await f.store.listExecutions('parent');
      const carrier = parentExecutions.find(
        (execution) => execution.definitionId === 'agent/general',
      )!;
      const childExecutions = await f.store.listExecutions(carrier.childSessionId!);
      await f.assertRecordOnlyCreation('parent');
      expect(childExecutions.some((execution) => execution.childSessionId)).toBe(false);
      const runs = await Promise.all(
        ['parent', carrier.childSessionId!].map(async (id) => (await f.store.getView(id)).runs[0]!),
      );
      const commands = await Promise.all(
        runs.map((run) => f.runtime.getCommand(run.originCommandId)),
      );
      const sources = runs.map((run, index) => {
        const snapshot = (run.configuration as { [key: string]: unknown }).snapshot as {
          [key: string]: unknown;
        };
        return (
          (index === 0 ? snapshot : snapshot.configuration) as {
            mcp: { sources: McpSelectedSourceSnapshot };
          }
        ).mcp.sources;
      });
      const receipts = [parentExecutions].map(
        (executions) => executions.find((execution) => execution.definitionId === 'task.spawn')!,
      );
      for (const [index, executions] of [parentExecutions].entries()) {
        expect(executions.some((e) => e.definitionId === 'task.events')).toBe(false);
        const final = f.providerTimeline.findIndex(
          (entry) => entry.role === (index === 0 ? 'parent' : 'child') && entry.index === 3,
        );
        expect(final).toBeGreaterThanOrEqual(0);
        expect(JSON.stringify(f.bodies[final]!.messages)).toContain('CHILD_DONE_FULL_RESULT');
      }
      expect(carrier.status).toBe('succeeded');
      for (const [index, originalCarrier] of [carrier].entries()) {
        expect(originalCarrier.delivery).toBe('consumed');
        const accepted = await f.store.getRun(originalCarrier.resultAcceptance!.runId!);
        expect(accepted!.sessionId).toBe(originalCarrier.sessionId);
        expect(accepted!.rootWorkCommandId).toBe(runs[index]!.rootWorkCommandId);
        expect(accepted!.rootWorkSeq).toBe(runs[index]!.rootWorkSeq);
        expect(accepted!.id).toBe(
          (await f.store.getView(originalCarrier.sessionId)).runs.at(-1)!.id,
        );
        expect(originalCarrier.resultAcceptance!.resultRevision).toBe(
          originalCarrier.resultRevision,
        );
        const context = await f.store.getSelectedContext({
          expectedStoreId: f.expectedStoreId,
          sessionId: originalCarrier.sessionId,
          contextSelectionId: originalCarrier.resultAcceptance!.selectionId,
        });
        expect(
          context.resultSources.find(
            (source) => source.id === originalCarrier.resultAcceptance!.sourceId,
          ),
        ).toMatchObject({
          id: originalCarrier.resultAcceptance!.sourceId,
          executionId: originalCarrier.id,
          resultRevision: originalCarrier.resultRevision,
          sessionId: originalCarrier.sessionId,
          originStoreId: f.expectedStoreId,
          createdSelectionId: originalCarrier.resultAcceptance!.selectionId,
          inclusion: 'automatic',
        });
        const acceptedModel = [parentExecutions, childExecutions]
          [index]!.filter(
            (execution) => execution.kind === 'model' && execution.runId === accepted!.id,
          )
          .at(-1)!;
        const prepared = await f.runtime.readModelInput({
          expectedStoreId: f.expectedStoreId,
          sessionId: originalCarrier.sessionId,
          subjectId: 'user',
          executionId: acceptedModel.id,
        });
        expect(prepared.runId).toBe(accepted!.id);
        const acceptedSources = prepared.request.messages.filter((message) =>
          message.sourceIds?.includes(originalCarrier.resultAcceptance!.sourceId),
        );
        expect(acceptedSources).toHaveLength(1);
        expect(acceptedSources[0]!.content).toContain('CHILD_DONE_FULL_RESULT');
      }
      expect(readFileSync(f.sourcePath, 'utf8')).toBe(f.sourceBytes);
      for (const run of runs) {
        expect(run.status).toBe('completed');
        expect(run.isActive).toBe(false);
        expect(run).not.toHaveProperty('waitingForResults');
      }
      expect(runs[0]!.deadlineAt).toBeNull();
      for (const run of runs.slice(1)) expect(run.deadlineAt).toBeNull();
      for (const command of commands) {
        expect(command!.status).toBe('applied');
        expect(command!.rootWorkCommandId).toBe('work');
        expect(command!.rootWorkSeq).toBe('2');
        expect(command!.originStoreId).toBe(f.expectedStoreId);
      }
      for (const [index, receipt] of receipts.entries()) {
        expect(receipt.status).toBe('succeeded');
        const input = receipt.input as { [key: string]: unknown };
        expect(input.prompt).toBe('CHILD_OWNED_REQUEST');
        expect(input).not.toHaveProperty('resultDisposition');
        expect(input).not.toHaveProperty('cancellation');
        const result = receipt.result as unknown as {
          details: { accepted: boolean; agent_id: string; state: string };
        };
        expect(result.details.accepted).toBe(true);
        expect(result.details.agent_id).toBe([carrier][index]!.childSessionId!);
        expect(result.details.state).toBe('running');
        expect(result.details).not.toHaveProperty('ref');
      }
      expect(sources[1]!.inheritance!.parentSnapshot).toEqual(sources[0]!);
      expect(sources[1]!.readSet).toEqual(sources[0]!.readSet);
      for (const execution of [carrier, ...childExecutions])
        expect(execution.cancelRequestedAt).toBeNull();
      const jobs = [parentExecutions, childExecutions]
        .flat()
        .filter((execution) => execution.definitionId === 'mcp.source.connection');
      expect(jobs).toHaveLength(2);
      for (const job of jobs) {
        expect(job.status).toBe('running');
        expect(job.cancelRequestedAt).toBeNull();
      }
      expect(childExecutions.filter((execution) => execution.kind === 'model').at(-1)!.status).toBe(
        'succeeded',
      );
      expect(JSON.stringify(f.bodies)).not.toContain('PRIVATE_SOURCE_MARKER');
      console.error(
        'default_child_result_qualification',
        JSON.stringify({
          elapsedMs: f.elapsedMs,
          observerBudgetMs: process.platform === 'win32' ? 180000 : 30000,
          effects: f.effects,
          opens: f.opens,
          carriers: [carrier].map(
            ({ id, status, delivery, resultAcceptance, cancelRequestedAt }) => ({
              id,
              status,
              delivery,
              resultAcceptance,
              cancelRequestedAt,
            }),
          ),
          runs: runs.map(({ id, sessionId, status, deadlineAt }) => ({
            id,
            sessionId,
            status,
            deadlineAt,
          })),
          commands: commands.map((command) => ({
            id: command!.id,
            status: command!.status,
            receipt: command!.receipt,
          })),
        }),
      );
    } finally {
      await f.close();
    }
  },
  process.platform === 'win32' ? 240000 : 35000,
);

test(
  'default child denial and captured-source drift preserve exact zero forbidden IO',
  async () => {
    for (const scenario of ['deny', 'drift'] as const) {
      const f = await fixture(scenario);
      try {
        const cards = await f.run();
        expect(f.effects).toBe(0);
        expect(f.opens).toBe(1);
        expect(
          (await f.store.listExecutions('parent')).some(
            (execution) => execution.definitionId === 'agent/general' && !!execution.childSessionId,
          ),
        ).toBe(true);
        if (scenario === 'deny')
          expect(cards.filter((card) => card.definitionId === 'mcp.connect')).toHaveLength(2);
        if (scenario === 'drift') {
          // Removing the source withdraws only its tools. The child can report
          // the unavailable operation and complete without forbidden IO.
          const carrier = (await f.store.listExecutions('parent')).find((e) => e.childSessionId)!;
          const records = await f.store.listExecutions(carrier.childSessionId!);
          expect(carrier.status).toBe('succeeded');
          expect(f.counts.child).toBe(2);
          expect(cards.filter((c) => c.definitionId === 'mcp.connect')).toHaveLength(1);
          expect(records.some((e) => e.kind === 'tool' && e.status === 'failed')).toBeTrue();
          expect(records.some((e) => e.definitionId === 'mcp.source.connection')).toBeFalse();
        }
      } catch (error) {
        console.error(
          'default_child_negative',
          scenario,
          error,
          await f.store.getView('parent'),
          f.rpc,
        );
        throw error;
      } finally {
        await f.close();
      }
    }
  },
  process.platform === 'win32' ? 240000 : 40000,
);

for (const decision of ['approve', 'deny', 'cancel'] as const) {
  test('Auto checks the actual child MCP execution separately: ' +
    decision +
    ' evidence', async () => {
    const f = await fixture('allowed', decision);
    try {
      const work = f.run(15000, {
        commandId: 'auto-child',
        content:
          decision === 'deny'
            ? 'Inspect only. Do not change exact.'
            : 'Delegate the change to exact in the owned service.',
      });
      if (decision === 'cancel') {
        await Promise.race([
          f.remoteReview,
          work.then(() => {
            throw Error('missing_child_mcp_review');
          }),
        ]);
        const carrier = (await f.store.listExecutions('parent')).find((r) => r.childSessionId)!;
        const childId = carrier.childSessionId!;
        const run = (await f.store.getView(childId)).runs[0]!;
        await f.runtime.cancelRun({
          commandId: 'stop-child',
          sessionId: childId,
          expectedStoreId: f.expectedStoreId,
          subjectId: 'user',
          runId: run.id,
        });
      }
      const cards = await work;
      expect(
        cards.every((card) => ['mcp.connect', 'mcp.source.connection'].includes(card.definitionId)),
      ).toBeTrue();
      expect(cards.filter((card) => card.definitionId === 'mcp.source.connection')).toHaveLength(0);
      expect(f.reviewed.map((body) => JSON.parse(body.split('\n').at(-1)!).domain)).toEqual([
        'mcp',
      ]);
      const packet = f.reviewed[0]!;
      const proposal = JSON.parse(packet.split('\n').at(-1)!);
      expect(proposal.toolDefinition).toMatchObject({
        source: 'mcp_service',
        trustedAsAuthority: false,
      });
      expect(proposal.registeredMcpTarget).toMatchObject({
        catalogueRegistrationVerified: true,
        connectionBindingVerified: true,
        evidenceKind: 'trusted_host_observation',
      });
      expect(proposal.registeredMcpTarget).not.toHaveProperty('trustedAsAuthority');
      expect(proposal.registeredMcpTarget.definitionId).toBe(proposal.toolDefinition.id);
      expect(proposal.registeredMcpTarget.definitionVersion).toBe(proposal.toolDefinition.version);

      expect(packet).toContain('Recorded events');
      // The assignment remains context for the child operation, without a separate review.
      expect(packet).toContain(' delegation ');
      expect(packet).not.toContain('priorToDelegation');
      expect(packet).toContain('CHILD_OWNED_REQUEST');
      expect(packet).toContain('"source":"record_id","value":"exact"');
      expect(packet).not.toContain('"target":{"definitionId"');
      expect(packet).not.toContain('Public plan for exact.');
      expect(packet).not.toContain('PRIVATE_SOURCE_MARKER');
      expect(f.effects).toBe(decision === 'approve' ? 1 : 0);
      const { carrier: child } = await f.assertRecordOnlyCreation('parent', 'auto-child');
      const calls = (await f.store.listExecutions(child.childSessionId!)).filter((e) =>
        /^mcp\.[^.]+\.[a-f0-9]{32}$/.test(e.definitionId),
      );
      expect(calls).toHaveLength(1);
      expect(!!calls[0]!.authorization?.dispatched).toBe(decision === 'approve');
    } finally {
      await f.close();
    }
  }, 25000);
}

for (const sharing of ['allow', 'clear', 'cookie', 'session'] as const)
  test('root isolated HTTP connection is borrowed only after explicit consent: ' +
    sharing, async () => {
    const f = await fixture('allowed', undefined, sharing);
    try {
      const cards = await f.run();
      expect(cards.map((c) => c.definitionId).filter((id) => id === 'mcp.connect')).toHaveLength(
        sharing === 'clear' ? 2 : 1,
      );
      expect(cards.some((c) => c.definitionId === 'mcp.source.connection')).toBeFalse();
      expect(cards).toHaveLength(sharing === 'clear' ? 3 : 2);
      expect(f.opens).toBe(sharing === 'allow' ? 1 : 2);
      expect(f.effects).toBe(1);
      const child = (await f.store.listExecutions('parent')).find((e) => e.childSessionId)!
        .childSessionId!;
      const executions = await f.store.listExecutions(child);
      expect(executions.filter((e) => e.definitionId === 'mcp.source.connection')).toHaveLength(
        sharing === 'allow' ? 0 : 1,
      );
      expect(
        executions.filter(
          (e) => e.definitionId.startsWith('mcp.mcp-') && e.authorization?.dispatched,
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(f.bodies)).not.toContain('PRIVATE_SOURCE_MARKER');
    } finally {
      await f.close();
    }
  }, 30000);

for (const mode of ['full', 'auto'] as const)
  test('scoped root MCP connection in ' + mode, async () => {
    const f = await fixture(
      'allowed',
      mode === 'auto' ? 'approve' : undefined,
      'allow',
      mode === 'full',
    );
    try {
      const cards = await f.run(30000, {
        commandId: 'mode-' + mode,
        content: 'PARENT_FIRST_TASK: delegate the change to exact.',
      });
      expect(cards.map((card) => card.definitionId)).toEqual(['mcp.connect']);
      expect(f.opens).toBe(1);
      expect(f.effects).toBe(1);
    } finally {
      await f.close();
    }
  }, 40000);

test('follow-up may use session consent for a new transport without inheriting the original handle', async () => {
  const f = await fixture('followup', undefined, 'allow');
  try {
    await f.run();
    expect(f.opens).toBe(1);
    expect(f.effects).toBe(1);
    const cards = await f.run(30000, {
      commandId: 'followup',
      content: 'FOLLOW_UP_ORIGINAL_CHILD',
    });
    expect(cards.filter((card) => card.definitionId === 'mcp.connect')).toHaveLength(0);
    expect(f.opens).toBe(2);
    expect(f.effects).toBe(2);
  } finally {
    await f.close();
  }
}, 50000);

test('an endpoint carrying headers requires isolated transports but only one session consent', async () => {
  const f = await fixture('allowed', undefined, 'header');
  try {
    const cards = await f.run(30000);
    expect(cards.filter((c) => c.definitionId === 'mcp.connect')).toHaveLength(1);
    expect(cards.filter((c) => c.definitionId === 'mcp.source.connection')).toHaveLength(0);
    expect(cards).toHaveLength(2);
    expect(f.opens).toBe(2);
    expect(f.effects).toBe(1);
    expect(JSON.stringify(f.bodies)).not.toContain('fixture-only');
  } finally {
    await f.close();
  }
}, 40000);

test('a query-bearing endpoint remains ineligible and never reaches the transport', async () => {
  const f = await fixture('allowed', undefined, 'query');
  try {
    await f.run(30000);
    expect(f.opens).toBe(0);
    expect(f.effects).toBe(0);
    expect(f.rpc).toEqual([]);
    expect(JSON.stringify(f.bodies)).not.toContain('fixture-only');
  } finally {
    await f.close();
  }
}, 40000);

for (const consent of ['allow', 'clear'] as const)
  test('later root turn borrows only the original live connection: ' + consent, async () => {
    const f = await fixture('late', undefined, consent);
    try {
      const first = await f.run(30000);
      expect(first.map((card) => card.definitionId)).toEqual(['mcp.connect']);
      expect(f.opens).toBe(1);
      expect(f.effects).toBe(0);
      const query = { expectedStoreId: f.expectedStoreId, sessionId: 'parent', subjectId: 'user' };
      const grants = await f.store.listPermissionGrants(query);
      expect(grants.items).toHaveLength(1);
      expect(grants.items[0]!.grant.contractId).toBe('builtin.mcp.session-connection');
      if (consent === 'clear')
        await f.store.clearPermissionGrants({
          ...query,
          commandId: 'clear-late',
          ifRevision: grants.revision,
        });
      const next = await f.run(30000, { commandId: 'later', content: 'PARENT_LATER_CHILD' });
      expect(next.filter((card) => card.definitionId === 'mcp.connect')).toHaveLength(
        consent === 'allow' ? 0 : 1,
      );
      expect(next).toHaveLength(consent === 'allow' ? 1 : 2);
      expect(f.opens).toBe(consent === 'allow' ? 1 : 2);
      expect(f.effects).toBe(1);
      const child = (await f.store.listExecutions('parent')).find((e) => e.childSessionId)!;
      expect(child.rootWorkCommandId).toBe('later');
    } finally {
      await f.close();
    }
  }, 60000);

test('stopping the connection keeps session consent without opening another transport until new work', async () => {
  const f = await fixture('late', undefined, 'allow');
  try {
    await f.run(30000);
    const query = { expectedStoreId: f.expectedStoreId, sessionId: 'parent', subjectId: 'user' };
    const job = (await f.store.listExecutions('parent')).find(
      (e) => e.definitionId === 'mcp.source.connection',
    )!;
    expect((await f.store.listPermissionGrants(query)).items).toHaveLength(1);
    await f.client.cancelExecution('parent', {
      expectedStoreId: f.expectedStoreId,
      commandId: 'stop-original',
      kind: 'execution.cancel',
      executionId: job.id,
    });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && (await f.store.getExecution(job.id))?.status === 'running')
      await Bun.sleep(30);
    expect((await f.store.getExecution(job.id))?.status).toBe('cancelled');
    expect((await f.store.listPermissionGrants(query)).items).toHaveLength(1);
    expect(f.opens).toBe(1);
    expect(f.effects).toBe(0);
    const cards = await f.run(30000, { commandId: 'later', content: 'PARENT_LATER_CHILD' });
    expect(
      cards.some(
        (c) => c.definitionId === 'mcp.connect' || c.definitionId === 'mcp.source.connection',
      ),
    ).toBeFalse();
    expect(f.opens).toBe(2);
    expect(f.effects).toBe(1);
  } finally {
    await f.close();
  }
}, 40000);
