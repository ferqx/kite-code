import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAskUserExtension } from '@kite-ai/agent/ask-user';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { QuestionCancelledError } from '../../../src/execution/interactions';
import { openSqliteStore } from '../../../src/sqlite';
import { AgentError, type InteractionRecord } from '../../../src/storage/types';

const question: { question: string; options: Record<string, Json>[] } = {
  question: '  Which approach?  ',
  options: [
    { label: '  First  ', description: '  First explanation  ' },
    { label: 'Second', description: 'Second explanation' },
    { label: 'Third', description: 'Third explanation' },
  ],
};
const input = { questions: [question] };
const tool = createAskUserExtension().tools![0]!;
const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
async function eventually<T>(read: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + 5000;
  while (true) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() >= deadline) throw new Error('timed_out');
    await Bun.sleep(10);
  }
}
async function fixture(
  arguments_: Json = input,
  generic = false,
  holdSecondModel = false,
  legacyGroupedCard = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-ask-user-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'new' });
  const model = createFixedModel([
    [
      {
        type: 'tool_call',
        id: 'ask-call',
        name: generic ? 'fixture_question' : 'ask_user',
        arguments: JSON.stringify(arguments_),
      },
      { ...finish, reason: 'tool_calls' },
    ],
    [finish],
    [finish],
  ]);
  const stream = model.stream.bind(model);
  if (holdSecondModel) {
    model.stream = async function* (request, options) {
      for await (const event of stream(request, options)) {
        if (model.requests.length === 2) {
          await new Promise<void>((resolve) => {
            if (options.signal.aborted) resolve();
            else options.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          options.signal.throwIfAborted();
        }
        yield event;
      }
    };
  }
  // Exercise legacy scalar receipts through today's Store without changing production dispatch.
  const ask = createAskUserExtension();
  const askExtension = legacyGroupedCard
    ? {
        ...ask,
        tools: ask.tools!.map((tool) => ({
          ...tool,
          execute(input: Json, context: ToolContext) {
            const { postQuestions: _newGroupTransport, ...legacy } = context;
            return tool.execute(input, legacy);
          },
        })),
      }
    : ask;
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    modelConcurrency: 1,
    processConcurrency: 1,
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    extensions: generic
      ? [
          {
            id: 'fixture',
            version: '1',
            apiMajor: 1,
            tools: [
              {
                ...tool,
                id: 'fixture.question',
                model: { name: 'fixture_question', snakeCase: true },
              },
            ],
          },
        ]
      : [askExtension],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'test',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 's',
    subjectId: 'owner',
  });
  await runtime.submitCommand({
    expectedStoreId,
    commandId: 'work',
    sessionId: 's',
    subjectId: 'owner',
    request: { kind: 'run.start', content: 'ask' },
  });
  const interactions = () => runtime.listInteractions({ expectedStoreId, sessionId: 's' });
  return {
    root,
    runtime,
    store,
    model,
    expectedStoreId,
    interactions,
    pending: () =>
      eventually(
        async () =>
          (await interactions()).interactions.find((record) => record.state === 'pending') ?? null,
      ),
    answer: (record: InteractionRecord, answers: Json, commandId = 'answer') =>
      runtime.answerInteraction({
        expectedStoreId,
        commandId,
        presentationSessionId: record.presentationSessionId,
        interactionId: record.id,
        expectedRevision: record.revision,
        subjectId: 'owner',
        answer: { kind: 'question', answers },
      }),
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function expectPosted(f: Awaited<ReturnType<typeof fixture>>, record: InteractionRecord) {
  const execution = await f.store.getExecution(record.executionId);
  const details = { status: 'pending', interactionId: record.id };
  expect(execution).toMatchObject({
    status: 'succeeded',
    result: {
      outcome: 'succeeded',
      details,
      content: JSON.stringify({ interactionId: record.id, status: 'pending' }),
    },
  });
}
async function expectReply(
  f: Awaited<ReturnType<typeof fixture>>,
  record: InteractionRecord,
  expected: Record<string, Json>,
) {
  await expectPosted(f, record);
  const replies = (await f.store.listMessages('s')).filter(
    ({ inputKind }) => inputKind === 'interaction.answer',
  );
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ role: 'user', runId: record.runId });
  const body = JSON.parse(replies[0]!.content);
  expect(body).toMatchObject({ kind: 'ask_user.reply', interactionId: record.id, ...expected });
  const accepted = f.model.requests.flatMap(({ messages }) =>
    messages.filter(({ role, content }) => role === 'user' && content === replies[0]!.content),
  );
  expect(accepted).toHaveLength(1);
}

