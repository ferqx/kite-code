import { expect, test } from 'bun:test';
import { compatibleModelUsage, streamModelUsage } from '../src/usage';

test('an impossible single-frame count remains raw evidence only', () => {
  const raw = {
    input_tokens: 15,
    output_tokens: 3,
    total_tokens: 10,
    input_tokens_details: { cached_tokens: 7 },
  };
  expect(compatibleModelUsage(raw, 'responses')).toEqual({
    inputTokens: null,
    outputTokens: 3,
    totalTokens: 10,
    raw,
  });
});

test('partial snapshots cannot preserve a count above a newer total or revive an invalid alias', () => {
  for (const key of ['prompt_tokens', 'completion_tokens']) {
    const first = compatibleModelUsage({ [key]: 15 });
    expect(streamModelUsage(first, { total_tokens: 10 }, 'chat-completions')).toMatchObject({
      inputTokens: null,
      outputTokens: null,
      totalTokens: 10,
    });
    expect(
      streamModelUsage(
        compatibleModelUsage({ total_tokens: 10 }),
        { [key]: 15 },
        'chat-completions',
      ).totalTokens,
    ).toBeUndefined();
  }
  const ambiguous = { input_tokens: 10, cache_read_input_tokens: 100 };
  expect(
    streamModelUsage(compatibleModelUsage({ prompt_tokens: 20 }), ambiguous, 'chat-completions')
      .inputTokens,
  ).toBeNull();
});

test('a corrected zero invalidates stale details and conflicting totals cannot fill a missing count', () => {
  const first = compatibleModelUsage({
    prompt_tokens: 12,
    completion_tokens: 8,
    total_tokens: 20,
    completion_tokens_details: { reasoning_tokens: 3 },
  });
  const zero = { completion_tokens: 0 };
  expect(streamModelUsage(first, zero, 'chat-completions')).toEqual({
    inputTokens: 12,
    outputTokens: 0,
    raw: zero,
  });
  const last = { input_tokens: 12, total_tokens: 24 };
  expect(streamModelUsage(first, last, 'responses')).toEqual({
    inputTokens: 12,
    outputTokens: null,
    totalTokens: 24,
    raw: last,
  });
});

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
test('split gateway cache buckets are interpreted together with the original input alias', () => {
  const first = compatibleModelUsage({ input_tokens: 20, output_tokens: 5 });
  const partial = streamModelUsage(first, { cache_read_input_tokens: 80 }, 'chat-completions');
  expect(partial.inputTokens).toBeNull();
  const end = streamModelUsage(partial, { total_tokens: 105 }, 'chat-completions');
  expect(end).toEqual({
    inputTokens: 100,
    outputTokens: 5,
    cachedInputTokens: 80,
    totalTokens: 105,
    raw: { total_tokens: 105 },
  });
  expect(
    streamModelUsage(first, { cache_read_input_tokens: 80, total_tokens: 105 }, 'chat-completions'),
  ).toMatchObject({ inputTokens: 100, outputTokens: 5, cachedInputTokens: 80 });
});
test('explicit invalid details supersede previously reported values, even through aliases', () => {
  const first = compatibleModelUsage({
    prompt_tokens: 120,
    completion_tokens: 10,
    prompt_cache_hit_tokens: 80,
    reasoning_tokens: 5,
  });
  const after = streamModelUsage(
    first,
    {
      prompt_tokens: 120,
      prompt_tokens_details: { cached_tokens: 150 },
      completion_tokens_details: { reasoning_tokens: -1 },
    },
    'chat-completions',
  );
  expect(after.cachedInputTokens).toBeUndefined();
  expect(after.reasoningTokens).toBeUndefined();
  expect(
    streamModelUsage(after, { total_tokens: 130 }, 'chat-completions').cachedInputTokens,
  ).toBeUndefined();
});
test('a gateway may emit each counter in a different frame, in any order', () => {
  const parts: Record<string, number>[] = [
    { input_tokens: 20 },
    { output_tokens: 5 },
    { cache_read_input_tokens: 80 },
    { total_tokens: 105 },
  ];
  function* orders(values: typeof parts): Generator<typeof parts> {
    if (values.length === 0) yield [];
    for (const value of values)
      for (const tail of orders(values.filter((v) => v !== value))) yield [value, ...tail];
  }
  for (const frames of orders(parts)) {
    let usage: ReturnType<typeof streamModelUsage> | undefined;
    for (const frame of frames) usage = streamModelUsage(usage, frame, 'chat-completions');
    expect(usage).toEqual({
      inputTokens: 100,
      outputTokens: 5,
      cachedInputTokens: 80,
      totalTokens: 105,
      raw: frames.at(-1),
    });
  }
});
test('late cache or reasoning details reconcile with a previously split Chat total', () => {
  const join = (a: Record<string, number>, b: Record<string, number>, c: Record<string, number>) =>
    streamModelUsage(
      streamModelUsage(compatibleModelUsage(a), b, 'chat-completions'),
      c,
      'chat-completions',
    );
  expect(
    join(
      { input_tokens: 20 },
      { output_tokens: 5, total_tokens: 105 },
      { cache_read_input_tokens: 80 },
    ),
  ).toMatchObject({ inputTokens: 100, outputTokens: 5, cachedInputTokens: 80, totalTokens: 105 });
  expect(
    join(
      { completion_tokens: 10 },
      { prompt_tokens: 100, total_tokens: 114 },
      { reasoning_tokens: 4 },
    ),
  ).toMatchObject({ inputTokens: 100, outputTokens: 14, reasoningTokens: 4, totalTokens: 114 });
});
