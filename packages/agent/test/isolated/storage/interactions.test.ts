import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { semanticDigest } from '../../../src/json';
import { openSqliteStore } from '../../../src/sqlite';
import type { InteractionAnswer, Json } from '../../../src/storage/types';

async function rejected(work: Promise<unknown>, code: string) {
  let error: unknown;
  try {
    await work;
  } catch (caught) {
    error = caught;
  }
  expect((error as { code?: string })?.code).toBe(code);
}
async function fixture(lean = false) {
  const dataRoot = temporaryDirectory('kite-interactions-');
  chmodSync(dataRoot, 0o700);
  const profile = {
    dataRoot,
    profile: 'test',
    ...(lean ? { leanHistory: true as const, compactDesktopHistory: true as const } : {}),
  };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  await store.createWorkspace({ expectedStoreId, id: 'w', rootUri: 'file:///fixture', name: 'w' });
  await store.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'user',
    title: 's',
  });
  await store.acceptCommand({
    expectedStoreId,
    commandId: 'work',
    sessionId: 's',
    subjectId: 'user',
    request: { kind: 'run.start', content: 'work' },
  });
  const owner = (await store.acquireSessionOwner('s', 'host'))!;
  const write = { expectedStoreId, owner };
  const configuration = { tools: [{ id: 'tool', version: '1', extensionId: 'fixture' }] };
  const run = await store.startRun({ ...write, commandId: 'work', configuration });
  const source = { kind: 'model_decision', modelExecutionId: 'fixed' };
  const input = { path: 'exact', content: 'full parameters' };
  const inputDigest = await semanticDigest(input);
  async function plan(id: string, sessionId = 's', runId = run.id, commandId = 'work') {
    return store.planExecution({
      ...write,
      executionId: id,
      sessionId,
      runId,
      originCommandId: commandId,
      kind: 'tool',
      stepId: id,
      callId: id,
      definitionId: 'tool',
      definitionVersion: '1',
      input,
      decisionSource: source,
    });
  }
  const request = (
    id: string,
    executionId = id,
    kind: 'approval' | 'question' | 'plan_review' = 'approval',
  ) => ({
    ...write,
    interactionId: id,
    executionId,
    attempt: 1,
    kind,
    definitionId: 'tool',
    definitionVersion: '1',
    inputDigest,
    policyRevision: 'policy-1',
    requiredRefs: [],
    source,
    request: {
      title: 'exact request',
      ...(kind === 'approval'
        ? {
            options: [
              { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
            ],
          }
        : {}),
    },
  });
  const answer = (
    id: string,
    commandId = `answer-${id}`,
    value: InteractionAnswer = { kind: 'approval', decision: 'approve', optionId: 'once' },
    presentationSessionId = 's',
  ) => ({
    expectedStoreId,
    commandId,
    presentationSessionId,
    interactionId: id,
    expectedRevision: '1',
    subjectId: 'user',
    answer: value,
  });
  const accept = (id: string, executionId = id) => ({
    ...write,
    interactionId: id,
    executionId,
    attempt: 1,
    decisionRevision: '2',
    definitionId: 'tool',
    definitionVersion: '1',
    inputDigest,
    policyRevision: 'policy-1',
    requirements: [],
    freshness: { checked: true, source },
  });
  const dispatch = (
    executionId: string,
    interactionId?: string,
    decisionRevision?: string,
    revision = 'policy-1',
  ) =>
    store.markDispatching({
      ...write,
      executionId,
      authorization: {
        allowed: true,
        revision,
        definitionVersion: '1',
        inputDigest,
        ...(interactionId ? { interactionId, decisionRevision } : {}),
      },
      requirements: [],
      freshness: { checked: true, source },
    });
  async function startChild() {
    await plan('carrier');
    await dispatch('carrier');
    const child = await store.ensureOperation({
      ...write,
      sessionId: 's',
      extensionId: 'fixture',
      originCommandId: 'work',
      parentExecutionId: 'carrier',
      operationKey: 'child',
      cancellation: 'detached',
      request: { kind: 'agent', configurationId: 'child', input: {} },
      childConfiguration: { id: 'child', version: '1', snapshot: configuration },
    });
    await store.markDispatching({
      ...write,
      executionId: child.executionId!,
      authorization: {
        allowed: true,
        revision: 'policy-1',
        definitionVersion: '1',
        inputDigest: await semanticDigest({}),
      },
      requirements: [],
      freshness: { checked: true, source },
    });
    const active = await store.activateChildRun({
      ...write,
      executionId: child.executionId!,
      configuration,
      requirementEvaluations: [],
      freshness: { checked: true, source },
    });
    return { child, active };
  }
  const db = new Database(join(dataRoot, 'test', 'core.db'));
  return {
    profile,
    store,
    db,
    expectedStoreId,
    owner,
    write,
    run,
    configuration,
    source,
    input,
    inputDigest,
    plan,
    request,
    answer,
    accept,
    dispatch,
    startChild,
    cleanup: async () => {
      db.close();
      await store.close();
      rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}
test('two authoritative cards retain exact decisions, public CAS and accepted references; allowed true cannot bypass approval', async () => {
  const f = await fixture();
  try {
    for (const id of ['a', 'b']) {
      await f.plan(id);
      await f.store.requestInteraction(f.request(id));
    }
    expect((await f.store.getRun(f.run.id))?.status).toBe('waiting_interaction');
    const first = await f.store.listInteractions({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      limit: 1,
    });
    expect(first.interactions.map((x) => x.id)).toEqual(['a']);
    expect(first.nextAfterId).toBe('a');
    expect(
      (
        await f.store.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          afterId: first.nextAfterId!,
        })
      ).interactions.map((x) => x.id),
    ).toEqual(['b']);
    await rejected(f.dispatch('a'), 'interaction_decision_required');
    const receipt = await f.store.answerInteraction(f.answer('a'));
    expect(await f.store.answerInteraction(f.answer('a'))).toEqual(receipt);
    await rejected(
      f.store.answerInteraction(
        f.answer('a', 'other-answer', { kind: 'approval', decision: 'deny' }),
      ),
      'interaction_answer_conflict',
    );
    await rejected(f.dispatch('a', 'a', '2'), 'interaction_decision_required');
    await f.store.acceptInteractionDecision(f.accept('a'));
    expect((await f.store.getRun(f.run.id))?.status).toBe('waiting_interaction');
    await rejected(f.dispatch('a', 'a', '2', 'changed-policy'), 'interaction_decision_required');
    await f.dispatch('a', 'a', '2');
    expect((await f.store.getExecution('a'))?.interactionBinding).toEqual({
      interactionId: 'a',
      decisionRevision: '2',
    });
    const after = (await f.store.getMetadata()).lastChangeCursor;
    const refusal = f.answer('b', 'answer-b', { kind: 'approval', decision: 'deny' });
    const denied = await f.store.answerInteraction(refusal);
    expect(denied.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: false });
    expect(await f.store.answerInteraction(refusal)).toEqual(denied);
    const { events } = await f.store.getChanges({ after, limit: 100 });
    expect(
      events
        .filter((e) => e.type.startsWith('interaction.') || e.type === 'run.cancel_requested')
        .map((e) => [e.type, e.objectId]),
    ).toEqual([
      ['interaction.answered', 'b'],
      ['interaction.cancelled', 'b'],
      ['run.cancel_requested', f.run.id],
    ]);
    await rejected(f.store.acceptInteractionDecision(f.accept('b')), 'cancelled_before_dispatch');
    expect((await f.store.getExecution('b'))?.cancelRequestedAt).not.toBeNull();
    await rejected(f.dispatch('b', 'b', '2'), 'cancelled_before_dispatch');
  } finally {
    await f.cleanup();
  }
});
test('request/answer rollback, late cancellation history, generation and wrong Store never grant execution', async () => {
  const f = await fixture();
  try {
    await f.plan('a');
    f.db.exec(
      "CREATE TRIGGER request_fault BEFORE INSERT ON change_event WHEN NEW.kind='interaction.requested' BEGIN SELECT RAISE(ABORT,'fault'); END",
    );
    let failed = false;
    try {
      await f.store.requestInteraction(f.request('a'));
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(
      await f.store.getInteraction({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        interactionId: 'a',
      }),
    ).toBeNull();
    expect((await f.store.getExecution('a'))?.interactionBinding).toBeNull();
    expect((await f.store.getRun(f.run.id))?.status).toBe('running');
    f.db.exec('DROP TRIGGER request_fault');
    await f.store.requestInteraction(f.request('a'));
    f.db.exec(
      "CREATE TRIGGER answer_fault BEFORE INSERT ON command WHEN NEW.kind='interaction.answer' BEGIN SELECT RAISE(ABORT,'fault'); END",
    );
    failed = false;
    try {
      await f.store.answerInteraction(f.answer('a'));
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    expect(
      (
        await f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: 'a',
        })
      )?.state,
    ).toBe('pending');
    f.db.exec('DROP TRIGGER answer_fault');
    await f.store.cancelWork({
      expectedStoreId: f.expectedStoreId,
      commandId: 'cancel',
      sessionId: 's',
      subjectId: 'user',
      kind: 'execution.cancel',
      executionId: 'a',
    });
    const receipt = await f.store.answerInteraction(f.answer('a'));
    expect(receipt.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: true });
    expect(
      (
        await f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: 'a',
        })
      )?.answer,
    ).toEqual({ kind: 'approval', decision: 'approve', optionId: 'once' });
    await rejected(f.store.acceptInteractionDecision(f.accept('a')), 'cancelled_before_dispatch');
    await rejected(
      f.store.answerInteraction({ ...f.answer('a'), expectedStoreId: 'other' }),
      'store_identity_mismatch',
    );
    await rejected(
      f.store.answerInteraction({ ...f.answer('a', 'intruder'), subjectId: 'intruder' }),
      'interaction_scope_denied',
    );
    await rejected(
      f.store.acceptInteractionDecision({
        ...f.accept('a'),
        owner: { ...f.owner, generation: '999' },
      }),
      'owner_changed',
    );
    expect((await f.store.getExecution('a'))?.status).toBe('planned');
  } finally {
    await f.cleanup();
  }
});
test.each([
  false,
  true,
])('saved answer survives Worker loss, exact acceptance rejects changed params/source/plan and fences prior owner (lean %p)', async (lean) => {
  const f = await fixture(lean);
  let reopened: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  try {
    const modelInput = { messages: [], modelId: 'fixed' };
    const modelSource = { kind: 'fixture' };
    await f.store.planExecution({
      ...f.write,
      executionId: 'fixed',
      sessionId: 's',
      runId: f.run.id,
      originCommandId: 'work',
      stepId: 'model-step',
      callId: 'model-call',
      kind: 'model',
      definitionId: 'fixed',
      definitionVersion: '1',
      input: modelInput,
      decisionSource: modelSource,
    });
    await f.store.markDispatching({
      ...f.write,
      executionId: 'fixed',
      authorization: {
        allowed: true,
        revision: '1',
        definitionVersion: '1',
        inputDigest: await semanticDigest(modelInput),
      },
      requirements: [],
      freshness: { checked: true, source: modelSource },
    });
    const toolCalls = [{ id: 'a', name: 'tool', arguments: JSON.stringify(f.input) }];
    await f.store.finishExecution({
      ...f.write,
      executionId: 'fixed',
      status: 'succeeded',
      result: { content: '', toolCalls, finishReason: 'tool_calls' },
      message: { role: 'assistant', content: '', toolCalls, sourceIds: ['fixed'] },
    });
    await f.plan('a');
    await f.store.requestInteraction(f.request('a'));
    await f.store.answerInteraction(f.answer('a'));
    expect(await f.store.getExecution('a')).toMatchObject({
      status: 'planned',
      callId: 'a',
      input: f.input,
      decisionSource: f.source,
    });
    expect(f.db.query("SELECT dispatched FROM execution WHERE id='a'").get()).toEqual({
      dispatched: 0,
    });
    expect(await f.store.getExecution('fixed')).toMatchObject({
      status: 'succeeded',
      sessionId: 's',
      runId: f.run.id,
      originStoreId: f.expectedStoreId,
      originCommandId: 'work',
      result: { content: '', toolCalls, finishReason: 'tool_calls' },
    });
    expect(
      (await f.store.listMessages('s')).filter((message) => message.role === 'assistant'),
    ).toMatchObject([
      { sessionId: 's', runId: f.run.id, content: '', toolCalls, sourceIds: ['fixed'] },
    ]);
    await f.store.close();
    reopened = await openSqliteStore(f.profile);
    const persisted = await reopened.getInteraction({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      interactionId: 'a',
    });
    expect(persisted?.state).toBe('answered');
    expect(persisted?.acceptedDecisionRevision).toBeNull();
    const owner = await reopened.acquireSessionOwner('s', 'replacement').catch((error) => {
      expect(error.code).toBe('recovery_required');
      return null;
    });
    expect(owner).toBeNull();
    const history = await reopened.readRecoveryToolHistory({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      subjectId: 'user',
      expectedOwnerGeneration: f.owner.generation,
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      executionId: 'a',
      sessionId: 's',
      runId: f.run.id,
      modelExecutionId: 'fixed',
      callId: 'a',
      definitionId: 'tool',
      inputDigest: f.inputDigest,
      modelOutput: null,
    });
    const report = await reopened.recoverSession({
      expectedStoreId: f.expectedStoreId,
      commandId: 'recover',
      sessionId: 's',
      subjectId: 'user',
      expectedOwnerGeneration: f.owner.generation,
      decision: 'interrupt',
    });
    expect(report.generation).not.toBe(f.owner.generation);
    expect(report.cancelledExecutionIds).toEqual(['a']);
    expect(report.unknownExecutionIds).toEqual([]);
    expect((await reopened.getExecution('fixed'))?.status).toBe('succeeded');
    const cancelledCalls = (await reopened.listMessages('s')).filter(
      (message) => message.role === 'tool',
    );
    expect(cancelledCalls).toHaveLength(1);
    expect(cancelledCalls).toMatchObject([
      { sessionId: 's', runId: f.run.id, toolCallId: 'a', sourceIds: ['a'] },
    ]);
    expect(cancelledCalls[0]?.content).toContain('recovery_cancelled_unstarted');
    expect(
      (
        await reopened.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: 'a',
        })
      )?.answer,
    ).toEqual({ kind: 'approval', decision: 'approve', optionId: 'once' });
    await rejected(reopened.acceptInteractionDecision(f.accept('a')), 'owner_changed');
  } finally {
    await reopened?.close();
    await f.cleanup();
  }
});
test('question unions preserve option IDs, titles and original multi-question answers without authorization', async () => {
  const f = await fixture();
  try {
    await f.plan('union');
    await f.dispatch('union');
    const schema: Json = {
      type: 'object',
      properties: {
        choice: {
          oneOf: [
            { const: 'internal-a', title: '显示选项 A' },
            { const: 'internal-b', title: '显示选项 B' },
          ],
        },
        note: {
          anyOf: [
            { const: 'preset', title: '预设' },
            { type: 'string', minLength: 1 },
          ],
        },
      },
      required: ['choice', 'note'],
      additionalProperties: false,
    };
    await f.store.requestInteraction({
      ...f.request('union', 'union', 'question'),
      request: { schema },
    });
    const get = () =>
      f.store.getInteraction({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        interactionId: 'union',
      });
    expect((await get())!.request).toEqual({ schema });
    const invalidAnswers: Json[] = [
      { choice: '显示选项 A', note: 'valid' },
      { choice: 'invented', note: 'valid' },
      { choice: 'internal-a', note: 42 },
      { choice: 'internal-a', note: '' },
      { choice: 'internal-a', note: 'valid', extra: true },
    ];
    for (const answers of invalidAnswers) {
      const cursor = (await f.store.getMetadata()).lastChangeCursor;
      await rejected(
        f.store.answerInteraction(
          f.answer('union', 'invalid-union', {
            kind: 'question',
            answers,
          }),
        ),
        'interaction_answer_invalid',
      );
      expect(await f.store.getCommand('invalid-union')).toBeNull();
      expect((await get())!.answer).toBeNull();
      expect((await get())!.revision).toBe('1');
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    }
    const answer: InteractionAnswer = {
      kind: 'question',
      answers: { choice: 'internal-b', note: '  自定义 Unicode 🪁 答案  ' },
    };
    await f.store.answerInteraction(f.answer('union', 'answer-union', answer));
    expect((await get())!.answer).toEqual(answer);
    await f.store.acceptInteractionDecision(f.accept('union'));
    expect((await f.store.getExecution('union'))!.interactionBinding).toBeNull();
    expect((await get())!.acceptedDecisionRevision).toBe('2');
    await f.plan('other-union');
    await rejected(f.dispatch('other-union', 'union', '2'), 'interaction_binding_changed');
  } finally {
    await f.cleanup();
  }
});

