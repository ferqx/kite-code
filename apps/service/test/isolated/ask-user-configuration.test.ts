import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { createPermissionPolicy } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import { askUserReply } from '../../../../tests/fixtures/ask-user-reply';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const questions = {
  questions: [
    {
      question: 'First?',
      multiple: true,
      options: [
        { label: 'q1-o2', description: 'Exact label', recommended: true },
        { label: 'Second', description: 'Other' },
        'Third',
        'Fourth',
        'Fifth',
      ],
    },
    { question: 'Free?' },
  ],
};
async function fixture(
  input: {
    mode?: 'accept_edits' | 'auto' | 'full';
    planning?: boolean;
    singleQuestion?: boolean;
    toolOverride?: {
      id: string;
      enabled?: boolean;
      remove?: boolean;
      definitionVersion?: string;
      options?: unknown;
    };
    child?: boolean;
    explicitChild?: boolean;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-ask-user-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const requests: Record<string, unknown>[] = [];
  let completionWaiting = false;
  let releaseCompletion: (() => void) | undefined;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      const messages = body.messages as { role: string; content?: string }[];
      if (input.planning) {
        for (const message of messages) {
          let diagnostic: { kind?: string };
          try {
            diagnostic = JSON.parse(String(message.content));
          } catch {
            continue;
          }
          if (diagnostic?.kind !== 'completion_diagnostic') continue;
          // The answered question cannot satisfy planning; inspect its original repair turn.
          await new Promise<void>((resolve) => {
            releaseCompletion = resolve;
            completionWaiting = true;
          });
          break;
        }
      }
      const results = messages.filter((message) => message.role === 'tool');
      const waitingForAnswer =
        results.some((message) => String(message.content).includes('"status":"pending"')) &&
        !messages.some((message) => message.role === 'user' && askUserReply(message.content));
      let call: { name: string; input: unknown } | undefined;
      if (!results.length)
        call =
          input.child && body.model === 'parent'
            ? {
                name: 'spawn_agent',
                input: {
                  message: 'Ask the user',
                  task_name: 'Ask the user',
                },
              }
            : {
                name: 'ask_user',
                input: input.singleQuestion
                  ? { questions: questions.questions.slice(0, 1) }
                  : questions,
              };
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
  const selectedModel = input.child ? 'parent' : 'fixed';
  const { toolOverride } = input;
  const excludeQuestion = toolOverride?.enabled === false || toolOverride?.remove === true;
  const config = {
    agent: {
      model: `local:${selectedModel}`,
      ...(excludeQuestion ? { tools: { mode: 'all', exclude: ['ask_user'] } } : {}),
    },
    providers: {
      local: {
        type: 'openai-compatible',
        baseURL: `${provider.url.href}v1`,
        models: { [selectedModel]: {}, ...(input.child ? { child: {} } : {}) },
      },
    },
    // Legacy/unsupported overrides must still fail independently of model setup.
    ...(toolOverride && !excludeQuestion ? { tools: [toolOverride] } : {}),
  };
  writeFileSync(join(profile.profilePath, 'config.jsonc'), JSON.stringify(config));
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    profile,
    credentialBackend: createTemporaryCredentialBackend(),
    planning: { requirePlan: input.planning ?? false },
    ...(input.child
      ? {
          hostConfiguration: { configuration: { tools: [{ id: 'task.spawn' }] } },
          child: [
            {
              id: 'worker',
              version: '1',
              modelId: routeId('local', 'child'),
              ...(input.explicitChild ? { toolIds: ['ask_user'] } : {}),
            },
          ],
        }
      : {}),
    permissionPolicy: {
      readPolicy: () => ({
        mode: input.mode ?? 'full',
        workspaceTrust: true,
        revision: 'owned',
        allowed: [
          { kind: 'model', definitionId: routeId('local', selectedModel), definitionVersion: '1' },
          { kind: 'model', definitionId: routeId('local', 'child'), definitionVersion: '1' },
          ...['ask_user', 'task.spawn'].map((id) => ({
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
    mode: input.mode ?? 'full',
    trusted: true,
  });
  return {
    root,
    runtime,
    store,
    client,
    requests,
    expectedStoreId,
    modelId: routeId('local', selectedModel),
    databasePath: profile.databasePath,
    disableQuestions() {
      writeFileSync(
        join(profile.profilePath, 'config.jsonc'),
        JSON.stringify({
          ...config,
          agent: { ...config.agent, tools: { mode: 'all', exclude: ['ask_user'] } },
        }),
      );
    },
    async waitForCompletionModel() {
      const deadline = Date.now() + 5000;
      while (!completionWaiting) {
        if (Date.now() > deadline) throw Error('ask_user_completion_model_deadline');
        await Bun.sleep(10);
      }
    },
    resumeCompletionModel() {
      releaseCompletion?.();
    },
    async close() {
      releaseCompletion?.();
      client.disposeNetwork();
      await service.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function start(f: Awaited<ReturnType<typeof fixture>>) {
  await f.client.startRun('s', {
    expectedStoreId: f.expectedStoreId,
    commandId: 'run',
    kind: 'run.start',
    modelId: f.modelId,
    content: 'Ask exact questions',
  });
}
async function assertUnavailableRecovery(
  f: Awaited<ReturnType<typeof fixture>>,
  sessionId: string,
  requests: Record<string, unknown>[],
) {
  expect(requests).toHaveLength(2);
  const view = await f.runtime.getView(sessionId);
  expect(view.runs).toHaveLength(1);
  const run = view.runs[0]!;
  expect(run.status).toBe('completed');
  const models = view.executions.filter((execution) => execution.kind === 'model');
  expect(models).toHaveLength(2);
  expect(
    models.every(
      (execution) =>
        execution.status === 'succeeded' &&
        execution.runId === run.id &&
        execution.originStoreId === f.expectedStoreId,
    ),
  ).toBe(true);
  const tools = view.executions.filter((execution) => execution.kind === 'tool');
  expect(tools).toHaveLength(1);
  const failed = tools[0]!;
  expect(failed).toMatchObject({
    definitionId: 'ask_user',
    definitionVersion: 'unavailable',
    status: 'failed',
    sessionId,
    runId: run.id,
    originStoreId: f.expectedStoreId,
    authorization: { dispatched: false },
    result: { content: 'tool_not_available', details: { code: 'tool_not_available' } },
  });
  const messages = await f.runtime.listMessages(sessionId);
  const answer = messages.find((message) => message.role === 'tool');
  expect(answer).toBeDefined();
  expect(answer!.sourceIds).toEqual([failed.id]);
  const first = messages.find(
    (message) => message.role === 'assistant' && message.toolCalls?.length,
  );
  expect(first!.sourceIds).toEqual([models[0]!.id]);
  expect(answer!.toolCallId).toBe(first!.toolCalls![0]!.id);
  expect(first!.toolCalls![0]!.name).toBe('ask_user');
  expect(
    messages.filter((message) => message.role === 'assistant' && message.content === 'Finished'),
  ).toMatchObject([{ runId: run.id, sourceIds: [models[1]!.id] }]);
  const delivered = (
    requests[1]!.messages as { role: string; tool_call_id?: string; content: string }[]
  ).filter((message) => message.role === 'tool');
  expect(delivered).toHaveLength(1);
  expect(delivered[0]!.tool_call_id).toBe(answer!.toolCallId);
  expect(delivered[0]!.content).toBe(
    [
      'The operation failed.',
      'This request was not executed and produced no effects. Earlier operations keep their own results.',
      'This tool is not available in the current model tool catalogue. Use only tools actually declared for this request.',
    ].join('\n'),
  );
  expect(
    (await f.store.listInteractions({ sessionId, expectedStoreId: f.expectedStoreId }))
      .interactions,
  ).toHaveLength(0);
  expect(await f.runtime.getCommand('answer')).toBeNull();
  const database = new Database(f.databasePath, { readonly: true });
  try {
    expect(
      database.query("SELECT id FROM command WHERE kind='interaction.answer'").all(),
    ).toHaveLength(0);
  } finally {
    database.close();
  }
}

for (const mode of ['accept_edits', 'auto', 'full'] as const)
  test(`default ask_user uses actual compatible schema and public answer in ${mode}`, async () => {
    const f = await fixture({ mode, planning: mode === 'accept_edits', singleQuestion: true });
    try {
      await start(f);
      let card:
        | Awaited<ReturnType<typeof f.client.listInteractions>>['interactions'][number]
        | undefined;
      const deadline = Date.now() + 5000;
      while (!card) {
        const page = await f.client.listInteractions('s', { storeId: f.expectedStoreId });
        expect(page.interactions.some((item) => item.kind === 'approval')).toBe(false);
        card = page.interactions.find((item) => item.kind === 'question');
        if (Date.now() > deadline) throw Error(JSON.stringify(await f.client.getView('s')));
        if (!card) await Bun.sleep(10);
      }
      const tools = f.requests[0]!.tools as {
        function: { name: string; description: string; parameters: unknown };
      }[];
      const actual = tools.find((tool) => tool.function.name === 'ask_user')!;
      expect(actual.function.description).toContain('aim for 3 distinct choices');
      const optionSchema = (
        actual.function.parameters as {
          properties: { questions: { items: { properties: { options: unknown } } } };
        }
      ).properties.questions.items.properties.options;
      expect(optionSchema).not.toHaveProperty('minItems');
      expect(optionSchema).not.toHaveProperty('maxItems');
      expect(actual.function.parameters).toMatchObject({
        type: 'object',
        additionalProperties: false,
        required: ['questions'],
        properties: {
          questions: {
            items: {
              required: ['question'],
              properties: {
                multiple: { type: 'boolean' },
                options: {
                  type: 'array',
                  items: {
                    anyOf: [
                      { type: 'string', minLength: 1 },
                      {
                        type: 'object',
                        properties: { recommended: { type: 'boolean' } },
                        required: ['label', 'description'],
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      });
      expect(card.request).toMatchObject({ recommendedOptions: { q1: 'q1-o1' } });
      expect(card.definitionId).toBe('ask_user');
      expect(card.definitionVersion).toBe('1');
      // Planning keeps the original Run active; other modes answer after completion.
      while (
        f.requests.length < 2 ||
        (mode !== 'accept_edits' && (await f.client.getRun(card.runId!)).status !== 'completed')
      ) {
        if (Date.now() > deadline) throw Error('async_question_provider_or_run_not_ready');
        await Bun.sleep(10);
      }
      expect(f.requests).toHaveLength(2);
      const pending = { status: 'pending', interactionId: card.id };
      const posted = f.requests[1]!.messages as { role: string; content: string }[];
      expect(JSON.parse(posted.find((item) => item.role === 'tool')!.content)).toEqual(pending);
      expect(posted.some((item) => askUserReply(item.content))).toBe(false);
      expect((await f.client.getExecution(card.executionId!)).status).toBe('succeeded');
      f.disableQuestions();
      const answerReceipt = await f.client.answerInteraction('s', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: 'answer',
        expectedRevision: card.revision,
        answer: {
          kind: 'question',
          answers: { q1: { choices: ['q1-o1', 'q1-o5'], text: 'Extra' } },
        },
      });
      if (mode === 'accept_edits') await f.waitForCompletionModel();
      else {
        const delivery = (answerReceipt.receipt as { deliveryCommandId?: string })
          .deliveryCommandId;
        expect(delivery).toBeDefined();
        await f.runtime.waitForCommand(delivery!, { timeoutMs: 5000 });
      }
      expect(f.requests).toHaveLength(mode === 'accept_edits' ? 4 : 3);
      const messages = f.requests[2]!.messages as { role: string; content: string }[];
      expect(JSON.parse(messages.find((item) => item.role === 'tool')!.content)).toEqual(pending);
      const answers = messages.filter((item) => askUserReply(item.content));
      expect(answers).toHaveLength(1);
      expect(answers[0]!.role).toBe('user');
      expect(askUserReply(answers[0]!.content)).toMatchObject({
        interactionId: card.id,
        status: 'answered',
        questions: [
          {
            questionId: 'q1',
            question: 'First?',
            answer: { choices: ['q1-o2', 'Fifth'], text: 'Extra' },
          },
        ],
      });
      const history = await f.client.listMessages('s');
      const received = history.filter((item) => askUserReply(item.content));
      expect(received).toHaveLength(1);
      expect(received[0]!.content).toBe(answers[0]!.content);
      expect(received[0]).toMatchObject({
        role: 'user',
        inputKind: 'interaction.answer',
      });
      expect((await f.client.getExecution(card.executionId!)).status).toBe('succeeded');
      const run = await f.client.getRun(card.runId!);
      if (mode === 'accept_edits') expect(received[0]!.runId).toBe(run.id);
      else expect(received[0]!.runId).not.toBe(run.id);
      if (mode === 'accept_edits') {
        // The fourth request is actual required-plan completion governance, not a
        // question retry. The already answered interaction remains the only question.
        const view = await f.runtime.getView('s');
        const models = view.executions.filter((execution) => execution.kind === 'model');
        expect(models).toHaveLength(4);
        expect(
          models
            .slice(0, 3)
            .every((execution) => execution.status === 'succeeded' && execution.attempt === 1),
        ).toBe(true);
        const sources = (execution: (typeof models)[number]) =>
          (
            execution.decisionSource as {
              sources?: { id: string; kind: string; scope: string; digest: string }[];
            }
          ).sources ?? [];
        const completionModels = models.filter((execution) =>
          sources(execution).some((source) => source.kind === 'completion'),
        );
        expect(completionModels).toHaveLength(1);
        const completion = completionModels[0]!;
        expect(completion.status).toBe('dispatching');
        expect(completion.attempt).toBe(1);
        expect(completion.runId).toBe(run.id);
        expect(completion.sessionId).toBe('s');
        expect(completion.originStoreId).toBe(f.expectedStoreId);
        expect(sources(completion).filter((source) => source.kind === 'completion')).toMatchObject([
          { id: `builtin.planning:completion:${run.id}`, scope: 's' },
        ]);
        expect(
          new Set(
            models.flatMap((execution) =>
              sources(execution)
                .filter((source) => source.id.startsWith('builtin.planning:runtime:'))
                .map((source) => source.digest),
            ),
          ).size,
        ).toBe(1);
        expect(
          view.executions
            .filter((execution) => execution.definitionId === 'ask_user')
            .map((execution) => execution.id),
        ).toEqual([card.executionId!]);
        const interactions = (await f.client.listInteractions('s', { storeId: f.expectedStoreId }))
          .interactions;
        expect(interactions).toHaveLength(1);
        expect(interactions[0]).toMatchObject({ id: card.id, state: 'answered' });
        const pending = (await f.store.getRun(run.id))!;
        expect(pending.isActive).toBe(true);
        expect(pending.status).toBe('running');
        expect(
          pending.requirements.some(
            (ref) => ref.requirementId === 'plan.required' && ref.runId === run.id,
          ),
        ).toBe(true);
        await f.client.cancelRun('s', {
          expectedStoreId: f.expectedStoreId,
          commandId: 'cancel-original-plan',
          kind: 'run.cancel',
          runId: run.id,
        });
        f.resumeCompletionModel();
        await f.runtime.waitForCommand('run', { timeoutMs: 5000 });
        const cancelled = (await f.store.getRun(run.id))!;
        expect(cancelled.id).toBe(pending.id);
        expect(cancelled.status).toBe('cancelled');
        expect(cancelled.requirements).toEqual(pending.requirements);
        expect((await f.client.getExecution(completion.id)).status).toBe('cancelled');
        expect(f.requests).toHaveLength(4);
      }
      // The exact answer succeeded independently of the still-required plan.
      expect((await f.client.getRun(run.id)).status).toBe(
        mode === 'accept_edits' ? 'cancelled' : 'completed',
      );
      expect(
        (await f.client.listPermissionGrants('s', { storeId: f.expectedStoreId })).items,
      ).toHaveLength(0);
      const saved = await f.client.getRun(run.id);
      const configuration = saved.configuration as {
        tools: { id: string }[];
        snapshot: { actualCapabilities: { tools: { id: string }[] } };
      };
      expect(configuration.tools.filter((tool) => tool.id === 'ask_user')).toMatchObject([
        { id: 'ask_user', version: '1', extensionId: 'builtin.ask-user' },
      ]);
      expect(
        configuration.snapshot.actualCapabilities.tools.filter((tool) => tool.id === 'ask_user'),
      ).toMatchObject([
        { id: 'ask_user', definitionVersion: '1', extensionId: 'builtin.ask-user' },
      ]);
      expect((await f.client.listMessages('s')).length).toBeGreaterThanOrEqual(3);
      if (mode === 'full') {
        await f.client.startRun('s', {
          expectedStoreId: f.expectedStoreId,
          commandId: 'next',
          kind: 'run.start',
          modelId: f.modelId,
          content: 'New task: New explicit work',
        });
        const next = await f.runtime.waitForCommand('next', { timeoutMs: 5000 });
        const nextReceipt = next.receipt as { runId: string };
        expect(next.status).toBe('applied');
        expect(await f.client.getRun(nextReceipt.runId)).toMatchObject({
          status: 'completed',
          originCommandId: next.id,
          rootWorkCommandId: 'next',
        });
        const nextRequest = f.requests
          .slice(3)
          .find((request) =>
            (request.messages as { role: string; content?: string }[]).some(
              (message) =>
                message.role === 'user' && message.content === 'New task: New explicit work',
            ),
          );
        expect(nextRequest).toBeDefined();
        const nextTools = nextRequest!.tools as { function: { name: string } }[] | undefined;
        expect(nextTools?.some((tool) => tool.function.name === 'ask_user') ?? false).toBe(false);
        const nextConfig = (await f.client.getRun(nextReceipt.runId))
          .configuration as typeof configuration;
        expect(nextConfig.tools.some((tool) => tool.id === 'ask_user')).toBe(false);
        expect(nextConfig.snapshot.actualCapabilities.tools.some((t) => t.id === 'ask_user')).toBe(
          false,
        );
        await f.client.createSession({
          expectedStoreId: f.expectedStoreId,
          sessionId: 'fresh',
          workspaceId: 'w',
          commandId: 'new-session',
          title: 'Fresh',
        });
        const before = f.requests.length;
        await f.client.startRun('fresh', {
          expectedStoreId: f.expectedStoreId,
          commandId: 'fresh-run',
          kind: 'run.start',
          modelId: f.modelId,
          content: 'New explicit work',
        });
        expect((await f.runtime.waitForCommand('fresh-run', { timeoutMs: 5000 })).status).toBe(
          'applied',
        );
        expect(f.requests.length).toBeGreaterThan(before);
        const freshTools = f.requests[before]!.tools as
          | { function: { name: string } }[]
          | undefined;
        expect(freshTools?.some((t) => t.function.name === 'ask_user') ?? false).toBe(false);
        expect((await f.client.getRun(run.id)).configuration).toEqual(saved.configuration);
      }
    } finally {
      await f.close();
    }
  }, 15000);

for (const mode of ['accept_edits', 'auto', 'full'] as const)
  test(`one async Ask User call delivers independently answered questions in ${mode}`, async () => {
    const f = await fixture({ mode });
    try {
      await start(f);
      await f.runtime.waitForCommand('run', { timeoutMs: 5000 });
      const list = async () =>
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions;
      const cards = await list();
      expect(cards).toHaveLength(2);
      expect(cards.every((card) => card.kind === 'question' && card.state === 'pending')).toBe(
        true,
      );
      expect(f.requests).toHaveLength(2);
      const posted = (f.requests[1]!.messages as { role: string; content: string }[]).find(
        (item) => item.role === 'tool',
      )!;
      const pending = JSON.parse(posted.content);
      expect(pending).toEqual({
        status: 'pending',
        questions: [
          { questionId: 'q1', interactionId: expect.any(String) },
          { questionId: 'q2', interactionId: expect.any(String) },
        ],
      });
      const first = cards.find((card) => card.id === pending.questions[0].interactionId)!;
      const second = cards.find((card) => card.id === pending.questions[1].interactionId)!;
      expect(first.id).not.toBe(second.id);
      expect(first.runId).toBe(second.runId);
      expect(first.executionId).toBe(second.executionId);
      expect((await f.client.getRun(first.runId!)).status).toBe('completed');
      expect(first.request).toMatchObject({ recommendedOptions: { q1: 'q1-o1' } });
      f.disableQuestions();
      const answer = async (
        card: typeof first,
        questionId: string,
        answers: Record<string, string | { text: string; choices?: string[] }>,
      ) => {
        const receipt = await f.client.answerInteraction('s', card.id, {
          expectedStoreId: f.expectedStoreId,
          commandId: `answer-${questionId}`,
          expectedRevision: card.revision,
          answer: { kind: 'question', answers },
        });
        const delivery = (receipt.receipt as { deliveryCommandId?: string }).deliveryCommandId;
        expect(delivery).toBeDefined();
        await f.runtime.waitForCommand(delivery!, { timeoutMs: 5000 });
      };
      const normalized = [
        {
          interactionId: first.id,
          status: 'answered',
          questions: [
            {
              questionId: 'q1',
              question: 'First?',
              answer: { choices: ['q1-o2', 'Fifth'], text: 'Extra' },
            },
          ],
        },
        {
          interactionId: second.id,
          status: 'answered',
          questions: [{ questionId: 'q2', question: 'Free?', answer: { text: 'q1-o1' } }],
        },
      ];
      await answer(first, 'q1', { q1: { choices: ['q1-o1', 'q1-o5'], text: 'Extra' } });
      expect(f.requests).toHaveLength(3);
      expect((await list()).find((card) => card.id === second.id)?.state).toBe('pending');
      const replies = (request: (typeof f.requests)[number]) =>
        (request.messages as { role: string; content: string }[])
          .filter(({ role }) => role === 'user')
          .map(({ content }) => askUserReply(content))
          .filter(Boolean);
      expect(replies(f.requests[2]!)).toMatchObject([normalized[0]]);
      await answer(second, 'q2', { q2: { text: 'q1-o1' } });
      expect(f.requests).toHaveLength(4);
      expect(replies(f.requests[3]!)).toMatchObject(normalized);
      const received = (await f.client.listMessages('s')).filter((item) =>
        askUserReply(item.content),
      );
      expect(received).toHaveLength(2);
      expect(received.map((item) => askUserReply(item.content))).toMatchObject(normalized);
      expect(
        received.every((item) => item.inputKind === 'interaction.answer' && item.role === 'user'),
      ).toBe(true);
      expect(new Set(received.map((item) => item.runId)).size).toBe(2);
      expect(received.every((item) => item.runId !== first.runId)).toBe(true);
      expect((await list()).every((card) => card.state === 'answered')).toBe(true);
      expect((await f.client.getExecution(first.executionId!)).status).toBe('succeeded');
      expect(
        (await f.client.listPermissionGrants('s', { storeId: f.expectedStoreId })).items,
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  }, 15000);

for (const entry of [
  { id: 'ask_user', enabled: false },
  { id: 'ask_user', remove: true },
  { id: 'ask_user', definitionVersion: '99' },
  { id: 'ask_user', options: { invented: true } },
  { id: 'unknown-tool' },
])
  test(`configuration locally handles ${JSON.stringify(entry)}`, async () => {
    const f = await fixture({ toolOverride: entry });
    try {
      await start(f);
      await f.runtime.waitForCommand('run', { timeoutMs: 5000 });
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
      ).toHaveLength(0);
      if ('enabled' in entry || 'remove' in entry) {
        const tools = f.requests[0]!.tools as { function: { name: string } }[] | undefined;
        expect(tools?.some((tool) => tool.function.name === 'ask_user') ?? false).toBe(false);
        await assertUnavailableRecovery(f, 's', f.requests);
      } else {
        expect(f.requests).toHaveLength(0);
        expect((await f.client.getCommand('run')).status).toBe('rejected');
      }
    } finally {
      await f.close();
    }
  }, 15000);

for (const explicitChild of [false, true])
  test(`actual child cannot ask_user; explicit role=${explicitChild}`, async () => {
    const f = await fixture({ child: true, explicitChild });
    try {
      await start(f);
      await f.runtime.waitForCommand('run', { timeoutMs: 5000 });
      const deadline = Date.now() + 5000;
      while (
        f.requests.filter((body) => body.model === 'child').length < 2 &&
        Date.now() < deadline
      )
        await Bun.sleep(10);
      const child = f.requests.filter((body) => body.model === 'child');
      expect(child).toHaveLength(2);
      const tools = child[0]!.tools as { function: { name: string } }[] | undefined;
      expect(tools?.some((tool) => tool.function.name === 'ask_user') ?? false).toBe(false);
      const rootView = await f.client.getView('s');
      const carriers = rootView.executions.filter((execution) => execution.childSessionId);
      expect(carriers).toHaveLength(1);
      expect(carriers[0]).toMatchObject({
        definitionId: 'agent/worker',
        definitionVersion: '1',
        originStoreId: f.expectedStoreId,
      });
      const childSessionId = carriers[0]!.childSessionId;
      expect(childSessionId).toBeDefined();
      const creation = await f.client.getExecution(carriers[0]!.parentExecutionId!);
      expect(creation.agentSpawnDisplay).toEqual({
        dispatchId: carriers[0]!.id,
        childSessionId: childSessionId!,
        iconSlot: 0,
      });
      while (
        (await f.client.getView(childSessionId!)).runs.some((run) => run.isActive) &&
        Date.now() < deadline
      )
        await Bun.sleep(10);
      const view = await f.client.getView(childSessionId!);
      await assertUnavailableRecovery(f, childSessionId!, child);
      const configuration = view.runs[0]!.configuration as { tools: { id: string }[] };
      expect(configuration.tools.some((tool) => tool.id === 'ask_user')).toBe(false);
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  }, 15000);

test('zero-effect host facts do not approve unknown definitions; Request Approval permits trusted workspace writes', async () => {
  for (const mode of ['accept_edits', 'auto'] as const)
    for (const effect of [[], ['unknown'], ['workspace_write']] as const) {
      const policy = createPermissionPolicy({
        readPolicy: () => ({
          mode,
          workspaceTrust: true,
          revision: 'owned',
          allowed: [{ kind: 'tool', definitionId: 'exact', definitionVersion: '1' }],
        }),
        describeCapability: () => ({
          kind: 'tool',
          definitionId: 'exact',
          definitionVersion: '1',
          revision: 'trusted',
          effects: effect,
          safeRead: effect.length === 0,
          hardAllowed: true,
        }),
      });
      expect(
        (
          await policy.authorize({
            kind: 'tool',
            definitionId: 'exact',
            definitionVersion: '1',
            sessionId: 's',
            runId: null,
            executionId: 'e',
            input: {},
            signal: new AbortController().signal,
          })
        ).allowed,
      ).toBe(effect.length === 0 || (mode === 'accept_edits' && effect[0] === 'workspace_write'));
      expect(
        (
          await policy.authorize({
            kind: 'tool',
            definitionId: 'unknown',
            definitionVersion: '1',
            sessionId: 's',
            runId: null,
            executionId: 'e',
            input: {},
            signal: new AbortController().signal,
          })
        ).allowed,
      ).toBe(false);
    }
});
