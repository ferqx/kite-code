import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type ContextCompressor,
  createRuntime,
  estimateModelContext,
  type RunConfiguration,
} from '@kite-ai/agent';
import type { Extension, OperationRef, Permissions } from '@kite-ai/agent/extensions';
import type { PermissionPolicyOptions } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { type ChildRole, createChildConfiguration } from '../../src/child-configuration';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 7000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= end) throw new Error('child_configuration_deadline');
    await Bun.sleep(5);
  }
}
function provider() {
  const requests: Record<string, unknown>[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      const messages = body.messages as { role: string; content: string }[];
      const parent =
        body.model === 'parent' &&
        messages.some(
          (message) =>
            message.role === 'user' &&
            ['work', 'next', 'New task: work', 'New task: next'].includes(message.content),
        );
      const start = parent
        ? messages.reduce(
            (found, message, index) =>
              message.role === 'user' &&
              ['work', 'next', 'New task: work', 'New task: next'].includes(message.content)
                ? index
                : found,
            -1,
          )
        : -1;
      const toolResults = messages.slice(start + 1).filter((message) => message.role === 'tool');
      const write = body.model === 'writer';
      const call = parent
        ? toolResults.length
          ? null
          : { name: 'fixture.delegate', input: {} }
        : write
          ? toolResults.length
            ? null
            : {
                name: 'write_file',
                input: { path: 'forbidden.txt', content: 'must not write' },
              }
          : body.model === 'background'
            ? toolResults.length
              ? null
              : { name: 'fixture.launch', input: {} }
            : toolResults.some((message) => message.content.includes('base_ref='))
              ? null
              : { name: 'read_file', input: { path: 'input.txt' } };
      const chunk = (delta: unknown, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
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
            : { content: 'actual child finished' },
          null,
        ) +
          chunk({}, call ? 'tool_calls' : 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  return {
    requests,
    baseURL: `http://127.0.0.1:${server.port}/v1`,
    close: () => server.stop(true),
  };
}
async function fixture(
  options: {
    childModel?: string;
    roles?: ChildRole[];
    desktopVisuals?: boolean;
    permissions?: Permissions;
    tools?: string[];
    sharedKey?: boolean;
    extra?: Extension;
    permissionMode?: 'auto' | 'accept_edits' | 'full';
    permissionPolicy?: Pick<PermissionPolicyOptions, 'readPolicy'>;
    compressor?: ContextCompressor;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'kite-service-child-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'input.txt'), 'full private input');
  writeFileSync(join(workspace, 'AGENTS.md'), 'actual old Workspace instruction');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const a = provider(),
    b = provider();
  const userPath = join(profile.profilePath, 'config.jsonc');
  const childModel = options.childModel ?? 'child-old';
  const configuration = {
    providers: {
      parent: { type: 'openai-compatible', baseURL: a.baseURL, models: { parent: {} } },
      child: { type: 'openai-compatible', baseURL: a.baseURL, models: { [childModel]: {} } },
    },
    agent: {
      model: 'parent:parent',
      tools: {
        mode: 'selected',
        include: ['fixture.delegate', ...(options.tools ?? ['files.read']), 'visualize'],
      },
    },
  };
  writeFileSync(userPath, JSON.stringify(configuration));
  const roles: ChildRole[] = options.roles?.map((role) =>
    role.modelId === 'child' ? { ...role, modelId: routeId('child', childModel) } : role,
  ) ?? [
    {
      id: 'worker',
      version: '7',
      modelId: routeId('child', childModel),
      toolIds: options.tools ?? ['files.read'],
    },
  ];
  const permissions =
    options.permissions ??
    (options.permissionPolicy
      ? undefined
      : {
          authorize: async () => ({ allowed: true, revision: 'trusted-fixture' }),
        });
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    profile,
    child: roles,
    desktopVisuals: options.desktopVisuals,
    knownToolIds: ['fixture.delegate', ...(options.extra?.tools?.map((tool) => tool.id) ?? [])],
    permissions,
    permissionPolicy: options.permissionPolicy,
    compressor: options.compressor,
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const refs: OperationRef[] = [];
  let resolutions = 0,
    disposals = 0;
  const delegate: Extension = {
    id: 'fixture',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'fixture.delegate',
        version: '1',
        description: 'Trusted test-only delegation, not a product task Tool',
        inputSchema: { type: 'object', additionalProperties: false },
        async execute(_input, context) {
          const request = {
            kind: 'agent' as const,
            configurationId: 'worker',
            input: { content: 'actual child input' },
          };
          const ref = await context.operations.ensure({
            key: options.sharedKey ? 'stable' : `exact-${context.executionId}`,
            request,
            cancellation: 'detached',
          });
          const same = await context.operations.ensure({
            key: options.sharedKey ? 'stable' : `exact-${context.executionId}`,
            request,
            cancellation: 'detached',
          });
          expect(same).toEqual(ref);
          refs.push(ref);
          return { outcome: 'succeeded', content: JSON.stringify(ref) };
        },
      },
    ],
  };
  // These private test adapters are outside the product capability catalogue.
  // Actual agent carriers, Models and Files retain the Host policy and injected ceiling.
  function withFixtureCapabilities(current: Permissions): Permissions {
    return {
      ...(current.toolDispatchOrder ? { toolDispatchOrder: current.toolDispatchOrder } : {}),
      authorize: (request) => {
        const ownTool =
          request.kind === 'tool' &&
          ((request.definitionId === 'fixture.delegate' && request.definitionVersion === '1') ||
            options.extra?.tools?.some(
              (tool) =>
                tool.id === request.definitionId && tool.version === request.definitionVersion,
            ));
        const ownJob =
          request.kind === 'job' &&
          options.extra?.jobs?.some(
            (job) => job.id === request.definitionId && job.version === request.definitionVersion,
          );
        return ownTool || ownJob
          ? (permissions?.authorize(request) ??
              Promise.resolve({ allowed: true, revision: 'trusted-test-only-adapter' }))
          : current.authorize(request);
      },
    };
  }
  // A Step can refresh its permissions after the initial Run binding. Keep
  // the same test-only adapters on both surfaces and delegate real tools.
  function withFixtureBinding(binding: RunConfiguration): RunConfiguration {
    const readStep = binding.readStepCapabilities;
    return {
      ...binding,
      permissions: withFixtureCapabilities(binding.permissions!),
      ...(readStep
        ? {
            async readStepCapabilities(input) {
              const step = await readStep(input);
              return step.permissions
                ? { ...step, permissions: withFixtureCapabilities(step.permissions) }
                : step;
            },
          }
        : {}),
    };
  }
  const runtime = createRuntime({
    ...host,
    store,
    modelConcurrency: 1,
    permissions: host.permissions!,
    resolveRunConfiguration: async (
      input: Parameters<NonNullable<typeof host.resolveRunConfiguration>>[0],
    ) => {
      const binding = await host.resolveRunConfiguration!(input);
      return withFixtureBinding(binding);
    },
    extensions: [...host.extensions!, delegate, ...(options.extra ? [options.extra] : [])],
    resolveChildRunConfiguration: async (input) => {
      resolutions++;
      const result = await host.resolveChildRunConfiguration!(input);
      return {
        ...withFixtureBinding(result),
        dispose: async () => {
          disposals++;
          await result.dispose?.();
        },
      };
    },
  });
  host.permissionManagement?.(runtime);
  const base = { expectedStoreId, sessionId: 's', subjectId: 'user' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'private',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({ ...base, commandId: 'create', workspaceId: 'w', title: 'parent' });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    ...base,
    workspaceId: 'w',
    mode: options.permissionMode ?? 'full',
    trusted: true,
  });
  return {
    runtime,
    store,
    profile,
    host,
    delegate,
    permissions: host.permissions!,
    refs,
    a,
    b,
    workspace,
    userPath,

    configuration,
    base,
    get resolutions() {
      return resolutions;
    },
    get disposals() {
      return disposals;
    },
    submit: (commandId = 'work') =>
      runtime.submitCommand({
        ...base,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('parent', 'parent'),
          content: `New task: ${commandId}`,
        },
      }),
    async child() {
      return until(async () =>
        (await store.listExecutions('s')).find((row) => row.childSessionId !== null),
      );
    },
    async childDone(executionId: string) {
      return until(async () => {
        const row = await store.getExecution(executionId);
        return row && ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(row.status)
          ? row
          : undefined;
      });
    },
    async close() {
      await runtime.close();
      a.close();
      b.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('finite trusted roles are inert, closed and captured; no unresolved template can make a Provider request', () => {
  const role = { id: 'worker', version: '1', modelId: 'child', toolIds: ['files.read'] };
  const configured = createChildConfiguration({
    roles: [role],
    resolve: async () => {
      throw new Error('not called');
    },
  });
  role.modelId = 'changed';
  expect(configured.childConfigurations![0]!.modelId).toBe('child');
  expect(() =>
    configured.childConfigurations![0]!.model.stream({} as never, {
      signal: new AbortController().signal,
    }),
  ).toThrow('child_configuration_unresolved');
  expect(() =>
    createChildConfiguration({
      roles: [{ ...role, permissions: 'full' } as never],
      resolve: async () => {
        throw new Error();
      },
    }),
  ).toThrow('invalid_child_configuration');
});

test('one Model slot uses fresh SDK child binding and Workspace sources; a detached active child keeps its old route and Files lease across configuration changes', async () => {
  const entered = gate(),
    release = gate();
  let waited = false;
  const f = await fixture({
    permissions: {
      async authorize(request) {
        if (
          !waited &&
          request.kind === 'tool' &&
          request.definitionId === 'files.read' &&
          request.sessionId !== 's'
        ) {
          waited = true;
          entered.resolve();
          await release.promise;
        }
        return { allowed: true, revision: 'trusted-live-policy' };
      },
    },
  });
  try {
    await f.submit();
    await until(async () => (waited ? true : undefined));
    expect((await f.runtime.waitForCommand('work', { timeoutMs: 7000 })).status).toBe('applied');
    const first = await f.child();
    expect(first.definitionVersion).toBe('7');
    expect(f.disposals).toBe(0);
    writeFileSync(
      f.userPath,
      JSON.stringify({
        ...f.configuration,
        providers: {
          ...f.configuration.providers,
          child: { ...f.configuration.providers.child, baseURL: f.b.baseURL },
        },
      }),
    );
    writeFileSync(join(f.workspace, 'AGENTS.md'), 'actual new Workspace instruction');
    release.resolve();
    expect((await f.childDone(first.id)).status).toBe('succeeded');
    expect(f.a.requests.filter((request) => request.model === 'child-old').length).toBeGreaterThan(
      1,
    );
    const originalRequests = f.a.requests.filter((request) => request.model === 'child-old');
    for (const request of originalRequests) {
      expect(JSON.stringify(request.messages)).toContain('actual old Workspace instruction');
      expect(JSON.stringify(request.messages)).not.toContain('actual new Workspace instruction');
    }
    expect(f.b.requests).toHaveLength(0);
    expect(readFileSync(join(f.workspace, 'input.txt'), 'utf8')).toBe('full private input');
    await until(async () => (f.disposals === 1 ? true : undefined));
    await f.submit('next');
    await f.runtime.waitForCommand('next', { timeoutMs: 7000 });
    const second = await until(async () =>
      (await f.store.listExecutions('s')).find(
        (row) => row.childSessionId !== null && row.id !== first.id,
      ),
    );
    expect((await f.childDone(second.id)).status).toBe('succeeded');
    expect(f.b.requests.every((request) => request.model === 'child-old')).toBe(true);
    expect(f.b.requests.length).toBeGreaterThan(0);
    for (const request of f.b.requests) {
      expect(JSON.stringify(request.messages)).toContain('actual new Workspace instruction');
      expect(JSON.stringify(request.messages)).not.toContain('actual old Workspace instruction');
    }
    expect(f.resolutions).toBe(2);
    expect(
      JSON.stringify((await f.store.getView(first.childSessionId!)).runs[0]!.configuration),
    ).toContain(f.a.baseURL);
    expect(
      JSON.stringify((await f.store.getView(second.childSessionId!)).runs[0]!.configuration),
    ).toContain(f.b.baseURL);
    expect(
      (await f.store.listExecutions(first.childSessionId!)).filter(
        (row) => row.definitionId === 'files.read' && row.status === 'succeeded',
      ),
    ).toHaveLength(1);
  } finally {
    release.resolve();
    await f.close();
  }
}, 20000);

test('desktop visualization stays on the parent when delegated roles inherit tools or omit a tool list', async () => {
  for (const toolPolicy of ['parent', undefined] as const) {
    const f = await fixture({
      desktopVisuals: true,
      roles: [{ id: 'worker', version: '7', modelId: 'child', toolPolicy }],
    });
    try {
      await f.submit();
      const child = await f.child();
      expect((await f.childDone(child.id)).status).toBe('succeeded');
      const names = (model: string) =>
        f.a.requests
          .filter((r) => r.model === model)
          .flatMap((r) =>
            (r.tools as { function: { name: string } }[]).map((t) => t.function.name),
          );
      expect(names('parent')).toContain('visualize');
      expect(names('child-old')).toContain('read_file');
      expect(names('child-old')).not.toContain('visualize');
    } finally {
      await f.close();
    }
  }
}, 30000);

test('each child Loop budgets its own actual tools and forecasts from unchanged saved model input', async () => {
  const observations: {
    sessionId: string;
    runSessionId: string;
    tools: string[];
    tokens: number;
  }[] = [];
  const f = await fixture({
    compressor: {
      id: 'fixture.child-budget',
      version: '1',
      shouldCompress: async (input) => {
        observations.push({
          sessionId: input.session.id,
          runSessionId: input.run.sessionId,
          tools: (input.tools ?? []).map((tool) => tool.id),
          tokens: estimateModelContext({ messages: input.messages, tools: input.tools ?? [] })
            .estimate.totalInputTokens,
        });
        return false;
      },
      prepare: async () => {
        throw Error('no compression requested');
      },
    },
  });
  try {
    await f.submit();
    const child = await f.child();
    expect((await f.childDone(child.id)).status).toBe('succeeded');
    const childObservations = observations.filter(
      (item) => item.sessionId === child.childSessionId,
    );
    expect(childObservations.length).toBeGreaterThanOrEqual(2);
    expect(
      childObservations.every(
        (item) =>
          item.runSessionId === item.sessionId &&
          item.tokens > 0 &&
          item.tools.includes('read_file'),
      ),
    ).toBe(true);
    const executions = await f.store.listExecutions(child.childSessionId!);
    let latest: (typeof executions)[number] | undefined;
    for (const execution of executions.filter((execution) => execution.kind === 'model')) {
      const snapshot = await f.runtime.readModelInput({
        expectedStoreId: f.base.expectedStoreId,
        sessionId: child.childSessionId!,
        subjectId: 'user',
        executionId: execution.id,
      });
      if (snapshot.request.messages.some((message) => message.role === 'tool')) latest = execution;
    }
    expect(latest).toBeDefined();
    const before = f.a.requests.length;
    const estimate = await f.runtime.readContextEstimate({
      expectedStoreId: f.base.expectedStoreId,
      sessionId: child.childSessionId!,
      subjectId: 'user',
      executionId: latest!.id,
    });
    expect(estimate.sessionId).toBe(child.childSessionId!);
    expect(estimate.totalInputTokens).toBeGreaterThan(0);
    expect(f.a.requests.length).toBe(before);
  } finally {
    await f.close();
  }
}, 20000);

test('parent policy denies a child write despite fresh child registration and leaves the original file scope unchanged', async () => {
  const f = await fixture({
    childModel: 'writer',
    tools: ['files.write'],
    permissions: {
      async authorize(request) {
        return { allowed: request.definitionId !== 'files.write', revision: 'deny-write' };
      },
    },
  });
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 7000 });
    const child = await f.child();
    await f.childDone(child.id);
    expect(existsSync(join(f.workspace, 'forbidden.txt'))).toBe(false);
    const write = (await f.store.listExecutions(child.childSessionId!)).find(
      (row) => row.definitionId === 'files.write',
    )!;
    expect(write).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false },
      result: {
        outcome: 'failed',
        details: {
          code: 'permission_denied',
          reason: 'parent_child_permission_denied',
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      },
    });
    const content = (write.result as { content: string }).content;
    expect(content).toContain('Permission denied; this tool was not executed.');
    expect(content).toContain('Do not repeat');
  } finally {
    await f.close();
  }
}, 15000);

