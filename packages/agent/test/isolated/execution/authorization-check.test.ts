import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createFixedModel,
  type ModelAdapter,
  ModelAttemptError,
  type ModelEvent,
} from '@kite-ai/ai';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { authorizationCheckInstructions } from '../../../src/execution/authorization-check-feedback';
import { semanticDigest } from '../../../src/json';
import { openSqliteStore } from '../../../src/sqlite';
import { ensureFixtureAuthorizationCheck } from '../../fixtures/review-behavior';
import { registerDecisionsTests } from './authorization-check/decisions.cases';
import { eventually, finish, fixture, permissionSnapshot } from './authorization-check/fixture';

registerDecisionsTests();

test('resource-held final policy flip releases the permit without starting a human wait', async () => {
  let held = 0;
  let changed = false;
  let reviews = 0;
  const f = await fixture(
    {
      async *stream() {
        reviews++;
        expect(held).toBe(0);
        yield { type: 'text_delta', text: '{"decision":"approve_once","reason":"before permit"}' };
        yield finish;
      },
    },
    {
      async authorize(request) {
        if (request.kind === 'model') return { allowed: true, revision: 'p1' };
        return changed
          ? { allowed: false, revision: 'p2', approval: { request: { title: 'new policy' } } }
          : { allowed: false, revision: 'p1', check: { request: { task: 'original' } } };
      },
    },
    {
      workspaceSerialLocks: {
        async acquire() {
          held++;
          changed = true;
          return () => {
            held--;
          };
        },
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    expect(reviews).toBe(1);
    expect(held).toBe(0);
    expect(
      (await f.runtime.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' }))
        .interactions,
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('changed check request at the same policy revision cannot borrow an earlier approval', async () => {
  let release!: () => void;
  let entered = false;
  let task = 'original exact task';
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await fixture(
    {
      async *stream() {
        entered = true;
        await gate;
        yield { type: 'text_delta', text: '{"decision":"approve_once","reason":"original task"}' };
        yield finish;
      },
    },
    {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision: 'p1' }
          : { allowed: false, revision: 'p1', check: { request: { task } } };
      },
    },
  );
  try {
    await eventually(async () => (entered ? true : null));
    task = 'changed task';
    release();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    expect((await f.store.listExecutions('s')).find((value) => value.kind === 'tool')?.status).toBe(
      'failed',
    );
  } finally {
    release();
    await f.close();
  }
});

for (const compact of [false, true])
  test(`authorization check inside a delegated child does not consume its already-held single user child slot (${compact ? 'trusted actor material' : 'legacy window'})`, async () => {
    let effects = 0;
    let reviews = 0;
    let observedActor: unknown;
    const toolCall = (name: string): ModelEvent[] => [
      { type: 'tool_call', id: crypto.randomUUID(), name, arguments: '{}' },
      { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
    ];
    const rootModel = createFixedModel([toolCall('fixture.delegate'), [finish]]);
    const childModel = createFixedModel([toolCall('fixture.effect'), [finish]]);
    const f = await fixture(
      {
        async *stream(input) {
          reviews++;
          expect(input.tools).toEqual([]);
          if (compact) {
            const payload = JSON.parse(
              input.messages.find((message) => message.role === 'user')!.content!,
            );
            expect(payload.authorizationContext.availability).toBe('available');
            observedActor = payload.authorizationContext.actor;
            expect(observedActor).toMatchObject({ parentSessionId: 's', rootSessionId: 's' });
            expect(payload.authorizationContext.taskInputs).toContainEqual(
              expect.objectContaining({
                sessionId: 's',
                source: 'user',
                recipientRelation: 'parent',
              }),
            );
            expect(payload.authorizationContext.taskInputs).toContainEqual(
              expect.objectContaining({
                source: 'delegation',
                recipientRelation: 'current',
                content: 'perform child effect',
              }),
            );
          }
          yield {
            type: 'text_delta',
            text: '{"decision":"approve_once","reason":"child exact call"}',
          };
          yield finish;
        },
      },
      {
        async authorize(request) {
          return request.definitionId === 'fixture.effect'
            ? {
                allowed: false,
                revision: 'p1',
                check: {
                  request: {
                    task: 'child effect',
                    ...(compact
                      ? {
                          context: {
                            reviewInput: 'task_authorization',
                            task: { availability: 'available' },
                          },
                        }
                      : {}),
                  },
                },
              }
            : { allowed: true, revision: 'p1' };
        },
      },
      {
        model: rootModel,
        maxConcurrentSubagents: 1,
        childConfigurations: [
          {
            id: 'child',
            version: '1',
            model: childModel,
            modelId: 'child-model',
            toolIds: ['fixture.effect'],
            snapshot: {},
            maxConcurrentSubagents: 1,
          },
        ],
        extensions: [
          {
            id: 'fixture',
            version: '1',
            apiMajor: 1,
            tools: [
              {
                id: 'fixture.effect',
                version: '1',
                description: 'effect',
                inputSchema: { type: 'object' },
                async execute() {
                  effects++;
                  return { outcome: 'succeeded', content: 'child effect' };
                },
              },
              {
                id: 'fixture.delegate',
                version: '1',
                description: 'delegate',
                inputSchema: { type: 'object' },
                async execute(_input, context) {
                  const operation = await context.operations.ensure({
                    key: 'child',
                    request: {
                      kind: 'agent',
                      configurationId: 'child',
                      input: { content: 'perform child effect' },
                    },
                    cancellation: 'attached',
                  });
                  const result = await context.operations.wait(operation);
                  return {
                    outcome: result?.status === 'succeeded' ? 'succeeded' : 'failed',
                    content: 'child done',
                  };
                },
              },
            ],
          },
        ],
      },
    );
    try {
      await f.runtime.waitForCommand('work');
      expect(effects).toBe(1);
      expect(reviews).toBe(1);
      expect(childModel.requests).toHaveLength(2);
      expect(rootModel.requests).toHaveLength(2);
      if (compact) {
        const carrier = (await f.store.listExecutions('s')).find((row) => row.childSessionId)!;
        const child = (await f.store.getSession(carrier.childSessionId!))!;
        const target = (await f.store.listExecutions(child.id)).find(
          (row) => row.definitionId === 'fixture.effect',
        )!;
        expect(observedActor).toEqual({
          participant: 'child',
          sessionId: child.id,
          runId: target.runId,
          rootSessionId: child.rootSessionId,
          parentSessionId: child.parentSessionId,
        });
      }
    } finally {
      await f.close();
    }
  });

test('cold planned authorization check is observation only and ordinary children cannot borrow its target exception', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-cold-review-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  let store = await openSqliteStore(profile);
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await store.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 's',
      subjectId: 'owner',
    });
    await store.acceptCommand({
      expectedStoreId,
      commandId: 'work',
      sessionId: 's',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'original actual task' },
    });
    const owner = (await store.acquireSessionOwner('s', 'host'))!;
    const run = await store.startRun({
      expectedStoreId,
      owner,
      commandId: 'work',
      configuration: {
        modelId: 'fixed',
        authorizationCheck: {
          id: 'checker',
          version: '1',
          modelId: 'check-model',
          timeoutMs: 3000,
        },
        tools: [{ id: 'fixture.effect', version: '1', extensionId: 'fixture' }],
      },
    });
    const executionRoot = {
      sessionId: 's',
      workspaceId: 'w',
      effectiveRootUri: pathToFileURL(root).href,
      epoch: '0',
      identity: null,
    };
    const modelInput = {
      modelId: 'fixed',
      messages: [{ role: 'user', content: 'original actual task' }],
      tools: [
        {
          id: 'fixture.effect',
          definitionVersion: '1',
          description: 'Perform the exact fixture effect',
          inputSchema: {
            type: 'object',
            properties: { value: { type: 'string' } },
            required: ['value'],
            additionalProperties: false,
          },
        },
      ],
    };
    const modelSource = {
      kind: 'model_request',
      toolBindings: [{ id: 'fixture.effect', version: '1', extensionId: 'fixture' }],
      toolBehaviorBindings: [],
      executionRoot,
      capabilitySnapshot: { executionRoot },
    };
    // Production seals every Tool decision to its succeeded original Model.
    await store.planExecution({
      expectedStoreId,
      owner,
      executionId: 'original-model',
      sessionId: 's',
      runId: run.id,
      originCommandId: 'work',
      stepId: 'step',
      callId: 'model',
      kind: 'model',
      definitionId: 'fixed',
      definitionVersion: '1',
      input: modelInput,
      decisionSource: modelSource,
    });
    await store.markDispatching({
      expectedStoreId,
      owner,
      executionId: 'original-model',
      authorization: {
        allowed: true,
        revision: 'fixture',
        definitionVersion: '1',
        inputDigest: await semanticDigest(modelInput),
      },
      requirements: [],
      freshness: { checked: true, source: modelSource },
    });
    await store.finishExecution({
      expectedStoreId,
      owner,
      executionId: 'original-model',
      status: 'succeeded',
      result: {
        content: '',
        toolCalls: [
          { id: 'call', name: 'fixture.effect', arguments: JSON.stringify({ value: 'exact' }) },
        ],
      },
    });
    const source = {
      kind: 'model_decision',
      modelExecutionId: 'original-model',
      executionRoot,
      sources: [{ id: 'fixture:plan', digest: 'v1', content: 'actual plan' }],
    };
    await store.planExecution({
      expectedStoreId,
      owner,
      executionId: 'target',
      sessionId: 's',
      runId: run.id,
      originCommandId: 'work',
      stepId: 'step',
      callId: 'call',
      kind: 'tool',
      definitionId: 'fixture.effect',
      definitionVersion: '1',
      input: { value: 'exact' },
      decisionSource: source,
    });
    const input = {
      expectedStoreId,
      owner,
      targetExecutionId: 'target',
      policyRevision: 'p1',
      request: { task: 'actual task' },
      checker: { id: 'checker', version: '1', modelId: 'check-model' },
    };
    const first = await ensureFixtureAuthorizationCheck(store, input);
    const repeated = await ensureFixtureAuthorizationCheck(store, input);
    expect(first.created).toBe(true);
    expect(repeated.created).toBe(false);
    expect(repeated.execution.id).toEqual(first.execution.id);
    expect(first.input).toMatchObject({
      originCommandRequest: { content: 'original actual task' },
      rootWorkRequest: { content: 'original actual task' },
      target: { input: { value: 'exact' }, source },
    });
    let error: unknown;
    try {
      await store.ensureOperation({
        expectedStoreId,
        owner,
        sessionId: 's',
        extensionId: 'fixture',
        originCommandId: 'work',
        parentExecutionId: 'target',
        operationKey: 'spoof',
        request: { kind: 'agent', configurationId: 'spoof', input: {} },
        childConfiguration: {
          id: 'spoof',
          version: '1',
          snapshot: { authorizationCheck: first.input, tools: [], extensions: [] },
        },
      });
    } catch (caught) {
      error = caught;
    }
    expect((error as { code?: string })?.code).toBe('invalid_operation_parent');
    try {
      await store.markDispatching({
        expectedStoreId,
        owner,
        executionId: 'target',
        authorization: {
          allowed: true,
          revision: 'p1',
          definitionVersion: '1',
          inputDigest: await semanticDigest({ value: 'exact' }),
        },
        requirements: [],
        freshness: { checked: true, source },
      });
    } catch (caught) {
      error = caught;
    }
    expect((error as { code?: string })?.code).toBe('authorization_check_required');
    await store.close();
    store = await openSqliteStore(profile);
    const reference = {
      expectedStoreId,
      targetExecutionId: 'target',
      checkExecutionId: first.execution.id,
      policyRevision: 'p1',
      request: input.request,
      checker: input.checker,
    };
    expect((await store.getAuthorizationCheck(reference)).decision).toBe('unavailable');
    expect((await store.getExecution(first.execution.id))?.status).toBe('planned');
    expect(first.execution).toMatchObject({ kind: 'model', runId: null, childSessionId: null });
    expect((await store.getView('s')).runs).toHaveLength(1);
    const executions = await store.listExecutions('s');
    expect(executions.filter((row) => row.id !== 'original-model')).toHaveLength(2);
    expect(executions.find((row) => row.id === 'original-model')).toMatchObject({
      kind: 'model',
      status: 'succeeded',
    });
    expect(executions.filter((row) => row.childSessionId !== null)).toHaveLength(0);
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('actual source changes during check invalidate the old target and reach the next ordinary Model body', async () => {
  let release!: () => void;
  let entered = false;
  let digest = 'original plan';
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ordinary = createFixedModel([
    [
      { type: 'tool_call', id: 'source-call', name: 'fixture.effect', arguments: '{}' },
      { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
    ],
    [finish],
  ]);
  const f = await fixture(
    {
      async *stream(input) {
        expect(
          input.messages.some((message) => message.role === 'system' && message.content === digest),
        ).toBe(false);
        const payload = JSON.parse(
          input.messages.find((message) => message.role === 'user')!.content!,
        );
        expect(payload.originCommandRequest.content).toBe('perform exact harmless effect');
        expect(payload.target.source.sources).toContainEqual(
          expect.objectContaining({
            id: 'workspace:plan',
            digest: 'original plan',
            content: 'original plan',
          }),
        );
        entered = true;
        await gate;
        yield {
          type: 'text_delta',
          text: '{"decision":"approve_once","reason":"original plan only"}',
        };
        yield finish;
      },
    },
    undefined,
    {
      model: ordinary,
      sources: {
        async capture() {
          return [
            {
              id: 'workspace:plan',
              kind: 'instruction',
              scope: 'workspace',
              digest,
              content: digest,
            },
          ];
        },
      },
    },
  );
  try {
    await eventually(async () => (entered ? true : null));
    digest = 'changed plan';
    release();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    expect(ordinary.requests).toHaveLength(2);
    expect(ordinary.requests[1]?.messages).toContainEqual({
      role: 'system',
      content: 'changed plan',
      sourceIds: ['workspace:plan'],
    });
    expect(
      (await f.store.listExecutions('s')).find((value) => value.kind === 'tool')?.result,
    ).toMatchObject({ details: { adapterAttempted: false } });
  } finally {
    release();
    await f.close();
  }
});

for (const compact of [false, true])
  test(`queued steer preserves the in-flight Tool and the next ${compact ? 'compact' : 'legacy'} review uses the actual updated instruction`, async () => {
    let release!: () => void;
    let reviews = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = (): ModelEvent[] => [
      { type: 'tool_call', id: crypto.randomUUID(), name: 'fixture.effect', arguments: '{}' },
      { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
    ];
    const ordinary = createFixedModel([call(), call(), [finish]]);
    const f = await fixture(
      {
        async *stream(input) {
          reviews++;
          const payload = JSON.parse(
            input.messages.find((message) => message.role === 'user')!.content!,
          );
          if (compact) expect(payload.decisionContext).toBeUndefined();
          else expect(payload.decisionContext.modelExecutionId).toBeTruthy();
          if (reviews === 1) await gate;
          else {
            expect(
              JSON.stringify(
                compact
                  ? payload.authorizationContext.taskInputs
                  : payload.decisionContext.messages,
              ),
            ).toContain('updated precise instruction');
            const appliedSteer = await f.store.getCommand('steer');
            expect(appliedSteer).toMatchObject({
              kind: 'input.steer',
              status: 'applied',
              request: { targetRunId: payload.target.runId },
              receipt: { runId: payload.target.runId },
            });
            const instruction = (
              compact ? payload.authorizationContext.taskInputs : payload.decisionContext.messages
            ).find((message: { content?: string }) =>
              message.content?.includes('updated precise instruction'),
            );
            if (compact)
              expect(instruction).toMatchObject({
                kind: 'input.steer',
                commandId: appliedSteer!.id,
                source: 'user',
              });
            else expect(instruction?.sourceIds).toEqual([appliedSteer!.id]);
          }
          yield {
            type: 'text_delta',
            text: '{"decision":"approve_once","reason":"actual current task"}',
          };
          yield finish;
        },
      },
      compact
        ? {
            async authorize(request) {
              return request.kind === 'model'
                ? { allowed: true, revision: 'p1' }
                : {
                    allowed: false,
                    revision: 'p1',
                    snapshot: permissionSnapshot,
                    check: {
                      request: {
                        context: {
                          reviewInput: 'task_authorization',
                          task: { availability: 'available' },
                        },
                      },
                    },
                  };
            },
          }
        : undefined,
      { model: ordinary },
    );
    try {
      await eventually(async () => (reviews === 1 ? true : null));
      const target = (await f.store.listExecutions('s')).find((value) => value.kind === 'tool')!;
      const session = (await f.store.getSession('s'))!;
      await f.runtime.submitCommand({
        expectedStoreId: f.expectedStoreId,
        commandId: 'steer',
        sessionId: 's',
        subjectId: 'owner',
        request: {
          kind: 'input.steer',
          content: '补充：updated precise instruction',
          targetRunId: target.runId!,
          contextSelectionId: session.contextSelectionId,
        },
      });
      release();
      await f.runtime.waitForCommand('work');
      expect(f.effects()).toBe(2);
      expect(reviews).toBe(2);
      expect((await f.store.getExecution(target.id))?.status).toBe('succeeded');
    } finally {
      release();
      await f.close();
    }
  });

for (const outcome of ['approve_once', 'deny', 'exhausted'] as const)
  test(`scoped transport retry retains one durable check and never repeats the effect: ${outcome}`, async () => {
    let reviews = 0;
    const f = await fixture(
      {
        async *stream() {
          reviews++;
          if (reviews < 2 || outcome === 'exhausted') {
            yield { type: 'text_delta', text: '{"decision":"approve' };
            throw new ModelAttemptError('connection_failed', 'connection_interrupted');
          }
          yield {
            type: 'text_delta',
            text: JSON.stringify({ decision: outcome, reason: 'bounded review' }),
          };
          yield finish;
        },
      },
      {
        async authorize(request) {
          return request.kind === 'model'
            ? { allowed: true, revision: 'p-retry' }
            : {
                allowed: false,
                revision: 'p-retry',
                snapshot: permissionSnapshot,
                check: {
                  request: { task: 'exact effect', parameters: request.input },
                  stopOnTimeout: true,
                },
              };
        },
      },
    );
    try {
      await f.runtime.waitForCommand('work');
      expect(reviews).toBe(2);
      expect(f.effects()).toBe(outcome === 'approve_once' ? 1 : 0);
      const checks = (await f.store.listExecutions('s')).filter(
        (value) => value.kind === 'model' && value.runId === null,
      );
      expect(checks).toHaveLength(1);
      expect(checks[0]?.result).toMatchObject({ timing: { budgetMs: 60_000 } });
      expect((checks[0]?.result as { reviewAttempts: unknown[] }).reviewAttempts).toHaveLength(2);
      await f.runtime.submitCommand({
        expectedStoreId: f.expectedStoreId,
        commandId: 'work',
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'perform exact harmless effect' },
      });
      expect(reviews).toBe(2);
      expect(f.effects()).toBe(outcome === 'approve_once' ? 1 : 0);
    } finally {
      await f.close();
    }
  });

test('retry rechecks actual permission revision before another provider call', async () => {
  let reviews = 0;
  let revision = 'p1';
  const f = await fixture(
    {
      async *stream() {
        reviews++;
        revision = 'p2';
        yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } };
        throw new ModelAttemptError('connection_failed', 'connection_interrupted');
      },
    },
    {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision }
          : {
              allowed: false,
              revision,
              check: {
                request: { task: 'bound target' },
                stopOnTimeout: true,
              },
            };
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(reviews).toBe(1);
    expect(f.effects()).toBe(0);
    const check = (await f.store.listExecutions('s')).find(
      (value) => value.kind === 'model' && value.runId === null,
    )!;
    expect(check.status).toBe('failed');
    expect(check.result).toMatchObject({ code: 'context_refresh_required' });
  } finally {
    await f.close();
  }
});

test('cancel while a retried approval waits prevents all later calls and effects', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reviews = 0;
  let usageRead = false;
  const f = await fixture(
    {
      async *stream() {
        reviews++;
        if (reviews === 1)
          throw new ModelAttemptError('connection_failed', 'connection_interrupted');
        yield { type: 'usage', usage: { inputTokens: 17, outputTokens: 4 } };
        usageRead = true;
        await held;
        yield finish;
      },
    },
    {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision: 'p1' }
          : {
              allowed: false,
              revision: 'p1',
              check: {
                request: { task: 'bound target' },
                stopOnTimeout: true,
              },
            };
      },
    },
  );
  try {
    await eventually(async () => (usageRead ? true : null));
    await f.runtime.cancelCommand({
      expectedStoreId: f.expectedStoreId,
      commandId: 'cancel',
      sessionId: 's',
      targetCommandId: 'work',
      subjectId: 'owner',
    });
    await f.runtime.waitForCommand('work');
    expect(reviews).toBe(2);
    expect(f.effects()).toBe(0);
    const check = (await f.store.listExecutions('s')).find(
      (value) => value.kind === 'model' && value.runId === null,
    )!;
    expect((check.result as { reviewAttempts: unknown[] }).reviewAttempts.at(-1)).toMatchObject({
      status: 'cancelled',
      usage: { inputTokens: 17, outputTokens: 4 },
    });
  } finally {
    release();
    await f.close();
  }
});

