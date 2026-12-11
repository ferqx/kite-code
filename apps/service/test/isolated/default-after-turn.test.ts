import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import {
  createDefaultAfterTurnPolicy,
  type DefaultAfterTurnInput,
} from '@kite-ai/agent/permissions';
import { planningExtensionId } from '@kite-ai/agent/planning';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { Json } from '@kite-ai/agent/storage';
import { createClient } from '@kite-ai/client';
import { childAgentRoleSource } from '../../../../packages/agent/src/model-context';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { readContinuedReportOrigin } from '../../src/planning-configuration';
import { defaultTaskRoles } from '../../src/task-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

function original(phase: 'request' | 'apply' = 'request'): DefaultAfterTurnInput {
  // Minimal owner facts for the pure policy; real records are exercised below through SQLite.
  const scope = {
    sessionId: 's',
    originStoreId: 'store',
    rootWorkCommandId: 'work',
    rootWorkSeq: '2',
  };
  return {
    phase,
    signal: new AbortController().signal,
    command: {
      ...scope,
      id: 'work',
      kind: 'run.start',
      subjectId: 'user',
      cancelRequestedAt: null,
      seq: '2',
      request: { kind: 'run.start', content: 'work' },
      requestDigest: 'digest',
      status: phase === 'request' ? 'accepted' : 'applied',
      receipt: {},
    },
    run: {
      contextSelectionId: 'selection',
      ...scope,
      id: 'run',
      originCommandId: 'work',
      status: phase === 'request' ? 'running' : 'completed',
      isActive: phase === 'request',
      configuration: {},
      requirements: [],
      createdAt: 1,
      deadlineAt: null,
      finishedAt: phase === 'request' ? null : 2,
      reason: null,
    },
    session: {
      id: 's',
      rootSessionId: 's',
      deletedAt: null,
      workspaceId: 'w',
      parentSessionId: null,
      title: 'original',
      controlRevision: '1',
      contextSelectionId: 'context',
      ownerInstanceId: 'owner',
      ownerGeneration: '1',
      nextSeq: '3',
    },
    execution: {
      ...scope,
      id: 'tool',
      runId: 'run',
      originCommandId: 'work',
      kind: 'tool',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      status: phase === 'request' ? 'running' : 'succeeded',
      cancelRequestedAt: null,
      input: { prompt: 'work' },
      resultAcceptance: null,
      interactionBinding: null,
      childSessionId: null,
      childConfiguration: null,
      parentExecutionId: null,
      cancelWithParent: true,
      stepId: 'step',
      callId: 'call',
      attempt: 1,
      decisionSource: {},
      result: {},
      ownerGeneration: '1',
      resultRevision: '1',
      reference: {},
      delivery: null,
      deliveryReason: null,
      deliveryTargetSessionId: null,
      contextSelectionId: 'context',
      requirements: [],
    },
    configuration: {
      id: 'worker',
      version: '1',
      snapshot: {
        modelId: 'parent',
        snapshot: { roleId: 'worker', roleVersion: '1' },
        tools: [],
        extensions: [],
      },
    },
  };
}
test('finite default policy binds original scope, freezes roles and rechecks current facts without granting dispatch', async () => {
  const roles = [{ id: 'worker', version: '1' }];
  let revision = 'current-1',
    trusted = true,
    reads = 0;
  const policy = createDefaultAfterTurnPolicy({
    roles,
    async readCurrent(input) {
      reads++;
      expect(input.execution.id).toBe('tool');
      return {
        workspaceTrust: trusted,
        revision,
        controlReads: [{ kind: 'workspace.trust', scope: 'workspace:w', revision }],
      };
    },
  });
  roles[0]!.version = 'forged';
  const first = await policy.authorize(original());
  expect(first.allowed).toBe(true);
  expect(Object.isFrozen(first.controlReads)).toBe(true);
  expect(await policy.authorize(original('apply'))).toEqual(first);
  const waiting = original('apply');
  (waiting.run as { isActive: boolean; status: string }).isActive = true;
  (waiting.run as { status: string }).status = 'running';
  expect(await policy.authorize(waiting)).toEqual(first);
  revision = 'current-2';
  expect((await policy.authorize(original('apply'))).revision).not.toBe(first.revision);
  trusted = false;
  expect((await policy.authorize(original('apply'))).allowed).toBe(false);
  expect(reads).toBe(5);
});
test('finite default policy rejects wrong original Tool, role, source and cancelled facts before current reads', async () => {
  let reads = 0;
  const policy = createDefaultAfterTurnPolicy({
    roles: [{ id: 'worker', version: '1' }],
    async readCurrent() {
      reads++;
      return { workspaceTrust: true, revision: 'current' };
    },
  });
  const mutations: ((input: DefaultAfterTurnInput) => void)[] = [
    (i) => {
      (i.execution as { kind: string }).kind = 'job';
    },
    (i) => {
      (i.execution as { definitionId: string }).definitionId = 'shell.command';
    },
    (i) => {
      (i.execution as { definitionVersion: string }).definitionVersion = '2';
    },
    (i) => {
      (i.execution as { sessionId: string }).sessionId = 'foreign';
    },
    (i) => {
      (i.execution as { runId: string | null }).runId = null;
    },
    (i) => {
      (i.execution as { originStoreId: string }).originStoreId = 'foreign';
    },
    (i) => {
      (i.execution as { rootWorkSeq: string }).rootWorkSeq = '3';
    },
    (i) => {
      (i.run as { originCommandId: string }).originCommandId = 'foreign';
    },
    (i) => {
      (i.configuration as { version: string }).version = '2';
    },
    (i) => {
      (i.configuration as { snapshot: Json }).snapshot = {
        modelId: 'parent',
        snapshot: { roleId: 'forged', roleVersion: '1' },
      };
    },
    (i) => {
      (i.execution as { definitionId: string }).definitionId = 'task';
    },
    (i) => {
      (i.command as { cancelRequestedAt: number | null }).cancelRequestedAt = 1;
    },
    (i) => {
      (i.execution as { cancelRequestedAt: number | null }).cancelRequestedAt = 1;
    },
    (i) => {
      (i.session as { deletedAt: number | null }).deletedAt = 1;
    },
    (i) => {
      (i.run as { isActive: boolean }).isActive = false;
    },
  ];
  for (const mutate of mutations) {
    const input = original();
    mutate(input);
    expect((await policy.authorize(input)).allowed).toBe(false);
  }
  const unknown = original('apply');
  (unknown.execution as { status: string }).status = 'outcome_unknown';
  expect((await policy.authorize(unknown)).allowed).toBe(false);
  expect(reads).toBe(0);
});
test('finite default policy rejects late aborted reads and malformed current control proofs', async () => {
  const controller = new AbortController(),
    input = { ...original(), signal: controller.signal };
  const policy = createDefaultAfterTurnPolicy({
    roles: [{ id: 'worker', version: '1' }],
    async readCurrent() {
      controller.abort();
      return { workspaceTrust: true, revision: 'current' };
    },
  });
  await expect(policy.authorize(input)).rejects.toThrow();
  const invalid = createDefaultAfterTurnPolicy({
    roles: [{ id: 'worker', version: '1' }],
    async readCurrent() {
      return { workspaceTrust: true, revision: '', controlReads: [] };
    },
  });
  await expect(invalid.authorize(original())).rejects.toThrow('after_turn_authorization_invalid');
});

