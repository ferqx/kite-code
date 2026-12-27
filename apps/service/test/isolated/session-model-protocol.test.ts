import { expect, test } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createConfigurationSnapshot, type JsonObject } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type CompressContextRequest, createClient } from '@kite-ai/client';
import { askUserReply } from '../../../../tests/fixtures/ask-user-reply';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';
import { hasCompressionArchiveTools } from '../../src/session-compression-model';
import { runModelProtocol } from '../../src/session-model-protocol';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { encodeFrames, responseFrames } from '../fixtures/responses-wire';

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() >= deadline) throw Error('session_protocol_deadline');
    await Bun.sleep(5);
  }
}

async function fixture(existingRoot?: string, hostModelId?: string, imageTools = false) {
  const root = existingRoot ?? temporaryDirectory('kite-session-model-protocol-');
  const workspace = join(root, 'workspace');
  const home = join(root, 'user');
  for (const directory of [workspace, home]) privateDirectory(directory);
  const file = join(home, 'kite-code.jsonc');
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  let rejectNext = false;
  let askNext = false;
  let separateAsks = false;
  let nextResponse: { wait: Promise<void>; phase: 'waiting' | 'reasoning' | 'content' } | undefined;
  let nextFollowUp: Promise<void> | undefined;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({ path, body });
      const hold = nextResponse;
      nextResponse = undefined;
      if (hold?.phase === 'waiting') await hold.wait;
      if (rejectNext) {
        rejectNext = false;
        // This case needs a terminal rejection; the adapter deliberately retries HTTP400.
        return Response.json({ error: { message: 'fixture model rejection' } }, { status: 401 });
      }
      const ask = askNext;
      askNext = false;
      const questions = [{ question: '报告主体？' }, { question: '年度数据？' }];
      const calls = (separateAsks ? questions.map((question) => [question]) : [questions]).map(
        (items, index) => ({
          id: `ask-${index + 1}`,
          name: 'ask_user',
          arguments: JSON.stringify({ questions: items }),
        }),
      );
      if (path.endsWith('/responses'))
        return new Response(
          encodeFrames(
            responseFrames({
              id: `response-${requests.length}`,
              model: String(body.model),
              ...(ask ? { calls } : { text: ['Responses reply'] }),
            }),
          ),
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      const chunk = (delta: unknown, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: 'chat', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      if (hold && hold.phase !== 'waiting') {
        const field = hold.phase === 'reasoning' ? 'reasoning_content' : 'content';
        return new Response(
          new ReadableStream({
            async start(controller) {
              const initial = chunk({ role: 'assistant', [field]: 'obsolete-fragment' }, null);
              controller.enqueue(new TextEncoder().encode(initial));
              await hold.wait;
              if (controller.desiredSize) controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response(
        ask
          ? `${chunk({ tool_calls: calls.map(({ id, ...question }, index) => ({ index, id, type: 'function', function: question })) }, null)}${chunk({}, 'tool_calls')}data: [DONE]\n\n`
          : `${chunk({ content: 'Chat reply' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  const url = `http://127.0.0.1:${provider.port}`;
  const config = {
    modelId: 'chat-a',
    models: [
      { id: 'chat-a', provider: 'compatible', model: 'chat-first', baseURL: `${url}/a/v1` },
      {
        id: 'chat-b',
        provider: 'openai',
        model: 'chat-second',
        baseURL: `${url}/b/v1`,
        protocol: 'chat-completions',
      },
      {
        id: 'response-a',
        provider: 'openai',
        model: 'response-first',
        baseURL: `${url}/a/v1`,
        protocol: 'responses',
      },
      {
        id: 'response-b',
        provider: 'compatible',
        model: 'response-second',
        baseURL: `${url}/b/v1`,
        protocol: 'responses',
      },
    ],
    tools: imageTools ? [{ id: 'files.view_images' }, { id: 'files.reinspect_images' }] : [],
  };
  const route = (id: string) => routeId(id, config.models.find((m) => m.id === id)?.model ?? id);
  function save() {
    const providers = Object.fromEntries(
      config.models.map((m) => [
        m.id,
        {
          type: m.provider === 'compatible' ? 'openai-compatible' : m.provider,
          baseURL: m.baseURL,
          protocol: m.protocol,
          ...(m.provider === 'openai'
            ? { credentialRef: 'credential:12345678-1234-1234-1234-123456789abc' }
            : {}),
          models: { [m.model]: {} },
        },
      ]),
    );
    const selected = config.models.find((m) => m.id === config.modelId)!;
    writeFileSync(
      file,
      JSON.stringify({
        providers,
        agent: {
          model: selected.id + ':' + selected.model,
          ...(config.tools.length
            ? { tools: { mode: 'selected', include: config.tools.map((t) => t.id) } }
            : {}),
        },
      }),
    );
  }
  save();
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  let credentialReads = 0;
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: file,
    ...(hostModelId
      ? { hostConfiguration: { configuration: { modelId: route(hostModelId) } } }
      : {}),
    credentialBackend: {
      kind: 'temporary',
      put: async () => {},
      remove: async () => {},
      resolve: async () => {
        credentialReads++;
        return 'fixture-key';
      },
    },
    permissions: {
      authorize: async () => ({ allowed: true, revision: 'session-protocol-fixture' }),
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const compressionTargets: (true | undefined)[] = [];
  const originalResolver = host.resolveRunConfiguration!;
  const runtime = createRuntime({
    ...host,
    resolveRunConfiguration: async (input) => {
      if (input.command.kind === 'input.follow_up' && nextFollowUp) {
        const held = nextFollowUp;
        nextFollowUp = undefined;
        await held;
      }
      const resolved = await originalResolver(input);
      if (input.command.kind === 'context.compress')
        compressionTargets.push(resolved.verifiedSessionCompressionTarget);
      return resolved;
    },
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: host.permissions!,
  });
  host.permissionManagement!(runtime);
  const service = await startService({
    runtime,
    subjectId: 'owner',
    buildId: 'session-protocol-test',
    configurationManagement: host.configurationManagement!(runtime),
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: service.bootstrap.profile,
      apiMajor: 1,
      requiredCapabilities: ['commands'],
    },
  });
  await client.connect();
  const storeId = (await store.getMetadata()).storeId;
  const createSession = (sessionId: string) =>
    client.createSession({
      expectedStoreId: storeId,
      commandId: `create-${sessionId}`,
      sessionId,
      workspaceId: 'w',
      title: sessionId,
    });
  if (!existingRoot) {
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Protocol fixture',
      rootUri: pathToFileURL(workspace).href,
    });
    await createSession('s');
  }
  return {
    root,
    file,
    compressionTargets,
    config,
    route,
    save,
    host,
    runtime,
    store,
    requests,
    storeId,
    client,
    holdNextFollowUp() {
      const barrier = Promise.withResolvers<void>();
      nextFollowUp = barrier.promise;
      return () => barrier.resolve();
    },
    holdNextResponse(phase: 'waiting' | 'reasoning' | 'content' = 'waiting') {
      const barrier = Promise.withResolvers<void>();
      nextResponse = { wait: barrier.promise, phase };
      return () => barrier.resolve();
    },
    async askNext(split = false) {
      separateAsks = split;
      await initializeLivePermissionFixture({
        runtime,
        profile,
        expectedStoreId: storeId,
        subjectId: 'owner',
        sessionId: 's',
        workspaceId: 'w',
        mode: 'auto',
        trusted: true,
      });
      askNext = true;
    },
    createSession,
    async compress(
      commandId: string,
      sessionId = 's',
      choice?: Pick<CompressContextRequest, 'modelId' | 'reasoningEffort'>,
    ) {
      const session = (await store.getSession(sessionId))!;
      await client.compressContext(sessionId, {
        expectedStoreId: storeId,
        commandId,
        expectedContextSelectionId: session.contextSelectionId,
        ...choice,
        ...(choice?.modelId ? { modelId: route(choice.modelId) } : {}),
      });
      return until(
        async () => ({
          command: await client.getCommand(commandId),
          view: await client.getView(sessionId),
        }),
        ({ command, view }) =>
          command.status === 'rejected' ||
          (command.status === 'applied' &&
            !view.runs.some((run) => run.originCommandId === commandId && run.isActive)),
      ).then(({ command }) => command);
    },
    get credentialReads() {
      return credentialReads;
    },
    rejectNextRequest() {
      rejectNext = true;
    },
    async run(
      commandId: string,
      modelId?: string,
      options: { sessionId?: string; followUp?: boolean; reasoningEffort?: 'high' | 'xhigh' } = {},
    ) {
      const sessionId = options.sessionId ?? 's';
      const identity = {
        expectedStoreId: storeId,
        commandId,
        content: `New task ${commandId}`,
        ...(modelId ? { modelId: route(modelId) } : {}),
        ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
      };
      if (options.followUp) {
        const session = (await store.getSession(sessionId))!;
        await client.followUp(sessionId, {
          ...identity,
          kind: 'input.follow_up',
          afterRunId: null,
          contextSelectionId: session.contextSelectionId,
        });
      } else await client.startRun(sessionId, { ...identity, kind: 'run.start' });
      return until(
        async () => ({
          command: await client.getCommand(commandId),
          view: await client.getView(sessionId),
        }),
        ({ command, view }) => {
          if (command.status === 'rejected') return true;
          const receipt = command.receipt as { runId?: string } | null;
          return (
            command.status === 'applied' &&
            view.runs.some((run) => run.id === receipt?.runId && !run.isActive)
          );
        },
      );
    },
    async close(remove = true) {
      client.disposeNetwork();
      await service.close();
      provider.stop(true);
      if (remove) rmSync(root, { recursive: true, force: true });
    },
  };
}

test('an unselected new session never uses a global model and a later run only inherits its own session', async () => {
  const f = await fixture();
  try {
    const settings = await f.client.getModelSettings('user', { storeId: f.storeId });
    expect(settings.defaultModelId).toBeNull();
    for (const followUp of [false, true]) {
      const attempted = await f.run(`missing-${followUp}`, undefined, { followUp });
      expect(attempted.command).toMatchObject({
        status: 'rejected',
        receipt: { reason: 'model_selection_required' },
      });
      expect(attempted.view.runs).toHaveLength(0);
    }
    expect(f.requests).toHaveLength(0);
    expect(f.credentialReads).toBe(0);
    await f.run('choose', 'response-b', { reasoningEffort: 'high' });
    await f.createSession('other');
    expect(
      (await f.run('other-unselected', undefined, { sessionId: 'other' })).command.status,
    ).toBe('rejected');
    await f.run('other-choose', 'chat-a', { sessionId: 'other' });
    for (const followUp of [false, true]) {
      expect((await f.run(`resume-${followUp}`, undefined, { followUp })).command.status).toBe(
        'applied',
      );
      expect(f.requests.at(-1)).toMatchObject({
        path: '/b/v1/responses',
        body: { model: 'response-second', reasoning: { effort: 'high' } },
      });
    }
    expect(f.requests).toHaveLength(4);
  } finally {
    await f.close();
  }
});

test('the first actual Run fixes only the protocol: a session can switch between compatible models and efforts', async () => {
  const f = await fixture();
  try {
    expect((await f.run('chat-first', 'chat-a')).view.runs.at(-1)?.status).toBe('completed');
    expect(
      (await f.run('chat-other', 'chat-b', { reasoningEffort: 'high' })).view.runs.at(-1)?.status,
    ).toBe('completed');
    expect(f.requests.at(-1)).toMatchObject({
      path: '/b/v1/chat/completions',
      body: { model: 'chat-second', reasoning_effort: 'high' },
    });
    f.config.modelId = 'chat-b';
    f.save();
    expect((await f.run('chat-default')).view.runs.at(-1)?.status).toBe('completed');
    expect(f.requests.at(-1)!.body.model).toBe('chat-second');
    const before = f.requests.length;
    const credentialReadsBefore = f.credentialReads;
    for (const followUp of [false, true]) {
      const rejected = await f.run(`wrong-protocol-${followUp}`, 'response-a', { followUp });
      expect(rejected.command).toMatchObject({
        status: 'rejected',
        receipt: { reason: 'session_model_protocol_locked' },
      });
      expect(rejected.view.runs).toHaveLength(3);
      expect(f.requests).toHaveLength(before);
    }
    expect(f.credentialReads).toBe(credentialReadsBefore);
    await f.createSession('responses');
    expect(
      (await f.run('responses-first', 'response-a', { sessionId: 'responses' })).view.runs.at(-1)
        ?.status,
    ).toBe('completed');
    expect(
      (await f.run('responses-other', 'response-b', { sessionId: 'responses' })).view.runs.at(-1)
        ?.status,
    ).toBe('completed');
    expect(f.requests.at(-1)).toMatchObject({
      path: '/b/v1/responses',
      body: { model: 'response-second' },
    });
    expect(
      (await f.run('responses-wrong', 'chat-a', { sessionId: 'responses' })).command,
    ).toMatchObject({ status: 'rejected', receipt: { reason: 'session_model_protocol_locked' } });
  } finally {
    await f.close();
  }
});

test('preparation rejection creates no protocol lock and cold SQLite history prevents a protocol mutation or default fallback', async () => {
  let f = await fixture();
  try {
    const rejected = await f.run('before-first', 'missing');
    expect(rejected.command.status).toBe('rejected');
    expect(rejected.view.runs).toHaveLength(0);
    expect((await f.run('responses-first', 'response-a')).view.runs.at(-1)?.status).toBe(
      'completed',
    );
    const first = (await f.store.getView('s')).runs[0]!;
    const originalCommand = (await f.store.getCommand(first.originCommandId))!;
    const root = f.root;
    await f.close(false);
    f = await fixture(root);
    f.config.modelId = 'chat-a';
    f.save();
    // The loopback server changed its port. Even the same model ID cannot silently change endpoints.
    expect((await f.run('cold-default')).command).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'session_model_preference_changed' },
    });
    expect(
      (await f.run('cold-responses', 'response-b', { followUp: true })).view.runs.at(-1)?.status,
    ).toBe('completed');
    expect(f.requests).toHaveLength(1);
    const selected = f.config.models.find((model) => model.id === 'response-a')!;
    selected.protocol = 'chat-completions';
    f.save();
    expect((await f.run('same-id-new-protocol', 'response-a')).command).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'session_model_protocol_locked' },
    });
    const currentSession = (await f.store.getSession('s'))!;
    const currentWorkspace = (await f.store.getWorkspace('w'))!;
    let recoveryError: unknown;
    try {
      await f.host.resolveRecoveryRunConfiguration!({
        command: originalCommand,
        run: first,
        session: currentSession,
        workspace: currentWorkspace,
        signal: new AbortController().signal,
      });
    } catch (error) {
      recoveryError = error;
    }
    expect(recoveryError).toMatchObject({ code: 'session_model_protocol_locked' });
    expect(f.requests).toHaveLength(1);
    expect((await f.store.getView('s')).runs[0]!.configuration).toEqual(first.configuration);
  } finally {
    await f.close();
  }
}, 15000);

