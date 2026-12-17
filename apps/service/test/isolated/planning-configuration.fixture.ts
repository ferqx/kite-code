import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { Json } from '@kite-ai/agent/extensions';
import { createWorkingInputFiles } from '@kite-ai/agent/files';
import type { PermissionMode } from '@kite-ai/agent/permissions';
import { type PlanningOptions, planningExtensionId } from '@kite-ai/agent/planning';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { createPermissionManagement } from '../../src/permission-management';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

export type Call = { name: string; input: Json } | null;
export async function until<T>(read: () => Promise<T | null>) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const found = await read();
    if (found !== null) return found;
    if (Date.now() > deadline) throw new Error('planning_configuration_deadline');
    await Bun.sleep(5);
  }
}
export async function fixture(
  planning: PlanningOptions,
  toolIds: string[],
  script: (step: number, f: Fixture) => Promise<Call>,
  policy?: { mode: PermissionMode; trusted?: boolean; exclude?: string[] },
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-planning-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const requests: Record<string, unknown>[] = [];
  const steps = new Map<string, number>();
  let currentCommand = 'work';
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request): Promise<Response> {
      const body = (await request.json()) as Record<string, unknown>;
      requests.push(body);
      let review = false;
      try {
        const messages = body.messages as { role: string; content: string }[];
        review = messages.some((message) => {
          if (message.role !== 'user') return false;
          try {
            return fixtureReviewRequest(message.content)?.purpose === 'authorization_check';
          } catch {
            return false;
          }
        });
      } catch {}
      const step = steps.get(currentCommand) ?? 0;
      if (!review) steps.set(currentCommand, step + 1);
      const call = review ? null : await script(step, f);
      const chunk = {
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
        choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }],
      };
      return new Response(
        `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const configurationPath = join(profile.profilePath, 'config.jsonc');
  const configuration = {
    modelId: 'local',
    models: [
      {
        id: 'local',
        provider: 'compatible',
        model: 'local',
        baseURL: `http://127.0.0.1:${provider.port}/v1`,
      },
    ],
    tools: [...new Set(toolIds)].map((id) => ({
      id,
      definitionVersion:
        id === 'files.read' ? '5' : id === 'files.write' ? '3' : id === 'files.edit' ? '2' : '1',
    })),
    planning: { requirePlan: true },
  };
  writeFileSync(configurationPath, JSON.stringify(configuration), { mode: 0o600 });
  function createHost() {
    return createDefaultProcessConfiguration({
      userConfigurationPath: configurationPath,
      profile,
      planning,
      ...(policy
        ? {
            permissionPolicy: {
              readPolicy: () => ({
                mode: policy.mode,
                workspaceTrust: policy.trusted ?? true,
                revision: 'actual-business-host-1',
                allowed: [
                  { kind: 'model' as const, definitionId: 'local', definitionVersion: '1' },
                  ...configuration.tools
                    .map((tool) => tool.id)
                    .filter((id) => !policy.exclude?.includes(id))
                    .map((id) => ({
                      kind: 'tool' as const,
                      definitionId: id,
                      definitionVersion:
                        id === 'files.read'
                          ? '5'
                          : id === 'files.write'
                            ? '3'
                            : id === 'files.edit'
                              ? '2'
                              : '1',
                    })),
                  ...['planning.write', 'planning.review', 'planning.update'].map((id) => ({
                    kind: 'job' as const,
                    definitionId: `${planningExtensionId}/${id}`,
                    definitionVersion: '1',
                  })),
                ],
              }),
            },
          }
        : {
            permissions: {
              async authorize() {
                return { allowed: true, revision: 'explicit-test-host' };
              },
            },
          }),
    });
  }
  let host = createHost();
  let store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  let expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, sessionId: 's', subjectId: 'user' };
  let workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  let runtime = createRuntime({
    store,
    artifacts: createArtifactStore({
      profile: { dataRoot: profile.dataRoot, profile: profile.profile },
      store,
    }),
    workspaceSerialLocks,
    workingInputFiles: createWorkingInputFiles(),
    permissions: host.permissions!,
    extensions: host.extensions,
    resolveRunConfiguration: host.resolveRunConfiguration,
  });
  host.permissionManagement?.(runtime);
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'private',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    ...base,
    commandId: 'create',
    workspaceId: 'w',
    title: 'planning',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    ...base,
    workspaceId: 'w',
    mode: policy?.mode ?? 'full',
    trusted: policy?.trusted ?? true,
  });
  const f = {
    root,
    workspace,
    configurationPath,
    profile,
    get workspaceSerialLocks() {
      return workspaceSerialLocks;
    },
    configuration,
    get store() {
      return store;
    },
    get runtime() {
      return runtime;
    },
    requests,
    base,
    get commandId() {
      return currentCommand;
    },
    async runId() {
      const command = await store.getCommand(currentCommand);
      const receipt = command?.receipt as Record<string, Json> | null;
      return (await store.listExecutions('s')).find(
        (x) =>
          x.originCommandId === (receipt?.businessCommandId ?? currentCommand) && x.runId !== null,
      )!.runId!;
    },
    async record(key: string) {
      return store.getExtensionRecord({ sessionId: 's', extensionId: planningExtensionId, key });
    },
    async planRef(plan: Record<string, Json>): Promise<string> {
      const messages = requests.at(-1)?.messages as { role: string; content: string }[] | undefined;
      // The frozen history can contain earlier references to the same plan version.
      for (const message of [...(messages ?? [])].reverse()) {
        if (message.role !== 'user') continue;
        try {
          const source = JSON.parse(message.content);
          if (
            source?.kind === 'current_plan_reference' &&
            source.planId === plan.planId &&
            source.version === plan.version &&
            source.digest === plan.digest &&
            typeof source.plan_ref === 'string'
          )
            return source.plan_ref;
        } catch {}
      }
      for (const row of (await store.listExecutions('s')).reverse()) {
        const data = (row.result as { details?: Record<string, Json> } | null)?.details;
        const original = (data?.current ?? data) as Record<string, Json> | undefined;
        if (
          row.status === 'succeeded' &&
          typeof data?.plan_ref === 'string' &&
          original?.planId === plan.planId &&
          original?.version === plan.version &&
          original?.digest === plan.digest
        )
          return data.plan_ref;
      }
      throw Error('fixture_exact_plan_reference_missing');
    },
    async submit(commandId = 'work', sessionId = 's') {
      currentCommand = commandId;
      return runtime.submitCommand({
        ...base,
        sessionId,
        commandId,
        request: { kind: 'run.start', content: `New task: ${commandId}` },
      });
    },
    async done(commandId = currentCommand) {
      const command = await runtime.waitForCommand(commandId, { timeoutMs: 5000 });
      const receipt = command.receipt as Record<string, Json> | null;
      return { command, run: receipt?.runId ? await store.getRun(String(receipt.runId)) : null };
    },
    async answer(kind: 'plan_review' | 'question') {
      const card = await until(
        async () =>
          (
            await store.listInteractions({ expectedStoreId, sessionId: 's', state: 'pending' })
          ).interactions.find((x) => x.kind === kind) ?? null,
      );
      await runtime.answerInteraction({
        ...base,
        commandId: `answer-${card.id}`,
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer:
          kind === 'question' ? { kind, answers: { waive: true } } : { kind, decision: 'approve' },
      });
      return card;
    },
    async reopen() {
      await runtime.close();
      await workspaceSerialLocks.close();
      host = createHost();
      store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      expectedStoreId = (await store.getMetadata()).storeId;
      base.expectedStoreId = expectedStoreId;
      workspaceSerialLocks = createWorkspaceSerialLocks(profile);
      runtime = createRuntime({
        store,
        artifacts: createArtifactStore({
          profile: { dataRoot: profile.dataRoot, profile: profile.profile },
          store,
        }),
        workspaceSerialLocks,
        workingInputFiles: createWorkingInputFiles(),
        permissions: host.permissions!,
        extensions: host.extensions,
        resolveRunConfiguration: host.resolveRunConfiguration,
      });
      host.permissionManagement?.(runtime);
      const controls = createPermissionManagement({ runtime, profile });
      const mode = await controls.readMode(base);
      await controls.setMode({
        ...base,
        commandId: `restored-mode-${expectedStoreId}`,
        mode: policy?.mode ?? 'full',
        makeDefault: false,
        ifRevision: mode.revision,
        ifDefaultRevision: mode.defaultRevision,
      });
      const trust = await controls.readTrust({ ...base, workspaceId: 'w' });
      await controls.setTrust({
        ...base,
        workspaceId: 'w',
        commandId: `restored-trust-${expectedStoreId}`,
        trusted: policy?.trusted ?? true,
        ifRevision: trust.revision,
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
      });
    },
    async close() {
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
    },
  };
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

