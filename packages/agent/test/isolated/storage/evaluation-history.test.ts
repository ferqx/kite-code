import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { chmodSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { semanticDigest } from '../../../src/json';
import { openSqliteStore } from '../../../src/sqlite';
import type { EnsureOperationInput } from '../../../src/storage/port';

test.each([
  'previous',
  'lean',
  'evaluation',
])('isolated evaluation history and replay (%s)', async (mode) => {
  const lean = mode === 'lean';
  const detailed = mode === 'evaluation';
  const dataRoot = temporaryDirectory('kite-eval-history-');
  chmodSync(dataRoot, 0o700);
  const profile = { dataRoot, profile: 'test' };
  const store = await openSqliteStore({
    ...profile,
    ...(!detailed ? { compactDesktopHistory: true as const } : {}),
    ...(lean ? { leanHistory: true as const } : {}),
  });
  const artifacts = createArtifactStore({ profile, store, compactModelBodies: true });
  const expectedStoreId = (await store.getMetadata()).storeId;
  try {
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: 'file:///disposable',
      name: 'w',
    });
    const collaboration = true;
    const payload = Array.from({ length: 95 }, (_, i) =>
      JSON.stringify({
        tool: i,
        definition: 'Inspect files and summarize test outcomes',
        version: 1,
      }),
    ).join('\n');
    for (let n = 0; n < 10; n++) {
      const key = (id: string) => id + '-' + n;
      const prompt = Array.from(
        { length: 52 },
        (_, i) =>
          'Case ' +
          n +
          ' step ' +
          i +
          ' validate the release path and report evidence from source.',
      ).join('\n');
      const answer = Array.from(
        { length: 82 },
        (_, i) => 'Observation ' + i + ' case ' + n + ' matched release script and native entry.',
      ).join('\n');
      const args = { instructions: prompt, mode: 'read' };
      await store.createSession({
        expectedStoreId,
        sessionId: key('root'),
        workspaceId: 'w',
        commandId: key('create'),
        subjectId: 'owner',
        title: key('root'),
      });
      await store.acceptCommand({
        expectedStoreId,
        sessionId: key('root'),
        commandId: key('work'),
        subjectId: 'owner',
        request: { kind: 'run.start', content: prompt },
      });
      const owner = (await store.acquireSessionOwner(key('root'), 'original'))!;
      const configuration = {
        modelId: 'fixed',
        snapshot: { value: payload || null, authorizationCheck: null },
        authorizationCheck: null,
        toolBehaviors: [],
        maxConcurrentSubagents: 3,
        extensions: [{ id: 'fixture', version: '1' }],
        tools: [{ id: 'fixture/parent', version: '1', extensionId: 'fixture' }],
      };
      const run = await store.startRun({
        expectedStoreId,
        owner,
        commandId: key('work'),
        configuration,
      });
      await store.beginRunRequirementsInitialization({ expectedStoreId, owner, runId: run.id });
      await store.registerRunRequirements({
        expectedStoreId,
        owner,
        runId: run.id,
        requirements: [],
        initialize: true,
      });
      const modelInput = {
        messages: [
          { role: 'user', content: prompt },
          { role: 'system', content: payload },
        ],
        modelId: 'fixed',
        requestId: key('model'),
        tools: [
          {
            id: 'fixture/parent',
            definitionVersion: '1',
            description: 'Own the child fixture',
            inputSchema: { type: 'object' },
          },
        ],
      };
      const modelSource = { kind: 'model_request', requestId: key('model') };
      await store.planExecution({
        expectedStoreId,
        owner,
        executionId: key('model'),
        sessionId: key('root'),
        runId: run.id,
        originCommandId: key('work'),
        stepId: key('step'),
        callId: key('model'),
        kind: 'model',
        definitionId: 'fixed',
        definitionVersion: '1',
        input: modelInput,
        decisionSource: modelSource,
      });
      await store.markDispatching({
        expectedStoreId,
        owner,
        executionId: key('model'),
        authorization: {
          allowed: true,
          revision: '1',
          definitionVersion: '1',
          inputDigest: await semanticDigest(modelInput),
        },
        requirements: [],
        freshness: { checked: true, source: modelSource },
      });
      for (let i = 1; i <= 6; i++)
        await store.persistModelPartial({
          expectedStoreId,
          owner,
          executionId: key('model'),
          content: answer.slice(0, i * 720),
        });
      await store.finishExecution({
        expectedStoreId,
        owner,
        executionId: key('model'),
        status: 'succeeded',
        result: {
          content: answer,
          reasoning: '',
          finishReason: 'tool_calls',
          toolCalls: [{ id: key('call'), name: 'fixture/parent', arguments: JSON.stringify(args) }],
        },
        message: {
          role: 'assistant',
          content: answer,
          toolCalls: [{ id: key('call'), name: 'fixture/parent', arguments: JSON.stringify(args) }],
          sourceIds: [key('model')],
        },
      });
      const source = { kind: 'model_decision', modelExecutionId: key('model') };
      await store.planExecution({
        expectedStoreId,
        owner,
        executionId: key('parent'),
        sessionId: key('root'),
        runId: run.id,
        originCommandId: key('work'),
        stepId: key('step'),
        callId: key('call'),
        kind: 'tool',
        definitionId: 'fixture/parent',
        definitionVersion: '1',
        input: args,
        decisionSource: source,
      });
      await store.markDispatching({
        expectedStoreId,
        owner,
        executionId: key('parent'),
        authorization: {
          allowed: true,
          revision: '1',
          definitionVersion: '1',
          inputDigest: await semanticDigest(args),
        },
        requirements: [],
        freshness: { checked: true, source },
      });
      const request: EnsureOperationInput = {
        expectedStoreId,
        owner,
        sessionId: key('root'),
        extensionId: 'fixture',
        originCommandId: key('work'),
        parentExecutionId: key('parent'),
        operationKey: key('original-child'),
        ...(collaboration ? { collaborationCompletion: true as const } : {}),
        request: {
          kind: 'agent',
          configurationId: 'worker',
          input: { content: prompt },
        },
        childConfiguration: { id: 'worker', version: '1', snapshot: configuration },
      };
      const original = await store.ensureOperation(request);

      expect((await store.getExecution(key('parent')))?.input).toEqual(args);
      expect((await store.getCommand(key('work')))?.request).toEqual({
        kind: 'run.start',
        content: prompt,
      });
      expect((await store.getExecution(original.executionId!))?.childConfiguration).toEqual(
        request.childConfiguration,
      );
      await artifacts.publish({
        expectedStoreId,
        sessionId: key('root'),
        subjectId: 'owner',
        scope: { kind: 'session', id: key('root') },
        refId: key('attachment'),
        mediaType: 'application/octet-stream',
        content: Buffer.alloc(4096, n),
      });
    }
    await artifacts.close();
    await store.close();
    const cold = await openSqliteStore({ ...profile, mode: 'readonly' });
    try {
      const directory = await cold.listSessionDirectory({
        expectedStoreId,
        subjectId: 'owner',
        workspaceId: 'w',
        order: 'recent',
      });
      expect(
        directory.items.find((item) => item.session.id === 'root-0')?.activity?.updatedAt,
      ).toBeGreaterThan(0);
      const scope = { storeId: expectedStoreId, sessionId: 'root-0', subjectId: 'owner' };
      const { upperCursor } = await cold.openTrajectory(scope);
      const page = await cold.readTrajectoryEvents({ ...scope, afterCursor: '0', upperCursor });
      const view = await cold.getView(scope.sessionId);
      const deltas = await cold.listMessageChanges({
        expectedStoreId,
        sessionId: scope.sessionId,
        afterCursor: '0',
        upperCursor: view.snapshotCursor,
        upperSeq: view.session.nextSeq,
      });
      expect(deltas.messages.map((m) => m.content)).toEqual(
        (await cold.listMessages(scope.sessionId)).map((m) => m.content),
      );
      expect(view.executions.length).toBeGreaterThan(0);
      const replay = await cold.getChanges({ after: '0', sessionIds: [scope.sessionId] });
      expect(
        replay.events.filter((e) => e.type === 'message.updated').length,
      ).toBeGreaterThanOrEqual(6);
      if (lean) {
        expect(page.integrity.reasons).toContain('missing_fact');
        expect(page.events.every((event) => !event.evidenceRefs.length)).toBe(true);
      } else {
        expect(page.integrity.reasons).toEqual(['unknown_event', 'truncated_material']);
        expect(
          page.events.filter((e) => e.kind === 'unknown').map((e) => e.sourceEventType),
        ).toEqual(['session.created']);
        const versions = new Set<string>();
        for (const event of page.events) {
          for (const ref of event.evidenceRefs) {
            if (ref.availability === 'redacted') continue;
            const { binding } = await cold.readTrajectoryBinding({
              ...scope,
              upperCursor,
              atCursor: event.sequence,
              eventId: event.eventId,
              evidenceId: ref.evidenceId,
              contentVersion: ref.contentVersion,
            });
            expect(await semanticDigest(binding.value)).toBe(ref.contentVersion);
            if (event.sourceEventType === 'message.updated') versions.add(ref.contentVersion);
          }
        }
        expect(versions.size).toBeGreaterThanOrEqual(6);
      }
      const child = await cold.getCommand('work-0');
      expect(await semanticDigest(child!.request)).toBe(child!.requestDigest);
    } finally {
      await cold.close();
    }
    const root = join(dataRoot, 'test'),
      file = join(root, 'core.db');
    const external = readdirSync(join(root, 'blobs'), { recursive: true, encoding: 'utf8' }).reduce(
      (n, name) => {
        const s = statSync(join(root, 'blobs', name));
        return n + (s.isFile() ? s.size : 0);
      },
      0,
    );
    const database = statSync(file).size;
    expect(statSync(file + '-wal', { throwIfNoEntry: false })?.size ?? 0).toBe(0);
    using db = new Database(file, { readonly: true });
    if (lean) {
      expect(db.query('SELECT 1 FROM event_history LIMIT 1').get()).toBeNull();
      expect(
        db.query('SELECT 1 FROM history_link WHERE cursor IS NOT NULL LIMIT 1').get(),
      ).toBeNull();
      expect(db.query('SELECT 1 FROM trajectory_evidence LIMIT 1').get()).toBeNull();
    } else if (!detailed)
      expect(
        db
          .query(
            'SELECT 1 FROM request_link r JOIN history_link h USING(digest) WHERE r.execution_id IS NOT NULL AND h.cursor IS NOT NULL LIMIT 1',
          )
          .get(),
      ).toBeTruthy();
    if (!detailed)
      expect(
        db
          .query(
            'SELECT 1 FROM request_link WHERE command_id IS NOT NULL GROUP BY digest HAVING count(*)>1',
          )
          .get(),
      ).toBeTruthy();
    console.log(
      JSON.stringify({
        mode,
        database,
        external,
        total: database + external,
        events: db.query('select count(*) n from change_event').get(),
        fields: db
          .query(
            "SELECT sum(length(trajectory_fact_json->'$.bindings')) bindings,sum(length(trajectory_fact_json->'$.event')) event,sum(length(trajectory_fact_json->'$.event.$refs')) refs,sum(length(trajectory_fact_json->'$.event.$detail')) details FROM event_history",
          )
          .get(),
        history: db
          .query(
            'SELECT sum(length(cast(trajectory_fact_json as blob))) facts,sum(length(cast(details_json as blob))) details,sum(length(cast(payload_json as blob))) payload,sum(length(input_digest)) proofs FROM event_history',
          )
          .get(),
        pages: db
          .query(
            "select name,pgsize,payload from dbstat where aggregate=true and name in ('change_event','event_history','command','execution','history_body','history_link','trajectory_evidence','request_link')",
          )
          .all(),
        idx: db
          .query(
            "select sum(pgsize) n from dbstat where aggregate=true and name in(select name from sqlite_schema where type='index')",
          )
          .get(),
      }),
    );
    expect(db.query('pragma foreign_key_check').all()).toEqual([]);
  } finally {
    await artifacts.close();
    await store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
}, 30000);
