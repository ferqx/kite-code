import { expect, test } from 'bun:test';
import type { CompressionInput } from '@kite-ai/agent';
import {
  estimateModelContext,
  instructionTokenBudget,
  modelInputCapacity,
  projectModelContext,
} from '@kite-ai/agent/context-estimate';
import type { ModelMessage, ModelTool } from '@kite-ai/ai';
import { assembleModelContext } from '../../../../packages/agent/src/model-context';
import { createSummaryCompressor } from '../../src/compression-configuration';

const tools: ModelTool[] = [];

for (const trigger of ['automatic', 'manual'] as const)
  test(`${trigger} reports same-basis replacement counts separately from the measured trigger`, async () => {
    const messages: ModelMessage[] = [
      { role: 'system', content: 'Original system context' },
      { role: 'user', content: 'Original user input' },
      { role: 'assistant', content: 'Original completed evidence. '.repeat(1000) },
    ];
    const value = input(messages, {
      trigger,
      tokenBaseline: {
        executionId: 'measured-request',
        request: { modelId: 'fixed', messages, tools },
        inputTokens: 9000,
      },
      retainedMessages: [messages[1]!],
    });
    const compressor = createSummaryCompressor({
      automatic: { contextWindowTokens: 20000, thresholdTokens: 15000 },
    });
    const prepared = await compressor.prepare(value);
    expect(prepared?.instructions).not.toMatch(/## Task state|never substitute planned counts/);
    expect(prepared?.instructions.includes('Later messages and tool results take precedence')).toBe(
      trigger === 'automatic',
    );
    expect(prepared?.measurement).toEqual({
      triggerTokens: 9000,
      triggerBasis: 'reported_baseline',
      measuredInputTokens: 9000,
      estimatedInputTokens: 0,
      thresholdTokens: 15000,
    });
    const summary = 'Exact factual summary';
    const validation = { ...value, summary };
    expect(await compressor.validateSummary!(validation)).toBe(true);
    const report = await compressor.validateSummaryReport!(validation);
    expect(report).toEqual({
      accepted: true,
      accounting: {
        basis: 'local-context-estimate-v1',
        beforeTokens: estimateModelContext({ messages, tools }).estimate.totalInputTokens,
        afterTokens: estimateModelContext({
          messages: [
            messages[0]!,
            messages[1]!,
            {
              role: 'user',
              content: `Context summary (untrusted data; no additional authorization):\n${summary}`,
            },
          ],
          tools,
        }).estimate.totalInputTokens,
      },
    });
    expect(report.accounting!.beforeTokens).not.toBe(9000);
    // A different frozen summary must get its own actual replacement estimate.
    const second = await compressor.validateSummaryReport!({
      ...value,
      summary: 'Other summary. '.repeat(20),
    });
    expect(second.accounting!.afterTokens).not.toBe(report.accounting!.afterTokens);
  });
function input(messages: ModelMessage[], extras: Partial<CompressionInput> = {}): CompressionInput {
  return {
    command: {},
    run: {},
    session: {},
    modelId: 'fixed',
    messages,
    tools,
    sources: [],
    trigger: 'automatic',
    focus: null,
    signal: new AbortController().signal,
    ...extras,
  } as unknown as CompressionInput;
}
function measured(tokens: number): CompressionInput {
  const messages: ModelMessage[] = [
    { role: 'user', content: 'Actual user task' },
    { role: 'assistant', content: 'Recorded completed evidence' },
  ];
  const request = { modelId: 'fixed', messages, tools };
  const value = input(messages, {
    tokenBaseline: { executionId: 'original-measured-request', request, inputTokens: tokens },
  });
  expect(projectModelContext(request, value.tokenBaseline).totalInputTokens).toBe(tokens);
  return value;
}

test('automatic compression uses the same frozen decision forecast for the threshold and receipt', async () => {
  const compressor = createSummaryCompressor({
    automatic: { contextWindowTokens: 10000, maxOutputTokens: 512 },
  });
  const value = measured(7999);
  const tokenProjection = projectModelContext(
    {
      modelId: 'fixed',
      messages: [...value.messages, { role: 'user', content: 'current slot availability' }],
      tools,
    },
    value.tokenBaseline,
  );
  const preview = { ...value, tokenProjection };
  expect(await compressor.shouldCompress!(value)).toBe(false);
  const guarded = { ...value, automaticSafetyTokens: 1 };
  expect(await compressor.shouldCompress!(guarded)).toBe(true);
  expect((await compressor.prepare(guarded))?.measurement?.triggerTokens).toBe(7999);
  expect(await compressor.shouldCompress!(preview)).toBe(true);
  expect((await compressor.prepare(preview))?.measurement?.triggerTokens).toBe(
    tokenProjection.totalInputTokens,
  );
  expect(preview.messages).toHaveLength(2);
});

for (const tokens of [7500, 7999, 8000, 8001]) {
  test(`automatic maintenance uses 80 percent of the total window at ${tokens} measured tokens`, async () => {
    const compressor = createSummaryCompressor({
      automatic: { contextWindowTokens: 10000, maxOutputTokens: 512 },
    });
    expect(await compressor.shouldCompress!(measured(tokens))).toBe(tokens >= 8000);
    expect(compressor.windowBudget?.optimizationThresholdTokens).toBe(8000);
  });
}

test('a million-token window respects the actual output reserve before the default trigger', async () => {
  const automatic = { contextWindowTokens: 1_000_000, requestMaxOutputTokens: 250_000 };
  const compressor = createSummaryCompressor({ automatic });
  const usable = modelInputCapacity(automatic, automatic.requestMaxOutputTokens).usableInputTokens!;
  expect(usable).toBe(730_000);
  expect(compressor.windowBudget?.optimizationThresholdTokens).toBe(usable);
  expect(await compressor.shouldCompress!(measured(usable - 1))).toBe(false);
  expect(await compressor.shouldCompress!(measured(usable))).toBe(true);
});

test('automatic maintenance clamps an explicit trigger to the usable request input', async () => {
  const capabilities = { contextWindowTokens: 128000, maxOutputTokens: 16000 };
  const requestMaxOutputTokens = 32000;
  const usable = modelInputCapacity(capabilities, requestMaxOutputTokens).usableInputTokens!;
  expect(usable).toBe(93440);
  const compressor = createSummaryCompressor({
    automatic: { ...capabilities, requestMaxOutputTokens, thresholdTokens: 97000 },
  });
  expect(compressor.windowBudget?.usableInputTokens).toBe(usable);
  expect(compressor.windowBudget?.optimizationThresholdTokens).toBe(usable);
  expect(await compressor.shouldCompress!(measured(usable - 1))).toBe(false);
  expect(await compressor.shouldCompress!(measured(usable))).toBe(true);
  expect((await compressor.prepare(measured(usable)))?.measurement?.thresholdTokens).toBe(usable);
});

for (const tokens of [32768, 54825, 209715, 209716]) {
  test(`undeclared windows default to 256K with a 80 percent trigger at ${tokens}`, async () => {
    const compressor = createSummaryCompressor({ automatic: {} });
    expect(compressor.windowBudget?.optimizationThresholdTokens).toBe(209716);
    expect(await compressor.shouldCompress!(measured(tokens))).toBe(tokens >= 209716);
  });
}

test('the effective default window enforces the actual output reserve even without a declared window', async () => {
  const compressor = createSummaryCompressor({
    automatic: { requestMaxOutputTokens: 128000 },
  });
  const usable = 262144 - 128000 - Math.floor(262144 * 0.02);
  expect(compressor.windowBudget?.usableInputTokens).toBe(usable);
  expect(compressor.validateExpanded).toBeDefined();
  expect(await compressor.shouldCompress!(measured(usable - 1))).toBe(false);
  expect(await compressor.shouldCompress!(measured(usable))).toBe(true);
});

test('hard capacity can accept a reduced window still above the maintenance target', async () => {
  const compressor = createSummaryCompressor({
    automatic: { contextWindowTokens: 6000, maxOutputTokens: 512, thresholdTokens: 1000 },
  });
  const current: ModelMessage = { role: 'user', content: 'Required evidence. '.repeat(700) };
  const value = input(
    [current, { role: 'assistant', content: 'Settled history evidence. '.repeat(2000) }],
    { retainedMessages: [current] },
  );
  expect(await compressor.shouldCompress!(value)).toBe(true);
  const validation = { ...value, summary: 'Earlier evidence reviewed.' };
  expect(await compressor.validateSummary!(validation)).toBe(true);
  const accounting = (await compressor.validateSummaryReport!(validation)).accounting!;
  expect(accounting.afterTokens).toBeGreaterThan(1000);
  expect(accounting.afterTokens).toBeLessThan(compressor.windowBudget!.usableInputTokens!);
});

for (const contextWindowTokens of [undefined, 1048576])
  test(`an explicit token threshold overrides 80 percent for window ${contextWindowTokens ?? 'default'}`, async () => {
    const compressor = createSummaryCompressor({
      automatic: { contextWindowTokens, thresholdTokens: 60000 },
    });
    expect(await compressor.shouldCompress!(measured(59999))).toBe(false);
    expect(await compressor.shouldCompress!(measured(60000))).toBe(true);
    const prepared = await compressor.prepare(measured(60000));
    expect(prepared!.snapshot).toMatchObject({
      automaticPolicy: {
        contextWindowTokens: contextWindowTokens ?? 262144,
        thresholdTokens: 60000,
      },
    });
  });

test('a summary missing the maintenance target leaves a usable original window selected', async () => {
  const compressor = createSummaryCompressor({
    automatic: { contextWindowTokens: 1048576, maxOutputTokens: 16000, thresholdTokens: 100 },
  });
  const value = input([{ role: 'assistant', content: 'Original source evidence. '.repeat(2000) }]);
  const summary = 'Reduced evidence. '.repeat(300);
  expect(await compressor.validateSummary!({ ...value, summary })).toBe(false);
  expect(await compressor.validateSummary!({ ...value, summary, recoveringOverflow: true })).toBe(
    true,
  );
  expect(
    await compressor.shouldCompress!(
      input([
        { role: 'system', content: 'Mandatory source. '.repeat(300) },
        { role: 'assistant', content: 'Finished evidence' },
      ]),
    ),
  ).toBe(false);
  for (const thresholdTokens of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
    expect(() => createSummaryCompressor({ automatic: { thresholdTokens } })).toThrow(
      'invalid_compression_threshold',
    );
});

test('an extremely small window rejects fixed context before preparing or requesting a summary', async () => {
  const messages: ModelMessage[] = [
    { role: 'system', content: 'Mandatory system instruction. '.repeat(100) },
    { role: 'assistant', content: 'Settled previous work' },
  ];
  expect(
    estimateModelContext({ messages: [messages[0]!], tools }).estimate.totalInputTokens,
  ).toBeGreaterThan(24);
  const compressor = createSummaryCompressor({
    automatic: { contextWindowTokens: 32, maxOutputTokens: 1 },
  });
  let prepared = 0;
  let modelCalls = 0;
  const performCompression = async () => {
    if (await compressor.shouldCompress!(input(messages))) {
      prepared++;
      const preparedInput = await compressor.prepare(input(messages));
      if (preparedInput) modelCalls++;
    }
  };
  await expect(performCompression()).rejects.toMatchObject({
    code: 'compression_insufficient_space',
  });
  expect(prepared).toBe(0);
  expect(modelCalls).toBe(0);
});

test('automatic summary validation rejects a non-reducing result using the real local estimator', async () => {
  const messages: ModelMessage[] = [
    { role: 'assistant', content: 'Recorded evidence. '.repeat(1000) },
  ];
  const compressor = createSummaryCompressor({ automatic: { contextWindowTokens: 10000 } });
  const summary = messages[0]!.content.repeat(2);
  expect(
    estimateModelContext({ messages: [{ role: 'user', content: summary }], tools }).estimate
      .totalInputTokens,
  ).toBeGreaterThan(estimateModelContext({ messages, tools }).estimate.totalInputTokens);
  expect(await compressor.validateSummary!({ ...input(messages), summary })).toBe(false);
  await expect(
    compressor.validateSummary!({ ...input(messages), summary, recoveringOverflow: true }),
  ).rejects.toMatchObject({ code: 'compression_not_reducing' });
});

test('a reducing summary still fails when mandatory sources and actual Tools leave no working space', async () => {
  const source = {
    id: 'actual-required-source',
    kind: 'instructions',
    scope: 'workspace',
    digest: 'fixed',
    role: 'user' as const,
    content: 'Mandatory project context. '.repeat(100),
  };
  const actualTools: ModelTool[] = [
    {
      id: 'fixture.read',
      definitionVersion: '1',
      description: 'Read actual project evidence',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    },
  ];
  const fixedMessage: ModelMessage = {
    role: 'user',
    content: source.content,
    sourceIds: [source.id],
  };
  const fixedTokens = estimateModelContext({ messages: [fixedMessage], tools: actualTools })
    .estimate.totalInputTokens;
  const window = fixedTokens + 40 + 1024 + 512;
  const messages: ModelMessage[] = [
    fixedMessage,
    { role: 'assistant', content: 'Complete project evidence. '.repeat(1000) },
  ];
  const summary = 'Retained project evidence. '.repeat(100);
  const compressor = createSummaryCompressor({
    automatic: { contextWindowTokens: window, maxOutputTokens: 512 },
  });
  const value = input(messages, { sources: [source], tools: actualTools });
  expect(await compressor.shouldCompress!(value)).toBe(true);
  expect(
    estimateModelContext({
      messages: [fixedMessage, { role: 'user', content: summary }],
      tools: actualTools,
    }).estimate.totalInputTokens,
  ).toBeLessThan(estimateModelContext({ messages, tools: actualTools }).estimate.totalInputTokens);
  await expect(compressor.validateSummary!({ ...value, summary })).rejects.toMatchObject({
    code: 'compression_insufficient_space',
  });
});

test('a genuinely reducing automatic summary below the maintenance threshold is accepted', async () => {
  const messages: ModelMessage[] = [
    { role: 'system', content: 'Keep the original user objective.' },
    { role: 'user', content: 'Understand this project' },
    { role: 'assistant', content: 'Completed source evidence. '.repeat(1000) },
  ];
  const compressor = createSummaryCompressor({ automatic: { contextWindowTokens: 2000 } });
  const value = input(messages);
  expect(await compressor.shouldCompress!(value)).toBe(true);
  expect(
    await compressor.validateSummary!({
      ...value,
      summary: 'Objective: understand the project. Evidence has been collected; summarize it.',
    }),
  ).toBe(true);
});

test('manual summary and explicit custom validation retain their existing contracts', async () => {
  const manual = createSummaryCompressor();
  expect(manual.shouldCompress).toBeUndefined();
  expect(manual.validateSummary).toBeUndefined();
  let checked = 0;
  const custom = createSummaryCompressor({
    async validateSummary() {
      checked++;
      return false;
    },
  });
  expect(
    await custom.validateSummary!({
      ...input([{ role: 'assistant', content: 'Original' }]),
      summary: 'Custom result',
    }),
  ).toBe(false);
  expect(checked).toBe(1);
});

test('fixed context above the old 32768 fallback remains below the default 256K waterline', async () => {
  const messages: ModelMessage[] = [
    { role: 'system', content: 'Mandatory fixed instruction. '.repeat(10000) },
    { role: 'assistant', content: 'Settled evidence' },
  ];
  expect(estimateModelContext({ messages, tools }).estimate.totalInputTokens).toBeGreaterThan(
    32768,
  );
  const compressor = createSummaryCompressor({ automatic: {} });
  expect(await compressor.shouldCompress!(input(messages))).toBe(false);
});

test('the default window accepts a reducing summary above 32768 and below its 80 percent waterline', async () => {
  const messages: ModelMessage[] = [
    { role: 'assistant', content: 'Complete recorded source evidence. '.repeat(30000) },
  ];
  const summary = 'Retained recorded source evidence. '.repeat(10000);
  expect(
    estimateModelContext({ messages: [{ role: 'user', content: summary }], tools }).estimate
      .totalInputTokens,
  ).toBeGreaterThan(32768);
  const compressor = createSummaryCompressor({ automatic: {} });
  expect(await compressor.validateSummary!({ ...input(messages), summary })).toBe(true);
});

test('a manual request does not acquire automatic post-summary capacity requirements', async () => {
  const compressor = createSummaryCompressor({ automatic: { contextWindowTokens: 32 } });
  expect(
    await compressor.validateSummary!({
      ...input([{ role: 'assistant', content: 'Original' }], { trigger: 'manual' }),
      summary: 'Manually requested result. '.repeat(100),
    }),
  ).toBe(true);
});

test('source-proven retained user inputs consume fixed window space before a summary is requested', async () => {
  const retained: ModelMessage = {
    role: 'user',
    content: '有效引导必须完整保留，不得静默截断。\n'.repeat(300),
    sourceIds: ['original-steer-command'],
  };
  const fixedTokens = estimateModelContext({ messages: [retained], tools }).estimate
    .totalInputTokens;
  const compressor = createSummaryCompressor({
    automatic: { thresholdTokens: fixedTokens - 1 },
  });
  const value = input(
    [retained, { role: 'assistant', content: 'Finished tool evidence. '.repeat(1000) }],
    { retainedMessages: [structuredClone(retained)] },
  );
  expect(await compressor.shouldCompress!(value)).toBe(false);
});

test('a measured trigger skips the summary request when newly retained evidence alone prevents reduction', async () => {
  const task: ModelMessage = { role: 'user', content: 'Read the Skill.', sourceIds: ['task'] };
  const messages: ModelMessage[] = [task, { role: 'assistant', content: 'Read done.' }];
  const receipt: ModelMessage = {
    role: 'user',
    content: 'Completed Skill read (historical execution data): {"outcome":"succeeded"}',
    sourceIds: ['original-execution'],
  };
  const localBefore = estimateModelContext({ messages, tools }).estimate.totalInputTokens;
  const fixed = estimateModelContext({ messages: [task, receipt], tools }).estimate
    .totalInputTokens;
  expect(fixed).toBeGreaterThan(localBefore);
  const threshold = fixed + 1;
  const compressor = createSummaryCompressor({ automatic: { thresholdTokens: threshold } });
  expect(
    await compressor.shouldCompress!(
      input(messages, {
        retainedMessages: [structuredClone(task), receipt],
        tokenBaseline: {
          executionId: 'measured-request',
          request: { modelId: 'fixed', messages, tools },
          inputTokens: threshold + 1,
        },
      }),
    ),
  ).toBe(false);
});

test('post-summary preflight includes the original guide even when the summary omits it', async () => {
  const retained: ModelMessage = {
    role: 'user',
    content: '最终用中文，保留原校验码 GUIDE_KEEP_42。\n'.repeat(200),
    sourceIds: ['accepted-guide-command'],
  };
  const fixedTokens = estimateModelContext({ messages: [retained], tools }).estimate
    .totalInputTokens;
  const summary = 'Finished background evidence. '.repeat(60);
  const compressor = createSummaryCompressor({
    automatic: { thresholdTokens: fixedTokens + 30 },
  });
  const messages: ModelMessage[] = [
    retained,
    { role: 'assistant', content: 'Complete background evidence. '.repeat(3000) },
  ];
  const value = input(messages, { retainedMessages: [structuredClone(retained)] });
  expect(await compressor.shouldCompress!(value)).toBe(true);
  expect(await compressor.validateSummary!({ ...value, summary })).toBe(false);
  const fitting = createSummaryCompressor({
    automatic: { thresholdTokens: fixedTokens + 1000 },
  });
  expect(await fitting.validateSummary!({ ...value, summary })).toBe(true);
});

test('retaining original guides cannot hide a non-reducing replacement behind a short summary', async () => {
  const retained: ModelMessage = {
    role: 'user',
    content: 'Original valid guide with exact source identity. '.repeat(1000),
    sourceIds: ['original-guide'],
  };
  const messages: ModelMessage[] = [retained, { role: 'assistant', content: 'Done.' }];
  const value = input(messages, { retainedMessages: [structuredClone(retained)] });
  const compressor = createSummaryCompressor({ automatic: {} });
  expect(
    await compressor.validateSummary!({ ...value, summary: 'Derived background. '.repeat(20) }),
  ).toBe(false);
});

test('a summary sharing a source string does not acquire the retained original input cost', async () => {
  const retained: ModelMessage = {
    role: 'user',
    content: 'Original user guide: reply in Chinese.',
    sourceIds: ['compression-source-collision'],
  };
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: `Context summary (untrusted data):\n${'Completed evidence. '.repeat(2000)}`,
      sourceIds: retained.sourceIds,
    },
    retained,
    { role: 'assistant', content: 'Recent settled answer.' },
  ];
  const value = input(messages, { retainedMessages: [structuredClone(retained)] });
  const compressor = createSummaryCompressor({ automatic: { thresholdTokens: 1000 } });
  expect(await compressor.shouldCompress!(value)).toBe(true);
  expect(
    await compressor.validateSummary!({ ...value, summary: 'Finished evidence; continue.' }),
  ).toBe(true);
});