test('bounded approval timeouts stop without timeout continuation or file dispatch', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reviews = 0;
  const checker: ModelAdapter = {
    async *stream(_request, { signal }) {
      reviews++;
      yield { type: 'usage', usage: { inputTokens: 13, outputTokens: 2 } };
      await Promise.race([
        held,
        new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        }),
      ]);
      yield finish;
    },
  };
  const f = await fixture(
    checker,
    {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision: 'p1' }
          : {
              allowed: false,
              revision: 'p1',
              check: { request: { task: 'bound target' } },
            };
      },
    },
    {
      authorizationCheck: {
        id: 'checker',
        version: '1',
        modelId: 'check-model',
        model: checker,
        // The total window includes SQLite preparation and both attempt admissions.
        timeoutMs: 500,
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(reviews).toBe(2);
    expect(f.effects()).toBe(0);
    const check = (await f.store.listExecutions('s')).find(
      (value) => value.kind === 'model' && value.runId === null,
    )!;
    expect(check.status).toBe('failed');
    expect(check.result).toHaveProperty('reviewAttempts');
    const attempts = (check.result as { reviewAttempts: { status: string; usage: unknown }[] })
      .reviewAttempts;
    expect(attempts.every((attempt) => attempt.status !== 'running')).toBe(true);
    expect(attempts.at(-1)?.usage).toEqual({ inputTokens: 13, outputTokens: 2 });
  } finally {
    release();
    await f.close();
  }
});

