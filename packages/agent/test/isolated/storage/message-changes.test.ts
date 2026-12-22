import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { semanticDigest } from '../../../src/json';
import { createSqliteConversationReaders, openSqliteStore } from '../../../src/sqlite';
import { SqliteOperations } from '../../../src/storage/sqlite/operations';

async function fixture() {
  const dataRoot = temporaryDirectory('kite-message-changes-');
  const profile = { dataRoot, profile: 'isolated' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: 'file:///isolated',
    name: 'test',
  });
  await store.createSession({
    expectedStoreId,
    sessionId: 's',
    workspaceId: 'w',
    commandId: 'create',
    subjectId: 'owner',
    title: 'history',
  });
  await store.acceptCommand({
    expectedStoreId,
    sessionId: 's',
    commandId: 'work',
    subjectId: 'owner',
    request: { kind: 'run.start', content: 'original task' },
  });
  const owner = (await store.acquireSessionOwner('s', 'test-host'))!;
  const run = await store.startRun({
    expectedStoreId,
    owner,
    commandId: 'work',
    configuration: {},
  });
  await store.planExecution({
    expectedStoreId,
    owner,
    sessionId: 's',
    runId: run.id,
    executionId: 'model',
    originCommandId: 'work',
    stepId: 'model',
    callId: 'model',
    kind: 'model',
    definitionId: 'model',
    definitionVersion: '1',
    input: {},
    decisionSource: {},
  });
  await store.markDispatching({
    expectedStoreId,
    owner,
    executionId: 'model',
    authorization: {
      allowed: true,
      revision: '0',
      definitionVersion: '1',
      inputDigest: await semanticDigest({}),
    },
    requirements: [],
    freshness: { checked: true, source: {} },
  });
  const db = new Database(join(dataRoot, 'isolated', 'core.db'));
  const ops = new SqliteOperations(db, false);
  return {
    store,
    db,
    ops,
    profile,
    owner,
    expectedStoreId,
    run,
    async close() {
      ops.releaseStatements();
      db.close();
      await store.close();
    },
  };
}

test('a verified window routes subsequent cursor reads without waiting for the writer', async () => {
  const f = await fixture();
  const readers = createSqliteConversationReaders(
    {
      getSession: async () => {
        throw Error('writer queue held');
      },
    },
    f.profile,
  );
  try {
    const { session } = await f.store.getView('s');
    await expect(readers.forSession('unverified')).rejects.toThrow('writer queue held');
    const window = await readers.readConversationWindow({
      expectedStoreId: f.expectedStoreId,
      sessionId: session.id,
      contextSelectionId: session.contextSelectionId,
      limit: 24,
    });
    await f.store.persistModelPartial({
      expectedStoreId: f.expectedStoreId,
      owner: f.owner,
      executionId: 'model',
      content: 'Committed after the conversation window',
    });
    const reader = await readers.forSession('s');
    const current = await f.store.getView('s');
    const changes = await reader.listMessageChanges({
      expectedStoreId: f.expectedStoreId,
      sessionId: session.id,
      afterCursor: window.snapshotCursor,
      upperCursor: current.snapshotCursor,
      upperSeq: current.session.nextSeq,
    });
    expect(changes.messages).toMatchObject([
      { id: 'partial_model', content: 'Committed after the conversation window' },
    ]);
  } finally {
    try {
      await readers.close();
    } finally {
      await f.close();
    }
  }
});

test('child readers start on demand, share one admission and never reopen after shutdown', async () => {
  const f = await fixture();
  let started = 0;
  const readers = createSqliteConversationReaders(f.store, f.profile, () => {
    started++;
  });
  try {
    const main = await readers.forSession('s');
    expect((await main.getMetadata()).storeId).toBe(f.expectedStoreId);
    expect(started).toBe(0);
    const [first, second] = await Promise.all([readers.children(), readers.children()]);
    expect(first).toBe(second);
    expect(first).not.toBe(main);
    expect((await first.getMetadata()).storeId).toBe(f.expectedStoreId);
    expect(started).toBe(1);
    await readers.close();
    await expect(readers.children()).rejects.toThrow('store_closed');
    expect(started).toBe(1);
  } finally {
    await readers.close();
    await f.close();
  }
});

