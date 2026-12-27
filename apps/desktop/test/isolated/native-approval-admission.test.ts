import { expect, test } from 'bun:test';
import type { AgentClient, AnswerInteractionRequest, Command, Interaction } from '@kite-ai/client';
import { answerRequestDigest } from '../../electron/answer-journal';
import type { NativeCaller } from '../../electron/caller/core';
import { invokeSubmission } from '../../electron/caller/submission';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { NativeCaller as RealCaller } from '../../electron/native-caller';
import type { NativeRequest } from '../../src/native-bridge';
import { attachAndSelectSession, client as baseClient } from '../native-caller/fixture';
import { memoryPrivateData } from '../private-data.fixture';

const card: Interaction = {
  id: 'approval',
  originStoreId: 'store',
  sessionId: 'session',
  presentationSessionId: 'session',
  ancestry: ['session'],
  runId: 'run',
  executionId: 'execution',
  attempt: 1,
  kind: 'approval',
  definitionId: 'shell.execute',
  definitionVersion: '1',
  inputDigest: 'digest',
  policyRevision: 'policy',
  requiredRefs: [],
  request: {},
  answer: null,
  revision: '1',
  acceptedDecisionRevision: null,
  state: 'pending',
};
const scope = {
  generation: 1,
  expectedStoreId: 'store',
  sessionId: 'session',
  interactionId: 'approval',
  revision: '1',
};
const commandId = 'aabbccdd-0000-4000-8000-000000000001';
const nextId = 'aabbccdd-0000-4000-8000-000000000002';
function fixture() {
  let posts = 0;
  let visible = card;
  const context = { generation: 1, localDraftRequest: false, openingDraft: undefined };
  const pending = new Map<string, unknown>();
  const saved: unknown[] = [];
  const fake = {
    selected: 'session',
    generation: 1,
    client: {
      serverInfo: { storeId: 'store', subjectId: 'owner' },
      getInteraction: async () => visible,
    },
    selectScope() {
      return { interactions: [visible], view: { storeId: 'store', session: { id: 'session' } } };
    },
    assertGeneration() {},
    changed() {},
    approvalAdmissionFences: new Map(),
    requireAnswers() {
      return {
        saved() {
          return saved.at(0);
        },
        byCommand() {
          return undefined;
        },
        records() {
          return saved;
        },
      };
    },
    controller: {
      interactionSubmissions: [] as { intent: { commandId: string }; interaction: Interaction }[],
      interactionSubmission() {
        return pending.get('approval');
      },
      interactionSubmissionByCommand(id: string) {
        return this.interactionSubmissions.find((entry) => entry.intent.commandId === id);
      },
      releaseUnadmittedAnswer() {
        return false;
      },
      async answerInteraction(_card: Interaction, _answer: unknown, id?: string) {
        posts++;
        pending.set('approval', { intent: { commandId: id }, phase: 'saved' });
        return null;
      },
    },
  };
  return {
    fake,
    saved,
    pending,
    get posts() {
      return posts;
    },
    change(value: Interaction) {
      visible = value;
    },
    invoke(request: unknown) {
      return invokeSubmission.call(
        fake as unknown as NativeCaller,
        request as Exclude<NativeRequest, { method: 'attach' }>,
        context,
      );
    },
  };
}
test('a no-admission proof fences the old UUID and only a fresh explicit answer can cross Main', async () => {
  const f = fixture();
  expect(await f.invoke({ method: 'interaction.admission', ...scope, commandId })).toMatchObject({
    kind: 'interaction.admission',
    status: 'not_admitted',
    commandId,
  });
  const answer = { kind: 'approval', decision: 'approve', optionId: 'once' };
  await expect(
    f.invoke({ method: 'interaction.answer', ...scope, commandId, answer }),
  ).rejects.toThrow('interaction_answer_not_admitted');
  expect(f.posts).toBe(0);
  await f.invoke({ method: 'interaction.answer', ...scope, commandId: nextId, answer });
  expect(f.posts).toBe(1);
});