test('finite default policy supports exact followup and nested origins without sharing a different original grant', async () => {
  const policy = createDefaultAfterTurnPolicy({
    roles: [{ id: 'worker', version: '1' }],
    async readCurrent() {
      return { workspaceTrust: true, revision: 'current' };
    },
  });
  const first = await policy.authorize(original());
  const followup = original();
  (followup.execution as { definitionId: string; input: Json }).definitionId = 'task.follow_up';
  (followup.execution as { input: Json }).input = {
    agentId: 'stable-child',
    content: 'new work',
  };
  expect((await policy.authorize(followup)).allowed).toBe(true);
  expect((await policy.authorize(followup)).revision).not.toBe(first.revision);
  const nested = original();
  (nested.command as { id: string; kind: string; sessionId: string }).id = 'child-start-original';
  (nested.command as { kind: string; sessionId: string }).kind = 'child.start';
  (nested.command as { sessionId: string }).sessionId = 'child';
  (nested.session as { id: string }).id = 'child';
  (nested.run as { sessionId: string; originCommandId: string }).sessionId = 'child';
  (nested.run as { originCommandId: string }).originCommandId = nested.command.id;
  (nested.execution as { sessionId: string; originCommandId: string }).sessionId = 'child';
  (nested.execution as { originCommandId: string }).originCommandId = nested.command.id;
  expect((await policy.authorize(nested)).allowed).toBe(true);
  expect((await policy.authorize(nested)).revision).not.toBe(first.revision);
});

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 8000;
  for (;;) {
    const result = await read();
    if (result !== undefined) return result;
    if (Date.now() > end) throw Error('default_after_turn_deadline');
    await Bun.sleep(5);
  }
}
async function fixture(
  idleAuthority: boolean | 'default',
  recurse = false,
  managed = false,
  planning = false,
  singleSlot = false,
  injectedAuthority?: 'permissions' | 'both',
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-report-'))),
    workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let releaseParent!: () => void;
  const parentGate = new Promise<void>((resolve) => {
    releaseParent = resolve;
  });
  let heldParentModelId: string | undefined;
  let childStarted!: () => void;
  const childStartedGate = new Promise<void>((resolve) => {
    childStarted = resolve;
  });
  let currentRevision = 'original',
    trusted = true,
    normalParent = 0,
    childCalls = 0,
    reports = 0;
  const calls: Record<string, unknown>[] = [];
  const permissionRevisions: string[] = [];
  let policyReads = 0;
  let currentReport = async () => false;
  let planningCall: (index: number) => Promise<{ name: string; input: Json } | null> = async () =>
    null;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      const messages = body.messages as { role: string; content: string | null }[];
      const review = messages.some((m) => {
        if (m.role !== 'user' || !m.content) return false;
        try {
          return JSON.parse(m.content).purpose === 'authorization_review';
        } catch {
          return false;
        }
      });
      const child =
        !review &&
        messages.some(
          ({ role, content }) => role === 'system' && content?.includes(childAgentRoleSource()),
        );
      const report = !review && !child && (await currentReport());
      if (!review) calls.push(body);
      if (child) {
        childCalls++;
        childStarted();
        await gate;
      }
      if (report) reports++;
      const parentIndex = !review && !child && !report ? normalParent++ : -1;
      const call =
        !review &&
        !child &&
        ((!report && parentIndex === 0) || (report && recurse && reports === 1));
      const selected =
        planning && parentIndex >= 0
          ? await planningCall(parentIndex)
          : call
            ? {
                name: 'spawn_agent',
                input: {
                  message: 'ORIGINAL_CHILD_INPUT',
                  task_name: 'Original child',
                },
              }
            : null;
      const delta = selected
        ? {
            tool_calls: [
              {
                index: 0,
                id: `task-${calls.length}`,
                type: 'function',
                function: {
                  name: selected.name,
                  arguments: JSON.stringify(selected.input),
                },
              },
            ],
          }
        : {
            content: review
              ? JSON.stringify({ decision: 'ask_user', reason: 'independent ordinary approval' })
              : child
                ? 'ORIGINAL_CHILD_RESULT complete tail'
                : 'parent complete',
          };
      const chunk = (value: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: 'original', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, selected ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  writeFileSync(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify({
      modelId: 'parent',
      tools: [
        'task.spawn',
        ...(planning ? ['planning.write', 'planning.review', 'planning.update'] : []),
      ].map((id) => ({ id, definitionVersion: '1' })),
      models: [
        {
          id: 'parent',
          provider: 'compatible',
          model: 'parent',
          baseURL: `${provider.url.href}v1`,
          credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
        },
      ],
      afterTurn: { allowed: true, revision: 'json-forgery' },
    }),
  );
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    profile,
    ...(injectedAuthority
      ? {
          permissions: {
            async authorize() {
              permissionRevisions.push(currentRevision);
              return { allowed: true, revision: currentRevision };
            },
          },
        }
      : {}),
    credentialBackend: {
      kind: 'temporary',
      async put() {},
      async remove() {},
      async resolve() {
        return 'owned-local-fixture-secret';
      },
    },
    ...(idleAuthority === 'default'
      ? {}
      : {
          afterTurn: {
            authorize: createDefaultAfterTurnPolicy({
              roles: defaultTaskRoles,
              readCurrent: async () => ({
                workspaceTrust: idleAuthority && trusted,
                revision: currentRevision,
              }),
            }).authorize,
          },
        }),
    permissionPolicy:
      managed || injectedAuthority === 'permissions'
        ? undefined
        : {
            async readPolicy() {
              policyReads++;
              return {
                mode: planning ? 'full' : 'accept_edits',
                workspaceTrust: trusted,
                revision: currentRevision,
                allowed: [
                  { kind: 'model', definitionId: 'parent', definitionVersion: '1' },
                  { kind: 'tool', definitionId: 'task.spawn', definitionVersion: '1' },
                  { kind: 'job', definitionId: 'agent/general', definitionVersion: '1' },
                  ...(planning
                    ? ['planning.write', 'planning.review', 'planning.update'].map(
                        (definitionId) => ({
                          kind: 'tool' as const,
                          definitionId,
                          definitionVersion: '1',
                        }),
                      )
                    : []),
                ],
              };
            },
          },
  });
  const spawn = host.extensions
    ?.find((extension) => extension.id === 'builtin.task')
    ?.tools?.find((tool) => tool.id === 'task.spawn');
  if (!spawn) throw Error('missing fixture spawn');
  const execute = spawn.execute;
  const trustedExecute: typeof execute = (input, context) =>
    execute(input, {
      ...context,
      operations: {
        ...context.operations,
        ensure(options) {
          return context.operations.ensure({ ...options, cancellation: 'detached' });
        },
      },
    });
  Object.assign(spawn, { execute: trustedExecute, resume: trustedExecute });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  currentReport = async () =>
    (await store.getView('s')).runs.some(
      (run) => run.isActive && run.originCommandId.startsWith('report-'),
    );
  const afterDelegate = 4;
  planningCall = async (index): Promise<{ name: string; input: Json } | null> => {
    if (index === 0)
      return {
        name: 'write_plan',
        input: {
          plan_id: 'report-plan',

          title: 'Delegate then report',
          body: 'One original child and one report',
          steps: [{ id: 'delegate', title: 'Accept original child delegation' }],
        },
      };
    const planWrite = (await store.listExecutions('s'))
      .filter((row) => row.definitionId === 'planning.write' && row.status === 'succeeded')
      .at(-1);
    const planRef = (planWrite?.result as { details?: Record<string, Json> } | undefined)?.details
      ?.plan_ref;
    if (index === 1)
      return {
        name: 'request_plan_review',
        input: { plan_ref: planRef! },
      };
    if (index === 2)
      return {
        name: 'update_plan_progress',
        input: { plan_ref: planRef!, progress_ref: null, step_id: 'delegate', status: 'running' },
      };
    if (index === 3)
      return {
        name: 'spawn_agent',
        input: {
          message: 'ORIGINAL_CHILD_INPUT',
          task_name: 'Original child',
        },
      };
    if (index === afterDelegate) {
      const executions = await store.listExecutions('s');
      const started = executions.find(
        (e) => e.definitionId === 'planning.update' && e.status === 'succeeded',
      )!;
      const task = executions.find(
        (e) => e.definitionId === 'task.spawn' && e.status === 'succeeded',
      )!;
      return {
        name: 'update_plan_progress',
        input: {
          plan_ref: planRef!,
          progress_ref: (started.result as { details: { progress_ref: string } }).details
            .progress_ref,
          step_id: 'delegate',
          status: 'completed',
          execution_id: task.id,
          complete_plan: true,
        },
      };
    }
    return null;
  };
  const coordinatedStore = new Proxy(store, {
    get(target, property) {
      if (property !== 'planExecution') return Reflect.get(target, property);
      return async (input: Parameters<typeof store.planExecution>[0]) => {
        const execution = await store.planExecution(input);
        if (
          planning &&
          input.kind === 'model' &&
          input.sessionId === 's' &&
          input.originCommandId === 'work'
        ) {
          // Hold the parent's next request before it acquires a Model slot.
          // Its original approved source must remain live until the child starts.
          if (normalParent === afterDelegate) {
            await childStartedGate;
            if (singleSlot) {
              // Hold this exact planned request before its slot acquisition and
              // next checkpoint; the child can finish without losing the report's
              // accepted state before the fixture observes it.
              heldParentModelId = execution.id;
              await parentGate;
            }
          }
        }
        return execution;
      };
    },
  });
  // Default finite-role record creation is normally allowed. This trusted fixture adds
  // two ordinary human gates to prove the factory honors an explicit dispatch ceiling.
  const requireOriginalApproval = (base: NonNullable<typeof host.permissions>) => ({
    ...base,
    async authorize(request: Parameters<typeof base.authorize>[0]) {
      const decision = await base.authorize(request);
      const original =
        request.definitionVersion === '1' &&
        ((request.kind === 'tool' && request.definitionId === 'task.spawn') ||
          (request.kind === 'job' && request.definitionId === 'agent/general'));
      if (!decision.allowed || !original) return decision;
      return {
        ...decision,
        allowed: false,
        approval: {
          request: {
            title: 'Explicit fixture approval for the original Task or carrier',
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
            input: request.input,
          },
        },
      };
    },
  });
  const resolveRun = host.resolveRunConfiguration!;
  const runtime = createRuntime({
    ...host,
    resolveRunConfiguration: async (...args: Parameters<typeof resolveRun>) => {
      const binding = await resolveRun(...args);
      return {
        ...binding,
        permissions: requireOriginalApproval(binding.permissions ?? host.permissions!),
      };
    },
    store: coordinatedStore,
    permissions: requireOriginalApproval(host.permissions!),
    modelConcurrency: singleSlot ? 1 : 2,
  });
  const permissionManagement = host.permissionManagement?.(runtime);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const serverProfile = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    permissionManagement,
    profile: serverProfile,
    subjectId: 'user',
    buildId: 'default-report',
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
    title: 'original',
  });
  if (!managed)
    await initializeLivePermissionFixture({
      runtime,
      profile,
      expectedStoreId,
      subjectId: 'user',
      sessionId: 's',
      workspaceId: 'w',
      mode: planning ? 'full' : 'accept_edits',
      trusted: true,
    });
  if (managed) {
    const mode = await client.getPermissionMode('s', { storeId: expectedStoreId });
    await client.setPermissionMode('s', {
      expectedStoreId,
      commandId: 'mode',
      mode: 'accept_edits',
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
      makeDefault: false,
    });
    const trust = await client.getWorkspaceTrust('w', { storeId: expectedStoreId });
    await client.setWorkspaceTrust('w', {
      expectedStoreId,
      commandId: 'trust',
      trusted: true,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      ifRevision: trust.revision,
    });
  }
  return {
    client,
    store,
    runtime,
    calls,
    permissionRevisions,
    get policyReads() {
      return policyReads;
    },
    expectedStoreId,
    profile,
    release,
    releaseParent,
    get heldParentModelId() {
      return heldParentModelId;
    },
    get childCalls() {
      return childCalls;
    },
    get reports() {
      return reports;
    },
    async pendingResultReport(executionId: string) {
      // Deferred results are accepted mail, but pendingOnly excludes mail that
      // is not currently runnable. Historical Job-only inventory excludes them too.
      const page = await store.listAgentMessages({
        expectedStoreId,
        sessionId: 's',
        subjectId: 'user',
      });
      const original = page.items.filter(
        (message) =>
          message.kind === 'result' &&
          message.state === 'accepted' &&
          message.result.executionId === executionId,
      );
      expect(original.length).toBeLessThanOrEqual(1);
      if (!original.length) return undefined;
      expect(original[0]).toMatchObject({
        originStoreId: expectedStoreId,
        targetSessionId: 's',
        state: 'accepted',
      });
      const command = await store.getCommand(original[0]!.id);
      expect(command?.kind).toBe('job.report');
      return command ?? undefined;
    },
    drift(trust = true) {
      currentRevision = 'changed';
      trusted = trust;
    },
    async approve(definitionId: string, decision: 'approve' | 'deny' = 'approve') {
      const card = await until(async () =>
        (await client.listInteractions('s', { storeId: expectedStoreId })).interactions.find(
          (card) =>
            card.kind === 'approval' &&
            card.state === 'pending' &&
            card.definitionId === definitionId,
        ),
      ).catch(async (error) => {
        console.error(
          'default-report-approval-boundary-facts',
          JSON.stringify({
            definitionId,
            runs: (await store.getView('s')).runs.map((run) => ({
              id: run.id,
              status: run.status,
              reason: run.reason,
              originCommandId: run.originCommandId,
            })),
            executions: (await store.listExecutions('s')).map((e) => ({
              id: e.id,
              kind: e.kind,
              definitionId: e.definitionId,
              status: e.status,
              runId: e.runId,
              parentExecutionId: e.parentExecutionId,
              childSessionId: e.childSessionId,
              result: e.result,
            })),
            childCalls,
            reports,
          }),
        );
        throw error;
      });
      await client.answerInteraction('s', card.id, {
        expectedStoreId,
        commandId: `answer-${card.id}`,
        expectedRevision: card.revision,
        answer:
          decision === 'approve'
            ? { kind: 'approval', decision, optionId: 'once' }
            : { kind: 'approval', decision },
      });
      return card;
    },
    async start() {
      await client.startRun('s', {
        kind: 'run.start',
        expectedStoreId,
        commandId: 'work',
        content: 'original work',
        ...(planning
          ? {
              extensionInputs: [
                {
                  extensionId: planningExtensionId,
                  definitionVersion: '1',
                  input: { mode: 'plan' },
                },
              ],
            }
          : {}),
      });
    },
    async close() {
      release();
      releaseParent();
      childStarted();
      await service.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
test('an explicitly configured continuation honors the original human ceiling and reports exactly once', async () => {
  const f = await fixture(true, false, true);
  try {
    await f.start();
    const tool = await f.approve('task.spawn');
    expect(f.childCalls).toBe(0);
    const carrier = await f.approve('agent/general');
    expect(carrier.executionId).not.toBe(tool.executionId);
    await until(async () => (f.childCalls === 1 ? true : undefined));
    await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
    expect((await f.store.getView('s')).runs[0]!.status).toBe('completed');
    f.release();
    const report = await until(async () =>
      (await f.store.getView('s')).runs.find((run) => run.originCommandId.startsWith('report-')),
    );
    await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
    expect(f.childCalls).toBe(1);
    expect((await f.store.getView('s')).runs).toHaveLength(2);
    const model = (await f.store.listExecutions('s')).find(
      (e) => e.runId === report.id && e.kind === 'model',
    )!;
    const input = await f.runtime.readModelInput({
      expectedStoreId: f.expectedStoreId,
      subjectId: 'user',
      sessionId: 's',
      executionId: model.id,
    });
    expect(
      input.request.messages.some(
        (message) =>
          message.sourceIds?.some((id) => id.startsWith('result-')) &&
          message.content.includes('ORIGINAL_CHILD_RESULT'),
      ),
    ).toBe(true);
    expect((await f.store.listExecutions('s')).filter((e) => e.childSessionId)).toHaveLength(1);
    expect(
      (await f.store.listExecutions('s')).filter((e) => e.runId === report.id && e.kind === 'tool'),
    ).toHaveLength(0);
    const before = f.calls.length;
    await f.client.getCommand(report.originCommandId);
    await f.client.getView('s');
    expect(f.calls).toHaveLength(before);
  } finally {
    await f.close();
  }
}, 25000);
test('trusted denied idle completion authority preserves ordinary child work without report Runs', async () => {
  for (const idleAuthority of [false]) {
    const f = await fixture(idleAuthority);
    try {
      await f.start();
      await f.approve('task.spawn');
      await f.approve('agent/general');
      await until(async () => (f.childCalls === 1 ? true : undefined));
      f.release();
      await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
      await until(async () =>
        (await f.store.listExecutions('s')).find(
          (e) => e.childSessionId && e.status === 'succeeded',
        ),
      );
      expect((await f.store.getView('s')).runs).toHaveLength(1);
      expect(f.reports).toBe(0);
    } finally {
      await f.close();
    }
  }
}, 30000);

test('default Service delivers one late child result to an idle parent and starts its reply', async () => {
  const f = await fixture('default');
  try {
    await f.start();
    await f.approve('task.spawn');
    await f.approve('agent/general');
    await until(async () => (f.childCalls === 1 ? true : undefined));
    await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
    const original = await f.client.getView('s');
    expect(original.runs.map((run) => [run.originCommandId, run.status])).toEqual([
      ['work', 'completed'],
    ]);
    expect(original.messages.filter((message) => message.agentResult)).toHaveLength(0);
    const calls = f.calls.length;
    f.release();
    const report = await until(async () =>
      (await f.client.getView('s')).runs.find((run) => run.originCommandId.startsWith('report-')),
    );
    await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
    const view = await f.client.getView('s');
    expect(view.runs.map((run) => run.originCommandId)).toEqual(['work', report.originCommandId]);
    const carrier = view.executions.find((execution) => execution.childSessionId)!;
    expect(carrier.delivery).toBe('consumed');
    expect((await f.store.getCommand(report.originCommandId))?.receipt).toMatchObject({
      runId: report.id,
      executionId: carrier.id,
      mode: 'idle_new_turn',
      agentCompletion: { dispatchRunId: original.runs[0]!.id, remaining: 0 },
      agentSummaryScope: { dispatchRunId: original.runs[0]!.id, pending: false },
    });
    const bubbles = view.messages.filter((message) => message.agentResult);
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]).toMatchObject({
      role: 'system',
      runId: report.id,
      content: 'ORIGINAL_CHILD_RESULT complete tail',
      agentResult: {
        executionId: carrier.id,
        childSessionId: carrier.childSessionId,
        parentRunId: original.runs[0]!.id,
      },
    });
    expect(view.runs.at(-1)?.agentContinuationOf).toBe(original.runs[0]!.id);
    expect(f.childCalls).toBe(1);
    expect(f.reports).toBe(1);
    expect(f.calls.slice(calls)).toHaveLength(1);
    const messages = f.calls.at(-1)!.messages as { role: string; content: string | null }[];
    const reports = messages.filter(
      ({ role, content }) => role === 'user' && content?.includes('ORIGINAL_CHILD_RESULT'),
    );
    expect(reports).toHaveLength(1);
    expect(JSON.parse(reports[0]!.content!.split('\n')[1]!)).toMatchObject({
      origin: { executionId: carrier.id },
      batch: { dispatchRunId: original.runs[0]!.id, remaining: 0 },
      summaryScope: {
        dispatchRunId: original.runs[0]!.id,
        pending: false,
        responseTarget: expect.any(String),
      },
    });
  } finally {
    await f.close();
  }
}, 25000);

