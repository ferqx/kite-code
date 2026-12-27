import { expect, spyOn, test } from 'bun:test';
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
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { PermissionDecision } from '@kite-ai/agent/extensions';
import * as shell from '@kite-ai/agent/jobs/shell';
import type { PermissionPolicySnapshot } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { createClient } from '@kite-ai/client';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { readNativeSearchPermission } from '../../src/permission-configuration';
import { createPermissionManagement } from '../../src/permission-management';
import { routeId } from '../../src/user-configuration';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';

async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 5000;
  while (true) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('Default policy fixture deadline');
    await Bun.sleep(10);
  }
}
async function fixture(
  mode: PermissionPolicySnapshot['mode'] | null,
  trusted = true,
  explicit = false,
  afterFinalToolAuthorization?: () => Promise<void>,
  injectedToolDecision?: PermissionDecision,
  scenario?: 'readonly-auto-reject',
  options: {
    customTaskReview?: true;
    forceConfirmation?: true;
    reviewDecision?: 'approve_once' | 'ask_user';
    ordinarySearch?: true;
    query?: string;
    externalWrite?: true;
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-permission-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const outputPath = options.externalWrite ? join(root, 'output.txt') : 'output.txt';
  const projectFile = 'packages/protocol/package.json';
  const projectBytes = '{"name":"xplatform-protocol","description":"Low-code protocol"}\n';
  const rejectionReason =
    'The user only asked to understand the project. Keep this task read-only; do not write placeholder configuration.';
  if (scenario) {
    mkdirSync(join(workspace, 'packages/protocol'), { recursive: true });
    writeFileSync(join(workspace, projectFile), projectBytes);
  }
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const requests: Record<string, unknown>[] = [];
  const authReviews: Record<string, unknown>[] = [];
  const calls: ({ name: string; input: unknown } | undefined)[] = scenario
    ? [
        { name: 'read_file', input: { path: projectFile } },
        { name: 'write_file', input: { path: projectFile, content: 'placeholder' } },
        { name: 'read_file', input: { path: projectFile } },
        undefined,
      ]
    : [{ name: 'write_file', input: { path: outputPath, content: 'exact first' } }, undefined];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      const messages = body.messages as { role: string; content: string }[];
      let reviewing = false;
      let reviewedDefinition: string | undefined;
      try {
        const input = fixtureReviewRequest(
          messages
            .slice()
            .reverse()
            .find((message) => message.role === 'user')?.content ?? '',
        );
        reviewing = !!input;
        reviewedDefinition = input?.target?.definitionId;
      } catch {}
      if (reviewing) authReviews.push(body);
      else requests.push(body);
      const call = reviewing ? undefined : calls[requests.length - 1];
      const payload = {
        id: 'response',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'local',
        choices: [
          {
            index: 0,
            delta: call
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
              : {
                  content: reviewing
                    ? JSON.stringify({
                        decision: scenario
                          ? reviewedDefinition === 'files.read'
                            ? 'approve_once'
                            : 'reject'
                          : (options.reviewDecision ?? 'approve_once'),
                        reason: scenario
                          ? rejectionReason
                          : options.reviewDecision === 'ask_user'
                            ? 'Unresolved scope. Check the target first.'
                            : 'Authorized operation within task scope.',
                      })
                    : scenario
                      ? '这是 xplatform 的低代码协议包，项目配置保持原样。'
                      : 'done',
                },
            finish_reason: null,
          },
        ],
      };
      const finish = {
        ...payload,
        choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }],
      };
      return new Response(
        `data: ${JSON.stringify(payload)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const searchRef = 'credential:12345678-1234-4321-8123-123456789abc';
  const searchQueries: string[] = [];
  if (options.ordinarySearch)
    calls.splice(
      0,
      calls.length,
      { name: 'web_search', input: { query: options.query ?? 'owned public query' } },
      undefined,
    );
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  const local = localModelConfiguration(`http://127.0.0.1:${provider.port}/v1`, {
    tools: options.ordinarySearch
      ? ['web.search']
      : scenario
        ? ['files.read', 'files.write']
        : ['files.write'],
  });
  const configuration = {
    ...local,
    providers: {
      ...local.providers,
      ...(options.ordinarySearch
        ? { 'owned-search': { type: 'deepseek', credentialRef: searchRef, models: { unused: {} } } }
        : {}),
    },
  };
  writeFileSync(configurationPath, JSON.stringify(configuration));
  let policy: PermissionPolicySnapshot = {
    mode: mode ?? 'auto',
    workspaceTrust: trusted,
    revision: 'host-1',
    allowed: [
      { kind: 'model', definitionId: routeId('local', 'local'), definitionVersion: '1' },
      { kind: 'tool', definitionId: 'files.write', definitionVersion: '3' },
      { kind: 'tool', definitionId: 'files.read', definitionVersion: '5' },
    ],
  };
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: `${profile.profilePath}/config.jsonc`,
    profile,
    ...(options.ordinarySearch
      ? {
          credentialBackend: {
            kind: 'temporary' as const,
            async put() {},
            async remove() {},
            async resolve(ref: string) {
              return ref === searchRef ? 'owned-synthetic-key' : null;
            },
          },
          webSearchFetch: (async (_url: unknown, init?: RequestInit) => {
            searchQueries.push(JSON.parse(String(init?.body)).query);
            return Response.json({ results: [] });
          }) as typeof fetch,
        }
      : {}),
    // These scenarios intentionally exercise the retained host policy contract.
    ...(options.customTaskReview
      ? {
          authorizationCheck: {
            id: 'fixture.custom-task-review',
            version: '1',
            modelId: 'local',
            model: createSdkModelAdapter({
              models: new Map([
                [
                  'local',
                  createCompatibleModelBinding({
                    name: 'compatible',
                    baseURL: `http://127.0.0.1:${provider.port}/v1`,
                    modelId: 'local',
                  }),
                ],
              ]),
            }),
          },
        }
      : {}),
    ...(mode === null
      ? {}
      : {
          permissionPolicy: {
            readPolicy() {
              if (explicit) throw new Error('Explicit Permissions must win');
              return policy;
            },
          },
        }),
    ...(explicit
      ? {
          permissions: {
            async authorize(request) {
              if (request.kind === 'tool' && injectedToolDecision) return injectedToolDecision;
              return { allowed: true, revision: 'trusted-explicit-1' };
            },
          },
        }
      : {}),
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    extensions: host.extensions,
    workspaceSerialLocks,
    permissions: host.permissions!,
    resolveRunConfiguration: async (input) => {
      const binding = await host.resolveRunConfiguration!(input);
      if (!afterFinalToolAuthorization && !options.forceConfirmation && !scenario) return binding;
      let toolAuthorizations = 0;
      return {
        ...binding,
        permissions: {
          async authorize(request) {
            const decision = await binding.permissions!.authorize(request);
            if (request.kind === 'tool' && ++toolAuthorizations === 2)
              await afterFinalToolAuthorization?.();
            if (scenario && request.definitionId === 'files.write' && decision.allowed)
              return { ...decision, allowed: false, reason: 'project_read_only' };
            if (
              options.forceConfirmation &&
              request.kind === 'tool' &&
              (decision.allowed || decision.actionRisk) &&
              (
                await management.readMode({
                  expectedStoreId,
                  subjectId: 'owner',
                  sessionId: request.sessionId,
                })
              ).mode === 'auto'
            )
              return {
                ...decision,
                allowed: false,
                actionRisk: undefined,
                approval: { request: { title: 'Owner confirmation' } },
              };
            return decision;
          },
        },
      };
    },
  });
  const management = host.permissionManagement!(runtime);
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
    buildId: 'default-policy',
    permissionManagement: management,
    diagnosticSource: host.diagnosticSource,
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: serverProfile,
      apiMajor: 1,
      requiredCapabilities: ['commands', 'interactions'],
    },
    bootstrap: service.bootstrap,
  });
  await client.connect();
  await client.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'temporary',
    rootUri: pathToFileURL(workspace).href,
  });
  await client.createSession({
    expectedStoreId,
    sessionId: 's',
    commandId: 'create',
    workspaceId: 'w',
    title: 'root',
  });
  // Programmatic capabilities are ceilings; the actual root owns the live mode/trust.
  if (mode !== null) {
    const control = createPermissionManagement({ runtime, profile });
    const identity = { expectedStoreId, subjectId: 'owner' };
    const state = await management.readMode({ ...identity, sessionId: 's' });
    await management.setMode({
      ...identity,
      sessionId: 's',
      commandId: 'fixture-live-mode',
      mode,
      makeDefault: false,
      ifRevision: state.revision,
      ifDefaultRevision: state.defaultRevision,
    });
    const trust = await control.readTrust({ ...identity, workspaceId: 'w' });
    await control.setTrust({
      ...identity,
      workspaceId: 'w',
      commandId: 'fixture-live-trust',
      trusted,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
  }
  return {
    root,
    workspace,
    configurationPath,
    configuration,
    runtime,
    store,
    client,
    expectedStoreId,
    requests,
    authReviews,
    searchQueries,
    calls,
    projectFile,
    projectBytes,
    rejectionReason,
    management,
    get policy() {
      return policy;
    },
    set policy(value: PermissionPolicySnapshot) {
      policy = value;
    },
    async run(commandId = 'work', content = 'explicit file task') {
      return client.startRun('s', {
        expectedStoreId,
        commandId,
        kind: 'run.start',
        modelId: routeId('local', 'local'),
        content,
      });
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
      client.disposeNetwork();
      try {
        await service.close();
      } finally {
        await provider.stop(true);
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

test('host policy keeps a rejected project placeholder write undispatched while the real SDK continues read-only to its answer', async () => {
  const f = await fixture('auto', true, false, undefined, undefined, 'readonly-auto-reject', {
    customTaskReview: true,
  });
  try {
    await f.run('work', '了解下这个项目');
    const command = await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(command.status).toBe('applied');
    const view = await f.client.getView('s');
    expect(view.runs.find((run) => run.rootWorkCommandId === 'work')?.status).toBe('completed');
    const tools = view.executions.filter((row) => row.kind === 'tool');
    expect(tools.map((row) => row.definitionId)).toEqual([
      'files.read',
      'files.write',
      'files.read',
    ]);
    const write = tools.find((row) => row.definitionId === 'files.write')!;
    expect(write.status).toBe('failed');
    expect(write.authorization?.dispatched).toBe(false);
    expect(write.authorization?.check).toBeUndefined();
    expect(write.result).toMatchObject({
      outcome: 'failed',
      details: {
        code: 'permission_denied',
        reason: 'project_read_only',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    });
    expect(
      tools.filter((row) => row.definitionId === 'files.read').map((row) => row.status),
    ).toEqual(['succeeded', 'succeeded']);
    expect(readFileSync(join(f.workspace, f.projectFile), 'utf8')).toBe(f.projectBytes);
    expect(f.authReviews).toHaveLength(0);
    expect(
      tools
        .filter((row) => row.definitionId === 'files.read')
        .every((row) => !row.authorization?.check),
    ).toBe(true);
    expect(f.requests).toHaveLength(4);
    const recovery = f.requests[2]!.messages as {
      role: string;
      content: string;
      tool_call_id?: string;
    }[];
    expect(
      recovery.find((message) => message.role === 'tool' && message.tool_call_id === 'call-2')
        ?.content,
    ).toContain('current permissions');
    expect(
      recovery.find((message) => message.role === 'tool' && message.tool_call_id === 'call-2')
        ?.content,
    ).toContain('not executed');
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);
    expect(
      view.messages.some(
        (message) => message.role === 'assistant' && message.content.includes('低代码协议包'),
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('default workspace Files run directly in all modes while untrusted scopes stay blocked', async () => {
  for (const [mode, trusted] of [
    ['auto', true],
    ['auto', false],
    ['accept_edits', true],
    ['full', true],
    ['full', false],
    [null, true],
    [null, false],
  ] as const) {
    const f = await fixture(mode, trusted, false, undefined, undefined, undefined, {
      reviewDecision: 'approve_once',
    });
    try {
      if (mode === null && trusted) await setManaged(f, 'auto');
      await f.run();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(existsSync(join(f.workspace, 'output.txt'))).toBe(trusted);
      const execution = (await f.client.getView('s')).executions.find(
        (execution) => execution.kind === 'tool',
      )!;
      expect(execution.status).toBe(trusted ? 'succeeded' : 'failed');
      expect(execution.authorization?.dispatched ?? false).toBe(trusted);
      if (trusted)
        expect(readFileSync(join(f.workspace, 'output.txt'), 'utf8')).toBe('exact first');
      else
        expect(execution.result).toMatchObject({
          details: { adapterAttempted: false, dispatchCommitted: false },
        });
      expect(f.authReviews).toHaveLength(0);
      expect(f.requests).toHaveLength(2);
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
      ).toHaveLength(0);
      const original = await f.client.getCommand('work');
      expect(await f.run()).toEqual(original);
      expect(f.requests).toHaveLength(2);
      expect(f.authReviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
}, 15000);

test.each([
  'accept_edits',
  'full',
  'auto',
] as const)('Windows guard loss preserves trusted workspace writes and the saved %s mode', async (mode) => {
  const f = await fixture(null);
  const guard = spyOn(shell, 'windowsGuardStatus').mockResolvedValue('ready');
  try {
    const scope = { ...(await setManaged(f, mode)), sessionId: 's' };
    const saved = await f.management.readMode(scope);
    for (const status of ['offer', 'hidden'] as const) {
      guard.mockResolvedValue(status);
      const effective = mode === 'auto' ? 'accept_edits' : mode;
      expect(await f.management.readMode(scope)).toEqual({
        ...saved,
        mode: effective,
        defaultMode: effective,
      });
    }
    await f.run();
    const result = await until(async () => {
      const { interactions } = await f.client.listInteractions('s', { storeId: f.expectedStoreId });
      if (interactions.length) return 'approval requested';
      const write = (await f.store.listExecutions('s')).find(
        (execution) => execution.definitionId === 'files.write',
      );
      return write?.result ? write.status : null;
    });
    expect(result).toBe('succeeded');
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(readFileSync(join(f.workspace, 'output.txt'), 'utf8')).toBe('exact first');
    expect(f.authReviews).toHaveLength(0);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);

    const outside = join(f.root, 'external.txt');
    f.calls.push({ name: 'write_file', input: { path: outside, content: 'external' } }, undefined);
    await f.run('outside', 'Write the external file');
    if (mode !== 'full') {
      const card = await f.pending();
      expect(card.definitionId).toBe('files.write');
      expect(existsSync(outside)).toBeFalse();
      await f.approve(card);
    }
    await f.runtime.waitForCommand('outside', { timeoutMs: 5000 });
    expect(readFileSync(outside, 'utf8')).toBe('external');
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(mode === 'full' ? 0 : 1);
    guard.mockResolvedValue('ready');
    expect(await f.management.readMode(scope)).toEqual(saved);
  } finally {
    guard.mockRestore();
    await f.close();
  }
}, 15000);

test('current workspace trust and injected trust ceilings independently block tool dispatch', async () => {
  for (const mode of ['current-policy', 'injected-policy', 'current-permissions'] as const) {
    const f = await fixture('full', true, mode === 'current-permissions');
    try {
      const controller = createPermissionManagement({
        runtime: f.runtime,
        profile: selectProfile({ dataRoot: join(f.root, 'data'), profile: 'new' }),
      });
      const identity = { expectedStoreId: f.expectedStoreId, subjectId: 'owner', workspaceId: 'w' };
      if (mode === 'injected-policy') {
        f.policy = { ...f.policy, workspaceTrust: false, revision: 'host-trust-revoked' };
      } else {
        const trust = await controller.readTrust(identity);
        await controller.setTrust({
          ...identity,
          commandId: 'revoke-current-trust',
          trusted: false,
          ifRevision: trust.revision,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
        });
      }
      expect((await controller.readTrust(identity)).trusted).toBe(mode === 'injected-policy');
      await f.run();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      const tool = (await f.store.listExecutions('s')).find(
        (execution) => execution.kind === 'tool',
      );
      expect(tool?.status).toBe('failed');
      expect(tool?.authorization?.dispatched ?? false).toBe(false);
      expect(tool?.result).toMatchObject({
        details: { adapterAttempted: false, dispatchCommitted: false },
      });
      expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
      expect(f.requests).toHaveLength(2);
    } finally {
      await f.close();
    }
  }
}, 15000);

test('host policy and trusted injected policies follow a live root mode change in the original pending Run', async () => {
  for (const injected of ['default', 'policy', 'permissions']) {
    const f = await fixture(
      injected === 'default' ? null : 'auto',
      true,
      injected === 'permissions',
      undefined,
      undefined,
      undefined,
      { customTaskReview: true, forceConfirmation: true },
    );
    try {
      if (injected === 'default') await setManaged(f, 'auto');
      await f.run();
      const old = await f.pending();
      await setModeViaHttp(f, 'full', 'live-root-full');
      expect(
        (await f.client.getHostStatus({ sessionId: 's', workspaceId: 'w' })).execution.permissions,
      ).toMatchObject({
        mode: 'full',
        workspaceTrust: injected === 'default' ? 'trusted' : 'unavailable',
      });
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(readFileSync(join(f.workspace, 'output.txt'), 'utf8')).toBe('exact first');
      const card = await f.client.getInteraction('s', old.id, { storeId: f.expectedStoreId });
      expect(card.state).toBe('cancelled');
      expect(card.answer).toBeNull();
      expect(f.requests).toHaveLength(2);
      expect(f.authReviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
}, 15000);

test('host policy Run keeps actual selected definitions across JSONC disable, while current programmatic policy narrowing blocks its old card', async () => {
  for (const revoke of [false, true]) {
    const f = await fixture('auto', true, false, undefined, undefined, undefined, {
      customTaskReview: true,
      forceConfirmation: true,
    });
    try {
      await f.run();
      const card = await f.pending();
      expect(f.authReviews).toHaveLength(0);
      const originalRun = (await f.store.getView('s')).runs.find(
        (run) => run.rootWorkCommandId === 'work',
      )!;
      writeFileSync(
        f.configurationPath,
        JSON.stringify({
          ...f.configuration,
          agent: { ...f.configuration.agent, tools: { mode: 'selected', include: [] } },
        }),
      );
      if (revoke) f.policy = { ...f.policy, workspaceTrust: false };
      await f.approve(card);
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(existsSync(join(f.workspace, 'output.txt'))).toBe(!revoke);
      expect(
        (await f.client.getInteraction('s', card.id, { storeId: f.expectedStoreId }))
          .acceptedDecisionRevision === null,
      ).toBe(revoke);
      const oldRun = await f.store.getRun(originalRun.id);
      expect(oldRun?.configuration).toEqual(originalRun.configuration);
      expect(oldRun?.configuration).toMatchObject({
        tools: [{ id: 'files.write', version: '3', extensionId: 'builtin.files' }],
      });
      await f.run('new-work', 'New task: explicit file task');
      const command = await f.runtime.waitForCommand('new-work', { timeoutMs: 5000 });
      const receipt = command.receipt as { businessCommandId?: string; runId: string };
      expect(command.status).toBe('applied');
      const request = f.requests.at(-1)!;
      const tools = request.tools as { type: string; function: { name: string } }[];
      expect(request.tools).toEqual(f.requests[0]!.tools);
      expect(tools.map((tool) => tool.function.name)).toContain('write_file');
      const view = await f.client.getView('s'),
        newRun = (await f.store.getRun(receipt.runId))!;
      expect(newRun).toMatchObject({
        originCommandId: receipt.businessCommandId ?? command.id,
        rootWorkCommandId: command.id,
      });
      const model = (await f.store.listExecutions('s')).find(
        (execution) => execution.kind === 'model' && execution.runId === newRun.id,
      );
      expect(model).toMatchObject({
        originCommandId: receipt.businessCommandId ?? command.id,
        rootWorkCommandId: command.id,
      });
      expect(newRun.status).toBe('completed');
      expect(newRun.configuration).toMatchObject({
        tools: [],
      });
      const originalWrite = view.executions.find(
        (row) => row.runId === originalRun.id && row.definitionId === 'files.write',
      );
      expect(originalWrite?.status).toBe(revoke ? 'failed' : 'succeeded');
      expect(originalWrite?.authorization?.dispatched ?? false).toBe(!revoke);
      expect(
        view.executions.filter((row) => row.kind === 'tool' && row.runId === newRun.id),
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
}, 15000);

test('explicit trusted Permissions does not read the replaced policy or bypass current trust; actual builtin versions reject bad new configuration before Provider IO', async () => {
  const explicit = await fixture('accept_edits', false, true);
  try {
    await explicit.run();
    await explicit.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(existsSync(join(explicit.workspace, 'output.txt'))).toBe(false);
    expect(
      (await explicit.client.listInteractions('s', { storeId: explicit.expectedStoreId }))
        .interactions,
    ).toHaveLength(0);
  } finally {
    await explicit.close();
  }
  const version = await fixture('accept_edits');
  try {
    writeFileSync(
      version.configurationPath,
      JSON.stringify({
        ...version.configuration,
        tools: [{ id: 'files.read', definitionVersion: '1' }],
      }),
    );
    await version.run();
    expect((await version.runtime.waitForCommand('work', { timeoutMs: 5000 })).status).toBe(
      'rejected',
    );
    expect(version.requests).toHaveLength(0);
    expect(existsSync(join(version.workspace, 'output.txt'))).toBe(false);
  } finally {
    await version.close();
  }
}, 15000);

async function setManaged(
  f: Awaited<ReturnType<typeof fixture>>,
  mode: PermissionPolicySnapshot['mode'],
) {
  const identity = { expectedStoreId: f.expectedStoreId, subjectId: 'owner' };
  const current = await f.management.readMode({ ...identity, sessionId: 's' });
  await f.management.setMode({
    ...identity,
    sessionId: 's',
    commandId: `mode-${mode}`,
    mode,
    ifRevision: current.revision,
    makeDefault: true,
    ifDefaultRevision: current.defaultRevision,
  });
  const trust = await f.management.readTrust({ ...identity, workspaceId: 'w' });
  await f.management.setTrust({
    ...identity,
    workspaceId: 'w',
    commandId: 'trust-original',
    trusted: true,
    ifRevision: trust.revision,
    canonicalIdentity: trust.canonicalIdentity,
    externalReadScopeDigest: trust.externalReadScopeDigest,
  });
  return identity;
}

test('ordinary Web Search sends once without default Auto review and retains Ask and Full', async () => {
  for (const mode of ['auto', 'accept_edits', 'full'] as const) {
    const f = await fixture(null, true, false, undefined, undefined, undefined, {
      ordinarySearch: true,
    });
    try {
      await setManaged(f, mode);
      await f.run('search', 'Find sources for the owned public query');
      if (mode === 'accept_edits') {
        const card = await f.pending();
        expect(card.definitionId).toBe('web.search');
        expect(f.searchQueries).toEqual([]);
        await f.approve(card);
      }
      await f.runtime.waitForCommand('search', { timeoutMs: 5000 });
      expect(f.authReviews).toHaveLength(0);
      expect(f.searchQueries).toEqual(['owned public query']);
    } finally {
      await f.close();
    }
  }
}, 20000);

test.each([
  ['token=synthetic-fixture-only', 0],
  ['{"api_key":"synthetic-fixture-only"}', 0],
  ['100% complete token%3Dsynthetic-fixture-only', 0],
] as const)(
  'Auto holds sensitive search before dispatch: %s',
  async (query, reviews) => {
    const f = await fixture(null, true, false, undefined, undefined, undefined, {
      ordinarySearch: true,
      query,
      reviewDecision: 'ask_user',
    });
    try {
      await setManaged(f, 'auto');
      await f.run('search', 'Find sources');
      const card = await f.pending();
      expect(card.definitionId).toBe('web.search');
      expect(f.searchQueries).toEqual([]);
      expect(f.authReviews).toHaveLength(reviews);

      await f.approve(card);
      await f.runtime.waitForCommand('search', { timeoutMs: 5000 });
      expect(f.searchQueries).toEqual([query]);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('Auto reviews confidential searches without sending the query or invoking human fallback', async () => {
  const query = '仅限内部：项目进度';
  const f = await fixture(null, true, false, undefined, undefined, undefined, {
    ordinarySearch: true,
    query,
    reviewDecision: 'ask_user',
  });
  try {
    await setManaged(f, 'auto');
    await f.run('search', 'Find sources');
    await f.runtime.waitForCommand('search', { timeoutMs: 5000 });
    expect(f.authReviews).toHaveLength(1);
    expect(JSON.stringify(f.authReviews)).not.toContain(query);
    expect(f.searchQueries).toEqual([]);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toEqual([]);
  } finally {
    await f.close();
  }
});
test('native search requires live full mode, matching session and trusted workspace before dispatch', async () => {
  const f = await fixture(null);
  try {
    const scope = {
      expectedStoreId: f.expectedStoreId,
      subjectId: 'owner',
      workspaceId: 'w',
      sessionId: 's',
    };
    const host = { runtime: f.runtime, management: f.management, externalAuthority: false };
    expect(await readNativeSearchPermission(scope, host)).toBe(false);
    await setManaged(f, 'full');
    expect(await readNativeSearchPermission(scope, host)).toBe(true);
    expect(await readNativeSearchPermission(scope, { ...host, externalAuthority: true })).toBe(
      false,
    );
    for (const mismatch of [
      { sessionId: 'missing' },
      { workspaceId: 'different' },
      { expectedStoreId: 'wrong' },
    ])
      expect(await readNativeSearchPermission({ ...scope, ...mismatch }, host)).toBe(false);
    await setModeViaHttp(f, 'accept_edits', 'native-ask');
    expect(await readNativeSearchPermission(scope, host)).toBe(false);
    await setModeViaHttp(f, 'auto', 'native-review');
    expect(await readNativeSearchPermission(scope, host)).toBe(false);
    await setModeViaHttp(f, 'full', 'native-allow');
    const trust = await f.management.readTrust(scope);
    await f.management.setTrust({
      ...scope,
      commandId: 'native-untrusted',
      trusted: false,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
    expect(await readNativeSearchPermission(scope, host)).toBe(false);
    expect(f.requests.length).toBe(0);
  } finally {
    await f.close();
  }
});

test('default Runtime freshly reads durable Accept Edits and actual trusted scope before one real file effect', async () => {
  const f = await fixture(null);
  try {
    expect(
      (
        await f.management.readMode({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'owner',
          sessionId: 's',
        })
      ).mode,
    ).toBe('auto');
    await setManaged(f, 'accept_edits');
    await f.run();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(readFileSync(join(f.workspace, 'output.txt'), 'utf8')).toBe('exact first');
    expect(f.requests).toHaveLength(2);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toHaveLength(0);
    expect(JSON.parse(readFileSync(f.configurationPath, 'utf8'))).toEqual(f.configuration);
    const execution = (await f.client.getView('s')).executions.find(
      (item) => item.kind === 'tool',
    )!;
    expect(execution.status).toBe('succeeded');
    const originalRun = (await f.store.getRun(execution.runId!))!;
    expect(originalRun.originCommandId).toBe('work');
    const originalWrite = (
      originalRun.configuration as {
        tools: { extensionId: string; id: string; version: string }[];
      }
    ).tools.find((tool) => tool.id === 'files.write');
    expect(originalWrite).toMatchObject({ extensionId: 'builtin.files', id: 'files.write' });
    expect(execution.definitionId).toBe('files.write');
    expect(execution.definitionVersion).toBe(originalWrite!.version);
  } finally {
    await f.close();
  }
}, 15000);

test('durable trust revocation invalidates host policy Auto host-required card while injected hosts retain user mode control', async () => {
  const f = await fixture(null, true, false, undefined, undefined, undefined, {
    customTaskReview: true,
    forceConfirmation: true,
  });
  try {
    const identity = await setManaged(f, 'auto');
    await f.run();
    const card = await f.pending();
    expect(f.authReviews).toHaveLength(0);
    expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
    const trust = await f.management.readTrust({ ...identity, workspaceId: 'w' });
    await f.management.setTrust({
      ...identity,
      workspaceId: 'w',
      commandId: 'revoke-trust',
      trusted: false,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
    await f.approve(card);
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
    const original = await f.client.getInteraction('s', card.id, { storeId: f.expectedStoreId });
    expect(original.acceptedDecisionRevision).toBeNull();
    const execution = (await f.client.getView('s')).executions.find(
      (item) => item.kind === 'tool',
    )!;
    expect(execution.status).toBe('failed');
    expect(execution.result).toMatchObject({
      outcome: 'failed',
      details: {
        code: 'permission_denied',
        reason: 'workspace_untrusted',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    });
    expect((execution.result as { content: string }).content).toContain(
      'this tool was not executed',
    );
    expect((execution.result as { content: string }).content).toContain('workspace_untrusted');
    expect((await f.management.readTrust({ ...identity, workspaceId: 'w' })).trusted).toBe(false);
  } finally {
    await f.close();
  }
  for (const explicit of [false, true]) {
    const external = await fixture('full', true, explicit);
    try {
      const state = await external.management.readMode({
        expectedStoreId: external.expectedStoreId,
        subjectId: 'owner',
        sessionId: 's',
      });
      await external.management.setMode({
        expectedStoreId: external.expectedStoreId,
        subjectId: 'owner',
        sessionId: 's',
        commandId: 'external-write',
        mode: 'accept_edits',
        makeDefault: false,
        ifRevision: state.revision,
        ifDefaultRevision: state.defaultRevision,
      });
      expect(
        (
          await external.management.readMode({
            expectedStoreId: external.expectedStoreId,
            subjectId: 'owner',
            sessionId: 's',
          })
        ).mode,
      ).toBe('accept_edits');
      const trust = await external.management.readTrust({
        expectedStoreId: external.expectedStoreId,
        subjectId: 'owner',
        workspaceId: 'w',
      });
      await expectCode(
        external.management.setTrust({
          expectedStoreId: external.expectedStoreId,
          subjectId: 'owner',
          workspaceId: 'w',
          commandId: 'external-trust',
          trusted: false,
          ifRevision: trust.revision,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
        }),
        'permission_authority_external',
      );
      await expectCode(
        external.management.clearGrants({
          expectedStoreId: external.expectedStoreId,
          subjectId: 'owner',
          sessionId: 's',
          commandId: 'external-clear',
          ifRevision: '0',
        }),
        'permission_management_readonly',
      );
    } finally {
      await external.close();
    }
  }
}, 15000);

test('trust CAS after final authorization but before dispatch SQL rejects the exact old proof with zero file I/O', async () => {
  let reached = false,
    release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await fixture(null, true, false, async () => {
    reached = true;
    await gate;
  });
  try {
    const identity = await setManaged(f, 'accept_edits');
    await f.run();
    await until(async () => (reached ? true : null));
    expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
    const trust = await f.management.readTrust({ ...identity, workspaceId: 'w' });
    await f.management.setTrust({
      ...identity,
      workspaceId: 'w',
      commandId: 'revoke-final-gap',
      trusted: false,
      ifRevision: trust.revision,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
    });
    release();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
    const execution = (await f.client.getView('s')).executions.find(
      (item) => item.kind === 'tool',
    )!;
    expect(execution.status).toBe('failed');
    expect(execution.result).toMatchObject({
      content: 'permission_control_changed',
      outcome: 'failed',
      details: { adapterAttempted: false, dispatchCommitted: false },
    });
  } finally {
    release();
    await f.close();
  }
}, 15000);

async function setModeViaHttp(
  f: Awaited<ReturnType<typeof fixture>>,
  mode: PermissionPolicySnapshot['mode'],
  commandId: string,
) {
  const state = await f.management.readMode({
    expectedStoreId: f.expectedStoreId,
    subjectId: 'owner',
    sessionId: 's',
  });
  return f.client.setPermissionMode('s', {
    expectedStoreId: f.expectedStoreId,
    commandId,
    mode,
    makeDefault: false,
    ifRevision: state.revision,
    ifDefaultRevision: state.defaultRevision,
  });
}

test('default and injected hosts apply HTTP tightening before final dispatch in the original Run', async () => {
  for (const injected of ['default', 'policy', 'permissions'] as const) {
    const explicit = injected === 'permissions';
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture(
      injected === 'default' ? null : 'full',
      true,
      explicit,
      async () => {
        entered = true;
        await gate;
      },
      undefined,
      undefined,
      { externalWrite: true, forceConfirmation: true },
    );
    const output = join(f.root, 'output.txt');
    try {
      if (injected === 'default') await setManaged(f, 'full');
      await f.run();
      await until(async () => (entered ? true : null));
      await setModeViaHttp(f, 'auto', 'tighten-root');
      release();
      {
        const card = await f.pending();
        expect(existsSync(output)).toBe(false);
        const original = await f.store.getCommand('work');
        const run = await f.store.getRun(card.runId!);
        expect(run?.originCommandId).toBe(original?.id);
        await f.approve(card);
      }
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(readFileSync(output, 'utf8')).toBe('exact first');
      expect(f.authReviews).toHaveLength(0);
      expect(
        (
          await f.management.readMode({
            expectedStoreId: f.expectedStoreId,
            subjectId: 'owner',
            sessionId: 's',
          })
        ).mode,
      ).toBe('auto');
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' }))
          .interactions,
      ).toHaveLength(0);
      expect(
        (await f.store.listExecutions('s')).filter((item) => item.kind === 'tool'),
      ).toHaveLength(1);
    } finally {
      release();
      await f.close();
    }
  }
}, 15000);

test('changing the root to Full preserves injected hard denial and mandatory human approval', async () => {
  for (const challenge of ['deny', 'approval'] as const) {
    const f = await fixture('auto', true, true, undefined, {
      allowed: false,
      revision: `injected-${challenge}`,
      ...(challenge === 'approval'
        ? { approval: { request: { reason: 'trusted human ceiling' } } }
        : {}),
    });
    try {
      await setModeViaHttp(f, 'full', `full-${challenge}`);
      await f.run();
      if (challenge === 'approval') {
        const card = await f.pending();
        expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
        await f.approve(card);
      }
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      expect(existsSync(join(f.workspace, 'output.txt'))).toBe(challenge === 'approval');
      expect(f.authReviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
}, 15000);

async function expectCode(promise: Promise<unknown>, code: string) {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
}
