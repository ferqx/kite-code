import { expect, test } from 'bun:test';
import type { ModelMessage, ModelRequest } from '@kite-ai/ai';
import { estimateModelContext, projectModelContext } from '../../src/context-estimate';
import {
  terminalMeasuredMessages,
  terminalSealedReceiptMessages,
} from '../../src/runtime/context-estimates';

const opaque = 'aZ8+/x2Q'.repeat(2_000);
const assistant = (cipher = opaque): ModelMessage => ({
  role: 'assistant',
  content: 'Visible answer',
  sourceIds: ['model-output'],
  continuation: {
    protocol: 'responses',
    version: 1,
    modelId: 'model',
    binding: 'verified-binding',
    content: [
      {
        type: 'reasoning',
        text: '',
        providerOptions: { openai: { reasoningEncryptedContent: cipher } },
      },
      { type: 'text', text: 'Visible answer' },
    ],
  },
});
const request = (messages: readonly ModelMessage[], modelId = 'model'): ModelRequest => ({
  requestId: 'test',
  modelId,
  messages,
  tools: [],
});
const tokens = (messages: readonly ModelMessage[], modelId = 'model') =>
  estimateModelContext(request(messages, modelId)).estimate.totalInputTokens;

test('opaque Responses does not BPE tokenize ciphertext or duplicate visible output; transport untouched', () => {
  const message = assistant();
  const original = structuredClone(message);
  const bare = tokens([{ ...message, continuation: undefined }]);
  const estimate = tokens([message]);
  expect(estimate).toBeGreaterThan(bare + 3000);
  expect(estimate).toBeLessThan(bare + 4200);
  expect(message).toEqual(original);
  expect(tokens([message], 'different-model')).toBeGreaterThan(estimate);
  expect(tokens([{ role: 'tool', content: JSON.stringify(message.continuation) }])).toBeGreaterThan(
    estimate,
  );
});
test('DeepSeek counts plaintext reasoning; opaque unknown envelopes remain conservatively counted', () => {
  const reasoning = 'actual hidden semantic reasoning useful to next inference. '.repeat(100);
  const message: ModelMessage = {
    role: 'assistant',
    content: 'answer',
    continuation: {
      format: 'deepseek-chat-reasoning-v1',
      binding: 'binding',
      route: 'model',
      reasoning,
      mac: opaque,
    },
  };
  expect(tokens([message])).toBe(
    tokens([
      { role: 'assistant', content: 'answer' },
      { role: 'assistant', content: reasoning },
    ]),
  );
  expect(tokens([message])).toBeGreaterThan(500);
  expect(tokens([message], 'mismatch')).toBeGreaterThan(tokens([message]));
  expect(tokens([{ ...message, continuation: { other: opaque } }])).toBeGreaterThan(1000);
});
test('measured exact private baseline and output, changed encrypted bytes fall back', () => {
  const first = assistant();
  const original = request([first]);
  const baseline = {
    executionId: 'next',
    request: original,
    inputTokens: 27395,
    outputTokens: 493,
  };
  const next = { ...assistant(), sourceIds: ['next'] };
  const nextRequest = request([first, next]);
  expect(projectModelContext(nextRequest, baseline)).toMatchObject({
    source: 'reported_baseline',
    measuredInputTokens: 27395,
    estimatedInputTokens: 497,
    totalInputTokens: 27892,
  });
  expect(
    projectModelContext(request([assistant(`${opaque}different`), next]), baseline).source,
  ).toBe('local_estimate');
  expect(projectModelContext(request([first, next], 'other'), baseline).source).toBe(
    'local_estimate',
  );
});
test('terminal forecast preserves exact sent source ordering, rejects removed/changed durable history or unseen source', () => {
  const source: ModelMessage = {
    role: 'user',
    content:
      '<runtime-state source="runtime.kernel">\nplan_requirement: {"status":"disabled"}\n</runtime-state>',
    sourceIds: ['builtin.planning:runtime:current'],
  };
  const prior = { ...source, sourceIds: ['builtin.planning:runtime:previous'] };
  const notice: ModelMessage = {
    role: 'user',
    content:
      '<runtime-state source="runtime.kernel">\nChild Agent concurrency limit: 3. Available slots: 3. Starting a new child Run requires a slot.\n</runtime-state>',
  };
  const busy = { ...notice, content: notice.content.replace('slots: 3', 'slots: 1') };
  const user: ModelMessage = { role: 'user', content: 'task', sourceIds: ['user'] };
  const first = assistant();
  const last = { ...assistant(), sourceIds: ['next'] };
  const origin = [prior, user, notice, first, busy, source, notice];
  const current = [source, user, first, last, notice];
  const ids = new Set(source.sourceIds);
  const altered = [{ ...prior, content: 'different plan' }, ...origin.slice(1)];
  expect(terminalMeasuredMessages(altered, current, ids, 'next', notice)).toBeUndefined();
  expect(terminalSealedReceiptMessages(altered, current, 'next', ids, notice)).toBeUndefined();
  expect(terminalMeasuredMessages(origin, current, ids, 'next', notice)).toEqual([...origin, last]);
  const sealed = terminalSealedReceiptMessages(origin, current, 'next', ids, notice);
  expect(sealed).toEqual([...origin, last]);
  expect(
    projectModelContext(request(sealed!), {
      executionId: 'next',
      request: request(origin),
      inputTokens: 91663,
      outputTokens: 493,
    }),
  ).toMatchObject({
    source: 'reported_baseline',
    measuredInputTokens: 91663,
    totalInputTokens: 92160,
  });
  for (const changed of [
    [user, first, last, notice],
    [source, user, first, last, busy],
    [source, source, source, user, first, last, notice],
    [source, user, assistant('changed'), last, notice],
    [source, first, last, notice],
    [source, user, first, last, notice, { role: 'user' as const, content: 'new instruction' }],
    [{ ...source, content: 'changed' }, user, first, last, notice],
    [source, user, first, last, notice, notice, notice],
  ]) {
    expect(terminalMeasuredMessages(origin, changed, ids, 'next', notice)).toBeUndefined();
    expect(terminalSealedReceiptMessages(origin, changed, 'next', ids, notice)).toBeUndefined();
  }
});