test('a verified child stop can start one default report continuation', async () => {
  const f = await fixture('default');
  try {
    await f.start();
    await f.approve('task.spawn');
    const { executionId } = await f.approve('agent/general');
    await until(async () => (f.childCalls === 1 ? true : undefined));
    await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
    const [parent] = (await f.store.getView('s')).runs;
    expect(parent?.status).toBe('completed');
    const submitted = await f.runtime.cancelExecution({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      subjectId: 'user',
      commandId: 'stop-child',
      executionId,
    });
    expect(submitted.status).toBe('applied');
    f.release();
    const report = await until(async () =>
      (await f.store.getView('s')).runs.find((run) => run.originCommandId.startsWith('report-')),
    );
    await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
    const view = await f.store.getView('s');
    const carrier = (await f.store.getExecution(executionId))!;
    const command = (await f.store.getCommand(report.originCommandId))!;
    expect(carrier).toMatchObject({ status: 'cancelled', delivery: 'consumed' });
    expect(carrier.cancelRequestedAt).not.toBeNull();
    expect(command.receipt).toMatchObject({ mode: 'idle_new_turn', reportCancellation: true });
    expect(view.runs.map(({ status }) => status)).toEqual(['completed', 'completed']);
    expect(f.reports).toBe(1);
    expect(view.messages.filter((message) => message.agentResult)).toEqual([
      expect.objectContaining({
        agentResult: expect.objectContaining({ executionId, outcome: 'cancelled' }),
      }),
    ]);
  } finally {
    await f.close();
  }
}, 25000);