test('Main cannot falsely prove non-admission when another handler arrives during exact GET, or a durable row exists', async () => {
  const f = fixture();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.fake.client.getInteraction = async () => {
    await wait;
    return card;
  };
  const checking = f.invoke({ method: 'interaction.admission', ...scope, commandId });
  const answer = { kind: 'approval', decision: 'approve', optionId: 'once' };
  await f.invoke({ method: 'interaction.answer', ...scope, commandId, answer });
  release();
  expect(await checking).toMatchObject({ status: 'inflight' });
  expect(f.fake.approvalAdmissionFences.size).toBe(0);
  f.saved.push({
    intent: {
      scope: { storeId: 'store' },
      interaction: { id: card.id, revision: card.revision },
      request: { commandId },
    },
  });
  expect(await f.invoke({ method: 'interaction.admission', ...scope, commandId })).toMatchObject({
    status: 'saved',
  });
  expect(f.posts).toBe(1);
});
test('changed card, failed journal read and mismatched scope cannot unlock', async () => {
  const f = fixture();
  f.fake.client.getInteraction = async () => ({ ...card, revision: '2' });
  expect(await f.invoke({ method: 'interaction.admission', ...scope, commandId })).toMatchObject({
    status: 'unavailable',
  });
  f.fake.client.getInteraction = async () => card;
  expect(
    await f.invoke({
      method: 'interaction.admission',
      ...scope,
      expectedStoreId: 'other',
      commandId,
    }),
  ).toMatchObject({ status: 'unavailable' });
  f.fake.requireAnswers = () => {
    throw Error('journal missing');
  };
  expect(await f.invoke({ method: 'interaction.admission', ...scope, commandId })).toMatchObject({
    status: 'unavailable',
  });
  expect(f.fake.approvalAdmissionFences.size).toBe(0);
});
test('strict IPC accepts all-or-none stable approval identity and exact revision', () => {
  const answer = { kind: 'approval', decision: 'approve', optionId: 'once' } as const;
  const original = { method: 'interaction.answer', ...scope, commandId, answer } as const;
  expect(decodeNativeRequest(original)).toEqual(original);
  expect(
    decodeNativeRequest({ method: 'interaction.admission', ...scope, commandId }),
  ).toMatchObject({ method: 'interaction.admission' });
  expect(() => decodeNativeRequest({ ...original, sessionId: undefined })).toThrow();
  expect(() =>
    decodeNativeRequest({ method: 'interaction.admission', ...scope, revision: 1, commandId }),
  ).toThrow();
  expect(() =>
    decodeNativeRequest({ ...original, answer: { kind: 'plan_review', decision: 'approve' } }),
  ).toThrow();
});
test('real NativeCaller and journal reject late fenced command, persist the fresh UUID before one POST, and retain exact lost-response lookup', async () => {
  const data = memoryPrivateData();
  const base = baseClient();
  const submitted: AnswerInteractionRequest[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let receipt: Command | undefined;
  const actual = {
    ...base,
    serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: ['interactions'] },
    listInteractions: async () => ({ interactions: [card], nextAfterId: null }),
    getInteraction: async () => card,
    async answerInteraction(sessionId: string, id: string, request: AnswerInteractionRequest) {
      expect(data.answers()[0]?.intent.request.commandId).toBe(request.commandId);
      submitted.push(structuredClone(request));
      receipt = {
        id: request.commandId,
        originStoreId: 'store',
        sessionId,
        subjectId: 'local-user',
        kind: 'interaction.answer',
        requestDigest: answerRequestDigest(id, request),
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          outcome: 'answer_saved',
          interactionId: id,
          decisionRevision: '2',
          cancelled: false,
        },
      } as Command;
      await gate;
      throw Error('lost response');
    },
    getCommand: async () => receipt!,
  } as unknown as AgentClient;
  const caller = new RealCaller(actual, () => {}, data);
  try {
    const state = await attachAndSelectSession(caller, 'session');
    const exact = { ...scope, generation: state.generation };
    const answer = { kind: 'approval' as const, decision: 'approve' as const, optionId: 'once' };
    // Actual production invocation awaits directory refresh before entering
    // answer admission. Prove the recovery method can overtake the old handler.
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const originalDrain = caller.drainRefresh.bind(caller);
    caller.drainRefresh = async () => {
      await refreshGate;
    };
    const old = caller.invoke({ method: 'interaction.answer', ...exact, commandId, answer });
    try {
      expect(
        await caller.invoke({ method: 'interaction.admission', ...exact, commandId }),
      ).toMatchObject({ status: 'not_admitted' });
    } finally {
      caller.drainRefresh = originalDrain;
      releaseRefresh();
    }
    await expect(old).rejects.toThrow('interaction_answer_not_admitted');
    expect(submitted).toHaveLength(0);
    const post = caller.invoke({
      method: 'interaction.answer',
      ...exact,
      commandId: nextId,
      answer,
    });
    const deadline = Date.now() + 1000;
    while (!submitted.length) {
      if (Date.now() > deadline) throw Error('no post');
      await Bun.sleep(1);
    }
    expect(
      await caller.invoke({ method: 'interaction.admission', ...exact, commandId: nextId }),
    ).toMatchObject({ status: 'saved' });
    await expect(
      caller.invoke({
        method: 'interaction.answer',
        ...exact,
        commandId: nextId,
        answer: { kind: 'approval', decision: 'deny' },
      }),
    ).rejects.toThrow('interaction_answer_already_saved');
    release();
    await expect(post).rejects.toThrow('lost response');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.commandId).toBe(nextId);
    const result = await caller.invoke({
      method: 'lookupInteraction',
      generation: state.generation,
      commandId: nextId,
    });
    expect(result).toMatchObject({ id: nextId, status: 'applied' });
    expect(data.answers()[0]?.phase).toBe('accepted');
    expect(submitted).toHaveLength(1);
    // A separate caller/incarnation has no hot map, but must still honor the
    // common durable journal and cannot turn an existing command into absence.
    const cold = new RealCaller(actual, () => {}, data);
    try {
      const coldState = await attachAndSelectSession(cold, 'session');
      const coldScope = { ...scope, generation: coldState.generation };
      expect(
        await cold.invoke({ method: 'interaction.admission', ...coldScope, commandId: nextId }),
      ).toMatchObject({ status: 'saved' });
      await expect(
        cold.invoke({
          method: 'interaction.answer',
          ...coldScope,
          commandId,
          answer: { kind: 'approval', decision: 'deny' },
        }),
      ).rejects.toThrow('interaction_answer_already_saved');
      expect(submitted).toHaveLength(1);
    } finally {
      await cold.close();
    }
  } finally {
    release();
    await caller.close();
  }
});