test('question exact nonblank string pattern rejects whitespace transactionally and preserves original answers', async () => {
  const f = await fixture();
  try {
    await f.plan('nonblank');
    await f.dispatch('nonblank');
    const schema: Json = {
      type: 'object',
      properties: {
        q1: {
          anyOf: [
            { const: 'q1-o1' },
            {
              type: 'object',
              properties: { text: { type: 'string', minLength: 1, pattern: '\\S' } },
              required: ['text'],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ['q1'],
      additionalProperties: false,
    };
    for (const [index, text] of [
      '  自定义 Unicode 🪁 答案  ',
      ' first\nsecond / @ q1-o1 ',
      '\u0000',
    ].entries()) {
      const id = `nonblank-${index}`;
      await f.store.requestInteraction({
        ...f.request(id, 'nonblank', 'question'),
        request: { schema },
      });
      const get = () =>
        f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: id,
        });
      expect((await get())!.request).toEqual({ schema });
      for (const [badIndex, blank] of ['', ' \t\r\n ', '\u00a0\u2028\u2029\ufeff'].entries()) {
        const commandId = `blank-${index}-${badIndex}`;
        const cursor = (await f.store.getMetadata()).lastChangeCursor;
        await rejected(
          f.store.answerInteraction(
            f.answer(id, commandId, { kind: 'question', answers: { q1: { text: blank } } }),
          ),
          'interaction_answer_invalid',
        );
        expect(await f.store.getCommand(commandId)).toBeNull();
        expect((await get())!.answer).toBeNull();
        expect((await get())!.state).toBe('pending');
        expect((await get())!.revision).toBe('1');
        expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      }
      const answer: InteractionAnswer = { kind: 'question', answers: { q1: { text } } };
      await f.store.answerInteraction(f.answer(id, `answer-${id}`, answer));
      expect((await get())!.answer).toEqual(answer);
      expect((await get())!.state).toBe('answered');
    }
  } finally {
    await f.cleanup();
  }
});

test('question oneOf rejects overlapping matches while anyOf accepts them', async () => {
  const f = await fixture();
  try {
    for (const union of ['oneOf', 'anyOf']) {
      await f.plan(union);
      await f.dispatch(union);
      await f.store.requestInteraction({
        ...f.request(union, union, 'question'),
        request: { schema: { [union]: [{ const: 'preset' }, { type: 'string' }] } },
      });
      const response = f.answer(union, `answer-${union}`, { kind: 'question', answers: 'preset' });
      if (union === 'oneOf') {
        const cursor = (await f.store.getMetadata()).lastChangeCursor;
        await rejected(f.store.answerInteraction(response), 'interaction_answer_invalid');
        expect(await f.store.getCommand(`answer-${union}`)).toBeNull();
        expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
        expect(
          (await f.store.getInteraction({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            interactionId: union,
          }))!.answer,
        ).toBeNull();
      } else {
        await f.store.answerInteraction(response);
      }
    }
  } finally {
    await f.cleanup();
  }
});

test('question unions retain closed keywords and schema depth/node budgets with transactional rejection', async () => {
  const f = await fixture();
  try {
    await f.plan('schema-budget');
    await f.dispatch('schema-budget');
    const nested = (levels: number): Json => {
      let result: Json = { type: 'string' };
      for (let i = 0; i < levels; i++) result = { additionalProperties: result };
      return { anyOf: [result] };
    };
    const invalidPatterns: Json[] = [
      '.*',
      '\\S+',
      '(a+)+$',
      'a|b',
      '(?=a)',
      '',
      1,
      null,
      {},
      ['\\S'],
    ];
    const invalid: Json[] = [
      ...invalidPatterns.flatMap((pattern) => [
        { type: 'string', pattern },
        ...['oneOf', 'anyOf'].flatMap((union) => [
          { [union]: [{ type: 'string', pattern }, { const: 'safe' }] },
          { [union]: [{ const: 'safe' }, { type: 'string', pattern }] },
        ]),
      ]),
      ...['oneOf', 'anyOf'].flatMap((union) => [
        { [union]: [] },
        { [union]: {} },
        { [union]: null },
        { [union]: [{ type: 'string' }, true] },
        ...['$ref', 'pattern', 'format', 'unknown', 'allOf'].map((key) => ({
          [union]: [{ [key]: key === 'allOf' ? [] : 'forbidden' }],
        })),
      ]),
      nested(12),
      { oneOf: Array.from({ length: 256 }, (_, i) => ({ const: i })) },
    ];
    for (const [index, schema] of invalid.entries()) {
      const id = `invalid-schema-${index}`;
      const cursor = (await f.store.getMetadata()).lastChangeCursor;
      await rejected(
        f.store.requestInteraction({
          ...f.request(id, 'schema-budget', 'question'),
          request: { schema },
        }),
        'question_schema_invalid',
      );
      expect(
        await f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: id,
        }),
      ).toBeNull();
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      expect((await f.store.getRun(f.run.id))!.status).toBe('running');
    }
    for (const [id, schema, answers] of [
      ['depth-limit', nested(11), 'valid'],
      ['node-limit', { oneOf: Array.from({ length: 255 }, (_, i) => ({ const: i })) }, 254],
    ] as const) {
      await f.store.requestInteraction({
        ...f.request(id, 'schema-budget', 'question'),
        request: { schema: schema as Json },
      });
      await f.store.answerInteraction(f.answer(id, `answer-${id}`, { kind: 'question', answers }));
    }
  } finally {
    await f.cleanup();
  }
});

