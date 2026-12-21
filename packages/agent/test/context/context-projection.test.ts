import { expect, test } from 'bun:test';
import type { ModelRequest } from '@kite-ai/ai';
import { estimateModelContext, projectModelContext } from '../../src/context-estimate';
import { recordedTokenUsage } from '../../src/token-usage';

const original: ModelRequest = {
  modelId: 'unknown/custom',
  requestId: 'old',
  tools: [],
  messages: [
    { role: 'system', content: 'stable instructions' },
    { role: 'user', content: 'original task' },
    { role: 'user', content: 'trailing runtime source', sourceIds: ['runtime'] },
  ],
};
const baseline = { executionId: 'measured', request: original, inputTokens: 50000 };
test('the measured input anchors new assistant/tool content inserted before trailing sources', () => {
  const added = [
    {
      role: 'assistant' as const,
      content: 'answer',
      toolCalls: [{ id: 'c', name: 'read', arguments: '{}' }],
    },
    { role: 'tool' as const, content: '完整🙂result', toolCallId: 'c' },
  ];
  const request = {
    ...original,
    messages: [...original.messages.slice(0, 2), ...added, original.messages[2]!],
  };
  expect(projectModelContext(request, baseline)).toEqual({
    source: 'reported_baseline',
    baselineExecutionId: 'measured',
    measuredInputTokens: 50000,
    estimatedInputTokens: estimateModelContext({ messages: added, tools: [] }).estimate
      .totalInputTokens,
    totalInputTokens:
      50000 + estimateModelContext({ messages: added, tools: [] }).estimate.totalInputTokens,
  });
  expect(projectModelContext(original, { ...baseline, inputTokens: 0 }).totalInputTokens).toBe(0);
});
test('changed model, source, tools, removed or reordered history cannot reuse a measured baseline', () => {
  const variants = [
    { ...original, modelId: 'other' },
    { ...original, messages: original.messages.slice(1) },
    { ...original, messages: [...original.messages].reverse() },
    {
      ...original,
      messages: [
        ...original.messages.slice(0, 2),
        { role: 'user' as const, content: 'changed source' },
      ],
    },
    { ...original, tools: [{ id: 'new', definitionVersion: '1', inputSchema: {} }] },
  ];
  for (const request of variants) {
    const result = projectModelContext(request, baseline);
    expect(result.source).toBe('local_estimate');
    expect(result.baselineExecutionId).toBeUndefined();
    expect(result.totalInputTokens).toBe(estimateModelContext(request).estimate.totalInputTokens);
  }
  for (const inputTokens of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(projectModelContext(original, { ...baseline, inputTokens }).source).toBe(
      'local_estimate',
    );
  expect(projectModelContext(original).source).toBe('local_estimate');
});
test('identical archived image content reuses baseline despite object member order', () => {
  const image = { mediaType: 'image/png' as const, data: 'YQ==' };
  const request = {
    ...original,
    messages: [{ role: 'user' as const, content: 'image', images: [image] }],
  };
  const measured = {
    ...baseline,
    request: {
      ...request,
      messages: [
        { ...request.messages[0]!, images: [{ data: image.data, mediaType: image.mediaType }] },
      ],
    },
  };
  expect(projectModelContext(request, measured).source).toBe('reported_baseline');
  for (const changed of [
    { ...image, data: 'Yg==' },
    { ...image, mediaType: 'image/jpeg' as const },
  ])
    expect(
      projectModelContext(
        { ...request, messages: [{ ...request.messages[0]!, images: [changed] }] },
        measured,
      ).source,
    ).toBe('local_estimate');
});
test('cumulative actual usage keeps partial coverage and zero without adding cache twice', () => {
  expect(
    recordedTokenUsage([
      { inputTokens: 10, outputTokens: 2, cachedInputTokens: 4 },
      { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
      { outputTokens: 3 },
      undefined,
    ]),
  ).toEqual({
    executionCount: 4,
    inputTokens: 10,
    outputTokens: 5,
    missingInputCount: 2,
    missingOutputCount: 1,
    reportedCache: { inputTokens: 10, cachedInputTokens: 4, executionCount: 2, missingCount: 2 },
  });
  expect(
    recordedTokenUsage([{ inputTokens: Number.MAX_SAFE_INTEGER }, { inputTokens: 1 }]).inputTokens,
  ).toBeUndefined();
});

test('reported cache ratio uses only paired valid provider facts and preserves complete/zero/unknown semantics', () => {
  const good = { inputTokens: 100, cachedInputTokens: 96 };
  expect(
    recordedTokenUsage([...Array.from({ length: 58 }, () => good), ...Array(4).fill(undefined)])
      .reportedCache,
  ).toEqual({ inputTokens: 5800, cachedInputTokens: 5568, executionCount: 58, missingCount: 4 });
  expect(
    recordedTokenUsage([
      good,
      { inputTokens: 500 },
      { cachedInputTokens: 400 },
      { inputTokens: 10, cachedInputTokens: 11 },
      { inputTokens: 50, cachedInputTokens: 0 },
    ]),
  ).toMatchObject({
    executionCount: 5,
    inputTokens: 660,
    missingInputCount: 1,
    reportedCache: { inputTokens: 150, cachedInputTokens: 96, executionCount: 2, missingCount: 3 },
  });
  expect(recordedTokenUsage([{ inputTokens: 10, cachedInputTokens: 0 }])).toEqual({
    executionCount: 1,
    inputTokens: 10,
    cachedInputTokens: 0,
    missingInputCount: 0,
    missingOutputCount: 1,
  });
  expect(
    recordedTokenUsage([{ inputTokens: 100 }, { cachedInputTokens: 50 }]).reportedCache,
  ).toBeUndefined();
  expect(
    recordedTokenUsage([
      { inputTokens: Number.MAX_SAFE_INTEGER, cachedInputTokens: 1 },
      { inputTokens: 1, cachedInputTokens: 0 },
      undefined,
    ]).reportedCache,
  ).toBeUndefined();
});
