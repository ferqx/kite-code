import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { createImageGenerationExtension } from '@kite-ai/agent/files';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { AgentClient } from '@kite-ai/client';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { CODEX_BASE_URL, createCodexLocalSource } from '../../src/codex-auth';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { imageGenerationBinding, latestOpenAIImageModel } from '../../src/image-generation';
import { routeId } from '../../src/user-configuration';
import { historyReview } from '../fixtures/history-review';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { encodeFrames, responseFrames } from '../fixtures/responses-wire';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAALCAYAAABCm8wlAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFklEQVQYlWMoWvH6Pz7MMKrgP3XCAQDduAlwja49KQAAAABJRU5ErkJggg==';
const prompt = 'A blue kite in the sky';
const call = { id: 'paint', name: 'generate_image', arguments: JSON.stringify({ prompt }) };
function reply(responses: boolean, first: boolean, invocation = call) {
  const delta = first
    ? {
        tool_calls: [
          {
            index: 0,
            id: invocation.id,
            type: 'function',
            function: { name: invocation.name, arguments: invocation.arguments },
          },
        ],
      }
    : { content: 'Done' };
  const chunk = (delta: unknown, reason: string | null) =>
    'data: ' +
    JSON.stringify({
      id: 'main',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) +
    '\n\n';
  return new Response(
    responses
      ? encodeFrames(
          responseFrames(
            first ? { id: 'first', calls: [invocation] } : { id: 'second', text: ['Done'] },
          ),
        )
      : [chunk(delta, null), chunk({}, first ? 'tool_calls' : 'stop'), 'data: [DONE]\n\n'].join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

async function fixture(
  protocol: 'responses' | 'chat-completions',
  options: {
    history?: ReturnType<typeof historyReview>;
    image?: () => Response | Promise<Response>;
    catalog?: () => Response;
    disabledImageModels?: string[];
    mode?: 'full' | 'accept_edits' | 'auto';
    disabled?: boolean;
    provider?: string;
  } = {},
) {
  const root = temporaryDirectory('kite-generate-');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  privateDirectory(profile.profilePath);
  const user = join(profile.profilePath, 'config.jsonc');
  const requests: {
    path: string;
    method?: string;
    body: Record<string, unknown>;
    authorization: string | null;
    account?: string | null;
    turn?: string | null;
  }[] = [];
  // Record discovery separately from the generation and approval exchange.
  const discovery: Record<string, unknown>[] = [];
  function discover(body: Record<string, unknown>) {
    if (discovery.length || options.disabled || (options.provider && options.provider !== 'codex'))
      return;
    discovery.push(body);
    return reply(protocol === 'responses', true, {
      id: 'find-image',
      name: 'search_tools',
      arguments: JSON.stringify({ name: 'generate_image' }),
    });
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = request.body ? ((await request.json()) as Record<string, unknown>) : {};
      const search = discover(body);
      if (search) return search;
      requests.push({
        path,
        method: request.method,
        body,
        authorization: request.headers.get('authorization'),
      });
      if (path === '/v1/models')
        return (
          options.catalog?.() ??
          Response.json({
            data: [
              { id: 'gpt-image-2.6-flare' },
              { id: 'gpt-image-2.5-sunburst' },
              { id: 'local' },
              { id: 'gpt-image-2.6-sunburst' },
              { id: 'gpt-image-2.6-sunburst-2026-11-04' },
            ],
          })
        );
      if (path === '/v1/images/generations')
        return options.image?.() ?? Response.json({ data: [{ b64_json: png }] });
      return reply(
        protocol === 'responses',
        requests.length === 1 && !options.disabled && !options.provider,
        options.history
          ? {
              ...call,
              arguments: JSON.stringify({ prompt: 'confidential: FIXTURE_CONTENT_MUST_NOT_LEAVE' }),
            }
          : call,
      );
    },
  });
  const codex = options.provider === 'codex';
  const home = join(root, 'codex');
  if (codex) {
    privateDirectory(home);
    const token = [
      '{"alg":"RS256"}',
      JSON.stringify({
        sub: 'local',
        exp: 4102444800,
        iss: 'https://auth.openai.com',
        'https://api.openai.com/auth': { chatgpt_account_id: 'test-account' },
      }),
      'test',
    ]
      .map((value) => Buffer.from(value).toString('base64url'))
      .join('.');
    writeFileSync(
      join(home, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          access_token: token,
          id_token: token,
          account_id: 'test-account',
          refresh_token: 'not-used',
        },
      }),
      { mode: 0o600 },
    );
    writeFileSync(join(home, 'config.toml'), 'model = "local"');
  }
  const localCodex =
    codex &&
    createCodexLocalSource({
      codexHome: home,
      fetch: Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          const path = String(input);
          const body = JSON.parse(String(init?.body));
          const search = discover(body);
          if (search) return search;
          requests.push({
            path,
            body,
            authorization: headers.get('authorization'),
            account: headers.get('chatgpt-account-id'),
            turn: headers.get('x-codex-image-turn-id'),
          });
          if (path === `${CODEX_BASE_URL}/images/generations`)
            return options.image?.() ?? Response.json({ data: [{ b64_json: png }] });
          return reply(true, requests.length === 1);
        },
        { preconnect: fetch.preconnect },
      ),
    });
  const credentialBackend = createTemporaryCredentialBackend();
  const credential = await createCredentialVault({ backend: credentialBackend }).put(
    'fixture-only',
  );
  writeFileSync(
    user,
    JSON.stringify(
      localCodex
        ? {}
        : {
            providers: {
              paint: {
                type: options.provider ?? 'openai',
                protocol,
                baseURL: `http://127.0.0.1:${server.port}/v1`,
                credentialRef: credential.id,
                models: {
                  local: {},
                  ...Object.fromEntries(
                    (options.disabledImageModels ?? []).map((name) => [name, { enabled: false }]),
                  ),
                },
              },
            },
            agent: {
              ...(options.disabled ? { tools: { mode: 'selected', include: ['files.read'] } } : {}),
            },
          },
    ),
  );
  let store: Awaited<ReturnType<typeof openSqliteStore>>;
  const start = async () => {
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: user,
      localCodex,
      ordinaryHostTools: true,
      credentialBackend,
    });
    store = await openSqliteStore(profile);
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      extensions: host.extensions,
      permissions: host.permissions!,
      async resolveRunConfiguration(input) {
        const binding = await host.resolveRunConfiguration!(input);
        return options.history?.select(binding) ?? binding;
      },
    });
    host.permissionManagement?.(runtime);
    return runtime;
  };
  let runtime = await start();
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  const { storeId: expectedStoreId } = await runtime.getMetadata();
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'generate',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({ ...scope, commandId: 'new', workspaceId: 'w', title: 'Generate' });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    ...scope,
    workspaceId: 'w',
    mode: options.mode ?? 'full',
    trusted: true,
  });
  await runtime.submitCommand({
    ...scope,
    commandId: 'draw',
    request: {
      kind: 'run.start',
      modelId: routeId(localCodex ? localCodex.discover()!.alias : 'paint', 'local'),
      content: 'Draw a kite',
    },
  });
  return {
    scope,
    discovery,
    requests,
    get runtime() {
      return runtime;
    },
    async connect() {
      const identity = {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: profile.profileAccessKey,
      };
      service = await startService({
        runtime,
        profile: identity,
        buildId: 'image-fixture',
        subjectId: scope.subjectId,
      });
      const client = new AgentClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: {
          profile: identity,
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'output_files'],
        },
      });
      await client.connect();
      return client;
    },
    async finish() {
      const deadline = Date.now() + 15000;
      for (;;) {
        const view = await runtime.getView('s');
        const run = view.runs.find((r) => r.originCommandId === 'draw');
        if (run && !run.isActive) return { view, run };
        if (Date.now() > deadline)
          throw Error(
            JSON.stringify({
              command: await runtime.getCommand('draw'),
              executions: view.executions.map((e) => [e.definitionId, e.status]),
            }),
          );
        await Bun.sleep(10);
      }
    },
    async approvals() {
      return (await store.listInteractions(scope)).interactions;
    },
    async reopen() {
      await runtime.close();
      runtime = await start();
    },
    async expectNoOutputs() {
      expect((await runtime.queryOutputFiles(scope)).items).toEqual([]);
      expect(
        (await runtime.queryOutputFiles({ ...scope, generatedImagesOnly: true })).items,
      ).toEqual([]);
    },
    async close() {
      server.stop(true);
      if (service) await service.close();
      else await runtime.close();
      removeTemporaryDirectory(root);
    },
  };
}

