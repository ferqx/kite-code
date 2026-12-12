import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { type AgentRuntime, createRuntime } from '../../../src';
import { inheritHostRevocation } from '../../../src/execution/host-control';
import type { AuthorizationRequest, Extension, Json } from '../../../src/extensions';
import { createTaskExtension } from '../../../src/extensions/task';
import {
  builtinCapability,
  type CapabilityDescription,
  createPermissionPolicy,
} from '../../../src/permissions';
import { openSqliteStore } from '../../../src/sqlite';
import { AgentError } from '../../../src/storage/types';
import {
  browserPageReference,
  createBrowserController,
  createBrowserExecution,
  createBrowserExtension,
  createBrowserHumanCoordinator,
  type NativeBrowserTransport,
} from '../../../src/tools/browser';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export async function until(read: () => boolean | Promise<boolean>) {
  const end = Date.now() + 5000;
  while (!(await read())) {
    if (Date.now() > end) throw Error('async_browser_fixture_timeout');
    await Bun.sleep(5);
  }
}
export async function fixture(
  ended = false,
  proactive = false,
  notificationFailure?: 'known' | 'unknown',
  nested = false,
  auto?: {
    rejectContinuation?: boolean;
    afterContinue?: 'close' | 'navigate';
    deny?: string;
    invalidTarget?: boolean;
    runBoundChecker?: boolean;
    waitForEvents?: 'snapshot' | 'pending';
    finishWhileReviewing?: boolean;
  },
  finalWhilePending = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'kite-human-async-'));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' }),
    storeId = (await store.getMetadata()).storeId;
  let finishOwner!: (value: { confirmed: boolean }) => void;
  const completion = new Promise<{ confirmed: boolean }>((resolve) => {
    finishOwner = resolve;
  });
  let resumes = 0,
    handoffs = 0,
    independent = false,
    releaseWork!: () => void;
  let beforeResume: (() => Promise<void>) | undefined;
  let failHandoff = false,
    wrongSelection = false;
  const work = new Promise<void>((resolve) => {
    releaseWork = resolve;
  });
  const transport: NativeBrowserTransport = {
    ready: Promise.resolve(),
    completion,
    async request() {
      return { success: true, data: {} };
    },
    async capture() {
      return {
        frame: { mimeType: 'image/jpeg', data: 'small', width: 800, height: 600 },
        annotations: [],
      };
    },
    async close() {
      finishOwner({ confirmed: true });
      return { confirmed: true };
    },
    async dispose() {},
    async handoff() {
      handoffs++;
      if (failHandoff) throw Error('fixture_return_ack_unknown');
    },
    async resume() {
      resumes++;
      await beforeResume?.();
    },
  };
  const controller = createBrowserController({
    createTransport: () => transport,
    captureIntervalMs: 60000,
  });
  let runtime!: AgentRuntime;
  let beforeWorkRead: (() => Promise<void>) | undefined;
  let beforeResponseRead: ((stage: string) => Promise<void>) | undefined;
  let beforeResponseWrite: ((value: Json) => Promise<void>) | undefined;
  let notifications = 0,
    terminalWaits = 0;
  let beforeInclude: (() => Promise<void>) | undefined;
  let nestedSourceDamage: 'parent' | 'cancelled' | 'work' | undefined;
  const human = createBrowserHumanCoordinator({
    controller,
    runtime: () =>
      new Proxy(runtime, {
        get(target, property) {
          if (property === 'readWorkEligibility')
            return async (input: Parameters<AgentRuntime['readWorkEligibility']>[0]) => {
              const result = await target.readWorkEligibility(input);
              await beforeWorkRead?.();
              await beforeResponseRead?.('readWorkEligibility');
              return result;
            };
          if (property === 'includeResult' && !notificationFailure)
            return async (input: Parameters<AgentRuntime['includeResult']>[0]) => {
              await beforeInclude?.();
              return target.includeResult(input);
            };
          if (property === 'includeResult' && notificationFailure)
            return async () => {
              notifications++;
              if (notificationFailure === 'known') throw new AgentError('input_target_stopped');
              throw Error('fixture_notification_response_lost');
            };
          const value = Reflect.get(target, property);
          if (['getExecution', 'getCommand', 'getRun', 'getSession'].includes(String(property)))
            return async (...args: unknown[]) => {
              const result = await Reflect.apply(value, target, args);
              await beforeResponseRead?.(String(property));
              if (property === 'getSession' && result && wrongSelection)
                return { ...result, contextSelectionId: 'foreign-selection' };
              if (
                property === 'getExecution' &&
                result &&
                typeof result === 'object' &&
                'definitionId' in result &&
                result.definitionId === 'browser.execute' &&
                nestedSourceDamage
              ) {
                if (nestedSourceDamage === 'parent')
                  return { ...result, definitionId: 'arbitrary.tool' };
                if (nestedSourceDamage === 'cancelled')
                  return { ...result, cancelRequestedAt: Date.now() };
                return { ...result, rootWorkCommandId: 'foreign-work' };
              }
              return result;
            };
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
  });
  // Preserve the builtin-only registration when instrumenting this controlled definition.
  const response = { ...human.response };
  const executeResponse = response.execute;
  response.execute = (input, context) =>
    executeResponse(input, {
      ...context,
      records: {
        ...context.records,
        async get(key) {
          const result = await context.records.get(key);
          await beforeResponseRead?.('records.get');
          return result;
        },
        async write(input) {
          await beforeResponseWrite?.(input.value);
          const result = await context.records.write(input);
          await beforeResponseRead?.('records.write');
          return result;
        },
      },
    });
  const instrumentedResponse = Object.freeze(response);
  inheritHostRevocation(human.response, instrumentedResponse);
  const originalExtension = createBrowserExtension({
    controller,
    human: { ...human, response: instrumentedResponse },
  });
  let environments = 0;
  const code = createBrowserExecution({
    controller,
    createExecutor() {
      environments++;
      let page: Json;
      return {
        async execute({ code: script, call }) {
          if (script === 'open') page = await call('open', { url: 'https://example.test/' });
          else if (script === 'human')
            await call('requestHuman', {
              page: page!,
              args: ['Review this controlled form, then explicitly continue and notify.'],
            });
          else if (script === 'close' || script === 'navigate') {
            const available = (await call('pages', {})) as { id: string }[];
            page = available[0]!.id;
            await call(script, {
              page,
              args: script === 'navigate' ? ['https://example.test/next'] : [],
            });
          } else {
            const available = (await call('pages', {})) as { id: string }[];
            page = available[0]!.id;
            await call('snapshot', { page, args: [] });
          }
          return { value: page!, output: '' };
        },
        async close() {
          return { confirmed: true };
        },
      };
    },
  });
  const extension = nested
    ? {
        ...originalExtension,
        // This fixture drives the code executor and the original handoff protocol.
        // Structured actions share their model names with the original page tools.
        tools: [...originalExtension.tools!, ...code.tools].map((tool) =>
          tool.model && tool.id.startsWith('browser.structured.')
            ? { ...tool, model: { ...tool.model, hidden: true } }
            : tool,
        ),
        jobs: [...originalExtension.jobs!, ...code.jobs],
        records: [
          ...originalExtension.records!,
          {
            contentType: 'application/vnd.kite.browser-code+json',
            contentVersion: 1,
            schema: { type: 'object' },
          },
        ],
      }
    : originalExtension;
  const independentExtension: Extension = {
    id: 'fixture',
    version: '1',
    apiMajor: 1,
    actions: [
      {
        id: 'fixture.ordinary',
        version: '1',
        description: 'ordinary queued no-op',
        inputSchema: { type: 'object' },
        async prepare(input) {
          return input;
        },
        async execute() {
          return { outcome: 'succeeded', content: 'ordinary' };
        },
      },
      {
        id: 'fixture.control_probe',
        version: '1',
        runControl: true,
        description: 'negative new-work boundary probe',
        inputSchema: { type: 'object' },
        async prepare(input) {
          return input;
        },
        async execute(_input, context) {
          const codes: string[] = [];
          try {
            await context.operations.ensure({
              key: 'forbidden',
              request: {
                kind: 'job',
                definitionId: 'browser.human_wait',
                definitionVersion: '1',
                input: { requestId: 'forbidden' },
              },
            });
          } catch (error) {
            codes.push((error as { code: string }).code);
          }
          try {
            await context.requestInput?.({ schema: { const: true } });
          } catch (error) {
            codes.push((error as { code: string }).code);
          }
          return { outcome: 'succeeded', content: JSON.stringify(codes) };
        },
      },
    ],
    tools: [
      {
        id: 'fixture.independent',
        version: '1',
        model: { name: 'independent_work' },
        description: 'Controlled unrelated local work',
        inputSchema: { type: 'object', additionalProperties: false },
        async execute(_input, context) {
          independent = true;
          const abort = () => releaseWork();
          context.signal.addEventListener('abort', abort, { once: true });
          try {
            await work;
            context.signal.throwIfAborted();
            return { outcome: 'succeeded', content: 'independent work done' };
          } finally {
            context.signal.removeEventListener('abort', abort);
          }
        },
      },
    ],
  };
  const taskExtension = createTaskExtension({
    roles: [{ id: 'unused', configurationId: 'unused', description: 'Unused controlled role' }],
  });
  // An existing mailbox event can resolve even a long wait immediately. Hold the
  // dispatch itself until the control action under test completes or cancels it.
  const pendingTask: Extension = {
    ...taskExtension,
    tools: taskExtension.tools!.map((tool) =>
      tool.id === 'task.events'
        ? {
            ...tool,
            async execute(input, context) {
              context.signal.throwIfAborted();
              context.signal.addEventListener('abort', releaseWork, { once: true });
              try {
                await work;
                context.signal.throwIfAborted();
                return tool.execute(input, context);
              } finally {
                context.signal.removeEventListener('abort', releaseWork);
              }
            },
          }
        : tool,
    ),
  };
  const extensions = [
    extension,
    independentExtension,
    ...(auto?.waitForEvents
      ? [auto.waitForEvents === 'pending' ? pendingTask : taskExtension]
      : []),
  ];
  const requests: ModelRequest[] = [];
  let beforeModel: ((signal: AbortSignal) => Promise<void>) | undefined;
  let sourceDamage: 'job' | 'store' | 'parent' | 'selection' | undefined;
  let workspaceTrust = true;
  const model = {
    async *stream(request: ModelRequest, options: { signal: AbortSignal }) {
      requests.push(structuredClone(request));
      await beforeModel?.(options.signal);
      options.signal.throwIfAborted();
      const turn = requests.length;
      let name = '',
        args: Json = {};
      if (turn === 1) {
        name = 'browser_open';
        args = { url: 'https://example.test/' };
        if (nested) {
          name = 'browser_execute';
          args = { code: 'open', description: '打开测试页面' };
        }
      }
      if (turn === 2 && !proactive) {
        await until(() => {
          options.signal.throwIfAborted();
          return controller.view('s')?.state === 'agent';
        });
        const view = controller.view('s')!;
        name = 'browser_request_human';
        args = {
          page_ref: browserPageReference(
            {
              storeId,
              sessionId: 's',
              runId: (await store.getExecution(request.requestId))!.runId!,
            },
            {
              browserId: view.browserId,
              generation: auto?.invalidTarget ? 'foreign-generation' : view.generation,
            },
          ),
          reason: 'Review this controlled form, then explicitly continue and notify.',
        };
        if (nested) {
          name = 'browser_execute';
          args = { code: 'human', description: '交还测试控制' };
        }
      }
      if (
        (turn === 3 && !ended && !proactive && !finalWhilePending) ||
        (turn === 2 && proactive) ||
        (ended && turn === 4)
      ) {
        name = auto?.waitForEvents ? 'wait_agent' : 'independent_work';
        if (auto?.waitForEvents)
          args = { timeout_ms: auto.waitForEvents === 'snapshot' ? 0 : 5000 };
      }
      if ((turn === 4 && !ended && !proactive) || (turn === 3 && proactive)) {
        const view = controller.view('s')!;
        name = 'browser_snapshot';
        args = {
          page_ref: browserPageReference(
            {
              storeId,
              sessionId: 's',
              runId: (await store.getExecution(request.requestId))!.runId!,
            },
            view,
          ),
        };
        if (nested) {
          name = 'browser_execute';
          args = { code: auto?.afterContinue ?? 'observe', description: '读取当前页面' };
        } else if (auto?.afterContinue) {
          name = `browser_${auto.afterContinue}`;
          if (auto.afterContinue === 'navigate')
            Object.assign(args, { url: 'https://example.test/next' });
        }
      }
      if (turn === 3 && auto?.finishWhileReviewing) {
        independent = true;
        await work;
        options.signal.throwIfAborted();
        name = '';
      }
      const events: ModelEvent[] = name
        ? [
            { type: 'tool_call', id: `call-${turn}`, name, arguments: JSON.stringify(args) },
            { ...finish, reason: 'tool_calls' },
          ]
        : [{ type: 'text_delta', text: 'ASYNC_FINISHED' }, finish];
      yield* createFixedModel([events]).stream(request, options);
    },
  };
  const reviewResult = (decision: 'approve_once' | 'reject') => [
    {
      type: 'text_delta' as const,
      text: JSON.stringify({ decision, reason: 'Exact current fixture request' }),
    },
    finish,
  ];
  let beforeAuthorization: ((request: AuthorizationRequest) => Promise<void>) | undefined;
  let bindingDisposals = 0;
  const checker = createFixedModel([
    reviewResult(auto?.rejectContinuation ? 'reject' : 'approve_once'),
    reviewResult(auto?.rejectContinuation ? 'reject' : 'approve_once'),
    reviewResult(auto?.rejectContinuation ? 'reject' : 'approve_once'),
    reviewResult('approve_once'),
  ]);
  const reviewer = {
    async *stream(request: ModelRequest, options: { signal: AbortSignal }) {
      yield* checker.stream(request, options);
    },
  };
  const descriptions = extensions.flatMap((entry) => [
    ...(entry.tools ?? []).map((tool) => ({
      kind: 'tool' as const,
      definitionId: tool.id,
      definitionVersion: tool.version,
      ...builtinCapability(entry.id, tool.id, 'tool', '', tool.version),
      revision: 'actual-fixture-tool',
      hardAllowed: auto?.deny !== tool.id,
    })),
    ...(entry.jobs ?? []).map((job) => ({
      kind: 'job' as const,
      definitionId: job.id,
      definitionVersion: job.version,
      ...builtinCapability(entry.id, job.id, 'job', '', job.version),
      revision: 'actual-fixture-job',
      hardAllowed: auto?.deny !== job.id,
    })),
    ...(entry.actions ?? []).map((action) => ({
      kind: 'job' as const,
      definitionId: `${entry.id}/${action.id}`,
      definitionVersion: action.version,
      ...builtinCapability(entry.id, action.id, 'action', '', action.version),
      revision: 'actual-fixture-action',
      hardAllowed: auto?.deny !== action.id,
    })),
  ]);
  runtime = createRuntime({
    store: new Proxy(store, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property === 'getExecution')
          return async (id: string) => {
            const row = await target.getExecution(id);
            if (row?.definitionId === 'browser.session') {
              if (sourceDamage === 'job') return { ...row, id: 'replacement-job' };
              if (sourceDamage === 'store') return { ...row, originStoreId: 'foreign-store' };
              if (sourceDamage === 'parent') return { ...row, parentExecutionId: 'foreign-open' };
            }
            return row;
          };
        if (property === 'getSession')
          return async (id: string) => {
            const row = await target.getSession(id);
            return row && sourceDamage === 'selection'
              ? { ...row, contextSelectionId: 'foreign-selection' }
              : row;
          };
        if (property === 'setRunResultWait')
          return async (input: Parameters<typeof store.setRunResultWait>[0]) => {
            const result = await target.setRunResultWait(input);
            if (
              input.executionIds.length &&
              (await target.getExecution(input.executionIds[0]!))?.status === 'succeeded'
            )
              terminalWaits++;
            return result;
          };
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
    model,
    modelId: 'fixed',
    extensions,
    ...(auto
      ? auto.runBoundChecker
        ? {
            async resolveRunConfiguration() {
              return {
                model,
                modelId: 'fixed',
                snapshot: {},
                async dispose() {
                  bindingDisposals++;
                },
                authorizationCheck: {
                  id: 'human-policy-check',
                  version: '1',
                  modelId: 'fixed',
                  model: reviewer,
                },
              };
            },
          }
        : {
            authorizationCheck: {
              id: 'human-policy-check',
              version: '1',
              modelId: 'fixed',
              model: reviewer,
            },
          }
      : {}),
    permissions: auto
      ? createPermissionPolicy({
          readPolicy: () => ({
            mode: 'auto',
            workspaceTrust,
            revision: 'current-human-policy',
            allowed: [
              { kind: 'model', definitionId: 'fixed', definitionVersion: '1' },
              ...descriptions,
            ],
          }),
          describeCapability: async (request) => {
            const description: CapabilityDescription | null =
              request.kind === 'model'
                ? {
                    kind: request.kind,
                    definitionId: request.definitionId,
                    definitionVersion: request.definitionVersion,
                    effects: ['read'],
                    safeRead: true,
                    hardAllowed: true,
                    revision: 'controlled-model',
                  }
                : request.definitionId === 'fixture.independent'
                  ? {
                      kind: request.kind,
                      definitionId: request.definitionId,
                      definitionVersion: request.definitionVersion,
                      effects: ['read'],
                      safeRead: true,
                      hardAllowed: true,
                      revision: 'controlled-independent-work',
                    }
                  : (descriptions.find(
                      (entry) =>
                        entry.kind === request.kind &&
                        entry.definitionId === request.definitionId &&
                        entry.definitionVersion === request.definitionVersion,
                    ) ?? null);
            await beforeAuthorization?.(request);
            return description;
          },
        })
      : {
          async authorize() {
            return { allowed: true, revision: 'fixture' };
          },
        },
  });
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'w',
  });
  await runtime.createSession({
    expectedStoreId: storeId,
    commandId: 'create',
    subjectId: 'owner',
    sessionId: 's',
    workspaceId: 'w',
    title: 'controlled browser fixture',
  });
  await runtime.submitCommand({
    expectedStoreId: storeId,
    commandId: 'original-run',
    subjectId: 'owner',
    sessionId: 's',
    request: {
      kind: 'run.start',
      content: 'Use browser, ask human, do unrelated work, continue on correlated result.',
    },
  });
  const readRequest = async () => {
    const values = await store.listExtensionRecords({
      extensionId: 'builtin.browser',
      sessionId: 's',
      afterKey: 'human/',
      limit: 10,
    });
    return values.find((row) => row.key.startsWith('human/'));
  };
  const respond = async (commandId: string, choice: 'continue' | 'stop' = 'continue') => {
    const row = (await readRequest())!,
      v = row.value as Record<string, Json>;
    return runtime.submitCommand({
      expectedStoreId: storeId,
      commandId,
      sessionId: 's',
      subjectId: 'owner',
      request: {
        kind: 'extension.invoke',
        extensionId: 'builtin.browser',
        actionId: 'browser.respond_human',
        definitionVersion: '1',
        input: {
          requestId: v.requestId!,
          expectedRevision: row.revision,
          browserId: v.browserId!,
          generation: v.generation!,
          choice,
        },
      },
    });
  };
  return {
    runtime,
    store,
    controller,
    storeId,
    root,
    requests,
    checker,
    set beforeModel(value: ((signal: AbortSignal) => Promise<void>) | undefined) {
      beforeModel = value;
    },
    set sourceDamage(value: 'job' | 'store' | 'parent' | 'selection' | undefined) {
      sourceDamage = value;
    },
    set workspaceTrust(value: boolean) {
      workspaceTrust = value;
    },
    set beforeAuthorization(value: ((request: AuthorizationRequest) => Promise<void>) | undefined) {
      beforeAuthorization = value;
    },
    get bindingDisposals() {
      return bindingDisposals;
    },
    async action(actionId: string, commandId: string, selected = controller.view('s')!) {
      return runtime.submitCommand({
        expectedStoreId: storeId,
        commandId,
        sessionId: 's',
        subjectId: 'owner',
        request: {
          kind: 'extension.invoke',
          extensionId: 'builtin.browser',
          actionId,
          definitionVersion: '1',
          input: { browserId: selected.browserId, generation: selected.generation },
        },
      });
    },
    readRequest,
    respond,
    async cancelPending() {
      await until(async () => Boolean(await readRequest()));
      const row = (await readRequest())!.value as Record<string, Json>;
      await runtime.cancelExecution({
        expectedStoreId: storeId,
        sessionId: 's',
        subjectId: 'owner',
        commandId: 'cancel-pending-receipt',
        executionId: (row.job as unknown as { executionId: string }).executionId,
      });
    },
    releaseWork,
    async disposeCode() {
      await code.disposeCommand('s', 'original-run');
    },
    get environments() {
      return environments;
    },
    set nestedSourceDamage(value: 'parent' | 'cancelled' | 'work' | undefined) {
      nestedSourceDamage = value;
    },
    get resumes() {
      return resumes;
    },
    get handoffs() {
      return handoffs;
    },
    set wrongSelection(value: boolean) {
      wrongSelection = value;
    },
    get terminalWaits() {
      return terminalWaits;
    },
    set beforeInclude(value: (() => Promise<void>) | undefined) {
      beforeInclude = value;
    },
    get notifications() {
      return notifications;
    },
    set beforeWorkRead(value: (() => Promise<void>) | undefined) {
      beforeWorkRead = value;
    },
    set beforeResponseRead(value: ((stage: string) => Promise<void>) | undefined) {
      beforeResponseRead = value;
    },
    set beforeResponseWrite(value: ((value: Json) => Promise<void>) | undefined) {
      beforeResponseWrite = value;
    },
    set beforeResume(value: (() => Promise<void>) | undefined) {
      beforeResume = value;
    },
    set failHandoff(value: boolean) {
      failHandoff = value;
    },
    get independent() {
      return independent;
    },
  };
}

export function holdAuthorization(
  f: Awaited<ReturnType<typeof fixture>>,
  ignoreCancellation = false,
) {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.beforeAuthorization = async (request) => {
    if (
      request.kind !== 'job' ||
      !['builtin.browser/browser.respond_human', 'builtin.browser/browser.resume'].includes(
        request.definitionId,
      )
    )
      return;
    const signal = request.signal;
    entered();
    if (ignoreCancellation) return blocked;
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      blocked.then(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      });
      if (signal.aborted) abort();
    });
  };
  return { started, release };
}
