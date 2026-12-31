import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { UnifiedExecution } from '../../../src/execution/dispatch/core';
import {
  canCommitShellRead,
  createToolDispatchBatch,
  independentExternalMutation,
  independentRead,
  nativeCreationProbes,
} from '../../../src/execution/tool-dispatch-admission';
import type { ToolDefinition } from '../../../src/extensions';
import { createPermissionPolicy } from '../../../src/permissions';
import { openAgentLoopThread } from '../../../src/run-loop-thread';
import { openSqliteStore } from '../../../src/sqlite';
import { exactToolCancellation } from '../../../src/storage/tool-cancellation';
import type { CommandRecord, Json } from '../../../src/storage/types';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
async function eventually<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 3000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw Error('tool_admission_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(
  tools: ToolDefinition[],
  ask: boolean,
  planReadOnly = false,
  paths?: string[],
  threaded = false,
) {
  const root = temporaryDirectory('kite-tool-admission-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'admission' });
  const model = createFixedModel([
    [
      ...tools.map((tool, index) => ({
        type: 'tool_call' as const,
        id: `call-${index}`,
        name: tool.id,
        arguments: paths ? JSON.stringify({ path: paths[index] }) : '{}',
      })),
      { ...finish, reason: 'tool_calls' },
    ],
    [{ type: 'text_delta', text: 'complete' }, finish],
  ]);
  const permissions = createPermissionPolicy({
    readPolicy: (request) => ({
      mode: ask ? 'accept_edits' : 'full',
      workspaceTrust: true,
      revision: 'owned',
      allowed:
        request.kind === 'model'
          ? [
              {
                kind: 'model',
                definitionId: request.definitionId,
                definitionVersion: request.definitionVersion,
              },
            ]
          : tools.map((tool) => ({
              kind: 'tool',
              definitionId: tool.id,
              definitionVersion: tool.version,
            })),
    }),
    describeCapability: (request) => ({
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      revision: 'owned',
      hardAllowed: !(planReadOnly && request.definitionId === tools[0]!.id),
      ...(planReadOnly && request.definitionId === tools[0]!.id
        ? { denialReason: 'plan_approval_required' }
        : {}),
      safeRead: request.definitionId !== tools[0]!.id,
      effects: request.definitionId === tools[0]!.id ? ['external'] : ['read'],
    }),
  });
  const runtime = createRuntime({
    ...(threaded ? { openRunLoop: openAgentLoopThread } : {}),
    store,
    model,
    permissions,
    ...(paths
      ? {
          workspaceSerialLocks: {
            async acquire() {
              return () => {};
            },
          },
        }
      : {}),
    extensions: [{ id: paths ? 'builtin.files' : 'fixture', version: '1', apiMajor: 1, tools }],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'owned',
  });
  await runtime.submitCommand({
    expectedStoreId,
    subjectId: 'owner',
    commandId: 'work',
    sessionId: 's',
    request: { kind: 'run.start', content: 'actual ordered admission' },
  });
  return {
    runtime,
    store,
    model,
    expectedStoreId,
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const definition = (id: string, execute: ToolDefinition['execute']): ToolDefinition => ({
  id,
  version: '1',
  description: id,
  inputSchema: { type: 'object', additionalProperties: false },
  execute,
});

for (const content of ['superseded_by_user_input', 'cancelled_before_dispatch'])
  test(`only a trusted undispatched ${content} retirement releases ordered admission`, async () => {
    for (const dispatched of [false, true, undefined]) {
      const controller = new AbortController();
      const batch = createToolDispatchBatch(['old', 'sibling'], controller.signal, (reason) =>
        controller.abort(reason),
      );
      try {
        await batch.forCall('old')!.wait();
        batch.forCall('old')!.settled(
          {
            outcome: 'cancelled',
            content,
            details: { adapterAttempted: false, dispatchCommitted: false },
          },
          undefined,
          dispatched,
        );
        if (dispatched === false) {
          await batch.forCall('sibling')!.wait();
          expect(controller.signal.aborted).toBe(false);
        } else expect(controller.signal.aborted).toBe(true);
      } finally {
        batch.finish();
      }
    }
  });

test('ordinary cancellation, unknown outcome and errors still stop ordered admission', async () => {
  for (const [outcome, content, error] of [
    ['cancelled', 'cancel_requested', undefined],
    ['outcome_unknown', 'unknown', undefined],
    ['cancelled', 'superseded_by_user_input', new Error('persistence failed')],
  ] as const) {
    const controller = new AbortController();
    const batch = createToolDispatchBatch(['old'], controller.signal, (reason) =>
      controller.abort(reason),
    );
    try {
      await batch.forCall('old')!.wait();
      batch.forCall('old')!.settled({ outcome, content }, error, false);
      expect(controller.signal.aborted).toBe(true);
    } finally {
      batch.finish();
    }
  }
});

test('restored undispatched retirement releases the original sibling admission', async () => {
  const controller = new AbortController();
  const batch = createToolDispatchBatch(['old', 'sibling'], controller.signal, (reason) =>
    controller.abort(reason),
  );
  try {
    batch.settled('old', { outcome: 'cancelled', content: 'superseded_by_user_input' }, false);
    await batch.forCall('sibling')!.wait();
    expect(controller.signal.aborted).toBe(false);
  } finally {
    batch.finish();
  }
});

test('an approval denial releases the planned sibling to its own permission checks', async () => {
  const effects: string[] = [];
  const f = await fixture(
    ['external', 'read'].map((name) =>
      definition(`fixture.${name}`, async () => {
        effects.push(name);
        return { outcome: 'succeeded', content: name };
      }),
    ),
    true,
  );
  try {
    const interaction = await eventually(
      async () =>
        (
          await f.runtime.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions[0],
    );
    await eventually(async () =>
      (await f.store.listExecutions('s')).find(
        (row) => row.callId === 'call-1' && row.status === 'planned',
      ),
    );
    expect(effects).toEqual([]);
    expect(f.model.requests).toHaveLength(1);
    const pendingTool = (await f.store.listExecutions('s')).find((row) => row.callId === 'call-0');
    expect((await f.store.getRun(pendingTool!.runId!))?.configuration).toMatchObject({
      toolDispatchOrder: 'model',
    });
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: 'deny',
      presentationSessionId: interaction.presentationSessionId,
      interactionId: interaction.id,
      expectedRevision: interaction.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
    const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
    expect(tools.find((row) => row.callId === 'call-0')).toMatchObject({
      status: 'failed',
      result: {
        content: 'approval_denied',
        details: { dispatchCommitted: false, adapterAttempted: false },
      },
    });
    expect(tools.find((row) => row.callId === 'call-1')).toMatchObject({
      status: 'succeeded',
      result: { content: 'read' },
    });
    expect(effects).toEqual(['read']);
    expect(f.model.requests).toHaveLength(2);
    const results = f.model.requests[1]!.messages.filter((row) => row.role === 'tool');
    expect(results.map((row) => row.toolCallId)).toEqual(['call-0', 'call-1']);
    expect(results[0]!.content).toContain('The user denied this request');
    expect(results[1]!.content).toBe('read');
    expect(await f.store.getRun(pendingTool!.runId!)).toMatchObject({ status: 'completed' });
  } finally {
    await f.close();
  }
});
test('default ordered admission releases the next Tool after dispatch while the first actual adapter remains active', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const effects: string[] = [];
  const f = await fixture(
    [
      definition('fixture.slow', async () => {
        await held;
        effects.push('slow');
        return { outcome: 'succeeded', content: 'slow' };
      }),
      definition('fixture.fast', async () => {
        effects.push('fast');
        return { outcome: 'succeeded', content: 'fast' };
      }),
    ],
    false,
  );
  try {
    await eventually(async () =>
      (await f.store.listExecutions('s')).find(
        (row) => row.callId === 'call-1' && row.status === 'succeeded',
      ),
    );
    expect(effects).toEqual(['fast']);
    expect((await f.store.listExecutions('s')).find((row) => row.callId === 'call-0')?.status).toBe(
      'dispatching',
    );
    expect(f.model.requests).toHaveLength(1);
    release();
    await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
    expect(effects).toEqual(['fast', 'slow']);
    expect(f.model.requests).toHaveLength(2);
  } finally {
    release();
    await f.close();
  }
});
test('guidance preserves an approved-waiting ordered Tool and its queued sibling', async () => {
  const effects: string[] = [];
  const f = await fixture(
    ['external', 'read'].map((name) =>
      definition(`fixture.${name}`, async () => {
        effects.push(name);
        return { outcome: 'succeeded', content: name };
      }),
    ),
    true,
  );
  try {
    const interaction = await eventually(
      async () =>
        (
          await f.runtime.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions[0],
    );
    await eventually(async () =>
      (await f.store.listExecutions('s')).find(
        (row) => row.callId === 'call-1' && row.status === 'planned',
      ),
    );
    const run = (await f.store.getView('s')).runs[0]!;
    expect(run.configuration).toMatchObject({ toolDispatchOrder: 'model' });
    await f.runtime.submitCommand({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: 'steer',
      sessionId: 's',
      request: {
        kind: 'input.steer',
        targetRunId: run.id,
        contextSelectionId: run.contextSelectionId,
        content: 'Follow up: Stop the old effects and summarize instead',
      },
    });
    expect((await f.store.getCommand('steer'))?.status).toBe('accepted');
    expect(f.model.requests).toHaveLength(1);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      commandId: 'approve-original',
      subjectId: 'owner',
      presentationSessionId: 's',
      interactionId: interaction.id,
      expectedRevision: interaction.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
    const steer = (await f.store.getCommand('steer'))!;
    expect(steer).toMatchObject({ status: 'applied', receipt: { runId: run.id } });
    const messageId = (steer.receipt as { messageId: string }).messageId;
    expect(messageId).toBeString();
    expect(steer).toMatchObject({
      id: 'steer',
      kind: 'input.steer',
      rootWorkCommandId: 'work',
      status: 'applied',
      request: {
        targetRunId: run.id,
        content: 'Follow up: Stop the old effects and summarize instead',
      },
      receipt: { runId: run.id },
    });
    expect(
      (await f.store.listMessages('s')).find((message) => message.id === messageId),
    ).toMatchObject({
      runId: run.id,
      originCommandId: 'steer',
      inputKind: 'input.steer',
      sourceIds: ['steer'],
      content: 'Follow up: Stop the old effects and summarize instead',
    });
    expect(await f.store.getRun(run.id)).toMatchObject({
      status: 'completed',
      isActive: false,
    });
    const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
    expect(tools).toHaveLength(2);
    for (const old of tools)
      expect(old).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true },
      });
    expect(effects).toEqual(['external', 'read']);
    expect(f.model.requests).toHaveLength(2);
    expect(
      f.model.requests[1]!.messages.find(
        (message) => message.content === 'Follow up: Stop the old effects and summarize instead',
      )?.sourceIds,
    ).toEqual(['steer']);
    expect(
      (
        await f.runtime.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: interaction.id,
        })
      )?.state,
    ).toBe('answered');
  } finally {
    await f.close();
  }
});
for (const rejection of ['schema', 'plan'] as const)
  test(`ordinary known ${rejection} rejection retains independent authorization and Model correction`, async () => {
    const effects: string[] = [];
    const original = definition('fixture.first', async () => {
      effects.push('forbidden');
      return { outcome: 'succeeded', content: 'forbidden' };
    });
    const first =
      rejection === 'schema'
        ? {
            ...original,
            inputSchema: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          }
        : original;
    const f = await fixture(
      [
        first,
        definition('fixture.read', async () => {
          effects.push('read');
          return { outcome: 'succeeded', content: 'read' };
        }),
      ],
      false,
      rejection === 'plan',
    );
    try {
      await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
      const tools = (await f.store.listExecutions('s')).filter((row) => row.kind === 'tool');
      expect(tools.find((row) => row.callId === 'call-0')).toMatchObject({
        status: 'failed',
        authorization: { dispatched: false },
      });
      expect(tools.find((row) => row.callId === 'call-1')?.status).toBe('succeeded');
      expect(effects).toEqual(['read']);
      expect(f.model.requests).toHaveLength(2);
      expect((await f.store.getRun(tools[0]!.runId!))?.status).toBe('completed');
    } finally {
      await f.close();
    }
  });

