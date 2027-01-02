import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyMcpBorrow } from '../../../../packages/agent/src/storage/sqlite/mcp-borrow';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const assignment = 'Read record exact on owned via lookup.';
const isRemote = (id: string) => /^mcp\.[^.]+\.[a-f0-9]{32}$/.test(id);

type Kind =
  | 'shared'
  | 'cold-siblings'
  | 'separate'
  | 'clear'
  | 'deny'
  | 'deny-connection'
  | 'later'
  | 'once'
  | 'parent-first'
  | 'pending-owner'
  | 'pending-deny'
  | 'cancel-owner'
  | 'other-source'
  | 'cancel-waiter'
  | 'revoke-read';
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
              annotations: { readOnlyHint: true, openWorldHint: false },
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
        expect(rpc.params?.arguments).toEqual({ query: 'exact' });
        result = { content: [{ type: 'text', text: 'result 17' }] };
      }
      return Response.json(
        {
          jsonrpc: '2.0',
          id: rpc.id,
          result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result },
        },
        kind === 'separate' ? { headers: { 'mcp-session-id': 'fixture' } } : undefined,
      );
    },
  });
  const stagger = kind === 'later' || kind === 'revoke-read';
  const pendingOwner = [
    'pending-owner',
    'pending-deny',
    'cancel-waiter',
    'cancel-owner',
    'other-source',
  ].includes(kind);
  const total =
    pendingOwner ||
    stagger ||
    kind === 'shared' ||
    kind === 'deny-connection' ||
    kind === 'parent-first'
      ? 3
      : 2;
  const active = kind === 'cancel-waiter' || kind === 'other-source' ? total - 1 : total;
  const counts = { parent: 0, child: 0, reads: 0 };
  let requests = 0;
  let checked = false;
  let failure: unknown;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const { messages } = (await req.json()) as {
        messages: { role: string; content: string; tool_call_id?: string }[];
      };
      const other = messages.some((m) => m.role === 'user' && m.content === 'Read other.');
      const child = other || messages.some((m) => m.role === 'user' && m.content === assignment);
      const n = ++requests;
      const calls: { name: string; input: unknown }[] = [];
      if (!child) {
        const step = counts.parent++;
        if (!step && kind === 'cold-siblings') {
          for (let i = 0; i < total; i++)
            calls.push({
              name: 'spawn_agent',
              input: { task_name: 'record ' + i, message: assignment },
            });
        } else if (!step && pendingOwner) {
          for (let i = 0; i < total; i++)
            calls.push({
              name: 'spawn_agent',
              input: {
                task_name: 'record ' + i,
                message: kind === 'other-source' && i === 0 ? 'Read other.' : assignment,
              },
            });
          calls.push({ name: 'search_tools', input: { server_name: 'owned', query: 'lookup' } });
        } else if (!step)
          calls.push({ name: 'search_tools', input: { server_name: 'owned', query: 'lookup' } });
        else if (kind === 'parent-first' && step === 1) {
          const name = JSON.stringify(messages).match(/mcp_mcp_[a-z0-9_]+_lookup_[a-f0-9]{8}/)?.[0];
          if (!name) throw Error('missing_root_lookup');
          calls.push({ name, input: { query: 'exact' } });
        } else if (
          !pendingOwner &&
          kind !== 'cold-siblings' &&
          (step === (kind === 'parent-first' ? 2 : 1) || (stagger && step === 2))
        ) {
          if (stagger && step === 2) {
            const until = Date.now() + 15000;
            while (counts.reads === 0 && Date.now() < until) await Bun.sleep(25);
            if (kind === 'revoke-read') {
              const page = await store.listPermissionGrants(base);
              await store.clearPermissionGrants({
                ...base,
                commandId: 'clear-query',
                ifRevision: page.revision,
              });
            }
          }
          for (let i = stagger && step === 2 ? 1 : 0; i < (stagger && step === 1 ? 1 : total); i++)
            calls.push({
              name: 'spawn_agent',
              input: { task_name: 'record ' + i, message: assignment },
            });
        } else {
          const until = Date.now() + 18000;
          while (counts.reads < (kind === 'cancel-waiter' ? active : total) && Date.now() < until)
            await Bun.sleep(25);
        }
      } else {
        counts.child++;
        if (!messages.some((m) => m.role === 'tool'))
          calls.push({
            name: 'search_tools',
            input: { server_name: other ? 'other' : 'owned', query: 'lookup' },
          });
        else if (!messages.some((m) => m.tool_call_id?.startsWith('lookup-'))) {
          const name = JSON.stringify(messages).match(/mcp_mcp_[a-z0-9_]+_lookup_[a-f0-9]{8}/)?.[0];
          if (name) calls.push({ name, input: { query: 'exact' } });
          else counts.reads++;
        } else {
          if (kind === 'shared' && !checked) {
            checked = true;
            try {
              verifyInterruptedConnection(profile.databasePath, expectedStoreId);
            } catch (error) {
              failure = error;
            }
          }
          counts.reads++;
        }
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
                  id: (name.includes('lookup_') ? 'lookup-' : 'call-') + n + '-' + i,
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
      mcpServers: {
        ...(kind === 'other-source'
          ? { other: { type: 'http', url: remote.url.href + 'other', auth: { type: 'none' } } }
          : {}),
        owned: { type: 'http', url: remote.url.href, auth: { type: 'none' } },
      },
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
          url === remote.url.href
            ? [{ tool: 'lookup', inputs: [{ query: 'exact' }], revision: 'fixture' }]
            : [],
      },
    },
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: host.permissions!,
    extensions: host.extensions,
    supportsExtensionInputs: host.supportsExtensionInputs,
    resolveRunConfiguration: host.resolveRunConfiguration,
    resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
    childConfigurations: host.childConfigurations,
    resolveChildRunConfiguration: host.resolveChildRunConfiguration,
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
      mode: 'accept_edits',
      trusted: true,
    });
    await runtime.submitCommand({
      ...base,
      commandId: 'work',
      request: {
        kind: 'run.start',
        content: 'Have both child agents read record exact on owned via lookup.',
        modelId: routeId('local', 'fixed'),
      },
    });
    const deadline = Date.now() + 30000;
    let cleared = false;
    let observed = false;
    let cancelledChild: string | undefined;
    const answered = new Set<string>();
    for (;;) {
      const pending = (
        await runtime.listInteractions({ ...base, state: 'pending' })
      ).interactions.filter((c) => !answered.has(c.id));
      if (kind === 'cold-siblings' && !observed) {
        if (pending.length < total) {
          if (Date.now() > deadline) throw Error('missing_parallel_connections');
          await Bun.sleep(25);
          continue;
        }
        expect(
          pending.every((c) => c.definitionId === 'mcp.connect' && c.sessionId !== 'parent'),
        ).toBeTrue();
        expect(wire).toHaveLength(0);
        observed = true;
      }
      if (pendingOwner && !observed && pending.length) {
        const jobs = (await store.listExecutions('parent')).filter((e) => e.childSessionId);
        const attempts = (
          await Promise.all(jobs.map((j) => store.listExecutions(j.childSessionId!)))
        )
          .flat()
          .filter((e) => e.definitionId === 'mcp.connect');
        if (attempts.length !== total || (kind === 'other-source' && pending.length < 2)) {
          if (Date.now() > deadline) throw Error('missing_child_attempt');
          await Bun.sleep(40);
          continue;
        }
        expect(
          attempts.every((e) => e.status === 'planned' && !e.authorization?.dispatched),
        ).toBeTrue();
        expect(pending.filter((card) => card.sessionId === 'parent')).toHaveLength(1);
        expect(pending).toHaveLength(kind === 'other-source' ? 2 : 1);
        expect(wire).toEqual([]);
        observed = true;
        if (kind === 'cancel-owner') {
          expect(pending.map((card) => card.definitionId)).toEqual(['mcp.connect']);
          await runtime.cancelCommand({
            ...base,
            commandId: 'stop-parent',
            targetCommandId: 'work',
          });
          await runtime.waitForCommand('work', { timeoutMs: 10000 });
          expect((await runtime.listInteractions(base)).interactions).toMatchObject([
            { id: pending[0]!.id, definitionId: 'mcp.connect', state: 'cancelled' },
          ]);
          expect(answered.size).toBe(0);
          expect(wire).toEqual([]);
          expect(
            (await store.listExecutions('parent')).some(
              (e) => e.definitionId === 'mcp.source.connection',
            ),
          ).toBeFalse();
          expect(
            (await runtime.listInteractions({ ...base, state: 'pending' })).interactions,
          ).toHaveLength(0);
          return;
        }
        if (kind === 'cancel-waiter') {
          cancelledChild = jobs[0]!.childSessionId!;
          await runtime.cancelExecution({
            ...base,
            commandId: 'stop-reader',
            executionId: jobs[0]!.id,
          });
        }
      }
      for (const card of pending) {
        const options = (card.request as { options: { optionId: string; contractId?: string }[] })
          .options;
        const remoteCall = isRemote(card.definitionId);
        const reuse = options.find((o) => o.optionId.startsWith('family-'));
        if (remoteCall) {
          // Let the issuing owner validate the original human answer. Never
          // submit a second answer on behalf of a concurrent waiting sibling.
          if (cards.filter((c) => c === 'reuse').length >= (kind === 'revoke-read' ? 2 : 1))
            continue;
          expect(options).toHaveLength(2);
          expect(options[1]).toMatchObject({
            contractId: 'builtin.mcp.session-tool',
            presentation: { label: '允许后续执行', details: [] },
          });
          expect(reuse).toBeDefined();
          // The shared case deliberately queues all three before answering one.
          if (
            kind === 'shared' &&
            !cards.includes('reuse') &&
            pending.filter((c) => isRemote(c.definitionId)).length < total
          )
            continue;
        }
        const share = options.find((o) => o.contractId === 'builtin.mcp.session-connection');
        if (kind === 'cold-siblings' && share && cards.includes('mcp.connect')) continue;
        if (kind === 'clear' && remoteCall && !cleared) {
          const grants = await store.listPermissionGrants(base);
          await store.clearPermissionGrants({
            ...base,
            commandId: 'clear',
            ifRevision: grants.revision,
          });
          cleared = true;
        }
        const selected = remoteCall
          ? ['clear', 'deny', 'once'].includes(kind)
            ? undefined
            : reuse
          : share;
        cards.push(remoteCall && selected ? 'reuse' : card.definitionId);
        answered.add(card.id);
        await runtime.answerInteraction({
          ...base,
          presentationSessionId: card.presentationSessionId,
          commandId: 'answer-' + card.id,
          interactionId: card.id,
          expectedRevision: card.revision,
          answer:
            (remoteCall && kind === 'deny') ||
            kind === 'deny-connection' ||
            kind === 'pending-deny' ||
            (kind === 'other-source' && card.sessionId !== 'parent' && !remoteCall)
              ? { kind: 'approval', decision: 'deny' }
              : { kind: 'approval', decision: 'approve', optionId: selected?.optionId ?? 'once' },
        });
        if (kind === 'deny-connection') {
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
          expect(cards).toEqual(['mcp.connect']);
          expect(wire).toEqual([]);
          return;
        }
        if (remoteCall && selected) break;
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
    const reads = (await Promise.all(sessions.map((id) => store.listExecutions(id))))
      .flat()
      .filter((e) => isRemote(e.definitionId));
    if (kind === 'pending-deny') {
      expect(sessions).toHaveLength(total);
      expect(cards).toEqual(['mcp.connect']);
      expect(reads).toHaveLength(0);
      expect(wire).toEqual([]);
      const attempts = (await Promise.all(sessions.map((id) => store.listExecutions(id))))
        .flat()
        .filter((e) => e.definitionId === 'mcp.connect');
      expect(attempts).toHaveLength(total);
      expect(attempts.every((e) => !e.authorization?.dispatched)).toBeTrue();
      return;
    }
    if (pendingOwner) expect(observed).toBeTrue();
    if (cancelledChild) {
      const affected = await store.listExecutions(cancelledChild);
      expect(
        affected.some((e) => e.definitionId === 'mcp.connect' && e.authorization?.dispatched),
      ).toBeFalse();
      expect(affected.some((e) => isRemote(e.definitionId))).toBeFalse();
    }
    const approved = kind !== 'deny' && kind !== 'clear';
    if (failure) throw failure;
    if (kind === 'shared') expect(checked).toBe(true);
    expect(cards.filter((id) => id === 'mcp.connect')).toHaveLength(
      kind === 'revoke-read' || kind === 'other-source' ? 2 : 1,
    );
    expect(cards).not.toContain('mcp.source.connection');
    expect(reads).toHaveLength(active);
    expect(reads.filter((e) => e.authorization?.dispatched)).toHaveLength(approved ? active : 0);
    expect(wire.filter((m) => m === 'tools/call')).toHaveLength(
      approved ? active + (kind === 'parent-first' ? 1 : 0) : 0,
    );
    expect(wire.filter((m) => m === 'server/discover')).toHaveLength(
      kind === 'cold-siblings' ? 2 : kind === 'separate' || kind === 'revoke-read' ? 3 : 1,
    );
    if (approved) {
      expect(cards.filter((x) => x === 'reuse')).toHaveLength(
        kind === 'once' ? 0 : kind === 'revoke-read' ? 2 : 1,
      );
      expect(cards.filter(isRemote)).toHaveLength(kind === 'once' ? total : 0);
    }
  } finally {
    provider.stop(true);
    remote.stop(true);
    await runtime.close();
    rmSync(root, { force: true, recursive: true });
  }
}
for (const kind of [
  'shared',
  'cold-siblings',
  'separate',
  'clear',
  'deny',
  'deny-connection',
  'later',
  'once',
  'parent-first',
  'revoke-read',
  'pending-owner',
  'pending-deny',
  'cancel-waiter',
  'cancel-owner',
  'other-source',
] as const)
  test('child MCP boundary: ' + kind, () => exercise(kind), 50000);