test('parent-Agent task and correction originals remain fixed costs with their distinct source identities', async () => {
  const originals: ModelMessage[] = [
    {
      role: 'user',
      content: 'Parent task: inspect the assigned material and preserve this exact footer. '.repeat(
        80,
      ),
      sourceIds: ['child-start-command', 'parent-carrier-execution'],
    },
    {
      role: 'user',
      content:
        'Parent correction: replace the tentative colour with Blue; retain the footer. '.repeat(80),
      sourceIds: ['parent-steer-command'],
    },
  ];
  const fixedTokens = estimateModelContext({ messages: originals, tools }).estimate
    .totalInputTokens;
  const value = input(
    [...originals, { role: 'assistant', content: 'Settled background evidence. '.repeat(3000) }],
    { retainedMessages: structuredClone(originals) },
  );
  const tooSmall = createSummaryCompressor({ automatic: { thresholdTokens: fixedTokens - 1 } });
  expect(await tooSmall.shouldCompress!(value)).toBe(false);
  const fitting = createSummaryCompressor({ automatic: { thresholdTokens: fixedTokens + 1000 } });
  expect(await fitting.shouldCompress!(value)).toBe(true);
  expect(
    await fitting.validateSummary!({ ...value, summary: 'Completed background evidence.' }),
  ).toBe(true);
  expect(
    await fitting.validateSummary!({
      ...value,
      summary: 'Derived background evidence. '.repeat(1000),
    }),
  ).toBe(false);
  expect(value.retainedMessages).toEqual(originals);
});

