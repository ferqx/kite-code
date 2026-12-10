import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import type { Extension } from '../../../src/extensions';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};

test('Fork seals only complete turns at the cut and stays identical across entry points', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-fork-history-'))),
    profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile),
    storeId = (await store.getMetadata()).storeId;
  const artifacts = createArtifactStore({ profile, store });
  const requests: ModelRequest[] = [];
  const extension: Extension = {
    id: 'fixture',
    version: '1',
    apiMajor: 1,
    records: [],
    tools: [
      {
        id: 'read',
        version: '1',
        description: 'return a small result',
        inputSchema: { type: 'object' },
        async execute() {
          return { outcome: 'succeeded', content: 'tool result at the cut' };
        },
      },
    ],
  };
  const model: ModelAdapter = {
    async *stream(request) {
      requests.push(structuredClone(request));
      if (requests.length === 2) {
        yield { type: 'text_delta', text: 'second turn before tool' };
        yield { type: 'tool_call', id: 'second-call', name: 'read', arguments: '{}' };
        yield { ...finish, reason: 'tool_calls' };
      } else {
        yield { type: 'text_delta', text: `completed turn ${requests.length}` };
        yield finish;
      }
    },
  };
  const runtime = createRuntime({
    store,
    artifacts,
    model,
    modelId: 'fixed',
    extensions: [extension],
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
  });
  const databasePath = join(profile.dataRoot, profile.profile, 'core.db');
  const read = <T>(sql: string, ...args: string[]): T | null => {
    const database = new Database(databasePath, { readonly: true });
    try {
      return database.query(sql).get(...args) as T | null;
    } finally {
      database.close();
    }
  };
  const write = (sql: string, ...args: string[]) => {
    const database = new Database(databasePath);
    try {
      database.run(sql, args);
    } finally {
      database.close();
    }
  };
  const sources = (sessionId: string) => {
    const row = read<{ sources_json: string }>(
      "SELECT sources_json FROM context_snapshot WHERE session_id=? AND kind='selection'",
      sessionId,
    );
    return JSON.parse(row!.sources_json) as {
      format?: string;
      version?: number;
      cutSeq: string;
      sources: { runId: string; upperCursor: string }[];
    };
  };
  try {
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(directory).href,
    });
    await runtime.createSession({
      expectedStoreId: storeId,
      sessionId: 'source',
      workspaceId: 'w',
      subjectId: 'owner',
      commandId: 'create',
      title: 'source',
    });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      sessionId: 'source',
      subjectId: 'owner',
      commandId: 'first',
      request: { kind: 'run.start', content: 'first work' },
    });
    await runtime.waitForCommand('first', { timeoutMs: 20000 });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      sessionId: 'source',
      subjectId: 'owner',
      commandId: 'second',
      request: { kind: 'run.start', content: 'second work' },
    });
    await runtime.waitForCommand('second', { timeoutMs: 20000 });
    const before = await store.getView('source');
    const firstRun = before.runs[0]!;
    const secondRun = before.runs[1]!;
    const toolResult = before.messages.find((message) => message.role === 'tool')!;
    const secondReply = before.messages.find(
      (message) =>
        message.role === 'assistant' &&
        message.runId === secondRun.id &&
        message.status === 'complete' &&
        !message.toolCalls?.length &&
        !message.modelOutput?.toolCallCount,
    )!;
    const fork = (
      newSessionId: string,
      boundary: { messageId: string; seq: string },
      desktop?: unknown,
    ) =>
      runtime.forkSession({
        expectedStoreId: storeId,
        sourceSessionId: 'source',
        expectedContextSelectionId: before.session.contextSelectionId,
        newSessionId,
        commandId: `fork-${newSessionId}`,
        subjectId: 'owner',
        title: newSessionId,
        boundary,
        ...(desktop ? { desktop: desktop as never } : {}),
      });

    // A cut immediately after a tool result leaves the second Turn incomplete.
    await fork('partial', { messageId: toolResult.id, seq: toolResult.seq });
    const partialHistory = sources('partial');
    expect(partialHistory.format).toBe('kite.fork-history');
    expect(partialHistory.version).toBe(1);
    expect(partialHistory.cutSeq).toBe(toolResult.seq);
    expect(partialHistory.sources.map((run) => run.runId)).toEqual([firstRun.id]);
    expect((await store.getView('partial')).runs).toHaveLength(0);
    expect((await store.getView('partial')).executions).toHaveLength(0);

    // A cut after the final reply seals both complete Turns.
    const full = await fork('full', { messageId: secondReply.id, seq: secondReply.seq });
    expect(sources('full').sources.map((run) => run.runId)).toEqual([firstRun.id, secondRun.id]);

    // The entry point must not change the sealed history.
    const cli = await fork('cli', { messageId: secondReply.id, seq: secondReply.seq });
    const desktop = await fork(
      'desktop',
      { messageId: secondReply.id, seq: secondReply.seq },
      { model: { modelId: 'fixed', reasoningEffort: 'high' } },
    );
    expect(sources('cli').sources).toEqual(sources('desktop').sources);
    expect(sources('cli').cutSeq).toBe(sources('desktop').cutSeq);
    expect(desktop.session.contextSelectionId).toBe(desktop.selection.id);
    expect(cli.selection.id).toBe(cli.session.contextSelectionId);
    const desktopReceipt = JSON.parse(
      String(
        read<{ receipt_json: string }>(
          'SELECT receipt_json FROM command WHERE id=?',
          'fork-desktop',
        )!.receipt_json,
      ),
    ) as { settings: Record<string, string> };
    const cliReceipt = JSON.parse(
      String(
        read<{ receipt_json: string }>('SELECT receipt_json FROM command WHERE id=?', 'fork-cli')!
          .receipt_json,
      ),
    ) as { settings: Record<string, string> };
    expect(desktopReceipt.settings).toMatchObject({
      modelId: 'fixed',
      reasoningEffort: 'high',
      mode: 'auto',
      modeSource: 'product',
    });
    expect(cliReceipt.settings).not.toHaveProperty('modelId');
    expect(cliReceipt.settings.mode).toBe('auto');

    // A nested Fork at an earlier reply never inherits the parent's later Turn.
    const fullView = await store.getView('full');
    const nestedReply = fullView.messages.find(
      (message) =>
        message.role === 'assistant' &&
        !message.toolCalls?.length &&
        !message.modelOutput?.toolCallCount,
    )!;
    const inheritedOrigin = await store.getMessageOrigin({
      expectedStoreId: storeId,
      sessionId: 'full',
      subjectId: 'owner',
      messageId: nestedReply.id,
    });
    const inheritedExecutionId = inheritedOrigin.message.sourceIds![0]!;
    const inheritedEstimate = await store.readSavedTurnContext({
      expectedStoreId: storeId,
      sessionId: 'full',
      subjectId: 'owner',
      executionId: inheritedExecutionId,
    });
    expect(inheritedEstimate?.origin).toEqual({
      storeId,
      sessionId: 'source',
      runId: firstRun.id,
      executionId: inheritedExecutionId,
      cutSeq: sources('full').cutSeq,
    });
    expect(inheritedEstimate?.measuredInputTokens).toBeGreaterThan(0);
    expect(
      await runtime.readContextEstimate({
        expectedStoreId: storeId,
        sessionId: 'full',
        subjectId: 'owner',
        executionId: inheritedExecutionId,
        atTurnEnd: true,
      }),
    ).toMatchObject({ origin: inheritedEstimate!.origin! });
    const exportScope = { expectedStoreId: storeId, sessionId: 'full', subjectId: 'owner' };
    const manifest = await runtime.beginSessionExport(exportScope);
    expect(manifest.sections.find(({ section }) => section === 'executions')?.count).toBe('0');
    const contextRecords = await runtime.readSessionExportPage({
      ...exportScope,
      manifest,
      section: 'context_snapshots',
    });
    expect(contextRecords.records[0]?.record).toMatchObject({
      sources_json: JSON.stringify(sources('full')),
    });
    const rewind = await runtime.selectContext({
      expectedStoreId: storeId,
      sessionId: 'full',
      subjectId: 'owner',
      commandId: 'rewind-full',
      expectedContextSelectionId: full.selection.id,
      boundary: { messageId: nestedReply.id, seq: nestedReply.seq },
    });
    const afterRewind = await store.readSavedTurnContext({
      expectedStoreId: storeId,
      sessionId: 'full',
      subjectId: 'owner',
      executionId: inheritedExecutionId,
    });
    expect(afterRewind).toMatchObject({
      contextSelectionId: rewind.selection.id,
      totalInputTokens: inheritedEstimate!.totalInputTokens,
      breakdown: inheritedEstimate!.breakdown,
      origin: { ...inheritedEstimate!.origin, cutSeq: nestedReply.seq },
    });
    const excludedEstimate = await store
      .readSavedTurnContext({
        expectedStoreId: storeId,
        sessionId: 'full',
        subjectId: 'owner',
        executionId: secondReply.sourceIds![0]!,
      })
      .catch((error: { code?: string }) => ({ code: error.code }));
    expect(excludedEstimate).toEqual({ code: 'context_estimate_unavailable' });
    const firstSource = sources('full').sources[0]!;
    // Simulate a later terminal observation on the original Run after the parent's cut.
    const laterTerminal = String(BigInt((await store.getMetadata()).lastChangeCursor) + 1n);
    write(
      `INSERT INTO change_event(cursor,scope_session_id,object_id,revision,type,payload_json)
       SELECT ?,scope_session_id,object_id,revision,type,payload_json FROM change_event WHERE cursor=?`,
      laterTerminal,
      firstSource.upperCursor,
    );
    write('UPDATE storage_meta SET last_change_cursor=? WHERE singleton=1', laterTerminal);
    await runtime.forkSession({
      expectedStoreId: storeId,
      sourceSessionId: 'full',
      expectedContextSelectionId: rewind.selection.id,
      newSessionId: 'nested',
      commandId: 'fork-nested',
      subjectId: 'owner',
      title: 'nested',
      boundary: { messageId: nestedReply.id, seq: nestedReply.seq },
    });
    expect(sources('nested').sources).toEqual([firstSource]);
    write('DELETE FROM change_event WHERE cursor=?', laterTerminal);

    // The sealed history is readable without exposing the incomplete Turn.
    const partialTrajectory = await store.openTrajectory({
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
    });
    const partialEvents = await store.readTrajectoryEvents({
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
      afterCursor: '0',
      upperCursor: partialTrajectory.upperCursor,
    });
    expect(partialEvents.events.some((event) => event.runId === firstRun.id)).toBe(true);
    expect(partialEvents.events.some((event) => event.runId === secondRun.id)).toBe(false);
    const fullTrajectory = await store.openTrajectory({
      storeId,
      sessionId: 'full',
      subjectId: 'owner',
    });
    const fullEvents = await store.readTrajectoryEvents({
      storeId,
      sessionId: 'full',
      subjectId: 'owner',
      afterCursor: '0',
      upperCursor: fullTrajectory.upperCursor,
    });
    expect(fullEvents.events.some((event) => event.runId === secondRun.id)).toBe(true);
    expect(partialTrajectory.historyCoverage.status).toBe('retained');
    const paged: typeof fullEvents.events = [];
    for (let afterCursor = '0'; afterCursor !== fullTrajectory.upperCursor; ) {
      const page = await store.readTrajectoryEvents({
        storeId,
        sessionId: 'full',
        subjectId: 'owner',
        afterCursor,
        upperCursor: fullTrajectory.upperCursor,
        limit: 3,
      });
      expect(BigInt(page.scannedThrough)).toBeGreaterThan(BigInt(afterCursor));
      paged.push(...page.events);
      afterCursor = page.scannedThrough;
    }
    expect(paged).toEqual(fullEvents.events);

    const runScope = {
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
      runId: firstRun.id,
      eventKinds: ['run' as const],
    };
    const terminal = partialEvents.events.find(
      (event) => event.runId === firstRun.id && event.sourceEventType === 'run.finished',
    )!;
    const rawFact = read<{ trajectory_fact_json: string }>(
      'SELECT trajectory_fact_json FROM change_event WHERE cursor=?',
      terminal.sequence,
    )!.trajectory_fact_json;
    for (const path of ['$.event.runOriginStoreId', '$.event.runId']) {
      write(
        "UPDATE change_event SET trajectory_fact_json=json_set(?,?,'unverified-origin') WHERE cursor=?",
        rawFact,
        path,
        terminal.sequence,
      );
      try {
        const snapshot = await store.openTrajectory(runScope);
        const page = await store.readTrajectoryEvents({
          ...runScope,
          afterCursor: '0',
          upperCursor: snapshot.upperCursor,
        });
        expect(snapshot.historyCoverage).toMatchObject({
          status: 'unknown',
          integrity: { facts: 'unknown' },
        });
        expect(snapshot.historyCoverage.integrity.reasons).toContain('source_unavailable');
        expect(page.integrity.reasons).toContain('source_unavailable');
        expect(page.events.some(({ eventId }) => eventId === terminal.eventId)).toBe(false);
        expect(page.events.some(({ sourceEventType }) => sourceEventType === 'run.started')).toBe(
          true,
        );
      } finally {
        write(
          'UPDATE change_event SET trajectory_fact_json=? WHERE cursor=?',
          rawFact,
          terminal.sequence,
        );
      }
    }

    // Even an old desktop record that listed a partial Run is bounded by the original cut.
    write(
      "UPDATE context_snapshot SET sources_json=? WHERE session_id='partial' AND kind='selection'",
      JSON.stringify({
        sources: sources('full').sources,
        estimateExecutionId: inheritedExecutionId,
      }),
    );
    const legacyTrajectory = await store.openTrajectory({
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
    });
    const legacyEvents = await store.readTrajectoryEvents({
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
      afterCursor: '0',
      upperCursor: legacyTrajectory.upperCursor,
    });
    expect(legacyEvents.events.some((event) => event.runId === firstRun.id)).toBe(true);
    expect(legacyEvents.events.some((event) => event.runId === secondRun.id)).toBe(false);
    write(
      "UPDATE context_snapshot SET sources_json='[]' WHERE session_id='partial' AND kind='selection'",
    );
    const beforeLegacyRead = (await store.getMetadata()).lastChangeCursor;
    const legacyEmpty = await store.openTrajectory({
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
    });
    const legacyEmptyEvents = await store.readTrajectoryEvents({
      storeId,
      sessionId: 'partial',
      subjectId: 'owner',
      afterCursor: '0',
      upperCursor: legacyEmpty.upperCursor,
    });
    expect(legacyEmptyEvents.events.some((event) => event.runId === firstRun.id)).toBe(true);
    expect(legacyEmptyEvents.events.some((event) => event.runId === secondRun.id)).toBe(false);
    expect(legacyEmpty.historyCoverage.status).toBe('retained');
    expect(
      read<{ sources_json: string }>(
        "SELECT sources_json FROM context_snapshot WHERE session_id='partial' AND kind='selection'",
      )?.sources_json,
    ).toBe('[]');
    expect((await store.getMetadata()).lastChangeCursor).toBe(beforeLegacyRead);
    expect(requests).toHaveLength(3);

    const sourceRewind = await runtime.selectContext({
      expectedStoreId: storeId,
      sessionId: 'source',
      subjectId: 'owner',
      commandId: 'rewind-source',
      expectedContextSelectionId: before.session.contextSelectionId,
      boundary: { messageId: toolResult.id, seq: toolResult.seq },
    });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      sessionId: 'source',
      subjectId: 'owner',
      commandId: 'after-gap',
      request: { kind: 'run.start', content: 'new work after rewind' },
    });
    await runtime.waitForCommand('after-gap', { timeoutMs: 20000 });
    const afterGap = await store.getView('source');
    await runtime.forkSession({
      expectedStoreId: storeId,
      sourceSessionId: 'source',
      expectedContextSelectionId: sourceRewind.selection.id,
      newSessionId: 'gap',
      commandId: 'fork-gap',
      subjectId: 'owner',
      title: 'gap',
    });
    expect(sources('gap').sources.map(({ runId }) => runId)).toEqual([
      firstRun.id,
      afterGap.runs.at(-1)!.id,
    ]);
    const sourceSelectionJson = read<{ request_json: string }>(
      'SELECT request_json FROM context_snapshot WHERE id=?',
      sourceRewind.selection.id,
    )!.request_json;
    const gapScope = { storeId, sessionId: 'gap', subjectId: 'owner' };
    write(
      "UPDATE context_snapshot SET sources_json='[]' WHERE session_id='gap' AND kind='selection'",
    );
    const gapCursor = (await store.getMetadata()).lastChangeCursor;
    for (const ranges of ['[null]', '[{"afterSeq":"bad","throughSeq":"1"}]']) {
      write(
        "UPDATE context_snapshot SET request_json=json_set(?, '$.ranges', json(?)) WHERE id=?",
        sourceSelectionJson,
        ranges,
        sourceRewind.selection.id,
      );
      try {
        const snapshot = await store.openTrajectory(gapScope);
        expect(snapshot.historyCoverage).toMatchObject({
          status: 'unknown',
          integrity: { facts: 'unknown' },
        });
        expect(snapshot.historyCoverage.integrity.reasons).toContain('source_unavailable');
        const page = await store.readTrajectoryEvents({
          ...gapScope,
          afterCursor: '0',
          upperCursor: snapshot.upperCursor,
        });
        expect(page.events.every((event) => event.forkSource === undefined)).toBe(true);
        expect((await store.getView('gap')).messages.at(-1)?.content).toBe('completed turn 4');
      } finally {
        write(
          'UPDATE context_snapshot SET request_json=? WHERE id=?',
          sourceSelectionJson,
          sourceRewind.selection.id,
        );
      }
    }
    const recovered = await store.openTrajectory(gapScope);
    expect(recovered.historyCoverage.status).toBe('retained');
    expect(recovered.upperCursor).toBe(gapCursor);

    await runtime.deleteSession({
      expectedStoreId: storeId,
      sessionId: 'source',
      subjectId: 'owner',
      commandId: 'delete-source',
      ifRevision: afterGap.session.controlRevision,
    });
    expect(
      (await store.openTrajectory({ storeId, sessionId: 'nested', subjectId: 'owner' }))
        .historyCoverage.status,
    ).toBe('retained');
    // Lost settlement evidence cannot authorize events or estimates, even when copied text survives.
    write('DELETE FROM change_event WHERE cursor=?', firstSource.upperCursor);
    for (const sessionId of ['partial', 'nested']) {
      const scope = { storeId, sessionId, subjectId: 'owner' };
      const snapshot = await store.openTrajectory(scope);
      expect(snapshot.historyCoverage).toMatchObject({
        status: 'unknown',
        integrity: { facts: 'unknown' },
      });
      expect(snapshot.historyCoverage.integrity.reasons).toContain('source_unavailable');
      const page = await store.readTrajectoryEvents({
        ...scope,
        afterCursor: '0',
        upperCursor: snapshot.upperCursor,
      });
      expect(page.events.some((event) => event.runId === firstRun.id)).toBe(false);
      const contextScope = {
        expectedStoreId: storeId,
        sessionId,
        subjectId: 'owner',
        executionId: inheritedExecutionId,
      };
      const estimateResult = await runtime
        .readContextEstimate(contextScope)
        .catch((error) => ({ code: error.code }));
      expect(estimateResult).toMatchObject({ code: 'context_estimate_unavailable' });
      expect(
        (await store.getView(sessionId)).messages.some(
          (message) => message.content === 'completed turn 1',
        ),
      ).toBe(true);
    }
    expect(requests).toHaveLength(4);
  } finally {
    await runtime.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 20000);
