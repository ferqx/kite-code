import { expect, spyOn, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { Store } from '@kite-ai/agent/storage';
import { createClient } from '@kite-ai/client';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';
import { routeId } from '../../src/user-configuration';

async function namingSettled(store: Store, sessionId: string) {
  const deadline = Date.now() + 3000;
  for (;;) {
    const record = await store.getExtensionRecord({
      extensionId: 'builtin.session-title',
      sessionId,
      key: 'automatic-title-attempt',
    });
    const attempt = record?.value as
      | { publication: string; jobExecutionId: string | null }
      | undefined;
    const job = attempt?.jobExecutionId ? await store.getExecution(attempt.jobExecutionId) : null;
    if (
      !attempt ||
      (attempt.publication !== 'pending' &&
        job &&
        ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(job.status))
    )
      return;
    if (Date.now() >= deadline)
      throw new Error(`naming did not settle: ${JSON.stringify({ attempt, job })}`);
    await Bun.sleep(5);
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const policy of [
  'default',
  'desktop-first-input',
  'custom',
  'custom-deny-title',
  'title-body',
  'changed-title-model',
] as const)
  test(
    policy === 'custom-deny-title'
      ? 'an injected title Job denial preserves the exact fallback and completed business without an AI title request'
      : policy === 'changed-title-model'
        ? 'the title resolver refuses a same-ID replacement after the original Run binding was sealed'
        : policy === 'title-body'
          ? 'a bounded title Model retains complete text and output proof beyond 4KiB'
          : `a new Session receives a readable AI title through the selected model and public directory: ${policy} permissions`,
    async () => {
      const root = temporaryDirectory('kite-service-title-');
      const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
      const requests: Record<string, unknown>[] = [];
      const titleAdmission = { entered: deferred(), release: deferred() };
      const title = '修复新会话名称可读性';
      const namingContent =
        policy === 'title-body' ? `${' '.repeat(4096)}“${title}”${' '.repeat(4096)}` : `“${title}”`;
      const original = `${' \r\n'.repeat(3000)}请帮我调整新会话的   自动命名，\n\n让列表里的名称能概括任务内容。\t `;
      const titleInput = '请帮我调整新会话的 自动命名， 让列表里的名称能概括任务内容。';
      const provider = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const body = (await request.json()) as Record<string, unknown>;
          requests.push(body);
          const messages = body.messages as { role: string; content: string }[];
          const naming = messages[0]?.content.includes('readable conversation title');
          const chunk = (delta: unknown, finishReason: string | null = null) =>
            `data: ${JSON.stringify({ id: 'title-fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
          return new Response(
            `${chunk({ role: 'assistant', content: naming ? namingContent : '任务已完成。' })}${chunk({}, 'stop')}data: [DONE]\n\n`,
            {
              headers: { 'content-type': 'text/event-stream' },
            },
          );
        },
      });
      const config = join(root, 'user.jsonc');
      writeFileSync(
        config,
        JSON.stringify({
          agent: { model: 'local:actual-default', tools: { mode: 'none' } },
          providers: {
            local: {
              type: 'openai-compatible',
              baseURL: `http://127.0.0.1:${provider.port}/v1`,
              models: Object.fromEntries(
                ['default', 'selected'].map((id) => [
                  'actual-' + id,
                  { options: { temperature: 0.2, maxOutputTokens: 512 } },
                ]),
              ),
            },
          },
        }),
      );
      privateDirectory(profile.profilePath);
      const host = createDefaultProcessConfiguration({
        profile,
        userConfigurationPath: config,
        credentialBackend: {
          kind: 'temporary',
          put: async () => {},
          remove: async () => {},
          resolve: async () => null,
        },
        ...(policy === 'custom' ||
        policy === 'custom-deny-title' ||
        policy === 'changed-title-model'
          ? {
              permissions: {
                authorize: async (request) => {
                  if (
                    policy === 'changed-title-model' &&
                    request.kind === 'job' &&
                    request.definitionId === 'builtin.session-title/generate'
                  ) {
                    titleAdmission.entered.resolve();
                    await titleAdmission.release.promise;
                  }
                  return {
                    allowed: !(
                      policy === 'custom-deny-title' &&
                      request.kind === 'job' &&
                      request.definitionId === 'builtin.session-title/generate'
                    ),
                    revision: 'title-fixture',
                  };
                },
              },
            }
          : {}),
      });
      const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      const runtime = createRuntime({ ...host, store, permissions: host.permissions! });
      host.permissionManagement?.(runtime);
      const expectedStoreId = (await store.getMetadata()).storeId;
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        rootUri: pathToFileURL(root).href,
        name: 'Fixture',
      });
      const service = await startService({
        runtime,
        subjectId: 'owner',
        buildId: 'title-fixture',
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
          requiredCapabilities: ['commands', 'sessions'],
        },
      });
      const closedSessions = spyOn(Bun.FetchSession.prototype, 'close');
      try {
        await client.connect();
        await client.createSession({
          expectedStoreId,
          commandId: 'create',
          sessionId: 's',
          workspaceId: 'w',
          title: '',
          ...(policy === 'desktop-first-input' ? { firstInputCommandId: 'work' } : {}),
        });
        await client.startRun('s', {
          expectedStoreId,
          commandId: 'work',
          kind: 'run.start',
          content: original,
          modelId: routeId('local', 'actual-selected'),
        });
        await runtime.waitForCommand('work');
        if (policy === 'changed-title-model') {
          await titleAdmission.entered.promise;
          expect(requests).toHaveLength(1);
          writeFileSync(
            config,
            JSON.stringify({
              agent: { model: 'local:actual-selected', tools: { mode: 'none' } },
              providers: {
                local: {
                  type: 'openai-compatible',
                  baseURL: `http://127.0.0.1:${provider.port}/replacement/v1`,
                  models: {
                    'actual-selected': { options: { temperature: 0.2, maxOutputTokens: 512 } },
                  },
                },
              },
            }),
          );
          titleAdmission.release.resolve();
        }
        await namingSettled(store, 's');
        const view = await client.getView('s');
        expect(view.runs[0]?.status).toBe('completed');
        if (policy === 'changed-title-model') {
          expect(view.session).toMatchObject({ title: '请帮我调整新会话的', controlRevision: '0' });
          expect(requests).toHaveLength(1);
          expect(view.executions.filter((execution) => execution.kind === 'model')).toHaveLength(1);
          expect(view.executions.some((execution) => execution.status === 'outcome_unknown')).toBe(
            false,
          );
          const record = await store.getExtensionRecord({
            extensionId: 'builtin.session-title',
            sessionId: 's',
            key: 'automatic-title-attempt',
          });
          expect(record?.value).toMatchObject({
            publication: 'closed',
            closedReason: 'title_preparation_failed',
          });
          return;
        }
        if (policy === 'custom-deny-title') {
          expect(view.session.title).toBe('请帮我调整新会话的');
          expect(requests).toHaveLength(1);
          expect(requests[0]?.model).toBe('actual-selected');
          expect(requests[0]?.temperature).toBe(0.2);
          expect(requests[0]?.max_tokens).toBe(512);
          expect((await client.listMessages('s')).map((message) => message.content)).toEqual([
            original,
            '任务已完成。',
          ]);
          const denied = view.executions.find(
            (execution) => execution.definitionId === 'builtin.session-title/generate',
          );
          expect(denied).toMatchObject({
            kind: 'job',
            status: 'failed',
            authorization: { dispatched: false },
            result: {
              outcome: 'failed',
              details: {
                code: 'permission_denied',
                reason: 'permission_denied',
                adapterAttempted: false,
              },
            },
          });
          expect(denied?.result).toMatchObject({
            content: expect.stringContaining('permission_denied'),
          });
          expect(view.executions.filter((execution) => execution.kind === 'model')).toHaveLength(1);
          expect(
            (await store.getChanges({ after: '0', limit: 200 })).events.filter(
              (event) => event.type === 'session.renamed',
            ),
          ).toHaveLength(1);
          await client.getView('s');
          await client.listSessionDirectory({ storeId: expectedStoreId, workspaceId: 'w' });
          expect(requests).toHaveLength(1);
          return;
        }
        expect(view.session).toMatchObject({ title, controlRevision: '0' });
        expect(view.executions.filter((execution) => execution.kind === 'model')).toHaveLength(2);
        expect(view.executions.every((execution) => execution.childSessionId === null)).toBe(true);
        expect(view.runs).toHaveLength(1);
        const namingExecution = view.executions.find(
          (execution) => execution.kind === 'model' && execution.runId === null,
        )!;
        if (policy === 'title-body') {
          const fact = await store.getExecution(namingExecution.id);
          expect(fact?.result).toMatchObject({
            content: namingContent,
            finishReason: 'stop',
          });
          const full = await runtime.readModelOutput({
            expectedStoreId,
            sessionId: 's',
            subjectId: 'owner',
            executionId: namingExecution.id,
          });
          expect(full.output).toMatchObject({
            content: namingContent,
            complete: true,
            toolCalls: [],
          });
        }
        expect(
          (await runtime.getCommand(
            (await store.getExecution(namingExecution.id))!.originCommandId,
          ))!.kind,
        ).toBe('session.title');
        const background = await client.listBackgroundExecutions({
          storeId: expectedStoreId,
          rootSessionId: 's',
        });
        expect(background.items.every((item) => item.execution.childSessionId === null)).toBe(true);
        expect(background.items.some((item) => item.execution.id === namingExecution.id)).toBe(
          false,
        );
        const directory = await client.listSessionDirectory({
          storeId: expectedStoreId,
          workspaceId: 'w',
        });
        expect(directory.items[0]?.session.title).toBe(title);
        expect((await client.listMessages('s')).map((message) => message.content)).toEqual([
          original,
          '任务已完成。',
        ]);
        expect(requests).toHaveLength(2);
        for (const body of requests) {
          expect(body.model).toBe('actual-selected');
          expect(body.temperature).toBe(0.2);
          expect(body.max_tokens).toBe(512);
        }
        const naming = requests.find((body) =>
          (body.messages as { content: string }[])[0]?.content.includes(
            'readable conversation title',
          ),
        )!;
        expect(naming.tools ?? []).toEqual([]);
        expect(
          (naming.messages as { content: string }[]).some(
            (message) => message.content === titleInput,
          ),
        ).toBe(true);
        const events = await store.getChanges({ after: '0', limit: 200 });
        expect(events.events.filter((event) => event.type === 'session.renamed')).toHaveLength(2);
        await client.getView('s');
        await client.listSessionDirectory({ storeId: expectedStoreId, workspaceId: 'w' });
        expect(requests).toHaveLength(2);
      } finally {
        client.disposeNetwork();
        try {
          await service.close();
          // The title's model-only binding and the business Run each own a pool.
          expect(closedSessions).toHaveBeenCalledTimes(requests.length);
        } finally {
          titleAdmission.release.resolve();
          closedSessions.mockRestore();
          provider.stop(true);
          rmSync(root, { recursive: true, force: true });
        }
      }
    },
  );