test('missing selected model and unknown/disabled child Tools fail before a child carrier or child Provider; original command retries remain unchanged', async () => {
  for (const variant of ['model', 'role', 'tool', 'disabled'] as const) {
    const f = await fixture({
      roles: [
        {
          id: variant === 'role' ? 'other' : 'worker',
          version: '1',
          modelId: variant === 'model' ? 'missing' : 'child',
          toolIds: variant === 'tool' ? ['absent.tool'] : ['files.read'],
        },
      ],
    });
    try {
      if (variant === 'disabled') {
        f.configuration.agent.tools.include = ['fixture.delegate'];
        writeFileSync(f.userPath, JSON.stringify(f.configuration));
      }
      await f.submit();
      const original = await f.runtime.waitForCommand('work', { timeoutMs: 7000 });
      expect(
        (await f.store.listExecutions('s')).filter((row) => row.childSessionId !== null),
      ).toHaveLength(0);
      expect(f.a.requests.filter((request) => request.model !== 'parent')).toHaveLength(0);
      const before = f.a.requests.length;
      expect(await f.submit()).toEqual(original);
      expect(f.a.requests).toHaveLength(before);
      expect(f.resolutions).toBe(variant === 'role' ? 0 : 1);
    } finally {
      await f.close();
    }
  }
}, 15000);