test('failed before durable registration is releasable only after authoritative journal absence; no POST replay', async () => {
  const data = memoryPrivateData();
  const base = baseClient();
  let posts = 0;
  const realBegin = data.beginAnswer.bind(data);
  let shouldFail = true;
  data.beginAnswer = (row) => {
    if (shouldFail) {
      shouldFail = false;
      throw Error('synthetic pre-admission storage failure');
    }
    return realBegin(row);
  };
  const actual = {
    ...base,
    serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: ['interactions'] },
    listInteractions: async () => ({ interactions: [card], nextAfterId: null }),
    getInteraction: async () => card,
    async answerInteraction(sessionId: string, id: string, request: AnswerInteractionRequest) {
      posts++;
      return {
        id: request.commandId,
        originStoreId: 'store',
        sessionId,
        subjectId: 'local-user',
        kind: 'interaction.answer',
        requestDigest: answerRequestDigest(id, request),
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          outcome: 'answer_saved',
          interactionId: id,
          decisionRevision: '2',
          cancelled: false,
        },
      } as Command;
    },
  } as unknown as AgentClient;
  const caller = new RealCaller(actual, () => {}, data);
  try {
    const state = await attachAndSelectSession(caller, 'session');
    const exact = { ...scope, generation: state.generation };
    const answer = { kind: 'approval' as const, decision: 'approve' as const, optionId: 'once' };
    await expect(
      caller.invoke({ method: 'interaction.answer', ...exact, commandId, answer }),
    ).rejects.toThrow('storage failure');
    expect(posts).toBe(0);
    expect(data.answers()).toHaveLength(0);
    expect(caller.controller.interactionSubmission(card)?.phase).toBe('failed');
    expect(
      await caller.invoke({ method: 'interaction.admission', ...exact, commandId: nextId }),
    ).toMatchObject({ status: 'saved' });
    expect(
      await caller.invoke({ method: 'interaction.admission', ...exact, commandId }),
    ).toMatchObject({ status: 'not_admitted' });
    expect(caller.controller.interactionSubmission(card)).toBeUndefined();
    await expect(
      caller.invoke({ method: 'interaction.answer', ...exact, commandId, answer }),
    ).rejects.toThrow('interaction_answer_not_admitted');
    expect(posts).toBe(0);
    await caller.invoke({
      method: 'interaction.answer',
      ...exact,
      commandId: nextId,
      answer: { kind: 'approval', decision: 'deny' },
    });
    expect(posts).toBe(1);
    expect(data.answers()[0]?.receiptVersion).toBe(1);
    expect(data.answers()[0]?.intent.request.answer).toBeUndefined();
  } finally {
    await caller.close();
  }
});

