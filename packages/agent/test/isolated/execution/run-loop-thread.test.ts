import { expect, test } from 'bun:test';
import type { ModelResponse } from '../../../src/execution';
import { type LoopContext, outputLengthContinuation } from '../../../src/loop';
import { openAgentLoopThread } from '../../../src/run-loop-thread';
import { waitForFileCall } from '../../../src/runtime/file-call-order';
import { AgentError } from '../../../src/storage/types';

const response: ModelResponse = {
  content: 'Saved reply',
  reasoning: '',
  toolCalls: [],
  usage: null,
  executionId: 'model-execution',
  stepId: 'model-step',
  finishReason: 'stop',
};

function context(overrides: Partial<LoopContext> = {}): LoopContext {
  return {
    modelId: 'fixture-model',
    signal: new AbortController().signal,
    getMessages: async () => [],
    getTools: () => [],
    executeModel: async () => response,
    executeTool: async () => {
      throw Error('Unexpected tool dispatch');
    },
    ...overrides,
  };
}

test('a child loop completes while its parent awaits a host effect', async () => {
  const parent = openAgentLoopThread({ sessionId: 'parent', runId: 'parent-run' });
  const child = openAgentLoopThread({ sessionId: 'child', runId: 'child-run' });
  const parentReachedModel = Promise.withResolvers<void>();
  const releaseParent = Promise.withResolvers<ModelResponse>();
  let completedParent = false;
  const running = parent
    .run(
      context({
        executeModel: () => {
          parentReachedModel.resolve();
          return releaseParent.promise;
        },
      }),
    )
    .finally(() => {
      completedParent = true;
    });
  try {
    await parentReachedModel.promise;
    await child.run(context());
    expect(completedParent).toBe(false);
    releaseParent.resolve(response);
    await running;
  } finally {
    releaseParent.resolve(response);
    await Promise.allSettled([running]);
    await Promise.all([parent.close(), child.close()]);
  }
});

test('a lost Run Worker aborts its model effect and waits for effect settlement', async () => {
  const dispatch = Promise.withResolvers<Worker>();
  const entered = Promise.withResolvers<AbortSignal>();
  const cancelled = Promise.withResolvers<unknown>();
  const settle = Promise.withResolvers<ModelResponse>();
  const original = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, options) {
    if (message?.kind === 'run' && message.runId === 'lost-loop') dispatch.resolve(this);
    return original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
  };
  const runSignal = new AbortController().signal;
  const owner = openAgentLoopThread({ sessionId: 'parent', runId: 'lost-loop' });
  let finished = false;
  const run = owner
    .run(
      context({
        signal: runSignal,
        executeModel: (_request, _step, signal) => {
          signal.addEventListener('abort', () => cancelled.resolve(signal.reason), { once: true });
          entered.resolve(signal);
          return settle.promise;
        },
      }),
    )
    .finally(() => {
      finished = true;
    });
  void run.catch(() => {});
  try {
    await entered.promise;
    (await dispatch.promise).terminate();
    const fault = await Promise.race([cancelled.promise, Bun.sleep(1500).then(() => null)]);
    expect(fault).toMatchObject({ code: 'agent_loop_thread_closed' });
    expect(runSignal.aborted).toBe(false);
    expect(finished).toBe(false);
    settle.resolve(response);
    await expect(run).rejects.toBe(fault);
  } finally {
    Worker.prototype.postMessage = original;
    settle.resolve(response);
    await Promise.allSettled([run]);
    await owner.close();
  }
});

