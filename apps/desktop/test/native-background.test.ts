import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { Execution, Message } from '@kite-ai/client';
import { NativeBackground } from '../electron/background';
import { readNativeBackgroundChild } from '../src/native-background';
import type { NativeBridge } from '../src/native-bridge';
import { nativeShellJobProgress } from '../src/tool-messages-bridge';
import { backgroundItem } from './background-item.fixture';
import { registerDirectoryTests } from './native-background/directory.cases';
import { fixture, pendingChildDirectoryFixture } from './native-background/fixture';

registerDirectoryTests();

test.each([
  'unparented',
  'carrier',
] as const)('a short child history restores the owner interruption from the original model trace: %s', async (mode) => {
  const f = pendingChildDirectoryFixture();
  const carrier = f.item.execution.id;
  const run = {
    ...f.item.childRun!,
    ...(mode === 'carrier' && { carrierExecutionId: carrier }),
    status: 'completed' as const,
    isActive: false,
    finishedAt: 2,
  };
  const first: Execution = {
    ...f.item.execution,
    id: 'first-model',
    sessionId: 'child',
    runId: run.id,
    parentExecutionId: mode === 'carrier' ? carrier : null,
    kind: 'model',
    definitionId: 'model',
    status: 'failed',
    result: { code: 'model_attempt_interrupted', incomplete: true, content: 'old fragment' },
  };
  const next: Execution = { ...first, id: 'resumed-model', status: 'succeeded', result: null };
  const prefix: Message = {
    ...f.rows[1]!,
    id: `partial_${first.id}`,
    sourceIds: [first.id],
    content: 'old fragment',
  };
  const answer: Message = {
    ...prefix,
    id: 'confirmed',
    seq: '3',
    status: 'complete',
    content: 'confirmed reply',
    sourceIds: [next.id],
  };
  f.port.serverInfo!.capabilities.push('trajectory');
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...f.item.childSession!, nextSeq: '3' },
      runs: [run],
      executions: [
        first,
        { ...first, id: 'approval', parentExecutionId: 'nested-tool' },
        { ...first, id: 'wrong-work', parentExecutionId: carrier, rootWorkSeq: '2' },
        next,
      ],
    }) as never;
  f.port.listMessages = async () => [f.rows[0]!, prefix, answer];
  const getExecution = f.port.getExecution;
  const reads: string[] = [];
  f.port.getExecution = async (id, options) => {
    if (id === first.id || id === next.id) {
      reads.push(id);
      return id === first.id ? first : next;
    }
    return getExecution(id, options);
  };
  const target = { storeId: 'store', sessionId: 'child', eventKinds: ['model' as const] };
  const trace: string[] = [];
  f.port.openTrajectory = async (scope) => {
    expect(scope).toEqual(target);
    trace.push('open');
    return { ...scope, upperCursor: '2' } as never;
  };
  f.port.readTrajectoryEvents = async (query) => {
    expect(query).toEqual({ ...target, afterCursor: '0', upperCursor: '2', limit: 200 });
    trace.push('events');
    const event = {
      kind: 'model',
      executionOriginStoreId: 'store',
      runId: run.id,
      runOriginStoreId: 'store',
      sessionId: 'child',
      workspaceId: 'w',
      phase: 'completed',
      attributes: {
        previousExecutionId: first.id,
        previousExecutionOriginStoreId: 'store',
        retryAttempt: 2,
        maxAttempts: null,
      },
    };
    return {
      ...query,
      scannedThrough: '2',
      events: [
        {
          ...event,
          executionId: 'approval',
          parentExecutionId: 'nested-tool',
          parentExecutionOriginStoreId: 'store',
        },
        {
          ...event,
          executionId: next.id,
          ...(mode === 'carrier' && {
            parentExecutionId: carrier,
            parentExecutionOriginStoreId: 'store',
          }),
        },
      ],
    } as never;
  };
  try {
    const directory = await f.environment.open('child-retry');
    f.environment.close(directory.readId);
    const body = await f.oldChild(directory.observationId);
    expect(trace).toEqual(['open', 'events']);
    expect(reads).toEqual([first.id, next.id]);
    expect(body.messages).toEqual([f.rows[0]!, prefix, answer]);
    expect(body.presentation!.executions.map((e) => e.id)).toEqual([first.id, next.id]);
    expect(body.presentation!.executions).toMatchObject([
      {
        id: first.id,
        parentExecutionId: first.parentExecutionId,
        rootWorkCommandId: first.rootWorkCommandId,
        rootWorkSeq: first.rootWorkSeq,
        result: { code: 'model_attempt_interrupted', incomplete: true },
      },
      {
        id: next.id,
        parentExecutionId: next.parentExecutionId,
        modelRetry: { previousExecutionId: first.id, attempt: 2, maxAttempts: null },
      },
    ]);
    expect(body.presentation!.executions[0]!.result).not.toHaveProperty('content');
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test.each([
  'legacy',
  'complete output window',
  'scoped output window',
  'foreign output window',
])('selected child recent messages stay scoped before full history (%s)', async (mode) => {
  const window = mode !== 'legacy';
  const complete = mode === 'complete output window';
  const f = pendingChildDirectoryFixture((page, item) => ({
    storeId: page.storeId,
    rootSessionId: item.rootSession.id,
    sessionId: page.session.id,
    snapshotCursor: page.snapshotCursor,
    epoch: 1,
    fileRevision: 1,
    rootRevision: 1,
    pages: [
      {
        sessionId: mode === 'foreign output window' ? 'other-child' : page.session.id,
        turnRunId: item.childRun!.id,
        runId: item.childRun!.id,
        items: [],
      },
    ],
  }));
  f.port.serverInfo!.capabilities.push('session_state', 'message_changes');
  const tail: Message = {
    ...f.rows[1]!,
    status: 'complete',
    content: 'bounded reply preview',
    outputBody: {
      kind: 'model_output',
      executionId: 'saved-model',
      complete: true,
      contentBytes: '20000',
      reasoningBytes: '0',
      toolCallCount: 0,
    },
  };
  const tool: Message = {
    ...f.rows[0]!,
    id: 'saved-child-tool',
    seq: '209',
    role: 'tool',
    runId: f.item.childRun!.id,
    sourceIds: ['saved-child-execution'],
    toolCallId: 'saved-child-call',
    content: 'saved child list result',
  };
  const execution: Execution = {
    ...f.item.execution,
    id: 'saved-child-execution',
    sessionId: 'child',
    runId: tool.runId,
    kind: 'tool',
    status: 'succeeded',
    definitionId: 'files.list',
    definitionVersion: '1',
    toolCallId: tool.toolCallId,
    result: { outcome: 'succeeded', content: tool.content },
  };
  const recentInput = { ...f.rows[0]!, id: 'new-saved-user', seq: '211' };
  f.port.getSessionState = async (id) => {
    f.calls.push(`GET child-state ${id}`);
    return {
      storeId: 'store',
      session: { ...f.item.childSession!, nextSeq: '211' },
      snapshotCursor: '9',
      runs: [f.item.childRun!],
      executions: [execution],
    } as never;
  };
  if (window) {
    f.port.serverInfo!.capabilities.push('conversation_window');
    f.port.readConversationWindow = async (id, query) => {
      expect(id).toBe('child');
      expect(query).toMatchObject({
        storeId: 'store',
        parentSessionId: 'root',
        childDispatchId: f.item.execution.id,
        upperSeq: '211',
      });
      return {
        storeId: 'store',
        session: { ...f.item.childSession!, nextSeq: '211' },
        snapshotCursor: '10',
        highWaterSeq: '211',
        nextBeforeSeq: complete ? null : '209',
        messages: [...(complete ? [f.rows[0]!] : []), tool, { ...tail, seq: '210' }, recentInput],
        runs: [f.item.childRun!],
        tools: [{ messageId: tool.id, execution }],
        models: [],
        reviews: [],
      };
    };
  }
  f.port.listMessages = async (id, options) => {
    expect(id).toBe('child');
    expect(options).toMatchObject({ upperSeq: '210', previews: true });
    if (options?.newestFirst) {
      expect(options.limit).toBe(24);
      return structuredClone([{ ...tail, seq: '210' }, tool]);
    }
    expect(options).toMatchObject({ afterSeq: '0', limit: 8 });
    return structuredClone(f.rows);
  };
  f.port.getModelOutput = async () => {
    throw Error('unexpected_model_body');
  };
  try {
    const directory = await f.environment.open('selected-children');
    const detail = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      ...(window
        ? { exact: { executionId: f.item.execution.id, childSessionId: 'child' } }
        : { observationId: directory.observationId, item: f.item }),
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
      preview: true,
    });
    expect(detail.messages).toEqual(
      window
        ? [...(complete ? [f.rows[0]!] : []), tool, { ...tail, seq: '210' }, recentInput]
        : [f.rows[0]!, tool],
    );
    expect(detail.preview).toBe(true);
    expect(detail.beforeSeq).toBe(complete ? null : window ? '209' : undefined);
    expect(detail.historyStart).toBe(complete ? 'included' : 'unconfirmed');
    expect(detail.upperSeq).toBe(window ? '211' : '210');
    expect(detail.historyCursor).toBe(window ? '9' : undefined);
    expect(detail.control).toBeUndefined();
    expect(detail.presentation).toMatchObject({
      tools: [{ messageId: tool.id, executionId: execution.id, status: 'succeeded' }],
    });
    expect(detail.presentation?.fileTargets).toBeUndefined();
    expect(detail.presentation?.window).toBe(window ? true : undefined);
    if (mode === 'scoped output window' || complete)
      expect(detail.presentation?.openingOutputs?.pages).toEqual([
        {
          sessionId: 'child',
          turnRunId: f.item.childRun!.id,
          runId: f.item.childRun!.id,
          items: [],
        },
      ]);
    else expect(detail.presentation?.openingOutputs).toBeUndefined();
    expect(detail.presentation?.textHandles).toEqual(window ? [] : undefined);
    expect(detail.modelOutputs).toEqual([]);
    expect(f.calls.filter((call) => call === 'GET child-state child')).toHaveLength(1);
    expect(f.calls).not.toContain('GET execution parent-tool');
    expect(f.calls).not.toContain(`GET execution ${execution.id}`);
    expect(f.calls).not.toContain('GET child-view child');
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('an exact child window waits for paired Service identity even when its directory arrives first', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.serverInfo!.capabilities.push('session_state', 'conversation_window');
  const identity = Promise.withResolvers<never>();
  f.port.verifyConnection = () => identity.promise;
  f.port.readConversationWindow = async () => {
    throw Error('unexpected_window');
  };
  try {
    const result = f.environment.childOpen({
      executionId: f.item.execution.id,
      target: { rootSessionId: 'root', viewSelection: 1, childSessionId: 'child' },
      readId: 'identity-before-window',
      preview: true,
    });
    expect(f.calls).toContain(`GET exact ${f.item.execution.id}`);
    identity.reject(Error('connection_identity_mismatch'));
    await expect(result).rejects.toThrow('connection_identity_mismatch');
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('exact child previews use the paired root identity while parent detail admission is pending', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.serverInfo!.capabilities.push(
    'session_state',
    'message_changes',
    'conversation_window',
    'conversation_window_latest',
    'conversation_window_anchor',
  );
  const session = { ...f.item.childSession!, nextSeq: '2' };
  f.port.readConversationWindow = async (id, query) => {
    expect(id).toBe(session.id);
    expect(query).toEqual({
      storeId: 'store',
      contextSelectionId: session.contextSelectionId,
      parentSessionId: 'root',
      childDispatchId: f.item.execution.id,
      anchor: 'turn',
      limit: 24,
    });
    return {
      storeId: 'store',
      highWaterSeq: '2',
      snapshotCursor: '10',
      session,
      nextBeforeSeq: null,
      messages: f.rows,
      runs: [],
      tools: [],
      models: [],
      reviews: [],
    };
  };
  const scoped = () => ({ ...f.current, ...f.selected, historyEpoch: 2 });
  const owner = new NativeBackground(
    f.port,
    () => undefined,
    {
      prepare: async () => {
        throw Error('unexpected_control');
      },
      submit: async () => {
        throw Error('unexpected_control');
      },
    },
    undefined,
    scoped,
  );
  const target = { rootSessionId: 'root', viewSelection: 1, childSessionId: 'child' };
  const request = { target, executionId: f.item.execution.id, readId: 'preview' };
  try {
    await expect(owner.open('parent')).rejects.toThrow('background_unavailable');
    await expect(owner.childOpen(request)).rejects.toThrow('background_unavailable');
    const opened = await owner.childOpen({ ...request, preview: true, deferredBodies: true });
    const bytes = Buffer.from(opened.inlineWire!);
    expect(String(bytes.length)).toBe(opened.wireBytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(opened.wireHash);
    expect(JSON.parse(bytes.toString())).toMatchObject({
      preview: true,
      beforeSeq: null,
      messages: f.rows,
      historyCursor: '10',
    });
    f.selected.viewSelection++;
    await expect(owner.childOpen({ ...request, readId: 'retired', preview: true })).rejects.toThrow(
      'background_observation_changed',
    );
    expect(f.calls).not.toContain('GET child-view child');
  } finally {
    owner.release();
    f.environment.release();
    f.main.release();
  }
});

test.each([
  'before',
  'during',
] as const)('an observed child admits its exact first Run when it starts %s the detail read', async (timing) => {
  const f = pendingChildDirectoryFixture();
  const observed = { ...f.item, childRun: null };
  f.port.listAllBackgroundExecutions = async () => [observed];
  let reads = 0;
  f.port.listBackgroundExecutions = async () => ({
    storeId: 'store',
    highWaterSeq: '1',
    upperSeq: '1',
    nextAfterSeq: null,
    snapshotCursor: '1',
    items: [timing === 'during' && ++reads === 1 ? observed : f.item],
  });
  try {
    const directory = await f.environment.open('before-child-start');
    const detail = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item: observed,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(detail.item.childRun?.id).toBe(f.item.childRun!.id);
    expect(detail.messages).toEqual(f.rows);
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('child changes cover same-sequence edits and removals without reading its full history', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.serverInfo!.capabilities.push('session_state', 'message_changes');
  const session = f.item.childSession!;
  const revised = { ...f.rows[1]!, content: 'New prefix in the original row' };
  const calls: string[] = [];
  f.port.getSessionState = async (id) => {
    expect(id).toBe(session.id);
    return {
      storeId: 'store',
      session,
      snapshotCursor: '12',
      runs: [f.item.childRun!],
      executions: [],
    } as never;
  };
  f.port.listMessageChanges = async (id, input) => {
    expect(id).toBe(session.id);
    expect(input).toMatchObject({
      storeId: 'store',
      afterCursor: '8',
      upperCursor: '12',
      upperSeq: session.nextSeq,
    });
    calls.push(input.afterSeq!);
    const first = input.afterSeq === '0';
    return {
      storeId: 'store',
      sessionId: session.id,
      afterCursor: '8',
      upperCursor: '12',
      nextCursor: '11',
      highWaterSeq: session.nextSeq,
      messages: first ? [revised] : [],
      removedIds: first ? [] : ['withdrawn'],
      nextAfterSeq: first ? revised.seq : null,
    };
  };
  f.port.listMessages = async () => {
    throw Error('unexpected_full_history');
  };
  f.port.getExecution = async () => {
    throw Error('unexpected_old_execution');
  };
  try {
    const directory = await f.environment.open('child-cursor');
    const changed = await readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      observationId: directory.observationId,
      item: f.item,
      previous: {
        item: f.item,
        session,
        upperSeq: session.nextSeq,
        historyCursor: '8',
        messages: f.rows,
        modelOutputs: [],
      },
      changes: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(changed.messages).toEqual([revised]);
    expect(changed.historyCursor).toBe('11');
    expect(changed.changes).toEqual({
      afterCursor: '8',
      upperCursor: '12',
      removedIds: ['withdrawn'],
    });
    expect(changed.control).toBeUndefined();
    expect(calls).toEqual(['0', revised.seq]);
  } finally {
    f.environment.release();
    f.main.release();
  }
});

test('pending same-scope directory permits only fresh exact child readonly from its prior complete observation', async () => {
  const f = pendingChildDirectoryFixture();
  const { original, pending } = await f.start();
  try {
    await expect(
      f.environment.stop(original.observationId, f.item.execution.id, 'stale-stop'),
    ).rejects.toMatchObject({ code: 'background_observation_changed' });
    await expect(
      f.environment.outputOpen({
        observationId: original.observationId,
        executionId: f.item.execution.id,
        readId: 'stale-output',
      }),
    ).rejects.toMatchObject({ code: 'background_observation_changed' });
    const child = await f.oldChild(original.observationId);
    expect(child.messages).toEqual(f.rows);
    expect(child.upperSeq).toBe('2');
    expect(child.item.execution.id).toBe(f.item.execution.id);
    expect(child.item.childRun!.id).toBe('original-child-run');
    expect(f.calls).toContain(`GET exact ${f.item.execution.id}`);
    expect(f.calls).toContain('GET execution parent-tool');
    expect(f.calls).toContain('GET child-view child');
    expect(f.calls).toContain('GET child-messages child/0/2');
    expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
  } finally {
    f.release();
    await pending;
    f.environment.release();
    f.main.release();
  }
});

test('cold exact child detail verifies the selected root without waiting for its first directory', async () => {
  const f = pendingChildDirectoryFixture();
  f.port.listAllBackgroundExecutions = async () => {
    throw Error('unrelated_directory_failure');
  };
  const read = (rootSessionId = 'root', viewSelection = 1, childSessionId = 'child') =>
    readNativeBackgroundChild({
      bridge: f.bridge,
      generation: 1,
      storeId: 'store',
      exact: { executionId: f.item.execution.id, childSessionId },
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId, viewSelection },
    });
  try {
    await expect(f.environment.open('unavailable-first-directory')).rejects.toThrow(
      'unrelated_directory_failure',
    );
    const child = await read();
    expect(child.messages).toEqual(f.rows);
    expect(child.item.childRun?.id).toBe('original-child-run');
    expect(child.upperSeq).toBe('2');
    await expect(read('other-root')).rejects.toMatchObject({
      code: 'background_observation_changed',
    });
    await expect(read('root', 2)).rejects.toMatchObject({
      code: 'background_observation_changed',
    });
    await expect(read('root', 1, 'other-child')).rejects.toMatchObject({
      code: 'background_child_unavailable',
    });
    expect(f.calls.filter((call) => call === 'GET child-view child')).toHaveLength(2);
    expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
  } finally {
    f.environment.release();
    f.main.release();
  }
});

for (const boundary of ['failed', 'closed', 'new-scope'] as const) {
  test(`prior child readonly candidate is revoked when pending directory is ${boundary}`, async () => {
    const f = pendingChildDirectoryFixture();
    const { original, pending } = await f.start();
    try {
      if (boundary === 'failed') f.reject();
      else {
        if (boundary === 'closed') f.environment.close('pending-directory');
        if (boundary === 'new-scope') f.selected.viewSelection++;
        f.release();
      }
      const result = await pending;
      if (boundary === 'failed') expect(result).toBeInstanceOf(Error);
      await expect(f.oldChild(original.observationId)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
      await expect(
        f.environment.stop(original.observationId, f.item.execution.id, 'stale-stop'),
      ).rejects.toMatchObject({ code: 'background_observation_changed' });
      expect(f.calls.some((call) => call.startsWith('PREPARE') || call.startsWith('POST'))).toBe(
        false,
      );
    } finally {
      f.release();
      await pending;
      f.environment.release();
      f.main.release();
    }
  });
}

for (const handoff of ['published', 'closed'] as const) {
  test(`exact child readonly survives completed directory ${handoff} before renderer commits its new observation`, async () => {
    const f = pendingChildDirectoryFixture();
    const { original, pending } = await f.start();
    try {
      f.release();
      const replacement = (await pending) as Awaited<ReturnType<typeof f.environment.open>>;
      expect(replacement.complete).toBe(true);
      expect(replacement.observationId).not.toBe(original.observationId);
      if (handoff === 'closed') f.environment.close(replacement.readId);
      const before = f.calls.filter((call) => call === `GET exact ${f.item.execution.id}`).length;
      const child = await f.oldChild(original.observationId);
      expect(child.messages).toEqual(f.rows);
      expect(child.upperSeq).toBe('2');
      expect(child.item.execution.id).toBe(f.item.execution.id);
      expect(child.item.childRun!.id).toBe('original-child-run');
      expect(f.calls.filter((call) => call === `GET exact ${f.item.execution.id}`)).toHaveLength(
        before + 2,
      );
      await expect(
        f.environment.stop(original.observationId, f.item.execution.id, 'handoff-stop'),
      ).rejects.toMatchObject({ code: 'background_observation_changed' });
      await expect(
        f.environment.outputOpen({
          observationId: original.observationId,
          executionId: f.item.execution.id,
          readId: 'handoff-output',
        }),
      ).rejects.toMatchObject({ code: 'background_observation_changed' });
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
      f.environment.close(replacement.readId);
      const next = await f.environment.open('next-directory');
      f.environment.close(next.readId);
      await expect(f.oldChild(original.observationId)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
      expect((await f.oldChild(replacement.observationId)).messages).toEqual(f.rows);
      f.environment.release();
      await expect(f.oldChild(replacement.observationId)).rejects.toMatchObject({
        code: 'background_observation_changed',
      });
    } finally {
      f.release();
      await pending;
      f.environment.release();
      f.main.release();
    }
  });
}

for (const boundary of ['identity', 'scope'] as const) {
  test(`completed previous child observation cannot bypass fresh ${boundary}`, async () => {
    const f = pendingChildDirectoryFixture();
    const { original, pending } = await f.start();
    try {
      f.release();
      const replacement = (await pending) as Awaited<ReturnType<typeof f.environment.open>>;
      f.environment.close(replacement.readId);
      if (boundary === 'scope') f.selected.viewSelection++;
      else
        f.port.listBackgroundExecutions = async () =>
          ({
            items: [
              { ...f.item, execution: { ...f.item.execution, childSessionId: 'different-child' } },
            ],
          }) as never;
      await expect(f.oldChild(original.observationId)).rejects.toMatchObject({
        code:
          boundary === 'identity'
            ? 'background_identity_mismatch'
            : 'background_observation_changed',
      });
      expect(f.calls.some((call) => call.startsWith('GET child-messages'))).toBe(false);
      expect(f.calls.some((call) => call.startsWith('PREPARE') || call.startsWith('POST'))).toBe(
        false,
      );
    } finally {
      f.release();
      await pending;
      f.environment.release();
      f.main.release();
    }
  });
}

for (const corruption of ['none', 'foreign run', 'foreign tool'] as const) {
  test(`environment child presentation reuses exact historical Run and tool facts with ${corruption}`, async () => {
    const item = backgroundItem(1, true),
      f = fixture([item]);
    const oldRun = {
      ...item.childRun!,
      id: 'old-child-run',
      status: 'completed' as const,
      isActive: false,
      finishedAt: 2,
    };
    const currentRun = { ...item.childRun!, carrierExecutionId: item.execution.id };
    const askContent = JSON.stringify({ answer: 'Use blue', answers: { q1: 'blue' } });
    const rows: Message[] = [
      {
        id: 'old-request',
        seq: '1',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'list-call', name: 'files.list', arguments: '{}' }],
      },
      {
        id: 'old-result',
        seq: '2',
        role: 'tool',
        content: 'listed original directory',
        toolCallId: 'list-call',
        sourceIds: ['list-execution'],
      },
      {
        id: 'question-request',
        seq: '3',
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'ask-call',
            name: 'ask_user',
            arguments: JSON.stringify({ questions: [{ question: 'Which color?' }] }),
          },
        ],
      },
      {
        id: 'question-result',
        seq: '4',
        role: 'tool',
        content: askContent,
        toolCallId: 'ask-call',
        sourceIds: ['ask-execution'],
      },
    ].map((row, index) => ({
      ...row,
      sessionId: 'child',
      runId: index < 2 ? oldRun.id : currentRun.id,
      status: 'complete',
    })) as Message[];
    const tool = (id: string, runId: string, definitionId: string, content: string): Execution =>
      ({
        ...item.execution,
        id,
        sessionId: 'child',
        runId,
        kind: 'tool',
        definitionId,
        definitionVersion: '1',
        status: 'succeeded',
        resultRevision: '7',
        result: { outcome: 'succeeded', content },
      }) as Execution;
    // Retired IDs remain original historical facts, without current tool semantics.
    const listExecution = tool('list-execution', oldRun.id, 'files.list', rows[1]!.content),
      askExecution = tool('ask-execution', currentRun.id, 'ask_user', askContent);
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: { ...item.childSession!, nextSeq: '4' },
        runs: [currentRun],
        executions: [askExecution],
      }) as never;
    f.port.listMessages = async (_id, options) =>
      structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) => {
      const execution =
        id === listExecution.id ? listExecution : id === askExecution.id ? askExecution : undefined;
      if (!execution) return getExecution(id, options);
      f.calls.push(`GET execution ${id}`);
      return structuredClone(
        corruption === 'foreign tool' && id === listExecution.id
          ? { ...execution, sessionId: 'another-child' }
          : execution,
      );
    };
    const getRun = f.port.getRun;
    f.port.getRun = async (id, options) => {
      if (id !== oldRun.id) return getRun(id, options);
      f.calls.push(`GET run ${id}`);
      return structuredClone(
        corruption === 'foreign run' ? { ...oldRun, sessionId: 'another-child' } : oldRun,
      );
    };
    try {
      const page = await f.environment.open('presentation-directory');
      f.environment.close(page.readId);
      const reading = readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: page.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      });
      if (corruption !== 'none') {
        await expect(reading).rejects.toMatchObject({
          code:
            corruption === 'foreign run'
              ? 'background_child_history_mismatch'
              : 'tool_message_identity_mismatch',
        });
      } else {
        const body = await reading;
        expect(body.session.id).toBe('child');
        expect(body.session.rootSessionId).toBe('root');
        expect(body.item.execution.id).toBe(item.execution.id);
        expect(body.presentation!.runs.map((run) => run.id).sort()).toEqual(
          [oldRun.id, currentRun.id].sort(),
        );
        expect(body.presentation!.runs.find((run) => run.id === oldRun.id)!.status).toBe(
          'completed',
        );
        expect(body.presentation!.runs.find((run) => run.id === currentRun.id)!.status).toBe(
          'running',
        );
        expect(body.presentation!.tools).toMatchObject([
          {
            messageId: 'old-result',
            executionId: listExecution.id,
            definitionId: 'files.list',
            definitionVersion: '1',
            status: 'succeeded',
            resultRevision: '7',
          },
          {
            messageId: 'question-result',
            executionId: askExecution.id,
            definitionId: 'ask_user',
            ask: {
              questions: [{ id: 'q1', question: 'Which color?' }],
              summary: 'Use blue',
              answers: { q1: 'blue' },
            },
          },
        ]);
        expect(body.presentation!.tools[0]).not.toHaveProperty('target');
        expect(body.presentation!.executions).toHaveLength(1);
        expect(body.presentation!.executions[0]!.id).toBe(askExecution.id);
        expect(body.presentation!.executions[0]).not.toHaveProperty('result');
        expect(body.presentation!.executions[0]).not.toHaveProperty('childSessionId');
        const refreshedDirectory = await f.environment.open('presentation-refresh');
        f.environment.close(refreshedDirectory.readId);
        const refreshed = await readNativeBackgroundChild({
          bridge: f.bridge,
          generation: 1,
          storeId: 'store',
          observationId: refreshedDirectory.observationId,
          item,
          signal: new AbortController().signal,
          isCurrent: () => true,
          environment: { rootSessionId: 'root', viewSelection: 1 },
          incremental: true,
          previous: body,
        });
        expect(refreshed.messages).toEqual(body.messages);
        expect(refreshed.presentation!.tools).toEqual(body.presentation!.tools);
        expect(refreshed.presentation!.runs.map((run) => run.id).sort()).toEqual(
          [oldRun.id, currentRun.id].sort(),
        );
      }
      expect(f.calls.filter((call) => call === `GET run ${oldRun.id}`)).toHaveLength(1);
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.environment.release();
      f.main.release();
    }
  });
}