test('the private opening hint prewarms a live child but skips deleted children', async () => {
  const f = await fixture();
  try {
    f.db.run(
      "INSERT INTO session (id,workspace_id,parent_id,root_id,title,context_selection_id) VALUES ('c','w','s','s','child','selection')",
    );
    for (const deleted of [false, true]) {
      if (deleted) f.db.run("UPDATE session SET delete_requested=1 WHERE id='c'");
      let started = 0;
      const readers = createSqliteConversationReaders(f.store, f.profile, () => {
        started++;
      });
      try {
        const main = await readers.forSession('s');
        const metadata = await main.getMetadata();
        expect(metadata).not.toHaveProperty('hasChildren');
        expect(started).toBe(deleted ? 0 : 1);
      } finally {
        await readers.close();
      }
    }
  } finally {
    await f.close();
  }
});

test('history and estimates borrow only idle readers and recheck identity after idle exit', async () => {
  const f = await fixture();
  const session = (await f.store.getSession('s'))!;
  const readers = createSqliteConversationReaders(
    {
      async getSession(id) {
        return id === 's' ? session : { ...session, id, parentSessionId: 's' };
      },
    },
    f.profile,
    () => {},
    100,
  );
  const original = Worker.prototype.postMessage;
  const history: Worker[] = [];
  const closed = new Set<Worker>();
  const parked = Promise.withResolvers<void>();
  let release: (() => void) | undefined;
  try {
    const main = await readers.modelHistory('s');
    const child = await readers.modelHistory('child');
    const estimates = await readers.estimates();
    Worker.prototype.postMessage = function (message, options) {
      const forward = () =>
        original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
      if (message?.method === 'getMetadata') history.push(this);
      if (message?.method === 'close') closed.add(this);
      if (message?.method === 'getChanges' && !release) {
        release = forward;
        parked.resolve();
        return;
      }
      forward();
    };
    await main.getMetadata();
    await estimates.getMetadata();
    await child.getMetadata();
    expect(new Set(history).size).toBe(1);
    const cancel = new AbortController();
    const pending = child.getChanges({ after: '0', limit: 1 }, cancel.signal);
    await parked.promise;
    cancel.abort(new Error('aborted'));
    await expect(pending).rejects.toThrow('aborted');
    await main.getMetadata();
    expect(history[3]).not.toBe(history[0]);
    await Bun.sleep(250);
    expect(closed.has(history[0]!)).toBe(false);
    expect(closed.has(history[3]!)).toBe(true);
    release!();
    const deadline = Date.now() + 3000;
    while (!closed.has(history[0]!)) {
      expect(Date.now()).toBeLessThan(deadline);
      await Bun.sleep(20);
    }
    expect((await child.getMetadata()).storeId).toBe(f.expectedStoreId);
    expect(history.at(-1)).not.toBe(history[0]);
    await readers.close();
    await expect(main.getMetadata()).rejects.toThrow('store_closed');
  } finally {
    if (!closed.has(history[0]!)) release?.();
    Worker.prototype.postMessage = original;
    await readers.close();
    await f.close();
  }
}, 15000);

