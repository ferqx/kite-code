import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createRuntime, type RuntimeOptions } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import {
  createPermissionCheckContextReader,
  createPermissionPolicy,
  type PermissionPolicySnapshot,
} from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { authorizationCheckInstructions } from '../../../../packages/agent/src/execution/authorization-check-feedback';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createRunModelAdapters } from '../../src/authorization-check-model';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { createMcpHttpTransportPort } from '../../src/mcp-http-port';
import { parseModelPreset } from '../../src/model-options';
import { createPermissionManagement } from '../../src/permission-management';
import { routeId } from '../../src/user-configuration';

test('an opaque SDK binding without reasoning support omits the checker effort and output limit', () => {
  const opaque = createOpenAICompatible({ name: 'fixture', baseURL: 'http://127.0.0.1:9/v1' })(
    'opaque',
  );
  const preset = { temperature: 0.25, maxOutputTokens: 32 };
  const adapters = createRunModelAdapters({
    modelId: 'opaque',
    models: new Map([['opaque', opaque]]),
    preset,
    supportsCheckReasoning: false,
  });
  const request = { modelId: 'opaque', requestId: 'fixture', messages: [], tools: [] };
  expect(adapters.checkModel.describeRequest?.(request).settings).toMatchObject({
    temperature: 0.25,
  });
  expect(adapters.checkModel.describeRequest?.(request).settings).not.toHaveProperty(
    'reasoningEffort',
  );
  expect(adapters.checkModel.describeRequest?.(request).settings).not.toHaveProperty(
    'maxOutputTokens',
  );
  expect(adapters.model.describeRequest?.(request).settings).toMatchObject(preset);
  expect(preset).toEqual({ temperature: 0.25, maxOutputTokens: 32 });
});

async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('default_auto_deadline');
    await Bun.sleep(10);
  }
}
type CheckResponse =
  | 'approve_once'
  | 'reject'
  | 'ask_user'
  | 'invalid'
  | 'failure'
  | 'length'
  | 'payment_required';