test('a command identity fenced for one target cannot prove absence on a different card; same UUID on other active target is unavailable', async () => {
  const f = fixture();
  expect(await f.invoke({ method: 'interaction.admission', ...scope, commandId })).toMatchObject({
    status: 'not_admitted',
  });
  const changed = { ...card, id: 'other-card' };
  f.change(changed);
  const other = { ...scope, interactionId: changed.id };
  expect(await f.invoke({ method: 'interaction.admission', ...other, commandId })).toMatchObject({
    status: 'unavailable',
  });
  f.fake.controller.interactionSubmissions.push({
    intent: { commandId: nextId },
    interaction: card,
  });
  expect(
    await f.invoke({ method: 'interaction.admission', ...other, commandId: nextId }),
  ).toMatchObject({ status: 'unavailable' });
  expect(f.posts).toBe(0);
});

for (const outcome of ['pending', 'settled', 'revised', 'switched', 'timeout'] as const) {
  test(`an async answer between two session refreshes rechecks the same pending question: ${outcome}`, async () => {
    const data = memoryPrivateData();
    const question: Interaction = {
      ...card,
      id: 'second',
      kind: 'question',
      definitionId: 'ask_user',
      policyRevision: 'information-async-question-2',
    };
    const sent: AnswerInteractionRequest[] = [];
    const base = baseClient();
    const held = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    let hold = false;
    const client = {
      ...base,
      serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: ['interactions'] },
      async listInteractions(id: string) {
        if (hold && id === 'session') {
          entered.resolve();
          await held.promise;
        }
        const visible = hold && outcome === 'revised' ? { ...question, revision: '2' } : question;
        return {
          interactions: id === 'session' && !(hold && outcome === 'settled') ? [visible] : [],
          nextAfterId: null,
        };
      },
      async answerInteraction(sessionId: string, id: string, request: AnswerInteractionRequest) {
        sent.push(request);
        return {
          id: request.commandId,
          originStoreId: 'store',
          subjectId: 'local-user',
          sessionId,
          kind: 'interaction.answer',
          status: 'applied',
          requestDigest: answerRequestDigest(id, request),
          cancelRequestedAt: null,
          receipt: {
            outcome: 'answer_saved',
            interactionId: id,
            decisionRevision: '2',
            cancelled: false,
          },
        };
      },
    } as unknown as AgentClient;
    const caller = new RealCaller(client, () => {}, data);
    try {
      const state = await attachAndSelectSession(caller, 'session');
      // The first answer invalidates the cards. A second event can arrive
      // during the normal delay before the next metadata refresh starts.
      caller.scheduleSelectionRefresh(caller.observer!.signal);
      await caller.refreshing;
      hold = true;
      caller.controller.invalidateSelection();
      caller.scheduleSelectionRefresh(caller.observer!.signal);
      expect(caller.refreshRequested).toBe(true);
      expect(caller.controller.snapshot).toBeUndefined();
      const answer = {
        method: 'interaction.answer',
        ...scope,
        interactionId: question.id,
        generation: state.generation,
        commandId,
        answer: { kind: 'question', answers: { q2: { text: '随便给' } } },
      } as const;
      const submitted = caller.invoke(answer);
      await Promise.race([entered.promise, submitted]);
      expect(sent).toHaveLength(0);
      if (outcome === 'timeout') {
        await expect(submitted).rejects.toThrow('interaction_observation_changed');
        held.resolve();
        await caller.refreshing;
        expect(data.answers()).toHaveLength(0);
        expect(sent).toHaveLength(0);
        await caller.invoke({ ...answer, commandId: nextId });
        expect(sent).toMatchObject([{ commandId: nextId, answer: answer.answer }]);
        return;
      }
      if (outcome === 'switched')
        await caller.invoke({
          method: 'select',
          generation: state.generation,
          sessionId: 'elsewhere',
        });
      held.resolve();
      if (outcome === 'pending') {
        await submitted;
        expect(sent).toMatchObject([
          { commandId, answer: { answers: { q2: { text: '随便给' } } } },
        ]);
      } else {
        await expect(submitted).rejects.toThrow('interaction_observation_changed');
        expect(sent).toHaveLength(0);
        expect(data.answers()).toHaveLength(0);
      }
    } finally {
      held.resolve();
      await caller.close();
    }
  });
}