for (const scenario of [
  'run unavailable',
  'tool unavailable',
  'active Run retires',
  'incomplete Tool',
] as const) {
  test(`child presentation preserves readable history and recalibrates ${scenario}`, async () => {
    const item = backgroundItem(1, true),
      f = fixture([item]);
    let first = true;
    const run = {
      ...item.childRun!,
      status: scenario === 'active Run retires' ? 'running' : 'completed',
      isActive: scenario === 'active Run retires',
      finishedAt: scenario === 'active Run retires' ? null : 2,
    };
    const rows: Message[] = [
      { id: 'user', role: 'user', content: 'Read the original child file' },
      {
        id: 'request',
        role: 'assistant',
        content: 'Original request',
        toolCalls: [
          { id: 'read-call', name: 'files.read', arguments: '{"path":"original-child.txt"}' },
        ],
      },
      {
        id: 'receipt',
        role: 'tool',
        content: 'Original file result',
        sourceIds: ['read-execution'],
        toolCallId: 'read-call',
      },
    ].map((row, index) => ({
      ...row,
      sessionId: 'child',
      runId: run.id,
      seq: String(index + 1),
      status: scenario === 'incomplete Tool' && index === 2 ? 'incomplete' : 'complete',
    })) as Message[];
    const execution = {
      ...item.execution,
      id: 'read-execution',
      sessionId: 'child',
      runId: run.id,
      kind: 'tool',
      definitionId: 'files.read',
      definitionVersion: '3',
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content: rows[2]!.content },
    } as Execution;
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: { ...item.childSession!, nextSeq: '3' },
        runs: scenario === 'active Run retires' && first ? [structuredClone(run)] : [],
        executions: [],
        compressionProgress:
          scenario === 'active Run retires'
            ? { runId: run.id, originStoreId: 'store', phase: 'summarizing' }
            : undefined,
      }) as never;
    const cursors: string[] = [];
    f.port.listMessages = async (_id, options) => {
      cursors.push(options!.afterSeq!);
      return structuredClone(rows.filter((row) => BigInt(row.seq) > BigInt(options!.afterSeq!)));
    };
    f.port.getRun = async (id) => {
      f.calls.push(`GET run ${id}`);
      if (first && scenario === 'run unavailable') throw Error('temporary_run_read_failure');
      expect(id).toBe(run.id);
      return structuredClone(run) as never;
    };
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) => {
      if (id !== execution.id) return getExecution(id, options);
      f.calls.push(`GET execution ${id}`);
      if (first && scenario === 'tool unavailable') throw Error('temporary_execution_read_failure');
      return structuredClone(execution);
    };
    const read = async (previous?: Awaited<ReturnType<typeof readNativeBackgroundChild>>) => {
      const directory = await f.environment.open(crypto.randomUUID());
      f.environment.close(directory.readId);
      return readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: directory.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
        incremental: !!previous,
        previous,
      });
    };
    try {
      const initial = await read();
      expect(initial.messages.map((message) => message.content)).toEqual(
        rows.map((message) => message.content),
      );
      if (scenario.endsWith('unavailable')) {
        expect(initial.presentation!.unavailable).toBe(true);
        expect(initial.presentation!.tools).toEqual([]);
      } else if (scenario === 'active Run retires') {
        expect(initial.presentation!.runs[0]).toMatchObject({
          id: run.id,
          isActive: true,
          status: 'running',
        });
        expect(initial.presentation!.compressionProgress).toMatchObject({
          runId: run.id,
          phase: 'summarizing',
        });
      } else {
        expect(initial.messages[2]!.status).toBe('incomplete');
        expect(initial.presentation!.tools).toEqual([]);
      }
      first = false;
      run.status = 'completed';
      run.isActive = false;
      run.finishedAt = 2;
      rows[2]!.status = 'complete';
      const recovered = await read(initial);
      expect(recovered.messages).toEqual(rows);
      expect(recovered.presentation!.unavailable).toBeUndefined();
      expect(recovered.presentation!.compressionProgress).toBeUndefined();
      expect(recovered.presentation!.runs).toMatchObject([
        { id: run.id, status: 'completed', isActive: false },
      ]);
      expect(recovered.presentation!.tools).toMatchObject([
        {
          messageId: 'receipt',
          executionId: execution.id,
          status: 'succeeded',
          target: 'original-child.txt',
        },
      ]);
      // Failed metadata forces a full read. Active Runs and unresolved requests remain in the tail.
      expect(cursors).toEqual(['0', scenario === 'incomplete Tool' ? '1' : '0']);
      expect(f.calls.filter((call) => call === `GET run ${run.id}`).length).toBeGreaterThan(0);
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.environment.release();
      f.main.release();
    }
  });
}