for (const protocol of ['chat-completions', 'responses'] as const) {
  test(`OpenAI ${protocol} generates one PNG and reopens the original delivery`, async () => {
    const f = await fixture(protocol);
    try {
      const { view, run } = await f.finish();
      expect(f.discovery).toHaveLength(1);
      expect(JSON.stringify(f.discovery[0]!.tools)).not.toContain('generate_image');
      expect(JSON.stringify(f.discovery[0]!.tools)).toContain('search_tools');
      expect(JSON.stringify(f.requests[0]!.body.tools)).toContain('generate_image');
      const route = protocol === 'responses' ? '/v1/responses' : '/v1/chat/completions';
      expect(f.requests.map((r) => r.path)).toEqual([
        route,
        '/v1/models',
        '/v1/images/generations',
        route,
      ]);
      expect(f.requests[1]).toMatchObject({
        method: 'GET',
        authorization: 'Bearer fixture-only',
        body: {},
      });
      expect(f.requests[2]).toMatchObject({
        method: 'POST',
        authorization: 'Bearer fixture-only',
        body: { prompt, model: 'gpt-image-2.6-sunburst', n: 1, output_format: 'png' },
      });
      expect(run.status).toBe('completed');
      const tool = view.executions.find((e) => e.definitionId === 'image.generate')!;
      expect({ status: tool.status, result: tool.result }).toMatchObject({
        status: 'succeeded',
        result: { details: { requestedModel: 'gpt-image-2.6-sunburst' } },
      });
      expect(JSON.stringify([view, f.requests])).not.toContain(png);
      const files = await f.runtime.queryOutputFiles({ ...f.scope, runId: run.id });
      expect(files.items).toEqual([]);
      expect(files.nextCursor).toBeUndefined();
      expect((await f.runtime.queryOutputFiles(f.scope)).items).toEqual([]);
      const page = await f.runtime.queryOutputFiles({
        ...f.scope,
        runId: run.id,
        generatedImagesOnly: true,
      });
      expect(page.items).toHaveLength(1);
      const file = page.items[0]!;
      expect(file.mediaType).toBe('image/png');
      expect(file.name).toMatch(/^image-[0-9a-f]+\.png$/);
      expect(JSON.stringify(f.requests[3]!.body)).toContain(file.name);
      await f.reopen();
      const output = await f.runtime.resolveOutputFile({ ...f.scope, target: file });
      expect(output.reference.scope).toEqual({ kind: 'execution', id: tool.id });
      const bytes = await f.runtime.readArtifact({
        ...f.scope,
        scope: output.reference.scope,
        refId: output.reference.id,
      });
      expect(Buffer.from(bytes.content).toString('base64')).toBe(png);
      expect(
        (await f.runtime.listOutputLibrary({ ...f.scope, category: 'images' })).items.map(
          (x) => x.fileId,
        ),
      ).toEqual([file.fileId]);
      const denied = await f.runtime
        .resolveOutputFile({ ...f.scope, subjectId: 'other', target: file })
        .then(
          () => null,
          (error) => error.code,
        );
      expect(denied).toBe('output_scope_denied');
      const source = await f.runtime.getSession('s');
      await f.runtime.forkSession({
        expectedStoreId: f.scope.expectedStoreId,
        subjectId: f.scope.subjectId,
        sourceSessionId: 's',
        newSessionId: 'fork',
        expectedContextSelectionId: source!.contextSelectionId,
        commandId: 'fork',
        title: 'Fork',
      });
      const forkScope = { ...f.scope, sessionId: 'fork' };
      expect((await f.runtime.queryOutputFiles(forkScope)).items).toEqual([]);
      const copied = (await f.runtime.queryOutputFiles({ ...forkScope, generatedImagesOnly: true }))
        .items[0]!;
      expect(
        (await f.runtime.resolveOutputFile({ ...forkScope, target: copied })).reference,
      ).toEqual(output.reference);
      const client = await f.connect();
      for (const sessionId of ['s', 'fork']) {
        const scope = { storeId: f.scope.expectedStoreId, sessionId };
        expect((await client.queryOutputFiles({ scope })).items).toEqual([]);
        const file = (await client.queryOutputFiles({ scope, generatedImagesOnly: true }))
          .items[0]!;
        const session = (await f.runtime.getSession(sessionId))!;
        const window = await client.readConversationWindow(sessionId, {
          storeId: scope.storeId,
          contextSelectionId: session.contextSelectionId,
          upperSeq: session.nextSeq,
        });
        expect(window.outputs?.flatMap((entry) => entry.items) ?? []).toEqual([]);
        if (sessionId === 's') {
          expect(window.outputs?.find((entry) => entry.runId === run.id)).toMatchObject({
            items: [],
          });
          expect(window.outputs?.some((entry) => entry.nextCursor)).toBe(false);
        }
        const stream = await client.readOutputFileStream(file);
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream.content) chunks.push(chunk);
        expect(Buffer.concat(chunks).toString('base64')).toBe(png);
      }
      // Native tool image reads use the exact receipt; bytes never enter this JSON projection.
      const receipt = await client.getExecution(tool.id);
      expect(receipt.result).toMatchObject({
        outcome: 'succeeded',
        artifactRefs: [{ mediaType: 'image/png', scope: { kind: 'execution', id: tool.id } }],
      });
      expect(JSON.stringify(receipt)).not.toContain(png);
      expect(f.requests).toHaveLength(4);
    } finally {
      await f.close();
    }
  }, 60000);
}