test('sealed protocol extraction handles processing wrappers and Codex defaults, and never completes invalid history from current settings', () => {
  const manifest = (provider: string, protocol?: 'responses' | 'chat-completions') => ({
    modelId: 'original',
    snapshot: createConfigurationSnapshot({
      modelId: 'original',
      models: [
        {
          id: 'original',
          provider,
          model: 'first',
          baseURL: 'https://fixture.invalid/v1',
          ...(protocol ? { protocol } : {}),
        },
      ],
    }) as unknown as JsonObject,
  });
  expect(runModelProtocol({ configuration: manifest('codex') })).toBe('responses');
  expect(runModelProtocol({ configuration: manifest('compatible') })).toBe('chat-completions');
  const original = manifest('openai', 'responses');
  expect(
    runModelProtocol({
      configuration: {
        modelId: original.modelId,
        snapshot: { kind: 'human_input_processing', originalConfiguration: original.snapshot },
      },
    }),
  ).toBe('responses');
  for (const configuration of [
    null,
    {},
    { ...original, modelId: 'missing' },
    { ...original, snapshot: { ...original.snapshot, digest: 'changed' } },
  ])
    expect(() => runModelProtocol({ configuration })).toThrow('session_model_protocol_unavailable');
});

test('a failed Provider attempt still belongs to the first actual Run and keeps its protocol', async () => {
  const f = await fixture();
  try {
    f.rejectNextRequest();
    const failed = await f.run('first-model-rejected', 'chat-a');
    expect(failed.view.runs).toHaveLength(1);
    expect(failed.view.runs[0]?.status).toBe('failed');
    const blocked = await f.run('other-protocol-after-failure', 'response-a');
    expect(blocked.command).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'session_model_protocol_locked' },
    });
    expect(blocked.view.runs).toHaveLength(1);
    expect(f.requests).toHaveLength(1);
    expect(
      await f.store.readLatestBusinessModelPreference({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
      }),
    ).toBeNull();
    expect((await f.run('retry-within-session')).command.status).toBe('applied');
    expect(f.requests.at(-1)?.body.model).toBe('chat-first');
  } finally {
    await f.close();
  }
});

