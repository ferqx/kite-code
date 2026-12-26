import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { ModelResponse } from '../../../src/execution';
import { type LoopContext, outputLengthContinuation } from '../../../src/loop';
import { createAgentLoopScheduler } from '../../../src/run-loop-scheduler';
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

test.each([
  'dedicated',
  'scheduled',
])('%s: restored tool receipt and cancellation reach the original Run owner once', async (mode) => {
  const scheduler = mode === 'scheduled' ? createAgentLoopScheduler() : undefined;
  const worker =
    scheduler?.open() ?? openAgentLoopThread({ sessionId: 'child', runId: 'child-run' });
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
    await scheduler?.close();
  }
});

test.each([
  'dedicated',
  'scheduled',
])('%s: a resumed Model and its length continuation use the original host request and current context', async (mode) => {
  const scheduler = mode === 'scheduled' ? createAgentLoopScheduler() : undefined;
  const worker = scheduler?.open() ?? openAgentLoopThread({ sessionId: 'session', runId: 'run' });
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
    await scheduler?.close();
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

test('the packaged Run worker reads model descriptors without loading schema compilers', async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../../src/storage/worker/agent-loop.ts')],
    target: 'node',
    packages: 'bundle',
    external: ['bun:ffi', 'bun:sqlite', 'koffi'],
    define: { __KITE_DESKTOP_ASSETS__: 'true' },
    metafile: true,
  });
  expect(built.success).toBe(true);
  const inputs = Object.keys(built.metafile!.inputs).map((path) => path.replaceAll('\\', '/'));
  expect(inputs.some((path) => path.endsWith('/tool-call-model.ts'))).toBe(true);
  expect(
    inputs.some((path) => path.includes('/node_modules/ajv/') || path.endsWith('/model-schema.ts')),
  ).toBe(false);
});

test('scheduled loops overlap model waits without starting per-Run workers or sharing cancellation', async () => {
  const scheduler = createAgentLoopScheduler();
  const owners = Array.from({ length: 7 }, () => scheduler.open());
  const controllers = owners.map(() => new AbortController());
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let ready = 0;
  const posted: string[] = [];
  const original = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, options) {
    if (message?.kind === 'run' || message?.kind === 'file-effect') posted.push(message.kind);
    return original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
  };
  const requests = owners.map((owner, index) =>
    owner.run(
      context({
        signal: controllers[index]!.signal,
        async executeModel(_request, _step, signal) {
          if (++ready === owners.length) entered.resolve();
          await gate.promise;
          signal.throwIfAborted();
          return response;
        },
      }),
    ),
  );
  try {
    await entered.promise;
    const stop = new AgentError('cancel_requested');
    controllers[3]!.abort(stop);
    gate.resolve();
    const results = await Promise.allSettled(requests);
    expect(results[3]).toEqual({ status: 'rejected', reason: stop });
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(6);
    await owners[0]!.run(context());
    expect(posted).toEqual([]);
  } finally {
    gate.resolve();
    Worker.prototype.postMessage = original;
    await Promise.allSettled(requests);
    await Promise.all(owners.map((owner) => owner.close()));
    await scheduler.close();
  }
  expect(() => scheduler.open()).toThrow('agent_loop_thread_unavailable');
});

test('a lost file worker fences only its owner and never replays an unconfirmed effect', async () => {
  const scheduler = createAgentLoopScheduler();
  const owner = scheduler.open();
  const peer = scheduler.open();
  const entered = Promise.withResolvers<void>();
  const original = Worker.prototype.postMessage;
  let attempts = 0;
  const run = owner
    .run(
      context({
        async executeModel(_request, _step, signal) {
          entered.resolve();
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          signal.throwIfAborted();
          return response;
        },
      }),
    )
    .catch((error) => error);
  try {
    await entered.promise;
    // A completed request proves the idle worker has handed over its thread
    // identity. Lose the next effect after admission, rather than during startup.
    await expect(
      peer.fileWork({
        kind: 'read-artifact',
        profilePath: 'unused',
        hash: '0'.repeat(64),
        size: '1',
      }),
    ).rejects.toBeInstanceOf(Error);
    Worker.prototype.postMessage = function (message, options) {
      if (message?.kind === 'file-effect') {
        attempts++;
        this.terminate();
        return;
      }
      return original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
    };
    const file = owner.fileWork({
      kind: 'read-artifact',
      profilePath: 'unused',
      hash: '0'.repeat(64),
      size: '1',
    });
    await expect(file).rejects.toThrow('run_file_effect_unconfirmed');
    expect(await run).toMatchObject({ code: 'agent_loop_thread_failed' });
    await peer.run(context());
    await expect(owner.close()).rejects.toThrow('run_file_effect_unconfirmed');
    expect(attempts).toBe(1);
    await peer.run(context());
    await peer.close();
  } finally {
    Worker.prototype.postMessage = original;
    await Promise.allSettled([owner.close(), peer.close()]);
    await expect(scheduler.close()).rejects.toThrow('run_file_effect_unconfirmed');
  }
});