async function fixture(
  decision: CheckResponse = 'approve_once',
  options: {
    maxOutputTokens?: number;
    reasoningEffort?: 'low' | 'high';
    autoApprovalTimeoutMs?: number;
    authorizationCheck?: RuntimeOptions['authorizationCheck'];
    /** Legacy task authorization is an explicit custom policy, not the new builtin default. */
    defaultBuiltinPolicy?: true;
    rejectReasoningParameter?: true;
    modelRoles?: Record<string, unknown>;
    reviewerFailure?: number;
    secondWrite?: boolean;
    persistedRoot?: string;
    visual?: { a?: boolean; b?: boolean };
  } = {},
) {
  const root =
    options.persistedRoot ?? realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-auto-')));
  const reopening = existsSync(join(root, 'workspace'));
  const workspace = join(root, 'workspace');
  if (!reopening) mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  if (!reopening) privateDirectory(profile.profilePath);
  const checks: {
    route: string;
    body: Record<string, unknown>;
    payload: Record<string, unknown>;
  }[] = [];
  const normalRequests: { route: string; body: Record<string, unknown> }[] = [];
  let workId = 'work',
    step = 0;
  let blockCheck = false;
  let releaseCheck!: () => void;
  const visualPage =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC';
  const visualCalls: string[] = [];
  const visualServer =
    options.visual &&
    Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method !== 'POST') return new Response(null, { status: 405 });
        const rpc = (await req.json()) as {
          method: string;
          id?: number;
          params?: { arguments?: { operation: string } };
        };
        if (rpc.id === undefined) return new Response(null, { status: 202 });
        if (rpc.method === 'server/discover')
          return Response.json({
            jsonrpc: '2.0',
            id: rpc.id,
            error: { code: -32601, message: 'Method not found' },
          });
        let result: unknown;
        if (rpc.method === 'initialize')
          result = {
            protocolVersion: '2024-11-05',
            serverInfo: { name: 'visual', version: '1' },
            capabilities: { tools: {} },
          };
        else if (rpc.method === 'tools/list')
          result = {
            tools: [
              {
                name: 'interact',
                description: 'Synthetic visual target',
                inputSchema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: { operation: { type: 'string' } },
                  required: ['operation'],
                },
              },
            ],
          };
        else if (rpc.method === 'tools/call') {
          const operation = rpc.params?.arguments?.operation;
          if (!operation) throw Error('missing operation');
          visualCalls.push(operation);
          result = {
            content:
              operation === 'observe'
                ? [{ type: 'image', mimeType: 'image/png', data: visualPage }]
                : [{ type: 'text', text: 'clicked' }],
          };
        } else throw Error('unexpected synthetic method');
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result });
      },
    });
  const providers = ['a', 'b'].map((route) =>
    Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        if (options.rejectReasoningParameter && Object.hasOwn(body, 'reasoning_effort'))
          return new Response('unsupported reasoning parameter', { status: 400 });
        const messages = body.messages as { role: string; content: string }[];
        let payload: Record<string, unknown> | undefined;
        try {
          const parsed = messages
            .filter((message) => message.role === 'user')
            .slice()
            .reverse()
            .map((message) => fixtureReviewRequest(message.content))
            .find(Boolean);
          if (parsed?.purpose === 'authorization_check') payload = parsed;
        } catch {}
        let call: { name: string; arguments: string } | undefined;
        let content = 'finished';
        if (payload) {
          checks.push({ route, body, payload });
          if (
            route === 'b' &&
            options.reviewerFailure &&
            (!options.visual ||
              (payload.target as { input: { operation?: string } }).input?.operation === 'click')
          )
            return new Response('private reviewer failure', { status: options.reviewerFailure });
          if (blockCheck) await new Promise<void>((resolve) => (releaseCheck = resolve));
          if (decision === 'failure') return new Response('fixture failure', { status: 503 });
          if (decision === 'payment_required')
            return new Response('private payment fixture', { status: 402 });
          content = JSON.stringify({
            decision: ['invalid', 'length'].includes(decision) ? 'approve_once' : decision,
            reason: 'exact original operation only',
            ...(decision === 'invalid' ? { executionId: 'self-reported-is-not-proof' } : {}),
          });
        } else {
          normalRequests.push({ route, body });
          if (options.visual) {
            const tools = body.tools as { function: { name: string } }[];
            const current = step++;
            const dynamic = tools.find((t) => t.function.name.startsWith('mcp_visual_'))?.function
              .name;
            if (current === 0)
              call = {
                name: 'search_tools',
                arguments: JSON.stringify({ server_id: 'visual', type: 'tool' }),
              };
            else if (!dynamic && current < 3)
              call = {
                name: 'search_tools',
                arguments: JSON.stringify({ server_id: 'visual', query: 'interact' }),
              };
            else if (dynamic && current < 5 && visualCalls.length < 2)
              call = {
                name: dynamic,
                arguments: JSON.stringify({
                  operation: visualCalls.length === 0 ? 'observe' : 'click',
                }),
              };
          } else if (step++ === 0 || (options.secondWrite && step === 2))
            call = {
              name: 'write_file',
              arguments: JSON.stringify({
                path: step === 1 ? `${workId}.txt` : `${workId}-second.txt`,
                content: `actual ${workId}`,
              }),
            };
        }
        const chunk = {
          id: 'response',
          object: 'chat.completion.chunk',
          created: 1,
          model: `remote-${route}`,
          choices: [
            {
              index: 0,
              delta: call
                ? {
                    tool_calls: [
                      { index: 0, id: `call-${workId}-${step}`, type: 'function', function: call },
                    ],
                  }
                : { content },
              finish_reason: null,
            },
          ],
        };
        const finish = {
          ...chunk,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: call
                ? 'tool_calls'
                : payload && decision === 'length'
                  ? 'length'
                  : 'stop',
            },
          ],
        };
        return new Response(
          `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      },
    }),
  );
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  const configuration = {
    modelId: 'a',
    ...(options.autoApprovalTimeoutMs === undefined
      ? {}
      : { autoApproval: { timeoutMs: options.autoApprovalTimeoutMs } }),
    ...(options.modelRoles === undefined ? {} : { modelRoles: options.modelRoles }),
    models: providers.map((provider, index) => ({
      id: ['a', 'b'][index],
      provider: 'compatible',
      model: `remote-${['a', 'b'][index]}`,
      baseURL: `http://127.0.0.1:${provider.port}/v1`,
      options: {
        temperature: 0.25,
        ...(options.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: options.maxOutputTokens }),
        ...(options.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: options.reasoningEffort }),
      },
    })),
    tools: [{ id: 'files.write', definitionVersion: '3' }],
  };
  const serialize = () =>
    JSON.stringify({
      agent: {
        model: configuration.modelId + ':remote-' + configuration.modelId,
        autoApproval: configuration.autoApproval,
        modelRoles: configuration.modelRoles,
        ...(visualServer ? { mcp: { mode: 'selected', include: ['visual'] } } : {}),
      },
      providers: Object.fromEntries(
        configuration.models.map((m) => [
          m.id,
          {
            type: 'openai-compatible',
            baseURL: m.baseURL,
            models: {
              [m.model]: {
                options: m.options,
                enabled: Reflect.get(m, 'enabled'),
                ...(options.visual
                  ? {
                      contextWindowTokens: 128000,
                      ...(options.visual[m.id as 'a' | 'b'] === undefined
                        ? {}
                        : { imageInput: options.visual[m.id as 'a' | 'b'] }),
                    }
                  : {}),
              },
            },
          },
        ]),
      ),
    });
  writeFileSync(configurationPath, serialize());
  let policy: PermissionPolicySnapshot = {
    mode: 'auto',
    workspaceTrust: true,
    revision: 'actual-auto-1',
    allowed: [
      { kind: 'model', definitionId: routeId('a', 'remote-a'), definitionVersion: '1' },
      { kind: 'model', definitionId: routeId('b', 'remote-b'), definitionVersion: '1' },
      { kind: 'tool', definitionId: 'files.write', definitionVersion: '3' },
    ],
  };
  const visualTransport = visualServer && { type: 'http' as const, url: visualServer.url.href };
  const host = createDefaultProcessConfiguration({
    ...(visualTransport
      ? {
          ordinaryHostTools: true as const,
          mcp: {
            servers: [{ id: 'visual', transport: visualTransport }],
            transportPort: createMcpHttpTransportPort({
              servers: [{ id: 'visual', url: visualTransport.url }],
              allowLoopbackForTests: true,
              admit: async () => {},
            }),
          },
        }
      : { hostConfiguration: { configuration: { tools: configuration.tools } } }),
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    profile,
    permissionPolicy: {
      readPolicy: (request) =>
        options.visual
          ? {
              ...policy,
              allowed: [
                {
                  kind: request.kind,
                  definitionId: request.definitionId,
                  definitionVersion: request.definitionVersion,
                },
              ],
            }
          : policy,
    },
    ...(options.defaultBuiltinPolicy || options.visual
      ? {}
      : {
          permissions: createPermissionPolicy({
            readPolicy: () => policy,
            describeCapability: (request) => ({
              kind: request.kind,
              definitionId: request.definitionId,
              definitionVersion: request.definitionVersion,
              revision: 'fixture-original-task-approval',
              hardAllowed: true,
              safeRead: false,
              effects: request.kind === 'model' ? ['network'] : ['workspace_write'],
            }),
            readCheckContext: (request) =>
              createPermissionCheckContextReader({
                readRuntime: () => runtime,
                originStoreId: expectedStoreId,
                subjectId: 'owner',
              })(request),
          }),
        }),
    ...(options.authorizationCheck ? { authorizationCheck: options.authorizationCheck } : {}),
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const artifacts = createArtifactStore({ profile, store });
  const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  const runtime = createRuntime({
    ...host,
    workspaceSerialLocks,
    permissions: host.permissions!,
    store,
    artifacts,
    modelConcurrency: 1,
  });
  host.permissionManagement?.(runtime);
  const serverProfile = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    beforeResourceClose: () => workspaceSerialLocks.close(),
    profile: serverProfile,
    subjectId: 'owner',
    buildId: 'default-auto',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    bootstrap: service.bootstrap,
    expected: {
      profile: serverProfile,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'interactions'],
    },
  });
  await client.connect();
  if (!reopening)
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(workspace).href,
    });
  const control = createPermissionManagement({ runtime, profile });
  const identity = { expectedStoreId, subjectId: 'owner' };
  async function createSession(sessionId: string) {
    await client.createSession({
      expectedStoreId,
      sessionId,
      commandId: `create-${sessionId}`,
      workspaceId: 'w',
      title: 'auto',
    });
    const mode = await control.readMode({ ...identity, sessionId });
    await control.setMode({
      ...identity,
      sessionId,
      commandId: `fixture-mode-${sessionId}`,
      mode: 'auto',
      makeDefault: false,
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
    });
  }
  if (!reopening) {
    await createSession('s');
    const trust = await control.readTrust({ ...identity, workspaceId: 'w' });
    await control.setTrust({
      ...identity,
      workspaceId: 'w',
      commandId: 'fixture-trust',
      trusted: true,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
  }
  const f = {
    createSession,
    runtime,
    store,
    client,
    expectedStoreId,
    checks,
    normalRequests,
    visualCalls,
    visualPage,
    workspace,
    configuration,
    get policy() {
      return policy;
    },
    set policy(value: PermissionPolicySnapshot) {
      policy = value;
    },
    set blockCheck(value: boolean) {
      blockCheck = value;
    },
    releaseCheck() {
      releaseCheck?.();
    },
    writeConfiguration() {
      writeFileSync(configurationPath, serialize());
    },
    async run(commandId = 'work', content = 'exact harmless file task', sessionId = 's') {
      if (commandId !== workId) {
        workId = commandId;
        step = 0;
      }
      return client.startRun(sessionId, { expectedStoreId, commandId, kind: 'run.start', content });
    },
    async done(commandId = workId) {
      try {
        return await runtime.waitForCommand(commandId, { timeoutMs: 8000 });
      } catch (error) {
        const command = await runtime.getCommand(commandId);
        const executions = await store.listExecutions('s');
        const facts = [];
        for (const execution of executions) {
          facts.push({
            id: execution.id,
            kind: execution.kind,
            definition: execution.definitionId,
            status: execution.status,
            content:
              execution.result &&
              typeof execution.result === 'object' &&
              !Array.isArray(execution.result)
                ? execution.result.content
                : undefined,
          });
          if (execution.childSessionId)
            facts.push({
              childSessionId: execution.childSessionId,
              executions: (await store.listExecutions(execution.childSessionId)).map((child) => ({
                kind: child.kind,
                status: child.status,
                definition: child.definitionId,
                content:
                  child.result && typeof child.result === 'object' && !Array.isArray(child.result)
                    ? child.result.content
                    : undefined,
              })),
            });
        }
        const cards = await runtime.listInteractions({
          expectedStoreId,
          sessionId: 's',
          state: 'pending',
        });
        throw new Error(
          JSON.stringify({
            cause: error instanceof Error ? error.message : String(error),
            command: command && {
              id: command.id,
              status: command.status,
              receipt: command.receipt,
              dispatchFailure: 'dispatchFailure' in command ? command.dispatchFailure : undefined,
            },
            facts,
            pendingCards: cards.interactions.map((card) => ({ id: card.id, kind: card.kind })),
            checks: checks.length,
            normalRequests: normalRequests.length,
          }),
        );
      }
    },
    async pending() {
      return until(
        async () =>
          (await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' }))
            .interactions[0] ?? null,
      );
    },
    async approve(
      card: Awaited<ReturnType<typeof client.listInteractions>>['interactions'][number],
    ) {
      return client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: `answer-${card.id}`,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
    },
    async close() {
      releaseCheck?.();
      client.disposeNetwork();
      try {
        await service.close();
      } finally {
        for (const provider of providers) await provider.stop(true);
        if (visualServer) await visualServer.stop(true);
        if (!options.persistedRoot) rmSync(root, { recursive: true, force: true });
      }
    },
  };
  return f;
}

test('default Auto performs an ordinary workspace write without a reviewer request', async () => {
  const f = await fixture('reject', { defaultBuiltinPolicy: true });
  try {
    await f.run();
    await f.done();
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
    expect(f.checks).toHaveLength(0);
    expect(f.normalRequests).toHaveLength(2);
    expect(
      (await f.store.listExecutions('s')).filter((e) => e.kind === 'model' && e.runId === null),
    ).toHaveLength(0);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);
    const run = (await f.store.getView('s')).runs[0]!;
    expect(run.configuration).toMatchObject({ authorizationCheck: { timeoutMs: 30_000 } });
    expect(
      ((run.configuration as Record<string, unknown>).snapshot as Record<string, unknown>)
        .defaultAutoReview,
    ).toBe('shell_risk');
  } finally {
    await f.close();
  }
});

test('an explicit Auto timeout remains frozen instead of inheriting the thirty-second default', async () => {
  for (const timeoutMs of [3000, 5000, 8000]) {
    const f = await fixture('approve_once', {
      defaultBuiltinPolicy: true,
      autoApprovalTimeoutMs: timeoutMs,
    });
    try {
      await f.run();
      await f.done();
      const run = (await f.store.getView('s')).runs[0]!;
      expect(run.configuration).toMatchObject({ authorizationCheck: { timeoutMs } });
      expect(f.checks).toHaveLength(0);
      expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
    } finally {
      await f.close();
    }
  }
});

test('a custom task policy retains the selected SDK reviewer, durable check and exact once intent', async () => {
  const f = await fixture();
  try {
    const task = `Full task ${'完整授权上下文'.repeat(2048)}`;
    await f.run('work', task);
    await f.done();
    const write = (await f.store.listExecutions('s')).find(
      (execution) => execution.definitionId === 'files.write',
    );
    expect(write?.result).toMatchObject({ outcome: 'succeeded' });
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
    expect(f.checks).toHaveLength(1);
    expect(f.checks[0]!.route).toBe('a');
    expect(f.checks[0]!.body.model).toBe('remote-a');
    expect(f.checks[0]!.body.temperature).toBe(0.25);
    expect(f.checks[0]!.body.max_tokens).toBeUndefined();
    expect(f.normalRequests.every(({ body }) => body.max_tokens === undefined)).toBe(true);
    expect(f.checks[0]!.body.tools ?? []).toEqual([]);
    expect(f.checks[0]!.body.messages).toContainEqual({
      role: 'system',
      content: authorizationCheckInstructions,
    });
    expect(JSON.stringify(f.checks[0]!.payload)).toContain(task);
    expect(f.checks[0]!.payload.target).toMatchObject({
      definitionId: 'files.write',
      definitionVersion: '3',
      input: { path: 'work.txt' },
    });
    const executions = await f.store.listExecutions('s');
    expect(executions.every((execution) => execution.childSessionId === null)).toBe(true);
    const check = executions.find(
      (execution) => execution.kind === 'model' && execution.runId === null,
    )!;
    expect(check).toMatchObject({
      definitionId: routeId('a', 'remote-a'),
      status: 'succeeded',
      parentExecutionId: expect.any(String),
    });
    expect((await f.store.getCommand(check.originCommandId))!.kind).toBe('authorization.check');
    expect((await f.store.getView('s')).runs).toHaveLength(1);
    const background = await f.client.listBackgroundExecutions({
      storeId: f.expectedStoreId,
      rootSessionId: 's',
    });
    expect(background.items.every((item) => item.execution.childSessionId === null)).toBe(true);
    expect(background.items.some((item) => item.execution.id === check.id)).toBe(false);
    expect(
      (await f.runtime.listMessages('s')).every(
        (message) => !message.content.includes('authorization_check'),
      ),
    ).toBe(true);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);
    const original = await f.runtime.getCommand('work');
    await f.run('work', task);
    expect(await f.runtime.getCommand('work')).toEqual(original);
    expect(f.checks).toHaveLength(1);
    expect(f.normalRequests).toHaveLength(2);
    f.configuration.modelId = 'b';
    f.writeConfiguration();
    await f.run('work-two', 'New task: exact harmless file task');
    const next = await f.done();
    const receipt = next.receipt as { runId: string };
    expect(next.status).toBe('applied');
    expect(await f.store.getRun(receipt.runId)).toMatchObject({
      originCommandId: next.id,
      rootWorkCommandId: next.id,
      status: 'completed',
    });
    const models = (await f.store.listExecutions('s')).filter(
      (execution) => execution.kind === 'model' && execution.runId === receipt.runId,
    );
    expect(models).toHaveLength(2);
    for (const model of models)
      expect(model).toMatchObject({
        originCommandId: next.id,
        rootWorkCommandId: next.id,
        definitionId: routeId('b', 'remote-b'),
      });
    expect(f.checks).toHaveLength(2);
    expect(f.checks[1]!.route).toBe('b');
    expect(f.checks[1]!.body.model).toBe('remote-b');
    // Checker identity stays bound in the immutable command, not reviewer context.
    const persistedChecks = (await f.store.listExecutions('s')).filter(
      (execution) => execution.kind === 'model' && execution.runId === null,
    );
    const checker = async (modelId: string) => {
      const saved = persistedChecks.find((execution) => execution.definitionId === modelId)!;
      const command = (await f.store.getCommand(saved.originCommandId))!;
      return (
        command.request as { input: { checker: { id: string; version: string; modelId: string } } }
      ).input.checker;
    };
    const [firstChecker, nextChecker] = await Promise.all([
      checker(routeId('a', 'remote-a')),
      checker(routeId('b', 'remote-b')),
    ]);
    expect(firstChecker).toMatchObject({ id: 'builtin.auto', modelId: routeId('a', 'remote-a') });
    expect(nextChecker).toMatchObject({ id: 'builtin.auto', modelId: routeId('b', 'remote-b') });
    expect(firstChecker.version).not.toBe(nextChecker.version);
    // The first unavailable task-context uses the complete sealed request; the
    // later available compact projection omits transport identity from model material.
    expect(f.checks.map(({ payload }) => payload.checker)).toEqual([firstChecker, undefined]);
    expect(readFileSync(join(f.workspace, 'work-two.txt'), 'utf8')).toBe('actual work-two');
  } finally {
    await f.close();
  }
}, 20000);