test('a cold original operation key returns its saved child reference without reading broken configuration or restarting the Provider', async () => {
  const f = await fixture({ sharedKey: true });
  let cold: ReturnType<typeof createRuntime> | undefined;
  try {
    await f.submit();
    const oldCommand = await f.runtime.waitForCommand('work', { timeoutMs: 7000 });
    const child = await f.child();
    await f.childDone(child.id);
    const original = f.refs[0]!;
    const calls = f.a.requests.length;
    await f.runtime.close();
    writeFileSync(f.userPath, '{ invalid:');
    const store = await openSqliteStore({
      dataRoot: f.profile.dataRoot,
      profile: f.profile.profile,
    });
    let resolutions = 0;
    cold = createRuntime({
      ...f.host,
      store,
      permissions: f.permissions,
      extensions: [...f.host.extensions!, f.delegate],
      resolveChildRunConfiguration: async () => {
        resolutions++;
        throw new Error('must_not_resolve_original');
      },
    });
    expect(
      await cold.submitCommand({
        ...f.base,
        commandId: 'work',
        request: {
          kind: 'run.start',
          modelId: routeId('parent', 'parent'),
          content: 'New task: work',
        },
      }),
    ).toEqual(oldCommand);
    expect(
      await store.getOperation({
        sessionId: 's',
        extensionId: 'fixture',
        key: 'stable',
        subjectId: 'user',
        originStoreId: f.base.expectedStoreId,
      }),
    ).toEqual(original);
    expect(resolutions).toBe(0);
    expect(f.a.requests).toHaveLength(calls);
    expect(
      (await store.listExecutions('s')).filter((row) => row.childSessionId !== null),
    ).toHaveLength(1);
  } finally {
    await cold?.close();
    await f.close();
  }
}, 15000);

