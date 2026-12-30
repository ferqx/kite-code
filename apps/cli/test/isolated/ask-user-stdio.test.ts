import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createAskUserExtension } from '@kite-ai/agent/ask-user';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import type { Json, ToolContext } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createStdioInteractionHandler, observeCommand, run } from '@kite-ai/cli';
import type { Interaction } from '@kite-ai/client';
import { createClient } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import { askUserReply } from '../../../../tests/fixtures/ask-user-reply';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import { initializeLivePermissionFixture } from '../../../service/test/fixtures/live-permission-fixture';

const questions: Json = {
  questions: [
    {
      question: 'First?',
      options: [
        { label: 'q1-o2', description: 'Exact label', recommended: true },
        { label: 'Second', description: 'Other' },
        { label: 'Third', description: 'Third choice' },
      ],
    },
    { question: 'Free?', options: [] },
    {
      question: 'Unicode?',
      multiple: true,
      options: [
        { label: 'Yes', description: 'Y' },
        { label: 'No', description: 'N' },
        { label: 'Unsure', description: 'Undecided' },
      ],
    },
  ],
};
async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-ask-user-stdio-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const requests: Record<string, unknown>[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      const messages = body.messages as { role: string; content?: string }[];
      const results = messages.filter((message) => message.role === 'tool');
      const waitingForAnswer =
        results.some((message) => String(message.content).includes('"status":"pending"')) &&
        !messages.some((message) => message.role === 'user' && askUserReply(message.content));
      const call = !results.length ? { name: 'ask_user', input: questions } : undefined;
      const chunk = (delta: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        chunk(
          call
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${requests.length}`,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.input) },
                  },
                ],
              }
            : { content: waitingForAnswer ? 'Waiting for the answers' : 'Finished' },
          null,
        ) +
          chunk({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const config = {
    agent: {},
    providers: {
      local: {
        type: 'openai-compatible',
        baseURL: `${provider.url.href}v1`,
        models: { fixed: {} },
      },
    },
  };
  writeFileSync(join(profile.profilePath, 'config.jsonc'), JSON.stringify(config));
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    profile,
    credentialBackend: createTemporaryCredentialBackend(),
    planning: { requirePlan: false },
    permissionPolicy: {
      readPolicy: () => ({
        mode: 'full',
        workspaceTrust: true,
        revision: 'owned',
        allowed: [
          { kind: 'model', definitionId: routeId('local', 'fixed'), definitionVersion: '1' },
          { kind: 'model', definitionId: 'child', definitionVersion: '1' },
          ...['ask_user', 'task'].map((id) => ({
            kind: 'tool' as const,
            definitionId: id,
            definitionVersion: '1',
          })),
          { kind: 'job', definitionId: 'agent/worker', definitionVersion: '1' },
        ],
      }),
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const runtime = createRuntime({
    ...host,
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: host.permissions!,
  });
  const permissionManagement = host.permissionManagement?.(runtime);
  const target = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: target,
    buildId: 'default-ask-user',
    subjectId: 'owner',
    permissionManagement,
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: target,
      apiMajor: 1,
      requiredCapabilities: ['interactions', 'commands', 'model_inputs', 'permission_grants'],
    },
  });
  await client.connect();
  await client.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(workspace).href,
    name: 'Owned',
  });
  await client.createSession({
    expectedStoreId,
    sessionId: 's',
    workspaceId: 'w',
    commandId: 'create',
    title: 'Questions',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId,
    subjectId: 'owner',
    sessionId: 's',
    workspaceId: 'w',
    mode: 'full',
    trusted: true,
  });
  return {
    root,
    runtime,
    client,
    requests,
    expectedStoreId,
    async close() {
      client.disposeNetwork();
      await service.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const answers = {
  q1: 'q1-o1',
  q2: { text: 'q2-o1' },
  q3: { choices: ['q3-o2'], text: '  雪🪁\n第二行  ' },
};
async function read(card: Interaction, text: string) {
  const stdio = createStdioInteractionHandler({ input: Readable.from([text]), write() {} });
  try {
    return await stdio.answerInteraction(card, { signal: new AbortController().signal });
  } finally {
    stdio.dispose();
  }
}
test('stdio accepts the canonical schema emitted by the public default ask_user factory', async () => {
  let card: Interaction | undefined;
  const tool = createAskUserExtension().tools![0]!;
  const execution = await tool.execute!(questions, {
    signal: new AbortController().signal,
    async requestInput(request) {
      card = { kind: 'question', request } as Interaction;
      const generated = await read(card, `${JSON.stringify(answers)}\n`);
      expect(generated).toEqual({ kind: 'question', answers });
      return generated!.kind === 'question' ? generated!.answers : null;
    },
  } as ToolContext);
  expect(card).toBeDefined();
  expect(execution.outcome).toBe('succeeded');
});
test('stdio literal null selects the original information alternative without cancelling the Run signal', async () => {
  const signal = new AbortController().signal;
  const result = await createAskUserExtension().tools![0]!.execute(questions, {
    signal,
    async requestInput(request) {
      const answer = await read({ kind: 'question', request } as Interaction, 'null\n');
      expect(answer).toEqual({ kind: 'question', answers: null });
      return answer!.kind === 'question' ? answer!.answers : null;
    },
  } as ToolContext);
  expect(result).toEqual({
    outcome: 'succeeded',
    content: '{"cancelled":true}',
    details: { cancelled: true },
  });
  expect(signal.aborted).toBe(false);
});

test('real Service and CLI send each answer without waiting for other questions', async () => {
  const f = await fixture();
  const intent = {
    expectedStoreId: f.expectedStoreId,
    commandId: 'work',
    modelId: routeId('local', 'fixed'),
    kind: 'run.start' as const,
    content: 'Ask three exact questions',
  };
  let posts = 0;
  const originalAnswer = f.client.answerInteraction.bind(f.client);
  f.client.answerInteraction = async (...args) => {
    posts++;
    return originalAnswer(...args);
  };
  const invalid = createStdioInteractionHandler({
    input: Readable.from(['{"q2":{"text":"   "}}\n']),
    write() {},
  });
  try {
    const waiting = await run('s', intent, {
      client: f.client,
      write() {},
      pollIntervalMs: 5,
      timeoutMs: 5000,
      answerInteraction: invalid.answerInteraction,
    });
    expect(waiting.status).toBe('waiting_interaction');
    expect(posts).toBe(0);
    const scope = { storeId: f.expectedStoreId };
    const cards = (await f.client.listInteractions('s', scope)).interactions;
    expect(cards).toHaveLength(3);
    const keyed = new Map(
      cards.map((card) => [
        (
          card.request as { schema: { oneOf: { required: string[] }[] } }
        ).schema.oneOf[0]!.required.join(','),
        card,
      ]),
    );
    expect([...keyed.keys()].sort()).toEqual(['q1', 'q2', 'q3']);
    const origin = keyed.get('q1')!;
    for (const card of cards) {
      expect(card).toMatchObject({
        kind: 'question',
        definitionId: 'ask_user',
        answer: null,
        state: 'pending',
        executionId: origin.executionId,
        runId: origin.runId,
      });
    }
    const deadline = Date.now() + 5000;
    while ((await f.client.getRun(origin.runId!)).status !== 'completed') {
      if (Date.now() > deadline) throw Error('async_question_original_not_completed');
      await Bun.sleep(10);
    }
    expect(f.requests).toHaveLength(2);
    const pending = {
      status: 'pending',
      questions: (['q1', 'q2', 'q3'] as const).map((questionId) => ({
        questionId,
        interactionId: keyed.get(questionId)!.id,
      })),
    };
    const posted = f.requests[1]!.messages as { role: string; content: string }[];
    expect(JSON.parse(posted.find((message) => message.role === 'tool')!.content)).toEqual(pending);
    expect(posted.some((message) => askUserReply(message.content))).toBe(false);
    expect((await f.client.getExecution(origin.executionId!)).status).toBe('succeeded');
    const reopened = await observeCommand('s', intent, {
      client: f.client,
      write() {},
      pollIntervalMs: 5,
      timeoutMs: 5000,
      answerInteraction: invalid.answerInteraction,
    });
    expect(reopened).toMatchObject({ status: 'waiting_interaction', exitCode: 3 });
    expect(reopened.interactions).toEqual(cards);
    expect(posts).toBe(0);
    expect(await read(origin, '')).toBeUndefined();
    expect(await read(origin, `${JSON.stringify(answers)}\n`)).toBeUndefined();

    const order = ['q2', 'q3', 'q1'] as const;
    const labels = {
      q1: { questionId: 'q1', question: 'First?', answer: 'q1-o2' },
      q2: { questionId: 'q2', question: 'Free?', answer: { text: 'q2-o1' } },
      q3: {
        questionId: 'q3',
        question: 'Unicode?',
        answer: { choices: ['No'], text: answers.q3.text },
      },
    };
    for (const [index, questionId] of order.entries()) {
      const card = keyed.get(questionId)!;
      const oneAnswer = { [questionId]: answers[questionId] };
      const answer = await read(card, `${JSON.stringify(oneAnswer)}\n`);
      expect(answer).toEqual({ kind: 'question', answers: oneAnswer });
      const saved = await f.client.answerInteraction('s', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: `late-answer-${questionId}`,
        expectedRevision: card.revision,
        answer: answer!,
      });
      const delivery = (saved.receipt as { deliveryCommandId?: string }).deliveryCommandId;
      expect(delivery).toBeDefined();
      expect((await f.runtime.waitForCommand(delivery!, { timeoutMs: 5000 })).status).toBe(
        'applied',
      );
      const pendingSiblings = (await f.client.listInteractions('s', scope)).interactions
        .filter((item) => item.state === 'pending')
        .map((item) => item.id);
      expect(pendingSiblings.sort()).toEqual(
        order
          .slice(index + 1)
          .map((id) => keyed.get(id)!.id)
          .sort(),
      );
      const stored = await f.client.getInteraction('s', card.id, scope);
      expect(stored.answer).toEqual({ kind: 'question', answers: oneAnswer });
      expect(stored.acceptedDecisionRevision).not.toBeNull();
      const replies = (await f.client.listMessages('s')).filter(
        (message) => askUserReply(message.content)?.interactionId === card.id,
      );
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({ role: 'user', inputKind: 'interaction.answer' });
      expect(replies[0]!.runId).not.toBe(origin.runId);
      expect(askUserReply(replies[0]!.content)).toMatchObject({
        interactionId: card.id,
        status: 'answered',
        questions: [labels[questionId]],
      });
      const providerDeadline = Date.now() + 5000;
      while (
        !f.requests.some((request) =>
          (request.messages as { role: string; content: string }[]).some(
            (message) => message.role === 'user' && message.content === replies[0]!.content,
          ),
        )
      ) {
        if (Date.now() > providerDeadline) throw Error('answer_not_delivered_to_provider');
        await Bun.sleep(10);
      }
    }
    expect((await f.client.getExecution(origin.executionId!)).status).toBe('succeeded');
    expect((await f.client.listPermissionGrants('s', scope)).items).toHaveLength(0);
    expect(
      (
        await observeCommand('s', intent, {
          client: f.client,
          write() {},
          pollIntervalMs: 5,
          timeoutMs: 5000,
          answerInteraction: invalid.answerInteraction,
        })
      ).status,
    ).toBe('succeeded');
    expect(posts).toBe(3);
  } finally {
    invalid.dispose();
    await f.close();
  }
}, 20000);

test('skipping every async question closes the cards without sending a message or waking the model', async () => {
  const f = await fixture();
  try {
    await run(
      's',
      {
        expectedStoreId: f.expectedStoreId,
        commandId: 'ask-for-skip',
        modelId: routeId('local', 'fixed'),
        kind: 'run.start',
        content: 'Ask questions I can decline',
      },
      { client: f.client, write() {}, pollIntervalMs: 5, timeoutMs: 5000 },
    );
    const scope = { storeId: f.expectedStoreId };
    const { interactions: cards } = await f.client.listInteractions('s', scope);
    expect(cards).toHaveLength(3);
    const origin = cards[0]!.runId!;
    const deadline = Date.now() + 5000;
    while ((await f.client.getRun(origin)).status !== 'completed') {
      if (Date.now() > deadline) throw Error('original_did_not_complete');
      await Bun.sleep(5);
    }
    const before = await f.client.listMessages('s');
    expect(f.requests).toHaveLength(2);
    for (const [index, card] of cards.entries()) {
      const answer = await read(card, 'null\n');
      expect(answer).toEqual({ kind: 'question', answers: null });
      const input = {
        expectedStoreId: f.expectedStoreId,
        commandId: `skip-${card.id}`,
        expectedRevision: card.revision,
        answer: answer!,
      };
      const receipt = await f.client.answerInteraction('s', card.id, input);
      expect(receipt.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: false });
      expect(receipt.receipt).not.toHaveProperty('deliveryCommandId');
      expect(await f.client.answerInteraction('s', card.id, input)).toEqual(receipt);
      const interactions = (await f.client.listInteractions('s', scope)).interactions;
      expect(interactions.filter((item) => item.state === 'pending')).toHaveLength(2 - index);
    }
    expect(await f.client.listMessages('s')).toEqual(before);
    const view = await f.client.getView('s');
    expect(view.runs.map((item) => [item.id, item.status])).toEqual([[origin, 'completed']]);
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 15000);

for (const [schema, value, accepted] of [
  [{ oneOf: [{ const: 'id' }, { type: 'string' }] }, 'id', false],
  [{ oneOf: [{ const: 'id' }, { const: 'other' }] }, 'id', true],
  [{ anyOf: [{ const: 'id' }, { type: 'string' }] }, 'id', true],
  [
    {
      type: 'array',
      items: { type: 'string', enum: ['a', 'b'] },
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
    },
    ['b', 'a'] as string[],
    true,
  ],
  [
    {
      type: 'array',
      items: { type: 'string', enum: ['a', 'b'] },
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
    },
    ['a', 'a'],
    false,
  ],
  [{ const: { a: 1, b: 2 } }, { b: 2, a: 1 }, true],
  [
    {
      oneOf: [
        { type: 'object', properties: { a: { type: 'string' } } },
        { const: { a: 'x', b: 1 } },
      ],
    },
    { a: 'x', b: 1 },
    false,
  ],
  [
    {
      oneOf: [
        {
          type: 'object',
          properties: { a: { type: 'number' }, b: { type: 'number' } },
          additionalProperties: false,
          enum: [{ a: 1, b: 2 }],
        },
        { const: { a: 1, b: 2 } },
      ],
    },
    { b: 2, a: 1 },
    false,
  ],
  [{ type: 'object', properties: { a: { type: 'string' } } }, { a: 'x', b: 1 }, true],
  [
    {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      additionalProperties: false,
      enum: [{ a: 1, b: 2 }],
    },
    { b: 2, a: 1 },
    true,
  ],
  [{ anyOf: [{ const: 'id' }, { type: 'string', pattern: '^id$' }] }, 'id', false],
  [{ oneOf: [{ const: 'id' }, false] }, 'id', false],
  [{ oneOf: [{ const: 'id' }, { type: 'object' }] }, 'id', false],
  [{ anyOf: [] }, 'id', false],
  [{ oneOf: [{ const: 'id' }, { type: ['string'] }] }, 'id', false],
  [{ oneOf: [{ const: 'id' }, { type: 'string', minLength: '1' }] }, 'id', false],
  [{ oneOf: [{ const: 'id' }, { const: 'other', minLength: 5 }] }, 'id', false],
  [{ type: 'string', pattern: '\\S' }, ' \t\n', false],
  [{ type: 'string', minLength: 1, maxLength: 1, pattern: '\\S' }, '🪁', true],
  [
    { type: 'object', properties: {}, required: ['__proto__'], additionalProperties: false },
    {},
    false,
  ],
  [
    JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"}},"additionalProperties":false}',
    ),
    JSON.parse('{"__proto__":"id"}'),
    false,
  ],
  [
    {
      type: 'object',
      properties: { optional: { type: 'string', pattern: '^id$' } },
      additionalProperties: false,
    },
    {},
    false,
  ],
] as const)
  test(`stdio finite combinations ${JSON.stringify(schema)} ${JSON.stringify(value)}`, async () => {
    const answer = await read(
      { kind: 'question', request: { schema } } as unknown as Interaction,
      `${JSON.stringify(value)}\n`,
    );
    expect(answer).toEqual(accepted ? { kind: 'question', answers: value } : undefined);
  });
