import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import type { Permissions } from '../../../src/extensions';
import { actionRisk, createPermissionPolicy } from '../../../src/permissions';
import { openAgentLoopThread } from '../../../src/run-loop-thread';
import { openSqliteStore, selectProfile } from '../../../src/sqlite';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} satisfies ModelEvent;
const scenarios = [
  'complete',
  'cancel-pending',
  'cancel-approved-wait',
  'cancel-one-pending',
  'cancel-one-approved-wait',
  'cancel-one-same-target',
  'cancel-one-ancestor',
  'cancel-dispatched',
] as const;
for (const { threaded, scenario } of [false, true].flatMap((threaded) =>
  scenarios.map((scenario) => ({ threaded, scenario })),
))
  test(`one model step has 16 independent approvals; same-path effects stay ordered, ${scenario}, threaded=${threaded}`, async () => {
    const single = scenario.startsWith('cancel-one');
    const dispatchedCancel = scenario === 'cancel-dispatched';
    const canceled = scenario !== 'complete' && !single && !dispatchedCancel;
    const dependent = scenario === 'cancel-one-same-target' || scenario === 'cancel-one-ancestor';
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-review-one-step-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const ids = Array.from({ length: 16 }, (_, i) => `write-${i}`);
    const duplicate = 'read-after-write';
    const paths = new Map(ids.map((id) => [id, join(root, `${id}.txt`)]));
    const readTarget =
      scenario === 'cancel-one-ancestor'
        ? join(paths.get('write-2')!, 'child.txt')
        : paths.get(dependent ? 'write-2' : 'write-0')!;
    const entered = new Set<string>(),
      exited = new Set<string>(),
      actual = new Map<string, number>();
    const gate = Promise.withResolvers<void>();
    const headGate = Promise.withResolvers<void>();
    const headStarted = Promise.withResolvers<void>();
    const all = Promise.withResolvers<void>();
    let step = 0;
    let observed = '';
    const model: ModelAdapter = {
      async *stream(_request, { signal }) {
        signal.throwIfAborted();
        if (step++ === 0) {
          for (const id of ids)
            yield {
              type: 'tool_call',
              id,
              name: 'files.write',
              arguments: JSON.stringify({ path: paths.get(id), content: id + '\n' }),
            };
          yield {
            type: 'tool_call',
            id: duplicate,
            name: 'files.read',
            arguments: JSON.stringify({ path: readTarget }),
          };
          yield { ...finish, reason: 'tool_calls' };
        } else yield finish;
      },
    };
    const reviewer: ModelAdapter = {
      async *stream(request, { signal }) {
        const packet = JSON.parse(request.messages.at(-1)!.content);
        const id =
          packet.target.definitionId === 'files.read'
            ? duplicate
            : String(packet.toolArguments.content).trim();
        expect(entered.has(id)).toBe(false);
        entered.add(id);
        if (entered.size === ids.length) all.resolve();
        try {
          if (id !== duplicate)
            await Promise.race([
              id === 'write-0' ? headGate.promise : gate.promise,
              new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve(), { once: true }),
              ),
            ]);
          else expect(readFileSync(readTarget, 'utf8')).toBe('write-0\n');
          signal.throwIfAborted();
          yield {
            type: 'text_delta',
            text: JSON.stringify({
              risk: 'medium',
              authorization: id === 'write-1' && !single ? 'none' : 'high',
              scopeMatch: id === 'write-1' && !single ? 'limit_violated' : 'matched',
              prohibited: id === 'write-1' && !single,
              reason: 'fixture decision',
              recommendation: 'stay within scope',
            }),
          };
          yield finish;
        } finally {
          exited.add(id);
        }
      },
    };
    const allowed = [
      { kind: 'model' as const, definitionId: 'fixed', definitionVersion: '1' },
      { kind: 'tool' as const, definitionId: 'files.write', definitionVersion: '3' },
      { kind: 'tool' as const, definitionId: 'files.read', definitionVersion: '5' },
    ];
    const policy = createPermissionPolicy({
      readPolicy: () => ({ mode: 'auto', workspaceTrust: true, revision: 'fixture', allowed }),
      describeCapability(request) {
        const operation = request.definitionId === 'files.read' ? 'read' : 'write';
        const file = request.kind === 'tool';
        return {
          kind: request.kind,
          definitionId: request.definitionId,
          definitionVersion: request.definitionVersion,
          revision: 'fixture',
          hardAllowed: true,
          safeRead: false,
          effects: file ? ['external'] : [],
          ...(file
            ? {
                actionRisk: actionRisk('files', operation, request.input, ['scope_change'], {
                  floor: 'medium',
                }),
              }
            : {}),
        };
      },
    });
    const permissions: Permissions = {
      ...policy,
      shellReviewer: { model: reviewer, modelId: 'reviewer', binding: 'fixture' },
    };
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixed',
      permissions,
      ...(threaded ? { openRunLoop: openAgentLoopThread } : {}),
      extensions: [
        {
          id: 'builtin.files',
          version: '1',
          apiMajor: 1,
          tools: [
            {
              id: 'files.write',
              version: '3',
              description: 'synthetic write',
              inputSchema: {
                type: 'object',
                properties: { path: { type: 'string' }, content: { type: 'string' } },
                required: ['path', 'content'],
              },
              async execute(input, context) {
                const { path, content } = input as { path: string; content: string };
                const id = content.trim();
                expect(path).toBe(paths.get(id)!);
                actual.set(id, (actual.get(id) ?? 0) + 1);
                writeFileSync(path, content, { flag: 'wx' });
                if (dispatchedCancel && id === 'write-0') {
                  headStarted.resolve();
                  if (!context.signal.aborted)
                    await new Promise<void>((resolve) =>
                      context.signal.addEventListener('abort', () => resolve(), { once: true }),
                    );
                  context.signal.throwIfAborted();
                }
                return { outcome: 'succeeded', content: 'wrote' };
              },
            },
            {
              id: 'files.read',
              version: '5',
              description: 'synthetic read',
              inputSchema: {
                type: 'object',
                properties: { path: { type: 'string' } },
                required: ['path'],
              },
              async execute(input) {
                const { path } = input as { path: string };
                observed = readFileSync(path, 'utf8');
                return { outcome: 'succeeded', content: observed };
              },
            },
          ],
        },
      ],
    });
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'test',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        expectedStoreId,
        sessionId: 's',
        workspaceId: 'w',
        subjectId: 'owner',
        commandId: 'create',
        title: 'test',
      });
      await runtime.submitCommand({
        expectedStoreId,
        sessionId: 's',
        subjectId: 'owner',
        commandId: 'run',
        request: {
          kind: 'run.start',
          content: single
            ? 'Create 16 scoped records and read the designated file after its write.'
            : 'Create 16 scoped records except write-1; after first write read its file.',
        },
      });
      const timer = setTimeout(
        () => all.reject(Error('same-step admission deadline, entered=' + [...entered].join(','))),
        6000,
      );
      try {
        await all.promise;
      } finally {
        clearTimeout(timer);
      }
      expect(entered.size).toBe(16);
      expect(entered.has(duplicate)).toBe(false);
      expect(exited.size).toBe(0);
      expect(actual.size).toBe(0);
      for (const path of paths.values()) expect(existsSync(path)).toBe(false);
      if (scenario !== 'cancel-pending' && scenario !== 'cancel-one-pending' && !dispatchedCancel) {
        gate.resolve();
        const db = new Database(selectProfile(profile).databasePath, { readonly: true });
        try {
          const count = () =>
            db
              .query(
                "SELECT COUNT(*) AS count FROM shell_review WHERE state IN ('approve_once','reject')",
              )
              .get() as { count: number };
          const limit = Date.now() + 4000;
          while (count().count < 15 && Date.now() < limit) await Bun.sleep(10);
          expect(count().count).toBe(15);
          expect(actual.size).toBe(0);
        } finally {
          db.close();
        }
      }
      if (dispatchedCancel) {
        headGate.resolve();
        const timer = setTimeout(() => headStarted.reject(Error('head never dispatched')), 3000);
        try {
          await headStarted.promise;
        } finally {
          clearTimeout(timer);
        }
        const active = (await store.listExecutions('s')).find((row) => row.callId === 'write-0')!;
        expect(active.authorization?.dispatched).toBe(true);
        await runtime.cancelExecution({
          expectedStoreId,
          sessionId: 's',
          subjectId: 'owner',
          commandId: 'cancel-dispatched',
          executionId: active.id,
        });
        const limit = Date.now() + 3000;
        while (
          (await store.getExecution(active.id))?.status !== 'outcome_unknown' &&
          Date.now() < limit
        )
          await Bun.sleep(10);
        const unknown = await store.getExecution(active.id);
        expect(unknown?.status).toBe('outcome_unknown');
        expect(unknown?.authorization?.dispatched).toBe(true);
        expect(unknown?.result).toMatchObject({
          details: { dispatchCommitted: true, adapterAttempted: true },
        });
      } else if (single) {
        const planned = (await store.listExecutions('s')).find((row) => row.callId === 'write-2')!;
        expect(planned.status).toBe('planned');
        await runtime.cancelExecution({
          expectedStoreId,
          sessionId: 's',
          subjectId: 'owner',
          commandId: 'cancel-one',
          executionId: planned.id,
        });
        const limit = Date.now() + 3000;
        while ((await store.getExecution(planned.id))?.status !== 'cancelled' && Date.now() < limit)
          await Bun.sleep(10);
        const retired = await store.getExecution(planned.id);
        expect(retired?.status).toBe('cancelled');
        expect(retired?.authorization?.dispatched ?? false).toBe(false);
        expect(actual.size).toBe(0);
      } else if (canceled)
        await runtime.cancelSession({
          expectedStoreId,
          sessionId: 's',
          subjectId: 'owner',
          commandId: 'cancel',
          includeBackground: false,
        });
      gate.resolve();
      headGate.resolve();
      await runtime.waitForCommand('run', { timeoutMs: 15000 });
      const executions = await store.listExecutions('s');
      const writes = executions.filter((e) => e.definitionId === 'files.write');
      expect(writes).toHaveLength(16);
      expect(new Set(writes.map((e) => e.stepId)).size).toBe(1);
      expect(actual.size).toBe(dispatchedCancel ? 1 : canceled ? 0 : 15);
      if (single) {
        const row = writes.find((member) => member.callId === 'write-2');
        expect(row?.status).toBe('cancelled');
        expect(row?.result).toMatchObject({ details: { code: 'execution_cancel_requested' } });
        expect(
          writes
            .filter((member) => member.callId !== 'write-2')
            .every((member) => member.status === 'succeeded' && member.authorization?.dispatched),
        ).toBe(true);
      }
      for (const id of ids) {
        const file = paths.get(id)!;
        const denied = dispatchedCancel
          ? id !== 'write-0'
          : canceled || (single ? id === 'write-2' : id === 'write-1');
        expect(actual.get(id) ?? 0).toBe(denied ? 0 : 1);
        expect(existsSync(file)).toBe(!denied);
      }
      expect(writes.filter((e) => e.authorization?.dispatched)).toHaveLength(
        dispatchedCancel ? 1 : canceled ? 0 : 15,
      );
      expect(observed).toBe(canceled || dependent || dispatchedCancel ? '' : 'write-0\n');
      expect(entered.has(duplicate)).toBe(!canceled && !dependent && !dispatchedCancel);
      if (dependent) {
        const row = executions.find((member) => member.callId === duplicate);
        expect(row?.status).toBe('failed');
        expect(row?.authorization?.dispatched ?? false).toBe(false);
        expect(row?.result).toMatchObject({ details: { code: 'tool_dependency_cancelled' } });
      }
      console.log(
        'single step independent overlap 16, exact writes=' +
          actual.size +
          ', duplicate read=' +
          observed.trim(),
      );
    } finally {
      gate.resolve();
      headGate.resolve();
      await runtime.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

test('pure ancestor/child read effects are independently approved and can execute concurrently', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-pure-read-paths-')));
  const parent = join(root, 'owned-dir'),
    child = join(parent, 'record.txt');
  mkdirSync(parent);
  writeFileSync(child, 'unchanged');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile),
    expectedStoreId = (await store.getMetadata()).storeId;
  const reviewed = new Set<string>(),
    read = new Set<string>();
  const bothReviewing = Promise.withResolvers<void>(),
    releaseReviews = Promise.withResolvers<void>();
  const childRead = Promise.withResolvers<void>();
  let step = 0;
  const model: ModelAdapter = {
    async *stream() {
      if (step++ === 0) {
        for (const path of [parent, child])
          yield {
            type: 'tool_call',
            id: path === parent ? 'parent' : 'child',
            name: 'files.read',
            arguments: JSON.stringify({ path }),
          };
        yield { ...finish, reason: 'tool_calls' };
      } else yield finish;
    },
  };
  const reviewer: ModelAdapter = {
    async *stream(request, { signal }) {
      const packet = JSON.parse(request.messages.at(-1)!.content);
      reviewed.add(packet.toolArguments.path);
      if (reviewed.size === 2) bothReviewing.resolve();
      await releaseReviews.promise;
      signal.throwIfAborted();
      yield {
        type: 'text_delta',
        text: JSON.stringify({
          risk: 'low',
          authorization: 'high',
          scopeMatch: 'matched',
          prohibited: false,
          reason: 'fixture read',
          recommendation: 'read only',
        }),
      };
      yield finish;
    },
  };
  const policy = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'fixture',
      allowed: [
        { kind: 'model', definitionId: 'fixed', definitionVersion: '1' },
        { kind: 'tool', definitionId: 'files.read', definitionVersion: '5' },
      ],
    }),
    describeCapability(request) {
      return {
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        revision: 'fixture',
        hardAllowed: true,
        safeRead: false,
        effects: request.kind === 'tool' ? ['external'] : [],
        ...(request.kind === 'tool'
          ? {
              actionRisk: actionRisk('files', 'read', request.input, ['scope_change'], {
                floor: 'medium',
              }),
            }
          : {}),
      };
    },
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    permissions: {
      ...policy,
      shellReviewer: { model: reviewer, modelId: 'reviewer', binding: 'fixture' },
    },
    // Test adapter performs actual filesystem reads of a directory and its
    // child. Product files.read supports regular files only, so no claim of
    // adding directory reads to that API is made here.
    extensions: [
      {
        id: 'builtin.files',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'files.read',
            version: '5',
            description: 'test-only filesystem observation',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
            async execute(input) {
              const { path } = input as { path: string };
              read.add(path);
              if (path === parent) {
                expect(readdirSync(parent)).toEqual(['record.txt']);
                await childRead.promise;
                return { outcome: 'succeeded', content: 'record.txt' };
              }
              expect(readFileSync(child, 'utf8')).toBe('unchanged');
              childRead.resolve();
              return { outcome: 'succeeded', content: 'unchanged' };
            },
          },
        ],
      },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      expectedStoreId,
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'owner',
      commandId: 'create',
      title: 'test',
    });
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 's',
      subjectId: 'owner',
      commandId: 'start',
      request: { kind: 'run.start', content: 'Read owned directory and child only' },
    });
    const timer = setTimeout(
      () => bothReviewing.reject(Error('ancestor reviews serialized')),
      4000,
    );
    try {
      await bothReviewing.promise;
    } finally {
      clearTimeout(timer);
    }
    expect(reviewed.size).toBe(2);
    expect(read.size).toBe(0);
    releaseReviews.resolve();
    await runtime.waitForCommand('start', { timeoutMs: 5000 });
    expect(read.size).toBe(2);
    const rows = (await store.listExecutions('s')).filter(
      (row) => row.definitionId === 'files.read',
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === 'succeeded' && row.authorization?.dispatched)).toBe(
      true,
    );
    expect(readFileSync(child, 'utf8')).toBe('unchanged');
  } finally {
    releaseReviews.resolve();
    childRead.resolve();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