test('ordinary ask_user admission uses the original exact question scope and supports option, free text, and null', async () => {
  const f = fixture();
  const question = {
    ...card,
    kind: 'question' as const,
    definitionId: 'ask_user',
    request: { questions: [{ id: 'q', question: 'Pick a value' }] },
  };
  f.change(question);
  const answers = [{ q: 'A' }, { q: 'long exact user response 雪🙂\nsecond line' }, null];
  for (const value of answers) {
    const answer = { kind: 'question' as const, answers: value };
    const request = { method: 'interaction.answer' as const, ...scope, commandId, answer };
    expect(decodeNativeRequest(request)).toEqual(request);
  }
  expect(await f.invoke({ method: 'interaction.admission', ...scope, commandId })).toMatchObject({
    status: 'not_admitted',
  });
  await expect(
    f.invoke({
      method: 'interaction.answer',
      ...scope,
      commandId,
      answer: { kind: 'question', answers: answers[0] },
    }),
  ).rejects.toThrow('interaction_answer_not_admitted');
  await expect(
    f.invoke({
      method: 'interaction.answer',
      ...scope,
      commandId: nextId,
      answer: { kind: 'approval', decision: 'deny' },
    }),
  ).rejects.toThrow('interaction_scope_mismatch');
  await f.invoke({
    method: 'interaction.answer',
    ...scope,
    commandId: nextId,
    answer: { kind: 'question', answers: null },
  });
  expect(f.posts).toBe(1);
});

for (const [label, answers] of [
  ['option', { q: 'A' }],
  ['free text', { q: '用户原文 雪🙂\nsecond line' }],
  ['null alternative', null],
] as const) {
  test(`real ask_user ${label} answer shares admission/receipt, preserves payload, and never posts old or conflicting UUID`, async () => {
    const question = {
      ...card,
      kind: 'question' as const,
      definitionId: 'ask_user',
      request: { questions: [{ id: 'q', question: 'Pick a value' }] },
    };
    const data = memoryPrivateData();
    const base = baseClient();
    const sent: AnswerInteractionRequest[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const actual = {
      ...base,
      serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: ['interactions'] },
      listInteractions: async () => ({ interactions: [question], nextAfterId: null }),
      getInteraction: async () => question,
      async answerInteraction(sessionId: string, id: string, request: AnswerInteractionRequest) {
        expect(data.answers()[0]?.intent.request.answer).toEqual(request.answer);
        sent.push(structuredClone(request));
        await gate;
        return {
          id: request.commandId,
          originStoreId: 'store',
          sessionId,
          subjectId: 'local-user',
          kind: 'interaction.answer',
          requestDigest: answerRequestDigest(id, request),
          status: 'applied',
          cancelRequestedAt: null,
          receipt: {
            outcome: 'answer_saved',
            interactionId: id,
            decisionRevision: '2',
            cancelled: false,
          },
        } as Command;
      },
    } as unknown as AgentClient;
    const caller = new RealCaller(actual, () => {}, data);
    try {
      const state = await attachAndSelectSession(caller, 'session');
      const exact = { ...scope, generation: state.generation };
      const answer = { kind: 'question' as const, answers };
      let releaseRefresh!: () => void;
      const refreshGate = new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
      const originalDrain = caller.drainRefresh.bind(caller);
      caller.drainRefresh = async () => {
        await refreshGate;
      };
      const old = caller.invoke({ method: 'interaction.answer', ...exact, commandId, answer });
      try {
        expect(
          await caller.invoke({ method: 'interaction.admission', ...exact, commandId }),
        ).toMatchObject({ status: 'not_admitted' });
      } finally {
        caller.drainRefresh = originalDrain;
        releaseRefresh();
      }
      await expect(old).rejects.toThrow('interaction_answer_not_admitted');
      expect(sent).toHaveLength(0);
      const newPost = caller.invoke({
        method: 'interaction.answer',
        ...exact,
        commandId: nextId,
        answer,
      });
      const deadline = Date.now() + 1000;
      while (!sent.length) {
        if (Date.now() > deadline) throw Error('no question post');
        await Bun.sleep(1);
      }
      expect(
        await caller.invoke({ method: 'interaction.admission', ...exact, commandId: nextId }),
      ).toMatchObject({ status: 'saved' });
      await expect(
        caller.invoke({
          method: 'interaction.answer',
          ...exact,
          commandId: nextId,
          answer: { kind: 'question', answers: { q: 'conflicting changed answer' } },
        }),
      ).rejects.toThrow('interaction_answer_already_saved');
      release();
      expect(await newPost).toMatchObject({ id: nextId, status: 'applied' });
      expect(data.answers()[0]?.receiptVersion).toBe(1);
      expect(data.answers()[0]?.intent.request.answer).toBeUndefined();
      expect(data.answers()[0]?.phase).toBe('accepted');
      expect(sent).toHaveLength(1);
    } finally {
      release();
      await caller.close();
    }
  });
}
test('legacy ask_user caller remains supported, specialized MCP questions and plan reviews cannot borrow general admission', async () => {
  const f = fixture();
  f.change({ ...card, kind: 'question', definitionId: 'ask_user' });
  const answer = { kind: 'question', answers: { q: 'legacy' } };
  await f.invoke({
    method: 'interaction.answer',
    generation: 1,
    interactionId: card.id,
    revision: '1',
    answer,
  });
  expect(f.posts).toBe(1);
  const special = fixture();
  special.change({ ...card, kind: 'question', definitionId: 'mcp.source.register' });
  expect(
    await special.invoke({ method: 'interaction.admission', ...scope, commandId }),
  ).toMatchObject({ status: 'unavailable' });
  await expect(
    special.invoke({ method: 'interaction.answer', ...scope, commandId, answer }),
  ).rejects.toThrow('interaction_scope_mismatch');
  expect(special.posts).toBe(0);
  expect(() =>
    decodeNativeRequest({
      method: 'interaction.answer',
      ...scope,
      commandId,
      answer: { kind: 'question' },
    }),
  ).toThrow();
});