for (const authority of ['permissions', 'both'] as const)
  test(`opaque ${authority} authority keeps late reports queued across policy drift until an ordinary parent turn`, async () => {
    const f = await fixture('default', false, false, false, false, authority);
    try {
      await f.start();
      await f.approve('task.spawn');
      await f.approve('agent/general');
      await until(async () => (f.childCalls === 1 ? true : undefined));
      await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
      const calls = f.calls.length;
      // The child is still live. A second policy reader must not turn this
      // opaque ceiling into idle authority, even as that reader's trust changes.
      f.drift(false);
      f.release();
      const carrier = await until(async () =>
        (await f.store.listExecutions('s')).find(
          (execution) => execution.childSessionId && execution.status === 'succeeded',
        ),
      );
      expect(carrier.afterTurn).toMatchObject({ authorization: null });
      const queued = await until(async () => {
        const report = await f.pendingResultReport(carrier.id);
        return (report?.receipt as { reason?: string })?.reason === 'idle_authorization_required'
          ? report
          : undefined;
      });
      expect(queued.status).toBe('accepted');
      expect(carrier.delivery).toBe('pending');
      expect(f.policyReads).toBe(0);
      expect(f.calls).toHaveLength(calls);
      expect((await f.client.getView('s')).runs).toHaveLength(1);
      await until(async () => (!f.runtime.getLifecycleState().busy ? true : undefined));
      await f.client.startRun('s', {
        expectedStoreId: f.expectedStoreId,
        commandId: 'ordinary-after-drift',
        kind: 'run.start',
        content: 'Use the pending child report.',
      });
      await f.runtime.waitForCommand('ordinary-after-drift', { timeoutMs: 8000 });
      const view = await f.client.getView('s');
      expect(view.runs.map((run) => run.originCommandId)).toEqual(['work', 'ordinary-after-drift']);
      expect((await f.store.getCommand(queued.id))?.receipt).toMatchObject({
        runId: view.runs.at(-1)!.id,
        mode: 'active',
        outcome: 'report_received',
      });
      expect(view.messages.filter((message) => message.agentResult)).toHaveLength(0);
      expect(f.childCalls).toBe(1);
      expect(f.reports).toBe(0);
      expect(f.calls.slice(calls)).toHaveLength(1);
      expect(f.permissionRevisions).toContain('changed');
      expect(JSON.stringify(f.calls.at(-1)!.messages)).toContain(
        'ORIGINAL_CHILD_RESULT complete tail',
      );
    } finally {
      await f.close();
    }
  }, 25000);