async function questionPair(
  f: Awaited<ReturnType<typeof fixture>>,
  chosen: string,
  separate = false,
) {
  await f.askNext(separate);
  const first = await f.run('ask-pair', chosen, { reasoningEffort: 'high' });
  expect(first.view.runs.at(-1)?.status).toBe('completed');
  const { interactions } = await f.client.listInteractions('s', { storeId: f.storeId });
  expect(interactions).toHaveLength(separate ? 2 : 1);
  const answer = async (
    firstText: string | null,
    secondText: string | null,
    onSaved?: () => void,
  ) => {
    const secondOnly = separate && firstText === null;
    const card = interactions.find((item) =>
      JSON.stringify(item.request).includes(secondOnly ? '年度数据？' : '报告主体？'),
    )!;
    const value = (text: string | null) => (text === null ? null : { text });
    const answers: JsonObject = separate
      ? { q1: value(firstText ?? secondText) }
      : { q1: value(firstText), q2: value(secondText) };
    const response = await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.storeId,
      commandId: secondOnly ? 'reply-q2' : 'reply-q1',
      expectedRevision: card.revision,
      answer: { kind: 'question', answers },
    });
    expect(response).toMatchObject({
      status: 'applied',
      receipt: { outcome: 'answer_saved', interactionId: card.id },
    });
    const delivery = (response.receipt as { deliveryCommandId?: string }).deliveryCommandId;
    onSaved?.();
    if (!delivery) return;
    await f.runtime.waitForCommand(delivery, { timeoutMs: 5000 });
    const command = await f.client.getCommand(delivery);
    expect(response.receipt).toMatchObject({
      deliveryTargetRunId:
        command.kind === 'input.steer' ? (command.receipt as { runId: string }).runId : null,
    });
    return command;
  };
  return answer;
}

