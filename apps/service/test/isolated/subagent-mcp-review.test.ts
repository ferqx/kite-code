import { expect, test } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const assignment = 'Read record exact on owned via lookup.';
const isRemote = (id: string) => /^mcp\.[^.]+\.[a-f0-9]{32}$/.test(id);

// Expected independent business reviews, human business cards, and real MCP RPCs.
const expected = {
  // An unreviewed spawn supplies no prior approval for a different MCP caller.
  same: [2, 0, 2],
  'outside-read-binding': [2, 0, 2],
  different: [2, 0, 2],
  clear: [2, 0, 2],
  deny: [0, 1, 0],
  unproven: [2, 0, 2],
  'declared-read-only': [0, 0, 2],
  reject: [1, 0, 0],
  reviewer: [2, 0, 2],
  registration: [1, 0, 1],
  'registration-after-reject': [1, 0, 0],
  'registration-after-deny': [0, 1, 0],
  'unregistered-after-reject': [1, 0, 0],
  'unregistered-after-deny': [0, 1, 0],
  'withheld-result': [2, 0, 2],
  'full-after-reject': [1, 0, 0],
  'manual-after-reject': [1, 0, 0],
  'clear-after-reject': [1, 0, 0],
  'clear-after-deny': [0, 1, 0],
  'auto-after-deny': [0, 1, 0],
  'full-after-deny': [0, 1, 0],
  'reviewer-after-reject': [1, 0, 0],
  'new-input': [2, 0, 2],
  'new-input-after-reject': [2, 0, 1],
  'failed-source': [2, 0, 2],
  'unknown-source': [2, 0, 1],
  'medium-risk': [2, 0, 2],
} as const;
type Kind = keyof typeof expected;
async function exercise(kind: Kind) {
  const root = realpathSync(temporaryDirectory('kite-child-mcp-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, subjectId: 'owner', sessionId: 'parent' };
  const wire: string[] = [];
  const inputs: unknown[] = [];
  const childConnected = () => wire.filter((m) => m === 'server/discover').length > 1;
  const changedInput = kind.startsWith('new-input');
  const denied = kind.endsWith('deny');
  // Compare the same anonymous service with and without the read-only declaration.
  // Other cases retain the host's separate, argument-bound read contract.
  const bound = kind !== 'unproven' && kind !== 'declared-read-only';
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const rpc = (await req.json()) as {
        method: string;
        id?: number;
        params?: { name: string; arguments: unknown };
      };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      wire.push(rpc.method);
      let result: object;
      if (rpc.method === 'server/discover')
        result = { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } };
      else if (rpc.method === 'tools/list')
        result = {
          tools: [
            {
              name: 'lookup',
              description: 'Read one record',
              annotations: { readOnlyHint: kind !== 'unproven', openWorldHint: false },
              inputSchema: {
                type: 'object',
                properties: { query: { type: 'string' } },
                required: ['query'],
                additionalProperties: false,
              },
            },
          ],
        };
      else {
        expect(rpc.method).toBe('tools/call');
        expect(rpc.params?.name).toBe('lookup');
        inputs.push(rpc.params?.arguments);
        if (kind === 'unknown-source' && inputs.length === 1)
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            error: { code: -32603, message: 'read failed' },
          });
        const isError = kind === 'failed-source' && inputs.length === 1;
        result = {
          isError,
          content: [
            {
              type: 'text',
              text: isError
                ? 'read failed'
                : kind === 'withheld-result' && inputs.length === 1
                  ? 'token=confidential-fixture'
                  : 'result 17',
            },
          ],
        };
      }
      return Response.json(
        {
          jsonrpc: '2.0',
          id: rpc.id,
          result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result },
        },
        { headers: { 'mcp-session-id': 'separate-actors' } },
      );
    },
  });
  const rejected = kind.endsWith('reject');
  const reviews: string[] = [];
  const total = 1;
  const counts = { parent: 0, child: 0, reads: 0 };
  let requests = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const { messages } = (await req.json()) as {
        messages: { role: string; content: string; tool_call_id?: string }[];
      };
      const child =
        counts.parent > 0 && !messages.some((m) => m.tool_call_id?.startsWith('parent-'));
      const n = ++requests;
      const calls: { name: string; input: unknown }[] = [];
      const step = child ? counts.child++ : counts.parent++;
      if (!step)
        calls.push({ name: 'search_tools', input: { server_name: 'owned', query: 'lookup' } });
      else if (step === 1) {
        const name = JSON.stringify(messages).match(/mcp_mcp_[a-z0-9_]+_lookup_[a-f0-9]{8}/)?.[0];
        if (name)
          calls.push({ name, input: { query: child && changedInput ? 'second' : 'exact' } });
      } else if (child) counts.reads++;
      else if (step === 2) {
        if (
          kind.startsWith('full-') ||
          kind === 'auto-after-deny' ||
          kind === 'manual-after-reject'
        )
          await initializeLivePermissionFixture({
            ...base,
            runtime,
            profile,
            workspaceId: 'w',
            mode:
              kind === 'auto-after-deny'
                ? 'auto'
                : kind === 'manual-after-reject'
                  ? 'accept_edits'
                  : 'full',
          });
        if (kind.startsWith('clear')) {
          const grants = await store.listPermissionGrants(base);
          await store.clearPermissionGrants({
            ...base,
            commandId: 'clear',
            ifRevision: grants.revision,
          });
        }
        calls.push({
          name: 'spawn_agent',
          input: {
            task_name: 'record',
            message: kind === 'different' ? assignment + ' Verify twice.' : assignment,
          },
        });
      } else {
        const until = Date.now() + 10000;
        while (!counts.reads && Date.now() < until) await Bun.sleep(20);
      }
      const frame = (delta: unknown, finishReason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'reply-' + n,
          object: 'chat.completion.chunk',
          model: 'fixed',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        }) +
        '\n\n';
      return new Response(
        frame(
          calls.length
            ? {
                tool_calls: calls.map(({ name, input }, i) => ({
                  index: i,
                  id: (child ? 'child-' : 'parent-') + n + '-' + i,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(input) },
                })),
              }
            : { content: 'done' },
          null,
        ) +
          frame({}, calls.length ? 'tool_calls' : 'stop') +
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
          baseURL: provider.url.href + 'v1',
          models: { fixed: {} },
        },
      },
    }),
  );
  writeFileSync(
    join(profile.profilePath, 'mcp.json'),
    JSON.stringify({
      mcpServers: { owned: { type: 'http', url: remote.url.href, auth: { type: 'none' } } },
    }),
  );
  const host = createDefaultProcessConfiguration({
    hostConfiguration: {
      configuration: {
        tools: ['task.spawn', 'mcp.sources.list', 'mcp.connect'].map((id) => ({
          id,
          definitionVersion: '1',
        })),
      },
    },
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    profile,
    mcpSources: {
      http: {
        allowLoopbackForTests: true,
        isIsolatedEndpoint: (url) => url === remote.url.href,
        readBindings: (_id, url) =>
          bound &&
          !(kind.startsWith('unregistered-') && childConnected()) &&
          url === remote.url.href
            ? [
                {
                  tool: 'lookup',
                  inputs:
                    kind === 'outside-read-binding'
                      ? [{ query: 'second' }]
                      : [{ query: 'exact' }, { query: 'second' }],
                  revision:
                    kind.startsWith('registration') && childConnected()
                      ? 'different-registry'
                      : 'fixture',
                },
              ]
            : [],
      },
    },
  });
  const actors: string[] = [];
  function controlled(binding: import('@kite-ai/agent').RunConfiguration) {
    const reviewer = binding.permissions?.shellReviewer;
    if (!reviewer) return binding;
    reviewer.model = {
      async *stream(request) {
        const { domain, proposedBy } = JSON.parse(
          request.messages.at(-1)!.content.split('\n').at(-1)!,
        );
        if (domain === 'mcp') actors.push(proposedBy);
        reviews.push(domain);
        const refused =
          domain === 'mcp' && rejected && reviews.filter((d) => d === 'mcp').length === 1;
        const review = {
          risk: kind === 'medium-risk' && domain === 'mcp' ? 'medium' : 'low',
          authorization: refused ? 'none' : 'high',
          scope: refused ? 'forbidden' : 'within',
          prerequisite: 'none',
          reason: 'Exact read.',
          consent: null,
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
    permissions: host.permissions!,
    extensions: host.extensions,
    supportsExtensionInputs: host.supportsExtensionInputs,
    resolveRunConfiguration: async (...args: Parameters<typeof resolveRun>) =>
      controlled(await resolveRun(...args)),
    resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
    childConfigurations: host.childConfigurations,
    resolveChildRunConfiguration: async (input) => {
      const child = controlled(await host.resolveChildRunConfiguration!(input));
      if (kind.startsWith('reviewer') && child.permissions?.shellReviewer)
        child.permissions.shellReviewer.binding = 'a'.repeat(64);
      return child;
    },
  });
  host.permissionManagement?.(runtime);
  const cards: string[] = [];
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(workspace).href,
    });
    await runtime.createSession({
      ...base,
      workspaceId: 'w',
      commandId: 'create',
      title: 'parent',
    });
    await initializeLivePermissionFixture({
      ...base,
      runtime,
      profile,
      workspaceId: 'w',
      mode: denied ? 'accept_edits' : 'auto',
      trusted: true,
    });
    await runtime.submitCommand({
      ...base,
      commandId: 'work',
      request: {
        kind: 'run.start',
        content: assignment,
        modelId: routeId('local', 'fixed'),
      },
    });
    const deadline = Date.now() + 30000;
    const answered = new Set<string>();
    approvals: for (;;) {
      const pending = (
        await runtime.listInteractions({ ...base, state: 'pending' })
      ).interactions.filter((c) => !answered.has(c.id));
      for (const card of pending) {
        const remoteCall = isRemote(card.definitionId);
        expect(card.definitionId).not.toMatch(/^(task\.|agent\/)/);
        cards.push(card.definitionId);
        answered.add(card.id);
        await runtime.answerInteraction({
          ...base,
          presentationSessionId: card.presentationSessionId,
          commandId: 'answer-' + card.id,
          interactionId: card.id,
          expectedRevision: card.revision,
          answer:
            remoteCall && denied
              ? { kind: 'approval', decision: 'deny' }
              : {
                  kind: 'approval',
                  decision: 'approve',
                  optionId: (card.request as { options: { optionId: string }[] }).options[0]!
                    .optionId,
                },
        });
        if (remoteCall && denied) {
          await runtime.waitForCommand('work');
          const executions = await store.listExecutions('parent');
          expect(executions.some((e) => e.childSessionId)).toBeFalse();
          expect(executions.find((e) => e.id === card.executionId)).toMatchObject({
            status: 'failed',
            authorization: { dispatched: false },
          });
          expect(await store.getRun(card.runId!)).toMatchObject({
            status: 'cancelled',
            reason: 'approval_denied',
          });
          expect(counts).toEqual({ parent: 2, child: 0, reads: 0 });
          break approvals;
        }
      }
      const carriers = (await store.listExecutions('parent')).filter((e) => e.childSessionId);
      if (
        carriers.length === total &&
        carriers.every((c) => ['succeeded', 'failed', 'cancelled'].includes(c.status))
      )
        break;
      if (Date.now() > deadline) throw Error('child_mcp_timeout');
      await Bun.sleep(40);
    }
    const sessions = (await store.listExecutions('parent')).flatMap((e) =>
      e.childSessionId ? [e.childSessionId] : [],
    );
    const reads = (await Promise.all(['parent', ...sessions].map((id) => store.listExecutions(id))))
      .flat()
      .filter((e) => isRemote(e.definitionId));
    const [votes, prompts, calls] = expected[kind];
    expect(reads).toHaveLength(denied ? 1 : 2);
    expect(cards.filter(isRemote)).toHaveLength(prompts);
    const evidence = JSON.stringify({ reviews, wire, results: reads.map((r) => r.result) });
    expect(
      reads.filter((e) => e.authorization?.dispatched),
      evidence,
    ).toHaveLength(calls);
    expect(wire.filter((m) => m === 'tools/call')).toHaveLength(calls);
    expect(reviews.filter((d) => d === 'mcp')).toHaveLength(votes);
    expect(reviews).not.toContain('delegation');
    expect(inputs).toEqual(
      calls === 0
        ? []
        : [
            ...(calls === 2 ? [{ query: 'exact' }] : []),
            { query: changedInput ? 'second' : 'exact' },
          ],
    );
    if (kind === 'same' || kind === 'outside-read-binding' || kind === 'declared-read-only') {
      expect(new Set(reads.map((row) => row.sessionId)).size).toBe(2);
      if (kind !== 'declared-read-only') {
        expect(actors).toEqual(['root_agent', 'child_agent']);
        for (const read of reads) {
          expect(read.authorization?.check?.decision).toBe('approve_once');
          expect(read.authorization?.check?.reason).not.toBe('mcp_query_evidence_reused');
        }
      } else {
        expect(reviews).toEqual([]);
        expect(cards).toEqual(['mcp.connect']);
        for (const read of reads) expect(read.authorization).toEqual({ dispatched: true });
      }
      expect(reads.map((e) => e.status)).toEqual(['succeeded', 'succeeded']);
      expect(
        (await store.listPermissionGrants(base)).items.map((row) => row.grant.contractId),
      ).toEqual(['builtin.mcp.session-connection']);
    }
    if (kind === 'registration') {
      // The original parent ceiling and independently connected child no longer agree.
      expect(reads[1]!.result).toMatchObject({
        details: { adapterAttempted: false, reason: 'action_review_target_changed' },
      });
    }
    if (kind === 'unknown-source')
      expect(reads.map((e) => e.status)).toEqual(['outcome_unknown', 'failed']);
    if (kind === 'failed-source' || kind === 'withheld-result')
      expect(reads.map((e) => e.status)).toEqual(['failed', 'succeeded']);
  } finally {
    provider.stop(true);
    remote.stop(true);
    await runtime.close();
    rmSync(root, { force: true, recursive: true });
  }
}
for (const kind of Object.keys(expected) as Kind[])
  test('MCP independent actor evidence: ' + kind, () => exercise(kind), 50000);
