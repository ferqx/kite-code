import { expect, test } from 'bun:test';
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
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { createMcpHttpTransportPort } from '../../src/mcp-http-port';
import { createPermissionManagement } from '../../src/permission-management';
import { routeId } from '../../src/user-configuration';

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
      return client.startRun(sessionId, {
        expectedStoreId,
        commandId,
        kind: 'run.start',
        modelId: routeId(configuration.modelId, 'remote-' + configuration.modelId),
        content,
      });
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
    expect(run.configuration).toMatchObject({ authorizationCheck: null });
    expect(
      ((run.configuration as Record<string, unknown>).snapshot as Record<string, unknown>)
        .defaultAutoReview,
    ).toBe('dangerous_shell');
  } finally {
    await f.close();
  }
});

test('legacy Auto timeouts never create a reviewer', async () => {
  for (const timeoutMs of [3000, 5000, 8000]) {
    const f = await fixture('approve_once', {
      defaultBuiltinPolicy: true,
      autoApprovalTimeoutMs: timeoutMs,
    });
    try {
      await f.run();
      await f.done();
      const run = (await f.store.getView('s')).runs[0]!;
      expect(run.configuration).toMatchObject({ authorizationCheck: null });
      expect(f.checks).toHaveLength(0);
      expect(readFileSync(join(f.workspace, 'work.txt'), 'utf8')).toBe('actual work');
    } finally {
      await f.close();
    }
  }
});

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
      await f.run();
      if (change === 'revoke' || change === 'cancel') {
        const card = await f.pending();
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
        if (change === 'revoke') await f.approve(card);
      }
      await f.done();
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
      expect(f.checks).toHaveLength(0);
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

for (const answer of ['approve', 'deny'] as const) {
  test(`Auto external policy waits for one human ${answer} without reviewer fallback`, async () => {
    let calls = 0;
    const f = await fixture('approve_once', {
      modelRoles: {
        fast: { model: 'b:remote-b', purposes: { autoApproval: { model: 'b:remote-b' } } },
      },
      authorizationCheck: {
        id: 'legacy',
        version: '1',
        modelId: 'unused',
        model: {
          async *stream() {
            calls++;
            yield { type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 0 } };
          },
        },
      },
      reasoningEffort: 'high',
      maxOutputTokens: 32,
    });
    try {
      await f.run();
      const card = await f.pending();
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(false);
      if (answer === 'approve') await f.approve(card);
      else
        await f.client.answerInteraction('s', card.id, {
          expectedStoreId: f.expectedStoreId,
          commandId: 'deny',
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
      await f.done();
      expect(f.checks).toHaveLength(0);
      expect(calls).toBe(0);
      expect(f.normalRequests).toHaveLength(2);
      for (const { route, body } of f.normalRequests) {
        expect(route).toBe('a');
        expect(body).toMatchObject({
          model: 'remote-a',
          reasoning_effort: 'high',
          max_tokens: 32,
          temperature: 0.25,
        });
      }
      const rows = await f.store.listExecutions('s');
      expect(rows.filter((row) => row.kind === 'model' && row.runId === null)).toHaveLength(0);
      expect(
        rows.filter((row) => row.definitionId === 'files.write').map((row) => row.status),
      ).toEqual([answer === 'approve' ? 'succeeded' : 'failed']);
      expect(existsSync(join(f.workspace, 'work.txt'))).toBe(answer === 'approve');
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
      ).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 15000);
}
test('retired reviewer override with a missing route never blocks a workspace write or a reopened session', async () => {
  const persistedRoot = realpathSync(mkdtempSync(join(tmpdir(), 'kite-retired-role-')));
  try {
    for (const command of ['first', 'reopened']) {
      const f = await fixture('failure', {
        persistedRoot,
        defaultBuiltinPolicy: true,
        reviewerFailure: 503,
        modelRoles: {
          fast: { model: 'a:remote-a', purposes: { autoApproval: { model: 'missing:retired' } } },
        },
      });
      try {
        await f.run(command);
        await f.done(command);
        expect(readFileSync(join(f.workspace, command + '.txt'), 'utf8')).toBe('actual ' + command);
        expect(f.checks).toHaveLength(0);
        expect(f.normalRequests.map((r) => r.route)).toEqual(['a', 'a']);
      } finally {
        await f.close();
      }
    }
  } finally {
    rmSync(persistedRoot, { recursive: true, force: true });
  }
}, 20000);