test('question schema required checks only own JSON fields and preserves explicitly declared prototype names', async () => {
  const f = await fixture();
  try {
    await f.plan('own-fields');
    await f.dispatch('own-fields');
    const cases: Array<[string, Json, Json]> = [
      [
        'required-own',
        {
          type: 'object',
          required: ['toString'],
          additionalProperties: true,
        },
        JSON.parse('{"toString":"  自定义  "}') as Json,
      ],
      [
        'declared-own',
        {
          type: 'object',
          properties: { toString: { const: 'wire-id' }, constructor: { type: 'string' } },
          required: ['toString', 'constructor'],
          additionalProperties: false,
        },
        JSON.parse('{"toString":"wire-id","constructor":"原值 🪁"}') as Json,
      ],
    ];
    for (const [id, schema, answers] of cases) {
      await f.store.requestInteraction({
        ...f.request(id, 'own-fields', 'question'),
        request: { schema: schema as Json },
      });
      const cursor = (await f.store.getMetadata()).lastChangeCursor;
      await rejected(
        f.store.answerInteraction(
          f.answer(id, `missing-${id}`, {
            kind: 'question',
            answers: JSON.parse('{}'),
          }),
        ),
        'interaction_answer_invalid',
      );
      expect(await f.store.getCommand(`missing-${id}`)).toBeNull();
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      const get = () =>
        f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: id,
        });
      expect((await get())!.answer).toBeNull();
      expect((await get())!.revision).toBe('1');
      const answer: InteractionAnswer = { kind: 'question', answers };
      await f.store.answerInteraction(f.answer(id, `answer-${id}`, answer));
      expect((await get())!.answer).toEqual(answer);
    }
  } finally {
    await f.cleanup();
  }
});

