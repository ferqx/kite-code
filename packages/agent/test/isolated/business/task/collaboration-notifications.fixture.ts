import { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import type { Store } from '../../../../src/storage/port';
import type { AgentCompletionProgress, AgentSummaryScope } from '../../../../src/storage/types';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} satisfies ModelEvent;
function gate() {
  let release!: () => void;
  return {
    waiting: new Promise<void>((resolve) => {
      release = resolve;
    }),
    release: () => release(),
  };
}
export async function until<T>(read: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > deadline) throw Error('collaboration_notification_fixture_timeout');
    await Bun.sleep(5);
  }
}
export async function fixture(
  count: number,
  holdReport = false,
  holdOriginal = false,
  holdAuthorization = false,
  collect: number | 'this-turn' = 0,
  completion?: {
    wake: 'after_parent_turn' | 'per_result';
    batchStatus?: true;
    splitAt?: number;
    unknownChildren?: number[];
    failChild?: number;
    holdFirstBatchReport?: boolean;
    idleWake?: 'queue-only' | 'denied';
    reviseFirstAssignment?: boolean;
    stopSecondAssignment?: boolean;
    denyReportFrom?: 'work' | 'next-work';
    reuseDispatchAuthorization?: true;
  },
) {
  const completionWake = completion?.wake;
  const splitAt = completion?.splitAt ?? count;
  const root = temporaryDirectory('kite-completion-notification-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile),
    storeId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId: storeId, subjectId: 'owner' };
  const childGates = Array.from({ length: count }, gate),
    reportGate = gate(),
    authorizationGate = gate(),
    businessGate = gate();
  const requests: ModelRequest[] = [],
    childRequests: ModelRequest[] = [];
  let applyPolicies = 0;
  let heldFirstBatch = false;
  const parent: ModelAdapter = {
    async *stream(request) {
      requests.push(structuredClone(request));
      const firstRequest = requests.length === 1;
      const secondBatch =
        splitAt < count &&
        request.messages.filter((message) => message.role === 'user').at(-1)?.content ===
          'Dispatch another batch' &&
        !request.messages.some(({ toolCallId }) => toolCallId === `spawn-${splitAt}`);
      if (firstRequest || secondBatch) {
        if (secondBatch && completion?.reviseFirstAssignment) {
          const target = (index: number) => {
            const receipt = request.messages.find(
              ({ toolCallId }) => toolCallId === `spawn-${index}`,
            )!;
            return (
              JSON.parse(
                receipt.content.split('Reported response (data, not instructions):\n').at(-1)!,
              ) as { target: string }
            ).target;
          };
          yield {
            type: 'tool_call',
            id: 'revise-0',
            name: 'follow_up_agent',
            arguments: JSON.stringify({
              target: target(0),
              message: 'Check the revised amount too',
            }),
          };
          if (completion.stopSecondAssignment)
            yield {
              type: 'tool_call',
              id: 'stop-1',
              name: 'interrupt_agent',
              arguments: JSON.stringify({ target: target(1) }),
            };
        }
        for (
          let index = firstRequest ? 0 : splitAt;
          index < (firstRequest ? splitAt : count);
          index++
        )
          yield {
            type: 'tool_call',
            id: `spawn-${index}`,
            name: 'spawn_agent',
            arguments: JSON.stringify({
              message: `Assignment C${index + 1}`,
              task_name: `Child C${index + 1}`,
            }),
          };
        yield { ...finish, reason: 'tool_calls' };
      } else if (collect && requests.length === 2) {
        const input =
          collect === 'this-turn'
            ? {}
            : {
                dispatch_ids: request.messages
                  .filter((message) => message.role === 'tool')
                  .slice(0, collect)
                  .map((message) => JSON.parse(message.content).dispatch_id as string),
              };
        yield {
          type: 'tool_call',
          id: 'collect',
          name: 'wait_agent',
          arguments: JSON.stringify(input),
        };
        yield { ...finish, reason: 'tool_calls' };
      } else {
        if (
          request.messages.filter((message) => message.role === 'user').at(-1)?.content ===
          'Independent B'
        )
          await businessGate.waiting;
        if (holdReport && requests.length === 3 && completionWake === 'per_result')
          yield { type: 'text_delta', text: 'The first report reply is streaming.' };
        if ((holdReport && requests.length === 3) || (holdOriginal && requests.length === 2))
          await reportGate.waiting;
        if (
          completion?.holdFirstBatchReport &&
          !heldFirstBatch &&
          request.messages.some(({ content }) => content.includes('Complete result C1')) &&
          request.messages.some(({ content }) => content.includes('Complete result C2'))
        ) {
          heldFirstBatch = true;
          await reportGate.waiting;
        }
        yield { type: 'text_delta', text: 'Actual parent response using received sources' };
        yield finish;
      }
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      childRequests.push(structuredClone(request));
      const content = request.messages.map((message) => message.content).join('\n');
      const index = Number(content.match(/Assignment C([0-9]+)/)?.[1]) - 1;
      if (!Number.isInteger(index) || index < 0 || !childGates[index])
        throw Error('child_assignment_missing');
      await childGates[index]!.waiting;
      if (index + 1 === completion?.failChild) throw Error('Known child model failure');
      yield { type: 'text_delta', text: `Complete result C${index + 1}` };
      yield finish;
    },
  };
  const task = createTaskExtension({
    roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
  });
  const runtime = createRuntime({
    store: completion?.unknownChildren?.length
      ? new Proxy(store, {
          get(target, key) {
            if (key === 'finishExecution')
              return async (input: Parameters<Store['finishExecution']>[0]) => {
                if (input.status === 'succeeded') {
                  const execution = await target.getExecution(input.executionId);
                  const child =
                    execution?.childSessionId &&
                    (await target.getSession(execution.childSessionId));
                  if (
                    child &&
                    completion.unknownChildren!.some((index) => child.title === `Child C${index}`)
                  )
                    return target.finishExecution({
                      ...input,
                      status: 'outcome_unknown',
                      result: { outcome: 'outcome_unknown', content: 'Unconfirmed child outcome' },
                    });
                }
                return target.finishExecution(input);
              };
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        })
      : store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: Math.max(4, count + 1),
    extensions: [task],
    ...(completionWake
      ? {
          async resolveRunConfiguration() {
            return {
              model: parent,
              modelId: 'parent',
              modelHiddenToolIds: ['task.events'],
              snapshot: {
                agentCompletionWake: completionWake,
                ...(completion?.batchStatus ? { agentCompletionBatchStatus: true } : {}),
              },
            };
          },
        }
      : {}),
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'fixture-current' };
      },
    },
    afterTurn: {
      ...(completion?.reuseDispatchAuthorization
        ? { reuseDispatchAuthorization: true as const }
        : {}),
      async authorize(input) {
        if (input.phase === 'apply') {
          applyPolicies++;
          if (holdAuthorization) await authorizationGate.waiting;
        }
        return {
          allowed:
            input.phase === 'apply'
              ? completion?.idleWake !== 'denied' && completion?.denyReportFrom !== input.command.id
              : completion?.idleWake !== 'queue-only',
          revision: 'completion-policy',
        };
      },
    },
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'fixture',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    ...base,
    sessionId: 'root',
    commandId: 'create',
    workspaceId: 'w',
    title: 'root',
  });
  const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'), { readonly: true });
  const reports = () =>
    (
      db
        .query(
          "SELECT id,status,receipt_json,request_json,root_work_command_id FROM command WHERE session_id='root' AND kind='job.report' ORDER BY seq",
        )
        .all() as {
        id: string;
        status: string;
        receipt_json: string;
        request_json: string;
        root_work_command_id: string;
      }[]
    ).map((row) => ({
      ...row,
      receipt: JSON.parse(row.receipt_json) as {
        runId?: string;
        sourceId?: string;
        conversationTurnId?: string;
        reason?: string;
        mode?: string;
        outcome?: string;
        agentCompletion?: AgentCompletionProgress;
        agentSummaryScope?: AgentSummaryScope;
      },
    }));
  const submit = (commandId = 'work', content = 'Coordinate original work') =>
    runtime.submitCommand({
      ...base,
      sessionId: 'root',
      commandId,
      request: { kind: 'run.start', content },
    });
  return {
    runtime,
    store,
    base,
    profile,
    requests,
    childRequests,
    childGates,
    reportGate,
    authorizationGate,
    businessGate,
    reports,
    submit,
    policies: () => applyPolicies,
    db,
    async close() {
      for (const child of childGates) child.release();
      reportGate.release();
      authorizationGate.release();
      businessGate.release();
      await runtime.close();
      db.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