test('a detached child Job retains the fresh Workspace binding after both Runs finish, and releases it only after actual terminal supervision', async () => {
  const terminal = gate();
  let job: OperationRef | undefined,
    ledger = '';
  const extra: Extension = {
    id: 'fixture.background',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'fixture.launch',
        version: '1',
        description: 'Test-only ordinary Job launch',
        inputSchema: { type: 'object' },
        async execute(_input, context) {
          job = await context.operations.ensure({
            key: 'background',
            cancellation: 'detached',
            request: {
              kind: 'job',
              definitionId: 'fixture.job',
              definitionVersion: '1',
              input: {},
            },
          });
          return { outcome: 'succeeded', content: JSON.stringify(job) };
        },
      },
    ],
    jobs: [
      {
        id: 'fixture.job',
        version: '1',
        description: 'Controlled physical ledger Job',
        inputSchema: { type: 'object' },
        async start(_input, context) {
          writeFileSync(ledger, context.executionId);
          return { reference: { executionId: context.executionId } };
        },
        async *observe() {
          await terminal.promise;
          writeFileSync(`${ledger}.ended`, 'actual terminal');
          yield {
            type: 'terminal',
            supervision: 'ended',
            result: { outcome: 'succeeded', content: 'physical ledger complete' },
          };
        },
        async cancel() {
          terminal.resolve();
          return { status: 'stopped' };
        },
        async dispose() {},
      },
    ],
  };
  const f = await fixture({
    childModel: 'background',
    tools: ['files.read', 'fixture.launch'],
    extra,
  });
  ledger = join(f.workspace, 'background.ledger');
  try {
    await f.submit();
    await f.runtime.waitForCommand('work', { timeoutMs: 7000 });
    const child = await f.child();
    await f.childDone(child.id);
    await until(async () => (existsSync(ledger) && job ? true : undefined));
    expect((await f.store.getView(child.childSessionId!)).runs[0]!.status).toBe('completed');
    expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
    expect((await f.store.getExecution(job!.executionId!))!.status).toBe('running');
    expect(f.disposals).toBe(0);
    const requests = f.a.requests.length;
    terminal.resolve();
    expect((await f.childDone(job!.executionId!)).status).toBe('succeeded');
    await until(async () => (f.disposals === 1 ? true : undefined));
    expect(readFileSync(`${ledger}.ended`, 'utf8')).toBe('actual terminal');
    expect(f.a.requests).toHaveLength(requests);
  } finally {
    terminal.resolve();
    await f.close();
  }
}, 15000);

