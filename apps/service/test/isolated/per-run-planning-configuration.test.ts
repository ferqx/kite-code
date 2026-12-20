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
import { createRuntime } from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import type { PermissionMode } from '@kite-ai/agent/permissions';
import { planningExtensionId } from '@kite-ai/agent/planning';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { readBusinessRunInputs } from '../../src/planning-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const intent = {
  extensionId: planningExtensionId,
  definitionVersion: '1',
  input: { mode: 'plan' },
};
type ToolCall = { name: string; input: Json };
type Call = ToolCall | ToolCall[] | null;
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
  script: (step: number, f: Fixture) => Promise<Call>,
  customTaskReview = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-service-per-run-plan-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'original.txt'), 'original Chinese 中文');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'plan' });
  privateDirectory(profile.profilePath);
  const normal: Record<string, unknown>[] = [];
  const reviews: Record<string, unknown>[] = [];
  let step = 0;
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
      const call: Call = review ? null : await script(step++, f);
      const calls = Array.isArray(call) ? call : call ? [call] : [];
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
            delta: calls.length
              ? {
                  tool_calls: calls.map((tool, index) => ({
                    index,
                    id: `call-${workId}-${step}-${index}`,
                    type: 'function',
                    function: { name: tool.name, arguments: JSON.stringify(tool.input) },
                  })),
                }
              : {
                  content: review
                    ? JSON.stringify({ decision: 'approve_once', reason: 'exact fixture call' })
                    : 'finished',
                },
            finish_reason: null,
          },
        ],
      };
      const finish = {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }],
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
    modelId: 'local',
    models: [
      {
        id: 'local',
        provider: 'compatible',
        model: 'local',
        baseURL: `http://127.0.0.1:${provider.port}/v1`,
        credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
      },
    ],
    tools: [
      { id: 'files.read', definitionVersion: '5' },
      { id: 'files.write', definitionVersion: '3' },
    ],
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
              if (mode === 'auto' && request.definitionId === 'files.write')
                return {
                  allowed: false,
                  revision: 'host-confirm-write',
                  approval: { request: { target: request.input } },
                };
              return { allowed: true, revision: 'fixture-legacy-task-review' };
            },
          },
        }
      : {}),
    permissionPolicy: {
      readPolicy: () => ({
        mode,
        workspaceTrust: trusted,
        revision: `current-policy-${revision}`,
        allowed: [
          { kind: 'model', definitionId: 'local', definitionVersion: '1' },
          { kind: 'tool', definitionId: 'files.read', definitionVersion: '5' },
          { kind: 'tool', definitionId: 'files.write', definitionVersion: '3' },
          ...['planning.read', 'planning.write', 'planning.review', 'planning.update'].map(
            (id) => ({
              kind: 'tool' as const,
              definitionId: id,
              definitionVersion: '1',
            }),
          ),
        ],
      }),
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  const runtime = createRuntime({
    store,
    workspaceSerialLocks,
    permissions: host.permissions!,
    extensions: host.extensions,
    supportsExtensionInputs: host.supportsExtensionInputs,
    resolveRunConfiguration: host.resolveRunConfiguration,
    resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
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
  const applyPolicy = () =>
    initializeLivePermissionFixture({
      runtime,
      profile,
      expectedStoreId,
      subjectId: 'user',
      sessionId: 's',
      workspaceId: 'w',
      mode,
      trusted,
    });
  await applyPolicy();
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
      mode = nextMode;
      trusted = nextTrust;
      revision++;
      await applyPolicy();
    },
    async record(key: string) {
      return store.getExtensionRecord({ sessionId: 's', extensionId: planningExtensionId, key });
    },
    async run() {
      const view = await store.getView('s');
      const command = await store.getCommand(workId);
      const receipt = command?.receipt as Record<string, Json> | null;
      return view.runs.find(
        (run) => run.originCommandId === (receipt?.businessCommandId ?? workId),
      )!;
    },
    async submit(id = 'work', plan: boolean | 'revision' = true) {
      workId = id;
      step = 0;
      return client.startRun('s', {
        expectedStoreId,
        commandId: id,
        kind: 'run.start',
        content: `New task: ${id}`,
        ...(plan
          ? {
              extensionInputs: [
                plan === 'revision' ? { ...intent, input: { mode: plan } } : intent,
              ],
            }
          : {}),
      });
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
    async done(timeoutMs = 8000) {
      await runtime.waitForCommand(workId, { timeoutMs });
      return f.run();
    },
    async close() {
      try {
        await service.close();
      } finally {
        try {
          await runtime.close();
        } finally {
          try {
            await workspaceSerialLocks.close();
          } finally {
            provider.stop(true);
            rmSync(root, { recursive: true, force: true });
          }
        }
      }
    },
  };
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

test('a new independent plan starts without another plan reference; a known plan still needs its original version', async () => {
  const f = await fixture(async (step, f): Promise<Call> => {
    const planId = f.workId === 'beta' ? 'beta' : 'alpha';
    if (step === 0)
      return {
        name: 'write_plan',
        input: {
          plan_id: planId,
          title: planId,
          body: `Plan ${planId}`,
          steps: [{ id: 'one', title: 'Project work' }],
        },
      };
    if (step !== 1 || f.workId === 'reuse-alpha') return null;
    const write = (await f.store.listExecutions('s'))
      .filter((row) => row.definitionId === 'planning.write')
      .at(-1);
    const planRef = (write?.result as { details?: Record<string, Json> } | undefined)?.details
      ?.plan_ref;
    return { name: 'request_plan_review', input: { plan_ref: planRef! } };
  });
  try {
    for (const [id, version] of [
      ['alpha', 1],
      ['beta', 2],
    ] as const) {
      const before = f.normal.length;
      await f.submit(id);
      const card = await f.card('plan_review');
      expect(card.request).toMatchObject({ planId: id, version: String(version) });
      expect(f.normal).toHaveLength(before + 2);
      await f.client.answerInteraction('s', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: `deny-${id}`,
        expectedRevision: card.revision,
        answer: { kind: 'plan_review', decision: 'deny' },
      });
      await f.done();
    }
    await f.submit('reuse-alpha');
    const refused = await f.done();
    const write = (await f.store.listExecutions('s')).find(
      (row) => row.runId === refused.id && row.definitionId === 'planning.write',
    );
    expect(write?.status).toBe('failed');
    expect(JSON.stringify(write?.result)).toContain('plan_version_conflict');
    expect((await f.record('plan.current'))?.value).toMatchObject({ planId: 'beta', version: 2 });
    expect((await f.record('plan/alpha/1'))?.value).toMatchObject({ body: 'Plan alpha' });
  } finally {
    await f.close();
  }
}, 20000);

async function planScript(step: number, f: Fixture): Promise<Call> {
  if (step === 0) return { name: 'read_file', input: { path: 'original.txt' } };
  if (step === 1)
    return {
      name: 'write_file',
      input: { path: 'before.txt', content: 'must be refused' },
    };
  if (step === 2)
    return {
      name: 'write_plan',
      input: {
        plan_id: 'plan',

        title: 'Owned plan',
        body: 'One precise write 中文',
        steps: [{ id: 'a', title: 'Write once' }],
      },
    };

  const planWrite = (await f.store.listExecutions('s'))
    .filter((row) => row.definitionId === 'planning.write' && row.status === 'succeeded')
    .at(-1);
  const planRef = (planWrite?.result as { details?: Record<string, Json> } | undefined)?.details
    ?.plan_ref;

  if (step === 3)
    return {
      name: 'request_plan_review',
      input: { plan_ref: planRef! },
    };
  if (step === 4)
    return {
      name: 'update_plan_progress',
      input: { plan_ref: planRef!, progress_ref: null, step_id: 'a', status: 'running' },
    };
  if (step === 5)
    return {
      name: 'write_file',
      input: { path: 'after.txt', content: 'approved actual effect' },
    };
  if (step === 6) {
    const run = await f.run();
    const write = (await f.store.listExecutions('s')).find(
      (execution) =>
        execution.definitionId === 'files.write' &&
        execution.status === 'succeeded' &&
        execution.runId === run.id,
    );
    if (!write) return null;
    const started = (await f.store.listExecutions('s')).find(
      (row) =>
        row.runId === run.id &&
        row.definitionId === 'planning.update' &&
        row.status === 'succeeded',
    );
    const progressRef = (started?.result as { details?: Record<string, Json> } | undefined)?.details
      ?.progress_ref;
    return {
      name: 'update_plan_progress',
      input: {
        plan_ref: planRef!,
        progress_ref: progressRef!,
        step_id: 'a',
        status: 'completed',
        execution_id: write.id,
        complete_plan: true,
      },
    };
  }
  return null;
}

test('a saved revision returns to review without another model call and two steps use proven progress', async () => {
  let earlierProgress: string;
  let firstProgress: string;
  const f = await fixture(async (step, f): Promise<Call> => {
    const rows = await f.store.listExecutions('s');
    const last = (definitionId: string) =>
      rows.filter((row) => row.definitionId === definitionId && row.status === 'succeeded').at(-1);
    const details = (definitionId: string) =>
      (last(definitionId)?.result as { details: Record<string, Json> }).details;
    if (step === 0 || step === 2)
      return {
        name: 'write_plan',
        input: {
          plan_id: 'revised',
          title: 'Create and check',
          body: step === 0 ? 'Write original' : 'Write revised and read it back',
          steps: [
            { id: 'create', title: 'Create' },
            { id: 'verify', title: 'Verify' },
          ],
          ...(step === 2 ? { expected_plan_ref: details('planning.write').plan_ref! } : {}),
        },
      };
    if (step === 1)
      return {
        name: 'request_plan_review',
        input: { plan_ref: details('planning.write').plan_ref! },
      };
    if (step === 3 || step === 11) return null;
    if (step === 5)
      return { name: 'write_file', input: { path: 'revised.txt', content: 'revised' } };
    if (step === 8) return { name: 'read_file', input: { path: 'revised.txt' } };
    const start = step === 4 || step === 7;
    let progressRef = step === 4 ? null : String(details('planning.update').progress_ref);
    if (step === 6 && progressRef) {
      firstProgress = progressRef;
      const tuple = JSON.parse(
        Buffer.from(progressRef.slice('progress.'.length), 'base64url').toString(),
      );
      progressRef = `progress.${Buffer.from(JSON.stringify([...tuple, 0])).toString('base64url')}`;
    }
    if (step === 7) {
      expect(details('planning.update')).toMatchObject({
        completePlan: false,
        steps: { create: { status: 'completed' } },
      });

      earlierProgress = progressRef!;
    }
    if (step === 9) progressRef = firstProgress;
    if (step === 10) {
      const rejected = rows.filter((row) => row.definitionId === 'planning.update').at(-1);
      expect(rejected?.result).toMatchObject({
        outcome: 'failed',
        content: 'plan_progress_conflict',
      });
      progressRef = earlierProgress;
    }
    return {
      name: 'update_plan_progress',
      input: {
        plan_ref: details('planning.write').plan_ref!,
        progress_ref: progressRef,
        step_id: step < 7 ? 'create' : 'verify',
        status: start ? 'running' : 'completed',
        ...(start ? {} : { execution_id: last(step === 6 ? 'files.write' : 'files.read')!.id }),
      },
    };
  });
  try {
    await f.submit();
    const original = await f.card('plan_review');
    await f.client.answerInteraction('s', original.id, {
      expectedStoreId: original.originStoreId,
      commandId: 'request-revision',
      expectedRevision: original.revision,
      answer: {
        kind: 'plan_review',
        decision: 'revise',
        feedback: 'Use revised text; show me before writing.',
      },
    });
    const revised = await f.card('plan_review');
    expect(revised.id).not.toBe(original.id);
    expect(revised.request).toMatchObject({ version: '2' });
    expect(f.normal).toHaveLength(4);
    expect(existsSync(join(f.workspace, 'revised.txt'))).toBe(false);
    await f.approvePlan();
    const { status, reason } = await f.done(20_000);
    expect({ status, reason }).toEqual({ status: 'completed', reason: null });
    expect(f.normal).toHaveLength(12);
    expect(f.reviews).toHaveLength(0);
    const cards = (await f.client.listInteractions('s', { storeId: original.originStoreId }))
      .interactions;
    expect(cards.map((card) => card.kind)).toEqual(['plan_review', 'plan_review']);
    expect(readFileSync(join(f.workspace, 'revised.txt'), 'utf8')).toBe('revised');
    const progress = await f.record('progress/revised/2');
    expect(progress?.value).toMatchObject({
      completePlan: true,
      steps: { create: { status: 'completed' }, verify: { status: 'completed' } },
    });
  } finally {
    await f.close();
  }
}, 35000);

test('a regular follow-up can revise a saved plan and waits for its own approval', async () => {
  const findTool = async (f: Fixture, definitionId: string) =>
    (await f.store.listExecutions('s'))
      .filter((row) => row.definitionId === definitionId && row.status === 'succeeded')
      .at(-1)!;
  const details = (tool: Awaited<ReturnType<typeof findTool>>) =>
    (tool.result as { details: Record<string, Json> }).details;
  const f = await fixture(async (step, f): Promise<Call> => {
    if (f.workId === 'original') return planScript(step, f);
    if (f.workId === 'other-plan') {
      if (step === 0)
        return {
          name: 'write_plan',
          input: {
            plan_id: 'other',
            title: 'Other plan',
            body: 'A separate proposal in the same chat.',
            steps: [{ id: 'other', title: 'Create other marker' }],
          },
        };
      return {
        name: 'request_plan_review',
        input: { plan_ref: details(await findTool(f, 'planning.write')).plan_ref! },
      };
    }
    if (f.workId !== 'revision') return null;
    if (step === 0)
      return [
        { name: 'write_file', input: { path: 'premature-revision.txt', content: 'blocked' } },
        {
          name: 'write_plan',
          input: {
            plan_id: 'plan',
            expected_plan_ref: details(await findTool(f, 'planning.write')).plan_ref!,
            title: 'Revised delivery',
            body: 'Write the new marker only after this revision is approved.',
            steps: [{ id: 'a', title: 'Write revised marker' }],
          },
        },
      ];
    if (step === 2 || step === 4)
      return {
        name: 'update_plan_progress',
        input: {
          plan_ref: details(await findTool(f, 'planning.write')).plan_ref!,
          progress_ref: details(await findTool(f, 'planning.update')).progress_ref!,
          step_id: 'a',
          status: step === 2 ? 'running' : 'completed',
          ...(step === 4 ? { execution_id: (await findTool(f, 'files.write')).id } : {}),
        },
      };
    if (step === 3)
      return { name: 'write_file', input: { path: 'revised.txt', content: 'revised' } };
    return null;
  });

  try {
    await f.submit('no-plan-yet', 'revision');
    expect((await f.done()).requirements).toEqual([]);
    expect(JSON.stringify(f.normal[0]?.tools)).not.toContain('write_plan');
    await f.submit('original');
    const first = await f.approvePlan();
    expect((await f.done()).status).toBe('completed');
    const originalPath = String(details(await findTool(f, 'planning.write')).filePath);
    const original = readFileSync(originalPath);
    await f.submit('other-plan');
    const other = await f.card('plan_review');
    expect(other.request).toMatchObject({ planId: 'other', version: '2' });
    await f.client.answerInteraction('s', other.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'skip-other-plan',
      expectedRevision: other.revision,
      answer: { kind: 'plan_review', decision: 'deny' },
    });
    expect((await f.done()).status).toBe('cancelled');

    await f.submit('discussion', 'revision');
    expect(await f.done()).toMatchObject({ status: 'completed', requirements: [] });
    expect(JSON.stringify(f.normal.at(-1)?.tools)).toContain('write_plan');
    const callsBeforeRevision = f.normal.length;
    await f.submit('revision', 'revision');
    const review = await f.card('plan_review').catch(async (error: unknown) => {
      const run = await f.run();
      const executions = (await f.store.listExecutions('s'))
        .filter((execution) => execution.runId === run?.id)
        .map(({ definitionId, status, result }) => ({
          definitionId,
          status,
          result: (result as Record<string, Json> | null)?.content,
        }));
      throw new Error(
        `Revision settled as ${run?.status}/${run?.reason}: ${JSON.stringify(executions)}`,
        { cause: error },
      );
    });
    expect(review.runId).not.toBe(first.runId);
    expect(review.request).toMatchObject({ planId: 'plan', version: '3' });
    expect(f.normal).toHaveLength(callsBeforeRevision + 2);
    expect(existsSync(join(f.workspace, 'premature-revision.txt'))).toBe(false);
    expect(existsSync(join(f.workspace, 'revised.txt'))).toBe(false);
    expect(readFileSync(originalPath)).toEqual(original);
    const revisedPath = String(details(await findTool(f, 'planning.write')).filePath);
    expect(revisedPath).not.toBe(originalPath);
    expect(readFileSync(revisedPath, 'utf8')).toBe(
      'Write the new marker only after this revision is approved.',
    );
    await f.approvePlan();
    expect(await f.done()).toMatchObject({ status: 'completed', reason: null });
    expect(readFileSync(join(f.workspace, 'revised.txt'), 'utf8')).toBe('revised');
    expect(f.normal).toHaveLength(callsBeforeRevision + 6);
    expect(f.reviews).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('actual Service per-Run planning blocks Full writes before approval, permits exact read, completes actual receipt and does not reuse approval on next Run', async () => {
  const reached = Promise.withResolvers<void>();
  const continueWriting = Promise.withResolvers<void>();
  const f = await fixture(async (step, f) => {
    if (f.workId !== 'work')
      return step === 0
        ? { name: 'write_file', input: { path: `${f.workId}.txt`, content: f.workId } }
        : null;
    if (step === 4)
      return {
        name: 'write_file',
        input: { path: 'before-start.txt', content: 'must be refused' },
      };
    if (step === 6) {
      reached.resolve();
      await continueWriting.promise;
    }
    return planScript(step > 4 ? step - 1 : step, f);
  });
  try {
    await f.submit();
    const card = await f.card('plan_review');
    const run = await f.run();
    expect(run.requirements).toHaveLength(1);
    expect(run.configuration).toMatchObject({
      snapshot: { planning: { intent: { mode: 'plan' }, requirePlan: true } },
    });
    expect(existsSync(join(f.workspace, 'before.txt'))).toBe(false);
    expect(existsSync(join(f.workspace, 'after.txt'))).toBe(false);
    const executions = await f.store.listExecutions('s');
    expect(executions.some((execution) => execution.definitionId === 'planning.read')).toBe(false);
    expect(executions.find((execution) => execution.definitionId === 'files.read')?.status).toBe(
      'succeeded',
    );
    expect(executions.find((execution) => execution.definitionId === 'files.write')?.status).toBe(
      'failed',
    );
    expect((await f.runtime.getExecution(card.executionId))?.runId).toBe(run.id);
    await f.approvePlan();
    await reached.promise;
    expect(await f.run()).toMatchObject({ isActive: true });
    const running = await f.client.queryExtension(
      's',
      planningExtensionId,
      'planning.progress.display',
      { runId: run.id },
    );
    expect(running[0]?.payload).toMatchObject({
      plans: [{ steps: [{ id: 'a', status: 'running' }] }],
    });
    expect(existsSync(join(f.workspace, 'before-start.txt'))).toBe(false);
    const premature = (await f.store.listExecutions('s'))
      .filter((row) => row.definitionId === 'files.write')
      .at(-1);
    expect(premature?.authorization?.dispatched).not.toBe(true);
    expect(JSON.stringify(premature?.result)).toContain('plan_step_start_required');
    expect(existsSync(join(f.workspace, 'after.txt'))).toBe(false);
    continueWriting.resolve();
    const done = await f.done();
    const file = (await f.store.listExecutions('s')).find(
      (row) =>
        row.runId === run.id && row.definitionId === 'files.write' && row.status === 'succeeded',
    )!;
    const progress = (await f.record('progress/plan/1'))?.value as Record<string, Json> | undefined;
    console.log(
      JSON.stringify({
        perRunPlanningEvidence: {
          storeId: f.expectedStoreId,
          commandId: 'work',
          runId: done.id,
          runStatus: done.status,
          review: { interactionId: card.id, executionId: card.executionId },
          file: {
            id: file?.id,
            status: file?.status,
            runId: file?.runId,
            originStoreId: file?.originStoreId,
            rootWorkCommandId: file?.rootWorkCommandId,
            definitionVersion: file?.definitionVersion,
            decisionSource: file?.decisionSource,
            result: file?.result,
          },
          progress,
        },
      }),
    );
    expect(done.status).toBe('completed');
    expect(file).toMatchObject({
      status: 'succeeded',
      runId: run.id,
      originStoreId: f.expectedStoreId,
      rootWorkCommandId: 'work',
      definitionVersion: '3',
    });
    expect(progress).toMatchObject({
      runId: run.id,
      planId: 'plan',
      version: 1,
      completePlan: true,
      steps: {
        a: {
          status: 'completed',
          receipt: { executionId: file.id, definitionId: 'files.write', definitionVersion: '3' },
        },
      },
    });
    expect(readFileSync(join(f.workspace, 'after.txt'), 'utf8')).toBe('approved actual effect');
    expect(f.reviews).toHaveLength(0);
    const approval = await f.record(`run/${run.id}/approval/plan/1`);
    expect(approval?.originStoreId).toBe(f.expectedStoreId);
    const modelCalls = f.normal.length;
    await f.submit('next-plan');
    const next = await f.done();
    expect(next.id).not.toBe(run.id);
    expect(next.status).toBe('failed');
    expect(next.reason).toBe('necessary_condition_unsatisfied');
    expect(next.isActive).toBe(false);
    expect(
      next.requirements.some(
        (ref) => ref.requirementId === 'plan.required' && ref.runId === next.id,
      ),
    ).toBe(true);
    expect(f.normal).toHaveLength(modelCalls + 2);
    const refused = (await f.store.listExecutions('s')).find(
      (execution) => execution.runId === next.id && execution.definitionId === 'files.write',
    )!;
    expect(refused.status).toBe('failed');
    expect(refused.authorization?.dispatched).toBe(false);
    expect(existsSync(join(f.workspace, 'next-plan.txt'))).toBe(false);
    await f.submit('ordinary', false);
    const ordinary = await f.done();
    expect(ordinary.status).toBe('completed');
    expect(ordinary.requirements).toEqual([]);
    expect(readFileSync(join(f.workspace, 'ordinary.txt'), 'utf8')).toBe('ordinary');
  } finally {
    continueWriting.resolve();
    await f.close();
  }
}, 25000);

test('business plan approval leaves current Full unchanged without invoking the independent checker', async () => {
  const f = await fixture(planScript, true);
  try {
    await f.submit();
    await f.approvePlan();
    expect((await f.done()).status).toBe('completed');
    expect(f.reviews).toHaveLength(0);
    expect(readFileSync(join(f.workspace, 'after.txt'), 'utf8')).toBe('approved actual effect');
  } finally {
    await f.close();
  }
}, 20000);

test('interactive Plan settles conversation and keeps a draft incomplete without any completion retry', async () => {
  const f = await fixture(async (step, f) => {
    if (step !== 0) return null;
    if (f.workId === 'read-only') return { name: 'read_file', input: { path: 'original.txt' } };
    return f.workId === 'draft-only' ? planScript(2, f) : null;
  });
  try {
    await f.submit('greeting');
    const greeting = await f.done();
    expect(greeting.status).toBe('completed');
    expect(greeting.requirements).toHaveLength(1);
    expect(f.normal).toHaveLength(1);

    await f.submit('read-only');
    const clarification = await f.done();
    expect(clarification.status).toBe('completed');
    expect(f.normal).toHaveLength(3);
    const messages = await f.runtime.listMessages('s');
    expect(
      messages.filter((row) => row.role === 'assistant' && row.runId === greeting.id),
    ).toHaveLength(1);
    expect(
      messages.filter(
        (row) =>
          row.role === 'assistant' && row.runId === clarification.id && row.content === 'finished',
      ),
    ).toHaveLength(1);
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions,
    ).toEqual([]);

    await f.submit('draft-only');
    const draft = await f.done();
    expect(draft).toMatchObject({ status: 'failed', reason: 'necessary_condition_unsatisfied' });
    expect((await f.record('plan.current'))?.value).toMatchObject({ planId: 'plan', version: 1 });
    expect(f.normal).toHaveLength(5);
  } finally {
    await f.close();
  }
}, 20000);

test('Auto Markdown selects the latest approved plan in the current history, including after rewind', async () => {
  const f = await fixture(async (step, f): Promise<Call> => {
    const selected = f.workId;
    if (selected === 'after-draft' || selected === 'after-rewind')
      return step === 0
        ? {
            name: 'write_file',
            input: { path: join(f.root, `${selected}.txt`), content: 'current task' },
          }
        : null;
    if (step === 0)
      return {
        name: 'write_plan',
        input: {
          plan_id: selected,
          title: `Review ${selected}`,
          body: `Approved body for ${selected}`,
          steps: [{ id: 'a', title: `Deliver ${selected}` }],
        },
      };
    if (selected === 'unapproved-draft') return null;
    const run = await f.run();
    const executions = (await f.store.listExecutions('s')).filter((row) => row.runId === run.id);
    const details = (id: string) =>
      (
        executions.find((row) => row.definitionId === id)?.result as {
          details?: Record<string, Json>;
        }
      )?.details;
    const planRef = details('planning.write')!.plan_ref!;
    if (step === 1) return { name: 'request_plan_review', input: { plan_ref: planRef } };
    if (step === 2)
      return {
        name: 'update_plan_progress',
        input: { plan_ref: planRef, progress_ref: null, step_id: 'a', status: 'running' },
      };
    if (step === 3)
      return {
        name: 'write_file',
        input: { path: join(f.root, `${selected}.txt`), content: selected },
      };
    if (step === 4)
      return {
        name: 'update_plan_progress',
        input: {
          plan_ref: planRef,
          progress_ref: details('planning.update')!.progress_ref!,
          step_id: 'a',
          status: 'completed',
          execution_id: executions.find((row) => row.definitionId === 'files.write')!.id,
        },
      };
    return null;
  });
  try {
    await f.policy('auto');
    const currentReviewPlan = () => {
      const body = (f.reviews.at(-1)?.messages as { role: string; content: string }[]).find(
        (message) => message.role === 'user',
      )!.content;
      return body
        .split('## Latest Approved Execution Plan\n')[1]!
        .split('## Current Approval Constraints')[0]!;
    };
    for (const id of ['first-plan', 'second-plan']) {
      await f.submit(id);
      const approval = await f.approvePlan();
      expect((await f.done()).status).toBe('completed');
      const planSection = currentReviewPlan();
      expect(planSection).toContain(`Approval record ${JSON.stringify(approval.id)}`);
      expect(planSection).toContain(`> Approved body for ${id}`);
      expect(planSection.match(/^- Plan ID /gm)).toHaveLength(1);
      if (id === 'second-plan') expect(planSection).not.toContain('first-plan');
    }
    expect(f.reviews).toHaveLength(2);
    const latestApproved = currentReviewPlan();
    await f.submit('unapproved-draft');
    await f.done();
    expect((await f.record('plan.current'))?.value).toMatchObject({ planId: 'unapproved-draft' });
    expect(f.reviews).toHaveLength(2);
    await f.submit('after-draft', false);
    expect((await f.done()).status).toBe('completed');
    expect(f.reviews).toHaveLength(3);
    expect(currentReviewPlan()).toBe(latestApproved);

    const firstRun = (await f.store.getView('s')).runs.find(
      (run) => run.originCommandId === 'first-plan',
    )!;
    const history = await f.store.listMessages('s');
    const checkpoint = history.filter((message) => message.runId === firstRun.id).at(-1)!;
    const scope = { expectedStoreId: f.expectedStoreId, sessionId: 's' };
    const { selection } = await f.store.getSelectedContext(scope);
    await f.runtime.selectContext({
      ...scope,
      subjectId: 'user',
      commandId: 'rewind-after-first-plan',
      expectedContextSelectionId: selection.id,
      boundary: { messageId: checkpoint.id, seq: checkpoint.seq },
    });
    await f.submit('after-rewind', false);
    expect((await f.done()).status).toBe('completed');
    expect(f.reviews).toHaveLength(4);
    const planSection = currentReviewPlan();
    expect(planSection).toContain('> Approved body for first-plan');
    expect(planSection).not.toContain('second-plan');
    expect(planSection.match(/^- Plan ID /gm)).toHaveLength(1);
    const raw = (f.reviews.at(-1)!.messages as { role: string; content: string }[]).find(
      (message) => message.role === 'user',
    )!.content;
    expect(raw).toContain('> New task: first-plan');
    expect(raw).not.toContain('> New task: second-plan');
    expect(
      (await f.store.listMessages('s')).some(
        (message) => message.content === 'New task: second-plan',
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
}, 30_000);

test('plan approval never overrides newly current Auto human decision or trust denial', async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = false;
  const f = await fixture(async (step, f) => {
    if (step === 5) {
      entered = true;
      await barrier;
    }
    return planScript(step, f);
  }, true);
  try {
    await f.submit();
    await f.approvePlan();
    await until(async () => (entered ? true : null));
    await f.policy('auto');
    release();
    const card = await f.card('approval');
    expect(card.definitionId).toBe('files.write');
    expect(existsSync(join(f.workspace, 'after.txt'))).toBe(false);
    await f.policy('full', false);
    await f.client.answerInteraction('s', card.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'write-answer',
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    expect((await f.done()).status).toBe('failed');
    expect(existsSync(join(f.workspace, 'after.txt'))).toBe(false);
    expect(f.reviews).toHaveLength(1);
    const reviewMessage = (f.reviews[0]!.messages as { role: string; content: string }[]).find(
      (message) => message.role === 'user',
    );
    expect(reviewMessage).toBeDefined();
    const payload = fixtureReviewRequest(reviewMessage!.content);
    expect(payload.purpose).toBe('authorization_check');
    expect(payload.target.definitionId).toBe('files.write');
  } finally {
    release();
    await f.close();
  }
}, 20000);

test('closed business envelopes reject retired Workflow input; malformed intents and cold planning drift reject before credentials or Provider', async () => {
  const workflow = {
    extensionId: 'builtin.skill-workflow',
    definitionVersion: '1',
    input: { activations: [] },
  };
  const request = {
    kind: 'run.start' as const,
    content: 'New task: exact original',
    extensionInputs: [intent],
  };
  const digest = JSON.stringify(request);
  const split = readBusinessRunInputs(request);
  expect(split.planning).toEqual({ mode: 'plan' });
  expect(() => readBusinessRunInputs({ ...request, extensionInputs: [workflow, intent] })).toThrow(
    'business_run_input_unavailable',
  );
  expect(JSON.stringify(request)).toBe(digest);
  const f = await fixture(planScript);
  try {
    const session = (await f.store.getSession('s'))!;
    const workspace = (await f.store.getWorkspace('w'))!;
    const command = {
      expectedStoreId: f.expectedStoreId,
      commandId: 'bad',
      subjectId: 'user',
      sessionId: 's',
      request,
    };
    for (const [index, inputs] of [
      [intent, intent],
      [{ ...intent, input: { mode: 'full' } }],
      [{ ...intent, extensionId: 'unregistered' }],
      [{ ...intent, definitionVersion: '2' }],
    ].entries()) {
      const submitted = await f.runtime.submitCommand({
        ...command,
        commandId: `bad-${index}`,
        request: { ...request, extensionInputs: inputs },
      });
      await f.runtime.waitForCommand(submitted.id, { timeoutMs: 5000 });
      expect(f.credentialReads).toBe(0);
      expect(f.normal).toHaveLength(0);
    }
    await f.submit();
    await f.approvePlan();
    const run = await f.done();
    const original = (await f.store.getCommand(run.originCommandId))!;
    const before = f.credentialReads;
    const beforeModels = { normal: f.normal.length, reviews: f.reviews.length };
    const beforeCursor = (await f.store.getMetadata()).lastChangeCursor;
    const changed = createDefaultProcessConfiguration({
      userConfigurationPath: f.profile.profilePath + '/config.jsonc',
      profile: f.profile,
      credentialBackend: f.credentialBackend,
      planning: { completionGuidance: false },
    });
    changed.permissionManagement?.(f.runtime);
    let rejected: unknown;
    try {
      await changed.resolveRecoveryRunConfiguration!({
        command: original,
        run,
        session,
        workspace,
        signal: new AbortController().signal,
      });
    } catch (error) {
      rejected = error;
    }
    expect((rejected as { code: string }).code).toBe('recovery_configuration_changed');
    expect(f.credentialReads).toBe(before);
    expect({ normal: f.normal.length, reviews: f.reviews.length }).toEqual(beforeModels);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(beforeCursor);
    const reopened = await f.host.resolveRecoveryRunConfiguration!({
      command: original,
      run,
      session,
      workspace,
      signal: new AbortController().signal,
    });
    expect(reopened.snapshot).toMatchObject({
      planning: { intent: { mode: 'plan' }, requirePlan: true },
    });
    await reopened.dispose?.();
  } finally {
    await f.close();
  }
}, 25000);

test('Manual Auto and Full all wait for the original business plan decision and retain current Tool permissions', async () => {
  for (const mode of ['accept_edits', 'auto', 'full'] as const) {
    const f = await fixture(planScript);
    try {
      await f.policy(mode);
      await f.submit();
      const card = await f.card('plan_review');
      expect(card.request).not.toHaveProperty('allowedModes');
      expect(existsSync(join(f.workspace, 'before.txt'))).toBe(false);
      expect(existsSync(join(f.workspace, 'after.txt'))).toBe(false);
      expect(f.reviews).toHaveLength(0);
      await f.approvePlan();
      expect((await f.done(20_000)).status).toBe('completed');
      expect(readFileSync(join(f.workspace, 'after.txt'), 'utf8')).toBe('approved actual effect');
      const run = await f.run();
      const executions = await f.store.listExecutions('s');
      const write = executions.find(
        (e) => e.runId === run.id && e.definitionId === 'files.write' && e.status === 'succeeded',
      );
      expect(write?.authorization).toMatchObject({ dispatched: true });
      expect(
        await f.host.permissionManagement!(f.runtime).readMode({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'user',
          sessionId: 's',
        }),
      ).toMatchObject({ mode });
      expect(
        (
          await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' })
        ).interactions.filter((i) => i.kind === 'plan_review'),
      ).toHaveLength(1);
      expect(
        (
          await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' })
        ).interactions.filter((i) => i.kind === 'approval'),
      ).toHaveLength(0);
      const checks = executions.filter(
        (execution) => execution.kind === 'model' && execution.parentExecutionId === write!.id,
      );
      expect(f.reviews).toHaveLength(0);
      expect(checks).toHaveLength(0);
      expect(write!.authorization?.check).toBeUndefined();
    } finally {
      await f.close();
    }
  }
}, 60_000);

for (const mode of ['accept_edits', 'auto', 'full'] as const)
  test(`${mode} plan denial preserves the accepted original Tool receipt and stops the round before another Model or effect`, async () => {
    const f = await fixture(async (step, f) =>
      f.workId === 'work'
        ? planScript(step, f)
        : step === 0
          ? { name: 'read_file', input: { path: 'original.txt' } }
          : null,
    );
    try {
      await f.policy(mode);
      await f.submit();
      const card = await f.card('plan_review');
      const originalRun = await f.run();
      const modelsAtAnswer = f.normal.length;
      expect(modelsAtAnswer).toBe(4);
      expect(f.reviews).toHaveLength(0);
      expect(card).toMatchObject({
        sessionId: 's',
        runId: originalRun.id,
        state: 'pending',
        acceptedDecisionRevision: null,
      });
      const answerCommandId = `deny-plan-${card.id}`;
      await f.client.answerInteraction('s', card.id, {
        expectedStoreId: f.expectedStoreId,
        commandId: answerCommandId,
        expectedRevision: card.revision,
        answer: { kind: 'plan_review', decision: 'deny', feedback: '不要执行此计划。' },
      });
      await f.done();
      const stopped = await until(async () => {
        const run = await f.store.getRun(originalRun.id);
        return run && !run.isActive ? run : null;
      });
      expect(stopped).toMatchObject({ id: originalRun.id, status: 'cancelled', isActive: false });
      expect(stopped.requirements).toEqual(originalRun.requirements);
      expect(f.normal).toHaveLength(modelsAtAnswer);
      expect(f.reviews).toHaveLength(0);
      expect(await f.store.getCommand(answerCommandId)).toMatchObject({
        id: answerCommandId,
        status: 'applied',
      });
      const answered = await f.client.getInteraction('s', card.id, {
        storeId: f.expectedStoreId,
      });
      expect(answered).toMatchObject({
        id: card.id,
        executionId: card.executionId,
        state: 'answered',
        answer: { kind: 'plan_review', decision: 'deny', feedback: '不要执行此计划。' },
        acceptedDecisionRevision: expect.any(String),
      });
      const review = await f.store.getExecution(card.executionId);
      expect(review).toMatchObject({
        id: card.executionId,
        runId: originalRun.id,
        definitionId: 'planning.review',
        status: 'succeeded',
        result: {
          outcome: 'succeeded',
          content: '用户拒绝了该计划，已停止本轮对话',
          details: { status: 'not_approved', decision: 'deny', feedback: '不要执行此计划。' },
          control: { kind: 'stop_work' },
        },
      });
      const observed = await f.client.getSessionState('s');
      expect(observed.executions.find((entry) => entry.id === card.executionId)?.result).toEqual({
        planReviewSkipped: true,
      });
      expect(await f.record(`run/${originalRun.id}/approval/plan/1`)).toBeNull();
      const originalExecutions = (await f.store.listExecutions('s')).filter(
        (execution) => execution.runId === originalRun.id,
      );
      expect(
        originalExecutions.filter((execution) => execution.definitionId === 'planning.review'),
      ).toHaveLength(1);
      expect(
        originalExecutions.filter(
          (execution) =>
            execution.definitionId === 'files.write' && execution.status === 'succeeded',
        ),
      ).toHaveLength(0);
      expect(
        originalExecutions.filter((execution) =>
          ['planned', 'dispatching', 'running', 'outcome_unknown'].includes(execution.status),
        ),
      ).toHaveLength(0);
      expect(existsSync(join(f.workspace, 'before.txt'))).toBe(false);
      expect(existsSync(join(f.workspace, 'after.txt'))).toBe(false);

      await f.submit('after-plan-denial', false);
      const next = await f.done();
      expect(next).toMatchObject({ status: 'completed', requirements: [] });
      expect(next.id).not.toBe(originalRun.id);
      expect(f.normal).toHaveLength(modelsAtAnswer + 2);
      expect(f.reviews).toHaveLength(0);
      expect(
        (await f.store.listExecutions('s')).find(
          (execution) => execution.runId === next.id && execution.definitionId === 'files.read',
        ),
      ).toMatchObject({ status: 'succeeded' });
      expect(readFileSync(join(f.workspace, 'original.txt'), 'utf8')).toBe('original Chinese 中文');
      expect((await f.store.getRun(originalRun.id))?.status).toBe('cancelled');
      expect((await f.store.getExecution(card.executionId))?.result).toEqual(review!.result);
      expect(
        await f.host.permissionManagement!(f.runtime).readMode({
          expectedStoreId: f.expectedStoreId,
          subjectId: 'user',
          sessionId: 's',
        }),
      ).toMatchObject({ mode });
    } finally {
      await f.close();
    }
  }, 15000);