for (const threaded of [false, true])
  for (const queued of [false, true])
    test(`ordered admission overlaps independent files even with a queued sibling: ${queued}, threaded: ${threaded}`, async () => {
      const release = Promise.withResolvers<void>();
      const events: string[] = [];
      const tools = ['files.write', 'files.edit', 'files.read'].map(
        (name, index): ToolDefinition => ({
          ...definition(name, async () => {
            events.push(name);
            if (index === 0) await release.promise;
            events.push(name + '.done');
            return { outcome: 'succeeded', content: name };
          }),
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
            additionalProperties: false,
          },
          ...(index < 2
            ? { resources: { serial: { scope: 'workspace', key: 'files.mutation' } } }
            : {}),
        }),
      );
      const f = await fixture(
        tools,
        false,
        false,
        queued ? ['a.txt', 'a.txt', 'b.txt'] : ['a.txt', 'b.txt', 'a.txt'],
        threaded,
      );
      const independent = queued ? 'files.read' : 'files.edit';
      const dependent = queued ? 'files.edit' : 'files.read';
      try {
        await eventually(async () => events.includes(independent + '.done') || undefined);
        expect(events).toEqual(['files.write', independent, independent + '.done']);
        release.resolve();
        await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
        expect(events.slice(3)).toEqual(['files.write.done', dependent, dependent + '.done']);
      } finally {
        release.resolve();
        await f.close();
      }
    });