for (const [chosen, defaultId, model, endpoint] of [
  ['response-a', 'chat-a', 'response-first', '/a/v1/responses'],
  ['chat-b', 'response-a', 'chat-second', '/b/v1/chat/completions'],
] as const)
  test(`one late ask_user reply uses the selected ${chosen} model when the default is ${defaultId}`, async () => {
    const f = await fixture();
    try {
      f.config.modelId = defaultId;
      f.save();
      const answer = await questionPair(f, chosen);
      const first = await answer('给一份示例', '随便给');
      expect(first).toMatchObject({ status: 'applied', kind: 'input.follow_up' });
      expect(await answer('给一份示例', '随便给')).toEqual(first);
      expect(f.requests).toHaveLength(3);
      expect(JSON.stringify(f.requests[2]?.body)).toContain('给一份示例');
      expect(JSON.stringify(f.requests[2]?.body)).toContain('随便给');
      for (const entry of f.requests.slice(2)) {
        expect(entry).toMatchObject({
          path: endpoint,
          body: {
            model,
            ...(chosen === 'response-a'
              ? { reasoning: { effort: 'high' } }
              : { reasoning_effort: 'high' }),
          },
        });
      }
      const messages = (await f.client.listMessages('s')).filter(
        (m) => m.inputKind === 'interaction.answer',
      );
      expect(messages.map((m) => askUserReply(m.content))).toMatchObject([
        {
          questions: [
            { questionId: 'q1', answer: { text: '给一份示例' } },
            { questionId: 'q2', answer: { text: '随便给' } },
          ],
        },
      ]);
    } finally {
      await f.close();
    }
  });