// Capture a consistent copy during child execution. Never mutate the live store.
function verifyInterruptedConnection(path: string, expectedStoreId: string) {
  const copy = new Database(':memory:');
  try {
    copy.run('ATTACH DATABASE ? AS source', [path]);
    copy.transaction(() => {
      for (const name of [
        'permission_grant',
        'execution',
        'command',
        'interaction',
        'run',
        'session',
      ])
        copy.run('CREATE TABLE ' + name + ' AS SELECT * FROM source.' + name);
    })();
    copy.run('DETACH DATABASE source');
    const row = copy
      .query(
        "SELECT id,dispatch_authorization_json AS auth FROM execution WHERE dispatched=1 AND dispatch_authorization_json LIKE '%mcpBorrowProof%' ORDER BY rowid LIMIT 1",
      )
      .get() as { id: string; auth: string };
    expect(row).toBeTruthy();
    const db = {
      row: (sql: string, ...params: string[]) => copy.query(sql).get(...params),
    } as unknown as Parameters<typeof verifyMcpBorrow>[0];
    const verify = () =>
      verifyMcpBorrow(db, {
        executionId: row.id,
        expectedStoreId,
        authorization: JSON.parse(row.auth),
      } as Parameters<typeof verifyMcpBorrow>[1]);
    verify();
    const changes = [
      "UPDATE execution SET child_configuration_json=json_set(child_configuration_json,'$.id','explore') WHERE child_session_id IS NOT NULL",
      "UPDATE execution SET definition_version='other' WHERE child_session_id IS NOT NULL",
      "UPDATE command SET request_json=json_set(request_json,'$.configurationId','explore') WHERE kind='child.start'",
      "UPDATE command SET request_json=json_set(request_json,'$.configurationVersion','other') WHERE kind='child.start'",
      "UPDATE run SET origin_store_id='other' WHERE session_id!='parent'",
      "UPDATE run SET origin_store_id='other' WHERE session_id='parent'",

      'UPDATE permission_grant SET revoked_seq=1',
      "UPDATE permission_grant SET subject_id='changed'",
      "UPDATE permission_grant SET workspace_id='changed'",
      "UPDATE permission_grant SET origin_store_id='other'",
      "UPDATE execution SET state='failed' WHERE adapter_id='mcp.source.connection'",
      "UPDATE execution SET cancel_requested=1 WHERE adapter_id='mcp.source.connection'",
      "UPDATE execution SET dispatched=0 WHERE adapter_id='mcp.connect'",
      "UPDATE execution SET intent_json='{}' WHERE adapter_id='mcp.connect'",
      "UPDATE execution SET state='cancelled' WHERE child_session_id IS NOT NULL",
      "UPDATE execution SET cancel_requested=1 WHERE adapter_id='task.spawn'",
      "UPDATE execution SET root_work_seq=root_work_seq+1 WHERE session_id!='parent'",
      "UPDATE command SET cancelled=1 WHERE kind='child.start'",
      "UPDATE command SET request_json='{}' WHERE kind='child.start'",
      "UPDATE run SET is_active=0 WHERE session_id!='parent'",
      "UPDATE run SET cancel_requested=1 WHERE session_id='parent'",
      "UPDATE session SET delete_requested=1 WHERE id!='parent'",
      "UPDATE session SET stop_boundary=999999 WHERE id='parent'",
      "UPDATE session SET root_id='other' WHERE id!='parent'",
      "UPDATE interaction SET answer_json='{}' WHERE session_id='parent'",
      "UPDATE interaction SET revision=revision+1 WHERE session_id='parent'",
    ];
    for (const sql of changes) {
      copy.run('SAVEPOINT scenario');
      try {
        expect(copy.run(sql).changes).toBeGreaterThan(0);
        expect(verify, sql).toThrow(/permission_grant/);
      } finally {
        copy.run('ROLLBACK TO scenario');
        copy.run('RELEASE scenario');
      }
      verify();
    }
  } finally {
    copy.close();
  }
}
