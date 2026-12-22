import { expect, test } from 'bun:test';
import type { ModelMessage } from '@kite-ai/ai';
import {
  computeContextProjection,
  contextEncoding,
  continuationBinding,
  createContextObservationCounter,
  frozenTokenModelBinding,
  projectModelContext,
} from '../../src/context-estimate';

const modelId = 'opaque-route';
const snapshot = {
  configuration: { models: [{ id: modelId, model: 'gpt-6-luna' }] },
  contextTokenModelBindingDigest: 'a'.repeat(64),
};
const child = {
  modelId,
  snapshot: { roleId: 'reader', roleVersion: '1', configuration: snapshot },
};
const request = {
  modelId,
  messages: [{ role: 'user' as const, content: '只读检查当前项目的执行链路。'.repeat(60) }],
  tools: [],
};

test('output binding uses the applied preset, preserves legacy isolation and rejects malformed evidence', () => {
  const legacy = { modelId, snapshot };
  const applied = { ...snapshot, modelBindingDigest: 'b'.repeat(64) };
  const changed = { ...applied, contextTokenModelBindingDigest: 'c'.repeat(64) };
  expect(continuationBinding(legacy, modelId)).toBeDefined();
  expect(continuationBinding(legacy, modelId)).not.toEqual(
    continuationBinding({ modelId, snapshot: applied }, modelId),
  );
  expect(continuationBinding({ modelId, snapshot: applied }, modelId)).toEqual(
    continuationBinding(
      { ...child, snapshot: { ...child.snapshot, configuration: changed } },
      modelId,
    ),
  );
  expect(frozenTokenModelBinding({ modelId, snapshot: changed }, modelId)).not.toEqual(
    frozenTokenModelBinding(legacy, modelId),
  );
  expect(
    continuationBinding(
      { modelId, snapshot: { ...snapshot, modelBindingDigest: 'invalid' } },
      modelId,
    ),
  ).toBeUndefined();
});

test('parent and child use the frozen upstream vocabulary, isolated by encoding in the worker cache', () => {
  expect(contextEncoding({ modelId, snapshot })).toBe('o200k_base');
  expect(contextEncoding(child)).toBe('o200k_base');
  expect(frozenTokenModelBinding(child, modelId)).toBe(snapshot.contextTokenModelBindingDigest);
  expect(contextEncoding(child, 'gpt-6-luna')).toBe('cl100k_base');
  expect(
    contextEncoding({ modelId, configuration: { models: [{ id: modelId, model: 'private' }] } }),
  ).toBe('cl100k_base');
  const counter = createContextObservationCounter();
  const count = (encoding: ReturnType<typeof contextEncoding>) =>
    computeContextProjection({ request, encoding }, counter).projection.totalInputTokens;
  const original = count('cl100k_base');
  expect(count('o200k_base')).toBeLessThan(original);
  expect(count('cl100k_base')).toBe(original);
});

test('mixed Responses reasoning uses one verified output and never discounts unknown provider data', () => {
  const fragment = {
    type: 'reasoning',
    text: 'partial',
    providerOptions: { openai: { itemId: 'a' } },
  };
  const encrypted = {
    type: 'reasoning',
    text: '',
    providerOptions: { openai: { itemId: 'b', reasoningEncryptedContent: 'a'.repeat(16000) } },
  };
  const project = (extra: Record<string, string>, metadata: Record<string, string> = {}) => {
    const message: ModelMessage = {
      role: 'assistant',
      sourceIds: ['receipt'],
      content: 'done',
      continuation: {
        protocol: 'responses',
        version: 1,
        modelId,
        binding: 'verified',
        content: [
          { ...fragment, providerOptions: { openai: { itemId: 'a', ...extra } } },
          encrypted,
          { type: 'text', text: 'done', providerOptions: { openai: metadata } },
        ],
      },
    };
    return projectModelContext(
      { ...request, messages: [...request.messages, message] },
      { executionId: 'receipt', request, inputTokens: 91663, outputTokens: 2224 },
    );
  };
  expect(project({}).totalInputTokens).toBe(93891);
  expect(project({}, { unknown: 'native'.repeat(1000) }).totalInputTokens).toBeGreaterThan(95000);
  expect(project({ unknown: 'native' }).totalInputTokens).toBeGreaterThan(95000);
});

test('source estimates sum to the same calibrated occupancy including explicit zero', () => {
  const input = {
    ...request,
    messages: [{ role: 'system' as const, content: 'system' }, ...request.messages],
  };
  for (const inputTokens of [0, 313, 4012]) {
    const { breakdown, projection } = computeContextProjection({
      request: input,
      baseline: { executionId: 'e', request: input, inputTokens },
      breakdown: {
        sourceIds: new Set(),
        toolBindings: [],
        workspaceId: 'w',
        publicToolOrder: true,
      },
    });
    expect(breakdown!.systemPrompt + breakdown!.messages).toBe(inputTokens);
    expect(projection.totalInputTokens).toBe(inputTokens);
  }
});