test('pure ordinary leaf publishes only builtin.ask-user@1 and ask_user@1', () => {
  expect(createAskUserExtension()).toMatchObject({
    id: 'builtin.ask-user',
    version: '1',
    apiMajor: 1,
  });
  expect(createAskUserExtension().tools?.map((item) => [item.id, item.version])).toEqual([
    ['ask_user', '1'],
  ]);
  expect(createAskUserExtension().jobs).toBeUndefined();
});

test('canonical parser rejects removed fields, invalid cardinality, whitespace, duplicate recommendation and inherited required values before asking', async () => {
  let calls = 0;
  const context = {
    async requestInput() {
      calls++;
      return {};
    },
  } as unknown as ToolContext;
  const invalid: Json[] = [
    { questions: [] },
    { questions: [question, question, question, question] },
    { question: 'old', options: question.options },
    { questions: [question], id: 'old' },
    { questions: [{ ...question, id: 'q' }] },
    {
      questions: [
        {
          ...question,
          options: [{ label: 'A', description: 'a', id: 'old' }, ...question.options.slice(1)],
        },
      ],
    },
    { questions: [{ ...question, allowFreeText: true }] },
    { questions: [{ ...question, multiple: 'true' }] },
    { questions: [{ ...question, question: '  ' }] },
    { questions: [{ ...question, options: null }] },
    { questions: [{ ...question, options: ['Train', '  '] }] },
    { questions: [{ ...question, options: ['Train', 7] }] },
    { questions: [{ ...question, options: 'Train' }] },
    {
      questions: [
        { ...question, options: [{ label: 'A', description: ' ' }, ...question.options.slice(1)] },
      ],
    },
    {
      questions: [
        {
          ...question,
          options: question.options.map((option) => ({ ...option, recommended: true })),
        },
      ],
    },
    Object.create({ questions: [question] }) as Json,
  ];
  for (const value of invalid)
    expect(await tool.execute(value, context)).toEqual({
      outcome: 'failed',
      content: 'invalid_ask_user_arguments',
    });
  expect(calls).toBe(0);
});

test('accepted answer validation reads only own exact keys and preserves free text rather than treating it as an option ID', async () => {
  for (const answers of [
    {},
    { q1: 'unknown' },
    { q1: 'q1-o1', q2: 'q2-o1' },
    { q1: { text: ' ' } },
    { q1: { text: 'answer', extra: true } },
    Object.create({ q1: 'q1-o1' }) as Json,
    { q1: Object.create({ text: 'answer' }) } as Json,
  ]) {
    await expect(
      tool.execute(input, { requestInput: async () => answers } as unknown as ToolContext),
    ).rejects.toThrow();
  }
  const text = '  q1-o1\n雪\r\n  ';
  expect(
    (
      await tool.execute(input, {
        requestInput: async () => ({ q1: { text } }),
      } as unknown as ToolContext)
    ).details,
  ).toEqual({ answer: text, answers: { q1: text } });
});