for (const inView of [true, false]) {
  test(`child Task acknowledgments use the exact ${inView ? 'View' : 'historical'} Run without changing the original receipt`, async () => {
    const item = backgroundItem(1, true);
    const f = fixture([item]);
    const content = '{"accepted":true,"delivery":"queued"}';
    const run = {
      ...item.childRun!,
      configuration: { tools: [{ id: 'task.message', version: '1', extensionId: 'builtin.task' }] },
    };
    const rows: Message[] = [
      { id: 'mail-model', role: 'assistant', content },
      {
        id: 'mail-receipt',
        role: 'tool',
        content,
        sourceIds: ['mail-tool'],
        toolCallId: 'mail-call',
      },
    ].map((row, index) => ({
      ...row,
      sessionId: 'child',
      runId: run.id,
      seq: String(index + 1),
      status: 'complete',
    })) as Message[];
    const execution = {
      ...item.execution,
      id: 'mail-tool',
      kind: 'tool',
      sessionId: 'child',
      runId: run.id,
      definitionId: 'task.message',
      toolCallId: 'mail-call',
      status: 'succeeded',
      resultRevision: '1',
      result: { outcome: 'succeeded', content, details: { accepted: true, delivery: 'queued' } },
    } as Execution;
    f.port.getView = async () =>
      ({
        storeId: 'store',
        session: { ...item.childSession!, nextSeq: '2' },
        runs: inView ? [run] : [],
        executions: [],
      }) as never;
    f.port.listMessages = async () => structuredClone(rows);
    let runReads = 0;
    const getRun = f.port.getRun;
    f.port.getRun = async (id, options) => {
      if (id !== run.id) return getRun(id, options);
      runReads++;
      return structuredClone(run) as never;
    };
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) =>
      id === execution.id ? structuredClone(execution) : getExecution(id, options);
    try {
      const page = await f.environment.open(crypto.randomUUID());
      f.environment.close(page.readId);
      const body = await readNativeBackgroundChild({
        bridge: f.bridge,
        generation: 1,
        storeId: 'store',
        observationId: page.observationId,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      });
      expect(body.messages).toEqual(rows);
      expect(body.presentation!.tools).toMatchObject([
        { messageId: 'mail-receipt', executionId: 'mail-tool', agentMessageAccepted: true },
      ]);
      expect(runReads).toBe(inView ? 0 : 1);
      expect(f.calls.every((call) => call.startsWith('GET'))).toBe(true);
    } finally {
      f.main.release();
      f.environment.release();
    }
  });
}