test('question schema rejects unrepresentable __proto__ properties or requirements before creating a card', async () => {
  const f = await fixture();
  try {
    await f.plan('prototype-schema');
    await f.dispatch('prototype-schema');
    for (const [index, schema] of [
      JSON.parse(
        '{"type":"object","properties":{"__proto__":{"type":"string","enum":["wire-id"]}},"additionalProperties":false}',
      ),
      { type: 'object', required: ['__proto__'], additionalProperties: true },
      { anyOf: [{ type: 'object', required: ['__proto__'] }] },
    ].entries()) {
      const interactionId = `prototype-${index}`;
      const cursor = (await f.store.getMetadata()).lastChangeCursor;
      await rejected(
        f.store.requestInteraction({
          ...f.request(interactionId, 'prototype-schema', 'question'),
          request: { schema },
        }),
        'question_schema_invalid',
      );
      expect(
        await f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId,
        }),
      ).toBeNull();
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
      expect((await f.store.getRun(f.run.id))!.status).toBe('running');
    }
  } finally {
    await f.cleanup();
  }
});

test('question schema rejects invalid answers and never becomes approval; plan modes retain immutable original binding', async () => {
  const f = await fixture();
  try {
    await f.plan('q');
    await f.dispatch('q');
    const request = {
      ...f.request('q', 'q', 'question'),
      request: {
        schema: {
          type: 'object',
          properties: { choice: { enum: ['yes', 'no'] } },
          required: ['choice'],
          additionalProperties: false,
        },
      },
    };
    await f.store.requestInteraction(request);
    await rejected(
      f.store.answerInteraction(
        f.answer('q', 'bad-question', { kind: 'question', answers: { choice: 'invented' } }),
      ),
      'interaction_answer_invalid',
    );
    expect(await f.store.getCommand('bad-question')).toBeNull();
    await f.store.answerInteraction(
      f.answer('q', 'answer-q', { kind: 'question', answers: { choice: 'yes' } }),
    );
    await f.store.acceptInteractionDecision(f.accept('q'));
    expect((await f.store.getExecution('q'))?.interactionBinding).toBeNull();
    expect((await f.store.getExecution('q'))?.status).toBe('dispatching');
    await f.plan('p');
    await rejected(
      f.store.requestInteraction(f.request('p', 'p', 'plan_review')),
      'interaction_not_active',
    );
    await f.dispatch('p');
    await f.store.requestInteraction(f.request('p', 'p', 'plan_review'));
    await rejected(
      f.store.requestInteraction({
        ...f.request('p', 'p', 'plan_review'),
        inputDigest: await semanticDigest({ changed: true }),
      }),
      'interaction_binding_changed',
    );
    await rejected(
      f.store.answerInteraction(
        f.answer('p', 'invalid-skip', {
          kind: 'plan_review',
          decision: 'deny',
          asUserMessage: true,
          feedback: 'skip',
        }),
      ),
      'interaction_answer_invalid',
    );
    const answer = {
      kind: 'plan_review',
      decision: 'approve',
      asUserMessage: true,
      feedback: '开始实施此计划',
    } as const;
    const submission = f.answer('p', 'answer-p', answer);
    const receipt = await f.store.answerInteraction(submission);
    expect(await f.store.answerInteraction(submission)).toEqual(receipt);
    await f.store.answerInteraction(f.answer('p', 'answer-recheck', answer));
    expect(
      (await f.store.listMessages('s')).filter(
        (message) => message.inputKind === 'interaction.answer',
      ),
    ).toEqual([
      expect.objectContaining({
        role: 'user',
        content: '开始实施此计划',
        runId: f.run.id,
        originCommandId: 'answer-p',
        sourceIds: ['answer-p', 'p'],
      }),
    ]);
    await rejected(
      f.store.acceptInteractionDecision({
        ...f.accept('p'),
        freshness: { checked: true, source: { changed: true } },
      }),
      'context_refresh_required',
    );
    await rejected(
      f.store.acceptInteractionDecision({ ...f.accept('p'), definitionVersion: '2' }),
      'interaction_binding_changed',
    );
    await f.store.acceptInteractionDecision(f.accept('p'));
    expect((await f.store.getExecution('p'))?.interactionBinding).toBeNull();
    expect((await f.store.getExecution('p'))?.status).toBe('dispatching');
    expect((await f.store.getExecution('p'))?.input).toEqual(f.input);
  } finally {
    await f.cleanup();
  }
});

