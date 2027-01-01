import { Database } from 'bun:sqlite';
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import type { ConditionReadContext, Json } from '@kite-ai/agent/extensions';
import type { PermissionMode } from '@kite-ai/agent/permissions';
import {
  createPlanFiles,
  createPlanningValidation,
  planningExtensionId,
} from '@kite-ai/agent/planning';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { publicExecution } from '../../../../packages/agent/src/extensions/host/contracts';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const intent = {
  extensionId: planningExtensionId,
  definitionVersion: '1',
  input: { mode: 'plan' },
};
type Call = { name: string; input: Json } | null;
async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error('per_run_plan_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(
  scenario:
    | 'pending_task'
    | 'pending_job'
    | 'approved'
    | 'ask'
    | 'untrusted'
    | 'head_drift'
    | 'proof_drift'
    | 'next'
    | 'cas_drift'
    | 'multiple_receipts'
    | 'multiple_incomplete',
) {
  const multiple = scenario === 'multiple_receipts' || scenario === 'multiple_incomplete';
  const childRole = multiple ? 'general' : 'worker';
  const childDefinition = `agent/${childRole}`;
  // These cases deliberately exercise an independent task-review decision in addition to Planning.
  const customTaskReview = ['ask', 'head_drift', 'proof_drift'].includes(scenario);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-service-per-run-plan-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'original.txt'), 'original Chinese 中文');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'plan' });
  privateDirectory(profile.profilePath);
  const normal: Record<string, unknown>[] = [];
  const reviews: Record<string, unknown>[] = [];
  let step = 0;
  const modelSteps = new Map<string, number>();
  let workId = 'work';
  let mode: PermissionMode = 'full';
  let trusted = true;
  let revision = 0;
  let credentialReads = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request): Promise<Response> {
      const body = (await request.json()) as Record<string, unknown>;
      const messages = body.messages as { role: string; content: unknown }[];
      let review = false;
      try {
        const content = messages
          .slice()
          .reverse()
          .find((message) => message.role === 'user')?.content;
        review = fixtureReviewRequest(content)?.purpose === 'authorization_check';
      } catch {}
      const call: Call = review
        ? null
        : await script(String(body.model), modelSteps.get(String(body.model)) ?? 0, f);
      if (!review) {
        modelSteps.set(String(body.model), (modelSteps.get(String(body.model)) ?? 0) + 1);
        step++;
      }
      if (review) reviews.push(body);
      else normal.push(body);
      const chunk = {
        id: `response-${normal.length}-${reviews.length}`,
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
                      id: `call-${workId}-${step}`,
                      type: 'function',
                      function: { name: call.name, arguments: JSON.stringify(call.input) },
                    },
                  ],
                }
              : {
                  content: review
                    ? JSON.stringify({
                        decision: 'approve_once',
                        reason: 'independent original call',
                      })
                    : 'finished',
                },
            finish_reason: null,
          },
        ],
      };
      const finish = {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const credentialBackend = {
    kind: 'temporary' as const,
    put: async () => {},
    remove: async () => {},
    resolve: async () => {
      credentialReads++;
      return 'owned-fixture-secret';
    },
  };
  const configuration = {
    providers: {
      local: {
        type: 'openai-compatible',
        baseURL: `http://127.0.0.1:${provider.port}/v1`,
        credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
        models: { parent: {}, child: {} },
      },
    },
    agent: {
      tools: {
        mode: 'selected',
        include: [
          'planning.write',
          'planning.update',
          'planning.review',
          'files.read',
          'files.write',
          'task.spawn',
          'task.events',
          'task.list',
          ...(scenario === 'pending_job' ? ['shell.execute'] : []),
        ],
      },
    },
  };
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(configurationPath, JSON.stringify(configuration));
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    profile,
    credentialBackend,
    ...(customTaskReview
      ? {
          permissions: {
            async authorize(request) {
              if (request.definitionId === 'files.write')
                return {
                  allowed: false,
                  revision: 'host-confirm-write',
                  approval: { request: { target: request.input } },
                };
              return { allowed: true, revision: 'fixture-legacy-child-task-review' };
            },
          },
        }
      : {}),
    child: [
      {
        id: childRole,
        version: '1',
        modelId: routeId('local', 'child'),
        toolIds: ['files.read', 'files.write'],
      },
    ],
    ...(scenario === 'pending_job'
      ? {
          shell: {
            platform: 'darwin' as const,
            configurationId: 'plan-child-shell',
            env: { PATH: '/usr/bin:/bin' },
            supervisorPath: fileURLToPath(
              new URL(
                '../../../../packages/agent/dist/platform/process/shell-supervisor.js',
                import.meta.url,
              ),
            ),
            bunExecutable: process.execPath,
            shellExecutable: process.platform === 'win32' ? process.execPath : '/bin/sh',
          },
        }
      : {}),
    permissionPolicy: {
      readPolicy: () => ({
        mode,
        workspaceTrust: trusted,
        revision: `current-policy-${revision}`,
        allowed: [
          ...['parent', 'child'].map((id) => ({
            kind: 'model' as const,
            definitionId: routeId('local', id),
            definitionVersion: '1',
          })),
          ...['task.spawn', 'task.events', 'task.list', 'shell.execute'].map((id) => ({
            kind: 'tool' as const,
            definitionId: id,
            definitionVersion: '1',
          })),
          { kind: 'job', definitionId: childDefinition, definitionVersion: '1' },
          { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
          { kind: 'tool', definitionId: 'files.read', definitionVersion: '5' },
          { kind: 'tool', definitionId: 'files.write', definitionVersion: '3' },
          ...['planning.write', 'planning.review', 'planning.update'].map((id) => ({
            kind: 'tool' as const,
            definitionId: id,
            definitionVersion: '1',
          })),
        ],
      }),
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const casReads: string[] = [];
  let completionRecords: readonly string[] = [];
  let casExecutionId: string | null = null;
  const observedStore = new Proxy(store, {
    get(target, property) {
      if (property === 'finishRun' && multiple) {
        return async (input: Parameters<typeof store.finishRun>[0]) => {
          if (input.status === 'completed' && input.requirements?.length)
            completionRecords = input.requirements.flatMap(
              (evaluation) => evaluation.recordReads?.map((record) => record.key) ?? [],
            );
          return store.finishRun(input);
        };
      }
      if (property === 'planExecution') {
        return async (input: Parameters<typeof store.planExecution>[0]) => {
          const execution = await store.planExecution(input);
          if (
            input.kind === 'model' &&
            input.definitionId === routeId('local', 'parent') &&
            input.sessionId === 's' &&
            workId === 'work' &&
            input.originCommandId === workId &&
            (multiple
              ? [5, 6].includes(modelSteps.get('parent') ?? -1)
              : modelSteps.get('parent') === 4)
          ) {
            // Keep the parent Run active through the child result without occupying a Model slot.
            const executions = await store.listExecutions('s');
            const task = [...executions]
              .reverse()
              .find(
                (e) =>
                  e.kind === 'tool' &&
                  e.definitionId === 'task.spawn' &&
                  e.originStoreId === expectedStoreId &&
                  e.originCommandId === workId &&
                  e.runId === execution.runId,
              )!;
            const carrier = executions.find(
              (e) =>
                e.kind === 'job' &&
                e.definitionId === childDefinition &&
                e.originStoreId === expectedStoreId &&
                e.parentExecutionId === task.id &&
                e.rootWorkCommandId === workId &&
                e.childSessionId !== null,
            )!;
            await runtime.waitForCommand(carrier.originCommandId, { timeoutMs: 12000 });
          }
          return execution;
        };
      }
      if (property !== 'markDispatching') return Reflect.get(target, property);
      return async (input: Parameters<typeof store.markDispatching>[0]) => {
        const actual = await store.getExecution(input.executionId);
        if (
          scenario === 'cas_drift' &&
          casExecutionId === null &&
          actual?.sessionId !== 's' &&
          actual?.definitionId === 'files.write'
        ) {
          casExecutionId = actual.id;
          casReads.push(
            ...input.requirements.flatMap((evaluation) =>
              (evaluation.recordReads ?? []).map((read) => read.key),
            ),
          );
          const db = new Database(join(profile.profilePath, 'core.db'));
          try {
            db.exec('PRAGMA busy_timeout=1000');
            db.run(
              "UPDATE extension_record SET revision=revision+1 WHERE extension_id=? AND scope_id='s' AND key='plan.current'",
              [planningExtensionId],
            );
          } finally {
            db.close();
          }
        }
        return store.markDispatching(input);
      };
    },
  });
  const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  const runtime = createRuntime({
    ...host,
    store: observedStore,
    workspaceSerialLocks,
    permissions: host.permissions!,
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
    profile: serverProfile,
    subjectId: 'user',
    buildId: 'per-run-plan',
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
  await client.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(workspace).href,
  });
  await client.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'per Run',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId,
    subjectId: 'user',
    sessionId: 's',
    workspaceId: 'w',
    mode,
    trusted,
  });
  const f = {
    root,
    workspace,
    profile,
    runtime,
    store,
    client,
    host,
    configuration,
    configurationPath,
    credentialBackend,
    normal,
    reviews,
    expectedStoreId,
    get workId() {
      return workId;
    },
    get credentialReads() {
      return credentialReads;
    },
    async policy(nextMode: PermissionMode, nextTrust = true) {
      await initializeLivePermissionFixture({
        runtime,
        profile,
        expectedStoreId,
        subjectId: 'user',
        sessionId: 's',
        workspaceId: 'w',
        mode: nextMode,
        trusted: nextTrust,
      });
      mode = nextMode;
      trusted = nextTrust;
      revision++;
    },
    async record(key: string) {
      return store.getExtensionRecord({ sessionId: 's', extensionId: planningExtensionId, key });
    },
    async run() {
      const view = await store.getView('s');
      const receipt = (await store.getCommand(workId))?.receipt as { runId?: string };
      return view.runs.find((run) => run.originCommandId === workId || run.id === receipt?.runId)!;
    },
    async submit(id = 'work', plan = true) {
      workId = id;
      step = 0;
      modelSteps.clear();
      return client.startRun('s', {
        expectedStoreId,
        commandId: id,
        kind: 'run.start',
        modelId: routeId('local', 'parent'),
        content: id === 'next' ? `New task: ${id}` : id,
        ...(plan ? { extensionInputs: [intent] } : {}),
      });
    },
    scenario,
    multiple,
    childDefinition,
    get completionRecords() {
      return completionRecords;
    },
    casReads,
    get casExecutionId() {
      return casExecutionId;
    },
    async approve(definitionId: string) {
      const card = await until(
        async () =>
          (
            await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' })
          ).interactions.find(
            (card) => card.kind === 'approval' && card.definitionId === definitionId,
          ) ?? null,
      );
      await client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: `approve-${card.id}`,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      return card;
    },
    async card(kind: 'plan_review' | 'approval') {
      return until(
        async () =>
          (
            await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' })
          ).interactions.find((card) => card.kind === kind) ?? null,
      );
    },
    async approvePlan() {
      const card = await f.card('plan_review');
      await client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: `plan-answer-${card.id}`,
        expectedRevision: card.revision,
        answer: { kind: 'plan_review', decision: 'approve' },
      });
      return card;
    },
    async done() {
      try {
        const command = await runtime.waitForCommand(workId, { timeoutMs: 8000 });
        const run = await f.run();
        if (!run) throw new Error(`original_run_missing:${JSON.stringify(command)}`);
        const carrier = (await store.listExecutions('s')).find(
          (e) => e.rootWorkCommandId === workId && e.definitionId === childDefinition,
        );
        if (carrier?.childSessionId)
          await until(
            async () =>
              (await store.getView(carrier.childSessionId!)).runs.find((r) => !r.isActive) ?? null,
          );
        return run;
      } catch (error) {
        console.error(
          'planning-child-facts',
          JSON.stringify({
            scenario,
            normal: normal.map((row) => row.model),
            commands: await store.getCommand(workId),
            runs: (await store.getView('s')).runs.map((run) => ({
              id: run.id,
              status: run.status,
              originCommandId: run.originCommandId,
            })),
            executions: (await store.listExecutions('s')).map((e) => ({
              id: e.id,
              kind: e.kind,
              definitionId: e.definitionId,
              status: e.status,
              result: e.result,
            })),
            cards: (
              await client.listInteractions('s', { storeId: expectedStoreId, state: 'pending' })
            ).interactions.map((card) => ({
              kind: card.kind,
              definitionId: card.definitionId,
              sessionId: card.sessionId,
            })),
          }),
        );
        throw error;
      }
    },
    async close() {
      await service.close();
      await workspaceSerialLocks.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function script(model: string, step: number, f: Fixture): Promise<Call> {
  if (model === 'child') {
    if (f.multiple) return null;
    if (step === 0) return { name: 'read_file', input: { path: 'original.txt' } };
    if (step === 1) {
      if (['ask', 'head_drift', 'proof_drift'].includes(f.scenario)) await f.policy('auto');
      if (f.scenario === 'untrusted') await f.policy('full', false);
      return {
        name: 'write_file',
        input: { path: 'child.txt', content: 'original child effect' },
      };
    }
    return null;
  }
  if (f.scenario === 'pending_task' || f.workId === 'next')
    return step === 0
      ? {
          name: 'spawn_agent',
          input: {
            message: 'child',
            task_name: 'Child test',
          },
        }
      : null;
  if (step === 0)
    return {
      name: 'write_plan',
      input: {
        title: 'Delegate once',
        body: 'Actual child reads and writes once',
        steps: [
          { id: 'delegate', title: 'Delegate and wait' },
          ...(f.multiple ? [{ id: 'verify', title: 'Verify with a second child' }] : []),
        ],
      },
    };
  const planRecord = await f.record('plan.current');
  if (!planRecord)
    throw new Error(
      `plan_missing:${JSON.stringify((await f.store.listExecutions('s')).map((e) => ({ definitionId: e.definitionId, status: e.status, result: e.result })))}`,
    );

  if (f.scenario === 'pending_job') {
    if (step === 1)
      return {
        name: 'exec_command',
        input: { cmd: 'printf forbidden > forbidden.txt', background: true },
      };
    return null;
  }
  if (step === 1)
    return {
      name: 'request_plan_review',
      input: {},
    };
  if (step === 2)
    return {
      name: 'update_plan_progress',
      input: { step_id: 'delegate', status: 'running' },
    };
  if (f.multiple) {
    if (step === 3)
      return {
        name: 'update_plan_progress',
        input: { step_id: 'verify', status: 'running' },
      };
    if (step === 4 || step === 5)
      return {
        name: 'spawn_agent',
        input: { message: 'Check the task', task_name: `Plan child ${step}` },
      };
    if (f.scenario === 'multiple_receipts' && (step === 6 || step === 7)) {
      const results = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === f.childDefinition && e.status === 'succeeded',
      );
      return {
        name: 'update_plan_progress',
        input: {
          execution_id: results[step - 6]!.id,
          step_id: step === 6 ? 'delegate' : 'verify',
          status: 'completed',
        },
      };
    }
    return null;
  }
  if (step === 3)
    return {
      name: 'spawn_agent',
      input: {
        message: 'child',
        task_name: 'Child test',
      },
    };
  if (step === 4 && ['approved', 'next'].includes(f.scenario)) {
    const executions = await f.store.listExecutions('s');
    const target = executions.find(
      (e) => e.definitionId === 'task.spawn' && e.status === 'succeeded',
    );
    if (!target) throw new Error('parent_task_not_dispatched');
    return {
      name: 'update_plan_progress',
      input: {
        step_id: 'delegate',
        status: 'completed',
        execution_id: target.id,
      },
    };
  }
  return null;
}
async function delegateApprovals(f: Fixture) {
  expect(f.normal.filter((row) => row.model === 'child')).toHaveLength(0);
  await f.approvePlan();
}
test('pending single-Run planning defeats current Full Task and ordinary Job with zero child or physical start', async () => {
  for (const scenario of ['pending_task', 'pending_job'] as const) {
    const f = await fixture(scenario);
    try {
      await f.submit();
      if (scenario === 'pending_job' && process.platform !== 'darwin') {
        const rejected = await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
        expect(rejected).toMatchObject({
          status: 'rejected',
          receipt: { reason: 'shell_platform_unqualified' },
        });
        expect(await f.store.listExecutions('s')).toEqual([]);
        expect(existsSync(join(f.workspace, 'forbidden.txt'))).toBe(false);
        continue;
      }
      const run = await f.done();
      expect(run).toMatchObject({
        status: 'failed',
        isActive: false,
        reason: 'necessary_condition_unsatisfied',
      });
      expect(run.requirements.some((ref) => ref.requirementId === 'plan.required')).toBe(true);
      // pending_job writes a plan before attempting the blocked command.
      expect(f.normal, scenario).toHaveLength(scenario === 'pending_job' ? 3 : 2);
      const denied = (await f.store.listExecutions('s')).find(
        (execution) =>
          execution.definitionId === (scenario === 'pending_task' ? 'task.spawn' : 'shell.execute'),
      )!;
      expect(denied).toBeDefined();
      expect(denied.status).toBe('failed');
      expect(denied.authorization?.dispatched).toBe(false);
      expect(f.normal.filter((row) => row.model === 'child')).toHaveLength(0);
      expect(
        (await f.store.listExecutions('s')).filter((e) => e.childSessionId !== null),
      ).toHaveLength(0);
      expect(existsSync(join(f.workspace, 'forbidden.txt'))).toBe(false);
      if (scenario === 'pending_job')
        expect(
          (await f.store.listExecutions('s')).some(
            (e) => e.kind === 'job' && e.definitionId === 'shell.command',
          ),
        ).toBe(false);
    } finally {
      await f.close();
    }
  }
}, 15000);
test('business plan approval under current Full permits ordinary child read/write without adding a Task/carrier permission ceiling', async () => {
  const f = await fixture('approved');
  try {
    await f.submit();
    await delegateApprovals(f);
    const parent = await f.done();
    expect(parent.status).toBe('completed');
    expect(readFileSync(join(f.workspace, 'child.txt'), 'utf8')).toBe('original child effect');
    const carrier = (await f.store.listExecutions('s')).find(
      (e) => e.definitionId === 'agent/worker',
    )!;
    const child = (await f.store.getView(carrier.childSessionId!)).runs[0]!;
    expect(child.status).toBe('completed');
    expect(child.configuration).toMatchObject({
      snapshot: { configuration: { planning: { intent: null, requirePlan: false } } },
    });
    expect(child.requirements).toEqual(
      parent.requirements.filter((ref) => ref.requirementId === 'plan.required'),
    );
    expect(
      await f.store.getExtensionRecord({
        sessionId: child.sessionId,
        extensionId: planningExtensionId,
        key: `run/${child.id}/plan.required`,
      }),
    ).toBeNull();
    const childModel = (await f.store.listExecutions(child.sessionId)).find(
      (e) => e.kind === 'model',
    )!;
    const originalInput = await f.runtime.readModelInput({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'user',
      sessionId: child.sessionId,
      executionId: childModel.id,
    });
    const sources = originalInput.metadata.context?.sources;
    const baseSourceIds = [
      'agent:child-role',
      'agent:contract',
      'agent:environment',
      `${planningExtensionId}:runtime:${child.id}`,
      'skills.catalogue.builtin',
    ];
    expect(sources?.map((source) => source.id)).toEqual(baseSourceIds);
    expect(sources?.filter((source) => !baseSourceIds.includes(source.id))).toHaveLength(0);
    const cards = (await f.client.listInteractions('s', { storeId: f.expectedStoreId }))
      .interactions;
    expect(cards.filter((card) => card.kind === 'plan_review')).toHaveLength(1);
    expect(cards.filter((card) => card.kind === 'approval')).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 15000);
test('child dispatch retains parent Planning AND current custom task-review or default trust denial', async () => {
  for (const scenario of ['ask', 'untrusted'] as const) {
    const f = await fixture(scenario);
    try {
      await f.submit();
      await delegateApprovals(f);
      if (scenario === 'ask') {
        const card = await f.card('approval');
        expect(card.definitionId).toBe('files.write');
        expect(card.sessionId).not.toBe('s');
        expect(existsSync(join(f.workspace, 'child.txt'))).toBe(false);
        await f.approve('files.write');
        expect(f.reviews).toHaveLength(0);
      }
      await f.done();
      expect(existsSync(join(f.workspace, 'child.txt'))).toBe(scenario === 'ask');
      const carrier = (await f.store.listExecutions('s')).find(
        (e) => e.definitionId === 'agent/worker',
      )!;
      const write = (await f.store.listExecutions(carrier.childSessionId!)).find(
        (e) => e.definitionId === 'files.write',
      )!;
      expect(write.status).toBe(scenario === 'ask' ? 'succeeded' : 'failed');
    } finally {
      await f.close();
    }
  }
}, 20000);
test('original parent head/proof drift during custom child task-review refuses dispatch and next default Run cannot borrow approval', async () => {
  for (const scenario of ['head_drift', 'proof_drift'] as const) {
    const f = await fixture(scenario);
    try {
      await f.submit();
      await delegateApprovals(f);
      const card = await f.card('approval');
      expect(card.definitionId).toBe('files.write');
      expect(f.reviews).toHaveLength(0);
      const db = new Database(join(f.profile.profilePath, 'core.db'));
      try {
        db.run('PRAGMA busy_timeout=100');
        if (scenario === 'head_drift') {
          const pointer = (await f.record('plan.current'))!.value as Record<string, Json>;
          pointer.digest = '0'.repeat(64);
          db.run(
            "UPDATE extension_record SET json=?,revision=revision+1 WHERE extension_id=? AND scope_id='s' AND key='plan.current'",
            [JSON.stringify(pointer), planningExtensionId],
          );
        } else
          db.run(
            "UPDATE interaction SET accepted_decision_revision=accepted_decision_revision+1 WHERE kind='plan_review' AND session_id='s'",
          );
      } finally {
        db.close();
      }
      await f.approve('files.write');
      const run = await f.done();
      expect(run).toMatchObject({
        status: 'failed',
        isActive: false,
        reason: 'necessary_condition_unsatisfied',
      });
      const carrier = (await f.store.listExecutions('s')).find(
        (execution) => execution.childSessionId !== null,
      )!;
      // Observe the original child's approved attempt through its real terminal boundary.
      const write = await until(async () => {
        const execution = await f.store.getExecution(card.executionId);
        return execution &&
          ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
          ? execution
          : null;
      });
      expect(write.sessionId).toBe(carrier.childSessionId!);
      expect(write.status).toBe('failed');
      expect(write.authorization?.dispatched).toBe(false);
      expect(existsSync(join(f.workspace, 'child.txt'))).toBe(false);
    } finally {
      await f.close();
    }
  }
  const f = await fixture('next');
  try {
    await f.submit();
    await delegateApprovals(f);
    expect((await f.done()).status).toBe('completed');
    const prior = (await f.store.listExecutions('s')).filter(
      (e) => e.childSessionId !== null,
    ).length;
    const modelCalls = f.normal.length;
    await f.submit('next');
    const run = await f.done();
    const next = (await f.store.getCommand('next'))!;
    const receipt = next.receipt as { runId: string };
    expect(next).toMatchObject({
      status: 'applied',
      request: { content: 'New task: next' },
    });
    expect(run.id).toBe(receipt.runId);
    expect(run.originCommandId).toBe(next.id);
    expect(run.rootWorkCommandId).toBe('next');
    expect(run).toMatchObject({
      status: 'failed',
      isActive: false,
      reason: 'necessary_condition_unsatisfied',
    });
    expect(f.normal).toHaveLength(modelCalls + 2);
    expect(
      (await f.store.listExecutions('s')).filter((e) => e.childSessionId !== null),
    ).toHaveLength(prior);
  } finally {
    await f.close();
  }
}, 25000);

test('actual child preserves original parent condition read-set and final SQLite CAS rejects unchanged-content head revision drift', async () => {
  const f = await fixture('cas_drift');
  try {
    await f.submit();
    await delegateApprovals(f);
    await f.done();
    expect(f.casExecutionId).not.toBeNull();
    expect(f.casReads).toContain('plan.current');
    const planId = ((await f.record('plan.current'))!.value as { planId: string }).planId;
    expect(
      f.casReads.some((key) => key.includes(`/approval/${encodeURIComponent(planId)}/1`)),
    ).toBe(true);
    expect(existsSync(join(f.workspace, 'child.txt'))).toBe(false);
    const execution = await f.store.getExecution(f.casExecutionId!);
    expect(execution!.status).toBe('failed');
    expect(JSON.stringify(execution!.result)).toContain('requirement_not_satisfied');
  } finally {
    await f.close();
  }
}, 15000);

for (const scenario of ['multiple_receipts', 'multiple_incomplete'] as const)
  test(`observes one plan and approval per completion check with two real children (${scenario})`, async () => {
    const f = await fixture(scenario);
    try {
      await f.submit();
      await f.approvePlan();
      const run = await f.done();
      const completed = scenario === 'multiple_receipts';
      expect(run.status).toBe(completed ? 'completed' : 'failed');
      const planFiles = createPlanFiles(f.profile.profilePath);
      const business = createPlanningValidation(
        { requirePlan: true, completionGuidance: true },
        planFiles,
      );
      const reads: string[] = [];
      const executions: string[] = [];
      const observation: ConditionReadContext = {
        sessionId: 's',
        getRun: (id) => f.runtime.getRun(id),
        async getExecution(id) {
          executions.push(id);
          return publicExecution(await f.store.getExecution(id));
        },
        getInteraction: (interactionId) =>
          f.runtime.getInteraction({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            interactionId,
          }),
        records: {
          get(key) {
            reads.push(key);
            return f.record(key);
          },
        },
        readRunExecutionSafety: (runId) =>
          f.store.readRunExecutionSafety({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            subjectId: 'user',
            runId,
          }),
      };
      const children = (await observation.readRunExecutionSafety!(run.id)).childReceiptIds!;
      expect(children).toHaveLength(2);
      const { planId, key } = (await f.record('plan.current'))!.value as Record<string, string>;
      const approvalKey = `run/${run.id}/approval/${encodeURIComponent(planId!)}/1`;
      const planReads = () =>
        ['plan.current', key, approvalKey].map(
          (record) => reads.filter((k) => k === record).length,
        );
      const context = {
        boundary: {
          sessionId: 's',
          runId: run.id,
          executionId: null,
          kind: null,
          definitionId: null,
          definitionVersion: null,
          attempt: null,
        },
        forRequirement: async () => observation,
      };
      const requirements = run.requirements;
      const evaluations = await business.conditions.evaluate(requirements, 'completion', context);
      expect(evaluations).toMatchObject([{ outcome: completed ? 'satisfied' : 'unsatisfied' }]);
      expect(planReads()).toEqual([1, 1, 1]);
      if (completed) {
        expect(executions).toEqual(expect.arrayContaining(children));
        expect(f.completionRecords).toEqual(
          expect.arrayContaining(['plan.current', key, approvalKey, 'plan.file.publication']),
        );
      } else {
        reads.length = 0;
        executions.length = 0;
        const prepare = () =>
          business.extension.completionGovernance!.prepare({
            runId: run.id,
            requirements,
            evaluations,
            context,
          });
        expect(await prepare()).toMatchObject({ kind: 'continue', key: `plan-receipt:${run.id}` });
        expect(executions).toEqual(expect.arrayContaining(children));
        expect(planReads()).toEqual([1, 1, 1]);

        const plan = (await f.record(key!))!.value as unknown as {
          file: Parameters<typeof planFiles.path>[0];
        };
        writeFileSync(planFiles.path(plan.file), 'Original approved file changed');
        expect((await prepare())?.key).not.toBe(`plan-receipt:${run.id}`);
      }
    } finally {
      await f.close();
    }
  }, 20000);