export async function askAfterFailure(f: Fixture, cause: string, question: string): Promise<Call> {
  const messages = f.requests.at(-1)!.messages as {
    role: string;
    content: string;
    tool_call_id?: string;
  }[];
  const receipt = messages.filter((message) => message.role === 'tool').at(-1)!;
  expect(receipt).toBeDefined();
  expect(typeof receipt.tool_call_id).toBe('string');
  const tool = (await f.store.listExecutions('s')).find(
    (execution) => execution.kind === 'tool' && execution.callId === receipt.tool_call_id,
  )!;
  expect(tool).toBeDefined();
  expect(['failed', 'cancelled', 'outcome_unknown']).toContain(tool.status);
  const raw = tool.result as { content: string; details?: { code?: string; reason?: string } };
  expect([raw.content, raw.details?.code, raw.details?.reason]).toContain(cause);
  const nextModel = (await f.store.listExecutions('s'))
    .filter((execution) => execution.kind === 'model' && execution.runId === tool.runId)
    .at(-1)!;
  const canonical = await f.runtime.readModelInput({
    ...f.base,
    executionId: nextModel.id,
  });
  expect(
    canonical.request.messages.find((message) => message.toolCallId === tool.callId),
  ).toMatchObject({ sourceIds: [tool.id], content: receipt.content });
  const publicCauses: Record<string, string> = {
    plan_approval_required: 'The current plan requires approval before this action can run.',
    plan_file_recovery_required:
      'The plan file and saved plan state require reconciliation. Check the original update before further plan changes.',
    plan_file_changed:
      'The plan file changed from its expected contents or identity. Inspect the current file and original update before further plan changes.',
  };
  expect(receipt.content).toContain(publicCauses[cause] ?? cause);
  return {
    name: 'ask_user',
    input: {
      questions: [
        {
          question,
          options: [
            {
              label: '核实后恢复',
              description: '读取当前原件并重新取得准确批准。',
            },
            { label: '停止任务', description: '保留当前文件和失败证据，停止本次执行。' },
            { label: '仅查看证据', description: '只读核对当前文件和失败原因。' },
          ],
        },
      ],
    },
  };
}
export async function pendingQuestion(f: Fixture) {
  return until(
    async () =>
      (await f.store.listInteractions({ ...f.base, state: 'pending' })).interactions.find(
        (value) => value.kind === 'question',
      ) ?? null,
  );
}