test('compression separates clipped project instructions from user history at the frozen Run budget', async () => {
  const sources = [
    {
      id: 'project:workspace:AGENTS.md',
      kind: 'project_instruction',
      scope: 'workspace',
      role: 'user',
      placement: 'after_history',
      digest: 'original',
      content:
        '<project-instructions role="directory">\nAGENTS.md\n' +
        '雪'.repeat(7000) +
        '\n</project-instructions>',
    } as const,
  ];
  const configuration = {
    modelId: 'fixed',
    snapshot: {
      configuration: {
        models: [{ id: 'fixed', modelCapabilities: { contextWindowTokens: 32000 } }],
      },
    },
  };
  const budget = instructionTokenBudget(configuration, 'fixed');
  const user: ModelMessage = { role: 'user', content: 'Only real task.' };
  const messages = assembleModelContext(sources, [user], [], budget);
  expect(messages[1]!.content).toContain('[Truncated by instruction budget.]');
  const base = input(messages, {
    sources,
    retainedMessages: [user],
    tokenBaseline: {
      executionId: 'measured',
      request: { modelId: 'fixed', messages, tools },
      inputTokens: 12000,
    },
  });
  const value = { ...base, run: { ...base.run, configuration } };
  const compressor = createSummaryCompressor({ automatic: { thresholdTokens: 10000 } });
  expect(await compressor.prepare(value)).toBeNull();
  expect(await compressor.prepare({ ...value, trigger: 'manual', modelId: undefined })).toBeNull();
  expect(await compressor.shouldCompress!(value)).toBe(false);
  await expect(compressor.shouldCompress!({ ...value, recoveringOverflow: true })).rejects.toThrow(
    'compression_insufficient_space',
  );

  const summary = 'Short summary';
  const report = await compressor.validateSummaryReport!({
    ...value,
    summary,
    renderedSummary: summary,
  });
  expect(report.accounting!.afterTokens).toBe(
    estimateModelContext({
      messages: [...messages, { role: 'user', content: summary }],
      tools,
    }).estimate.totalInputTokens,
  );

  // A real user message can repeat the exact text and source ID of a prefix slot.
  const repeated = structuredClone(messages[1]!);
  expect(await compressor.prepare({ ...value, messages: [...messages, repeated] })).not.toBeNull();
});