test('child authoritative request projects only to root; detached parent completion does not revoke an exact child answer', async () => {
  const f = await fixture();
  try {
    const { child, active } = await f.startChild();
    await f.plan('child-tool', child.childSessionId!, active.run.id, active.command.id);
    const card = await f.store.requestInteraction(f.request('child-card', 'child-tool'));
    expect(card.sessionId).toBe(child.childSessionId!);
    expect(card.presentationSessionId).toBe('s');
    expect(card.ancestry).toEqual([child.childSessionId!, 's']);
    expect(card.subjectId).toBe('user');
    expect(
      (
        await f.store.listInteractions({ expectedStoreId: f.expectedStoreId, sessionId: 's' })
      ).interactions.map((x) => x.id),
    ).toEqual(['child-card']);
    expect(
      (
        await f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: child.childSessionId!,
          interactionId: 'child-card',
        })
      )?.id,
    ).toBe('child-card');
    await rejected(
      f.store.answerInteraction(
        f.answer(
          'child-card',
          'child-direct',
          { kind: 'approval', decision: 'approve', optionId: 'once' },
          child.childSessionId!,
        ),
      ),
      'interaction_scope_denied',
    );
    expect(await f.store.getCommand('child-direct')).toBeNull();
    await f.store.finishExecution({
      ...f.write,
      executionId: 'carrier',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'created' },
    });
    await f.store.finishRun({ ...f.write, runId: f.run.id, status: 'completed', requirements: [] });
    const receipt = await f.store.answerInteraction(f.answer('child-card'));
    expect(receipt.sessionId).toBe('s');
    expect(receipt.rootWorkCommandId).toBe('work');
    await f.store.acceptInteractionDecision(f.accept('child-card', 'child-tool'));
    await f.dispatch('child-tool', 'child-card', '2');
    expect((await f.store.getExecution('child-tool'))?.status).toBe('dispatching');
    expect((await f.store.getRun(f.run.id))?.status).toBe('completed');
  } finally {
    await f.cleanup();
  }
});

test.each([
  'builtin.web',
  'other.extension',
  'duplicate',
])('lightweight web approval identity requires a unique sealed built-in binding (%s)', async (binding) => {
  const f = await fixture(true);
  try {
    await f.store.finishRun({ ...f.write, runId: f.run.id, status: 'completed', requirements: [] });
    await f.store.acceptCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      commandId: 'web',
      subjectId: 'user',
      request: { kind: 'run.start', content: 'web' },
    });
    const web = { id: 'web_fetch', version: '1', extensionId: 'builtin.web' };
    const run = await f.store.startRun({
      ...f.write,
      commandId: 'web',
      configuration: {
        modelId: 'fixed',
        snapshot: { version: 1, digest: 'test', configuration: { models: [{ id: 'fixed' }] } },
        tools: [
          { ...web, extensionId: binding, privateOption: 'omit' },
          ...(binding === 'duplicate' ? [web] : []),
          { id: 'web.search', version: '1', extensionId: 'builtin.web-search' },
        ],
      },
    });
    const read = async () => {
      const view = await f.store.getSessionState('s');
      return (view.runs.find((x) => x.id === run.id)?.configuration as { tools?: unknown }).tools;
    };
    await f.store.planExecution({
      ...f.write,
      sessionId: 's',
      executionId: 'get',
      originCommandId: 'web',
      runId: run.id,
      stepId: 'get',
      callId: 'get',
      kind: 'tool',
      definitionId: web.id,
      definitionVersion: web.version,
      input: f.input,
      decisionSource: f.source,
    });
    expect(await read()).toBeUndefined();
    await f.store.requestInteraction({ ...f.request('approval', 'get'), definitionId: web.id });
    expect(await read()).toEqual(binding === 'builtin.web' ? [web] : undefined);
    await f.store.answerInteraction(f.answer('approval'));
    expect(await read()).toBeUndefined();
  } finally {
    await f.cleanup();
  }
});

test('a cancelled undispatched Job retires only its own pending approval before a new request', async () => {
  const f = await fixture();
  try {
    await f.plan('carrier');
    await f.dispatch('carrier');
    const request = async (key: string) => {
      const { executionId } = await f.store.ensureOperation({
        ...f.write,
        sessionId: 's',
        extensionId: 'fixture',
        originCommandId: 'work',
        parentExecutionId: 'carrier',
        operationKey: key,
        cancellation: 'attached',
        request: {
          kind: 'job',
          definitionId: 'shell.command',
          definitionVersion: '1',
          input: f.input,
        },
      });
      const job = (await f.store.getExecution(executionId!))!;
      await f.store.requestInteraction({
        ...f.request(key, job.id),
        definitionId: job.definitionId,
        source: job.decisionSource,
      });
      return job.id;
    };
    const first = await request('interrupted');
    await f.plan('parallel');
    await f.store.requestInteraction(f.request('unrelated', 'parallel'));
    const pending = () =>
      f.store.listInteractions({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        state: 'pending',
      });
    const cursor = (await pending()).snapshotCursor;
    const stop = {
      ...f.write,
      executionId: first,
      status: 'cancelled',
      result: {
        outcome: 'cancelled',
        content: 'desktop_parent_lost',
        details: { adapterAttempted: false },
      },
    } as const;
    await f.store.finishExecution(stop);
    await f.store.finishExecution(stop);
    expect((await pending()).interactions.map((x) => x.id)).toEqual(['unrelated']);
    await request('replacement');
    expect((await pending()).interactions.map((x) => x.id)).toEqual(['replacement', 'unrelated']);
    await rejected(
      f.store.answerInteraction(f.answer('interrupted')),
      'interaction_revision_conflict',
    );
    expect(
      await f.store.getInteraction({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        interactionId: 'interrupted',
      }),
    ).toMatchObject({
      state: 'cancelled',
      executionId: first,
      revision: '2',
      answer: null,
      acceptedDecisionRevision: null,
    });
    const { events } = await f.store.getChanges({ after: cursor, limit: 100 });
    expect(events.filter((e) => e.type === 'interaction.cancelled').map((e) => e.objectId)).toEqual(
      ['interrupted'],
    );
    expect((await f.store.getRun(f.run.id))?.status).toBe('waiting_interaction');
    // Earlier stores could commit cancellation without retiring the bound card.
    await f.store.close();
    f.db.run("UPDATE interaction SET state='pending',revision=1 WHERE id='interrupted'");
    const reader = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect(
        await reader.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: 'interrupted',
        }),
      ).toMatchObject({ state: 'pending', revision: '1' });
    } finally {
      await reader.close();
    }
    const reopened = await openSqliteStore(f.profile);
    try {
      const current = await reopened.listInteractions({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        state: 'pending',
      });
      expect(current.interactions.map((x) => x.id)).toEqual(['replacement', 'unrelated']);
      expect((await reopened.getExecution(first))?.status).toBe('cancelled');
    } finally {
      await reopened.close();
    }
  } finally {
    await f.cleanup();
  }
});

