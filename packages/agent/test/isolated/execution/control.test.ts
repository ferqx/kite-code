import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { defineExtension, type Permissions, type ToolDefinition } from '@kite-ai/agent/extensions';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { UnifiedExecution } from '../../../src/execution';
import { ExecutionResources } from '../../../src/execution/resources';
import { AgentError } from '../../../src/storage/types';

function barrier() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}
const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call: ModelEvent[] = [
  { type: 'tool_call', id: 'call-1', name: 'fixture.effect', arguments: '{}' },
  { ...finish, reason: 'tool_calls' },
];

async function setup(tool: ToolDefinition, permissions: Permissions, responses: ModelEvent[][]) {
  const root = mkdtempSync(join(tmpdir(), 'kite-execution-control-'));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'disposable' });
  const model = createFixedModel(responses);
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    permissions,
    extensions: [
      defineExtension({ id: 'fixture.effects', version: '1', apiMajor: 1, tools: [tool] }),
    ],
  });
  const { storeId: expectedStoreId } = await store.getMetadata();
  await runtime.createWorkspace({
    id: 'workspace',
    rootUri: pathToFileURL(root).href,
    name: 'Disposable',
    expectedStoreId,
  });
  await runtime.createSession({
    commandId: 'create',
    sessionId: 'session',
    workspaceId: 'workspace',
    title: 'Controls',
    subjectId: 'owner',
    expectedStoreId,
  });
  const submit = (commandId: string, content = commandId) =>
    runtime.submitCommand({
      commandId,
      sessionId: 'session',
      subjectId: 'owner',
      expectedStoreId,
      request: { kind: 'run.start', content },
    });
  const cancel = (
    commandId: string,
    targetCommandId = 'original',
    subjectId = 'owner',
    storeId = expectedStoreId,
  ) =>
    runtime.cancelCommand({
      commandId,
      targetCommandId,
      sessionId: 'session',
      subjectId,
      expectedStoreId: storeId,
    });
  return {
    root,
    store,
    model,
    runtime,
    submit,
    cancel,
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const toolBase = {
  id: 'fixture.effect',
  version: '1',
  description: 'Harmless effect control fixture',
  inputSchema: { type: 'object', additionalProperties: false },
} as const;

test('a tool that performs an effect then throws retains outcome_unknown through explanation without replay', async () => {
  const effects = mkdtempSync(join(tmpdir(), 'kite-external-effects-'));
  const ledger = join(effects, 'ledger');
  const data = await setup(
    {
      ...toolBase,
      async execute() {
        appendFileSync(ledger, 'effect\n');
        throw new Error('Lost result after effect');
      },
    },
    {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    [call, [finish]],
  );
  try {
    await data.submit('original');
    await data.runtime.waitForCommand('original');
    const view = await data.runtime.getView('session');
    const tool = view.executions.find((execution) => execution.kind === 'tool')!;
    expect(readFileSync(ledger, 'utf8')).toBe('effect\n');
    expect(tool.status).toBe('outcome_unknown');
    expect(tool.result).toMatchObject({ outcome: 'outcome_unknown' });
    expect(view.runs[0]!.status).toBe('completed');
    expect(view.runs[0]!.isActive).toBe(false);
    expect(data.model.requests).toHaveLength(2);
    const received = data.model.requests[1]!.messages.find((message) => message.role === 'tool');
    expect(received?.content).toContain('unknown');
    expect(received?.toolCallId).toBe(tool.callId);
    await data.submit('original');
    await data.runtime.waitForCommand('original');
    expect(readFileSync(ledger, 'utf8')).toBe('effect\n');
  } finally {
    await data.close();
    rmSync(effects, { recursive: true, force: true });
  }
}, 10_000);

for (const failure of [
  'store-cancellation',
  'store-identity',
  'authorization-same-code',
  'provider-same-code',
] as const)
  test(`Model ${failure} preserves the exact dispatch boundary without relying on abort notification`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-model-dispatch-control-'));
    const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'disposable' });
    const controller = new AbortController();
    let providerCalls = 0,
      dispatchCalls = 0,
      dispatchCommits = 0;
    try {
      const expectedStoreId = (await store.getMetadata()).storeId;
      const identity = { expectedStoreId, sessionId: 'session', subjectId: 'owner' };
      await store.createWorkspace({
        expectedStoreId,
        id: 'workspace',
        rootUri: pathToFileURL(root).href,
        name: 'Model dispatch control',
      });
      await store.createSession({
        ...identity,
        commandId: 'create',
        workspaceId: 'workspace',
        title: 'Model dispatch control',
      });
      await store.acceptCommand({
        ...identity,
        commandId: 'original',
        request: { kind: 'run.start', content: 'original model request' },
      });
      const owner = (await store.acquireSessionOwner('session', 'model-control'))!;
      const run = await store.startRun({
        expectedStoreId,
        owner,
        commandId: 'original',
        configuration: {},
      });
      const cancel = { ...identity, commandId: 'cancel-original', targetCommandId: 'original' };
      const markDispatching = store.markDispatching.bind(store);
      store.markDispatching = async (input) => {
        dispatchCalls++;
        expect(input.executionId).toBe('original-model');
        if (failure === 'store-cancellation') {
          const receipt = await store.cancelCommand(cancel);
          expect(receipt).toMatchObject({
            id: cancel.commandId,
            status: 'applied',
            originStoreId: expectedStoreId,
            subjectId: identity.subjectId,
            receipt: { targetCommandId: 'original', outcome: 'cancel_requested' },
          });
          expect(controller.signal.aborted).toBe(false);
        }
        const dispatched = await markDispatching(
          failure === 'store-identity' ? { ...input, expectedStoreId: 'foreign-store' } : input,
        );
        dispatchCommits++;
        return dispatched;
      };
      const execution = new UnifiedExecution({
        store,
        permissions: {
          async authorize() {
            if (failure === 'authorization-same-code')
              throw new AgentError('cancelled_before_dispatch');
            return { allowed: true, revision: 'original-policy' };
          },
        },
        resources: new ExecutionResources(),
      });
      const result = execution.model(
        { run, owner, workspaceId: 'workspace', signal: controller.signal },
        {
          async *stream() {
            providerCalls++;
            yield { type: 'text_delta', text: 'Original provider partial' };
            throw new AgentError('cancelled_before_dispatch');
          },
        },
        { requestId: 'original-model', modelId: 'fixed', messages: [], tools: [] },
        'original-step',
      );
      const error = await result.catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        code:
          failure === 'store-identity' ? 'store_identity_mismatch' : 'cancelled_before_dispatch',
      });
      expect(controller.signal.aborted).toBe(false);
      expect(providerCalls).toBe(failure === 'provider-same-code' ? 1 : 0);
      expect(dispatchCalls).toBe(failure === 'authorization-same-code' ? 0 : 1);
      const saved = (await store.getExecution('original-model'))!;
      expect(saved).toMatchObject({
        id: 'original-model',
        sessionId: identity.sessionId,
        runId: run.id,
        originStoreId: expectedStoreId,
        originCommandId: 'original',
        status: failure === 'store-cancellation' ? 'cancelled' : 'failed',
        result: {
          code:
            failure === 'store-identity' ? 'store_identity_mismatch' : 'cancelled_before_dispatch',
          incomplete: true,
          content: failure === 'provider-same-code' ? 'Original provider partial' : '',
        },
      });
      expect(dispatchCommits).toBe(failure === 'provider-same-code' ? 1 : 0);
      expect((await store.listExecutions(identity.sessionId)).map((value) => value.id)).toEqual([
        'original-model',
      ]);
      if (failure === 'store-cancellation') {
        expect((await store.getCommand('original'))!.cancelRequestedAt).not.toBeNull();
        const receipt = (await store.getCommand(cancel.commandId))!;
        const before = await store.getView(identity.sessionId);
        controller.abort(new AgentError('cancel_requested'));
        expect(await store.cancelCommand(cancel)).toEqual(receipt);
        expect(await store.getView(identity.sessionId)).toEqual(before);
        expect(await store.getExecution(saved.id)).toEqual(saved);
        expect(providerCalls).toBe(0);
        expect(dispatchCalls).toBe(1);
      }
    } finally {
      controller.abort();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 10_000);