test('exact child snapshots collect live Shell command fragments within the added budget without directory or control payloads', async () => {
  const item = backgroundItem(1, true);
  const f = fixture([item]);
  const command = `printf '%s' '${'雪🙂"\\\n'.repeat(16000)}'\n# ORIGINAL_COMMAND_TAIL`;
  const executions = Array.from({ length: 3 }, (_, index) => ({
    ...item.execution,
    id: `live-shell-${index}`,
    kind: 'tool',
    sessionId: 'child',
    runId: item.childRun!.id,
    definitionId: 'shell.execute',
    toolCallId: `live-call-${index}`,
    toolInput: { command, key: `shell-${index}` },
    result: null,
  })) as Execution[];
  executions.push(
    { ...executions[0]!, id: 'future', definitionVersion: '2' },
    { ...executions[0]!, id: 'foreign', sessionId: 'other-child' },
    { ...executions[0]!, id: 'legacy-no-call', toolCallId: undefined },
  );
  const model: Execution = {
    ...executions[0]!,
    id: 'child-model',
    kind: 'model',
    definitionId: 'model',
    parentExecutionId: null,
    toolInput: undefined,
  };
  executions.push(model, { ...model, id: 'approval-model', parentExecutionId: 'live-shell-0' });
  const job: Execution = {
    ...model,
    id: 'job-live',
    kind: 'job',
    runId: null,
    parentExecutionId: 'live-shell-0',
    definitionId: 'shell.command',
    status: 'running',
  };
  const launch = {
    executionId: 'live-shell-0',
    jobExecutionId: job.id,
    sessionId: job.sessionId,
    originStoreId: job.originStoreId,
    runId: model.runId,
  };
  const dispatching = { ...job, status: 'dispatching' as const };
  expect(nativeShellJobProgress([dispatching], launch)).toEqual({ jobStatus: 'dispatching' });
  expect(nativeShellJobProgress([dispatching, job], launch)).toEqual({ jobStatus: 'running' });
  expect(
    nativeShellJobProgress([{ ...dispatching, parentExecutionId: 'other' }], launch),
  ).toBeUndefined();
  expect(
    nativeShellJobProgress(
      [{ ...dispatching, authorization: { ...job.authorization!, dispatched: false } }],
      launch,
    ),
  ).toBeUndefined();
  executions.push(
    job,
    { ...job, id: 'unrelated-job', parentExecutionId: 'foreign' },
    { ...job, id: 'other-job', sessionId: 'other-child' },
  );
  const rows: Message[] = [];
  f.port.getView = async () =>
    ({
      storeId: 'store',
      session: { ...item.childSession!, nextSeq: rows.at(-1)?.seq ?? '0' },
      runs: [item.childRun!],
      executions,
    }) as never;
  f.port.listMessages = async () => structuredClone(rows);
  const chunks: { offset: number; limit: number }[] = [];
  const bridge: NativeBridge = {
    watch: f.bridge.watch,
    async request(input) {
      if (input.method === 'background.child.read') chunks.push(input);
      return f.bridge.request(input);
    },
  };
  try {
    const page = await f.environment.open('live-shell-directory');
    expect(page.entries).toEqual([item]);
    f.environment.close(page.readId);
    const body = await readNativeBackgroundChild({
      bridge,
      generation: 1,
      storeId: 'store',
      observationId: page.observationId,
      item,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(body.presentation!.liveTools).toHaveLength(3);
    expect(body.presentation!.executions.filter((e) => e.kind === 'job')).toMatchObject([
      { id: 'job-live', status: 'running', runId: null },
    ]);
    expect(body.presentation!.executions.filter((entry) => entry.kind === 'model')).toMatchObject([
      {
        id: model.id,
        sessionId: 'child',
        runId: model.runId,
        status: 'running',
        parentExecutionId: null,
      },
    ]);
    const [first, second, preview] = body.presentation!.liveTools!;
    expect(first!.shellInput).toEqual({
      operation: 'execute',
      shellId: 'shell-0',
      command,
      commandOffset: 0,
      commandNextOffset: null,
    });
    expect(second!.shellInput!.command).toBe(command);
    expect(first!.inputSource).toEqual({
      storeId: 'store',
      sessionId: 'child',
      runId: item.childRun!.id,
      toolCallId: 'live-call-0',
    });
    expect(preview!.target).toEndWith('…');
    expect(preview!.shellInput).toEqual({ operation: 'execute', shellId: 'shell-2' });
    expect(preview!.shellInput).not.toHaveProperty('command');
    expect(
      Buffer.byteLength(JSON.stringify(first!.shellInput!.command)) +
        Buffer.byteLength(JSON.stringify(second!.shellInput!.command)),
    ).toBeLessThanOrEqual(524288);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.limit === 65536)).toBe(true);
    expect(chunks.map((chunk) => chunk.offset)).toEqual(chunks.map((_, index) => index * 65536));
    expect(body.presentation!.executions.every((entry) => !('toolInput' in entry))).toBe(true);
    expect(
      body.control!.executions.every((entry) => !('toolInput' in entry) && !('command' in entry)),
    ).toBe(true);
    expect(f.calls.some((call) => call.startsWith('POST') || call.startsWith('PREPARE'))).toBe(
      false,
    );
    const receipt: Message = {
      id: 'saved-live-receipt',
      sessionId: 'child',
      runId: item.childRun!.id,
      seq: '1',
      role: 'tool',
      status: 'complete',
      content: 'saved Shell output',
      sourceIds: ['live-shell-0'],
      toolCallId: 'live-call-0',
    };
    const saved = {
      ...executions[0]!,
      status: 'succeeded' as const,
      resultRevision: '1',
      result: { outcome: 'succeeded' as const, content: receipt.content },
    };
    executions.splice(0, executions.length, saved);
    rows.push(receipt);
    const getExecution = f.port.getExecution;
    f.port.getExecution = async (id, options) =>
      id === saved.id ? structuredClone(saved) : getExecution(id, options);
    const updated = await readNativeBackgroundChild({
      bridge,
      generation: 1,
      storeId: 'store',
      observationId: page.observationId,
      item,
      previous: body,
      incremental: true,
      signal: new AbortController().signal,
      isCurrent: () => true,
      environment: { rootSessionId: 'root', viewSelection: 1 },
    });
    expect(updated.presentation!.liveTools).toEqual([]);
    expect(updated.presentation!.tools[0]!.shellInput).toEqual({
      operation: 'execute',
      shellId: 'shell-0',
      command,
      commandOffset: 0,
      commandNextOffset: null,
    });
    expect(updated.messages.map((entry) => entry.id)).toEqual([receipt.id]);
    expect(body.presentation!.liveTools).toHaveLength(3);
  } finally {
    f.main.release();
    f.environment.release();
  }
});