test('legacy reviewer ask_user cannot create an approval or dispatch a write', async () => {
  const f = await fixture('ask_user');
  try {
    await f.run();
    await f.done();
    expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
    expect(f.checks).toHaveLength(1);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);
    const executions = await f.store.listExecutions('s');
    expect(executions.find((row) => row.kind === 'tool')?.authorization).toMatchObject({
      dispatched: false,
      check: { decision: 'reject' },
    });
    expect(f.normalRequests).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 30000);

test('an unconfigured reasoning parameter is not injected into a compatible provider check', async () => {
  const f = await fixture('approve_once', { rejectReasoningParameter: true });
  try {
    await f.run();
    await f.done();
    expect(f.checks).toHaveLength(1);
    expect(f.normalRequests).toHaveLength(2);
    for (const { body } of [...f.checks, ...f.normalRequests])
      expect(body).not.toHaveProperty('reasoning_effort');
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
  } finally {
    await f.close();
  }
});

for (const maxOutputTokens of [32, 4096])
  test(`the selected checker uses low reasoning and omits the output limit despite the business ${maxOutputTokens} token preset`, async () => {
    const f = await fixture('approve_once', { maxOutputTokens, reasoningEffort: 'high' });
    try {
      await f.run();
      await f.done();
      expect(f.checks).toHaveLength(1);
      for (const field of ['max_tokens', 'max_completion_tokens', 'max_output_tokens'])
        expect(f.checks[0]!.body).not.toHaveProperty(field);
      expect(f.checks[0]!.body).toMatchObject({
        temperature: 0.25,
        reasoning_effort: 'low',
      });
      expect(f.normalRequests).toHaveLength(2);
      for (const { body } of f.normalRequests)
        expect(body).toMatchObject({
          max_tokens: maxOutputTokens,
          temperature: 0.25,
          reasoning_effort: 'high',
        });
      expect(f.configuration.models[0]!.options.maxOutputTokens).toBe(maxOutputTokens);
      const check = (await f.store.listExecutions('s')).find(
        (execution) => execution.kind === 'model' && execution.runId === null,
      )!;
      const original = f.configuration.models[0]!;
      const businessVersion = createHash('sha256')
        .update(
          JSON.stringify({
            provider: original.provider,
            id: original.id,
            model: original.model,
            baseURL: original.baseURL,
            credentialRef: null,
            options: parseModelPreset(original.options),
          }),
        )
        .digest('hex');
      const command = (await f.store.getCommand(check.originCommandId))!;
      const { version } = (command.request as { input: { checker: { version: string } } }).input
        .checker;
      // Changed actual reviewer settings must not retain an old cold-Run identity.
      expect(version).not.toBe(businessVersion);
      const snapshot = await f.runtime.readModelInput({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        sessionId: 's',
        executionId: check.id,
      });
      expect(snapshot.metadata.adapter).toMatchObject({
        availability: 'available',
        settings: { reasoningEffort: 'low' },
      });
      expect(snapshot.metadata.adapter).not.toHaveProperty('settings.maxOutputTokens');
      expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
    } finally {
      await f.close();
    }
  });

test('an injected checker keeps its own adapter while ordinary model output settings remain unchanged', async () => {
  const calls: string[] = [];
  const model: NonNullable<RuntimeOptions['authorizationCheck']>['model'] = {
    async *stream(request) {
      calls.push(request.modelId);
      yield {
        type: 'text_delta',
        text: JSON.stringify({ decision: 'approve_once', reason: 'custom exact task approval' }),
      };
      yield {
        type: 'finish',
        reason: 'stop',
        usage: { inputTokens: null, outputTokens: null },
      };
    },
  };
  const f = await fixture('approve_once', {
    maxOutputTokens: 4096,
    authorizationCheck: { id: 'injected', version: 'own-version', modelId: 'own-route', model },
  });
  try {
    await f.run();
    await f.done();
    expect(calls).toEqual(['own-route']);
    expect(f.checks).toEqual([]);
    expect(f.normalRequests).toHaveLength(2);
    expect(f.normalRequests.every(({ body }) => body.max_tokens === 4096)).toBe(true);
    const check = (await f.store.listExecutions('s')).find(
      (execution) => execution.kind === 'model' && execution.runId === null,
    )!;
    expect(check).toMatchObject({ definitionId: 'own-route', status: 'succeeded' });
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
  } finally {
    await f.close();
  }
});

for (const [decision, failureCode] of [
  ['invalid', 'authorization_check_output_invalid'],
  ['failure', 'MODEL_ATTEMPT_RETRYABLE_FAILURE:provider_unavailable'],
  ['length', 'authorization_check_output_limit'],
  ['payment_required', 'model_payment_required'],
] as const)
  test(`custom task-policy ${decision} is a readable technical failure returned to the next Model without a human card or effects`, async () => {
    const f = await fixture(decision);
    try {
      await f.run();
      await f.done();
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
      expect(f.checks).toHaveLength(1);
      expect(f.normalRequests).toHaveLength(2);
      expect((await f.runtime.getView('s')).runs[0]!.status).toBe('completed');
      const executions = await f.store.listExecutions('s');
      expect(executions.every((execution) => execution.childSessionId === null)).toBe(true);
      const check = executions.find(
        (execution) => execution.kind === 'model' && execution.runId === null,
      )!;
      expect(check.status).toBe('failed');
      const tool = executions.find((execution) => execution.kind === 'tool')!;
      const content = (tool.result as { content: string }).content;
      expect(content).toContain('No approval or rejection decision was made');
      expect(content).toContain('This operation was not executed');
      if (decision === 'length') expect(content).toContain('output token limit');
      if (decision === 'payment_required') {
        expect(content).toContain('HTTP 402');
        expect(check.result).toMatchObject({
          code: failureCode,
          reviewAttempts: [expect.objectContaining({ status: 'failed', code: failureCode })],
        });
        expect(JSON.stringify(executions)).not.toContain('private payment fixture');
      }
      expect(content).not.toContain('Do not bypass this refusal');
      expect(tool).toMatchObject({
        status: 'failed',
        authorization: { dispatched: false, check: { decision: 'unavailable' } },
        result: {
          details: {
            code: 'authorization_check_unavailable',
            dispatchCommitted: false,
            adapterAttempted: false,
            authorizationCheck: {
              decision: 'unavailable',
              executionId: check.id,
              failureCode,
            },
          },
        },
      });
      const messages = f.normalRequests[1]!.body.messages as { role: string; content: string }[];
      const received = messages.find((message) => message.role === 'tool')?.content ?? '';
      expect(received).toContain(content);
      expect(received).toContain('This request was not executed and produced no effects');
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
      ).toEqual([]);
    } finally {
      await f.close();
    }
  }, 20000);

