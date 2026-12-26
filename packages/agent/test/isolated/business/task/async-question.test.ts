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
        const publicQueue = await store.getPendingInputQueue(identity);
        expect(publicQueue.commands).toEqual([]);
        expect(await store.getCommand(delivery)).toMatchObject({
          kind: 'input.steer',
          status: 'accepted',
        });
        hold.resolve();
      }
      const finished = await until('answer delivery completes', async () => {
        const view = await store.getView(identity.sessionId);
        return view.runs.length === (answerWhileRunning ? 1 : 2) &&
          view.runs.every((run) => run.status === 'completed')
          ? view
          : undefined;
      });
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