test.each([
  'permission_control_changed',
  'workspace_unavailable',
] as const)('a child tool fenced before dispatch by %s closes only its own pending approval in the parent projection', async (code) => {
  const f = await fixture();
  try {
    const { child, active } = await f.startChild();
    await f.plan('child-tool', child.childSessionId!, active.run.id, active.command.id);
    await f.store.requestInteraction(f.request('child-card', 'child-tool'));
    await f.plan('root-tool');
    await f.store.requestInteraction(f.request('root-card', 'root-tool'));
    const rootPending = () =>
      f.store.listInteractions({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        state: 'pending',
      });
    const before = await rootPending();
    expect(before.interactions.map(({ id }) => id)).toEqual(['child-card', 'root-card']);
    const failure = {
      ...f.write,
      executionId: 'child-tool',
      status: 'failed',
      result: {
        outcome: 'failed',
        content: code,
        details: {
          code,
          adapterAttempted: false,
          dispatchCommitted: false,
        },
      },
    } as const;
    await f.store.finishExecution(failure);
    expect((await rootPending()).interactions.map(({ id }) => id)).toEqual(['root-card']);
    expect(
      await f.store.getInteraction({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        interactionId: 'child-card',
      }),
    ).toMatchObject({
      executionId: 'child-tool',
      state: 'cancelled',
      revision: '2',
      acceptedDecisionRevision: null,
      answer: null,
    });
    expect((await f.store.getRun(active.run.id))?.status).toBe('running');
    expect((await f.store.getRun(f.run.id))?.status).toBe('waiting_interaction');
    await rejected(
      f.store.answerInteraction(f.answer('child-card')),
      'interaction_revision_conflict',
    );
    expect(await f.store.getCommand('answer-child-card')).toBeNull();
    expect(f.db.query('SELECT dispatched FROM execution WHERE id=?').get('child-tool')).toEqual({
      dispatched: 0,
    });

    // Retrying finalization leaves the original cancellation and projection events unchanged.
    await f.store.finishExecution(failure);
    const { events } = await f.store.getChanges({ after: before.snapshotCursor, limit: 100 });
    expect(
      events
        .filter(({ type }) => type === 'interaction.cancelled')
        .map(({ sessionId, objectId }) => [sessionId, objectId]),
    ).toEqual([
      [child.childSessionId!, 'child-card'],
      ['s', 'child-card'],
    ]);
  } finally {
    await f.cleanup();
  }
});

test('required record evaluations cannot be omitted or stale; idempotent acceptance adds no event and revision overflow rolls back answer', async () => {
  const f = await fixture();
  try {
    await f.plan('writer');
    await f.dispatch('writer');
    await f.store.writeExtensionRecord({
      ...f.write,
      sessionId: 's',
      extensionId: 'fixture',
      originCommandId: 'work',
      originExecutionId: 'writer',
      write: {
        key: 'plan',
        expectedRevision: null,
        contentType: 'fixture.plan',
        contentVersion: 1,
        value: { ready: true },
        executable: true,
      },
    });
    const proposed = {
      extensionId: 'fixture',
      definitionVersion: '1',
      requirementId: 'ready',
      revision: '1',
      phase: 'dispatch' as const,
      sessionId: 's',
      runId: f.run.id,
      recordKey: 'plan',
    };
    const registered = await f.store.registerRunRequirements({
      ...f.write,
      runId: f.run.id,
      requirements: [proposed],
    });
    const requirement = registered.requirements[0]!;
    expect(requirement.originStoreId).toBe(f.expectedStoreId);
    await f.plan('a');
    await rejected(f.store.requestInteraction(f.request('a')), 'interaction_binding_changed');
    await f.store.requestInteraction({ ...f.request('a'), requiredRefs: [requirement] });
    await f.store.answerInteraction(f.answer('a'));
    await rejected(f.store.acceptInteractionDecision(f.accept('a')), 'requirement_not_satisfied');
    const accepted = {
      ...f.accept('a'),
      requirements: [
        {
          requirement,
          recordRevision: '1',
          outcome: 'satisfied' as const,
          evidence: { ready: true },
        },
      ],
    };
    const decision = await f.store.acceptInteractionDecision(accepted);
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    expect(await f.store.acceptInteractionDecision(accepted)).toEqual(decision);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
    f.db.exec("UPDATE extension_record SET revision=2 WHERE key='plan'");
    await rejected(f.store.acceptInteractionDecision(accepted), 'requirement_not_satisfied');
    await f.plan('max');
    await f.store.requestInteraction({ ...f.request('max'), requiredRefs: [requirement] });
    f.db.exec("UPDATE interaction SET revision=9223372036854775807 WHERE id='max'");
    await rejected(
      f.store.answerInteraction({ ...f.answer('max'), expectedRevision: '9223372036854775807' }),
      'sequence_exhausted',
    );
    expect(await f.store.getCommand('answer-max')).toBeNull();
    expect(
      (
        await f.store.getInteraction({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          interactionId: 'max',
        })
      )?.answer,
    ).toBeNull();
  } finally {
    await f.cleanup();
  }
});

test('dispatched Tool informational plan_review/question preserve its accepted approval and cannot authorize another execution', async () => {
  const f = await fixture();
  try {
    await f.plan('approved');
    await f.store.requestInteraction(f.request('approval', 'approved'));
    await f.store.answerInteraction(f.answer('approval'));
    await f.store.acceptInteractionDecision(f.accept('approval', 'approved'));
    await f.dispatch('approved', 'approval', '2');
    const binding = (await f.store.getExecution('approved'))!.interactionBinding;
    await f.store.requestInteraction({
      ...f.request('review', 'approved', 'plan_review'),
      request: { planId: 'business-plan', revision: '1' },
    });
    await f.store.requestInteraction(f.request('question', 'approved', 'question'));
    expect((await f.store.getExecution('approved'))!.interactionBinding).toEqual(binding);
    await f.store.answerInteraction(
      f.answer('review', 'answer-review', {
        kind: 'plan_review',
        decision: 'revise',
        feedback: 'change this plan',
      }),
    );
    await f.store.answerInteraction(
      f.answer('question', 'answer-question', {
        kind: 'question',
        answers: { choice: 'continue' },
      }),
    );
    await rejected(
      f.store.acceptInteractionDecision({
        ...f.accept('review', 'approved'),
        inputDigest: await semanticDigest({ changed: true }),
      }),
      'interaction_binding_changed',
    );
    await rejected(
      f.store.requestInteraction({
        ...f.request('review', 'approved', 'plan_review'),
        request: { planId: 'business-plan', revision: '2' },
      }),
      'interaction_conflict',
    );
    const accepted = await f.store.acceptInteractionDecision(f.accept('review', 'approved'));
    expect(accepted.answer).toEqual({
      kind: 'plan_review',
      decision: 'revise',
      feedback: 'change this plan',
    });
    await f.store.acceptInteractionDecision(f.accept('question', 'approved'));
    expect((await f.store.getExecution('approved'))!.interactionBinding).toEqual(binding);
    expect((await f.store.getExecution('approved'))!.status).toBe('dispatching');
    expect((await f.store.getRun(f.run.id))!.status).toBe('running');
    await f.plan('other');
    await rejected(f.dispatch('other', 'review', '2'), 'interaction_binding_changed');
    expect((await f.store.getExecution('other'))!.status).toBe('planned');
    await rejected(
      f.store.acceptInteractionDecision(f.accept('review', 'other')),
      'interaction_binding_changed',
    );
    expect((await f.store.getExecution('other'))!.interactionBinding).toBeNull();
  } finally {
    await f.cleanup();
  }
});

