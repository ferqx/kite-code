import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { authorizationCheckText } from '../../../src/authorization-check-input';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage/types';
import { ensureFixtureAuthorizationCheck } from '../../fixtures/review-behavior';

test('retired Skill installation metadata cannot assert authorization or suppress conversation history', () => {
  const definitionId = 'skills.install';
  const definitionVersion = '1';
  const userRequest = '我想安装一些对项目管理有帮助的技能，你给我推荐一下';
  const assistantProgress = '目前还没有安装技能。';
  const refusal = 'Do not select the previously rejected source.';
  const context: Record<string, Json> = {
    conversation: [
      { role: 'user', content: userRequest },
      { role: 'assistant', content: assistantProgress },
    ],
    refusals: [refusal],
  };
  const target = {
    definitionId,
    definitionVersion,
    executionId: 'install',
    input: { source: 'github', repository: 'publisher/project-skills', directory: 'planning' },
  };
  const authorization = (reviewUserInstructions: boolean) =>
    authorizationCheckText({
      target,
      authorizationContext: context,
      request: {
        invocation: { kind: 'tool', definitionId, definitionVersion },
        context: {
          delegatedSkillInstallation: { originalCommandId: 'request', reviewUserInstructions },
        },
      },
    });
  const current = authorization(true);
  expect(current).not.toContain('The accepted user request explicitly authorizes Kite');
  expect(current).toContain(userRequest);
  expect(current).toContain('publisher/project-skills');
  expect(current).toContain(refusal);
  expect(current).toContain(assistantProgress);
  expect(authorization(false)).toContain(assistantProgress);
});

test('an unsealed permission check stays in the Model directory and the same cursor window after prepare', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-check-directory-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'owned' });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    await store.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 's' });
    await store.acceptCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'original task' },
    });
    const owner = (await store.acquireSessionOwner('s', 'host'))!;
    const run = await store.startRun({
      expectedStoreId,
      owner,
      commandId: 'work',
      configuration: {
        authorizationCheck: {
          id: 'checker',
          version: '1',
          modelId: 'check-model',
          timeoutMs: 3000,
        },
        modelId: 'ordinary',
        tools: [{ id: 'fixture.effect', version: '1', extensionId: 'fixture' }],
      },
    });
    const plan = {
      expectedStoreId,
      owner,
      sessionId: 's',
      runId: run.id,
      originCommandId: 'work',
      definitionVersion: '1',
      decisionSource: { kind: 'host_intent', commandId: 'work' },
    };
    await store.planExecution({
      ...plan,
      executionId: 'target',
      stepId: 'target',
      callId: 'target',
      kind: 'tool',
      definitionId: 'fixture.effect',
      input: { value: 'exact' },
    });
    const check = await ensureFixtureAuthorizationCheck(store, {
      expectedStoreId,
      owner,
      targetExecutionId: 'target',
      policyRevision: 'p1',
      request: { task: 'exact effect' },
      checker: { id: 'checker', version: '1', modelId: 'check-model' },
    });
    // A subsequent ordinary model must not cause pagination to skip the still-unsealed check.
    await store.planExecution({
      ...plan,
      executionId: 'later-model',
      stepId: 'later',
      callId: 'later',
      kind: 'model',
      definitionId: 'ordinary',
      input: { modelId: 'ordinary', requestId: 'later-model', messages: [], tools: [] },
    });
    const before = await store.listModelInputs({ ...scope, limit: 1 });
    expect(before.items).toHaveLength(1);
    expect(before.items[0]).toMatchObject({
      executionId: check.execution.id,
      runId: null,
      status: 'planned',
      confirmation: 'unconfirmed',
    });
    for (const read of [store.getModelInputSnapshot, store.getModelOutputSnapshot]) {
      let rejected: unknown;
      try {
        await read({ ...scope, executionId: check.execution.id });
      } catch (error) {
        rejected = error;
      }
      expect(rejected).toMatchObject({ code: 'model_input_unavailable' });
    }
    await store.prepareAuthorizationCheck({
      expectedStoreId,
      owner,
      executionId: check.execution.id,
      input: {
        modelId: 'check-model',
        requestId: check.execution.id,
        messages: [
          {
            role: 'user',
            content: authorizationCheckText(check.input as Record<string, Json>),
            sourceIds: [check.commandId, check.execution.id],
          },
        ],
        tools: [],
      },
    });
    const after = await store.listModelInputs({ ...scope, upperSeq: before.upperSeq, limit: 1 });
    expect(after.items).toEqual(before.items);
    const next = await store.listModelInputs({
      ...scope,
      upperSeq: before.upperSeq,
      afterSeq: before.nextAfterSeq!,
      limit: 1,
    });
    expect(next.items.map((item) => item.executionId)).toEqual(['later-model']);
    expect(
      (await store.getModelInputSnapshot({ ...scope, executionId: check.execution.id }))
        .authorizationCheck,
    ).toEqual({ sourceIds: [check.commandId, check.execution.id] });
    expect((await store.getView('s')).runs).toHaveLength(1);
    expect((await store.listExecutions('s')).every((item) => item.childSessionId === null)).toBe(
      true,
    );
  } finally {
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
