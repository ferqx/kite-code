import { expect, test } from 'bun:test';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { editInline } from '../../src/inline-ai';

const items = Array.from({ length: 6 }, (_, i) => ({ id: String(i), kind: 'shape' }));
const input = {
  sessionId: 's',
  expectedStoreId: 'store',
  instruction: '优化一下',
  context: { items, previous: [] },
};
const changes = items.map(({ id }) => ({ id, format: { bold: false, fill: '123456' } }));
const proposal = JSON.stringify({
  changes: changes.map(({ id, format }) => ({
    id,
    text: null,
    format: {
      font: null,
      size: null,
      color: null,
      italic: null,
      underline: null,
      align: null,
      ...format,
    },
    chart: null,
    options: null,
    rows: null,
    move: null,
  })),
});
const call = { type: 'tool_call', name: 'propose_changes', id: 'c', arguments: proposal } as const;
const finish = {
  type: 'finish',
  reason: 'tool_calls',
  usage: { inputTokens: null, outputTokens: null },
} as const;
const text = (text: string): ModelEvent => ({ type: 'text_delta', text });
const stop = { ...finish, reason: 'stop' } as const;
function run(
  events: ModelEvent[],
  mode: ReturnType<NonNullable<ModelAdapter['structuredMode']>> = 'strict-tool',
  controller = new AbortController(),
) {
  return editInline(
    {
      structuredMode: () => mode,
      async *stream(request) {
        expect(request.messages.map((m) => m.role)).toEqual(['user']);
        expect(request.tools.map((t) => t.id)).toEqual(
          mode === 'schema' ? [] : ['propose_changes', 'propose_design'],
        );
        yield* events;
      },
    },
    'test',
    input,
    controller.signal,
  );
}
test('a single proposal covers six targets, preserves false and omits unchanged fields', async () => {
  expect(await run([call, finish])).toEqual(changes);
  expect(await run([{ ...call, arguments: JSON.stringify({ changes }) }, finish], 'tool')).toEqual(
    changes,
  );
  expect(
    await run([text(JSON.stringify({ result: JSON.parse(proposal) })), stop], 'schema'),
  ).toEqual(changes);
  expect(await run([text('你好！'), stop])).toEqual({ kind: 'answer', message: '你好！' });
  const reply = { kind: 'clarify', message: '想突出哪一项？' } as const;
  expect(await run([text(JSON.stringify(reply)), stop])).toEqual(reply);
});
test('native design proposals accept opacity placeholders and never accept raw XML or multiple calls', async () => {
  const changes = [
    {
      id: '1',
      format: {
        fillGradient: {
          angle: 'radial',
          stops: [
            { position: 0, color: '#AABBCC', opacity: null },
            { position: 100, color: '00AAFF', opacity: 40 },
          ],
        },
      },
    },
  ];
  const design = { ...call, name: 'propose_design', arguments: JSON.stringify({ changes }) };
  const result = await run([design, finish]);
  expect(result).toEqual([
    {
      id: '1',
      format: {
        fillGradient: {
          angle: 'radial',
          stops: [
            { position: 0, color: 'AABBCC' },
            { position: 100, color: '00AAFF', opacity: 40 },
          ],
        },
      },
    },
  ]);
  expect(await run([text(JSON.stringify({ result: { changes } })), stop], 'schema')).toEqual(
    result,
  );
  await expect(run([design, call, finish])).rejects.toThrow('inline_invalid_result');
  await expect(
    run([
      {
        ...design,
        arguments: JSON.stringify({ changes: [{ id: '1', format: { xml: '<a:ln/>' } }] }),
      },
      finish,
    ]),
  ).rejects.toThrow('inline_invalid_result');
});
test('never execute uncalled JSON, mixed, partial, duplicate or foreign proposals', async () => {
  for (const events of [
    [text(proposal), stop],
    [text('已修改'), call, finish],
    [call, call, finish],
    [call],
    [call, stop],
    [call, { ...finish, reason: 'length' }],
    [call, { ...finish, reason: 'cancelled' }],
    [{ ...call, name: 'write_file' }, finish],
    [{ ...call, arguments: '{' }, finish],
    ...[
      { id: 'outside' },
      { id: '0' },
      { id: '5', xml: null },
      { id: '5', format: { size: 999 } },
      { id: '5', text: ['new'] },
    ].map((last) => [
      { ...call, arguments: JSON.stringify({ changes: [changes[0], last] }) },
      finish,
    ]),
  ] as ModelEvent[][])
    await expect(run(events)).rejects.toThrow();
});
test('stop after the last delta prevents a late commit', async () => {
  const controller = new AbortController();
  await expect(
    editInline(
      {
        structuredMode: () => 'strict-tool',
        async *stream() {
          yield call;
          yield finish;
          controller.abort();
        },
      },
      'test',
      input,
      controller.signal,
    ),
  ).rejects.toThrow();
});

