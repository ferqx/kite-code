import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { CommandRequest } from '@kite-ai/agent/storage';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import {
  createClient,
  type FollowUpCommandRequest,
  type StartCommandRequest,
} from '@kite-ai/client';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';
import { createPermissionManagement } from '../../src/permission-management';
import { routeId } from '../../src/user-configuration';
import { encodeFrames, responseFrames } from '../fixtures/responses-wire';
import { userConfigurationPath } from '../fixtures/user-configuration-fixture';

const runIdFor = (family: string) => routeId(family, 'actual-' + family);

async function until<T>(
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await read();
    if (ready(result)) return result;
    if (Date.now() >= deadline) throw new Error('run_model_selection_deadline');
    await Bun.sleep(5);
  }
}
async function rejectsCode(work: Promise<unknown>, code: string) {
  let caught: unknown;
  try {
    await work;
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({ code });
}
async function fixture(
  delegateChild = false,
  readUserConfiguration = false,
  rejectReasoningEffort = false,
  childResponses = false,
  childSettings: { role?: string; configuredEffort?: 'absent' | 'low' | 'high' } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'kite-run-model-selection-'));
  const workspace = readUserConfiguration ? root : join(root, 'workspace');
  if (!readUserConfiguration) mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const requests: { path: string; body: Record<string, unknown>; authorization: string | null }[] =
    [];
  let queuedFollowUp: string | undefined;
  let beforeReply: Promise<void> | undefined;
  let reportUsage = false;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({
        path: new URL(request.url).pathname,
        body,
        authorization: request.headers.get('authorization'),
      });
      const held = beforeReply;
      beforeReply = undefined;
      await held;
      if (rejectReasoningEffort && body.reasoning_effort !== undefined)
        return Response.json(
          { error: { message: 'fixture rejects reasoning_effort' } },
          { status: requests.length === 6 ? 402 : 400 },
        );
      if (new URL(request.url).pathname.endsWith('/responses'))
        return new Response(
          encodeFrames(
            responseFrames({
              id: 'child-response',
              model: String(body.model),
              text: ['child done'],
            }),
          ),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      const chunk = (delta: unknown, finishReason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      const delegate = delegateChild && requests.length === 1;
      const followUpTarget = queuedFollowUp;
      queuedFollowUp = undefined;
      const selectedTool = (
        body.tools as
          | {
              function: {
                name: string;
                description?: string;
                parameters: { properties?: Record<string, unknown> };
              };
            }[]
          | undefined
      )?.find((tool) =>
        readUserConfiguration
          ? tool.function.name === 'read_file'
          : tool.function.name === (followUpTarget ? 'follow_up_agent' : 'spawn_agent'),
      );
      const delta =
        readUserConfiguration && requests.length === 1
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: 'read-user-config',
                  type: 'function',
                  function: {
                    name: selectedTool!.function.name,
                    arguments: JSON.stringify({
                      path: '.kite-code/kite-code.jsonc',
                      max_lines: 10000,
                    }),
                  },
                },
              ],
            }
          : followUpTarget
            ? {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'continue-collaborator',
                    type: 'function',
                    function: {
                      name: selectedTool!.function.name,
                      arguments: JSON.stringify({
                        target: followUpTarget,
                        message: 'Continue the same bounded assignment once.',
                      }),
                    },
                  },
                ],
              }
            : delegate
              ? {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'delegate',
                      type: 'function',
                      function: {
                        name: selectedTool!.function.name,
                        arguments: JSON.stringify({ task_name: 'Child', message: 'child' }),
                      },
                    },
                  ],
                }
              : { role: 'assistant', content: 'done' };
      const usage = reportUsage
        ? `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 } })}\n\n`
        : '';
      return new Response(
        `${chunk(delta)}${chunk({}, 'tool_calls' in delta ? 'tool_calls' : 'stop')}${usage}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const models = ['compatible', 'openai', 'deepseek', 'ollama'].map((family) => ({
    id: runIdFor(family),
    provider: family,
    model: `actual-${family}`,
    baseURL: `http://127.0.0.1:${provider.port}/${family}/v1`,
    ...(family === 'openai' && childResponses ? { protocol: 'responses' } : {}),
    ...(family === 'openai' && childSettings.configuredEffort !== 'absent'
      ? { options: { reasoningEffort: childSettings.configuredEffort ?? 'low' } }
      : {}),
  }));
  const config = {
    modelId: runIdFor('compatible'),
    models,
    tools: delegateChild
      ? [
          { id: 'task.spawn', definitionVersion: '1' },
          { id: 'task.follow_up', definitionVersion: '1' },
        ]
      : readUserConfiguration
        ? [{ id: 'files.read', definitionVersion: '5' }]
        : [],
  };
  privateDirectory(join(root, '.kite-code'));
  const file = userConfigurationPath(root);
  const document = (
    rows: Array<Omit<(typeof models)[number], 'options'> & { options?: object }>,
  ) => ({
    agent: { model: 'compatible:actual-compatible' },
    providers: Object.fromEntries(
      rows.map((m) => [
        m.provider,
        {
          type: m.provider === 'compatible' ? 'openai-compatible' : m.provider,
          baseURL: m.baseURL,
          protocol: m.protocol,
          credentialRef:
            Reflect.get(m, 'credentialRef') ??
            (['openai', 'deepseek'].includes(m.provider)
              ? 'credential:00000000-0000-0000-0000-000000000001'
              : undefined),
          models: { [m.model]: m.options ? { options: m.options } : {} },
        },
      ]),
    ),
  });
  writeFileSync(file, JSON.stringify(document(models)));
  let credentialReads = 0;
  const savedKeys = new Map<string, string>();
  const host = createDefaultProcessConfiguration({
    hostConfiguration: { configuration: { tools: config.tools } },
    userConfigurationPath: file,
    profile,
    credentialBackend: {
      kind: 'temporary',
      put: async (id, secret) => {
        savedKeys.set(id, secret);
      },
      remove: async () => {},
      resolve: async (id) => {
        credentialReads++;
        return savedKeys.get(id) ?? 'fixture';
      },
    },
    permissions: { authorize: async () => ({ allowed: true, revision: 'trusted-fixture' }) },
    child: [
      {
        id: childSettings.role ?? 'worker',
        version: '1',
        modelId: runIdFor('openai'),
        toolIds: [],
      },
    ],
    ...(delegateChild
      ? {
          // This model-selection fixture authorizes only its exact child and public spawn tool.
          permissionPolicy: {
            readPolicy: () => ({
              mode: 'full' as const,
              workspaceTrust: true,
              revision: 'trusted-delegation-fixture',
              allowed: [
                ...models.map((model) => ({
                  kind: 'model' as const,
                  definitionId: model.id,
                  definitionVersion: '1',
                })),
                { kind: 'tool' as const, definitionId: 'task.spawn', definitionVersion: '1' },
                { kind: 'tool' as const, definitionId: 'task.follow_up', definitionVersion: '1' },
                {
                  kind: 'job' as const,
                  definitionId: `agent/${childSettings.role ?? 'worker'}`,
                  definitionVersion: '1',
                },
              ],
            }),
          },
        }
      : {}),
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const runtime = createRuntime({
    ...host,
    store,
    ...(childResponses ? { artifacts: createArtifactStore({ profile, store }) } : {}),
    permissions: host.permissions!,
  });
  host.permissionManagement?.(runtime);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, sessionId: 's', subjectId: 'user' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'fixture',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({ ...base, commandId: 'create', workspaceId: 'w', title: 'fixture' });
  if (delegateChild) {
    const control = createPermissionManagement({ runtime, profile });
    const trust = await control.readTrust({ ...base, workspaceId: 'w' });
    await control.setTrust({
      ...base,
      workspaceId: 'w',
      commandId: 'trusted-delegation-workspace',
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      trusted: true,
      ifRevision: trust.revision,
    });
    const mode = await control.readMode(base);
    await control.setMode({
      ...base,
      commandId: 'trusted-delegation-mode',
      mode: 'full',
      makeDefault: false,
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
    });
  }
  const service = await startService({
    runtime,
    subjectId: base.subjectId,
    buildId: 'run-model-selection',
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
  return {
    root,
    file,
    config,
    host,
    store,
    runtime,
    requests,
    base,
    client,
    holdNextResponse(until: Promise<void>) {
      beforeReply = until;
    },
    recordModelUsage() {
      reportUsage = true;
    },
    queueChildFollowUp(target: string) {
      queuedFollowUp = target;
    },
    document,
    get credentialReads() {
      return credentialReads;
    },
    async submit(
      commandId: string,
      request:
        | Omit<StartCommandRequest, 'expectedStoreId' | 'commandId'>
        | Omit<FollowUpCommandRequest, 'expectedStoreId' | 'commandId'>,
      timeoutMs?: number,
    ) {
      const identity = { expectedStoreId, commandId };
      if (request.kind === 'run.start')
        await client.startRun(base.sessionId, { ...request, ...identity });
      else await client.followUp(base.sessionId, { ...request, ...identity });
      const completed = await until(
        async () => ({
          command: await store.getCommand(commandId),
          view: await store.getView('s'),
        }),
        ({ command, view }) => {
          if (command?.status === 'rejected') throw Error(JSON.stringify(command.receipt));
          const receipt = command?.receipt as { runId?: string } | null;
          return (
            command?.status === 'applied' &&
            typeof receipt?.runId === 'string' &&
            view.runs.some((run) => run.id === receipt.runId && !run.isActive)
          );
        },
        timeoutMs,
      );
      const receipt = completed.command!.receipt as { runId: string; businessCommandId?: string };
      const commandRun = completed.view.runs.find((run) => run.id === receipt.runId)!;
      expect(commandRun.originCommandId).toBe(receipt.businessCommandId ?? commandId);
      return { ...completed.view, commandRun };
    },
    async close() {
      client.disposeNetwork();
      await service.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('existing user configuration drives the catalog, saved selection and actual wire while project and retired Profile models are ignored', async () => {
  const f = await fixture();
  try {
    const endpoint = String(f.config.models[0]!.baseURL);
    writeFileSync(
      f.file,
      JSON.stringify({
        providers: {
          custom: {
            type: 'openai-compatible',
            baseURL: endpoint,
            credentialRef: 'credential:00000000-0000-0000-0000-000000000002',
            models: { 'user-first': {}, 'user-second': {} },
          },
        },
        agent: { model: 'custom:user-first' },
      }),
    );
    writeFileSync(
      join(f.root, 'workspace', 'kite-agent.jsonc'),
      JSON.stringify({
        modelId: 'project-only',
        models: [
          {
            id: 'project-only',
            provider: 'unsupported',
            model: 'must-not-run',
            baseURL: 'http://127.0.0.1:1',
            enabled: false,
          },
        ],
      }),
    );
    writeFileSync(
      join(f.root, 'data', 'new', 'config.jsonc'),
      JSON.stringify({
        modelId: 'retired-only',
        models: [{ id: 'retired-only', provider: 'unsupported', model: 'must-not-run' }],
      }),
    );
    const manager = f.host.configurationManagement!(f.runtime);
    const read = await manager.readModels({
      scope: 'user',
      expectedStoreId: f.base.expectedStoreId,
    });
    expect(read.models.map((model) => [model.provider, model.model])).toEqual([
      ['custom', 'user-first'],
      ['custom', 'user-second'],
    ]);
    expect(JSON.stringify(read)).not.toContain('OWNED_INLINE_KEY');
    await f.submit('user-first', {
      kind: 'run.start',
      modelId: read.models[0]!.id,
      content: 'New task: hello',
    });
    expect(f.requests.at(-1)!.body.model).toBe('user-first');
    expect(f.requests.at(-1)!.authorization).toBe('Bearer fixture');
    const denied = await manager
      .updateModels({
        scope: 'user',
        expectedStoreId: f.base.expectedStoreId,
        subjectId: 'user',
        commandId: 'user-default-second',
        expectedReadSet: read.readSet!,
        operation: { kind: 'default', modelId: read.models[1]!.id },
      })
      .catch((error: unknown) => error);
    expect(denied).toMatchObject({ code: 'model_settings_default_removed' });
    expect(JSON.parse(readFileSync(f.file, 'utf8')).agent.model).toBe('custom:user-first');
    await f.submit('user-second', {
      kind: 'run.start',
      modelId: read.models[1]!.id,
      content: 'New task: hello',
    });
    expect(f.requests.at(-1)!.body.model).toBe('user-second');
    expect(f.credentialReads).toBe(2);
    const providers = await manager.readProviders({ expectedStoreId: f.base.expectedStoreId });
    const connection = providers.providers.find((provider) => provider.id === 'compatible')!
      .connections[0]!;
    const saveProvider = (commandId: string, credential: 'keep' | 'replace', secret?: string) =>
      manager.readProviders({ expectedStoreId: f.base.expectedStoreId }).then((view) =>
        manager.updateProviders({
          expectedStoreId: f.base.expectedStoreId,
          subjectId: 'user',
          commandId,
          expectedReadSet: view.readSet!,
          operation: {
            provider: 'compatible',
            connectionId: connection.id,
            baseURL: endpoint,
            credential,
            modelNames: ['user-first', 'user-second', 'new-disabled'],
          },
          ...(secret ? { secret } : {}),
        }),
      );
    expect((await saveProvider('keep-root-provider', 'keep')).state).toBe('applied');
    const kept = JSON.parse(readFileSync(f.file, 'utf8'));
    expect(kept.providers.custom.credentialRef).toBe(
      'credential:00000000-0000-0000-0000-000000000002',
    );
    expect(Object.keys(kept.providers.custom.models)).toContain('new-disabled');
    expect(
      (
        await manager.readModels({ scope: 'user', expectedStoreId: f.base.expectedStoreId })
      ).models.find((model) => model.model === 'new-disabled')?.enabled,
    ).toBe(false);
    expect(
      (await saveProvider('replace-root-provider', 'replace', 'OWNED_REPLACEMENT_KEY')).state,
    ).toBe('applied');
    const replaced = readFileSync(f.file, 'utf8');
    expect(replaced).not.toContain('OWNED_REPLACEMENT_KEY');
    expect(JSON.parse(replaced).providers.custom.apiKey).toBeUndefined();
    await f.submit('user-after-key-save', { kind: 'run.start', content: 'New task: hello' });
    expect(f.requests.at(-1)!.authorization).toBe('Bearer OWNED_REPLACEMENT_KEY');
    await expect(
      manager.readModels({
        scope: 'workspace',
        workspaceId: 'w',
        expectedStoreId: f.base.expectedStoreId,
      }),
    ).rejects.toMatchObject({ code: 'model_settings_user_scope_required' });
  } finally {
    await f.close();
  }
}, 20000);

test('actual Files read cannot expose the user configuration outside the Profile when its parent is the Workspace', async () => {
  const f = await fixture(false, true);
  try {
    const text = JSON.stringify({
      ...f.document(f.config.models),
      ui: { colorPreset: 'OWNED_USER_CONFIG_MUST_STAY_PRIVATE' },
    });
    writeFileSync(f.file, text);
    const view = await f.submit('protected-user-configuration', {
      kind: 'run.start',
      modelId: runIdFor('compatible'),
      content: 'read configuration',
    });
    const read = view.executions.find((execution) => execution.definitionId === 'files.read');
    expect(read).toBeDefined();
    expect(read?.status).toBe('failed');
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests)).not.toContain('OWNED_USER_CONFIG_MUST_STAY_PRIVATE');
    expect(readFileSync(f.file, 'utf8')).toBe(text);
  } finally {
    await f.close();
  }
});

test('explicit per-Run model chooses its actual provider route and name and later unselected inputs inherit the session route', async () => {
  const f = await fixture();
  try {
    for (const family of ['openai', 'deepseek', 'ollama']) {
      await f.submit(family, {
        kind: 'run.start',
        content: 'New task: hello',
        modelId: runIdFor(family),
      });
      const executions = await f.store.listExecutions('s');
      const execution = executions.at(-1)!;
      const input = await f.store.getModelInputSnapshot({ ...f.base, executionId: execution.id });
      expect(input.metadata).toMatchObject({
        adapter: { provider: { family, modelId: `actual-${family}` } },
      });
      expect(f.requests.at(-1)).toMatchObject({
        path: `/${family}/v1/chat/completions`,
        body: { model: `actual-${family}` },
      });
      expect(f.requests.at(-1)!.body.reasoning_effort).toBe(
        family === 'openai' ? 'low' : undefined,
      );
    }
    await f.submit('session-choice', { kind: 'run.start', content: 'New task: hello' });
    expect(f.requests.at(-1)?.body.model).toBe('actual-ollama');
    expect(JSON.parse(readFileSync(f.file, 'utf8'))).toEqual(
      JSON.parse(JSON.stringify(f.document(f.config.models))),
    );
  } finally {
    await f.close();
  }
}, 20000);

test('HTTP temporary effort is original command intent, frozen before digest, reproduced on recovery and absent from the next Run', async () => {
  const f = await fixture();
  let binding:
    | Awaited<ReturnType<NonNullable<typeof f.host.resolveRecoveryRunConfiguration>>>
    | undefined;
  try {
    const view = await f.submit('effort', {
      kind: 'run.start',
      content: 'New task: hello',
      modelId: runIdFor('openai'),
      reasoningEffort: 'high',
    });
    const run = view.runs[0]!;
    const command = (await f.store.getCommand('effort'))!;
    expect(command.request).toMatchObject({ reasoningEffort: 'high' });
    expect(f.requests[0]!.body).toMatchObject({ model: 'actual-openai', reasoning_effort: 'high' });
    const snapshot = run.configuration as {
      snapshot: { digest: string; configuration: { models: { id: string; options?: unknown }[] } };
    };
    expect(
      snapshot.snapshot.configuration.models.find((model) => model.id === runIdFor('openai'))!
        .options,
    ).toEqual({ reasoningEffort: 'high' });
    const session = (await f.store.getSession('s'))!;
    const workspace = (await f.store.getWorkspace('w'))!;
    binding = await f.host.resolveRecoveryRunConfiguration!({
      command,
      run,
      session,
      workspace,
      signal: new AbortController().signal,
    });
    expect(binding.snapshot).toMatchObject({ digest: snapshot.snapshot.digest });
    await binding.dispose?.();
    binding = undefined;
    writeFileSync(
      f.file,
      JSON.stringify(
        f.document(
          f.config.models.map((m) =>
            m.provider === 'openai' ? { ...m, options: { ...m.options, temperature: 0.5 } } : m,
          ),
        ),
      ),
    );
    await rejectsCode(
      f.host.resolveRecoveryRunConfiguration!({
        command,
        run,
        session,
        workspace,
        signal: new AbortController().signal,
      }),
      'recovery_configuration_changed',
    );
    expect(f.requests).toHaveLength(1);
    writeFileSync(f.file, JSON.stringify(f.document(f.config.models)));
    const input = await f.store.getModelInputSnapshot({
      ...f.base,
      executionId: (await f.store.listExecutions('s'))[0]!.id,
    });
    expect(input.metadata).toMatchObject({ adapter: { settings: { reasoningEffort: 'high' } } });
    await f.submit('ordinary', {
      kind: 'run.start',
      content: 'New task: hello',
      modelId: runIdFor('openai'),
    });
    expect(f.requests[1]!.body.reasoning_effort).toBe('low');
    const current = await f.store.getSession('s');
    await f.submit('follow', {
      kind: 'input.follow_up',
      content: 'New task: hello',
      modelId: runIdFor('openai'),
      reasoningEffort: 'minimal',
      afterRunId: null,
      contextSelectionId: current!.contextSelectionId,
    });
    expect(f.requests[2]!.body.reasoning_effort).toBe('minimal');
    expect((await f.store.getCommand('follow'))!.request).toMatchObject({
      reasoningEffort: 'minimal',
    });
    expect(JSON.parse(readFileSync(f.file, 'utf8'))).toEqual(
      JSON.parse(JSON.stringify(f.document(f.config.models))),
    );
  } finally {
    await binding?.dispose?.();
    await f.close();
  }
}, 20000);

test('a selected model and effort take effect at an accepted steer in the same Run', async () => {
  const f = await fixture();
  // This embedded host explicitly selects the provider-specific image capability.
  writeFileSync(
    f.file,
    JSON.stringify({
      ...f.document(f.config.models),
      agent: { tools: { mode: 'selected', include: ['image.generate'] } },
    }),
  );
  f.recordModelUsage();
  const firstResponse = Promise.withResolvers<void>();
  f.holdNextResponse(firstResponse.promise);
  try {
    await f.client.startRun('s', {
      kind: 'run.start',
      expectedStoreId: f.base.expectedStoreId,
      commandId: 'first',
      content: 'Start this task',
      modelId: runIdFor('openai'),
      reasoningEffort: 'high',
    });
    await until(
      async () => f.requests.length,
      (count) => count === 1,
    );
    const original = (await f.store.getView('s')).runs[0]!;
    const session = (await f.store.getSession('s'))!;
    await f.client.steer('s', {
      kind: 'input.steer',
      expectedStoreId: f.base.expectedStoreId,
      commandId: 'guidance',
      targetRunId: original.id,
      contextSelectionId: session.contextSelectionId,
      content: 'Use the latest selection to continue',
      modelId: runIdFor('compatible'),
      reasoningEffort: 'low',
    });
    expect((await f.store.getCommand('guidance'))?.status).toBe('accepted');
    expect((await f.store.getRun(original.id))?.configuration).toEqual(original.configuration);
    expect(f.requests[0]!.body).toMatchObject({
      model: 'actual-openai',
      reasoning_effort: 'high',
    });
    firstResponse.resolve();
    const run = await until(
      () => f.store.getRun(original.id),
      (value) => value !== null && !value.isActive,
    );
    expect(run).toMatchObject({
      id: original.id,
      status: 'completed',
      configuration: { modelId: runIdFor('compatible') },
    });
    expect(f.requests.map(({ body }) => [body.model, body.reasoning_effort])).toEqual([
      ['actual-openai', 'high'],
      ['actual-compatible', 'low'],
    ]);
    expect(JSON.stringify(f.requests[1]?.body.messages)).toContain('Use the latest selection');
    expect(JSON.stringify(f.requests[0]!.body.tools ?? [])).toContain('generate_image');
    // Existing sessions retain their tool prefix. The new route cannot call the previous provider's tool.
    expect(f.requests[1]!.body.tools).toEqual(f.requests[0]!.body.tools);
    expect(
      (run!.configuration as { tools: { id: string }[] }).tools.map((t) => t.id),
    ).not.toContain('image.generate');
    const [oldModel, newModel] = (await f.store.listExecutions('s')).filter(
      ({ kind }) => kind === 'model',
    );
    expect(
      (await f.store.getRunAtSettledExecution(original.id, oldModel!.id)).configuration,
    ).toEqual(original.configuration);
    expect(
      (await f.store.getRunAtSettledExecution(original.id, newModel!.id)).configuration,
    ).toEqual(run!.configuration);
    const [oldEstimate, newEstimate, defaultEstimate] = await Promise.all([
      f.client.getContextEstimate('s', {
        storeId: f.base.expectedStoreId,
        executionId: oldModel!.id,
        includeModelBinding: 'true',
      }),
      f.client.getContextEstimate('s', {
        storeId: f.base.expectedStoreId,
        executionId: newModel!.id,
        includeModelBinding: 'true',
      }),
      f.client.getContextEstimate('s', {
        storeId: f.base.expectedStoreId,
        executionId: newModel!.id,
      }),
    ]);
    const binding = (configuration: typeof original.configuration) =>
      (configuration as { snapshot: { contextTokenModelBindingDigest: string } }).snapshot
        .contextTokenModelBindingDigest;
    expect(oldEstimate.modelBindingDigest).toBe(binding(original.configuration));
    expect(newEstimate.modelBindingDigest).toBe(binding(run!.configuration));
    expect(oldEstimate.modelBindingDigest).not.toBe(newEstimate.modelBindingDigest);
    expect(defaultEstimate).not.toHaveProperty('modelBindingDigest');
    expect(oldEstimate).toMatchObject({
      modelId: runIdFor('openai'),
      source: 'reported_baseline',
    });
    expect(newEstimate).toMatchObject({
      modelId: runIdFor('compatible'),
      source: 'reported_baseline',
    });
    expect((await f.client.getCommand('guidance')).receipt).not.toHaveProperty(
      'modelConfigurationBefore',
    );
    const command = (await f.store.getCommand('first'))!;
    const workspace = (await f.store.getWorkspace('w'))!;
    const recovered = await f.host.resolveRecoveryRunConfiguration!({
      command,
      run: run!,
      session,
      workspace,
      signal: new AbortController().signal,
    });
    try {
      expect(recovered.modelId).toBe(runIdFor('compatible'));
      expect(recovered.snapshot).toMatchObject({
        modelSelection: { modelId: runIdFor('compatible'), reasoningEffort: 'low' },
      });
    } finally {
      await recovered.dispose?.();
    }
  } finally {
    firstResponse.resolve();
    await f.close();
  }
}, 20000);

test('invalid effort rejects on start and steer before credentials and network', async () => {
  const f = await fixture();
  try {
    await rejectsCode(
      f.store.acceptCommand({
        ...f.base,
        commandId: 'invalid',
        request: {
          kind: 'run.start',
          content: 'hello',
          reasoningEffort: 'extreme',
        } as unknown as CommandRequest,
      }),
      'invalid_input_request',
    );
    await rejectsCode(
      f.store.acceptCommand({
        ...f.base,
        commandId: 'steer',
        request: {
          kind: 'input.steer',
          content: 'hello',
          targetRunId: 'r',
          contextSelectionId: 'selection',
          reasoningEffort: 'extreme',
        } as unknown as CommandRequest,
      }),
      'invalid_input_request',
    );
    expect(f.credentialReads).toBe(0);
    expect(f.requests).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('every provider sends configured and temporary effort regardless of model capability declarations', async () => {
  const f = await fixture();
  try {
    writeFileSync(
      f.file,
      JSON.stringify(
        f.document(
          f.config.models.map((model) => ({
            ...model,
            reasoningSupported: false,
            options: { reasoningEffort: 'low' },
            credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
          })),
        ),
      ),
    );
    const original = readFileSync(f.file, 'utf8');
    const manager = f.host.configurationManagement!(f.runtime);
    const facts = await manager.readModels({
      scope: 'user',
      expectedStoreId: f.base.expectedStoreId,
    });
    expect(facts.errors).toEqual([]);
    for (const model of facts.models) {
      expect(model.configured).toBe(true);
      expect(model.reasoningEffortSupport).toBe('compatible_wire');
      expect(model.reasoningEffortChoices).toEqual([
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
        'ultar',
      ]);
      for (const effort of [
        undefined,
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
        'ultar',
        'none',
        'minimal',
      ] as const) {
        const commandId = `${model.id}-${effort ?? 'configured'}`;
        const view = await f.submit(commandId, {
          kind: 'run.start',
          content: 'New task: hello',
          modelId: model.id,
          ...(effort === undefined ? {} : { reasoningEffort: effort }),
        });
        expect(view.commandRun.status).toBe('completed');
        expect(f.requests.at(-1)).toMatchObject({
          path: `/${model.provider}/v1/chat/completions`,
          body: { model: model.model, reasoning_effort: effort ?? 'low' },
        });
        const execution = view.executions.filter((execution) => execution.kind === 'model').at(-1)!;
        const input = await f.store.getModelInputSnapshot({ ...f.base, executionId: execution.id });
        expect(input.metadata).toMatchObject({
          adapter: { settings: { reasoningEffort: effort ?? 'low' } },
        });
      }
    }
    expect(f.requests).toHaveLength(36);
    expect(f.credentialReads).toBe(36);
    expect(readFileSync(f.file, 'utf8')).toBe(original);
  } finally {
    await f.close();
  }
}, 60000);

test('remote effort rejections retry the same model and effort until a definitive payment failure', async () => {
  const f = await fixture(false, false, true);
  try {
    const view = await f.submit(
      'remote-effort-rejection',
      {
        kind: 'run.start',
        content: 'New task: hello',
        modelId: runIdFor('deepseek'),
        reasoningEffort: 'high',
      },
      35_000,
    );
    expect(view.runs[0]!.status).toBe('failed');
    expect(view.runs[0]!.reason).toBe('model_payment_required');
    expect(view.executions.find((execution) => execution.kind === 'model')?.status).toBe('failed');
    expect(f.requests).toHaveLength(6);
    for (const request of f.requests)
      expect(request).toMatchObject({
        path: '/deepseek/v1/chat/completions',
        body: { model: 'actual-deepseek', reasoning_effort: 'high' },
      });
  } finally {
    await f.close();
  }
}, 40_000);

test('public spawn selects the trusted default child model without inheriting the root temporary effort', async () => {
  const f = await fixture(true);
  try {
    await f.submit('root', {
      kind: 'run.start',
      content: 'delegate',
      modelId: runIdFor('openai'),
      reasoningEffort: 'high',
    });
    const carrier = await until(
      () => f.store.listExecutions('s'),
      (rows) => rows.some((row) => row.childSessionId !== null),
    );
    const childSessionId = carrier.find((row) => row.childSessionId !== null)!.childSessionId!;
    const child = await until(
      () => f.store.getView(childSessionId),
      (view) => view.runs.some((run) => !run.isActive),
    );
    expect(child.runs[0]!.status).toBe('completed');
    const childExecution = (await f.store.listExecutions(childSessionId)).find(
      (row) => row.kind === 'model',
    )!;
    const input = await f.store.getModelInputSnapshot({
      ...f.base,
      sessionId: childSessionId,
      executionId: childExecution.id,
    });
    expect(input.metadata).toMatchObject({
      adapter: {
        provider: { family: 'openai', modelId: 'actual-openai' },
        settings: { reasoningEffort: 'low' },
      },
    });
    expect(f.requests[0]!.body.reasoning_effort).toBe('high');
    expect(f.requests.some((request) => request.body.reasoning_effort === 'low')).toBe(true);
  } finally {
    await f.close();
  }
}, 20000);

for (const configuredEffort of ['absent', 'high'] as const) {
  test(`a cross-Run public follow-up preserves the child's ${configuredEffort} effort preset while root temporary effort still recovers`, async () => {
    const f = await fixture(true, false, false, false, { role: 'general', configuredEffort });
    let recovered:
      | Awaited<ReturnType<NonNullable<typeof f.host.resolveRecoveryRunConfiguration>>>
      | undefined;
    try {
      const originalParent = await f.submit('root-effort', {
        kind: 'run.start',
        content: 'New task: delegate the bounded assignment.',
        modelId: runIdFor('compatible'),
        reasoningEffort: 'low',
      });
      const carrier = await until(
        async () =>
          (await f.store.listExecutions('s')).find((execution) => execution.childSessionId),
        (execution) => execution !== undefined,
      );
      const childSessionId = carrier!.childSessionId!;
      const first = await until(
        () => f.store.getView(childSessionId),
        (view) => view.runs.length === 1 && !view.runs[0]!.isActive,
      );
      expect(first.runs[0]!.status).toBe('completed');
      const originalConfiguration = first.runs[0]!.configuration;
      const spawn = (await f.store.listExecutions('s')).find(
        (execution) =>
          execution.runId === originalParent.commandRun.id &&
          execution.definitionId === 'task.spawn' &&
          execution.status === 'succeeded',
      )!;
      const { target } = JSON.parse((spawn.result as { content: string }).content);
      expect(target).toMatch(/^a[1-9][0-9]*$/);
      f.queueChildFollowUp(target);
      const nextParent = await f.submit('follow-child-effort', {
        kind: 'run.start',
        content: 'New task: continue the same collaborator once.',
        modelId: runIdFor('compatible'),
        reasoningEffort: 'low',
      });
      expect(nextParent.commandRun.status).toBe('completed');
      expect(
        (await f.store.listExecutions('s')).filter(
          (execution) =>
            execution.runId === nextParent.commandRun.id &&
            execution.definitionId === 'task.follow_up' &&
            execution.status === 'succeeded',
        ),
      ).toHaveLength(1);
      const child = await until(
        () => f.store.getView(childSessionId),
        (view) => view.runs.length === 2 && view.runs.every((run) => !run.isActive),
      );
      expect(child.runs.map((run) => run.status)).toEqual(['completed', 'completed']);
      expect(child.runs[0]!.configuration).toEqual(originalConfiguration);
      const roleSnapshot = (configuration: unknown) =>
        configuration as {
          modelId: string;
          tools: unknown[];
          snapshot: {
            roleId: string;
            roleToolIds: unknown;
            configuration: {
              digest: string;
              configuration: { models: { id: string; options?: unknown }[] };
            };
          };
        };
      const firstBinding = roleSnapshot(originalConfiguration);
      const nextBinding = roleSnapshot(child.runs[1]!.configuration);
      expect(nextBinding.modelId).toBe(firstBinding.modelId);
      expect(nextBinding.tools).toEqual(firstBinding.tools);
      expect(nextBinding.snapshot.roleId).toBe('general');
      expect(nextBinding.snapshot.roleToolIds).toEqual(firstBinding.snapshot.roleToolIds);
      expect(nextBinding.snapshot.configuration.digest).toBe(
        firstBinding.snapshot.configuration.digest,
      );
      expect(
        nextBinding.snapshot.configuration.configuration.models.find(
          (model) => model.id === runIdFor('openai'),
        )!.options,
      ).toEqual(configuredEffort === 'absent' ? undefined : { reasoningEffort: 'high' });
      const childWire = f.requests.filter((request) => request.body.model === 'actual-openai');
      expect(childWire).toHaveLength(2);
      expect(childWire.map((request) => request.body.reasoning_effort)).toEqual(
        configuredEffort === 'absent' ? [undefined, undefined] : ['high', 'high'],
      );
      expect(
        f.requests
          .filter((request) => request.body.model === 'actual-compatible')
          .every((request) => request.body.reasoning_effort === 'low'),
      ).toBe(true);
      expect(child.executions.filter((execution) => execution.kind === 'model')).toHaveLength(2);
      const beforeRecovery = f.requests.length;
      recovered = await f.host.resolveRecoveryRunConfiguration!({
        command: (await f.store.getCommand('root-effort'))!,
        run: originalParent.commandRun,
        session: (await f.store.getSession('s'))!,
        workspace: (await f.store.getWorkspace('w'))!,
        signal: new AbortController().signal,
      });
      expect(recovered.snapshot).toMatchObject({
        digest: (originalParent.commandRun.configuration as { snapshot: { digest: string } })
          .snapshot.digest,
      });
      expect(f.requests).toHaveLength(beforeRecovery);
    } finally {
      await recovered?.dispose?.();
      await f.close();
    }
  }, 20000);
}

test('a Chat parent keeps its protocol while its independent child uses a trusted Responses model', async () => {
  const f = await fixture(true, false, false, true);
  try {
    const view = await f.submit('parent-chat-child-responses', {
      kind: 'run.start',
      content: 'New task: hello',
      modelId: runIdFor('compatible'),
      reasoningEffort: 'high',
    });
    expect(view.commandRun.status).toBe('completed');
    const carrier = (await f.store.listExecutions('s')).find(
      (execution) => execution.childSessionId !== null,
    )!;
    const child = await until(
      () => f.store.getView(carrier.childSessionId!),
      (view) => view.runs.some((run) => !run.isActive),
    );
    const childRun = child.runs[0]!;
    expect(childRun.status, childRun.reason ?? undefined).toBe('completed');
    expect(childRun.configuration).toMatchObject({
      modelId: runIdFor('openai'),
      snapshot: {
        configuration: {
          configuration: {
            models: expect.arrayContaining([
              expect.objectContaining({ id: runIdFor('openai'), protocol: 'responses' }),
            ]),
          },
        },
      },
    });
    expect(
      f.requests
        .filter((request) => request.body.model === 'actual-compatible')
        .every((request) => request.path === '/compatible/v1/chat/completions'),
    ).toBe(true);
    const childWire = f.requests.find((request) => request.body.model === 'actual-openai')!;
    expect(childWire).toMatchObject({
      path: '/openai/v1/responses',
      body: { reasoning: { effort: 'low' } },
    });
  } finally {
    await f.close();
  }
}, 20000);

test('removing a provider during a held model call preserves the tool continuation but rejects a new run on the retired route', async () => {
  const f = await fixture(false, true);
  const held = Promise.withResolvers<void>();
  const modelId = runIdFor('openai');
  const { expectedStoreId, subjectId } = f.base;
  try {
    writeFileSync(
      f.file,
      JSON.stringify({
        ...f.document(f.config.models),
        agent: {
          model: 'openai:actual-openai',
          modelRoles: { fast: { model: 'openai:actual-openai' } },
        },
      }),
    );
    f.holdNextResponse(held.promise);
    await f.client.startRun('s', {
      kind: 'run.start',
      expectedStoreId,
      commandId: 'held-provider',
      content: 'read configuration',
      modelId,
    });
    await until(
      async () => f.requests.length,
      (n) => n === 1,
    );
    const original = (await f.store.getView('s')).runs[0]!;
    const manager = f.host.configurationManagement!(f.runtime);
    const facts = await manager.readProviders({ expectedStoreId });
    const connection = facts.providers.find((row) => row.id === 'openai')!.connections[0]!;
    const deletion = await manager.updateProviders({
      subjectId,
      expectedStoreId,
      commandId: 'remove-active-provider',
      expectedReadSet: facts.readSet!,
      operation: {
        kind: 'remove',
        provider: 'openai',
        connectionId: connection.id,
        baseURL: connection.baseURL,
        credential: 'none',
        modelNames: [],
      },
    });
    expect(deletion).toMatchObject({ state: 'applied' });
    const published = JSON.parse(readFileSync(f.file, 'utf8'));
    expect(published.providers.openai).toBeUndefined();
    expect(published.agent?.model).toBeUndefined();
    expect(published.agent?.modelRoles).toBeUndefined();
    expect((await f.store.getRun(original.id))?.isActive).toBe(true);
    held.resolve();
    const completed = await until(
      () => f.store.getRun(original.id),
      (run) => !!run && !run.isActive,
    );
    expect(completed).toMatchObject({ status: 'completed', configuration: { modelId } });
    expect(f.requests.map((req) => req.body.model)).toEqual(['actual-openai', 'actual-openai']);
    expect(f.requests[1]?.body.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ role: 'tool' })]),
    );
    await f.client.startRun('s', {
      expectedStoreId,
      commandId: 'retired-route',
      kind: 'run.start',
      content: 'New task: retry',
      modelId,
    });
    const retired = await until(
      () => f.client.getCommand('retired-route'),
      (row) => row.status === 'applied' || row.status === 'rejected',
    );
    expect(retired).toMatchObject({ status: 'rejected', receipt: { reason: 'model_unavailable' } });
    expect(f.requests).toHaveLength(2);
    await f.submit('explicit-replacement', {
      kind: 'run.start',
      content: 'New task: hello',
      modelId: runIdFor('compatible'),
    });
    expect(f.requests.at(-1)?.body.model).toBe('actual-compatible');
  } finally {
    held.resolve();
    await f.close();
  }
}, 20000);