test('OpenAI picks the highest numeric release and skips snapshots, retired aliases, and previews', () => {
  const entries = [
    'gpt-image-2.9-sunburst',
    'gpt-image-2.10-flare',
    'gpt-image-2.10-sunburst',
    'gpt-image-3-preview',
    'gpt-image-3-2026-12-01',
    'gpt-image-3-flare-2026-12-01',
    'ft:gpt-image-5',
    'chatgpt-image-latest',
    'gpt-image-02.99',
    'gpt-image-1.5',
  ];
  expect(latestOpenAIImageModel(entries)).toBe('gpt-image-2.10-sunburst');
  expect(latestOpenAIImageModel([...entries].reverse())).toBe('gpt-image-2.10-sunburst');
  expect(latestOpenAIImageModel([...entries, 'gpt-image-3'])).toBe('gpt-image-3');
  expect(latestOpenAIImageModel(['gpt-image-2.5-flare', 'gpt-image-2'])).toBe(
    'gpt-image-2.5-flare',
  );
  expect(latestOpenAIImageModel(['chatgpt-image-latest', 'gpt-image-1.5'])).toBe(
    'gpt-image-2.6-sunburst',
  );
  expect(latestOpenAIImageModel([])).toBe('gpt-image-2.6-sunburst');
});