test('legacy grouped card: real Core/SQLite asks all questions in one original interaction and returns semantic labels plus full free text', async () => {
  const f = await fixture(
    {
      questions: [
        question,
        {
          ...question,
          question: 'Other decision?',
          options: [
            { ...question.options[0]!, recommended: false },
            ...question.options.slice(1),
            { label: 'Fourth', description: 'Fourth explanation', recommended: true },
          ],
        },
        { ...question, question: 'Third?' },
      ],
    },
    false,
    false,
    true,
  );
  try {
    const record = await f.pending();
    expect(record.kind).toBe('question');
    expect(record.request).toMatchObject({
      recommendedOptions: { q2: 'q2-o4' },
      schema: {
        oneOf: [
          {
            required: ['q1', 'q2', 'q3'],
            additionalProperties: false,
            properties: {
              q1: {
                title: 'Which approach?',
                anyOf: [
                  {
                    const: 'q1-o1',
                    title: 'First',
                    description: 'First explanation',
                  },
                  {
                    const: 'q1-o2',
                    title: 'Second',
                    description: 'Second explanation',
                  },
                  {
                    const: 'q1-o3',
                    title: 'Third',
                    description: 'Third explanation',
                  },
                  {
                    type: 'object',
                    properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
                    required: ['text'],
                    additionalProperties: false,
                  },
                ],
              },
            },
          },
          { const: null, title: 'Cancel answering' },
        ],
      },
    });
    for (const [index, answers] of (
      [
        { q1: 'unknown', q2: 'q2-o1', q3: 'q3-o1' },
        { q1: 'q1-o1' },
        { q1: 'q1-o1', q2: 'q2-o1', q3: 'q3-o1', extra: 'no' },
        { q1: { text: 'value', extra: true }, q2: 'q2-o1', q3: 'q3-o1' },
        { q1: { text: ' \t\r\n ' }, q2: 'q2-o1', q3: 'q3-o1' },
      ] as Json[]
    ).entries()) {
      let error: unknown;
      try {
        await f.answer(record, answers, `invalid-${index}`);
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({ code: 'interaction_answer_invalid' });
      const pending = await f.runtime.getInteraction({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        interactionId: record.id,
      });
      expect(pending?.state).toBe('pending');
      expect(pending?.revision).toBe(record.revision);
      expect(pending?.answer).toBeNull();
    }
    const free = '  q1-o1\n雪\r\n  ';
    await f.answer(record, { q1: 'q1-o2', q2: 'q2-o4', q3: { text: free } });
    await f.runtime.waitForCommand('work');
    await expectReply(f, record, {
      status: 'answered',
      questions: [
        { questionId: 'q1', question: 'Which approach?', answer: 'Second' },
        { questionId: 'q2', question: 'Other decision?', answer: 'Fourth' },
        { questionId: 'q3', question: 'Third?', answer: { text: free } },
      ],
    });
    expect((await f.interactions()).interactions).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 10000);

test('legacy grouped card: mixed selection modes save distinct IDs and deliver the selected labels to the Model', async () => {
  const multiple = { ...question, multiple: true };
  const f = await fixture(
    {
      questions: [
        { ...question, question: 'Which approach?：' },
        { ...multiple, question: 'Which approach?: ：' },
        multiple,
      ],
    },
    false,
    false,
    true,
  );
  try {
    const record = await f.pending();
    const invalid: Json[] = [
      [],
      ['q2-o1', 'q2-o1'],
      ['q2-o9'],
      'q2-o1',
      { choices: ['q2-o1'], text: ' \n ' },
      { choices: ['q2-o1', 'q2-o1'], text: 'Additional' },
      { choices: ['q2-o9'], text: 'Additional' },
      { choices: ['q2-o1'] },
    ];
    for (const [index, q2] of invalid.entries()) {
      let error: unknown;
      try {
        await f.answer(
          record,
          { q1: 'q1-o2', q2, q3: { text: 'Other' } },
          `invalid-multi-${index}`,
        );
      } catch (cause) {
        error = cause;
      }
      expect(error).toMatchObject({ code: 'interaction_answer_invalid' });
    }
    const text = '  附加🪁： :原文\n第二行  ';
    const answers = {
      q1: 'q1-o2',
      q2: { choices: ['q2-o3', 'q2-o1'], text },
      q3: { text: 'Only custom' },
    };
    await f.answer(record, answers);
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect((await f.interactions()).interactions[0]?.answer).toEqual({ kind: 'question', answers });
    await expectReply(f, record, {
      status: 'answered',
      questions: [
        { questionId: 'q1', answer: 'Second' },
        { questionId: 'q2', answer: { choices: ['Third', 'First'], text } },
        { questionId: 'q3', answer: { text: 'Only custom' } },
      ],
    });
  } finally {
    await f.close();
  }
}, 10000);

test('legacy grouped card: string labels and descriptive choices share stable IDs without a 3–4 choice constraint', async () => {
  const f = await fixture(
    {
      questions: [
        { question: 'One?', options: ['Only'] },
        { question: 'Transit?', options: [' Train ', 'Bus'] },
        {
          question: 'Colors?',
          multiple: true,
          options: [
            'Red',
            'Blue',
            'Jade',
            'Amber',
            { label: ' Purple ', description: ' Deep shade ', recommended: true },
            'Violet',
          ],
        },
      ],
    },
    false,
    false,
    true,
  );
  try {
    const record = await f.pending();
    expect(record.request).toMatchObject({
      recommendedOptions: { q3: 'q3-o5' },
      schema: {
        oneOf: [
          {
            properties: {
              q1: { anyOf: [{ const: 'q1-o1', title: 'Only' }, expect.any(Object)] },
              q2: {
                anyOf: [
                  { const: 'q2-o1', title: 'Train' },
                  { const: 'q2-o2', title: 'Bus' },
                  expect.any(Object),
                ],
              },
              q3: {
                anyOf: [
                  {
                    maxItems: 6,
                    items: {
                      oneOf: [
                        { const: 'q3-o1', title: 'Red' },
                        { const: 'q3-o2', title: 'Blue' },
                        { const: 'q3-o3', title: 'Jade' },
                        { const: 'q3-o4', title: 'Amber' },
                        { const: 'q3-o5', title: 'Purple', description: 'Deep shade' },
                        { const: 'q3-o6', title: 'Violet' },
                      ],
                    },
                  },
                  expect.any(Object),
                ],
              },
            },
          },
          { const: null },
        ],
      },
    });
    expect(JSON.stringify(record.request)).not.toContain('"title":"Train","description"');
    const answers = { q1: 'q1-o1', q2: 'q2-o2', q3: ['q3-o6', 'q3-o5'] };
    await f.answer(record, answers);
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect((await f.interactions()).interactions[0]?.answer).toEqual({ kind: 'question', answers });
    await expectReply(f, record, {
      status: 'answered',
      questions: [
        { questionId: 'q1', answer: 'Only' },
        { questionId: 'q2', answer: 'Bus' },
        { questionId: 'q3', answer: ['Violet', 'Purple'] },
      ],
    });
  } finally {
    await f.close();
  }
}, 10000);

test('legacy grouped card: omitted and empty options create text-only fields that save complete original answers', async () => {
  const f = await fixture(
    {
      questions: [
        { question: 'What happened?' },
        { question: 'Where?', options: [], multiple: true },
      ],
    },
    false,
    false,
    true,
  );
  try {
    const record = await f.pending();
    const field = {
      type: 'object',
      properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
      required: ['text'],
      additionalProperties: false,
    };
    expect(record.request).toMatchObject({
      recommendedOptions: {},
      schema: {
        oneOf: [
          {
            properties: {
              q1: { title: 'What happened?', ...field },
              q2: { title: 'Where?', ...field },
            },
          },
          { const: null },
        ],
      },
    });
    const invalid: Json[] = ['q1-o1', { text: ' \n ' }, { text: 'x', choices: [] }];
    for (const [index, q1] of invalid.entries()) {
      let error: unknown;
      try {
        await f.answer(record, { q1, q2: { text: 'Somewhere' } }, `invalid-text-${index}`);
      } catch (cause) {
        error = cause;
      }
      expect(error).toMatchObject({ code: 'interaction_answer_invalid' });
    }
    expect(await f.pending()).toMatchObject({ id: record.id, revision: record.revision });
    const original = '  原文🧭\n第二行  ';
    const answers = { q1: { text: original }, q2: { text: 'q2-o1' } };
    await f.answer(record, answers);
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect((await f.interactions()).interactions[0]?.answer).toEqual({ kind: 'question', answers });
    await expectReply(f, record, {
      status: 'answered',
      questions: [
        { questionId: 'q1', answer: { text: original } },
        { questionId: 'q2', answer: { text: 'q2-o1' } },
      ],
    });
    expect((await f.store.getRun(record.runId!))?.status).toBe('completed');
  } finally {
    const pending = (await f.interactions()).interactions.find((item) => item.state === 'pending');
    if (pending) await f.answer(pending, null, 'cleanup-answer');
    await f.close();
  }
}, 10000);

test('skipping the original async question saves null without a user message or model dispatch', async () => {
  const f = await fixture({ questions: [{ question: 'What happened?' }] });
  try {
    const card = await f.pending();
    const receipt = await f.answer(card, null);
    expect(receipt.status).toBe('applied');
    expect(receipt.receipt).toMatchObject({
      outcome: 'answer_saved',
      interactionId: card.id,
      cancelled: false,
    });
    await f.runtime.waitForCommand('work');
    expect(receipt.receipt).not.toHaveProperty('deliveryCommandId');
    expect(await f.answer(card, null)).toEqual(receipt);
    await expectPosted(f, card);
    expect(f.model.requests).toHaveLength(2);
    expect(
      (await f.store.listMessages('s')).some(({ inputKind }) => inputKind === 'interaction.answer'),
    ).toBe(false);
    expect((await f.store.getView('s')).runs).toHaveLength(1);
    const original = (await f.interactions()).interactions;
    expect(original).toHaveLength(1);
    expect(original[0]).toMatchObject({
      id: card.id,
      runId: card.runId,
      state: 'answered',
      acceptedDecisionRevision: '2',
      answer: { kind: 'question', answers: null },
    });
    expect((await f.store.getRun(card.runId!))?.status).toBe('completed');
    expect(
      (await f.store.listExecutions('s'))
        .filter((execution) => execution.kind === 'model')
        .every((execution) => execution.runId === card.runId),
    ).toBe(true);
  } finally {
    await f.close();
  }
}, 10000);

test('cancelling an exact still-running generic Question Execution preserves the root Run and its cancelled Tool result', async () => {
  const f = await fixture(input, true);
  try {
    const card = await f.pending();
    await f.runtime.cancelExecution({
      expectedStoreId: f.expectedStoreId,
      commandId: 'cancel-question',
      sessionId: 's',
      subjectId: 'owner',
      executionId: card.executionId,
    });
    await f.runtime.waitForCommand('work');
    const execution = await f.store.getExecution(card.executionId);
    expect(execution?.status).toBe('cancelled');
    expect(execution?.result).toEqual({
      outcome: 'cancelled',
      content: 'execution_cancel_requested',
    });
    expect((await f.interactions()).interactions).toHaveLength(1);
    expect((await f.interactions()).interactions[0]?.state).toBe('cancelled');
    expect((await f.store.getRun(card.runId!))?.status).toBe('completed');
    expect(f.model.requests).toHaveLength(2);
    expect(
      f.model.requests[1]!.messages.filter((m) => m.role === 'tool').map((m) => m.content),
    ).toEqual([expect.stringContaining('The operation was cancelled.')]);
  } finally {
    await f.close();
  }
}, 10000);

test('stopping the root Run cancels its unanswered card without rewriting the posted Tool receipt', async () => {
  const f = await fixture(input, false, true);
  try {
    const record = await f.pending();
    await eventually(async () => (f.model.requests.length === 2 ? true : null));
    await f.runtime.cancelCommand({
      expectedStoreId: f.expectedStoreId,
      commandId: 'cancel',
      sessionId: 's',
      subjectId: 'owner',
      targetCommandId: 'work',
    });
    await f.runtime.waitForCommand('work');
    await expectPosted(f, record);
    expect((await f.interactions()).interactions[0]?.state).toBe('cancelled');
    const late = await f.answer(record, null);
    expect(late.receipt).toMatchObject({ cancelled: true });
    expect((late.receipt as Record<string, Json>).deliveryCommandId).toBeUndefined();
    expect((await f.store.getView('s')).runs).toHaveLength(1);
    expect((await f.interactions()).interactions).toHaveLength(1);
    expect(
      (await f.store.listMessages('s')).filter(
        ({ inputKind }) => inputKind === 'interaction.answer',
      ),
    ).toHaveLength(0);
    expect(f.model.requests).toHaveLength(2);
    await f.runtime.close();
    const cold = await openSqliteStore({ dataRoot: join(f.root, 'data'), profile: 'new' });
    try {
      expect((await cold.getExecution(record.executionId))?.result).toMatchObject({
        outcome: 'succeeded',
        details: { status: 'pending', interactionId: record.id },
      });
      expect(
        (
          await cold.getInteraction({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            interactionId: record.id,
          })
        )?.state,
      ).toBe('cancelled');
      expect(f.model.requests).toHaveLength(2);
    } finally {
      await cold.close();
    }
  } finally {
    await f.close();
  }
}, 10000);

test('real canonical-invalid zero questions are rejected before any original question is registered', async () => {
  const f = await fixture({ questions: [] });
  try {
    await f.runtime.waitForCommand('work');
    expect((await f.interactions()).interactions).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 10000);

test('omitted recommendations keep all original labels without marking an option', async () => {
  let request: Json | undefined;
  const response = await tool.execute(
    {
      questions: [
        {
          question: 'Choice?',
          options: [
            { label: 'A', description: 'a' },
            { label: 'B', description: 'b' },
            { label: 'C', description: 'c' },
          ],
        },
      ],
    },
    {
      async requestInput(value: Json) {
        request = value;
        return { q1: 'q1-o2' };
      },
    } as unknown as ToolContext,
  );
  expect(request).toEqual({
    recommendedOptions: {},
    schema: {
      oneOf: [
        {
          type: 'object',
          properties: {
            q1: {
              title: 'Choice?',
              anyOf: [
                { const: 'q1-o1', title: 'A', description: 'a' },
                { const: 'q1-o2', title: 'B', description: 'b' },
                { const: 'q1-o3', title: 'C', description: 'c' },
                {
                  type: 'object',
                  properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
                  required: ['text'],
                  additionalProperties: false,
                },
              ],
            },
          },
          required: ['q1'],
          additionalProperties: false,
        },
        {
          const: null,
          title: 'Cancel answering',
          description: 'Leave these questions unanswered and continue the current task.',
        },
      ],
    },
  });
  expect(response.details).toEqual({ answer: 'B', answers: { q1: 'B' } });
});

test('only the exact original cancel_requested exception becomes a cancelled result; unrelated aborts still throw', async () => {
  const controller = new AbortController();
  const exact = new AgentError('cancel_requested');
  controller.abort(exact);
  const context = (error: unknown) =>
    ({
      signal: controller.signal,
      async requestInput() {
        throw error;
      },
    }) as unknown as ToolContext;
  expect(await tool.execute(input, context(exact))).toEqual({
    outcome: 'cancelled',
    content: 'cancel_requested',
  });
  for (const other of [
    new AgentError('cancel_requested'),
    new AgentError('execution_cancel_requested'),
    new AgentError('service_shutdown'),
    new Error('unrelated'),
  ]) {
    let thrown: unknown;
    try {
      await tool.execute(input, context(other));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(other);
  }
});

test('a confirmed question execution error is returned as the original tool result', async () => {
  const tool = createAskUserExtension().tools![0]!;
  const context = {
    signal: new AbortController().signal,
    requestInput: async () => {
      throw new AgentError('interaction_answer_invalid');
    },
  } as unknown as ToolContext;
  expect(await tool.execute({ questions: [question] }, context)).toEqual({
    outcome: 'failed',
    content: 'interaction_answer_invalid',
  });
});

test('saved Question cancellation evidence must match this exact current Tool and Run', async () => {
  const record = {
    kind: 'question',
    state: 'cancelled',
    sessionId: 's',
    executionId: 'e',
    runId: 'r',
  } as InteractionRecord;
  const context = {
    sessionId: 's',
    executionId: 'e',
    runId: 'r',
    signal: new AbortController().signal,
    async requestInput() {
      throw new QuestionCancelledError(record);
    },
  } as unknown as ToolContext;
  expect(await tool.execute(input, context)).toEqual({
    outcome: 'cancelled',
    content: 'execution_cancel_requested',
  });
  for (const wrong of [
    { sessionId: 'other' },
    { executionId: 'sibling' },
    { runId: 'other' },
    { kind: 'approval' },
    { state: 'pending' },
  ]) {
    const error = new QuestionCancelledError({ ...record, ...wrong } as InteractionRecord);
    await expect(
      tool.execute(input, {
        ...context,
        async requestInput() {
          throw error;
        },
      }),
    ).rejects.toBe(error);
  }
});

test('a non-boolean recommendation fails public schema with zero questions and allows the next Model response', async () => {
  const f = await fixture({
    questions: [
      {
        ...question,
        options: [{ ...question.options[0]!, recommended: 'yes' }, ...question.options.slice(1)],
      },
    ],
  });
  try {
    await f.runtime.waitForCommand('work');
    const execution = (await f.store.listExecutions('s')).find(
      (value) => value.definitionId === 'ask_user',
    );
    expect(execution?.status).toBe('failed');
    expect(execution?.result).toMatchObject({
      outcome: 'failed',
      details: { code: 'invalid_tool_arguments' },
    });
    expect((await f.interactions()).interactions).toHaveLength(0);
    expect(f.model.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 10000);
