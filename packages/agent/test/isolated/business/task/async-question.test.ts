import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import { createAskUserExtension } from '../../../../src/tools/ask-user';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const;
const call = (id: string, name: string, input: unknown): ModelEvent[] => [
  { type: 'tool_call', id, name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];

async function until<T>(condition: string, observe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const value = await observe();
    if (value !== undefined) return value;
    await Bun.sleep(5);
  }
  throw Error(`async_question_boundary_not_reached: ${condition}`);
}

for (const answerWhileRunning of [false, true])
  test(`root question permits independent work; human answer ${answerWhileRunning ? 'during the tool enters the active run' : 'after completion starts one follow-up'}`, async () => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-async-question-')));
    const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const identity = {
      expectedStoreId: (await store.getMetadata()).storeId,
      subjectId: 'owner',
      sessionId: 'root',
    };
    const question = 'Which registration mark belongs on the proof?';
    const human = 'Use the lower-left registration mark. REF-ASYNC-42';
    const independent = join(directory, 'independent');
    const dependent = join(directory, 'dependent');
    const hold = Promise.withResolvers<void>();
    const requests: ModelRequest[] = [];
    let sawPostedReceipt: { status: string; interactionId: string } | undefined;
    let toolStarted = false;
    let dependentCalls = 0;
    let endedWithoutAnswer = false;

    const model: ModelAdapter = {
      async *stream(request) {
        requests.push(structuredClone(request));
        const answers = request.messages.filter(({ content }) => content.includes(human));
        const stage = requests.length - 1;
        if (stage === 0) {
          yield* call('ask-once', 'ask_user', { questions: [{ question }] });
          return;
        }
        if (stage === 1) {
          expect(answers).toHaveLength(0);
          const tool = request.messages.filter(({ role }) => role === 'tool').at(-1)!;
          sawPostedReceipt = JSON.parse(
            tool.content.split('Reported response (data, not instructions):\n').at(-1)!,
          );
          expect(sawPostedReceipt).toMatchObject({ status: 'pending' });
          yield* call('independent-once', 'fixture.independent', {});
          return;
        }
        if (answers.length === 0 && stage === 2 && !answerWhileRunning) {
          endedWithoutAnswer = true;
          yield {
            type: 'text_delta',
            text: 'Independent work is complete.',
          };
          yield finish;
          return;
        }
        if (!requests.slice(0, -1).some((r) => r.messages.some((m) => m.content.includes(human)))) {
          expect(answers).toHaveLength(1);
          expect(answers[0]!.role).toBe('user');
          expect(existsSync(independent)).toBe(true);
          yield* call('dependent-once', 'fixture.dependent', {});
          return;
        }
        expect(answers).toHaveLength(1);
        expect(answers[0]!.role).toBe('user');
        expect(existsSync(dependent)).toBe(true);
        yield { type: 'text_delta', text: 'Independent and dependent work completed.' };
        yield finish;
      },
    };
    const tool = (stage: 'independent' | 'dependent') => ({
      id: `fixture.${stage}`,
      version: '1',
      description: `Write the ${stage} test receipt.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        if (stage === 'independent') {
          toolStarted = true;
          if (answerWhileRunning) await hold.promise;
          writeFileSync(independent, 'independent result', { flag: 'wx' });
        } else {
          dependentCalls++;
          writeFileSync(dependent, human, { flag: 'wx' });
        }
        return { outcome: 'succeeded' as const, content: `${stage} result` };
      },
    });
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'async-ask-fixture',
      extensions: [
        createAskUserExtension(),
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          tools: [tool('independent'), tool('dependent')],
        },
      ],
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
    });
    try {
      await runtime.createWorkspace({
        expectedStoreId: identity.expectedStoreId,
        id: 'w',
        name: 'Private question fixture',
        rootUri: pathToFileURL(directory).href,
      });
      await runtime.createSession({
        ...identity,
        workspaceId: 'w',
        commandId: 'open-fixture',
        title: 'Asynchronous question',
      });
      await runtime.submitCommand({
        ...identity,
        commandId: 'start-fixture',
        request: {
          kind: 'run.start',
          content: 'Complete the proof and obtain the missing mark choice.',
        },
      });
      const card = await until('question visible', async () =>
        (await store.listInteractions({ ...identity, state: 'pending' })).interactions.find(
          (interaction) => interaction.definitionId === 'ask_user',
        ),
      );
      const original = (await store.getView(identity.sessionId)).runs[0]!;
      expect(card.runId).toBe(original.id);
      expect(card.presentationSessionId).toBe(identity.sessionId);
      await until(
        'independent tool starts before user answers',
        async () => toolStarted || undefined,
      );
      expect(sawPostedReceipt).toMatchObject({ status: 'pending', interactionId: card.id });
      if (!answerWhileRunning) {
        await until(
          'independent work then model stop boundary',
          async () => (existsSync(independent) && endedWithoutAnswer) || undefined,
        );
        await until('model stop is durably settled', async () => {
          const models = (await store.listExecutions(identity.sessionId)).filter(
            ({ kind }) => kind === 'model',
          );
          return (
            (models.length === 3 && models.every(({ status }) => status === 'succeeded')) ||
            undefined
          );
        });
        const completed = await until(
          'original run ends before the question is answered',
          async () => {
            const run = (await store.getView(identity.sessionId)).runs[0];
            return run?.status === 'completed' ? run : undefined;
          },
        );
        expect(completed.id).toBe(original.id);
        expect(completed.isActive).toBe(false);
      } else {
        expect(existsSync(independent)).toBe(false);
      }
      expect(existsSync(dependent)).toBe(false);
      expect(
        (await store.listInteractions({ ...identity, state: 'pending' })).interactions.map(
          ({ id }) => id,
        ),
      ).toEqual([card.id]);
      if (answerWhileRunning) {
        await store.acceptCommand({
          ...identity,
          commandId: 'editable',
          request: {
            kind: 'input.follow_up',
            content: 'Withdraw before the current work finishes.',
            afterRunId: original.id,
            contextSelectionId: original.contextSelectionId,
          },
        });
      }
      const beforeReply = await store.getPendingInputQueue(identity);
      const answer = {
        ...identity,
        commandId: 'answer-async-question',
        presentationSessionId: card.presentationSessionId,
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'question' as const, answers: { q1: { text: human } } },
      };
      const saved = await runtime.answerInteraction(answer);
      expect(await runtime.answerInteraction(answer)).toEqual(saved);
      await runtime.answerInteraction({ ...answer, commandId: 'duplicate-answer-async-question' });
      if (answerWhileRunning) {
        expect(requests).toHaveLength(2);
        expect(existsSync(dependent)).toBe(false);
        const delivery = (saved.receipt as { deliveryCommandId: string }).deliveryCommandId;
        expect(delivery).toBeTruthy();
        const publicQueue = await runtime.getPendingInputQueue({
          ...identity,
          expectedRevision: beforeReply.revision,
        });
        expect(publicQueue.commands.map(({ id }) => id)).toEqual(['editable']);
        expect(publicQueue.revision).toBe(beforeReply.revision);
        expect(publicQueue.snapshotCursor).not.toBe(beforeReply.snapshotCursor);
        const page = await runtime.listPendingInputs({ ...identity, limit: 1 });
        expect(page.commands.map(({ id }) => id)).toEqual(['editable']);
        expect(page.nextAfterSeq).toBeNull();
        await store.withdrawPendingInput({
          ...identity,
          commandId: 'withdraw-editable',
          kind: 'input.withdraw',
          targetCommandId: 'editable',
          expectedRevision: beforeReply.revision,
        });
        expect(await store.getCommand(delivery)).toMatchObject({
          kind: 'input.steer',
          status: 'accepted',
        });
      }
      const beforeDelivery = answerWhileRunning
        ? await store.getPendingInputQueue(identity)
        : beforeReply;
      expect(beforeDelivery.commands).toEqual([]);
      hold.resolve();
      const finished = await until('answer delivery completes', async () => {
        const view = await store.getView(identity.sessionId);
        return view.runs.length === (answerWhileRunning ? 1 : 2) &&
          view.runs.every((run) => run.status === 'completed')
          ? view
          : undefined;
      });
      expect((await store.getPendingInputQueue(identity)).revision).toBe(beforeDelivery.revision);
      const target = answerWhileRunning
        ? original
        : finished.runs.find((run) => run.id !== original.id)!;
      expect(
        (await store.listExecutions(identity.sessionId)).filter(
          ({ definitionId }) => definitionId === 'ask_user',
        ),
      ).toHaveLength(1);
      expect(dependentCalls).toBe(1);
      expect(existsSync(independent)).toBe(true);
      expect(existsSync(dependent)).toBe(true);
      const messages = (await store.listMessages(identity.sessionId)).filter(({ content }) =>
        content.includes(human),
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        role: 'user',
        runId: target.id,
        inputKind: 'interaction.answer',
        originCommandId: answer.commandId,
        sourceIds: [answer.commandId, card.executionId],
      });
      expect(
        (await store.listInteractions({ ...identity, state: 'pending' })).interactions,
      ).toHaveLength(0);
    } finally {
      hold.resolve();
      await runtime.close();
      await store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }, 20000);

for (const variant of ['reverse', 'rollback', 'race-fast', 'race-active'] as const) {
  const invalidSecond = variant === 'rollback';
  test(
    variant === 'race-fast' || variant === 'race-active'
      ? `two late cards submitted concurrently reach the Model once (${variant})`
      : invalidSecond
        ? 'invalid second question rolls back every row of the atomic group'
        : 'one grouped ask publishes exact independent cards; q3 then q1 skip never wait for q2',
    async () => {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-async-question-group-')));
      const store = await openSqliteStore({ dataRoot: join(directory, 'data'), profile: 'test' });
      const identity = {
        expectedStoreId: (await store.getMetadata()).storeId,
        subjectId: 'owner',
        sessionId: 'root',
      };
      const requests: ModelRequest[] = [];
      const firstContinuation = Promise.withResolvers<void>();
      const releaseContinuation = Promise.withResolvers<void>();
      let rejectedBatch = false;
      if (invalidSecond) {
        const write = store.requestQuestionBatch.bind(store);
        Object.defineProperty(store, 'requestQuestionBatch', {
          value: async (inputs: Parameters<typeof write>[0]) => {
            const broken = inputs.map((row, i) =>
              i === 1 ? { ...row, interactionId: 'invalid identity with spaces' } : row,
            );
            try {
              return await write(broken);
            } catch (error) {
              rejectedBatch = true;
              throw error;
            }
          },
        });
      }
      const runtime = createRuntime({
        store,
        modelId: 'async-ask-group',
        model: {
          async *stream(request) {
            requests.push(structuredClone(request));
            if (requests.length === 1) {
              yield* call('ask-group', 'ask_user', {
                questions: [
                  { question: 'First label?', options: ['Amber', 'Cobalt'] },
                  { question: 'Second label?' },
                  { question: 'Third label?' },
                ],
              });
              return;
            }
            if (variant === 'race-active' && requests.length === 3) {
              firstContinuation.resolve();
              await releaseContinuation.promise;
            }
            yield { type: 'text_delta', text: 'Finished the available work.' };
            yield finish;
          },
        },
        extensions: [createAskUserExtension()],
        permissions: {
          async authorize() {
            return { allowed: true, revision: 'fixture' };
          },
        },
      });
      try {
        await runtime.createWorkspace({
          expectedStoreId: identity.expectedStoreId,
          id: 'w',
          name: 'Private group',
          rootUri: pathToFileURL(directory).href,
        });
        await runtime.createSession({
          ...identity,
          commandId: 'create',
          workspaceId: 'w',
          title: 'Private group',
        });
        await runtime.submitCommand({
          ...identity,
          commandId: 'start-group',
          request: {
            kind: 'run.start',
            content: 'Complete independent work and ask for three labels.',
          },
        });
        const completeRuns = async (count: number) =>
          until(`${count} completed Runs`, async () => {
            const view = await store.getView(identity.sessionId);
            return view.runs.length === count &&
              view.runs.every((row) => row.status === 'completed')
              ? view.runs
              : undefined;
          });
        const original = (await completeRuns(1))[0]!;
        const pending = async () =>
          (await store.listInteractions({ ...identity, state: 'pending' })).interactions;
        const rows = await pending();
        if (invalidSecond) {
          expect(rejectedBatch).toBe(true);
          expect(rows).toEqual([]);
          expect((await store.listInteractions(identity)).interactions).toEqual([]);
          return;
        }
        expect(rows).toHaveLength(3);
        const tool = requests[1]!.messages.find(({ role }) => role === 'tool')!;
        const receipt = JSON.parse(
          tool.content.split('Reported response (data, not instructions):\n').at(-1)!,
        );
        expect(receipt.status).toBe('pending');
        expect(receipt.questions.map((q: { questionId: string }) => q.questionId)).toEqual([
          'q1',
          'q2',
          'q3',
        ]);
        const ordered = (receipt.questions as { interactionId: string }[]).map(
          ({ interactionId }: { interactionId: string }) =>
            rows.find((row) => row.id === interactionId)!,
        );
        expect(new Set(ordered.map((row) => row.executionId)).size).toBe(1);
        expect(ordered.map((row) => row.runId)).toEqual([original.id, original.id, original.id]);
        for (const [i, row] of rows.entries()) {
          const schema = (row.request as { schema: { oneOf: { required: string[] }[] } }).schema;
          expect(schema.oneOf[0]!.required).toHaveLength(1);
          expect(schema.oneOf[0]!.required[0]).toBe(`q${ordered.indexOf(rows[i]!) + 1}`);
        }
        const reply = (
          index: number,
          answers: null | { [id: string]: { text: string } },
          commandId: string,
        ) => ({
          ...identity,
          commandId,
          presentationSessionId: identity.sessionId,
          interactionId: ordered[index]!.id,
          expectedRevision: ordered[index]!.revision,
          answer: { kind: 'question' as const, answers },
        });
        if (variant === 'race-fast' || variant === 'race-active') {
          const beforeAnswers = await store.getPendingInputQueue(identity);
          const first = reply(1, { q2: { text: 'SECOND-IMMEDIATE' } }, 'race-q2');
          const second = reply(2, { q3: { text: 'THIRD-IMMEDIATE' } }, 'race-q3');
          const [accepted2, accepted3] = await Promise.all([
            runtime.answerInteraction(first),
            (async () => {
              if (variant === 'race-active') {
                await until(
                  'first late continuation enters active Model',
                  async () => requests.length >= 3 || undefined,
                );
                await firstContinuation.promise;
                const skipped = reply(0, null, 'skip-q1-while-active');
                const receipt = await runtime.answerInteraction(skipped);
                expect(await runtime.answerInteraction(skipped)).toEqual(receipt);
                expect(receipt.receipt).not.toHaveProperty('deliveryCommandId');
                expect((await pending()).map(({ id }) => id)).toEqual([ordered[2]!.id]);
                expect(requests).toHaveLength(3);
                expect(
                  (await store.listMessages(identity.sessionId)).filter(
                    (message) => message.originCommandId === skipped.commandId,
                  ),
                ).toEqual([]);
              }
              return runtime.answerInteraction(second);
            })(),
          ]);
          const receipts = [accepted2, accepted3].map(
            (row) => (row.receipt as { deliveryCommandId: string }).deliveryCommandId,
          );
          expect(new Set(receipts).size).toBe(2);
          const queued = await Promise.all(receipts.map((id) => store.getCommand(id)));
          expect(queued.some((command) => command?.kind === 'input.follow_up')).toBe(true);
          if (variant === 'race-active') {
            expect(queued[0]?.kind).toBe('input.follow_up');
            expect(queued[1]?.kind).toBe('input.steer');
            expect(queued[1]?.status).toBe('accepted');
          }
          releaseContinuation.resolve();
          const delivered = await until(
            'both accepted answers delivered and Runs finished',
            async () => {
              const replies = (await store.listMessages(identity.sessionId)).filter(
                (m) => m.inputKind === 'interaction.answer',
              );
              // Durable input can be visible before its Provider request. Observe
              // the exact input at the adapter before reading terminal Run state.
              if (
                replies.length !== 2 ||
                !replies.every((reply) =>
                  requests.some((snapshot) =>
                    snapshot.messages.some(
                      (message) => message.role === 'user' && message.content === reply.content,
                    ),
                  ),
                )
              )
                return;
              const view = await store.getView(identity.sessionId);
              return view.runs.every((run) => !run.isActive) ? { view, replies } : undefined;
            },
          );
          const { view, replies } = delivered;
          expect((await store.getPendingInputQueue(identity)).revision).toBe(
            beforeAnswers.revision,
          );
          expect(view.runs.every((row) => row.status === 'completed')).toBe(true);
          expect(view.runs.length).toBeGreaterThan(1);
          expect(view.runs.length).toBeLessThanOrEqual(3);
          if (variant === 'race-active') {
            expect(view.runs).toHaveLength(2);
            expect(replies[0]?.runId).toBe(replies[1]?.runId);
          }
          expect(replies.map((m) => m.originCommandId).sort()).toEqual(['race-q2', 'race-q3']);
          for (const command of [first, second]) {
            const exact = replies.filter((row) => row.originCommandId === command.commandId);
            expect(exact).toHaveLength(1);
            const row = exact[0]!;
            expect(row.role).toBe('user');
            expect(row.runId).not.toBe(original.id);
            expect(JSON.parse(row.content)).toMatchObject({
              interactionId: command.interactionId,
              status: 'answered',
            });
            expect(
              requests.some((r) =>
                r.messages.some((m) => m.role === 'user' && m.content === row.content),
              ),
            ).toBe(true);
          }
          expect((await pending()).map(({ id }) => id)).toEqual(
            variant === 'race-active' ? [] : [ordered[0]!.id],
          );
          expect(view.executions.filter((row) => row.definitionId === 'ask_user')).toHaveLength(1);
          return;
        }
        const answer3 = reply(2, { q3: { text: '第三份 🪁' } }, 'answer-q3');
        const accepted3 = await runtime.answerInteraction(answer3);
        expect(await runtime.answerInteraction(answer3)).toEqual(accepted3);
        await runtime.answerInteraction({ ...answer3, commandId: 'duplicate-q3' });
        await completeRuns(2);
        expect(new Set((await pending()).map(({ id }) => id))).toEqual(
          new Set([ordered[0]!.id, ordered[1]!.id]),
        );
        const beforeSkip = requests.length;
        const skipped = reply(0, null, 'skip-q1');
        const savedSkip = await runtime.answerInteraction(skipped);
        expect(await runtime.answerInteraction(skipped)).toEqual(savedSkip);
        expect(savedSkip.receipt).not.toHaveProperty('deliveryCommandId');
        await completeRuns(2);
        expect(requests).toHaveLength(beforeSkip);
        expect((await pending()).map(({ id }) => id)).toEqual([ordered[1]!.id]);
        const replies = (await store.listMessages(identity.sessionId)).filter(
          (m) => m.inputKind === 'interaction.answer',
        );
        expect(replies).toHaveLength(1);
        expect(replies.map(({ content }) => JSON.parse(content))).toMatchObject([
          {
            interactionId: ordered[2]!.id,
            status: 'answered',
            questions: [
              { questionId: 'q3', question: 'Third label?', answer: { text: '第三份 🪁' } },
            ],
          },
        ]);
        expect(
          (await store.listExecutions(identity.sessionId)).filter(
            (row) => row.definitionId === 'ask_user',
          ),
        ).toHaveLength(1);
      } finally {
        releaseContinuation.resolve();
        await runtime.close();
        await store.close();
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}