test.each([
  'ordinary',
  'unavailable',
] as const)('default HTTP host preserves the exact quoted first input title for direct input: %s', async (mode) => {
  const root = temporaryDirectory('kite-service-title-metadata-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const original = ` \r\n“请核对这段🙂原始引用正文，不能擅自修改任务关系。”\t `;
  const fallback = '“请核对这段🙂原始引';
  const requests: Record<string, unknown>[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      return new Response(
        `data: ${JSON.stringify({ id: 'metadata-interpretation', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { content: '普通 Agent 的实际回复。' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const config = join(root, 'user.jsonc');
  writeFileSync(
    config,
    JSON.stringify({
      agent: { tools: { mode: 'none' } },
      ...(mode === 'ordinary'
        ? {
            providers: {
              local: {
                type: 'openai-compatible',
                baseURL: `${provider.url.href}v1`,
                models: { 'actual-selected': {} },
              },
            },
          }
        : {}),
    }),
  );
  privateDirectory(profile.profilePath);
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: config,
    permissions: {
      async authorize(request) {
        return {
          allowed: request.definitionId !== 'builtin.session-title/generate',
          revision: 'quoted-input',
        };
      },
    },
    observerSubjectId: 'owner',
    credentialBackend: {
      kind: 'temporary',
      put: async () => {
        throw Error('metadata_must_not_write_credentials');
      },
      remove: async () => {
        throw Error('metadata_must_not_remove_credentials');
      },
      resolve: async () => {
        throw Error('metadata_must_not_resolve_credentials');
      },
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const runtime = createRuntime({ ...host, store, permissions: host.permissions! });
  host.permissionManagement?.(runtime);
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'Fixture',
  });
  const service = await startService({
    runtime,
    subjectId: 'owner',
    buildId: 'title-metadata-fixture',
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
      requiredCapabilities: ['commands', 'sessions'],
    },
  });
  const input = {
    expectedStoreId,
    commandId: 'quoted-first',
    kind: 'run.start' as const,
    ...(mode === 'ordinary' ? { modelId: routeId('local', 'actual-selected') } : {}),
    content: original,
  };
  try {
    await client.connect();
    await client.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: '',
    });
    await client.startRun('s', input);
    const deadline = Date.now() + 2000;
    for (;;) {
      const command = await client.getCommand(input.commandId);
      const receipt = command.receipt as { runId?: string };
      if (
        command.status === 'rejected' ||
        (receipt.runId && !(await client.getRun(receipt.runId)).isActive)
      )
        break;
      if (Date.now() >= deadline) throw Error('quoted_first_input_did_not_settle');
      await Bun.sleep(5);
    }
    await namingSettled(store, 's');
    const command = await client.getCommand(input.commandId);
    const savedCommand = (await store.getCommand(command.id))!;
    expect(command.status).toBe(mode === 'ordinary' ? 'applied' : 'rejected');
    expect(savedCommand.request).toEqual({
      kind: 'run.start',
      content: original,
      ...(mode === 'ordinary' ? { modelId: routeId('local', 'actual-selected') } : {}),
    });
    expect(command.receipt).not.toHaveProperty('humanInputCommandId');
    const view = await client.getView('s');
    expect(view.session.title).toBe(fallback);
    expect(view.runs).toHaveLength(mode === 'ordinary' ? 1 : 0);
    for (const run of view.runs) {
      expect((await store.getRun(run.id))?.configuration).not.toMatchObject({
        snapshot: { kind: 'human_input_processing' },
      });
      expect(run.status).toBe('completed');
      expect(run.originCommandId).toBe(command.id);
    }
    expect(view.executions.filter((execution) => execution.kind === 'model')).toHaveLength(
      mode === 'ordinary' ? 1 : 0,
    );
    expect(requests).toHaveLength(mode === 'ordinary' ? 1 : 0);
    for (const request of requests) {
      expect(JSON.stringify(request.messages)).not.toContain('Original input identity:');
      expect(
        (request.messages as { role: string; content: string }[]).some(
          (message) =>
            message.role === 'system' && message.content.includes('readable conversation title'),
        ),
      ).toBe(false);
      expect(JSON.stringify(request.messages)).toContain('原始引用正文');
    }
    expect(
      (await client.listSessionDirectory({ storeId: expectedStoreId, workspaceId: 'w' })).items[0]
        ?.session.title,
    ).toBe(fallback);
    expect(
      (await store.getChanges({ after: '0', limit: 200 })).events.filter(
        (event) => event.type === 'session.renamed',
      ),
    ).toHaveLength(1);
    const cursor = (await store.getMetadata()).lastChangeCursor;
    await client.startRun('s', input);
    expect((await store.getMetadata()).lastChangeCursor).toBe(cursor);
    expect(requests).toHaveLength(mode === 'ordinary' ? 1 : 0);
    client.disposeNetwork();
    await service.close();
    const cold = await openSqliteStore({
      dataRoot: profile.dataRoot,
      profile: profile.profile,
      mode: 'readonly',
    });
    try {
      expect((await cold.getSession('s'))?.title).toBe(fallback);
      expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
      expect((await cold.getCommand(command.id))?.request).toEqual(savedCommand.request);
      expect(requests).toHaveLength(mode === 'ordinary' ? 1 : 0);
    } finally {
      await cold.close();
    }
  } finally {
    client.disposeNetwork();
    await service.close();
    provider.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test('naming follows the explicit task-start model despite saved fast and title overrides', async () => {
  const root = temporaryDirectory('kite-service-title-fast-role-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const requests: Record<string, unknown>[] = [];
  const title = '快速模型生成会话标题';
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      const messages = body.messages as { role: string; content: string }[];
      const naming = messages[0]?.content.includes('readable conversation title');
      const chunk = (delta: unknown, finishReason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'title-fast-fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      return new Response(
        `${chunk({ role: 'assistant', content: naming ? `“${title}”` : '任务已完成。' })}${chunk({}, 'stop')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const config = join(root, 'user.jsonc');
  writeFileSync(
    config,
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `http://127.0.0.1:${provider.port}/v1`,
          models: {
            'actual-main': {
              options: { temperature: 0.2, maxOutputTokens: 512, reasoningEffort: 'high' },
            },
            'actual-fast': {
              options: { temperature: 0.3, maxOutputTokens: 256, reasoningEffort: 'low' },
            },
            'actual-title': {
              options: { temperature: 0.4, maxOutputTokens: 128, reasoningEffort: 'low' },
            },
          },
        },
      },
      agent: {
        model: 'local:actual-fast',
        tools: { mode: 'none' },
        modelRoles: {
          fast: {
            model: 'local:actual-fast',
            reasoningEffort: 'medium',
            purposes: { sessionTitle: { model: 'local:actual-title', reasoningEffort: 'high' } },
          },
        },
      },
    }),
  );
  const originalConfiguration = readFileSync(config, 'utf8');
  privateDirectory(profile.profilePath);
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: config,
    credentialBackend: {
      kind: 'temporary',
      put: async () => {},
      remove: async () => {},
      resolve: async () => null,
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const runtime = createRuntime({ ...host, store, permissions: host.permissions! });
  host.permissionManagement?.(runtime);
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'Fixture',
  });
  const service = await startService({
    runtime,
    subjectId: 'owner',
    buildId: 'title-fast-role-fixture',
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
      requiredCapabilities: ['commands', 'sessions'],
    },
  });
  try {
    await client.connect();
    await client.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: '',
    });
    await client.startRun('s', {
      expectedStoreId,
      commandId: 'work',
      kind: 'run.start',
      content: '请帮我验证本次对话模型负责生成会话标题。',
      modelId: routeId('local', 'actual-main'),
      reasoningEffort: 'medium',
    });
    await runtime.waitForCommand('work');
    await namingSettled(store, 's');
    const view = await client.getView('s');
    const run = await store.getRun(view.runs[0]!.id);
    expect(run?.configuration).not.toMatchObject({
      snapshot: { configuration: { modelRoles: expect.anything() } },
    });
    expect(readFileSync(config, 'utf8')).toBe(originalConfiguration);
    expect(view.session).toMatchObject({ title });
    expect(requests).toHaveLength(2);
    const naming = requests.find((body) =>
      (body.messages as { content: string }[])[0]?.content.includes('readable conversation title'),
    )!;
    expect(naming).toMatchObject({
      model: 'actual-main',
      temperature: 0.2,
      max_tokens: 512,
      reasoning_effort: 'medium',
    });
    const business = requests.find((body) => body !== naming)!;
    expect(business).toMatchObject({
      model: 'actual-main',
      temperature: 0.2,
      max_tokens: 512,
      reasoning_effort: 'medium',
    });
    const namingExecution = view.executions.find(
      (execution) => execution.kind === 'model' && execution.runId === null,
    )!;
    expect(namingExecution.definitionId).toBe(routeId('local', 'actual-main'));
  } finally {
    client.disposeNetwork();
    await service.close();
    provider.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});