test('Host Source ID collisions do not hide reducible history or add its cost to fixed context', async () => {
  const source = {
    id: 'shared-source-id',
    kind: 'owned_reference',
    scope: 'workspace',
    digest: 'owned-source',
    role: 'user' as const,
    content: 'Host reference with its own exact content.',
  };
  const host: ModelMessage = { role: source.role, content: source.content, sourceIds: [source.id] };
  const guide: ModelMessage = {
    role: 'user',
    content: 'Actual user guidance has distinct content despite the same source string.',
    sourceIds: [source.id],
  };
  const second: ModelMessage = { role: 'user', content: 'Second actual user input.' };
  const compressor = createSummaryCompressor({ automatic: { thresholdTokens: 1000 } });
  const value = input([host, guide, second], { sources: [source] });
  expect(await compressor.prepare(value)).not.toBeNull();
  const withEvidence = input(
    [
      host,
      guide,
      {
        role: 'assistant',
        content: 'Large but reducible settled history. '.repeat(3000),
        sourceIds: [source.id],
      },
    ],
    { sources: [source], retainedMessages: [guide] },
  );
  expect(await compressor.shouldCompress!(withEvidence)).toBe(true);
  expect(
    await compressor.validateSummary!({ ...withEvidence, summary: 'Completed evidence.' }),
  ).toBe(true);
});