test('a grouped reply retried before delivery retains one receipt and opens one Run', async () => {
  const f = await fixture();
  let release: (() => void) | undefined;
  try {
    const answer = await questionPair(f, 'response-a');
    release = f.holdNextFollowUp();
    const saved = Promise.withResolvers<void>();
    const first = answer('第一题答案', '第二题答案', saved.resolve);
    await saved.promise;
    const second = answer('第一题答案', '第二题答案', release);
    const deliveries = await Promise.all([first, second]);
    for (const delivery of deliveries)
      expect(delivery).toMatchObject({ kind: 'input.follow_up', status: 'applied' });
    expect(deliveries[0]!.id).toBe(deliveries[1]!.id);
    expect(
      (await f.client.listMessages('s'))
        .filter((row) => row.inputKind === 'interaction.answer')
        .map((row) => row.answerDeliveryKind),
    ).toEqual(['input.follow_up']);
    const view = await f.client.getView('s');
    expect(view.runs.map((r) => r.status)).toEqual(['completed', 'completed']);
    expect(
      view.messages
        .filter((m) => m.runId === view.runs[1]!.id)
        .map((m) => m.originCommandId ?? m.role),
    ).toEqual(['reply-q1', 'assistant']);
    expect(f.requests).toHaveLength(3);
    const wire = JSON.stringify(f.requests.at(-1)?.body);
    expect(wire.match(/第一题答案/g)).toHaveLength(1);
    expect(wire.match(/第二题答案/g)).toHaveLength(1);
    expect(await answer('第一题答案', '第二题答案')).toEqual(deliveries[1]);
    expect(f.requests).toHaveLength(3);
  } finally {
    release?.();
    await f.close();
  }
});