test('unsatisfied persistent requirements do not block informational decisions, but stale binding and final execution gates remain strict', async () => {
  const f = await fixture();
  try {
    await f.plan('writer');
    await f.dispatch('writer');
    await f.store.writeExtensionRecord({
      ...f.write,
      sessionId: 's',
      extensionId: 'fixture',
      originCommandId: 'work',
      originExecutionId: 'writer',
      write: {
        key: 'unapproved',
        expectedRevision: null,
        contentType: 'fixture.plan',
        contentVersion: 3,
        value: { approved: false },
        executable: true,
      },
    });
    const registered = await f.store.registerRunRequirements({
      ...f.write,
      runId: f.run.id,
      requirements: [
        {
          extensionId: 'fixture',
          definitionVersion: '1',
          requirementId: 'approval-needed',
          revision: '1',
          phase: 'both',
          sessionId: 's',
          runId: f.run.id,
          recordKey: 'unapproved',
        },
      ],
    });
    const refs = registered.requirements;
    for (const kind of ['plan_review', 'question'] as const) {
      await f.store.requestInteraction({
        ...f.request(kind, 'writer', kind),
        requiredRefs: refs,
        request: { planId: 'unapproved', revision: '1' },
      });
      await f.store.answerInteraction(
        f.answer(
          kind,
          `answer-${kind}`,
          kind === 'question'
            ? { kind, answers: { note: 'information' } }
            : { kind, decision: 'approve' },
        ),
      );
      const accepted = await f.store.acceptInteractionDecision({
        ...f.accept(kind, 'writer'),
        requirements: [],
      });
      expect(accepted.acceptedDecisionRevision).toBe('2');
    }
    expect((await f.store.getExecution('writer'))!.interactionBinding).toBeNull();
    expect((await f.store.getRun(f.run.id))!.requirements).toEqual(refs);
    await f.plan('next');
    await rejected(f.dispatch('next'), 'requirement_not_satisfied');
    await f.store.finishExecution({
      ...f.write,
      executionId: 'next',
      status: 'cancelled',
      result: { outcome: 'cancelled', content: 'never dispatched' },
    });
    await f.store.requestInteraction({
      ...f.request('stale-review', 'writer', 'plan_review'),
      requiredRefs: refs,
      request: { planId: 'unapproved', revision: '1' },
    });
    await f.store.answerInteraction(
      f.answer('stale-review', 'answer-stale', { kind: 'plan_review', decision: 'deny' }),
    );
    await f.store.writeExtensionRecord({
      ...f.write,
      sessionId: 's',
      extensionId: 'fixture',
      originCommandId: 'work',
      originExecutionId: 'writer',
      write: {
        key: 'unapproved',
        expectedRevision: '1',
        contentType: 'fixture.plan',
        contentVersion: 3,
        value: { approved: false, changed: true },
      },
    });
    await rejected(
      f.store.acceptInteractionDecision({
        ...f.accept('stale-review', 'writer'),
        requirements: [],
      }),
      'interaction_binding_changed',
    );
    expect(
      (await f.store.getInteraction({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        interactionId: 'stale-review',
      }))!.acceptedDecisionRevision,
    ).toBeNull();
    await f.store.cancelWork({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      subjectId: 'user',
      commandId: 'stop-unaccepted',
      kind: 'execution.cancel',
      executionId: 'writer',
    });
    await f.store.finishExecution({
      ...f.write,
      executionId: 'writer',
      status: 'succeeded',
      result: { outcome: 'succeeded', content: 'actual known Tool effect' },
    });
    await rejected(
      f.store.finishRun({ ...f.write, runId: f.run.id, status: 'completed', requirements: [] }),
      'requirement_not_satisfied',
    );
  } finally {
    await f.cleanup();
  }
});

test('late informational plan answer remains historical after cancellation and cannot reactivate its Tool or overwrite authority', async () => {
  const f = await fixture();
  try {
    await f.plan('tool');
    await f.dispatch('tool');
    await f.store.requestInteraction(f.request('review-late', 'tool', 'plan_review'));
    await f.store.cancelCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      subjectId: 'user',
      commandId: 'cancel-tool',
      targetCommandId: 'work',
    });
    const answer = f.answer('review-late', 'late-answer', {
      kind: 'plan_review',
      decision: 'approve',
      feedback: '开始实施此计划',
      asUserMessage: true,
    });
    const saved = await f.store.answerInteraction(answer);
    expect(saved.receipt).toMatchObject({ outcome: 'answer_saved', cancelled: true });
    const review = await f.store.getInteraction({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      interactionId: 'review-late',
    });
    expect(review!.state).toBe('cancelled');
    expect(review!.answer).toEqual(answer.answer);
    expect(
      (await f.store.listMessages('s')).filter(
        (message) => message.inputKind === 'interaction.answer',
      ),
    ).toHaveLength(0);
    await rejected(
      f.store.acceptInteractionDecision(f.accept('review-late', 'tool')),
      'cancelled_before_dispatch',
    );
    expect((await f.store.getExecution('tool'))!.interactionBinding).toBeNull();
    expect((await f.store.getExecution('tool'))!.status).toBe('dispatching');
    const cursor = (await f.store.getMetadata()).lastChangeCursor;
    expect(await f.store.answerInteraction(answer)).toEqual(saved);
    expect((await f.store.getMetadata()).lastChangeCursor).toBe(cursor);
  } finally {
    await f.cleanup();
  }
});