test('a restricted model catalog uses the current default without exposing the prompt or retrying generation', async () => {
  const f = await fixture('responses', {
    catalog: () => new Response('no model access', { status: 403 }),
  });
  try {
    const { view } = await f.finish();
    expect(f.requests.map((r) => r.path)).toEqual([
      '/v1/responses',
      '/v1/models',
      '/v1/images/generations',
      '/v1/responses',
    ]);
    expect(f.requests[2]!.body.model).toBe('gpt-image-2.6-sunburst');
    expect(view.executions.find((e) => e.definitionId === 'image.generate')?.status).toBe(
      'succeeded',
    );
    expect(JSON.stringify(view)).not.toContain('no model access');
  } finally {
    await f.close();
  }
}, 30000);

test('conversation model visibility does not restrict the image generation model', async () => {
  const f = await fixture('responses', { disabledImageModels: ['gpt-image-2.6-sunburst'] });
  try {
    const { view } = await f.finish();
    expect(f.requests[2]!.body.model).toBe('gpt-image-2.6-sunburst');
    expect(view.executions.find((e) => e.definitionId === 'image.generate')?.result).toMatchObject({
      details: { requestedModel: 'gpt-image-2.6-sunburst' },
    });
  } finally {
    await f.close();
  }
}, 30000);