test('trusted role carrier is an independent exact unknown-effect Job: Ask approves it once, while Model-only and untrusted policy cannot start the child Provider', async () => {
  for (const mode of ['allow', 'only-model', 'untrusted'] as const) {
    const f = await fixture({
      permissionMode: 'accept_edits',
      permissionPolicy: {
        readPolicy: () => ({
          mode: 'accept_edits',
          workspaceTrust: mode !== 'untrusted',
          revision: 'trusted-role-policy',
          allowed: [
            { kind: 'model', definitionId: routeId('parent', 'parent'), definitionVersion: '1' },
            { kind: 'model', definitionId: routeId('child', 'child-old'), definitionVersion: '1' },
            ...(mode === 'only-model'
              ? []
              : [
                  { kind: 'job' as const, definitionId: 'agent/worker', definitionVersion: '7' },
                  { kind: 'tool' as const, definitionId: 'files.read', definitionVersion: '5' },
                ]),
          ],
        }),
      },
    });
    try {
      await f.submit();
      if (mode === 'allow') {
        const card = await until(async () =>
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
              state: 'pending',
            })
          ).interactions.find((row) => row.definitionId === 'agent/worker'),
        );
        expect(card.definitionVersion).toBe('7');
        expect(card.request).toMatchObject({
          definitionId: 'agent/worker',
          definitionVersion: '7',
          input: { content: 'actual child input' },
          policy: {
            kind: 'parent_child_permission_intersection',
            policies: ['parent', 'child'].map((scope) => ({
              scope,
              request: { effects: ['unknown'], mode: 'accept_edits', reason: 'approval_required' },
            })),
          },
        });
        expect(f.a.requests.filter((request) => request.model !== 'parent')).toHaveLength(0);
        await f.runtime.answerInteraction({
          ...f.base,
          presentationSessionId: 's',
          commandId: 'approve-carrier',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
      await f.runtime.waitForCommand('work', { timeoutMs: 7000 });
      const child = await f.child();
      const terminal = await f.childDone(child.id);
      expect(terminal.status).toBe(mode === 'allow' ? 'succeeded' : 'failed');
      expect(f.a.requests.filter((request) => request.model !== 'parent').length > 0).toBe(
        mode === 'allow',
      );
      if (mode !== 'allow')
        expect(
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
              state: 'pending',
            })
          ).interactions,
        ).toHaveLength(0);
    } finally {
      await f.close();
    }
  }
}, 20000);