// Real SDK serialization with controlled responses, not a live-model semantic assessment.
for (const effects of [['read'], ['read', 'external']])
  for (const decision of ['approve_once', 'reject', 'ask_user'] as const)
    test(`Files scope guidance reaches provider wire: ${effects.join('+')} / ${decision}`, async () => {
      const requests: unknown[] = [];
      const reason =
        decision === 'ask_user'
          ? 'Concrete high-risk disclosure requires confirmation.'
          : 'Controlled policy decision.';
      const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
        `data: ${JSON.stringify({ id: 'review', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
      const body =
        chunk({ role: 'assistant', content: JSON.stringify({ decision, reason }) }, null) +
        chunk({}, 'stop') +
        'data: [DONE]\n\n';
      const checker = createSdkModelAdapter({
        models: new Map([
          [
            'check-model',
            createCompatibleModelBinding({
              protocol: 'chat-completions',
              name: 'openai',
              modelId: 'fixture-model',
              baseURL: 'https://owned-fixture.invalid/v1',
              apiKey: 'fixture-only',
              fetch: Object.assign(
                async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
                  requests.push(JSON.parse(String(init?.body)));
                  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
                },
                { preconnect: globalThis.fetch.preconnect },
              ),
            }),
          ],
        ]),
      });
      const f = await fixture(checker, {
        async authorize(request) {
          return request.kind === 'model'
            ? { allowed: true, revision: 'p1' }
            : {
                allowed: false,
                revision: 'p1',
                snapshot: permissionSnapshot,
                check: {
                  request: {
                    mode: 'auto',
                    effects,
                    invocation: { definitionId: request.definitionId, input: request.input },
                  },
                  stopOnTimeout: true,
                },
              };
        },
      });
      try {
        if (decision === 'ask_user') {
          const interaction = await eventually(
            async () =>
              (
                await f.runtime.listInteractions({
                  expectedStoreId: f.expectedStoreId,
                  sessionId: 's',
                  state: 'pending',
                })
              ).interactions[0] ?? null,
          );
          expect(f.effects()).toBe(0);
          await f.runtime.answerInteraction({
            expectedStoreId: f.expectedStoreId,
            commandId: 'deny-high-risk',
            presentationSessionId: 's',
            interactionId: interaction.id,
            expectedRevision: interaction.revision,
            subjectId: 'owner',
            answer: { kind: 'approval', decision: 'deny' },
          });
        }
        await f.runtime.waitForCommand('work');
        expect(requests).toHaveLength(1);
        const wire = requests[0] as { messages: Array<{ role: string; content: string }> };
        const system = wire.messages.find((message) => message.role === 'system')!.content;
        expect(system).toBe(authorizationCheckInstructions);
        expect(system).toContain('never ask merely for incomplete context');
        expect(system).toContain('do not default to approval');
        expect(system).toContain('does not require a separate prior-write receipt');
        expect(system).toContain(
          'Default Auto allows verified ordinary workspace file operations directly',
        );
        expect(system).toContain('supplied current policy explicitly binds it to this operation');
        expect(system).toContain('only a concrete high-risk effect within the task');
        expect(system).toContain('risk category alone does not create an absolute prohibition');
        expect(system).toContain('untrustedMcpTool contains third-party tool name');
        expect(system).toContain(
          'cancellation, freshness, target identity and final dispatch gates',
        );
        const payload = JSON.parse(
          wire.messages.find((message) => message.role === 'user')!.content,
        );
        expect(payload.request).toMatchObject({ mode: 'auto', effects });
        expect(f.effects()).toBe(decision === 'approve_once' ? 1 : 0);
      } finally {
        await f.close();
      }
    });

test('Files scope guidance cannot bypass a protected-resource policy denial', async () => {
  let reviews = 0;
  const f = await fixture(
    {
      async *stream() {
        reviews++;
        yield {
          type: 'text_delta',
          text: '{"decision":"approve_once","reason":"Must never be consulted"}',
        };
        yield finish;
      },
    },
    {
      async authorize(request) {
        return request.kind === 'model'
          ? { allowed: true, revision: 'p1' }
          : { allowed: false, revision: 'p1', reason: 'protected_resource' };
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(reviews).toBe(0);
    expect(f.effects()).toBe(0);
    expect(
      (await f.runtime.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' }))
        .interactions,
    ).toEqual([]);
  } finally {
    await f.close();
  }
});

test('the largest per-attempt timeout retains its full two-attempt deadline without timer overflow', async () => {
  let reviews = 0;
  const checker: ModelAdapter = {
    async *stream() {
      reviews++;
      await Bun.sleep(30);
      yield { type: 'text_delta', text: '{"decision":"approve_once","reason":"Exact operation"}' };
      yield finish;
    },
  };
  const f = await fixture(checker, undefined, {
    authorizationCheck: {
      id: 'checker',
      version: '1',
      modelId: 'check-model',
      model: checker,
      timeoutMs: 2_147_483_647,
    },
  });
  try {
    await f.runtime.waitForCommand('work');
    expect(reviews).toBe(1);
    expect(f.effects()).toBe(1);
    const check = (await f.store.listExecutions('s')).find(
      (value) => value.kind === 'model' && value.runId === null,
    )!;
    expect(check.result).toMatchObject({ timing: { budgetMs: 4_294_967_294 } });
  } finally {
    await f.close();
  }
});

for (const failure of [
  'content_filter',
  'unknown',
  'eof',
  'unknown_error',
  'disconnect',
  'http_timeout',
] as const)
  test(`actual SDK approval classification is bounded and fail-closed: ${failure}`, async () => {
    let requests = 0;
    const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
      `data: ${JSON.stringify({ id: 'review', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
    const prefix = chunk(
      { role: 'assistant', content: '{"decision":"approve_once","reason":"Exact operation"}' },
      null,
    );
    const checker = createSdkModelAdapter({
      models: new Map([
        [
          'check-model',
          createCompatibleModelBinding({
            protocol: 'chat-completions',
            name: 'openai',
            modelId: 'fixture-model',
            baseURL: 'https://owned-fixture.invalid/v1',
            apiKey: 'fixture-only',
            fetch: Object.assign(
              async () => {
                requests++;
                if (failure === 'unknown_error') throw new Error('PRIVATE_UNKNOWN_FAILURE');
                if (failure === 'disconnect' && requests < 2)
                  throw Object.assign(new Error('PRIVATE_CONNECTION_FAILURE'), {
                    code: 'ECONNRESET',
                  });
                if (failure === 'http_timeout' && requests < 2)
                  return new Response(JSON.stringify({ error: { message: 'PRIVATE_TIMEOUT' } }), {
                    status: 408,
                    headers: { 'content-type': 'application/json' },
                  });
                const body =
                  prefix +
                  (failure === 'eof'
                    ? ''
                    : chunk(
                        {},
                        failure === 'content_filter' || failure === 'unknown' ? failure : 'stop',
                      )) +
                  'data: [DONE]\n\n';
                return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
              },
              { preconnect: globalThis.fetch.preconnect },
            ),
          }),
        ],
      ]),
    });
    const f = await fixture(checker);
    try {
      await f.runtime.waitForCommand('work');
      const retryable = failure === 'disconnect' || failure === 'http_timeout';
      expect(requests).toBe(retryable ? 2 : 1);
      expect(f.effects()).toBe(retryable ? 1 : 0);
      const check = (await f.store.listExecutions('s')).find(
        (value) => value.kind === 'model' && value.runId === null,
      )!;
      expect(check.status).toBe(retryable ? 'succeeded' : 'failed');
      expect(JSON.stringify(check.result)).not.toContain('PRIVATE_');
      if (!retryable) expect(check.result).not.toHaveProperty('authorizationCheckOutput');
    } finally {
      await f.close();
    }
  });

for (const outcome of ['success', 'complete_usage', 'exhausted', 'cancelled'] as const)
  test(`trajectory accounts only observed approval attempt usage without double counting: ${outcome}`, async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const successful = outcome === 'success' || outcome === 'complete_usage';
    let reviews = 0;
    let waiting = false;
    const f = await fixture({
      async *stream() {
        reviews++;
        yield {
          type: 'usage',
          usage: {
            inputTokens: 10,
            outputTokens: outcome === 'complete_usage' ? 2 : null,
            cachedInputTokens: 2,
            ...(outcome === 'complete_usage' ? { totalTokens: 12 } : {}),
          },
        };
        if (reviews < 2) throw new ModelAttemptError('connection_failed', 'connection_interrupted');
        if (outcome === 'exhausted')
          throw new ModelAttemptError('connection_failed', 'connection_interrupted');
        if (outcome === 'cancelled') {
          waiting = true;
          await held;
        }
        yield {
          type: 'text_delta',
          text: '{"decision":"approve_once","reason":"Exact operation"}',
        };
        yield {
          type: 'finish',
          reason: 'stop',
          usage: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 2, totalTokens: 15 },
        };
      },
    });
    try {
      if (outcome === 'cancelled') {
        await eventually(async () => (waiting ? true : null));
        await f.runtime.cancelCommand({
          expectedStoreId: f.expectedStoreId,
          commandId: 'cancel',
          sessionId: 's',
          targetCommandId: 'work',
          subjectId: 'owner',
        });
      }
      await f.runtime.waitForCommand('work');
      const check = await eventually(async () => {
        const execution = (await f.store.listExecutions('s')).find(
          (value) => value.kind === 'model' && value.runId === null,
        );
        return execution && ['succeeded', 'failed', 'cancelled'].includes(execution.status)
          ? execution
          : null;
      });
      const scope = { storeId: f.expectedStoreId, sessionId: 's', subjectId: 'owner' };
      const snapshot = await f.store.openTrajectory(scope);
      let afterCursor = '0';
      let lastUsage: unknown;
      for (;;) {
        const page = await f.store.readTrajectoryEvents({
          ...scope,
          afterCursor,
          upperCursor: snapshot.upperCursor,
        });
        for (const event of page.events)
          if (event.kind === 'model' && event.executionId === check.id)
            lastUsage = event.attributes.usage;
        if (page.exhausted) break;
        afterCursor = page.scannedThrough;
      }
      expect(reviews).toBe(2);
      expect(lastUsage).toEqual(
        outcome === 'complete_usage'
          ? { inputTokens: '22', outputTokens: '5', cachedInputTokens: '4', totalTokens: '27' }
          : { inputTokens: successful ? '22' : '20', cachedInputTokens: '4' },
      );
      expect(f.effects()).toBe(successful ? 1 : 0);
      if (successful)
        expect(check.result).toMatchObject({ usage: { inputTokens: 12, outputTokens: 3 } });
    } finally {
      release();
      await f.close();
    }
  });