test('same call ID with changed private payload and unknown provider metadata remains counted', () => {
  const call = { id: 'c', name: 'lookup', arguments: '{"q":"small"}' };
  function withCall(input: unknown, extra = ''): ModelMessage {
    return {
      role: 'assistant',
      content: '',
      toolCalls: [call],
      continuation: {
        protocol: 'responses',
        version: 1,
        modelId: 'model',
        binding: 'binding',
        content: [
          { type: 'tool-call', toolCallId: 'c', toolName: 'lookup', input: input as never },
          {
            type: 'reasoning',
            text: '',
            providerOptions: {
              openai: { reasoningEncryptedContent: 'abc' },
              other: { value: extra },
            },
          },
        ],
      },
    };
  }
  const ordinary = tokens([withCall({ q: 'small' })]);
  expect(tokens([withCall({ q: opaque })])).toBeGreaterThan(ordinary + 1000);
  expect(tokens([withCall({ q: 'small' }, opaque)])).toBeGreaterThan(ordinary + 1000);
});

test('verified same-route output receipt replaces only simple opaque allowance, not other routes', () => {
  const outputs = new Map([['model-output', 493]]);
  const message = assistant();
  expect(
    estimateModelContext(request([message]), undefined, undefined, undefined, outputs).estimate
      .totalInputTokens,
  ).toBe(497);
  expect(
    estimateModelContext(request([message], 'different'), undefined, undefined, undefined, outputs)
      .estimate.totalInputTokens,
  ).toBe(tokens([message], 'different'));
});