test('main and child model history own separate WAL readers and close both', async () => {
  const f = await fixture();
  const session = (await f.store.getSession('s'))!;
  let authorityCalls = 0;
  const readers = createSqliteConversationReaders(
    {
      async getSession(id) {
        authorityCalls++;
        if (id === session.id) return session;
        return id === 'child' ? { ...session, id, parentSessionId: session.id } : null;
      },
    },
    f.profile,
  );
  const original = Worker.prototype.postMessage;
  const parked = Promise.withResolvers<void>();
  const workers: Worker[] = [];
  const closed = new Set<Worker>();
  let releaseMainRead: (() => void) | undefined;
  try {
    const main = await readers.modelHistory(session.id);
    const child = await readers.modelHistory('child');
    expect(await readers.modelHistory(session.id)).toBe(main);
    expect(await readers.modelHistory('child')).toBe(child);
    expect(authorityCalls).toBe(2);
    Worker.prototype.postMessage = function (message, options) {
      const forward = () =>
        original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
      if (message?.method === 'getMetadata') {
        workers.push(this);
        if (workers.length === 1) {
          releaseMainRead = forward;
          parked.resolve();
          return;
        }
      } else if (message?.method === 'close') closed.add(this);
      forward();
    };

    const mainRead = main.getMetadata();
    void mainRead.catch(() => {});
    await parked.promise;
    expect((await child.getMetadata()).storeId).toBe(f.expectedStoreId);
    expect(workers).toHaveLength(2);
    expect(workers[0]).not.toBe(workers[1]);
    releaseMainRead!();
    releaseMainRead = undefined;
    expect((await mainRead).storeId).toBe(f.expectedStoreId);

    await readers.close();
    expect(workers.every((worker) => closed.has(worker))).toBe(true);
    await expect(main.getMetadata()).rejects.toMatchObject({ code: 'store_closed' });
    await expect(child.getMetadata()).rejects.toMatchObject({ code: 'store_closed' });
  } finally {
    Worker.prototype.postMessage = original;
    releaseMainRead?.();
    try {
      await readers.close();
    } finally {
      await f.close();
    }
  }
});

test('durable changes read only same-seq partial updates beyond 5000 historical messages, including replay and worker reopen', async () => {
  const f = await fixture();
  try {
    f.ops.tx(() => {
      for (let index = 0; index < 5001; index++)
        f.ops.appendMessage(
          's',
          f.run.id,
          { content: `saved-${index}` },
          'assistant',
          'complete',
          `old-${index}`,
        );
    });
    const partial = (content: string) =>
      f.store.persistModelPartial({
        expectedStoreId: f.expectedStoreId,
        owner: f.owner,
        executionId: 'model',
        content,
      });
    await partial('first');
    const before = await f.store.getView('s');
    const original = (await f.store.listMessages('s', { afterSeq: '5000', limit: 200 })).find(
      (message) => message.id === 'partial_model',
    )!;
    await partial('first second');
    await partial('first second third');
    const after = await f.store.getView('s');
    expect(after.session.nextSeq).toBe(before.session.nextSeq);
    const input = {
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      afterCursor: before.snapshotCursor,
      upperCursor: after.snapshotCursor,
      upperSeq: after.session.nextSeq,
    };
    const page = await f.store.listMessageChanges(input);
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]).toMatchObject({
      id: original.id,
      seq: original.seq,
      content: 'first second third',
    });
    expect(page.nextCursor).toBe(after.snapshotCursor);
    expect(page.removedIds).toEqual([]);
    expect(await f.store.listMessageChanges(input)).toEqual(page);
    const empty = await f.store.listMessageChanges({ ...input, afterCursor: page.nextCursor });
    expect(empty.messages).toEqual([]);
    expect(empty.nextCursor).toBe(page.nextCursor);
    const { metadata } = await f.store.getChanges({ after: '0', limit: 1 });
    expect(metadata.lastChangeCursor).toBe(after.snapshotCursor);
    // A new SQLite reader uses persisted events; no in-memory SSE journal is required.
    const reopened = new SqliteOperations(f.db, false);
    try {
      expect(reopened.call('listMessageChanges', [input])).toEqual(page);
    } finally {
      reopened.releaseStatements();
    }
  } finally {
    await f.close();
  }
});