test('an omitted role modelId inherits the actual parent identity rather than the changed JSONC default', async () => {
  const release = gate();
  let waiting = false;
  const f = await fixture({
    roles: [{ id: 'worker', version: '5', toolIds: ['files.read'] }],
    permissions: {
      async authorize(request) {
        if (!waiting && request.kind === 'tool' && request.definitionId === 'fixture.delegate') {
          waiting = true;
          await release.promise;
        }
        return { allowed: true, revision: 'trusted-parent-identity' };
      },
    },
  });
  try {
    await f.submit();
    await until(async () => (waiting ? true : undefined));
    writeFileSync(
      f.userPath,
      JSON.stringify({
        ...f.configuration,
        agent: { ...f.configuration.agent, model: 'unrelated:wrong' },
        providers: {
          ...f.configuration.providers,
          unrelated: { type: 'openai-compatible', baseURL: f.b.baseURL, models: { wrong: {} } },
        },
      }),
    );
    release.resolve();
    await f.runtime.waitForCommand('work', { timeoutMs: 7000 });
    const child = await f.child();
    expect((await f.childDone(child.id)).status).toBe('succeeded');
    expect((await f.store.getView(child.childSessionId!)).runs[0]!.configuration).toMatchObject({
      modelId: routeId('parent', 'parent'),
      snapshot: { roleModelId: null },
    });
    expect(f.b.requests).toHaveLength(0);
    expect(
      f.a.requests.some((request) =>
        (request.messages as { content: string }[]).some(
          (message) =>
            typeof message.content === 'string' && message.content.includes('actual child input'),
        ),
      ),
    ).toBe(true);
  } finally {
    release.resolve();
    await f.close();
  }
}, 15000);

test('default resolved Skill selection retains more than 256 identities while explicit requested bound stays closed', async () => {
  const { readSkillSelection } = await import('../../src/child-configuration');
  const ids = Array.from({ length: 301 }, (_, i) => `skill-${i}`);
  expect(
    readSkillSelection({ snapshot: { skillSelection: { requested: null, resolvedIds: ids } } })
      .resolvedIds,
  ).toEqual(ids);
  expect(() =>
    readSkillSelection({ snapshot: { skillSelection: { requested: ids, resolvedIds: ids } } }),
  ).toThrow();
  expect(() =>
    readSkillSelection({
      snapshot: { skillSelection: { requested: null, resolvedIds: [...ids, ids[0]!] } },
    }),
  ).toThrow();
});