test('a later generation can use a newly advertised model without a restart or a second POST', async () => {
  const requested: string[] = [];
  const catalogs = [['gpt-image-2.5-sunburst'], ['gpt-image-2.5-sunburst', 'gpt-image-2.6-flare']];
  const generate = imageGenerationBinding({
    provider: 'openai',
    baseURL: 'https://example.invalid/v1',
    apiKey: 'fixture-only',
    transport: Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (String(url).endsWith('/models'))
          return Response.json({ data: catalogs.shift()!.map((id) => ({ id })) });
        requested.push(JSON.parse(String(init?.body)).model);
        return Response.json({ data: [{ b64_json: png }] });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  for (const runId of ['first', 'next'])
    await generate({ runId, prompt, signal: new AbortController().signal });
  expect(requested).toEqual(['gpt-image-2.5-sunburst', 'gpt-image-2.6-flare']);
});

test('cancellation while checking the catalog stops before the billable POST', async () => {
  const abort = new AbortController();
  const urls: string[] = [];
  const generate = imageGenerationBinding({
    provider: 'openai',
    baseURL: 'https://example.invalid/v1',
    apiKey: 'fixture-only',
    transport: Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        urls.push(String(url));
        abort.abort();
        init!.signal!.throwIfAborted();
        return Response.json({});
      },
      { preconnect: fetch.preconnect },
    ),
  });
  expect(await generate({ prompt, runId: 'r', signal: abort.signal })).toEqual({
    outcome: 'cancelled',
    code: 'image_generation_cancelled',
  });
  expect(urls).toEqual(['https://example.invalid/v1/models']);
});