test('metadata changes re-project old dependent rows and cursor pages advance even when no public row exists', async () => {
  const f = await fixture();
  try {
    f.ops.tx(() => {
      for (let index = 0; index < 5; index++)
        f.ops.appendMessage(
          's',
          f.run.id,
          { content: 'input', sourceIds: ['work'] },
          'user',
          'complete',
          `dependent-${index}`,
        );
    });
    const before = await f.store.getView('s');
    f.ops.tx(() => f.ops.event('foreign', 'name', 'session.renamed'));
    const after = await f.store.getView('s');
    const input = {
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      afterCursor: before.snapshotCursor,
      upperCursor: after.snapshotCursor,
      upperSeq: after.session.nextSeq,
      limit: 2,
    };
    let afterSeq = '0';
    const ids: string[] = [];
    for (;;) {
      const page = await f.store.listMessageChanges({ ...input, afterSeq });
      ids.push(...page.messages.map((message) => message.id));
      expect(page.nextCursor).toBe(after.snapshotCursor);
      if (page.nextAfterSeq === null) break;
      expect(BigInt(page.nextAfterSeq)).toBeGreaterThan(BigInt(afterSeq));
      afterSeq = page.nextAfterSeq;
    }
    expect(new Set(ids).size).toBe(6);
    expect(ids).toContain('dependent-0');
    f.ops.tx(() => {
      for (let index = 0; index < 405; index++)
        f.ops.event('foreign', `foreign-${index}`, 'message.updated');
    });
    const head = await f.store.getView('s');
    let cursor = after.snapshotCursor,
      batches = 0;
    while (cursor !== head.snapshotCursor) {
      const page = await f.store.listMessageChanges({
        ...input,
        afterCursor: cursor,
        upperCursor: head.snapshotCursor,
      });
      expect(page.messages).toEqual([]);
      expect(BigInt(page.nextCursor)).toBeGreaterThan(BigInt(cursor));
      cursor = page.nextCursor;
      batches++;
    }
    expect(batches).toBe(3);
  } finally {
    await f.close();
  }
});

test('admitted inline checkpoints enforce the one active execution and its committed prefix', async () => {
  const f = await fixture();
  const input = {
    expectedStoreId: f.expectedStoreId,
    owner: f.owner,
    executionId: 'model',
    content: 'Original prefix',
    admittedLane: { sessionId: 's', runId: f.run.id },
  };
  try {
    const checkpointError = async (frame: typeof input) => {
      try {
        await f.store.persistModelPartial(frame);
        return null;
      } catch (error) {
        return error;
      }
    };
    await f.store.persistModelPartial(input);
    expect(await checkpointError({ ...input, content: 'Earlier' })).toMatchObject({
      code: 'model_output_conflict',
    });
    expect(
      await checkpointError({
        ...input,
        admittedLane: { ...input.admittedLane, runId: 'foreign' },
      }),
    ).toMatchObject({ code: 'execution_not_active' });
    await f.store.persistModelPartial({ ...input, content: 'Original prefix and next' });
    f.ops.tx(() => f.ops.run("UPDATE execution SET cancel_requested=1 WHERE id='model'"));
    expect(
      await checkpointError({ ...input, content: 'Original prefix and next and late' }),
    ).toMatchObject({ code: 'execution_not_active' });
    const final = (await f.store.getView('s')).messages.find(({ id }) => id === 'partial_model');
    expect(final?.content).toBe('Original prefix and next');
  } finally {
    await f.close();
  }
});

test('Store mismatch, expired/ahead cursors and collected history cannot masquerade as continuous changes', async () => {
  const f = await fixture();
  const rejects = async (promise: Promise<unknown>, code: string) => {
    let failure: unknown;
    try {
      await promise;
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code });
  };
  try {
    const view = await f.store.getView('s');
    const input = {
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      afterCursor: view.snapshotCursor,
      upperCursor: view.snapshotCursor,
      upperSeq: view.session.nextSeq,
    };
    await rejects(
      f.store.listMessageChanges({ ...input, expectedStoreId: 'foreign' }),
      'store_identity_mismatch',
    );
    await rejects(
      f.store.listMessageChanges({ ...input, upperCursor: '9223372036854775807' }),
      'cursor_ahead',
    );
    f.ops.tx(() => f.ops.event('s', 's', 'session.history_collected'));
    const after = await f.store.getView('s');
    await rejects(
      f.store.listMessageChanges({ ...input, upperCursor: after.snapshotCursor }),
      'cursor_expired',
    );
    f.db.run('UPDATE storage_meta SET replay_floor=?', [after.snapshotCursor]);
    await rejects(f.store.listMessageChanges(input), 'cursor_expired');
  } finally {
    await f.close();
  }
});