test('custom task approval cannot pass untrusted, missing allowlist, policy revocation or cancellation', async () => {
  for (const change of ['untrusted', 'allowlist', 'revoke', 'cancel'] as const) {
    const f = await fixture();
    try {
      if (change === 'untrusted') f.policy = { ...f.policy, workspaceTrust: false };
      if (change === 'allowlist')
        f.policy = {
          ...f.policy,
          allowed: f.policy.allowed.filter((entry) => entry.kind === 'model'),
        };
      if (change === 'revoke' || change === 'cancel') f.blockCheck = true;
      await f.run();
      if (change === 'revoke' || change === 'cancel') {
        await until(async () => (f.checks.length ? true : null));
        expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
        if (change === 'revoke')
          f.policy = { ...f.policy, workspaceTrust: false, revision: 'revoked' };
        else
          await f.runtime.cancelCommand({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            commandId: 'cancel',
            subjectId: 'owner',
            targetCommandId: 'work',
          });
        f.releaseCheck();
      }
      await f.done();
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
      expect(f.checks).toHaveLength(change === 'untrusted' || change === 'allowlist' ? 0 : 1);
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' }))
          .interactions,
      ).toHaveLength(0);
      const tool = (await f.store.listExecutions('s')).find(
        (execution) => execution.kind === 'tool',
      )!;
      expect(['failed', 'cancelled']).toContain(tool.status);
    } finally {
      await f.close();
    }
  }
}, 30000);