test.each([
  ['response-a', 'waiting'],
  ['chat-b', 'waiting'],
  ['chat-b', 'reasoning'],
  ['chat-b', 'content'],
] as const)('an answer from a separate ask_user call interrupts a held first response, steers that run and appears once (%s %s)', async (chosen, phase) => {
  const f = await fixture();
  let release: (() => void) | undefined;
  try {
    const answer = await questionPair(f, chosen, true);
    release = f.holdNextResponse(phase);
    const first = answer('先交第一题', null);
    await until(
      async () => f.requests.length,
      (n) => n === 3,
    );
    if (phase !== 'waiting')
      await until(
        () => f.client.listMessages('s'),
        (rows) => rows.some((row) => row.status === 'incomplete' && row.firstOutput === phase),
      );
    // The old response remains held until after the new one has finished.
    const second = await answer(null, '再交第二题');
    expect(await first).toMatchObject({ kind: 'input.follow_up', status: 'applied' });
    expect(second).toMatchObject({ kind: 'input.steer', status: 'applied' });
    const view = await until(
      () => f.client.getView('s'),
      (view) => view.runs.every((run) => !run.isActive),
    );
    expect(view.runs.map((r) => r.status)).toEqual(['completed', 'completed']);
    const replies = (await f.client.listMessages('s')).filter(
      (m) => m.inputKind === 'interaction.answer',
    );
    expect(replies.map((m) => m.runId)).toEqual([view.runs[1]!.id, view.runs[1]!.id]);
    expect(replies.map((m) => m.originCommandId)).toEqual(['reply-q1', 'reply-q2']);
    expect(replies.map((m) => m.answerDeliveryKind)).toEqual(['input.follow_up', 'input.steer']);
    expect(replies.map((m) => JSON.parse(m.content).questions[0].question)).toEqual([
      '报告主体？',
      '年度数据？',
    ]);
    expect(view.messages.filter((m) => m.runId === view.runs[1]!.id).map((m) => m.role)).toEqual([
      'user',
      'user',
      'assistant',
    ]);
    expect(
      view.executions.filter((e) => e.runId === view.runs[1]!.id && e.kind === 'model'),
    ).toMatchObject([
      { status: 'cancelled', result: { code: 'model_interrupted_by_steer' } },
      { status: 'succeeded' },
    ]);
    expect(f.requests).toHaveLength(4);
    const path = chosen === 'chat-b' ? '/b/v1/chat/completions' : '/a/v1/responses';
    expect(f.requests.slice(2).map((entry) => entry.path)).toEqual([path, path]);
    const final = JSON.stringify(f.requests.at(-1)?.body);
    expect(final).not.toContain('obsolete-fragment');
    expect(final.match(/先交第一题/g)).toHaveLength(1);
    expect(final.match(/再交第二题/g)).toHaveLength(1);
  } finally {
    release?.();
    await f.close();
  }
});