test('state and windows project the original MCP identity without requiring full Run configuration', async () => {
  const f = await fixture();
  try {
    const name = 'read_note',
      version = 'e'.repeat(64),
      id = 'mcp-' + 'a'.repeat(64),
      configDigest = 'd'.repeat(64);
    const server = { id, configDigest };
    const snapshot = {
      mcp: {
        servers: [server],
        sources: {
          version: 1,
          selection: { serverIds: [id] },
          servers: [{ ...server, name: 'notion' }],
        },
        toolLabels: [
          {
            serverId: id,
            configDigest,
            appId: 'kite-apps:notion',
            tools: [{ name, version, title: 'Read Note' }],
          },
        ],
      },
    };
    f.db.run('UPDATE run SET config_json=? WHERE id=?', [
      JSON.stringify({ modelId: 'test', snapshot, other: 'x'.repeat(50000) }),
      f.run.id,
    ]);
    const definitionId =
      'mcp.' +
      id +
      '.' +
      createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32);
    await f.store.planExecution({
      expectedStoreId: f.expectedStoreId,
      owner: f.owner,
      sessionId: 's',
      runId: f.run.id,
      executionId: 'proxy',
      originCommandId: 'work',
      stepId: 'proxy',
      callId: 'call',
      kind: 'tool',
      definitionId,
      definitionVersion: version,
      input: {},
      decisionSource: {},
    });
    const state = await f.store.getSessionState('s');
    const expected = { server: 'notion', tool: 'Read Note', appId: 'kite-apps:notion' };
    expect(state.executions.find((e) => e.id === 'proxy')?.mcpDisplay).toEqual(expected);
    expect(JSON.stringify(state.runs)).not.toContain('toolLabels');
    f.ops.tx(() =>
      f.ops.appendMessage(
        's',
        f.run.id,
        { content: 'ok', sourceIds: ['proxy'], toolCallId: 'call' },
        'tool',
      ),
    );
    const read = () =>
      f.store.readConversationWindow({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        contextSelectionId: state.session.contextSelectionId,
        limit: 24,
      });
    expect((await read()).tools[0]?.mcpDisplay).toEqual(expected);
    f.db.run("UPDATE execution SET intent_json=? WHERE id='proxy'", [
      JSON.stringify({ body: 'x'.repeat(100000) }),
    ]);
    expect((await read()).deferredTools[0]?.mcpDisplay).toEqual(expected);
    snapshot.mcp.toolLabels[0]!.tools = [];
    f.db.run('UPDATE run SET config_json=? WHERE id=?', [
      JSON.stringify({ modelId: 'test', snapshot }),
      f.run.id,
    ]);
    const bindLabel = (digest: string) =>
      f.db.run("UPDATE execution SET decision_source_json=? WHERE id='proxy'", [
        JSON.stringify({
          kind: 'model_decision',
          mcpLabel: { configDigest: digest, name, version, title: 'Read Note' },
        }),
      ]);
    bindLabel('wrong');
    expect((await read()).deferredTools[0]?.mcpDisplay).toBeUndefined();
    bindLabel(configDigest);
    expect((await f.store.getExecution('proxy'))?.mcpDisplay).toEqual(expected);
    expect((await read()).deferredTools[0]?.mcpDisplay).toEqual(expected);
    expect(
      (await f.store.getSessionState('s')).executions.find((e) => e.id === 'proxy')?.mcpDisplay,
    ).toEqual(expected);
    f.db.run("UPDATE execution SET definition_version='stale' WHERE id='proxy'");
    expect(
      (await f.store.getSessionState('s')).executions.find((e) => e.id === 'proxy')?.mcpDisplay,
    ).toBeUndefined();
  } finally {
    await f.close();
  }
});