test('restored tool receipt and cancellation reach the original Run owner once', async () => {
  const worker = openAgentLoopThread({ sessionId: 'child', runId: 'child-run' });
  const controller = new AbortController();
  const stop = new AgentError('cancel_requested');
  const calls = [{ id: 'recovered-call', name: 'fixture.tool', arguments: '{}' }];
  const effects: string[] = [];
  const loop = context({
    signal: controller.signal,
    checkpoint: {
      kind: 'response',
      response: { ...response, toolCalls: calls },
      settledCalls: [
        {
          callId: calls[0]!.id,
          result: { outcome: 'succeeded', content: 'Saved result' },
          dispatched: true,
        },
      ],
    },
    beginToolBatch(input) {
      expect(input).toBe(calls);
      effects.push('begin');
      return {
        settled(id) {
          expect(id).toBe(calls[0]!.id);
          effects.push('settled');
          controller.abort(stop);
        },
        finish() {
          effects.push('finish');
        },
      };
    },
    restoreToolCall() {
      effects.push('restore');
    },
  });
  try {
    await expect(worker.run(loop)).rejects.toBe(stop);
    expect(loop.checkpoint).toBeUndefined();
    expect(effects).toEqual(['begin', 'restore', 'settled', 'finish']);
  } finally {
    await worker.close();
  }
});

test('a resumed Model and its length continuation use the original host request and current context', async () => {
  const worker = openAgentLoopThread({ sessionId: 'session', runId: 'run' });
  const messages = [{ role: 'user' as const, content: 'Current verified history' }];
  const saved = {
    modelId: 'saved-model',
    requestId: 'saved-request',
    messages: [{ role: 'user' as const, content: 'Original admitted input' }],
    tools: [],
  };
  const calls: string[] = [];
  const loop = context({
    checkpoint: { kind: 'model', stepId: 'saved-step', request: saved },
    async getMessages() {
      calls.push('history');
      return messages;
    },
    getTools() {
      calls.push('tools');
      return [];
    },
    async executeModel(request, stepId) {
      calls.push(stepId === 'saved-step' ? 'resume' : 'continuation');
      if (stepId === 'saved-step') {
        expect(request).toBe(saved);
        return { ...response, finishReason: 'length' };
      }
      expect(request.modelId).toBe('fixture-model');
      expect(request.messages[0]).toBe(messages[0]);
      expect(request.messages).toEqual([
        ...messages,
        outputLengthContinuation(response.executionId),
      ]);
      return response;
    },
  });
  try {
    await worker.run(loop);
    expect(calls).toEqual(['resume', 'history', 'tools', 'continuation']);
    expect(loop.checkpoint).toBeUndefined();
  } finally {
    await worker.close();
  }
});

test('a lost Worker retires a queued same-path call without abandoning the active effect', async () => {
  const dispatched = Promise.withResolvers<Worker>();
  const queued = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const original = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, options) {
    if (message?.kind === 'run' && message.runId === 'lost-files') dispatched.resolve(this);
    return original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
  };
  const owner = openAgentLoopThread({ sessionId: 'files', runId: 'lost-files' });
  let started = false;
  const calls = ['a', 'b'].map((id) => ({
    id,
    name: 'files.edit',
    arguments: '{"path":"file.txt"}',
  }));
  const run = owner.run(
    context({
      checkpoint: {
        kind: 'response',
        response: { ...response, toolCalls: calls },
        settledCalls: [],
      },
      beginToolBatch() {
        return {
          complete(id) {
            if (id === 'a') gate.resolve();
          },
          settled() {},
          finish() {},
        };
      },
      async executeTool(call, _step, _model, signal) {
        if (call.id === 'a') await settled.promise;
        else {
          queued.resolve();
          await waitForFileCall(gate.promise, signal);
          started = true;
        }
        return { result: { outcome: 'succeeded', content: 'ok' }, dispatched: true };
      },
    }),
  );
  const result = run.catch((error) => error);
  try {
    await queued.promise;
    (await dispatched.promise).terminate();
    await Bun.sleep(60);
    settled.resolve();
    expect(await Promise.race([result, Bun.sleep(1500).then(() => null)])).toMatchObject({
      code: 'agent_loop_thread_closed',
    });
    expect(started).toBe(false);
  } finally {
    Worker.prototype.postMessage = original;
    gate.resolve();
    settled.resolve();
    await result;
    await owner.close();
  }
});
