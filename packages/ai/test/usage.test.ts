import { expect, test } from 'bun:test';
import { compatibleModelUsage } from '../src/usage';

for (const protocol of ['chat-completions', 'responses'] as const)
  test(`${protocol} checks all native aliases before the other protocol's details`, () => {
    const responses = protocol === 'responses';
    const zero = { thinking_tokens: 0, cache_creation_tokens: 0 };
    const other = { reasoning_tokens: 10, cache_write_tokens: 12 };
    expect(
      compatibleModelUsage(
        {
          input_tokens: 100,
          output_tokens: 20,
          input_tokens_details: responses ? zero : other,
          output_tokens_details: responses ? zero : other,
          prompt_tokens_details: responses ? other : zero,
          completion_tokens_details: responses ? other : zero,
        },
        protocol,
      ),
    ).toMatchObject({ reasoningTokens: 0, cacheWriteInputTokens: 0 });
  });

test('Chat gateways only add separate reasoning when the total proves it', () => {
  const base = { prompt_tokens: 100, completion_tokens: 10, reasoning_tokens: 4 };
  expect(compatibleModelUsage({ ...base, total_tokens: 114 }).outputTokens).toBe(14);
  expect(compatibleModelUsage({ ...base, total_tokens: 110 }).outputTokens).toBe(10);
  expect(compatibleModelUsage(base).outputTokens).toBe(10);
  expect(compatibleModelUsage({ ...base, total_tokens: 114 }, 'responses').outputTokens).toBe(10);
});

test('a proxy forwarding native cache buckets cannot silently shrink the input baseline', () => {
  const raw = {
    input_tokens: 10,
    output_tokens: 9,
    cache_read_input_tokens: 80,
    cache_creation_input_tokens: 10,
  };
  expect(compatibleModelUsage(raw).inputTokens).toBeNull();
  for (const key of [
    'cache_read_input_tokens',
    'cache_created_input_tokens',
    'cache_write_tokens',
  ]) {
    const partial = { input_tokens: 10, output_tokens: 4, input_tokens_details: {}, [key]: 100 };
    expect(compatibleModelUsage(partial).inputTokens).toBeNull();
    expect(compatibleModelUsage({ ...partial, total_tokens: 114 }).inputTokens).toBe(110);
  }
  expect(compatibleModelUsage({ ...raw, total_tokens: 109 })).toMatchObject({
    inputTokens: 100,
    cachedInputTokens: 80,
    cacheWriteInputTokens: 10,
  });
  expect(compatibleModelUsage({ ...raw, input_tokens: 100, total_tokens: 109 }).inputTokens).toBe(
    100,
  );
  expect(compatibleModelUsage({ input_tokens: 12, output_tokens: 4 })).toMatchObject({
    inputTokens: 12,
    outputTokens: 4,
  });
});

test('reported zero takes precedence over a legacy cache alias and absent measurements stay unknown', () => {
  expect(
    compatibleModelUsage({
      prompt_tokens: 100,
      completion_tokens: 0,
      prompt_tokens_details: { cached_tokens: 0 },
      prompt_cache_hit_tokens: 50,
    }),
  ).toMatchObject({ inputTokens: 100, outputTokens: 0, cachedInputTokens: 0 });
  expect(compatibleModelUsage(undefined)).toEqual({ inputTokens: null, outputTokens: null });
  const partial = compatibleModelUsage({ completion_tokens: 7 });
  expect(partial).toEqual({ inputTokens: null, outputTokens: 7, raw: { completion_tokens: 7 } });
  expect(partial.totalTokens).toBeUndefined();
});

test('invalid normalized counts stay unknown while the original usage remains available for inspection', () => {
  const raw = {
    prompt_tokens: -1,
    completion_tokens: 1.5,
    total_tokens: Number.MAX_SAFE_INTEGER + 1,
    prompt_cache_hit_tokens: -2,
    completion_tokens_details: { reasoning_tokens: -3 },
  };
  expect(compatibleModelUsage(raw)).toEqual({ inputTokens: null, outputTokens: null, raw });
  const inconsistent = compatibleModelUsage({
    prompt_tokens: 10,
    completion_tokens: 5,
    prompt_tokens_details: { cached_tokens: 11 },
    completion_tokens_details: { reasoning_tokens: 6 },
  });
  expect(inconsistent.cachedInputTokens).toBeUndefined();
  expect(inconsistent.reasoningTokens).toBeUndefined();
});

test('DeepSeek cache hits and reasoning are subsets, with misses kept only as evidence', () => {
  const raw = {
    prompt_tokens: 100,
    prompt_cache_hit_tokens: 60,
    prompt_cache_miss_tokens: 40,
    completion_tokens: 20,
    completion_tokens_details: { reasoning_tokens: 15 },
    total_tokens: 120,
  };
  expect(compatibleModelUsage(raw)).toEqual({
    inputTokens: 100,
    outputTokens: 20,
    cachedInputTokens: 60,
    reasoningTokens: 15,
    totalTokens: 120,
    raw,
  });
});

test('compatible gateways preserve explicit zero, contradictory fields and unknown extensions', () => {
  const raw = {
    prompt_tokens: 8,
    input_tokens: 0,
    output_tokens: 5,
    cache_read_input_tokens: 3,
    cache_creation_input_tokens: 6,
    reasoning_tokens: 0,
    vendor: { a: 9 },
  };
  expect(compatibleModelUsage(raw)).toEqual({
    inputTokens: 8,
    outputTokens: 5,
    cachedInputTokens: 3,
    reasoningTokens: 0,
    raw,
  });
  expect(compatibleModelUsage(raw, 'responses')).toEqual({
    inputTokens: 0,
    outputTokens: 5,
    reasoningTokens: 0,
    raw,
  });
  expect(compatibleModelUsage({ ...raw, cache_creation_input_tokens: 0 })).toMatchObject({
    cacheWriteInputTokens: 0,
  });
});