test('explicit idle authority still takes precedence over a dual injected permission host', async () => {
  const f = await fixture(true, false, false, false, false, 'both');
  try {
    await f.start();
    await f.approve('task.spawn');
    await f.approve('agent/general');
    await until(async () => (f.childCalls === 1 ? true : undefined));
    await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
    f.release();
    const report = await until(async () =>
      (await f.client.getView('s')).runs.find((run) => run.originCommandId.startsWith('report-')),
    );
    await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
    expect(f.policyReads).toBe(0);
    expect(f.childCalls).toBe(1);
    expect(f.reports).toBe(1);
    expect(
      (await f.client.getView('s')).messages.filter((message) => message.agentResult),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 25000);

for (const change of ['permission mode change', 'workspace trust revocation'] as const) {
  test(`default delivery survives ${change} and authorizes new tools independently`, async () => {
    const f = await fixture('default', true, true);
    try {
      await f.start();
      await f.approve('task.spawn');
      const originalJob = await f.approve('agent/general');
      await until(async () => (f.childCalls === 1 ? true : undefined));
      await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
      expect((await f.client.getView('s')).runs).toMatchObject([
        { originCommandId: 'work', status: 'completed' },
      ]);
      expect(await f.store.getExecution(originalJob.executionId)).toMatchObject({
        status: 'running',
        afterTurn: { authorization: { reuseForDelivery: true } },
      });
      const { client, expectedStoreId } = f;
      const identity = { storeId: expectedStoreId };
      if (change === 'workspace trust revocation') {
        const trust = await client.getWorkspaceTrust('w', identity);
        expect(trust.trusted).toBe(true);
        await client.setWorkspaceTrust('w', {
          expectedStoreId,
          commandId: 'revoke-trust',
          trusted: false,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
          ifRevision: trust.revision,
        });
        expect((await client.getWorkspaceTrust('w', identity)).trusted).toBe(false);
      } else {
        const mode = await client.getPermissionMode('s', identity);
        expect(mode.mode).toBe('accept_edits');
        await client.setPermissionMode('s', {
          expectedStoreId,
          commandId: 'change-mode',
          mode: 'full',
          ifRevision: mode.revision,
          ifDefaultRevision: mode.defaultRevision,
          makeDefault: false,
        });
        expect((await client.getPermissionMode('s', identity)).mode).toBe('full');
      }
      f.release();
      const report = await until(async () =>
        (await f.store.getView('s')).runs.find((run) => run.originCommandId.startsWith('report-')),
      );
      if (change === 'permission mode change') {
        const card = await f.approve('task.spawn', 'deny');
        expect((await f.store.getExecution(card.executionId))?.runId).toBe(report.id);
      }
      await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
      const executions = await f.store.listExecutions('s');
      expect(executions.filter((e) => e.childSessionId)).toMatchObject([
        {
          id: originalJob.executionId,
          status: 'succeeded',
          delivery: 'consumed',
          resultAcceptance: { runId: report.id },
        },
      ]);
      const newSpawns = executions.filter(
        (e) => e.definitionId === 'task.spawn' && e.runId === report.id,
      );
      expect(newSpawns).toHaveLength(1);
      expect(newSpawns[0]!.status).toBe('failed');
      expect(newSpawns[0]!.authorization?.dispatched).toBeFalsy();
      if (change === 'workspace trust revocation') {
        expect(newSpawns[0]!.result).toMatchObject({
          details: {
            code: 'permission_denied',
            reason: 'workspace_untrusted',
            adapterAttempted: false,
            dispatchCommitted: false,
          },
        });
      }
      expect((await f.client.getView('s')).runs).toMatchObject([
        { originCommandId: 'work', status: 'completed' },
        { originCommandId: report.originCommandId, status: 'completed' },
      ]);
      expect(f.childCalls).toBe(1);
      expect(f.reports).toBe(2);
    } finally {
      await f.close();
    }
  }, 25000);
}

test('default report final source digest rejects changed original Tool intent while preserving the child result', async () => {
  const f = await fixture('default');
  try {
    await f.start();
    const tool = await f.approve('task.spawn');
    await f.approve('agent/general');
    await until(async () => (f.childCalls === 1 ? true : undefined));
    await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
    const originalTool = (await f.store.getExecution(tool.executionId))!;
    const db = new Database(join(f.profile.profilePath, 'core.db'));
    try {
      db.exec('PRAGMA busy_timeout=1000');
      db.run('UPDATE execution SET intent_json=? WHERE id=?', [
        JSON.stringify({
          ...(originalTool.input as Record<string, Json>),
          key: 'changed-original',
        }),
        tool.executionId,
      ]);
    } finally {
      db.close();
    }
    f.release();
    const carrier = await until(async () =>
      (await f.store.listExecutions('s')).find(
        (e) => e.childSessionId && e.delivery === 'suppressed',
      ),
    );
    expect(carrier.status).toBe('succeeded');
    expect(carrier.deliveryReason).toBe('source_unverifiable');
    expect((await f.store.getView('s')).runs).toHaveLength(1);
    expect(f.childCalls).toBe(1);
    expect(f.reports).toBe(0);
  } finally {
    await f.close();
  }
}, 20000);

async function plannedReport(singleSlot: boolean, driftPlan = false, continued = false) {
  const f = await fixture('default', false, false, true, singleSlot);
  let phase = 'initial_plan_and_original_approvals';
  try {
    await f.start();
    const review = await until(async () =>
      (
        await f.client.listInteractions('s', { storeId: f.expectedStoreId, state: 'pending' })
      ).interactions.find((card) => card.kind === 'plan_review'),
    );
    expect(f.childCalls).toBe(0);
    expect((await f.store.listExecutions('s')).filter((e) => e.childSessionId)).toHaveLength(0);
    await f.client.answerInteraction('s', review.id, {
      expectedStoreId: f.expectedStoreId,
      commandId: 'plan-approve',
      expectedRevision: review.revision,
      answer: { kind: 'plan_review', decision: 'approve' },
    });
    const task = await f.approve('task.spawn');
    const carrier = await f.approve('agent/general');
    expect(carrier.executionId).not.toBe(task.executionId);
    await until(async () => (f.childCalls === 1 ? true : undefined));
    if (singleSlot) {
      const heldModelId = await until(async () => f.heldParentModelId);
      const heldModel = (await f.store.getExecution(heldModelId))!;
      expect(heldModel).toMatchObject({
        kind: 'model',
        definitionId: 'parent',
        originCommandId: 'work',
        sessionId: 's',
        status: 'planned',
      });
      f.release();
      await until(async () =>
        (await f.store.listExecutions('s')).find(
          (e) => e.id === carrier.executionId && e.status === 'succeeded',
        ),
      );
      expect(
        (await f.store.getView('s')).runs.find((run) => run.originCommandId === 'work')!.isActive,
      ).toBe(true);
      expect(f.reports).toBe(0);
      expect((await f.store.getExecution(heldModelId))!.status).toBe('planned');
      const pending = await until(() => f.pendingResultReport(carrier.executionId));
      expect(pending.kind).toBe('job.report');
      expect(pending.status).toBe('accepted');
      expect(
        (await f.store.getView('s')).runs.filter((run) => run.originCommandId === pending.id),
      ).toHaveLength(0);
      f.releaseParent();
    }
    phase = 'original_work_wait';
    await f.runtime.waitForCommand('work', { timeoutMs: 8000 });
    const parent = (await f.store.getView('s')).runs.find((run) => run.originCommandId === 'work')!;
    expect(parent.status).toBe('completed');
    expect(
      (await f.store.listExecutions('s'))
        .filter((e) => e.definitionId === 'planning.update')
        .map((e) => e.status),
    ).toEqual(['succeeded', 'succeeded']);
    if (driftPlan) {
      const head = (await f.store.getExtensionRecord({
        sessionId: 's',
        extensionId: planningExtensionId,
        key: 'plan.current',
      }))!;
      const db = new Database(join(f.profile.profilePath, 'core.db'));
      try {
        db.exec('PRAGMA busy_timeout=1000');
        db.run(
          "UPDATE extension_record SET revision=revision+1,json=? WHERE extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
          [
            JSON.stringify({ ...(head.value as Record<string, Json>), digest: '0'.repeat(64) }),
            planningExtensionId,
            's',
            'plan.current',
          ],
        );
      } finally {
        db.close();
      }
    }
    if (continued) {
      phase = 'pause_original_work';
      await f.runtime.submitCommand({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        subjectId: 'user',
        commandId: 'pause-planned',
        request: { kind: 'run.start', content: '暂停当前任务 work' },
      });
      await f.runtime.waitForCommand('pause-planned', { timeoutMs: 8000 });
    }
    f.release();
    if (continued) {
      phase = 'paused_report_suppression';
      await until(async () =>
        (await f.store.getExecution(carrier.executionId))?.delivery === 'suppressed'
          ? true
          : undefined,
      );
      phase = 'continue_original_work_wait';
      await f.runtime.submitCommand({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        subjectId: 'user',
        commandId: 'continue-planned',
        request: { kind: 'run.start', content: '继续当前任务 work' },
      });
      await f.runtime.waitForCommand('continue-planned', { timeoutMs: 8000 });
    }
    if (singleSlot) {
      const consumed = (await f.store.getExecution(carrier.executionId))!;
      expect(consumed.delivery).toBe('consumed');
      expect(consumed.resultAcceptance?.runId).toBe(parent.id);
      expect((await f.store.getView('s')).runs).toHaveLength(1);
      expect(f.reports).toBe(0);
      const acceptedModel = (await f.store.listExecutions('s'))
        .filter((execution) => execution.runId === parent.id && execution.kind === 'model')
        .at(-1)!;
      const acceptedInput = await f.runtime.readModelInput({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'user',
        sessionId: 's',
        executionId: acceptedModel.id,
      });
      // A child result can commit while the parent's progress Tool is running.
      // Model projection must close that exact call before inserting a user Source.
      const progressCall = acceptedInput.request.messages.findIndex((message) =>
        message.toolCalls?.some(
          (call) =>
            (call.name === 'update_plan_progress' || call.name === 'planning.update') &&
            JSON.parse(call.arguments).status === 'completed',
        ),
      );
      expect(progressCall).toBeGreaterThanOrEqual(0);
      const progress = acceptedInput.request.messages[progressCall]!;
      expect(acceptedInput.request.messages[progressCall + 1]).toMatchObject({
        role: 'tool',
        toolCallId: progress.toolCalls![0]!.id,
      });
      expect(
        acceptedInput.request.messages.some(
          (message) =>
            message.sourceIds?.includes(consumed.resultAcceptance!.sourceId) &&
            message.content.includes('ORIGINAL_CHILD_RESULT'),
        ),
      ).toBe(true);
      return;
    }
    let continuedCommand: Awaited<ReturnType<typeof f.store.getCommand>> = null;
    if (continued) {
      phase = 'continued_report_proof';
      continuedCommand = await until(async () => {
        const database = new Database(join(f.profile.profilePath, 'core.db'), { readonly: true });
        try {
          const row = database
            .query(
              "SELECT id FROM command WHERE kind='job.report.continue' AND status='applied' AND json_extract(request_json,'$.executionId')=?",
            )
            .get(carrier.executionId) as { id: string } | null;
          return row ? (await f.store.getCommand(row.id))! : undefined;
        } finally {
          database.close();
        }
      });
    }
    const report = continuedCommand
      ? (await f.store.getRun((continuedCommand.receipt as { runId: string }).runId))!
      : await until(async () =>
          (await f.store.getView('s')).runs.find((run) =>
            run.originCommandId.startsWith('report-'),
          ),
        );
    phase = 'exact_report_command_wait';
    await f.runtime.waitForCommand(report.originCommandId, { timeoutMs: 8000 });
    phase = 'historical_receipt_and_plan_assertions';
    if (continuedCommand) {
      const originalId = (continuedCommand.request as { originalReportCommandId: string })
        .originalReportCommandId;
      expect((await f.store.getCommand(originalId))!).toMatchObject({
        kind: 'job.report',
        status: 'rejected',
        receipt: { reason: 'work_paused' },
      });
      const result = (await f.store.getExecution(carrier.executionId))!;
      expect(await readContinuedReportOrigin(f.runtime, continuedCommand, result)).toBe(originalId);
      const qualificationId = (continuedCommand.request as { continuationCommandId: string })
        .continuationCommandId;
      const qualification = (await f.store.getCommand(qualificationId))!;
      const damagedRuntime = new Proxy(f.runtime, {
        get(target, key) {
          if (key === 'getCommand')
            return async (id: string) =>
              id === qualification.id
                ? {
                    ...qualification,
                    request: {
                      ...(qualification.request as Record<string, Json>),
                      subscriptionDigest: 'wrong-subscription',
                    },
                  }
                : target.getCommand(id);
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      let rejected = false;
      try {
        await readContinuedReportOrigin(damagedRuntime, continuedCommand, result);
      } catch (error) {
        expect((error as { code: string }).code).toBe('planning_run_scope_unavailable');
        rejected = true;
      }
      expect(rejected).toBe(true);
    }
    if (driftPlan) {
      const failed = (await f.store.getRun(report.id))!;
      if (failed.status !== 'failed' || f.reports !== 0)
        console.error(
          'planned-report-head-drift-facts',
          JSON.stringify({
            parent: { id: parent.id, status: parent.status, requirements: parent.requirements },
            report: {
              id: failed.id,
              status: failed.status,
              reason: failed.reason,
              requirements: failed.requirements,
            },
            head: await f.store.getExtensionRecord({
              sessionId: 's',
              extensionId: planningExtensionId,
              key: 'plan.current',
            }),
            command: await f.store.getCommand(report.originCommandId),
            executions: (await f.store.listExecutions('s'))
              .filter((e) => e.runId === report.id)
              .map((e) => ({
                id: e.id,
                kind: e.kind,
                status: e.status,
                parentExecutionId: e.parentExecutionId,
                result: e.result,
              })),
            reports: f.reports,
            childCalls: f.childCalls,
          }),
        );
      expect(failed.status).toBe('failed');
      expect(failed.requirements).toEqual(parent.requirements);
      const model = (await f.store.listExecutions('s')).find(
        (e) => e.runId === report.id && e.kind === 'model',
      )!;
      expect(model.status).toBe('failed');
      expect((model.result as Record<string, Json>).code).toBe('necessary_condition_unsatisfied');
      expect(f.reports).toBe(0);
      expect(f.childCalls).toBe(1);
      expect((await f.store.getExecution(carrier.executionId))!.status).toBe('succeeded');
      expect(
        (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions.filter(
          (card) => card.kind === 'plan_review',
        ),
      ).toHaveLength(1);
      return;
    }
    const reportAfter = (await f.store.getRun(report.id))!;
    if (reportAfter.status !== 'completed')
      console.error(
        'original-planned-report-facts',
        JSON.stringify({
          parent: {
            id: parent.id,
            status: parent.status,
            sessionId: parent.sessionId,
            originStoreId: parent.originStoreId,
            rootWorkCommandId: parent.rootWorkCommandId,
            rootWorkSeq: parent.rootWorkSeq,
            requirements: parent.requirements,
          },
          report: {
            id: reportAfter.id,
            status: reportAfter.status,
            reason: reportAfter.reason,
            sessionId: reportAfter.sessionId,
            originStoreId: reportAfter.originStoreId,
            rootWorkCommandId: reportAfter.rootWorkCommandId,
            rootWorkSeq: reportAfter.rootWorkSeq,
            requirements: reportAfter.requirements,
          },
          command: await f.store.getCommand(report.originCommandId),
          executions: (await f.store.listExecutions('s'))
            .filter((e) => e.runId === report.id)
            .map((e) => ({
              id: e.id,
              kind: e.kind,
              status: e.status,
              runId: e.runId,
              originCommandId: e.originCommandId,
              parentExecutionId: e.parentExecutionId,
              result: e.result,
            })),
        }),
      );
    expect(reportAfter.status).toBe('completed');
    expect(reportAfter.requirements).toEqual(parent.requirements);
    expect(reportAfter.requirements.length).toBeGreaterThan(0);
    expect(
      await f.store.getExtensionRecord({
        sessionId: 's',
        extensionId: planningExtensionId,
        key: `run/${report.id}/plan.required`,
      }),
    ).toBeNull();
    expect(
      (await f.client.listInteractions('s', { storeId: f.expectedStoreId })).interactions.filter(
        (card) => card.kind === 'plan_review',
      ),
    ).toHaveLength(1);
    expect(f.reports).toBe(report.originCommandId.startsWith('report-') ? 1 : 0);
    expect(f.childCalls).toBe(1);
  } catch (error) {
    // Failure-only isolated fixture evidence; never expose request bodies or configuration.
    try {
      const database = new Database(join(f.profile.profilePath, 'core.db'), { readonly: true });
      try {
        const aliases = new Map<string, string>();
        const alias = (value: unknown) => {
          if (value === null || value === undefined) return null;
          const key = String(value);
          if (!aliases.has(key)) aliases.set(key, `id${aliases.size + 1}`);
          return aliases.get(key)!;
        };
        const record = (value: unknown): Record<string, unknown> =>
          value !== null && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : {};
        const parse = (value: unknown) => record(JSON.parse(String(value ?? '{}')));
        const code = (value: unknown) =>
          typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,96}$/.test(value) ? value : null;
        const runs = database
          .query(
            'SELECT id,session_id,origin_command_id,root_work_command_id,root_work_seq,status,is_active,reason,config_json FROM run ORDER BY rowid',
          )
          .all()
          .map((value) => {
            const row = record(value);
            return {
              id: alias(row.id),
              session: alias(row.session_id),
              origin: alias(row.origin_command_id),
              work: alias(row.root_work_command_id),
              workSeq: String(row.root_work_seq),
              status: code(row.status),
              active: Boolean(row.is_active),
              reason: code(row.reason),
              configurationKind: code(record(parse(row.config_json).snapshot).kind),
            };
          });
        const executions = database
          .query(
            'SELECT id,session_id,run_id,kind,adapter_id,state,dispatched,result_json,decision_source_json FROM execution ORDER BY rowid',
          )
          .all()
          .map((value) => {
            const row = record(value),
              result = parse(row.result_json),
              source = parse(row.decision_source_json);
            const interpreting = record(source.humanInputInterpretation);
            return {
              id: alias(row.id),
              session: alias(row.session_id),
              run: alias(row.run_id),
              kind: code(row.kind),
              definition: code(row.adapter_id),
              state: code(row.state),
              dispatched: Boolean(row.dispatched),
              resultCode: code(result.code ?? record(result.details).code),
              interpretedInput: alias(interpreting.inputCommandId),
            };
          });
        const commands = database
          .query(
            "SELECT id,kind,status,request_json,receipt_json FROM command WHERE kind IN('human.input','human.input.decision','input.follow_up','input.steer','job.report','job.report.continue','run.start') ORDER BY rowid",
          )
          .all()
          .map((value) => {
            const row = record(value),
              request = parse(row.request_json),
              receipt = parse(row.receipt_json),
              proposal = record(request.proposal);
            return {
              id: alias(row.id),
              kind: code(row.kind),
              status: code(row.status),
              raw: alias(request.inputCommandId ?? receipt.humanInputCommandId),
              observedRun: alias(request.observedRunId),
              decision: alias(receipt.decisionCommandId),
              business: alias(receipt.businessCommandId),
              processing: alias(receipt.processingCommandId),
              run: alias(receipt.runId),
              continuationRun: alias(receipt.continuationRunId),
              state: code(receipt.state),
              applicationState: code(receipt.applicationState),
              outcome: code(receipt.outcome),
              reason: code(receipt.reason),
              relation: code(proposal.relation),
              purpose: code(proposal.purpose),
              targetWork: alias(proposal.targetRootWorkCommandId),
              selectionEffect: code(proposal.selectionEffect),
            };
          });
        const events = database
          .query('SELECT cursor,object_id,type FROM change_event ORDER BY cursor DESC LIMIT 96')
          .all()
          .reverse()
          .map((value) => {
            const row = record(value);
            return {
              cursor: String(row.cursor),
              object: alias(row.object_id),
              type: code(row.type),
            };
          });
        console.error(
          'planned-report-failure-state',
          JSON.stringify({
            phase,
            errorCode: code(record(error).code),
            singleSlot,
            driftPlan,
            continued,
            cursor: (await f.store.getMetadata()).lastChangeCursor,
            runs,
            executions,
            commands,
            events,
          }),
        );
      } finally {
        database.close();
      }
    } catch {
      console.error(
        'planned-report-failure-state',
        JSON.stringify({ phase, diagnosticUnavailable: true }),
      );
    }
    throw error;
  } finally {
    await f.close();
  }
}
test(
  'default after_turn preserves original per-Run plan approval and completed receipt without repeating plan intent in the report',
  () => plannedReport(false),
  25000,
);
test(
  'single-slot planned parent consumes the completed child result in its active Run before finishing',
  () => plannedReport(true),
  25000,
);

test(
  'default report inherits the original plan condition and changed head refuses report Model before Provider IO',
  () => plannedReport(false, true),
  25000,
);