test('SDK sends only one strict Responses proposal tool and consumes fragmented arguments', async () => {
  const event = (type: string, data: object) =>
    'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n';
  const item = {
    type: 'function_call',
    id: 'fc_item',
    call_id: 'call_1',
    name: call.name,
    arguments: proposal,
    status: 'completed',
  };
  const wire =
    event('response.created', { response: { id: 'resp_fixture', created_at: 1, model: 'gpt-5' } }) +
    event('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } }) +
    [proposal.slice(0, 12), proposal.slice(12)]
      .map((delta) =>
        event('response.function_call_arguments.delta', {
          output_index: 0,
          item_id: item.id,
          delta,
        }),
      )
      .join('') +
    event('response.output_item.done', { output_index: 0, item }) +
    event('response.completed', {
      response: {
        output: [item],
        usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
      },
    });
  const { result, bodies } = await invoke('responses', wire);
  expect(result).toEqual(changes);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    prompt_cache_key: 'a'.repeat(64),
    parallel_tool_calls: false,
    tools: [
      {
        type: 'function',
        name: call.name,
        strict: true,
        parameters: { additionalProperties: false, required: ['changes'] },
      },
      { type: 'function', name: 'propose_design', strict: true },
    ],
  });
});

const chunk = (delta: object, finishReason: string | null) =>
  'data: ' +
  JSON.stringify({
    id: 'c',
    created: 1,
    model: 'gpt-5',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }) +
  '\n\n';
test('SDK encodes strict JSON response format for supported Chat Completions', async () => {
  const reply = { kind: 'answer', message: '你好！' } as const;
  const { result, bodies } = await invoke(
    'chat-completions',
    chunk({ role: 'assistant', content: JSON.stringify({ result: reply }) }, null) +
      chunk({}, 'stop') +
      'data: [DONE]\n\n',
  );
  expect(result).toEqual(reply);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    response_format: { type: 'json_schema', json_schema: { strict: true } },
  });
});

test('ordinary tool calling accepts sparse arguments without an extra request', async () => {
  const { result, bodies } = await invoke(
    'chat-completions',
    chunk(
      {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: {
              name: call.name,
              arguments: JSON.stringify({ changes }),
            },
          },
        ],
      },
      null,
    ) +
      chunk({}, 'tool_calls') +
      'data: [DONE]\n\n',
    'deepseek',
  );
  expect(result).toEqual(changes);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    tools: [
      { type: 'function', function: { name: call.name } },
      { type: 'function', function: { name: 'propose_design' } },
    ],
  });
});

async function invoke(protocol: 'responses' | 'chat-completions', wire: string, name = 'openai') {
  const bodies: unknown[] = [];
  const binding = createCompatibleModelBinding({
    name,
    apiKey: 'fixture',
    baseURL: name === 'openai' ? 'https://api.openai.com/v1' : 'https://api.deepseek.com/v1',
    protocol,
    modelId: 'gpt-5',
    fetch: Object.assign(
      async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  const model = createSdkModelAdapter({ models: new Map([['test', binding]]) });
  const result = await editInline(model, 'test', input, AbortSignal.timeout(5000), 'a'.repeat(64));
  return { result, bodies };
}

test('design guidance stays independent of the provider format and preserves the latest instruction', async () => {
  const instruction = '换一种完全不同的风格，配色你来决定';
  const prefixes = new Set<string>();
  for (const mode of ['tool', 'strict-tool', 'schema', undefined] as const) {
    const result = await editInline(
      {
        structuredMode: () => mode,
        async *stream(request) {
          const content = request.messages[0]!.content;
          const lines = content.split('\n');
          prefixes.add(lines.slice(0, 3).join('\n'));
          expect(JSON.parse(lines.at(-1)!).instruction).toBe(instruction);
          expect(content).toContain('fresh style');
          expect(content).toContain('within the selection');
          expect(content).toContain('Preserve facts and data');
          if (mode) {
            expect(content).not.toContain('textGradient');
            expect(content).not.toContain('6–200');
            const schema = JSON.stringify(request.responseSchema ?? request.tools);
            expect(schema).toContain('textGradient');
            expect(schema).toContain('ordered by position');
            expect(schema).toContain('6–200');
          } else {
            expect(content).toContain('format.textGradient');
            expect(content).toContain('JSON array');
          }
          yield text(mode === 'schema' ? '{"result":{"kind":"answer","message":"ok"}}' : 'ok');
          yield stop;
        },
      },
      'test',
      { ...input, instruction },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: 'answer', message: 'ok' });
  }
  expect(prefixes.size).toBe(1);
});

test('same thread reuses the stable prefix but sends fresh targets and unique request IDs', async () => {
  const requests: string[] = [];
  const ids = new Set<string>();
  const thread = 'b'.repeat(64);
  const model: ModelAdapter = {
    structuredMode: () => 'tool',
    async *stream(request, options) {
      expect(options.session).toEqual({ storeId: 'store', sessionId: thread });
      expect(options.promptCacheKey).toBe(thread);
      ids.add(request.requestId);
      requests.push(request.messages[0]!.content);
      yield text('ok');
      yield stop;
    },
  };
  for (const n of [1, 2])
    await editInline(
      model,
      'test',
      {
        ...input,
        instruction: 'new-' + n,
        turns: [{ kind: 'edit', instruction: 'prior-unique', message: 'updated' }],
        context: {
          previous: [],
          items: [{ id: '1', kind: 'text', text: ['target-' + n] }],
          document: {
            page: n,
            pages: 2,
            palette: ['FF0000'],
            background: n === 1 ? '000000' : 'FFFFFF',
          },
        },
      },
      new AbortController().signal,
      thread,
    );
  expect(ids.size).toBe(2);
  expect(requests[0]!.split('"pageContext":')[0]).toBe(requests[1]!.split('"pageContext":')[0]);
  expect(requests[1]!.match(/prior-unique/g)).toHaveLength(1);
  expect(requests[1]).not.toContain(thread);
  expect(requests[1]).toContain('target-2');
  expect(requests[1]).not.toContain('target-1');
});