test('a delayed answer follows the last business choice, while skipping and ordinary inputs stay independent', async () => {
  const f = await fixture();
  try {
    const answer = await questionPair(f, 'response-a');
    await f.run('explicit-switch', 'response-b', { reasoningEffort: 'xhigh' });
    expect(await answer(null, '先给通用模板')).toMatchObject({ status: 'applied' });
    expect(f.requests.at(-1)).toMatchObject({
      path: '/b/v1/responses',
      body: { model: 'response-second', reasoning: { effort: 'xhigh' } },
    });
    const before = f.requests.length;
    const [sent] = (await f.client.listMessages('s')).filter(
      (row) => row.inputKind === 'interaction.answer',
    );
    expect(askUserReply(sent!.content)?.questions).toEqual([
      { questionId: 'q2', question: '年度数据？', answer: { text: '先给通用模板' } },
    ]);
    const ordinary = await f.run('question-reply-ordinary', undefined, { followUp: true });
    expect(ordinary.command.status).toBe('applied');
    expect(f.requests).toHaveLength(before + 1);
    expect(f.requests.at(-1)?.body.model).toBe('response-second');
    expect(
      (await f.client.listMessages('s')).filter((m) => m.inputKind === 'interaction.answer'),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a changed endpoint cannot receive a saved answer through a stale model selection', async () => {
  const f = await fixture();
  try {
    const answer = await questionPair(f, 'response-a');
    const before = f.credentialReads;
    f.config.models.find((m) => m.id === 'response-a')!.baseURL += '/different';
    f.save();
    const rejected = await answer('原连接限定', null);
    expect(rejected).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'session_model_preference_changed' },
    });
    expect(await answer('原连接限定', null)).toEqual(rejected);
    expect(f.requests).toHaveLength(2);
    expect(f.credentialReads).toBe(before);
    expect(
      (await f.client.listMessages('s')).some((m) => m.inputKind === 'interaction.answer'),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('manual compression re-resolves the last successful business model and effort, not the changed default', async () => {
  const f = await fixture();
  try {
    await f.run('chosen-response', 'response-b', { reasoningEffort: 'xhigh' });
    const before = f.requests.length;
    await f.compress('compact-response');
    expect(f.requests.length).toBe(before + 1);
    expect(f.requests.at(-1)).toMatchObject({
      path: '/b/v1/responses',
      body: { model: 'response-second', reasoning: { effort: 'xhigh' } },
    });
  } finally {
    await f.close();
  }
});

for (const change of ['endpoint', 'provider', 'protocol', 'model', 'missing'] as const)
  test(`manual compression refuses changed historical target: ${change}`, async () => {
    const f = await fixture();
    try {
      await f.run('chosen-response', 'response-b', { reasoningEffort: 'xhigh' });
      const target = f.config.models.find((model) => model.id === 'response-b')!;
      if (change === 'endpoint') target.baseURL += '/changed';
      if (change === 'provider') target.provider = 'openai';
      if (change === 'protocol') target.protocol = 'chat-completions';
      if (change === 'model') target.model = 'other';
      if (change === 'missing')
        f.config.models = f.config.models.filter((model) => model.id !== target.id);
      f.save();
      const before = f.requests.length;
      const result = await f.compress('compact-changed').then(
        (value) => value,
        (error) => error,
      );
      expect(result.status === 'rejected' || result.code !== undefined).toBe(true);
      expect(f.requests.length).toBe(before);
      expect(f.credentialReads).toBe(0);
    } finally {
      await f.close();
    }
  });

test('manual compression honors the session over a process-wide model and retains the first protocol', async () => {
  const f = await fixture(undefined, 'chat-a');
  try {
    await f.run('selected-responses', 'response-b', { reasoningEffort: 'xhigh' });
    const before = f.requests.length;
    expect((await f.compress('host-ignored')).status).toBe('applied');
    expect(f.requests).toHaveLength(before + 1);
    expect(f.requests.at(-1)?.body.model).toBe('response-second');
  } finally {
    await f.close();
  }
});

test('manual compression dispatches the selected model and effort before any business turn uses them', async () => {
  const f = await fixture();
  try {
    await f.run('original-chat', 'chat-a', { reasoningEffort: 'high' });
    const before = f.requests.length;
    const command = await f.compress('compact-selected-chat', 's', {
      modelId: 'chat-b',
      reasoningEffort: 'low',
    });
    expect((await f.store.getCommand(command.id))?.request).toMatchObject({
      modelId: f.route('chat-b'),
      reasoningEffort: 'low',
    });
    expect(f.requests).toHaveLength(before + 1);
    expect(f.requests.at(-1)).toMatchObject({
      path: '/b/v1/chat/completions',
      body: { model: 'chat-second', reasoning_effort: 'low' },
    });
    expect(
      await f.compress('compact-wrong-protocol', 's', { modelId: 'response-a' }),
    ).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'session_model_protocol_locked' },
    });
    expect(f.requests).toHaveLength(before + 1);
  } finally {
    await f.close();
  }
});