for (const timing of ['during_tool', 'parked', 'cancelled', 'dispatch_race', 'resume'] as const)
  test(`root deferred question remains original and consumes one reply at a safe boundary: ${timing}`, async () => {
    const f = await fixture(true);
    try {
      await f.store.beginRunRequirementsInitialization({ ...f.write, runId: f.run.id });
      await f.store.registerRunRequirements({
        ...f.write,
        runId: f.run.id,
        requirements: [],
        initialize: true,
      });
      const modelInput = { messages: [], modelId: 'fixed' };
      const askInput = { questions: [{ question: 'Destination?', options: ['大阪', '京都'] }] };
      const inputDigest = await semanticDigest(askInput);
      const modelSource = {
        kind: 'fixture',
        toolBindings: [{ id: 'ask_user', version: '1', extensionId: 'builtin.ask-user' }],
      };
      const identity = {
        ...f.write,
        sessionId: 's',
        runId: f.run.id,
        originCommandId: 'work',
        stepId: 'question-step',
        definitionVersion: '1',
      };
      await f.store.planExecution({
        ...identity,
        executionId: 'model',
        callId: 'model-call',
        kind: 'model',
        definitionId: 'fixed',
        input: modelInput,
        decisionSource: modelSource,
      });
      await f.store.markDispatching({
        ...f.write,
        executionId: 'model',
        authorization: {
          allowed: true,
          revision: '1',
          definitionVersion: '1',
          inputDigest: await semanticDigest(modelInput),
        },
        requirements: [],
        freshness: { checked: true, source: modelSource },
      });
      const toolCalls = [
        { id: 'question-call', name: 'ask_user', arguments: JSON.stringify(askInput) },
      ];
      await f.store.finishExecution({
        ...f.write,
        executionId: 'model',
        status: 'succeeded',
        result: { content: '', toolCalls, finishReason: 'tool_calls' },
        message: { role: 'assistant', content: '', toolCalls, sourceIds: ['model'] },
      });
      const source = { kind: 'model_decision', modelExecutionId: 'model' };
      await f.store.planExecution({
        ...identity,
        executionId: 'ask',
        callId: 'question-call',
        kind: 'tool',
        definitionId: 'ask_user',
        input: askInput,
        decisionSource: source,
      });
      await f.store.markDispatching({
        ...f.write,
        executionId: 'ask',
        authorization: { allowed: true, revision: '1', definitionVersion: '1', inputDigest },
        requirements: [],
        freshness: { checked: true, source },
      });
      const request = {
        ...f.request('question', 'ask', 'question'),
        definitionId: 'ask_user',
        policyRevision: 'information-async-question-1',
        informationPermission: { revision: '1', bindingDigest: '0'.repeat(64) },
        inputDigest,
        source,
        request: {
          schema: {
            type: 'object',
            properties: {
              q1: {
                title: 'Destination?',
                oneOf: [
                  { const: 'q1-o1', title: '大阪' },
                  { const: 'q1-o2', title: '京都' },
                ],
              },
            },
            required: ['q1'],
            additionalProperties: false,
          },
        },
      };
      await rejected(
        f.store.requestInteraction({ ...request, informationPermission: undefined }),
        'interaction_binding_changed',
      );
      expect(await f.store.requestInteraction(request)).toMatchObject({
        state: 'pending',
        runId: f.run.id,
      });
      expect((await f.store.getRun(f.run.id))?.status).toBe('running');
      const answer = f.answer('question', 'answer-one', {
        kind: 'question',
        answers: { q1: 'q1-o2' },
      });
      const drain = { ...f.write, runId: f.run.id };
      const finish = { ...drain, requirements: [], status: 'completed' as const };
      if (timing === 'during_tool') {
        await f.store.answerInteraction(answer);
        await rejected(f.store.receiveAsyncQuestions(drain), 'execution_unsettled');
      }
      const details = { status: 'pending', interactionId: 'question' };
      await f.store.finishExecution({
        ...f.write,
        executionId: 'ask',
        status: 'succeeded',
        result: { outcome: 'succeeded', content: JSON.stringify(details), details },
        message: {
          role: 'tool',
          content: JSON.stringify(details),
          toolCallId: 'question-call',
          sourceIds: ['ask'],
        },
      });
      await rejected(f.store.finishRun(finish), 'input_pending');
      if (timing !== 'during_tool') {
        expect(await f.store.receiveAsyncQuestions({ ...drain, park: true })).toEqual({
          received: 0,
          pending: true,
        });
        expect((await f.store.getRun(f.run.id))?.status).toBe('waiting_interaction');
        if (timing === 'cancelled') {
          await f.store.finishRun({ ...finish, status: 'cancelled' });
          expect((await f.store.answerInteraction(answer)).receipt).toMatchObject({
            cancelled: true,
          });
          expect(
            (await f.store.listMessages('s')).filter(
              ({ inputKind }) => inputKind === 'interaction.answer',
            ),
          ).toHaveLength(0);
          return;
        }
        await f.store.answerInteraction(answer);
      }
      if (timing === 'dispatch_race') {
        const stale = { kind: 'model_request', requestId: 'stale-model' };
        await f.store.planExecution({
          ...identity,
          stepId: 'stale-step',
          executionId: 'stale-model',
          callId: 'stale-call',
          kind: 'model',
          definitionId: 'fixed',
          input: modelInput,
          decisionSource: stale,
        });
        await rejected(
          f.store.markDispatching({
            ...f.write,
            executionId: 'stale-model',
            authorization: {
              allowed: true,
              revision: '1',
              definitionVersion: '1',
              inputDigest: await semanticDigest(modelInput),
            },
            requirements: [],
            freshness: { checked: true, source: stale },
          }),
          'input_pending',
        );
        expect((await f.store.getExecution('stale-model'))?.status).toBe('planned');
        await f.store.finishExecution({
          ...f.write,
          executionId: 'stale-model',
          status: 'cancelled',
          result: { content: 'superseded_by_user_input' },
          cancelledBeforeAdapter: true,
        });
      }
      if (timing === 'resume') {
        const resume = {
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          runId: f.run.id,
          commandId: 'resume',
          subjectId: 'user',
          expectedOwnerGeneration: f.owner.generation,
        };
        const candidate = await f.store.verifyRunResume(resume);
        expect(candidate.interactions).toMatchObject([{ id: 'question', state: 'answered' }]);
        expect(candidate.checkpoint?.boundary).toBe('tool_calls');
      }
      await f.store.answerInteraction({ ...answer, commandId: 'answer-duplicate' });
      expect(await f.store.receiveAsyncQuestions(drain)).toEqual({ received: 1, pending: false });
      expect(await f.store.receiveAsyncQuestions(drain)).toEqual({ received: 0, pending: false });
      const messages = await f.store.listMessages('s');
      const replies = messages.filter(({ inputKind }) => inputKind === 'interaction.answer');
      expect(replies).toHaveLength(1);
      expect(replies[0]).toMatchObject({
        role: 'user',
        runId: f.run.id,
        originCommandId: 'answer-one',
        sourceIds: ['answer-one', 'ask'],
      });
      expect(JSON.parse(String(replies[0]?.content))).toMatchObject({
        kind: 'ask_user.reply',
        questions: [{ questionId: 'q1', question: 'Destination?', answer: '京都' }],
      });
      expect(messages.indexOf(replies[0]!)).toBeGreaterThan(
        messages.findIndex(({ role }) => role === 'tool'),
      );
      expect((await f.store.getRun(f.run.id))?.status).toBe('running');
      expect((await f.store.finishRun(finish)).status).toBe('completed');
    } finally {
      await f.cleanup();
    }
  });