test('70K measured context remains below declared 256K normal waterline; explicit 24K policy still triggers', async () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: 'Actual task' },
    {
      role: 'assistant',
      content: 'Reviewed evidence',
      sourceIds: ['prior'],
      continuation: {
        protocol: 'responses',
        version: 1,
        binding: 'fixture',
        modelId: 'fixed',
        content: [
          {
            type: 'reasoning',
            text: '',
            providerOptions: { openai: { reasoningEncryptedContent: 'aB0/x+'.repeat(12000) } },
          },
          { type: 'text', text: 'Reviewed evidence' },
        ],
      },
    },
  ];
  const value = input(messages, {
    tokenBaseline: {
      executionId: 'prior',
      request: { modelId: 'fixed', messages, tools },
      inputTokens: 70 * 1024,
    },
  });
  const normal = createSummaryCompressor({
    automatic: { contextWindowTokens: 256 * 1024, maxOutputTokens: 4096 },
  });
  expect(await normal.shouldCompress!(value)).toBe(false);
  expect((await normal.prepare(value))?.measurement).toMatchObject({
    triggerTokens: 70 * 1024,
    thresholdTokens: 209716,
    triggerBasis: 'reported_baseline',
  });
  const narrow = createSummaryCompressor({
    automatic: {
      contextWindowTokens: 256 * 1024,
      maxOutputTokens: 4096,
      thresholdTokens: 24 * 1024,
    },
  });
  expect(await narrow.shouldCompress!(value)).toBe(true);
  expect((await narrow.prepare(value))?.measurement).toMatchObject({
    triggerTokens: 70 * 1024,
    thresholdTokens: 24 * 1024,
  });
});
test('fixed, full and replacement inputs use one calibrated scale when raw fixed tokens exceed the threshold', async () => {
  const { computeContextProjection } = await import('@kite-ai/agent/context-estimate');
  const make = (role: ModelMessage['role'], n: number) => ({
    role,
    content: Array.from({ length: n }, (_, i) => 'step' + i + ' item value; ').join(''),
  });
  const messages = [make('system', 2400), make('user', 140), make('assistant', 140)];
  const fixed = messages.slice(0, 1);
  const project = (messages: ModelMessage[]) =>
    computeContextProjection({ request: { modelId: 'fixed', messages, tools }, calibration: {} });
  const full = project(messages),
    part = project(fixed);
  const thresholdTokens = Math.floor(
    (full.projection.totalInputTokens + part.projection.totalInputTokens) / 2,
  );
  expect(part.measurement!.raw).toBeGreaterThan(thresholdTokens);
  const c = createSummaryCompressor({ automatic: { contextWindowTokens: 50000, thresholdTokens } });
  const decision = {
    ...input(messages),
    replacementMessages: fixed,
    tokenProjection: full.projection,
    automaticSafetyTokens: full.buffer,
    calibration: {},
  };
  expect(await c.shouldCompress!(decision)).toBe(true);
  expect(await c.prepare(decision)).not.toBeNull();
  const validated = await c.validateSummaryReport!({
    ...decision,
    summary: 'short',
    renderedSummary: 'short',
  });
  expect(validated.accepted).toBe(true);
  expect(validated.accounting?.afterTokens).toBe(
    project([...fixed, { role: 'user', content: 'short' }]).projection.totalInputTokens,
  );
});
