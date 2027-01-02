import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { openSqliteStore, resolveProfile } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import {
  type AgentClient,
  ClientError,
  canonicalCallerCommandRequest,
  createClient,
} from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { createPermissionManagement } from '../../../service/src/permission-management';
import { registerProjectlessWorkspace } from '../../electron/projectless-workspace';
import { ScheduledTaskRunner } from '../../electron/scheduled-task-runner';
import { sharedProjectlessWorkspaceId } from '../../src/native-projectless';
import { fakeClient, fixture } from './fixture';

export function registerExecutionTests() {
  test('empty scheduler re-arms without reading the clock zone and picks up the first task', async () => {
    const f = fixture(),
      c = fakeClient(f);
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.deleteScheduledTask(input.id);
    let zoneReads = 0;
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone() {
        zoneReads++;
        return 'UTC';
      },
    });
    function fireTimer() {
      expect(f.timers.size).toBe(1);
      const [id, fire] = f.timers.entries().next().value!;
      f.timers.delete(id);
      fire();
      expect(f.timers.size).toBe(1);
    }
    try {
      runner.start();
      fireTimer();
      expect(zoneReads).toBe(0);
      f.data.saveScheduledTask(input, f.clock.now());
      f.advance(60000);
      fireTimer();
      await runner.tick();
      expect(c.posts).toEqual(['create', 'start']);
      const run = f.data.scheduledTaskRuns()[0]!;
      Object.assign(c.runs.get(run.serviceRunId!)!, { status: 'completed', isActive: false });
      await runner.tick();
      f.data.deleteScheduledTask(input.id);
      const before = zoneReads;
      fireTimer();
      expect(zoneReads).toBe(before);
      expect(c.posts).toEqual(['create', 'start']);
    } finally {
      await runner.stop();
      expect(f.timers.size).toBe(0);
      f.db.close();
    }
  });

  test('an unchanged schedule still observes clock changes and settles paused manual runs', async () => {
    const f = fixture(),
      c = fakeClient(f);
    let zone = 'UTC';
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => zone,
    });
    try {
      runner.start();
      await runner.tick();
      zone = 'Europe/Berlin';
      await runner.tick();
      expect(f.data.scheduledTasks()[0]!.schedule.timeZone).toBe(zone);
      await runner.toggle(f.task.id, false);
      await runner.runNow(f.task.id);
      await runner.tick();
      const run = f.data.scheduledTaskRuns()[0]!;
      expect(run.status).toBe('waiting');
      Object.assign(c.runs.get(run.serviceRunId!)!, { status: 'completed', isActive: false });
      f.advance(86400000);
      await runner.tick();
      expect(f.data.scheduledTaskRuns()[0]!.status).toBe('completed');
      expect(c.posts).toEqual(['create', 'start']);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('scheduler uses host time for writes, listing and clock changes without rewriting old run snapshots', async () => {
    const f = fixture(),
      c = fakeClient(f);
    let zone = 'Asia/Shanghai';
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => zone,
    });
    Object.assign(c.client, {
      listAllWorkspaces: async () => [{ id: 'workspace' }],
      getModelSettings: async () => ({
        models: [{ id: 'fixed', enabled: true, configured: true }],
      }),
    });
    try {
      expect(runner.list().tasks[0]!.schedule.timeZone).toBe('Asia/Shanghai');
      expect(runner.list().tasks[0]!.nextRunAt).toBe(Date.UTC(2026, 9, 16, 1));
      const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
      await runner.save(input, 'update');
      expect(f.data.scheduledTasks()[0]!.schedule.timeZone).toBe('Asia/Shanghai');
      zone = 'UTC';
      expect(runner.list().tasks[0]!.nextRunAt).toBe(Date.UTC(2026, 9, 15, 9));
      runner.start();
      await runner.tick();
      f.advance(60000);
      await runner.tick();
      expect(c.posts).toEqual(['create', 'start']);
      const snapshot = JSON.stringify(f.data.scheduledTaskRuns()[0]!.task);
      zone = 'America/New_York';
      expect(runner.list().tasks[0]!.nextRunAt).toBe(Date.UTC(2026, 9, 15, 13));
      expect(JSON.stringify(f.data.scheduledTaskRuns()[0]!.task)).toBe(snapshot);
      expect(c.posts).toEqual(['create', 'start']);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('a host clock change during observation is applied before claiming another task', async () => {
    const f = fixture(),
      c = fakeClient(f);
    let zone = 'UTC';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.saveScheduledTask({ ...input, id: 'blocker', enabled: false }, f.clock.now());
    f.data.claimScheduledTask('blocker', f.clock.now(), { manual: true, storeId: 'store' });
    const getCommand = c.client.getCommand.bind(c.client);
    c.client.getCommand = async (...args) => {
      await gate;
      return getCommand(...args);
    };
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => zone,
    });
    try {
      runner.start();
      f.advance(60000);
      zone = 'America/New_York';
      release();
      await runner.tick();
      expect(c.posts).toEqual([]);
      const task = f.data.scheduledTasks().find((item) => item.id === 'task')!;
      expect(task.schedule.timeZone).toBe(zone);
      expect(task.nextRunAt).toBe(Date.UTC(2026, 9, 15, 13));
    } finally {
      release();
      await runner.stop();
      f.db.close();
    }
  });

  test('simultaneous claims keep their own clock snapshots while later claims use the new zone', async () => {
    const f = fixture(),
      c = fakeClient(f);
    let zone = 'UTC';
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.saveScheduledTask({ ...input, id: 'later' }, f.clock.now());
    const held = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>();
    const create = c.client.createSession.bind(c.client);
    let calls = 0;
    c.client.createSession = async (...args) => {
      if (++calls === 1) await held.promise;
      else entered.resolve();
      return create(...args);
    };
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => zone,
    });
    try {
      f.advance(60000);
      runner.start();
      await entered.promise;
      expect(f.data.scheduledTaskRuns()).toHaveLength(2);
      zone = 'America/New_York';
      held.resolve();
      await runner.tick();
      expect(c.posts.filter((p) => p === 'start')).toHaveLength(2);
      expect(f.data.scheduledTaskRuns().every((r) => r.task.schedule.timeZone === 'UTC')).toBe(
        true,
      );
      expect(
        f.data
          .scheduledTasks()
          .every((t) => t.schedule.timeZone === zone && t.nextRunAt === Date.UTC(2026, 9, 15, 13)),
      ).toBe(true);
    } finally {
      held.resolve();
      await runner.stop();
      f.db.close();
    }
  });

  test('saved effort is frozen into each scheduled request and later edits do not change its digest', async () => {
    const f = fixture(),
      c = fakeClient(f),
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.saveScheduledTask({ ...input, reasoningEffort: 'high' }, f.clock.now());
    let dispatched: Parameters<AgentClient['startRun']>[1] | undefined;
    const start = c.client.startRun.bind(c.client);
    c.client.startRun = async (session, request) => {
      dispatched = structuredClone(request);
      return start(session, request);
    };
    try {
      runner.start();
      await runner.runNow('task');
      expect(dispatched?.reasoningEffort).toBe('high');
      const original = runner.list().runs[0]!;
      expect(f.data.scheduledTaskRuns()[0]!.task.reasoningEffort).toBe('high');
      f.data.saveScheduledTask({ ...input, reasoningEffort: 'low' }, f.clock.now());
      expect(f.data.scheduledTaskRuns()[0]!.task.reasoningEffort).toBe('high');
      expect(f.data.scheduledTasks()[0]!.reasoningEffort).toBe('low');
      expect(c.commands.get(original.startCommandId)!.requestDigest).toBe(
        createHash('sha256').update(canonicalCallerCommandRequest(dispatched!)).digest('hex'),
      );
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test.each([
    'manual',
    'automatic',
  ] as const)('%s run applies the saved permission before starting and does not apply a concurrent edit', async (trigger) => {
    const f = fixture(),
      c = fakeClient(f),
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.saveScheduledTask({ ...input, permissionMode: 'accept_edits' }, f.clock.now());
    c.client.getPermissionMode = async (sessionId) => {
      c.posts.push('read permission');
      f.data.saveScheduledTask({ ...input, permissionMode: 'auto' }, f.clock.now());
      return {
        storeId: 'store',
        sessionId,
        scopeSessionId: sessionId,
        mode: 'accept_edits',
        defaultMode: 'accept_edits',
        revision: '0',
        defaultRevision: '10',
      };
    };
    c.client.setPermissionMode = async (sessionId, request) => {
      c.posts.push('set permission');
      expect(sessionId).toBe(f.data.scheduledTaskRuns()[0]!.sessionId);
      expect(request).toMatchObject({
        expectedStoreId: 'store',
        mode: 'accept_edits',
        ifRevision: '0',
        ifDefaultRevision: '10',
        makeDefault: false,
      });
      return {
        kind: 'permission.mode',
        state: 'applied',
        commandId: request.commandId,
        receipt: {
          status: 'applied',
          mode: request.mode,
          makeDefault: false,
          revision: '11',
          defaultRevision: '10',
        },
      };
    };
    try {
      if (trigger === 'automatic') f.advance(60000);
      runner.start();
      if (trigger === 'automatic') await runner.tick();
      else await runner.runNow('task');
      expect(c.posts).toEqual(['create', 'read permission', 'set permission', 'start']);
      expect(f.data.scheduledTaskRuns()[0]!.task.permissionMode).toBe('accept_edits');
      expect(f.data.scheduledTasks()[0]!.permissionMode).toBe('auto');
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test.each([
    'failed',
    'outcome_unknown',
  ] as const)('a %s permission receipt records why the scheduled run did not start', async (state) => {
    const f = fixture(),
      c = fakeClient(f),
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.saveScheduledTask({ ...input, permissionMode: 'auto' }, f.clock.now());
    c.client.getPermissionMode = async (sessionId) => ({
      storeId: 'store',
      sessionId,
      scopeSessionId: sessionId,
      mode: 'full',
      defaultMode: 'full',
      revision: '0',
      defaultRevision: '10',
    });
    c.client.setPermissionMode = async (_sessionId, { commandId }) => {
      c.posts.push('set permission');
      return state === 'failed'
        ? { kind: 'permission.mode', state, commandId, receipt: { status: state } }
        : { kind: 'permission.mode', state, commandId, receipt: { status: state } };
    };
    try {
      runner.start();
      await runner.runNow('task');
      await runner.tick();
      expect(c.posts).toEqual(['create', 'set permission']);
      expect(runner.list().runs[0]).toMatchObject({
        status: 'failed',
        error: state === 'failed' ? 'scheduled_permission_failed' : 'scheduled_permission_unknown',
        settlementVersion: 1,
      });
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('save rejects an effort outside the current model choices without changing persisted tasks', async () => {
    const f = fixture(),
      c = fakeClient(f),
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    Object.assign(c.client, {
      listAllWorkspaces: async () => [{ id: 'workspace' }],
      getModelSettings: async () => ({
        models: [
          {
            id: 'fixed',
            enabled: true,
            configured: true,
            reasoningEffort: 'low',
            reasoningEffortChoices: ['low', 'high'],
          },
        ],
      }),
    });
    try {
      await runner.save({ ...input, reasoningEffort: 'high' }, 'update');
      const before = JSON.stringify(f.data.scheduledTasks());
      await expect(runner.save({ ...input, reasoningEffort: 'ultar' }, 'update')).rejects.toThrow(
        'scheduled_reasoning_effort_unavailable',
      );
      expect(JSON.stringify(f.data.scheduledTasks())).toBe(before);
      expect(c.posts).toEqual([]);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('due work snapshots IDs before effects, waits for real Run, avoids overlap, uses fresh sessions and one timer', async () => {
    const f = fixture(),
      c = fakeClient(f),
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    try {
      runner.start();
      await runner.tick();
      expect(c.posts).toEqual([]);
      expect(f.timers.size).toBe(1);
      f.advance(60000);
      await Promise.all([runner.tick(), runner.tick()]);
      expect(c.posts).toEqual(['create', 'start']);
      expect(runner.list().runs[0]!.status).toBe('waiting');
      await expect(runner.runNow('task')).rejects.toThrow('scheduled_task_not_started');
      expect(c.posts).toHaveLength(2);
      const original = runner.list().runs[0]!;
      Object.assign(c.runs.get(original.serviceRunId!)!, { status: 'completed', isActive: false });
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('completed');
      await runner.runNow('task');
      expect(c.posts).toHaveLength(4);
      expect(new Set(runner.list().runs.map((run) => run.sessionId)).size).toBe(2);
      expect(f.timers.size).toBe(1);
    } finally {
      await runner.stop();
      expect(f.timers.size).toBe(0);
      f.db.close();
    }
  });

  test('lost start receipt and restart reconcile original IDs with GET only, observing failure honestly', async () => {
    const f = fixture(),
      c = fakeClient(f);
    const start = c.client.startRun.bind(c.client);
    c.client.startRun = async (...args) => {
      await start(...args);
      throw Error('physical_response_lost');
    };
    let runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
    });
    try {
      runner.start();
      await runner.tick();
      await runner.runNow('task');
      expect(runner.list().runs[0]!.status).toBe('unknown');
      await runner.stop();
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
      runner.start();
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('waiting');
      expect(c.posts).toHaveLength(2);
      const run = runner.list().runs[0]!;
      Object.assign(c.runs.get(run.serviceRunId!)!, { status: 'failed', isActive: false });
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('failed');
      expect(c.posts).toHaveLength(2);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('confirmed progress and completion clear stale read errors without replaying an occurrence', async () => {
    const f = fixture(),
      c = fakeClient(f);
    const start = c.client.startRun.bind(c.client);
    c.client.startRun = async (...args) => {
      await start(...args);
      throw new ClientError('network_outcome_unknown');
    };
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
    });
    try {
      runner.start();
      await runner.tick();
      await runner.runNow('task');
      expect(runner.list().runs[0]).toMatchObject({
        status: 'unknown',
        error: 'network_outcome_unknown',
      });
      await runner.tick();
      const original = runner.list().runs[0]!;
      expect(original.status).toBe('waiting');
      expect(original.error).toBeUndefined();
      await expect(runner.runNow('task')).rejects.toThrow('scheduled_task_not_started');
      Object.assign(c.runs.get(original.serviceRunId!)!, { status: 'completed', isActive: false });
      const getView = c.client.getView.bind(c.client);
      c.client.getView = async () => {
        throw new ClientError('network_outcome_unknown');
      };
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('unknown');
      await expect(runner.runNow('task')).rejects.toThrow('scheduled_task_not_started');
      c.client.getView = getView;
      await runner.tick();
      expect(runner.list().runs[0]).toMatchObject({ status: 'completed', settlementVersion: 1 });
      expect(runner.list().runs[0]!.error).toBeUndefined();
      const stored = f.db.query('SELECT state FROM scheduled_task_runs').get() as { state: string };
      expect(JSON.parse(stored.state)).not.toHaveProperty('error');
      expect(c.posts).toEqual(['create', 'start']);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('crash after claim before POST and foreign store never replay or launch work', async () => {
    const f = fixture(),
      c = fakeClient(f);
    f.data.claimScheduledTask('task', f.clock.now(), { manual: true, storeId: 'store' });
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
    });
    try {
      runner.start();
      await runner.tick();
      await expect(runner.runNow('task')).rejects.toThrow('scheduled_task_not_started');
      expect(runner.list().runs[0]!.status).toBe('unknown');
      expect(c.posts).toEqual([]);
      (c.client as unknown as { serverInfo: { storeId: string } }).serverInfo.storeId = 'foreign';
      f.advance(86400000);
      await runner.tick();
      expect(c.posts).toEqual([]);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('projectless runs without a shared workspace identity cannot be resumed', async () => {
    const f = fixture();
    const c = fakeClient(f);
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
    });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    try {
      f.data.saveScheduledTask({ ...input, workspaceId: null }, f.clock.now());
      f.data.claimScheduledTask(f.task.id, f.clock.now(), { manual: true });
      f.db.exec("UPDATE scheduled_task_runs SET state=json_remove(state,'$.workspaceId')");
      expect(() => runner.list()).toThrow('scheduled_task_invalid');
      expect(c.posts).toEqual([]);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('a conflicting projectless directory is reported without creating a session or starting a run', async () => {
    const f = fixture(),
      c = fakeClient(f),
      root = mkdtempSync(join(tmpdir(), 'scheduled-projectless-')),
      projectlessRoot = join(root, 'projectless');
    writeFileSync(projectlessRoot, 'not a directory');
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
      projectlessRoot,
    });
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    f.data.saveScheduledTask({ ...input, workspaceId: null }, f.clock.now());
    Object.assign(c.client, { listAllWorkspaces: async () => [] });
    try {
      runner.start();
      await runner.runNow(f.task.id);
      expect(c.posts).toEqual([]);
      expect(runner.list().runs[0]).toMatchObject({
        status: 'failed',
        error: 'scheduled_projectless_unavailable',
        settlementVersion: 1,
      });
    } finally {
      await runner.stop();
      f.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const protocol of ['fixed-model', 'responses'] as const) {
    test(`actual ${protocol} Service and AgentClient create independent scheduled sessions and complete ordinary Runs`, async () => {
      const requests: { path: string; body: Record<string, unknown> }[] = [];
      const provider =
        protocol === 'responses'
          ? Bun.serve({
              hostname: '127.0.0.1',
              port: 0,
              async fetch(incoming) {
                const path = new URL(incoming.url).pathname;
                requests.push({ path, body: (await incoming.json()) as Record<string, unknown> });
                if (path !== '/v1/responses')
                  return new Response('unexpected endpoint', { status: 404 });
                const id = `message-${requests.length}`;
                const events = [
                  {
                    type: 'response.created',
                    response: {
                      id: `response-${requests.length}`,
                      created_at: 1,
                      model: 'scheduled-mock',
                    },
                  },
                  {
                    type: 'response.output_item.added',
                    output_index: 0,
                    item: { type: 'message', id, role: 'assistant', content: [] },
                  },
                  {
                    type: 'response.output_text.delta',
                    item_id: id,
                    output_index: 0,
                    content_index: 0,
                    delta: 'Scheduled Responses answer',
                  },
                  {
                    type: 'response.output_item.done',
                    output_index: 0,
                    item: {
                      type: 'message',
                      id,
                      role: 'assistant',
                      content: [
                        {
                          type: 'output_text',
                          text: 'Scheduled Responses answer',
                          annotations: [],
                        },
                      ],
                    },
                  },
                  {
                    type: 'response.completed',
                    response: { usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } },
                  },
                ];
                return new Response(
                  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
                  { headers: { 'content-type': 'text/event-stream' } },
                );
              },
            })
          : undefined;
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'scheduled-service-'))),
        dataRoot = join(root, 'data');
      const store = await openSqliteStore({ dataRoot, profile: 'test' }),
        paths = resolveProfile({ dataRoot, profile: 'test' });
      const runtime = createRuntime({
        store,
        artifacts: createArtifactStore({ profile: { dataRoot, profile: 'test' }, store }),
        modelId: 'fixed',
        model: provider
          ? createSdkModelAdapter({
              models: new Map([
                [
                  'fixed',
                  createCompatibleModelBinding({
                    baseURL: `http://127.0.0.1:${provider.port}/v1`,
                    modelId: 'scheduled-mock',
                    protocol: 'responses',
                    apiKey: 'local-fixture-only',
                  }),
                ],
              ]),
            })
          : createFixedModel([
              [
                { type: 'text_delta', text: 'Scheduled answer' },
                { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } },
              ],
            ]),
        permissions: {
          async authorize() {
            return { allowed: true, revision: '1' };
          },
        },
      });
      const profile = {
        dataRoot: realpathSync(dataRoot),
        name: 'test',
        accessKey: paths.profileAccessKey,
      };
      const readonly = async (): Promise<never> => {
        throw new AgentError('fixture_readonly');
      };
      const service = await startService({
        runtime,
        profile,
        buildId: 'test',
        subjectId: 'owner',
        permissionManagement: createPermissionManagement({ runtime, profile: paths }),
        configurationManagement: {
          async readModels(input) {
            if (input.scope !== 'user' || input.workspaceId !== undefined)
              throw new AgentError('model_settings_user_scope_required');
            return {
              storeId: (await store.getMetadata()).storeId,
              scope: 'user',
              readSet: null,

              models: [
                {
                  id: 'fixed',
                  enabled: true,
                  configured: true,
                  provider: 'fixture',
                  model: 'fixed',
                  diagnostics: [],
                },
              ],
              errors: [],
            };
          },
          read: readonly,
          updateModels: readonly,
          readProviders: readonly,
          discoverProviders: readonly,
          updateProviders: readonly,
          patch: readonly,
          repair: readonly,
          putCredential: readonly,
          revokeCredential: readonly,
          getMutation: readonly,
        },
      });
      const client = createClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: { profile, apiMajor: 1, requiredCapabilities: ['sessions', 'commands'] },
      });
      await client.connect();
      const storeId = client.serverInfo!.storeId!,
        f = fixture(storeId);
      const projectlessRoot = join(root, 'projectless');
      const runner = new ScheduledTaskRunner(client, f.data, {
        clock: f.clock,
        timeZone: () => 'UTC',
        projectlessRoot,
      });
      try {
        if (protocol === 'fixed-model') {
          await client.createWorkspace({
            expectedStoreId: storeId,
            id: 'workspace',
            rootUri: pathToFileURL(root).href,
            name: 'Disposable',
          });
          for (let i = 0; i < 201; i++)
            await client.createWorkspace({
              expectedStoreId: storeId,
              id: `earlier-${i}`,
              rootUri: pathToFileURL(join(root, `earlier-${i}`)).href,
              name: `Earlier project ${i}`,
            });
          expect((await client.listWorkspaces()).some((item) => item.id === 'workspace')).toBe(
            false,
          );
          expect(await client.listAllWorkspaces()).toHaveLength(202);
        }
        const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
        f.data.deleteScheduledTask('task');
        expect(runner.list().tasks).toHaveLength(0);
        const workspaceId = provider ? null : input.workspaceId;
        const saved = await runner.save({ ...input, id: undefined, workspaceId }, 'create');
        expect(saved.tasks[0]!.workspaceId).toBe(workspaceId);
        if (provider) {
          expect(await client.listAllWorkspaces()).toEqual([]);
          expect(existsSync(projectlessRoot)).toBe(false);
        }
        const taskId = saved.tasks[0]!.id;
        expect(saved.tasks[0]!.permissionMode).toBe('auto');
        expect(runner.list().tasks).toHaveLength(1);
        if (protocol === 'fixed-model') {
          await runner.save({ ...input, id: taskId, name: 'Updated task' }, 'update');
          await runner.toggle(taskId, false);
          expect(runner.list().tasks[0]!.enabled).toBe(false);
          await runner.toggle(taskId, true);
          expect(runner.list().tasks[0]!.enabled).toBe(true);
          expect(runner.list().tasks[0]!.name).toBe('Updated task');
          expect(runner.list().tasks[0]!.permissionMode).toBe('auto');
          await runner.save({ ...input, id: taskId, permissionMode: 'accept_edits' }, 'update');
        }
        runner.start();
        await runner.tick();
        await Promise.all([
          runner.runNow(taskId),
          ...(provider
            ? [
                registerProjectlessWorkspace(
                  client,
                  projectlessRoot,
                  {
                    sessionId: '8ed0c9a1-4703-4e58-98c6-574fd85176c2',
                    workspaceId: sharedProjectlessWorkspaceId,
                    expectedStoreId: storeId,
                  },
                  () => {},
                ),
              ]
            : []),
        ]);
        const deadline = Date.now() + 10000;
        while (
          !['completed', 'failed'].includes(runner.list().runs[0]!.status) &&
          Date.now() < deadline
        ) {
          await Bun.sleep(10);
          await runner.tick();
        }
        const run = runner.list().runs[0]!;
        expect(run.status).toBe('completed');
        expect(run.serviceRunId).toBeDefined();
        const actual = await client.getRun(run.serviceRunId!);
        expect(actual.originCommandId).toBe(run.startCommandId);
        expect(actual.sessionId).toBe(run.sessionId);
        const view = await client.getView(run.sessionId);
        expect(view.session.workspaceId).toBe(workspaceId ?? sharedProjectlessWorkspaceId);
        expect(view.session.parentSessionId).toBeNull();
        const permission = await client.getPermissionMode(run.sessionId, { storeId });
        expect(permission.mode).toBe(protocol === 'fixed-model' ? 'accept_edits' : 'auto');
        expect(permission.defaultMode).toBe('auto');
        expect(permission.revision).not.toBe('0');
        expect(permission.defaultRevision).toBe('0');
        expect(
          (await client.getWorkspaceTrust(view.session.workspaceId, { storeId })).trusted,
        ).toBe(false);
        if (provider) {
          expect(requests).toHaveLength(1);
          expect(requests[0]!.path).toBe('/v1/responses');
          expect(requests[0]!.body.model).toBe('scheduled-mock');
          expect(requests[0]!.body.stream).toBe(true);
          expect(requests[0]!.body.store).toBe(false);
          expect(JSON.stringify(requests[0]!.body.input)).toContain('Exact prompt 中文🙂');
          expect(JSON.stringify(view)).toContain('Scheduled Responses answer');
          f.advance(60000);
          await runner.tick();
          while (
            runner.list().runs.some((item) => !['completed', 'failed'].includes(item.status)) &&
            Date.now() < deadline
          ) {
            await Bun.sleep(10);
            await runner.tick();
          }
          const history = runner.list().runs;
          expect(history).toHaveLength(2);
          expect(history.every((item) => item.status === 'completed')).toBe(true);
          expect(new Set(history.map((item) => item.sessionId)).size).toBe(2);
          expect(new Set(history.map((item) => item.serviceRunId)).size).toBe(2);
          const workspaces = await client.listAllWorkspaces();
          expect(workspaces).toHaveLength(1);
          const [workspace] = workspaces;
          const directory = join(projectlessRoot, 'shared');
          expect(workspace).toMatchObject({
            id: sharedProjectlessWorkspaceId,
            rootUri: pathToFileURL(directory).href,
          });
          expect(realpathSync(directory)).toBe(directory);
          expect(readdirSync(projectlessRoot)).toEqual(['shared']);
          for (const entry of history)
            expect((await client.getView(entry.sessionId)).session.workspaceId).toBe(workspace!.id);
          expect(requests.map((item) => item.path)).toEqual(['/v1/responses', '/v1/responses']);
          expect(JSON.stringify(requests[1]!.body.input)).not.toContain(
            'Scheduled Responses answer',
          );
        }
      } finally {
        await runner.stop();
        client.disposeNetwork();
        await service.close();
        f.db.close();
        provider?.stop(true);
        rmSync(root, { recursive: true, force: true });
      }
    }, 20000);
  }

  test('lost creation response remains unknown after restart and never invents a start', async () => {
    const f = fixture(),
      c = fakeClient(f);
    const create = c.client.createSession.bind(c.client);
    c.client.createSession = async (...args) => {
      await create(...args);
      throw Error('response_lost');
    };
    let runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
    });
    try {
      runner.start();
      await runner.tick();
      await runner.runNow('task');
      expect(runner.list().runs[0]!.status).toBe('unknown');
      await runner.stop();
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
      runner.start();
      await runner.tick();
      await expect(runner.runNow('task')).rejects.toThrow('scheduled_task_not_started');
      expect(runner.list().runs[0]!.status).toBe('unknown');
      expect(c.posts).toEqual(['create']);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('shutdown during creation waits for settlement and prevents the subsequent start POST', async () => {
    const f = fixture(),
      c = fakeClient(f);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const create = c.client.createSession.bind(c.client);
    c.client.createSession = async (...args) => {
      const result = await create(...args);
      await gate;
      return result;
    };
    const runner = new ScheduledTaskRunner(c.client, f.data, {
      clock: f.clock,
      timeZone: () => 'UTC',
    });
    try {
      runner.start();
      await runner.tick();
      const work = runner.runNow('task');
      const stop = runner.stop();
      release();
      await Promise.all([work, stop]);
      expect(c.posts).toEqual(['create']);
      expect(runner.list().runs[0]!).toMatchObject({
        status: 'failed',
        error: 'scheduled_stopped_before_start',
      });
      expect(f.data.scheduledTaskRuns()[0]!.settlementVersion).toBe(1);
      expect(f.timers.size).toBe(0);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('wrong original request digest cannot be reported as success', async () => {
    const f = fixture(),
      c = fakeClient(f),
      runner = new ScheduledTaskRunner(c.client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    try {
      runner.start();
      await runner.tick();
      await runner.runNow('task');
      const run = runner.list().runs[0]!;
      c.commands.get(run.startCommandId)!.requestDigest = 'a'.repeat(64);
      c.runs.get(run.serviceRunId!)!.status = 'completed';
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('unknown');
      expect(c.posts).toHaveLength(2);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });

  test('actual scheduled Service Run waits for ordinary approval and completes only after original-session answer', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'scheduled-approval-'))),
      dataRoot = join(root, 'data');
    const store = await openSqliteStore({ dataRoot, profile: 'test' });
    let effects = 0;
    const model = createFixedModel([
      [
        { type: 'tool_call', id: 'call', name: 'fixture.effect', arguments: '{}' },
        { type: 'finish', reason: 'tool_calls', usage: { inputTokens: 1, outputTokens: 1 } },
      ],
      [{ type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }],
    ]);
    const runtime = createRuntime({
      store,
      model,
      modelId: 'fixed',
      permissions: {
        async authorize(request) {
          return request.kind === 'tool'
            ? {
                allowed: false,
                revision: 'policy-1',
                approval: {
                  request: { title: 'Approve original scheduled tool', input: request.input },
                },
              }
            : { allowed: true, revision: 'policy-1' };
        },
      },
      extensions: [
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          tools: [
            {
              id: 'fixture.effect',
              version: '1',
              description: 'Increment fixture count after explicit approval',
              inputSchema: { type: 'object' },
              async execute() {
                effects++;
                return { outcome: 'succeeded', content: 'approved' };
              },
            },
          ],
        },
      ],
    });
    const profile = {
      dataRoot: realpathSync(dataRoot),
      name: 'test',
      accessKey: resolveProfile({ dataRoot, profile: 'test' }).profileAccessKey,
    };
    const service = await startService({
      runtime,
      profile,
      permissionManagement: createPermissionManagement({
        runtime,
        profile: resolveProfile({ dataRoot, profile: 'test' }),
      }),
      buildId: 'scheduled-approval',
      subjectId: 'owner',
    });
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      expected: {
        profile,
        apiMajor: 1,
        requiredCapabilities: ['sessions', 'commands', 'interactions'],
      },
    });
    await client.connect();
    const storeId = client.serverInfo!.storeId!,
      f = fixture(storeId),
      runner = new ScheduledTaskRunner(client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
    try {
      await client.createWorkspace({
        expectedStoreId: storeId,
        id: 'workspace',
        rootUri: pathToFileURL(root).href,
        name: 'Disposable',
      });
      runner.start();
      await runner.tick();
      await runner.runNow('task');
      const sessionId = runner.list().runs[0]!.sessionId;
      let page = await client.listInteractions(sessionId, { storeId, state: 'pending' });
      const deadline = Date.now() + 10000;
      while (!page.interactions.some((item) => item.kind === 'approval') && Date.now() < deadline) {
        await Bun.sleep(10);
        page = await client.listInteractions(sessionId, { storeId, state: 'pending' });
      }
      const approval = page.interactions.find((item) => item.kind === 'approval')!;
      expect(approval).toBeDefined();
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('waiting');
      expect(effects).toBe(0);
      // Opening the recorded original Session reads its unchanged ordinary interaction.
      const opened = await client.getView(sessionId);
      expect(opened.session.id).toBe(sessionId);
      expect(opened.runs[0]!.status).toBe('waiting_interaction');
      await expect(runner.runNow('task')).rejects.toThrow('scheduled_task_not_started');
      expect(runner.list().runs).toHaveLength(1);
      expect(effects).toBe(0);
      await client.answerInteraction(sessionId, approval.id, {
        expectedStoreId: storeId,
        commandId: 'approve-scheduled',
        expectedRevision: approval.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      await runtime.waitForCommand(runner.list().runs[0]!.startCommandId, { timeoutMs: 5000 });
      await runner.tick();
      expect(runner.list().runs[0]!.status).toBe('completed');
      expect(effects).toBe(1);
      expect(model.requests).toHaveLength(2);
      expect(
        (await client.getInteraction(sessionId, approval.id, { storeId })).acceptedDecisionRevision,
      ).toBe('2');
    } finally {
      await runner.stop();
      client.disposeNetwork();
      await service.close();
      f.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);

  test('creation rejection releases its private intent, while start rejection keeps creation completed', async () => {
    for (const phase of ['create', 'start'] as const) {
      const f = fixture(),
        c = fakeClient(f);
      const failure = async (): Promise<never> => {
        throw new ClientError('rejected', 'rejected', 400, {
          code: 'rejected',
          message: 'rejected',
          scope: 'request',
          requestId: 'fixture',
          retryable: false,
        });
      };
      if (phase === 'create') c.client.createSession = failure;
      else c.client.startRun = failure;
      const runner = new ScheduledTaskRunner(c.client, f.data, {
        clock: f.clock,
        timeZone: () => 'UTC',
      });
      try {
        runner.start();
        await runner.tick();
        await runner.runNow('task');
        const run = runner.list().runs[0]!;
        expect(run.status).toBe('failed');
        expect(run.settlementVersion).toBe(1);
        expect(f.creations.get(run.createCommandId)!.phase).toBe(
          phase === 'create' ? 'rejected' : 'created',
        );
      } finally {
        await runner.stop();
        f.db.close();
      }
    }
  });
}