for (const threaded of [false, true])
  test(`durable exact cancellation only releases independent targets, threaded: ${threaded}`, async () => {
    const effects: string[] = [];
    const tools = ['files.write', 'files.read', 'files.edit'].map(
      (name, index): ToolDefinition => ({
        ...definition(name, async () => {
          effects.push(name);
          return { outcome: 'succeeded', content: name };
        }),
        version: ['3', '5', '2'][index]!,
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      }),
    );
    const f = await fixture(tools, true, false, ['a.txt', 'a.txt', 'b.txt'], threaded);
    try {
      const scope = { expectedStoreId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
      const card = await eventually(
        async () =>
          (await f.runtime.listInteractions({ ...scope, state: 'pending' })).interactions[0],
      );
      const command = await f.runtime.cancelExecution({
        ...scope,
        commandId: 'exact',
        executionId: card.executionId,
      });
      await f.runtime.waitForCommand('work', { timeoutMs: 3000 });
      expect(effects).toEqual(['files.edit']);
      const original = (await f.store.getExecution(card.executionId))!;
      expect(exactToolCancellation(original, command, 'owner')).toBe(true);
      expect(exactToolCancellation(original, null, 'owner')).toBe(false);
      expect(exactToolCancellation(original, command, 'other')).toBe(false);
      const invalidCommands: CommandRecord[] = [
        { ...command, originStoreId: 'elsewhere' },
        { ...command, sessionId: 'other' },
        { ...command, requestDigest: 'invalid' },
        { ...command, request: { kind: 'execution.cancel', executionId: 'other' } },
        { ...command, receipt: { ...(command.receipt as object), affectedCount: 2 } },
        { ...command, receipt: { ...(command.receipt as object), executionId: 'other' } },
      ];
      for (const changed of invalidCommands)
        expect(exactToolCancellation(original, changed, 'owner')).toBe(false);
      expect(
        exactToolCancellation({ ...original, cancelRequestedAt: null }, command, 'owner'),
      ).toBe(false);
      expect(
        exactToolCancellation(
          { ...original, authorization: { dispatched: true } },
          command,
          'owner',
        ),
      ).toBe(false);
      const code = 'execution_cancel_requested';
      const invalidAttempts: Json[] = [
        { code, adapterAttempted: true, dispatchCommitted: false },
        { code, adapterAttempted: false, dispatchCommitted: true },
        { code },
      ];
      for (const details of invalidAttempts)
        expect(
          exactToolCancellation(
            {
              ...original,
              result: { outcome: 'cancelled', content: code, details },
            },
            command,
            'owner',
          ),
        ).toBe(false);
      const dependent = (await f.store.listExecutions('s')).find(
        (tool) => tool.callId === 'call-1',
      );
      expect(dependent).toMatchObject({
        status: 'failed',
        authorization: { dispatched: false },
        result: { details: { code: 'tool_dependency_cancelled' } },
      });
    } finally {
      await f.close();
    }
  });

test('a ready second file advances without crossing an approval or the next tool boundary', async () => {
  const a = Promise.withResolvers<void>();
  const b = Promise.withResolvers<void>();
  const controller = new AbortController();
  const batch = createToolDispatchBatch(
    ['a', 'b', 'aa', 'bb', 'shell'],
    controller.signal,
    () => controller.abort(),
    new Map([
      ['a', undefined],
      ['b', undefined],
      ['aa', a.promise],
      ['bb', b.promise],
    ]),
  );
  const events: string[] = [];
  const done = Promise.all(
    ['a', 'b', 'aa', 'bb', 'shell'].map(async (id) => {
      await batch.forCall(id)!.wait();
      events.push(id);
    }),
  );
  try {
    await eventually(async () => events.length === 1 || undefined);
    expect(events).toEqual(['a']);
    batch.forCall('a')!.dispatched();
    await eventually(async () => events.includes('b') || undefined);
    b.resolve();
    await Bun.sleep(10);
    expect(events).toEqual(['a', 'b']);
    batch.forCall('b')!.dispatched();
    await eventually(async () => events.includes('bb') || undefined);
    batch.forCall('bb')!.dispatched();
    a.resolve();
    await eventually(async () => events.includes('aa') || undefined);
    expect(events).toEqual(['a', 'b', 'bb', 'aa']);
    batch.forCall('aa')!.dispatched();
    await done;
    expect(events.at(-1)).toBe('shell');
  } finally {
    a.resolve();
    b.resolve();
    batch.finish();
  }
});

test('independent reads overlap after authorization but never cross a pending approval or release a write', async () => {
  const ids = ['file', 'shell', 'review', 'later', 'write'];
  const ctrl = new AbortController();
  const batch = createToolDispatchBatch(
    ids,
    ctrl.signal,
    (reason) => ctrl.abort(reason),
    undefined,
    new Set(ids.slice(0, 4)),
  );
  const [file, shell, review, later, write] = ids.map((id) => batch.forCall(id)!);
  let started = false,
    mutated = false;
  const waiting = later!.read!.wait().then(() => {
    started = true;
  });
  const writing = write!.wait().then(() => {
    mutated = true;
  });
  file!.read!.authorized();
  await shell!.read!.wait();
  shell!.read!.authorized();
  await review!.read!.wait();
  expect(started).toBe(false);
  shell!.dispatched();
  file!.dispatched();
  await review!.wait();
  expect(started).toBe(false);
  review!.settled({ outcome: 'failed', content: 'approval_denied' }, undefined, false);
  await waiting;
  expect(mutated).toBe(false);
  later!.dispatched();
  await writing;
  expect(mutated).toBe(true);
  batch.finish();
});
test('read overlap requires exact unanimous read-only policy and no review', () => {
  const capability = {
    kind: 'tool',
    definitionId: 'files.read',
    definitionVersion: '5',
    effects: ['read'],
    safeRead: true,
    hardAllowed: true,
  };
  const decision = {
    allowed: true,
    revision: '1',
    snapshot: {
      namespace: 'builtin.permissions',
      version: '1',
      data: { mode: 'auto', capability },
    },
  };
  expect(independentRead(decision, 'files.read', '5')).toBe(true);
  expect(independentRead({ ...decision, approval: { request: null } }, 'files.read', '5')).toBe(
    false,
  );
  expect(independentRead(decision, 'shell.execute', '1')).toBe(false);
  const snapshot = {
    namespace: 'agent.permission-intersection',
    version: '1',
    data: {
      policies: ['parent', 'child'].map((scope) => ({
        scope,
        allowed: true,
        revision: '1',
        snapshot: decision.snapshot,
      })),
    },
  };
  expect(independentRead({ ...decision, snapshot }, 'files.read', '5')).toBe(true);
  snapshot.data.policies[1]!.snapshot = {
    ...decision.snapshot,
    data: { mode: 'auto', capability: { ...capability, safeRead: false } },
  };
  expect(independentRead({ ...decision, snapshot }, 'files.read', '5')).toBe(false);
});

test('early effects require unanimous exact native external mutation proof, not a path or a review alone', () => {
  const capability = {
    kind: 'tool',
    definitionId: 'files.write',
    definitionVersion: '3',
    hardAllowed: true,
    nativeImmediateParent: true,
    effects: ['external'],
    revision: 'full-file:1:' + 'a'.repeat(64),
  };
  const data = { mode: 'accept_edits', workspaceTrust: true, capability };
  const leaf = { namespace: 'builtin.permissions', version: '1', data };
  const decision = { allowed: true, revision: '1', snapshot: leaf };
  expect(independentExternalMutation(decision, 'files.write', '3')).toBe(true);
  expect(independentExternalMutation(decision, 'files.write', '999')).toBe(false);
  expect(independentExternalMutation(decision, 'shell.execute', '1')).toBe(false);
  expect(independentExternalMutation({ ...decision, allowed: false }, 'files.write', '3')).toBe(
    false,
  );
  for (const changed of [
    { ...data, workspaceTrust: false },
    { ...data, capability: { ...capability, revision: 'workspace' } },
    { ...data, capability: { ...capability, effects: ['workspace_write'] } },
    { ...data, capability: { ...capability, hardAllowed: false } },
    { ...data, capability: { ...capability, nativeImmediateParent: false } },
  ])
    expect(
      independentExternalMutation(
        { ...decision, snapshot: { ...leaf, data: changed } },
        'files.write',
        '3',
      ),
    ).toBe(false);
  const snapshot = {
    namespace: 'agent.permission-intersection',
    version: '1',
    data: {
      policies: ['parent', 'child'].map((scope) => ({
        scope,
        allowed: true,
        revision: '1',
        snapshot: leaf,
      })),
    },
  };
  expect(independentExternalMutation({ ...decision, snapshot }, 'files.write', '3')).toBe(true);
  snapshot.data.policies[1]!.snapshot = { ...leaf, data: { ...data, workspaceTrust: false } };
  expect(independentExternalMutation({ ...decision, snapshot }, 'files.write', '3')).toBe(false);
});

test('missing creation probe is a trusted native leaf observation, not early dispatch permission', () => {
  const capability = {
    kind: 'tool',
    definitionId: 'files.write',
    definitionVersion: '3',
    hardAllowed: true,
    effects: ['external'],
    revision: 'full-file:1:' + 'a'.repeat(64),
    nativeCreationProbe: { path: '/local/missing', parent: { device: '1', inode: '2' } },
  };
  const data = { mode: 'accept_edits', workspaceTrust: true, capability };
  const leaf = { namespace: 'builtin.permissions', version: '1', data };
  const decision = { allowed: false, revision: '1', snapshot: leaf, approval: { request: null } };
  expect(nativeCreationProbes(decision, 'files.write', '3')).toEqual(['/local/missing']);
  expect(nativeCreationProbes(decision, 'files.write', '999')).toEqual([]);
  expect(independentExternalMutation({ ...decision, allowed: true }, 'files.write', '3')).toBe(
    false,
  );
  const snapshot = {
    namespace: 'agent.permission-intersection',
    version: '1',
    data: {
      policies: ['parent', 'child'].map((scope) => ({
        scope,
        allowed: true,
        revision: '1',
        snapshot: leaf,
      })),
    },
  };
  expect(nativeCreationProbes({ ...decision, snapshot }, 'files.write', '3')).toEqual([
    '/local/missing',
  ]);
  snapshot.data.policies[1]!.snapshot = {
    ...leaf,
    data: {
      ...data,
      capability: {
        ...capability,
        nativeCreationProbe: {
          ...capability.nativeCreationProbe,
          parent: { device: '1', inode: '3' },
        },
      },
    },
  };
  expect(nativeCreationProbes({ ...decision, snapshot }, 'files.write', '3')).toEqual([
    '/local/missing',
  ]);
  expect(
    independentExternalMutation({ ...decision, allowed: true, snapshot }, 'files.write', '3'),
  ).toBe(false);
});

function directShellDecision(): import('../../../src/execution/interactions').AcceptedAuthorization {
  return {
    allowed: true,
    revision: '1',
    snapshot: {
      namespace: 'builtin.permissions',
      version: '1',
      data: {
        mode: 'auto',
        capability: {
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          safeRead: true,
          hardAllowed: true,
          effects: ['read'],
        },
      },
    },
    controlReads: [
      { kind: 'session.execution_root', scope: 'session:s', revision: '0' },
      { kind: 'workspace.trust', scope: 'workspace:w', revision: '1' },
      { kind: 'permission.mode', scope: 'session:s', revision: '1' },
      { kind: 'permission.mode', scope: 'user', revision: '0' },
    ],
  };
}

test('direct Shell dispatch requires both mode revisions, exact root, trust, and no inherited approval', () => {
  const decision = directShellDecision();
  expect(canCommitShellRead(decision, 'job', 's')).toBe(true);
  expect(canCommitShellRead(decision, 'tool', 's')).toBe(false);
  expect(canCommitShellRead(decision, 'job', 'other')).toBe(false);
  for (const missing of decision.controlReads!)
    expect(
      canCommitShellRead(
        { ...decision, controlReads: decision.controlReads!.filter((r) => r !== missing) },
        'job',
        's',
      ),
    ).toBe(false);
  for (const challenge of [
    { interactionId: 'human' },
    { checkExecutionId: 'auto' },
    { policyEvidenceId: 'parent' },
    { materialReviewed: true as const },
    { approval: { request: null } },
    { check: { request: null } },
  ])
    expect(canCommitShellRead({ ...decision, ...challenge }, 'job', 's')).toBe(false);
});

test('a direct Shell Tool and Job each authorize once and independently commit their control revisions', async () => {
  for (const immediate of [true, false]) {
    const calls: string[] = [];
    const committed: string[] = [];
    const store = {
      getMetadata: async () => ({ lastChangeCursor: '0' }),
      readExecutionAdmission: async (id: string) => ({
        id,
        sessionId: 's',
        interactionBinding: null,
      }),
      readRunRequirements: async () => [],
      markDispatching: async (input: {
        executionId: string;
        authorization: { controlReads: unknown };
      }) => {
        expect(input.authorization.controlReads).toEqual(directShellDecision().controlReads);
        committed.push(input.executionId);
      },
    };
    const permissions = {
      immediateShellReads: immediate,
      async authorize(request: { kind: string; definitionId: string }) {
        calls.push(request.kind);
        const decision = directShellDecision();
        if (request.kind === 'tool')
          decision.snapshot = {
            namespace: 'builtin.permissions',
            version: '1',
            data: {
              mode: 'auto',
              capability: {
                kind: 'tool',
                definitionId: request.definitionId,
                definitionVersion: '1',
                safeRead: true,
                hardAllowed: true,
                effects: ['read'],
              },
            },
          };
        return decision;
      },
    };
    const host = new UnifiedExecution({ store, permissions } as unknown as ConstructorParameters<
      typeof UnifiedExecution
    >[0]);
    for (const kind of ['tool', 'job'] as const) {
      const work = {
        id: kind,
        sessionId: 's',
        originStoreId: 'store',
        originCommandId: 'origin',
        requirements: [],
      };
      const scope = {
        ...(kind === 'tool' ? { run: work } : { command: work }),
        bindings: { permissions },
        signal: new AbortController().signal,
        owner: {},
      };
      const acquired = await host.acquireDispatch(
        scope as unknown as Parameters<typeof host.acquireDispatch>[0],
        kind,
        kind === 'tool' ? 'shell.execute' : 'shell.command',
        '1',
        { command: 'pwd' },
        null,
        undefined,
        { kind },
      );
      acquired.release();
    }
    expect(committed).toEqual(['tool', 'job']);
    expect(calls).toEqual(immediate ? ['tool', 'job'] : ['tool', 'tool', 'job', 'job']);
  }
});

test('review readiness is independent of ordered dispatch but fenced by prerequisite calls', async () => {
  const controller = new AbortController();
  const batch = createToolDispatchBatch(
    ['prior', 'a', 'b', 'follow'],
    controller.signal,
    () => controller.abort(),
    new Map([
      ['a', undefined],
      ['b', undefined],
    ]),
  );
  const prior = batch.forCall('prior')!,
    a = batch.forCall('a')!,
    b = batch.forCall('b')!,
    follow = batch.forCall('follow')!;
  const reviews: string[] = [];
  const ready = Promise.all([
    a.review!.wait().then(() => reviews.push('a')),
    b.review!.wait().then(() => reviews.push('b')),
  ]);
  await Promise.resolve();
  expect(reviews).toEqual([]);
  const reviewAttempt = new AbortController();
  const queuedReview = b.review!.wait(reviewAttempt.signal);
  reviewAttempt.abort(Error('cancel exact review wait'));
  await expect(queuedReview).rejects.toThrow('cancel exact review wait');
  prior.dispatched();
  await ready;
  expect(reviews.sort()).toEqual(['a', 'b']);
  expect(follow.review).toBeUndefined();
  const attempt = new AbortController();
  const waiting = b.wait(attempt.signal);
  attempt.abort(Error('policy change'));
  await expect(waiting).rejects.toThrow('policy change');
  await a.wait();
  a.dispatched();
  await b.wait();
  b.dispatched();
  await follow.wait();
  batch.finish();
});

test('only a proven undispatched exact retirement releases independent siblings, never a later unknown fence', async () => {
  const controller = new AbortController();
  const batch = createToolDispatchBatch(
    ['a', 'b', 'fence', 'later-file'],
    controller.signal,
    (reason) => controller.abort(reason),
    new Map([
      ['a', undefined],
      ['b', undefined],
      ['later-file', undefined],
    ]),
  );
  const a = batch.forCall('a')!,
    b = batch.forCall('b')!,
    fence = batch.forCall('fence')!,
    later = batch.forCall('later-file')!;
  a.settled(
    { outcome: 'cancelled', content: 'execution_cancel_requested' },
    undefined,
    false,
    true,
  );
  await b.wait();
  expect(controller.signal.aborted).toBe(false);
  b.dispatched();
  await expect(fence.wait()).rejects.toMatchObject({ code: 'tool_dependency_cancelled' });
  fence.settled({ outcome: 'failed', content: 'tool_dependency_cancelled' }, undefined, false);
  await expect(later.review!.wait()).rejects.toMatchObject({ code: 'tool_dependency_cancelled' });
  batch.finish();
});
test('a restored exact cancellation preserves ordered observation and the next unknown fence', async () => {
  const controller = new AbortController();
  const batch = createToolDispatchBatch(
    ['a', 'list', 'b', 'opaque', 'after'],
    controller.signal,
    (reason) => controller.abort(reason),
    new Map([
      ['a', undefined],
      ['b', undefined],
      ['after', undefined],
    ]),
    undefined,
    undefined,
    new Set(['list']),
  );
  try {
    const list = batch.forCall('list')!;
    expect(list.review).toBeUndefined();
    let ready = false;
    const review = batch
      .forCall('b')!
      .review!.wait()
      .then(() => {
        ready = true;
      });
    batch.settled(
      'a',
      { outcome: 'cancelled', content: 'execution_cancel_requested' },
      false,
      true,
    );
    await list.wait();
    expect(ready).toBe(false);
    list.dispatched();
    await review;
    expect(controller.signal.aborted).toBe(false);
    batch.forCall('b')!.dispatched();
    const opaque = batch.forCall('opaque')!;
    await expect(opaque.wait()).rejects.toMatchObject({ code: 'tool_dependency_cancelled' });
    opaque.settled({ outcome: 'failed', content: 'tool_dependency_cancelled' }, undefined, false);
    await expect(batch.forCall('after')!.review!.wait()).rejects.toMatchObject({
      code: 'tool_dependency_cancelled',
    });
  } finally {
    batch.finish();
  }
});
test('unproved, dispatched, unknown and non-file cancellations cannot use exact retirement', () => {
  for (const [result, dispatched, proof, file] of [
    [{ outcome: 'cancelled', content: 'execution_cancel_requested' }, false, undefined, true],
    [{ outcome: 'cancelled', content: 'execution_cancel_requested' }, true, true, true],
    [{ outcome: 'outcome_unknown', content: 'execution_cancel_requested' }, false, true, true],
    [{ outcome: 'cancelled', content: 'execution_cancel_requested' }, false, true, false],
  ] as const) {
    const controller = new AbortController();
    const batch = createToolDispatchBatch(
      ['a', 'b'],
      controller.signal,
      (reason) => controller.abort(reason),
      file
        ? new Map([
            ['a', undefined],
            ['b', undefined],
          ])
        : undefined,
    );
    batch.forCall('a')!.settled(result, undefined, dispatched, proof);
    expect(controller.signal.aborted).toBe(true);
    batch.finish();
  }
});

test('unknown outcome stops an initial creation-probe approval wait, without replay', async () => {
  const controller = new AbortController();
  const created = Promise.withResolvers<void>();
  const ids = ['a', 'b'] as const;
  const batch = createToolDispatchBatch(
    ids,
    controller.signal,
    (reason) => controller.abort(reason),
    new Map(ids.map((id) => [id, undefined])),
    undefined,
    (id) => (probe) => (id === 'b' && probe === '/local/new' ? created.promise : undefined),
  );
  const later = batch.forCall('b')!.observeCreation!()!('/local/new')!;
  expect(later).toBeDefined();
  let admitted = false;
  const outcome = later.then(
    () => {
      admitted = true;
      return 'unexpected';
    },
    () => 'cancelled',
  );
  batch.forCall('a')!.settled({ outcome: 'outcome_unknown', content: 'unknown' });
  expect(await outcome).toBe('cancelled');
  created.resolve();
  await Promise.resolve();
  expect(admitted).toBe(false);
  batch.finish();
});