test('empty session manual compression invents neither a historical model nor a provider request', async () => {
  const f = await fixture();
  try {
    await f.compress('empty-compress');
    expect(f.requests).toHaveLength(0);
    expect(
      await f.store.readLatestBusinessModelPreference({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
      }),
    ).toBeNull();
  } finally {
    await f.close();
  }
});

for (const imageTools of [true, false])
  test(`fresh runs do not opt into archive reinspection compression even with a legacy configuration: ${imageTools}`, async () => {
    const f = await fixture(undefined, undefined, imageTools);
    try {
      await f.run('business-before-compress', 'response-b', { reasoningEffort: 'xhigh' });
      await f.compress('registered-compress');
      expect(f.compressionTargets).toEqual([undefined]);
    } finally {
      await f.close();
    }
  });

test('removing archive reinspection from current assembly withholds compression target', async () => {
  const f = await fixture(undefined, undefined, true);
  try {
    await f.run('business-before-removal', 'response-b', { reasoningEffort: 'xhigh' });
    f.config.tools = [{ id: 'files.view_images' }];
    f.save();
    await f.compress('without-reinspection');
    expect(f.compressionTargets).toEqual([undefined]);
  } finally {
    await f.close();
  }
});

test('archive target rejects hidden, unselected, wrong-owner and wrong-version tools', () => {
  const tools = [
    { id: 'files.view_images', version: '1' },
    { id: 'files.reinspect_images', version: '1' },
  ];
  const extension = { id: 'builtin.files', version: '1', tools };
  const ids = tools.map((tool) => tool.id);
  expect(hasCompressionArchiveTools([extension], ids, [])).toBe(true);
  expect(hasCompressionArchiveTools([extension], ids, [ids[1]!])).toBe(false);
  expect(hasCompressionArchiveTools([extension], [ids[0]!], [])).toBe(false);
  expect(hasCompressionArchiveTools([{ ...extension, id: 'untrusted.files' }], ids, [])).toBe(
    false,
  );
  expect(hasCompressionArchiveTools([{ ...extension, version: 'other' }], ids, [])).toBe(false);
  expect(
    hasCompressionArchiveTools(
      [{ ...extension, tools: [tools[0]!, { ...tools[1]!, version: 'other' }] }],
      ids,
      [],
    ),
  ).toBe(false);
});
