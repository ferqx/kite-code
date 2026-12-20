import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { canonicalJson, semanticDigest } from '../../../src/json';
import { ModelOutputWriter } from '../../../src/model-output';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage';

type Call = { id: string; definitionId: string; input: Json };
const spawn = (id: string): Call => ({ id, definitionId: 'task.spawn', input: { prompt: id } });
const wait = (id: string, input: Json = {}): Call => ({ id, definitionId: 'task.events', input });

async function rejected(read: Promise<unknown>, code: string) {
  expect(await read.catch((error) => error)).toMatchObject({ code });
}

async function fixture() {
  const dataRoot = temporaryDirectory('kite-run-agent-wait-refs-');
  const profile = { dataRoot, profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const sessionId = 'root';
  const scope = { expectedStoreId, sessionId, subjectId: 'owner' };
  await store.createWorkspace({
    expectedStoreId,
    id: 'workspace',
    rootUri: 'file:///fixture',
    name: 'fixture',
  });
  await store.createSession({
    ...scope,
    workspaceId: 'workspace',
    commandId: 'create',
    title: 'fixture',
  });
  const owner = (await store.acquireSessionOwner(sessionId, 'fixture'))!;
  const owned = { expectedStoreId, owner };
  const database = new Database(join(dataRoot, profile.profile, 'core.db'));
  const artifacts = createArtifactStore({ profile, store });
  const dispatch = async (executionId: string, input: Json, source: Json) =>
    store.markDispatching({
      ...owned,
      executionId,
      authorization: {
        allowed: true,
        revision: 'fixture',
        definitionVersion: '1',
        inputDigest: await semanticDigest(input),
      },
      requirements: [],
      freshness: { checked: true, source },
    });
  const startRun = async (commandId: string) => {
    await store.acceptCommand({
      ...scope,
      commandId,
      request: { kind: 'run.start', content: 'work' },
    });
    return store.startRun({ ...owned, commandId, configuration: {} });
  };
  const decision = async (
    run: Awaited<ReturnType<typeof startRun>>,
    modelExecutionId: string,
    calls: Call[],
    output: 'inline' | 'artifact' = 'inline',
  ) => {
    const stepId = `step-${modelExecutionId}`;
    const selected = [...new Set(calls.map(({ definitionId }) => definitionId))];
    const binding = selected.map((id) => ({ id, version: '1', extensionId: 'builtin.task' }));
    const input = { tools: selected.map((id) => ({ id, definitionVersion: '1' })) };
    const source = { kind: 'model_request', toolBindings: binding };
    const runScope = {
      ...owned,
      sessionId,
      runId: run.id,
      originCommandId: run.originCommandId,
      stepId,
    };
    await store.planExecution({
      ...runScope,
      executionId: modelExecutionId,
      callId: modelExecutionId,
      kind: 'model',
      definitionId: 'model-adapter',
      definitionVersion: '1',
      input,
      decisionSource: source,
    });
    await dispatch(modelExecutionId, input, source);
    const toolCalls = calls.map(({ id, definitionId, input }) => ({
      id,
      name: definitionId,
      arguments: JSON.stringify(input),
    }));
    let result: Json = { content: '', toolCalls };
    if (output === 'artifact') {
      let artifactSequence = 0;
      const writer = new ModelOutputWriter(
        {
          storeId: expectedStoreId,
          sessionId,
          subjectId: scope.subjectId,
          executionId: modelExecutionId,
        },
        (value) =>
          artifacts.publish({
            ...scope,
            refId: `${modelExecutionId}-out-${++artifactSequence}`,
            scope: { kind: 'execution', id: modelExecutionId },
            mediaType: 'application/vnd.kite.model-output+json',
            content: Buffer.from(canonicalJson(value)),
          }),
        (modelOutput) =>
          store.persistModelPartial({
            ...owned,
            executionId: modelExecutionId,
            content: '',
            modelOutput,
          }),
      );
      for (const call of toolCalls) await writer.call(call);
      result = {
        content: '',
        toolCalls: [],
        modelOutput: writer.descriptor(true) as unknown as Json,
        modelToolCalls: await Promise.all(
          calls.map(async ({ id, definitionId, input }) => ({
            id,
            name: definitionId,
            inputDigest: await semanticDigest(input),
          })),
        ),
      };
    }
    await store.finishExecution({
      ...owned,
      executionId: modelExecutionId,
      status: 'succeeded',
      result,
    });
    const tool = async (call: Call) => {
      const executionId = `tool-${call.id}`;
      const source = { kind: 'model_decision', modelExecutionId };
      await store.planExecution({
        ...runScope,
        executionId,
        callId: call.id,
        kind: 'tool',
        definitionId: call.definitionId,
        definitionVersion: '1',
        input: call.input,
        decisionSource: source,
      });
      return {
        executionId,
        dispatch: () => dispatch(executionId, call.input, source),
        finish: (status: 'succeeded' | 'failed' = 'succeeded') =>
          store.finishExecution({ ...owned, executionId, status, result: {} }),
        child: {
          ...owned,
          sessionId,
          extensionId: 'builtin.task',
          originCommandId: run.originCommandId,
          parentExecutionId: executionId,
          operationKey: `dispatch-${call.id}`,
          request: {
            kind: 'agent' as const,
            configurationId: 'worker',
            input: { content: call.id },
          },
          childConfiguration: { id: 'worker', version: '1', snapshot: {} },
        },
      };
    };
    const launch = async (call: Call, status?: 'succeeded' | 'failed') => {
      const creation = await tool(call);
      await creation.dispatch();
      const ref = await store.ensureOperation(creation.child);
      await creation.finish(status);
      return ref;
    };
    return { tool, launch };
  };
  const state = async (executionId: string) =>
    (await store.getSessionState(sessionId)).executions.find(({ id }) => id === executionId);
  return {
    database,
    profile,
    scope,
    owned,
    store,
    startRun,
    decision,
    state,
    async close() {
      database.close();
      await artifacts.close();
      await store.close();
      rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

test('the original wait Model seal fixes matching Tool work, including new turns and excluding later decisions', async () => {
  const f = await fixture();
  try {
    const previous = await f.startRun('previous');
    const idle = spawn('idle');
    const active = spawn('active');
    const prior = await f.decision(previous, 'prior', [idle, active]);
    const oldIdle = await prior.launch(idle);
    const oldActive = await prior.launch(active);
    await f.store.finishExecution({
      ...f.owned,
      executionId: oldIdle.executionId!,
      status: 'cancelled',
      result: {},
    });
    await f.store.finishRun({
      ...f.owned,
      runId: previous.id,
      status: 'completed',
      requirements: [],
    });

    const run = await f.startRun('current');
    const newChild = spawn('current-child');
    const failedParent = spawn('failed-parent');
    const first = await f.decision(run, 'before-wait', [newChild, failedParent]);
    const accepted = await first.launch(newChild);
    const failed = await first.launch(failedParent, 'failed');
    const followUp = (agentId: string): Call => ({
      id: `follow-${agentId}`,
      definitionId: 'task.follow_up',
      input: { agentId, content: 'follow up' },
    });
    const [fresh, steering] = [
      followUp(oldIdle.childSessionId!),
      followUp(oldActive.childSessionId!),
    ];
    const followUps = await f.decision(run, 'follow-ups', [fresh!, steering!]);
    const applyFollowUp = async (call: Call, agentId: string) => {
      const tool = await followUps.tool(call);
      await tool.dispatch();
      const applied = await f.store.applyAgentCommand({
        ...tool.child,
        commandId: `command-${call.id}`,
        agentId,
        kind: 'follow_up',
        content: 'follow up',
      });
      await tool.finish();
      return applied.receipt;
    };
    const continued = await applyFollowUp(fresh!, oldIdle.childSessionId!);
    expect(continued.mode).toBe('new_turn');
    expect(await applyFollowUp(steering!, oldActive.childSessionId!)).toMatchObject({
      mode: 'steer',
      ref: oldActive,
    });

    const waiting = wait('waiting');
    const sameBatch = spawn('same-batch');
    const waitDecision = await f.decision(run, 'park', [waiting, sameBatch], 'artifact');
    const parked = await waitDecision.tool(waiting);
    const scope = { ...f.scope, executionId: parked.executionId };
    expect((await f.state(parked.executionId))?.result).toBeNull();
    await rejected(f.store.listRunAgentWaitRefs(scope), 'operation_unverifiable');
    await waitDecision.launch(sameBatch);
    await parked.dispatch();

    const refs = [accepted, continued.ref];
    expect(await f.store.listRunAgentWaitRefs(scope)).toEqual(refs);
    expect(await f.state(parked.executionId)).toMatchObject({
      input: {},
      result: { agentWaitDispatchIds: refs.map(({ executionId }) => executionId) },
    });
    expect((await f.store.getExecution(parked.executionId))?.result).toBeNull();
    await rejected(
      f.store.listRunAgentWaitRefs({ ...scope, subjectId: 'other' }),
      'operation_unverifiable',
    );
    await rejected(
      f.store.listRunAgentWaitRefs({ ...scope, expectedStoreId: 'other' }),
      'store_identity_mismatch',
    );

    const newer = spawn('after-wait');
    const nextDecision = await f.decision(run, 'later', [newer]);
    await nextDecision.launch(newer);
    await f.store.finishExecution({
      ...f.owned,
      executionId: accepted.executionId!,
      status: 'cancelled',
      result: {},
    });
    expect(await f.store.listRunAgentWaitRefs(scope)).toEqual(refs);
    const reopened = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect(await reopened.listRunAgentWaitRefs(scope)).toEqual(refs);
    } finally {
      await reopened.close();
    }

    // A carrier cannot become part of this wait by claiming a different Tool or losing its Model binding.
    f.database.run('UPDATE command SET subject_id=? WHERE id=?', ['other', accepted.commandId]);
    expect(await f.store.listRunAgentWaitRefs(scope)).toEqual([continued.ref]);
    f.database.run('UPDATE execution SET call_id=? WHERE id=?', [
      'unevidenced',
      `tool-${fresh!.id}`,
    ]);
    expect(await f.store.listRunAgentWaitRefs(scope)).toEqual([]);
    expect(await f.state(parked.executionId)).toMatchObject({
      input: {},
      result: { agentWaitDispatchIds: [] },
    });
    expect((await f.store.getExecution(failed.executionId!))?.status).toBe('planned');
  } finally {
    await f.close();
  }
});

test('only active bound empty input exposes a proven empty wait range', async () => {
  const f = await fixture();
  try {
    const run = await f.startRun('current');
    const empty = wait('empty');
    const explicit = wait('explicit', { waitMs: 0 });
    const decision = await f.decision(run, 'waits', [empty, explicit]);
    const original = await decision.tool(empty);
    const observation = await decision.tool(explicit);
    await original.dispatch();
    await observation.dispatch();
    expect(
      await f.store.listRunAgentWaitRefs({ ...f.scope, executionId: original.executionId }),
    ).toEqual([]);
    expect(await f.state(original.executionId)).toMatchObject({
      input: {},
      result: { agentWaitDispatchIds: [] },
    });
    expect(await f.state(observation.executionId)).toMatchObject({
      input: { waitMs: 0 },
      result: null,
    });
    await rejected(
      f.store.listRunAgentWaitRefs({ ...f.scope, executionId: observation.executionId }),
      'operation_unverifiable',
    );
    await original.finish();
    expect((await f.state(original.executionId))?.result).toBeNull();
  } finally {
    await f.close();
  }
});