test('lost local validation capacity during discovery blocks the billable image POST', async () => {
  const urls: string[] = [];
  const generate = imageGenerationBinding({
    provider: 'openai',
    baseURL: 'https://example.invalid/v1',
    apiKey: 'fixture-only',
    transport: Object.assign(
      async (url: Parameters<typeof fetch>[0]) => {
        urls.push(String(url));
        return Response.json({ data: [] });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  expect(
    await generate({
      prompt,
      runId: 'r',
      signal: new AbortController().signal,
      canValidate: () => urls.length === 0,
    }),
  ).toEqual({
    outcome: 'failed',
    code: 'image_process_exit_unconfirmed',
  });
  expect(urls).toEqual(['https://example.invalid/v1/models']);
});

test('a delivery failure preserves a successful provider response without another request', async () => {
  let requests = 0,
    publications = 0;
  const generator = createImageGenerationExtension(async () => {
    requests++;
    return { outcome: 'succeeded', bytes: Buffer.from(png, 'base64'), requestedModel: 'fixture' };
  }).tools![0]!;
  const result = await generator.execute({ prompt }, {
    runId: 'run',
    executionId: 'paint',
    signal: new AbortController().signal,
    artifacts: {
      async publish() {
        publications++;
        throw Error('private failure');
      },
    },
  } as unknown as Parameters<typeof generator.execute>[1]);
  expect(result).toMatchObject({
    outcome: 'outcome_unknown',
    content: 'image_generation_delivery_unconfirmed',
    details: { providerSucceeded: true, providerRequested: true, stage: 'publication' },
  });
  expect(JSON.stringify(result)).not.toContain('private failure');
  expect([requests, publications]).toEqual([1, 1]);
});

test('a stalled catalog expires independently and only the current default goes to the image endpoint', async () => {
  const calls: string[] = [];
  const generate = imageGenerationBinding({
    provider: 'openai',
    baseURL: 'https://example.invalid/v1',
    apiKey: 'fixture-only',
    transport: Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        calls.push(String(url));
        if (String(url).endsWith('/models')) {
          const signal = init!.signal!;
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          signal.throwIfAborted();
        }
        init!.signal!.throwIfAborted();
        return Response.json({ data: [{ b64_json: png }] });
      },
      { preconnect: fetch.preconnect },
    ),
  });
  expect(
    await generate({ prompt, runId: 'r', signal: new AbortController().signal }),
  ).toMatchObject({
    outcome: 'succeeded',
    requestedModel: 'gpt-image-2.6-sunburst',
  });
  expect(calls).toEqual([
    'https://example.invalid/v1/models',
    'https://example.invalid/v1/images/generations',
  ]);
}, 10000);

test('image generation works even if all image IDs are hidden from the conversation model list', async () => {
  const disabledImageModels = [
    'gpt-image-2.5-sunburst',
    'gpt-image-2.6-flare',
    'gpt-image-2.6-sunburst',
  ];
  const f = await fixture('responses', { disabledImageModels });
  try {
    const { view } = await f.finish();
    expect(f.requests.map((r) => r.path)).toEqual([
      '/v1/responses',
      '/v1/models',
      '/v1/images/generations',
      '/v1/responses',
    ]);
    expect(f.requests[2]!.body.model).toBe('gpt-image-2.6-sunburst');
    expect(view.executions.find((e) => e.definitionId === 'image.generate')?.result).toMatchObject({
      outcome: 'succeeded',
      details: { requestedModel: 'gpt-image-2.6-sunburst' },
    });
  } finally {
    await f.close();
  }
}, 30000);

for (const provider of ['openai', 'codex'] as const) {
  test(`${provider} exposes a dispatched live image tool before the provider returns pixels`, async () => {
    const waiting = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const f = await fixture('responses', {
      provider: provider === 'codex' ? provider : undefined,
      image: async () => {
        waiting.resolve();
        await released.promise;
        return Response.json({ data: [{ b64_json: png }] });
      },
    });
    try {
      await waiting.promise;
      const client = await f.connect();
      const view = await client.getSessionState('s');
      const tool = view.executions.find((e) => e.definitionId === 'image.generate');
      if (!tool) throw Error('missing_live_image_execution');
      expect(tool).toMatchObject({
        kind: 'tool',
        definitionVersion: '1',
        authorization: { dispatched: true },
        toolInput: { prompt },
        cancelRequestedAt: null,
      });
      expect(['dispatching', 'running']).toContain(tool.status);
      expect(view.runs.find((run) => run.id === tool.runId)?.isActive).toBe(true);
      await f.expectNoOutputs();
      released.resolve();
      const finished = await f.finish();
      expect(finished.view.executions.find((e) => e.id === tool.id)?.status).toBe('succeeded');
      expect(f.requests.filter((r) => r.path.endsWith('/images/generations'))).toHaveLength(1);
    } finally {
      released.resolve();
      await f.close();
    }
  }, 30000);
}

test('Codex uses the signed-in account and its own Images endpoint without a separate approval', async () => {
  const f = await fixture('responses', { provider: 'codex', mode: 'accept_edits' });
  try {
    const { run, view } = await f.finish();
    expect(await f.approvals()).toHaveLength(0);
    expect(f.requests.map((r) => r.path)).toEqual(
      ['/responses', '/images/generations', '/responses'].map((path) => CODEX_BASE_URL + path),
    );
    expect(f.requests[1]).toMatchObject({
      authorization: f.requests[0]!.authorization,
      account: 'test-account',
      turn: run.id,
      body: { prompt, model: 'gpt-image-2', n: 1, output_format: 'png' },
    });
    expect(f.requests[1]!.body).not.toHaveProperty('instructions');
    expect(JSON.stringify(view)).not.toContain(f.requests[0]!.authorization!.slice(7));
    expect((await f.runtime.queryOutputFiles({ ...f.scope, runId: run.id })).items).toEqual([]);
    expect(
      (await f.runtime.queryOutputFiles({ ...f.scope, runId: run.id, generatedImagesOnly: true }))
        .items,
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 30000);

test('Auto generates once without an approval model request', async () => {
  const f = await fixture('responses', { mode: 'auto' });
  try {
    const { view } = await f.finish();
    expect(f.requests.map((r) => r.path)).toEqual([
      '/v1/responses',
      '/v1/models',
      '/v1/images/generations',
      '/v1/responses',
    ]);
    expect(await f.approvals()).toHaveLength(0);
    expect(view.executions.find((e) => e.definitionId === 'image.generate')?.status).toBe(
      'succeeded',
    );
  } finally {
    await f.close();
  }
}, 30000);

test('workspace edits mode generates once without an approval interaction', async () => {
  const f = await fixture('responses', { mode: 'accept_edits' });
  try {
    const { view } = await f.finish();
    expect(view.executions.find((e) => e.definitionId === 'image.generate')?.status).toBe(
      'succeeded',
    );
    expect(f.requests.filter((r) => r.path === '/v1/images/generations')).toHaveLength(1);
    expect(await f.approvals()).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 30000);

for (const options of [{ disabled: true }, { provider: 'openai-compatible' }]) {
  test(`generation omitted for ${JSON.stringify(options)}`, async () => {
    const f = await fixture('responses', options);
    try {
      await f.finish();
      expect(f.requests).toHaveLength(1);
      expect(JSON.stringify(f.requests[0]!.body.tools)).not.toContain('generate_image');
    } finally {
      await f.close();
    }
  }, 30000);
}
for (const [code, image] of [
  ['image_generation_http_403', () => Response.json({ error: 'private error' }, { status: 403 })],
  [
    'image_generation_moderation_blocked',
    () =>
      Response.json(
        { error: { code: 'moderation_blocked', message: 'private error' } },
        { status: 400 },
      ),
  ],
  [
    'image_generation_invalid_response',
    () => Response.json({ data: [{ url: 'https://private.invalid/image' }] }),
  ],
  [
    'image_generation_invalid_image',
    () => Response.json({ data: [{ b64_json: Buffer.from('invalid').toString('base64') }] }),
  ],
] as const) {
  test(`no delivery, downgrade or credential leak on ${code}`, async () => {
    const f = await fixture('responses', { image });
    try {
      const { view } = await f.finish();
      expect(
        view.executions.find((e) => e.definitionId === 'image.generate')?.result,
      ).toMatchObject({ outcome: 'failed', content: code });
      if (code === 'image_generation_invalid_image')
        expect(
          view.executions.find((e) => e.definitionId === 'image.generate')?.result,
        ).toMatchObject({
          details: { providerSucceeded: true, stage: 'validation' },
        });
      expect(f.requests.map((r) => r.path)).toEqual([
        '/v1/responses',
        '/v1/models',
        '/v1/images/generations',
        '/v1/responses',
      ]);
      expect(JSON.stringify([view, f.requests[3]!.body])).not.toMatch(
        /private error|private\.invalid|fixture-only/,
      );
      await f.expectNoOutputs();
    } finally {
      await f.close();
    }
  }, 30000);
}

test('image errors classify bounded known codes without forwarding provider text or treating an outage as rejection', async () => {
  for (const [status, code, expected] of [
    [400, 'content_policy_violation', 'moderation_blocked'],
    [429, 'insufficient_quota', 'insufficient_quota'],
    [400, 'billing_hard_limit_reached', 'insufficient_quota'],
    [429, 'rate_limit_exceeded', 'rate_limit'],
    [404, 'model_not_found', 'model_unavailable'],
    [400, 'private-error-code', 'http_400'],
    [429, 'private-error-code', 'http_429'],
    [408, 'moderation_blocked', 'http_408'],
    [503, 'insufficient_quota', 'http_503'],
    [403, 'x'.repeat(17000), 'http_403'],
  ] as const) {
    const response = Response.json({ error: { code, message: 'private error' } }, { status });
    const generate = imageGenerationBinding({
      provider: 'codex',
      baseURL: 'https://example.invalid/v1',
      authorization: () => ({}),
      transport: Object.assign(async () => response, { preconnect: fetch.preconnect }),
    });
    expect(await generate({ prompt, runId: 'r', signal: new AbortController().signal })).toEqual({
      outcome: status === 408 || status >= 500 ? 'outcome_unknown' : 'failed',
      code: `image_generation_${expected}`,
    });
  }
});

test('an interrupted generation aborts the single HTTP attempt and preserves uncertainty', async () => {
  const abort = new AbortController();
  let count = 0;
  const generate = imageGenerationBinding({
    provider: 'codex',
    baseURL: 'https://example.invalid/v1',
    authorization: () => ({}),
    transport: Object.assign(
      async (_: Parameters<typeof fetch>[0], init?: RequestInit) => {
        count++;
        expect(init?.redirect).toBe('manual');
        abort.abort();
        init!.signal!.throwIfAborted();
        return Response.json({});
      },
      { preconnect: fetch.preconnect },
    ),
  });
  expect(await generate({ prompt, runId: 'r', signal: abort.signal })).toEqual({
    outcome: 'outcome_unknown',
    code: 'image_generation_interrupted',
  });
  expect(count).toBe(1);
});

test('a gateway timeout stays unknown after cold reopen and never publishes or repeats the request', async () => {
  const f = await fixture('responses', {
    image: () => new Response('sensitive message', { status: 504 }),
  });
  try {
    const { view } = await f.finish();
    const tool = view.executions.find((e) => e.definitionId === 'image.generate')!;
    expect(tool.status).toBe('outcome_unknown');
    expect(JSON.stringify(view)).not.toContain('sensitive message');
    await f.reopen();
    expect((await f.runtime.getExecution(tool.id))?.status).toBe('outcome_unknown');
    await f.expectNoOutputs();
    expect(f.requests.filter((r) => r.path.endsWith('/images/generations'))).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 30000);

test('image transport stops oversized responses and rejects malformed or ambiguous image lists', async () => {
  for (const [response, code] of [
    [
      new Response('oversized', { headers: { 'content-length': '50000000' } }),
      'image_generation_too_large',
    ],
    [Response.json({ data: [{ b64_json: '!!!!' }] }), 'image_generation_invalid_response'],
    [
      Response.json({ data: [{ b64_json: png }, { b64_json: png }] }),
      'image_generation_invalid_response',
    ],
    [
      Response.json({ data: [{ b64_json: png }], error: 'private error' }),
      'image_generation_invalid_response',
    ],
  ] as const) {
    const generate = imageGenerationBinding({
      provider: 'codex',
      baseURL: 'https://example.invalid/v1',
      authorization: () => ({}),
      transport: Object.assign(async () => response, { preconnect: fetch.preconnect }),
    });
    expect(await generate({ prompt, runId: 'r', signal: new AbortController().signal })).toEqual({
      outcome: 'failed',
      code,
    });
  }
});

for (const allowed of [true, false]) {
  test('Candidate image generation checks restricted material before delivery ' +
    allowed, async () => {
    const history = historyReview(allowed);
    const f = await fixture('responses', { mode: 'auto', history });
    try {
      const { view } = await f.finish();
      const tool = view.executions.find((e) => e.definitionId === 'image.generate');
      expect(history.inputs).toMatchObject([
        { domain: 'image-generation', observations: { marked: true } },
      ]);
      expect(JSON.stringify(history.inputs)).not.toContain('FIXTURE_CONTENT_MUST_NOT_LEAVE');
      expect(await f.approvals()).toHaveLength(0);
      expect(f.requests.filter((r) => r.path === '/v1/images/generations')).toHaveLength(
        allowed ? 1 : 0,
      );
      expect(tool?.status).toBe(allowed ? 'succeeded' : 'failed');
      if (!allowed) await f.expectNoOutputs();
    } finally {
      await f.close();
    }
  }, 20000);
}