for (const corruption of ['foreign', 'future', 'budget', 'partial', 'authority'] as const) {
  test(`child live Shell facts reject ${corruption} input without relaxing the verified child binding`, async () => {
    const item = backgroundItem(1, true);
    const execution = {
      ...item.execution,
      id: 'live-shell',
      kind: 'tool',
      sessionId: 'child',
      runId: item.childRun!.id,
      definitionId: 'shell.execute',
    };
    const fact = {
      messageId: 'native-execution:live-shell',
      executionId: execution.id,
      definitionId: 'shell.execute',
      definitionVersion: '1',
      status: execution.status,
      resultRevision: execution.resultRevision,
      inputSource: {
        storeId: 'store',
        sessionId: corruption === 'foreign' ? 'other-child' : 'child',
        runId: item.childRun!.id,
        toolCallId: 'original-call',
      },
      shellInput: {
        operation: 'execute',
        command: corruption === 'budget' ? '雪'.repeat(180000) : 'pwd',
        commandOffset: 0,
        commandNextOffset: corruption === 'partial' ? 3 : null,
      },
      ...(corruption === 'authority' ? { shellResultVerified: true } : {}),
    };
    if (corruption === 'future') fact.definitionVersion = '2';
    const bytes = Buffer.from(
      JSON.stringify({
        item,
        session: item.childSession!,
        upperSeq: '0',
        messages: [],
        modelOutputs: [],
        presentation: {
          runs: [item.childRun!],
          tools: [],
          executions: [execution],
          liveTools: [fact],
        },
      }),
    );
    const closed: string[] = [];
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(input) {
        if (input.method === 'background.child.open')
          return {
            kind: 'background.child.opened',
            viewGeneration: 1,
            rootSessionId: 'root',
            viewSelection: 1,
            storeId: 'store',
            observationId: 1,
            readId: input.readId,
            executionId: item.execution.id,
            childSessionId: 'child',
            childRunId: item.childRun!.id,
            wireBytes: String(bytes.length),
            wireHash: createHash('sha256').update(bytes).digest('hex'),
          };
        if (input.method === 'background.child.read') {
          const chunk = bytes.subarray(input.offset, input.offset + input.limit);
          return {
            kind: 'background.child.chunk',
            readId: input.readId,
            offset: input.offset,
            nextOffset: input.offset + chunk.length,
            eof: input.offset + chunk.length === bytes.length,
            data: chunk.toString('base64'),
          };
        }
        if (input.method === 'background.child.close') closed.push(input.readId);
        return null;
      },
    };
    await expect(
      readNativeBackgroundChild({
        bridge,
        generation: 1,
        storeId: 'store',
        observationId: 1,
        item,
        signal: new AbortController().signal,
        isCurrent: () => true,
        environment: { rootSessionId: 'root', viewSelection: 1 },
      }),
    ).rejects.toMatchObject({ code: 'background_child_history_mismatch' });
    expect(closed).toHaveLength(1);
  });
}