test('confirmed ordinary answers retire from unrelated hot projection, remain exact cold audit and lookup', async () => {
  const data = memoryPrivateData();
  const base = baseClient();
  let receipt: Command | undefined,
    posts = 0;
  const actual = {
    ...base,
    serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: ['interactions'] },
    listInteractions: async (id: string) => ({
      interactions: id === 'session' ? [card] : [],
      nextAfterId: null,
    }),
    getInteraction: async () => card,
    async answerInteraction(sessionId: string, id: string, request: AnswerInteractionRequest) {
      posts++;
      receipt = {
        id: request.commandId,
        originStoreId: 'store',
        sessionId,
        subjectId: 'local-user',
        kind: 'interaction.answer',
        requestDigest: answerRequestDigest(id, request),
        status: 'applied',
        cancelRequestedAt: null,
        receipt: {
          outcome: 'answer_saved',
          interactionId: id,
          decisionRevision: '2',
          cancelled: false,
        },
      } as Command;
      return receipt;
    },
    getCommand: async () => receipt!,
  } as unknown as AgentClient;
  const caller = new RealCaller(actual, () => {}, data);
  try {
    const current = await attachAndSelectSession(caller, 'session');
    const answer = { kind: 'approval' as const, decision: 'deny' as const };
    await caller.invoke({
      method: 'interaction.answer',
      ...scope,
      generation: current.generation,
      commandId,
      answer,
    });
    expect(caller.state().answerSubmissions?.[0]?.interaction).toMatchObject({
      sessionId: card.sessionId,
      inputDigest: card.inputDigest,
    });
    const other = await attachAndSelectSession(caller, 'other');
    expect(caller.state().interactionSubmissions).toHaveLength(0);
    expect(caller.state().answerSubmissions).toHaveLength(0);
    expect(caller.controller.interactionSubmission(card)).toBeUndefined();
    expect(data.answers()[0]?.phase).toBe('accepted');
    expect(
      await caller.invoke({ method: 'lookupInteraction', generation: other.generation, commandId }),
    ).toMatchObject({ id: commandId, status: 'applied' });
    expect(posts).toBe(1);
    const restored = await attachAndSelectSession(caller, 'session');
    expect(caller.state().answerSubmissions?.[0]?.phase).toBe('accepted');
    await expect(
      caller.invoke({
        method: 'interaction.answer',
        ...scope,
        generation: restored.generation,
        commandId: nextId,
        answer,
      }),
    ).rejects.toThrow('interaction_answer_already_saved');
    expect(posts).toBe(1);
  } finally {
    await caller.close();
  }
});