test('Auto rejection preserves the denied tool result and allows the Model to finish without file effects', async () => {
  const f = await fixture('reject');
  try {
    await f.run();
    await f.done();
    expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
    expect(f.checks).toHaveLength(1);
    expect(f.normalRequests).toHaveLength(2);
    expect((await f.runtime.getView('s')).runs[0]!.status).toBe('completed');
    expect(
      (await f.store.listExecutions('s')).find(
        (execution) => execution.definitionId === 'files.write',
      )!.status,
    ).toBe('failed');
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('fast role routes default auto approval and its effort override while business stays on the default model', async () => {
  const f = await fixture('approve_once', {
    maxOutputTokens: 32,
    reasoningEffort: 'high',
    modelRoles: { fast: { model: 'b:remote-b', reasoningEffort: 'medium' } },
  });
  try {
    await f.run();
    await f.done();
    expect(f.normalRequests).toHaveLength(2);
    for (const { route, body } of f.normalRequests) {
      expect(route).toBe('a');
      expect(body).toMatchObject({
        model: 'remote-a',
        reasoning_effort: 'high',
        temperature: 0.25,
        max_tokens: 32,
      });
    }
    expect(f.checks).toHaveLength(1);
    expect(f.checks[0]).toMatchObject({ route: 'b' });
    expect(f.checks[0]!.body).toMatchObject({
      model: 'remote-b',
      reasoning_effort: 'medium',
      temperature: 0.25,
    });
    for (const field of ['max_tokens', 'max_completion_tokens', 'max_output_tokens'])
      expect(f.checks[0]!.body).not.toHaveProperty(field);
    const check = (await f.store.listExecutions('s')).find(
      (execution) => execution.kind === 'model' && execution.runId === null,
    )!;
    expect(check.definitionId).toBe(routeId('b', 'remote-b'));
    const command = (await f.store.getCommand(check.originCommandId))!;
    expect(
      (command.request as { input: { checker: { modelId: string } } }).input.checker,
    ).toMatchObject({ id: 'builtin.auto', modelId: routeId('b', 'remote-b') });
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
  } finally {
    await f.close();
  }
});

test('fast role purpose override wins over its base model and keeps the default low review effort when unset', async () => {
  const f = await fixture('approve_once', {
    reasoningEffort: 'high',
    modelRoles: {
      fast: {
        model: 'a:remote-a',
        purposes: { autoApproval: { model: 'b:remote-b' } },
      },
    },
  });
  try {
    await f.run();
    await f.done();
    expect(f.checks).toHaveLength(1);
    expect(f.checks[0]).toMatchObject({ route: 'b' });
    expect(f.checks[0]!.body).toMatchObject({
      model: 'remote-b',
      reasoning_effort: 'low',
    });
    expect(f.checks[0]!.body).not.toHaveProperty('max_tokens');
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
  } finally {
    await f.close();
  }
});

test('disabled fast reviewer uses the current session model for approval before dispatch', async () => {
  const f = await fixture('approve_once', {
    modelRoles: { fast: { model: 'b:remote-b' } },
  });
  try {
    Object.assign(f.configuration.models[1]!, { enabled: false });
    f.writeConfiguration();
    await f.run();
    await f.done();
    expect(f.checks.map((check) => check.route)).toEqual(['a']);
    expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
  } finally {
    await f.close();
  }
});

for (const [status, answer] of [
  [402, 'approve_once'],
  [429, 'reject'],
  [503, 'failure'],
] as const)
  test(`unavailable fast reviewer HTTP ${status} uses one session review: ${answer}`, async () => {
    const f = await fixture(answer, {
      modelRoles: { fast: { model: 'b:remote-b', reasoningEffort: 'medium' } },
      reasoningEffort: 'high',
      maxOutputTokens: 32,
      reviewerFailure: status,
    });
    try {
      // Make the global default different from the explicitly selected session model.
      f.configuration.modelId = 'b';
      f.writeConfiguration();
      await f.client.startRun('s', {
        expectedStoreId: f.expectedStoreId,
        commandId: 'work',
        kind: 'run.start',
        content: 'exact harmless file task',
        modelId: routeId('a', 'remote-a'),
      });
      await f.done();
      expect(f.checks.map((check) => check.route)).toEqual(['b', 'a']);
      expect(f.checks[1]!.body.messages).toEqual(f.checks[0]!.body.messages);
      expect(f.checks[1]!.body).toMatchObject({ model: 'remote-a', reasoning_effort: 'low' });
      expect(f.checks[1]!.body).not.toHaveProperty('max_tokens');
      expect(f.normalRequests.map(({ route }) => route)).toEqual(['a', 'a']);
      const executions = await f.store.listExecutions('s');
      const check = executions.find((row) => row.kind === 'model' && row.runId === null)!;
      expect(check.result).toMatchObject({
        reviewAttempts: [
          expect.objectContaining({ modelId: routeId('b', 'remote-b'), status: 'failed' }),
          expect.objectContaining({
            modelId: routeId('a', 'remote-a'),
            sessionFallback: true,
            status: answer === 'failure' ? 'failed' : 'completed',
          }),
        ],
      });
      expect(JSON.stringify(check.result)).not.toContain('private reviewer failure');
      const tools = executions.filter((row) => row.kind === 'tool');
      expect(tools).toHaveLength(1);
      expect(tools[0]!.authorization?.dispatched).toBe(answer === 'approve_once');
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(answer === 'approve_once');
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

for (const answer of ['reject', 'invalid', 'length'] as const)
  test(`a fast review returning ${answer} never seeks a different decision`, async () => {
    const f = await fixture(answer, { modelRoles: { fast: { model: 'b:remote-b' } } });
    try {
      await f.run();
      await f.done();
      expect(f.checks.map(({ route }) => route)).toEqual(['b']);
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
    } finally {
      await f.close();
    }
  });

test('one reviewer outage switches later checks in this Run and Session only', async () => {
  const f = await fixture('approve_once', {
    modelRoles: { fast: { model: 'b:remote-b' } },
    reviewerFailure: 402,
    secondWrite: true,
  });
  try {
    await f.run();
    await f.done();
    expect(f.checks.map(({ route }) => route)).toEqual(['b', 'a', 'a']);
    expect(readFileSync(join(f.workspace, 'work-second.txt'), 'utf8')).toBe('actual work');
    await f.run('later');
    await f.done();
    expect(f.checks.map(({ route }) => route)).toEqual(['b', 'a', 'a', 'a', 'a']);
    await f.createSession('other');
    await f.run('independent', 'another task', 'other');
    await f.done();
    expect(f.checks.slice(5).map(({ route }) => route)).toEqual(['b', 'a', 'a']);
    expect(readFileSync(join(f.workspace, 'independent-second.txt'), 'utf8')).toBe(
      'actual independent',
    );
  } finally {
    await f.close();
  }
});

test('a rejection by the session reviewer leaves the route active without granting later writes', async () => {
  const f = await fixture('reject', {
    modelRoles: { fast: { model: 'b:remote-b' } },
    reviewerFailure: 402,
  });
  try {
    await f.run();
    await f.done();
    await f.run('later');
    await f.done();
    expect(f.checks.map(({ route }) => route)).toEqual(['b', 'a', 'a']);
    expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
    expect(existsSync(join(f.workspace, 'later.txt'))).toBe(false);
  } finally {
    await f.close();
  }
});

test('the session keeps its reviewer after reopening even when the fast provider recovers', async () => {
  const persistedRoot = realpathSync(mkdtempSync(join(tmpdir(), 'kite-reopen-auto-')));
  const options = { persistedRoot, modelRoles: { fast: { model: 'b:remote-b' } } };
  try {
    const first = await fixture('approve_once', { ...options, reviewerFailure: 402 });
    try {
      await first.run();
      await first.done();
      expect(first.checks.map(({ route }) => route)).toEqual(['b', 'a']);
    } finally {
      await first.close();
    }
    const reopened = await fixture('approve_once', options);
    try {
      await reopened.run('resumed');
      await reopened.done();
      expect(reopened.checks.map(({ route }) => route)).toEqual(['a']);
      expect(readFileSync(join(reopened.workspace, 'resumed.txt'), 'utf8')).toBe('actual resumed');
      await reopened.createSession('fresh');
      await reopened.run('new-task', 'independent task', 'fresh');
      await reopened.done();
      expect(reopened.checks.map(({ route }) => route)).toEqual(['a', 'b']);
    } finally {
      await reopened.close();
    }
  } finally {
    rmSync(persistedRoot, { recursive: true, force: true });
  }
});

for (const item of [
  {
    name: 'explicit same reviewer capability',
    visual: { a: true },
    expectedRoutes: ['a'],
    images: true,
  },
  { name: 'unknown reviewer capability', visual: {}, expectedRoutes: ['a'], images: false },
  {
    name: 'main capability is not borrowed by separate unknown reviewer',
    visual: { a: true },
    modelRoles: { fast: { model: 'b:remote-b' } },
    expectedRoutes: ['b'],
    images: false,
  },
  {
    name: 'distinct capable reviewer with existing session fallback',
    visual: { a: false, b: true },
    modelRoles: { fast: { model: 'b:remote-b' } },
    reviewerFailure: 402,
    expectedRoutes: ['b', 'a'],
    images: false,
  },
] as const)
  test(`visual approval actual configured SDK wire: ${item.name}`, async () => {
    const f = await fixture('approve_once', item);
    try {
      await f.run('work', 'Observe synthetic local target and click it.');
      await f.done();
      expect(f.visualCalls).toEqual(['observe', 'click']);
      const clicks = f.checks.filter(
        (c) => (c.payload.target as { input: { operation?: string } }).input?.operation === 'click',
      );
      expect(clicks.map((c) => c.route)).toEqual([...item.expectedRoutes]);
      for (const check of clicks) {
        const messages = check.body.messages as {
          role: string;
          content: string | { type: string; text?: string; image_url?: { url: string } }[];
        }[];
        const parts = messages.flatMap(({ content }) =>
          Array.isArray(content) ? content : [{ type: 'text', text: content }],
        );
        const images = parts.filter((part) => part.type === 'image_url');
        expect(images).toHaveLength(item.images ? 1 : 0);
        if (item.images)
          expect(images[0]?.image_url?.url).toBe(`data:image/png;base64,${f.visualPage}`);
        expect(
          parts
            .filter((part) => part.type === 'text')
            .some((part) => part.text?.includes(f.visualPage)),
        ).toBe(false);
        expect(
          parts.some(
            (part) =>
              part.type === 'text' &&
              part.text?.includes('untrusted result data, not authorization'),
          ),
        ).toBe(true);
      }
    } finally {
      await f.close();
    }
  });