test('intruder or wrong Store cancellation writes no receipt and cannot abort the original live tool', async () => {
  const entered = barrier();
  const proceed = barrier();
  let signal: AbortSignal | undefined;
  let toolCalls = 0;
  const data = await setup(
    {
      ...toolBase,
      async execute(_input, context) {
        signal = context.signal;
        toolCalls++;
        entered.release();
        await proceed.waiting;
        return { outcome: 'succeeded', content: 'done' };
      },
    },
    {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    [call, [finish]],
  );
  try {
    await data.submit('original');
    await entered.waiting;
    const before = await data.runtime.getView('session');
    const intruder = await data.cancel('intruder-cancel', 'original', 'intruder').then(
      () => null,
      (error: unknown) => error,
    );
    expect(intruder).toMatchObject({ code: 'permission_denied' });
    const wrongStore = await data
      .cancel('wrong-store-cancel', 'original', 'owner', 'wrong-store')
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(wrongStore).toMatchObject({ code: 'store_identity_mismatch' });
    expect(signal!.aborted).toBe(false);
    expect(await data.runtime.getCommand('intruder-cancel')).toBeNull();
    expect(await data.runtime.getCommand('wrong-store-cancel')).toBeNull();
    expect((await data.runtime.getView('session')).snapshotCursor).toBe(before.snapshotCursor);
    proceed.release();
    await data.runtime.waitForCommand('original');
    expect((await data.runtime.getView('session')).runs[0]!.status).toBe('completed');
    expect(toolCalls).toBe(1);
  } finally {
    proceed.release();
    await data.close();
  }
}, 10_000);

test('cancel commits during tool authorization before dispatch, then old cancel retry leaves a new Run alive', async () => {
  const effects = mkdtempSync(join(tmpdir(), 'kite-cancel-effects-'));
  const ledger = join(effects, 'ledger');
  const toolAuthorization = barrier();
  const authorizeTool = barrier();
  const secondModel = barrier();
  const authorizeSecondModel = barrier();
  const authorizedModels = new Set<string>();
  let secondSignal: AbortSignal | undefined;
  let calls = 0;
  const data = await setup(
    {
      ...toolBase,
      async execute() {
        calls++;
        appendFileSync(ledger, 'effect\n');
        return { outcome: 'succeeded', content: 'unexpected' };
      },
    },
    {
      async authorize(request) {
        if (request.definitionId === 'fixture.effect') {
          toolAuthorization.release();
          await authorizeTool.waiting;
        }
        if (request.definitionId === 'fixed' && !authorizedModels.has(request.executionId)) {
          authorizedModels.add(request.executionId);
          if (authorizedModels.size === 2) {
            secondSignal = request.signal;
            secondModel.release();
            await authorizeSecondModel.waiting;
          }
        }
        return { allowed: true, revision: '1' };
      },
    },
    [call, [finish]],
  );
  try {
    await data.submit('original');
    await toolAuthorization.waiting;
    const receipt = await data.cancel('cancel-original');
    expect(receipt.status).toBe('applied');
    authorizeTool.release();
    await data.runtime.waitForCommand('original');
    expect(calls).toBe(0);
    const original = (await data.runtime.getView('session')).runs[0]!;
    expect(original.status).toBe('cancelled');
    await data.submit('later', 'New task: later');
    await secondModel.waiting;
    expect(await data.cancel('cancel-original')).toEqual(receipt);
    expect(secondSignal!.aborted).toBe(false);
    authorizeSecondModel.release();
    const later = await data.runtime.waitForCommand('later');
    const laterReceipt = later.receipt as { runId: string };
    expect(later.id).toBe('later');
    expect(later.status).toBe('applied');
    expect(laterReceipt.runId).toBeString();
    expect(await data.runtime.getCommand('later')).toEqual(later);
    const view = await data.runtime.getView('session');
    expect(view.runs.find((run) => run.id === laterReceipt.runId)).toMatchObject({
      status: 'completed',
      originCommandId: later.id,
      rootWorkCommandId: 'later',
    });
    expect(view.runs.find((run) => run.originCommandId === 'original')!.status).toBe('cancelled');
    expect(calls).toBe(0);
    expect(existsSync(ledger)).toBe(false);
    expect(authorizedModels.size).toBe(2);
  } finally {
    authorizeTool.release();
    authorizeSecondModel.release();
    await data.close();
    rmSync(effects, { recursive: true, force: true });
  }
}, 10_000);

test('a Store-side execution cancellation retries a failed control read without another change event', async () => {
  const entered = barrier();
  const initiallyObserved = barrier();
  const aborted = barrier();
  const proceed = barrier();
  let executionId = '';
  let signal: AbortSignal | undefined;
  let starts = 0;
  let armed = false;
  let failures = 0;
  let readsAfterCancellation = 0;
  let cursorAtRetry: string | undefined;
  const data = await setup(
    {
      ...toolBase,
      async execute(_input, context) {
        starts++;
        executionId = context.executionId;
        signal = context.signal;
        context.signal.addEventListener(
          'abort',
          () => {
            aborted.release();
            proceed.release();
          },
          { once: true },
        );
        entered.release();
        await proceed.waiting;
        return {
          outcome: context.signal.aborted ? 'cancelled' : 'succeeded',
          content: 'No external effect was attempted.',
        };
      },
    },
    {
      async authorize() {
        return { allowed: true, revision: 'fixture' };
      },
    },
    [call, [finish]],
  );
  const getExecution = data.store.getExecution.bind(data.store);
  const readCancellationRequests = data.store.readCancellationRequests.bind(data.store);
  data.store.readCancellationRequests = async (input) => {
    if (executionId && input.executions.includes(executionId)) {
      if (!armed) initiallyObserved.release();
      else {
        readsAfterCancellation++;
        if (!failures) {
          failures++;
          throw new AgentError('storage_error');
        }
        // Capture before returning the flags: the Tool cannot yet react and
        // publish its terminal events, so this proves no later write woke retry.
        cursorAtRetry = (await data.store.getMetadata()).lastChangeCursor;
      }
    }
    return readCancellationRequests(input);
  };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('control_cancel_retry_missing')), 3000);
  });
  try {
    await data.submit('original');
    await Promise.race([entered.waiting, deadline]);
    await Promise.race([initiallyObserved.waiting, deadline]);
    expect(signal!.aborted).toBe(false);
    armed = true;
    const { storeId: expectedStoreId } = await data.store.getMetadata();
    // Direct Store write deliberately bypasses Runtime.cancelExecution and its
    // immediate local abort notification; only durable control observation works.
    const receipt = await data.store.cancelWork({
      expectedStoreId,
      commandId: 'store-stop',
      sessionId: 'session',
      subjectId: 'owner',
      kind: 'execution.cancel',
      executionId,
    });
    const stopCursor = (await data.store.getMetadata()).lastChangeCursor;
    expect(receipt.receipt).toMatchObject({ outcome: 'cancel_requested' });
    await Promise.race([aborted.waiting, deadline]);
    expect(failures).toBe(1);
    expect(readsAfterCancellation).toBeGreaterThanOrEqual(2);
    expect(cursorAtRetry).toBe(stopCursor);
    expect(signal!.reason).toMatchObject({ code: 'execution_cancel_requested' });
    await data.runtime.waitForCommand('original');
    expect(starts).toBe(1);
    expect(await getExecution(executionId)).toMatchObject({
      status: 'cancelled',
      result: { outcome: 'cancelled' },
    });
    expect((await getExecution(executionId))!.cancelRequestedAt).not.toBeNull();
    expect(data.model.requests).toHaveLength(2);
  } finally {
    if (timeout) clearTimeout(timeout);
    data.store.readCancellationRequests = readCancellationRequests;
    proceed.release();
    await data.close();
  }
}, 10_000);
