import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import type { Json } from '../../../../src/storage/types';
import { createAskUserExtension } from '../../../../src/tools/ask-user';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (name: string, input: unknown): ModelEvent[] => [
  { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];
function lastResult(request: ModelRequest) {
  const tool = request.messages.filter(({ role }) => role === 'tool').at(-1)!;
  return JSON.parse(tool.content);
}
function questionReply(request: ModelRequest, question: string): string | undefined {
  for (const message of request.messages) {
    if (message.role !== 'user' || !message.content.startsWith('{')) continue;
    const reply = JSON.parse(message.content);
    if (reply.kind !== 'ask_user.reply' || reply.status !== 'answered') continue;
    const answer = reply.questions?.find(
      (item: { question: string }) => item.question === question,
    )?.answer;
    if (answer !== undefined) return typeof answer === 'string' ? answer : answer.text;
  }
  return undefined;
}
async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 5500;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw Error('expected_question_handoff_boundary');
    await Bun.sleep(5);
  }
}

test('only the parent asks; it passes the accepted option on spawn and accepted custom text to the same busy child after its current tool', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-question-handoff-')));
  const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const identity = {
    expectedStoreId: (await store.getMetadata()).storeId,
    subjectId: 'owner',
    sessionId: 'root',
  };
  const palette = 'Ultramarine';
  const siblingTask = 'Check spacing independently';
  const rootTask = 'Prepare the color-and-spacing proof for this private parent workspace.';
  const rootOnly = 'Private coordinator annotation ELM-982';
  const custom = '  Keep the current crop. Use the lower-left registration mark (界).  ';
  const relevant = 'Review the palette using ';
  const clarify = 'Apply the confirmed crop instruction: ';
  const primaryQuestion = 'Which color should the proof use?';
  const privateQuestion = 'What label should the parent use privately?';
  const correctionQuestion = 'What exact crop instruction applies to the palette review?';
  const hold = Promise.withResolvers<void>();
  const started = new Set<string>();
  const requests = new Map<string, ModelRequest[]>();
  let selected!: { target: string; dispatch_id: string };
  let sibling!: { target: string; dispatch_id: string };
  let stages = 0;
  const parent: ModelAdapter = {
    async *stream(request) {
      switch (stages++) {
        case 0:
          yield* call('ask_user', {
            questions: [
              {
                question: primaryQuestion,
                options: [
                  { label: 'Vermilion', description: 'Use Vermilion' },
                  { label: palette, description: 'Use Ultramarine' },
                  { label: 'Ochre', description: 'Use Ochre' },
                ],
              },
              { question: privateQuestion },
            ],
          });
          break;
        case 1: {
          const answer = questionReply(request, primaryQuestion);
          if (answer === undefined) {
            expect(lastResult(request)).toMatchObject({ status: 'pending' });
            stages--;
            yield finish;
            break;
          }
          expect(answer).toBe(palette);
          expect(questionReply(request, privateQuestion)).toBe(rootOnly);
          yield* call('spawn_agent', {
            task_name: 'Palette',
            message: relevant + answer,
          });
          break;
        }
        case 2:
          selected = lastResult(request);
          expect(selected).toMatchObject({ accepted: true, state: 'running' });
          yield* call('spawn_agent', { task_name: 'Spacing', message: siblingTask });
          break;
        case 3:
          sibling = lastResult(request);
          await until(async () => started.size === 2 || undefined);
          yield* call('ask_user', { questions: [{ question: correctionQuestion }] });
          break;
        case 4: {
          const answer = questionReply(request, correctionQuestion);
          if (answer === undefined) {
            expect(lastResult(request)).toMatchObject({ status: 'pending' });
            stages--;
            yield finish;
            break;
          }
          expect(answer).toBe(custom);
          yield* call('follow_up_agent', {
            target: selected.target,
            message: clarify + answer,
          });
          break;
        }
        case 5:
          expect(lastResult(request)).toMatchObject({
            accepted: true,
            mode: 'steer',
            state: 'running',
            dispatch_id: selected.dispatch_id,
          });
          yield { type: 'text_delta', text: 'The selected palette review has the correction.' };
          yield finish;
          break;
        default:
          yield finish;
      }
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      expect(request.tools.map(({ id }) => id)).not.toContain('ask_user');
      const assignment = request.messages.find(
        ({ role, content }) =>
          role === 'user' && (content === relevant + palette || content === siblingTask),
      )?.content;
      expect(assignment).toBeDefined();
      const seen = requests.get(assignment!) ?? [];
      seen.push(structuredClone(request));
      requests.set(assignment!, seen);
      const messages = JSON.stringify(request.messages);
      for (const excluded of [rootTask, rootOnly, primaryQuestion, privateQuestion, 'q1-o2'])
        expect(messages).not.toContain(excluded);
      if (seen.length === 1) {
        expect(messages).not.toContain(custom);
        yield* call('fixture.hold', { assignment });
        return;
      }
      const resultIndex = request.messages.findIndex(({ role }) => role === 'tool');
      expect(resultIndex).toBeGreaterThan(-1);
      if (assignment === relevant + palette) {
        const copied = request.messages.findIndex(({ content }) => content.includes(custom.trim()));
        expect(copied).toBeGreaterThan(resultIndex);
      } else {
        expect(messages).not.toContain(custom);
        expect(messages).not.toContain(palette);
      }
      yield { type: 'text_delta', text: 'Finished the assigned review.' };
      yield finish;
    },
  };
  const task = createTaskExtension({
    roles: [{ id: 'worker', configurationId: 'worker', description: 'Inspect one area' }],
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 2,
    extensions: [
      task,
      createAskUserExtension(),
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.hold',
            version: '1',
            description: 'Finish the held current stage.',
            inputSchema: {
              type: 'object',
              properties: { assignment: { type: 'string' } },
              required: ['assignment'],
            },
            async execute(input) {
              started.add((input as { assignment: string }).assignment);
              await hold.promise;
              return { outcome: 'succeeded', content: 'Held stage complete.' };
            },
          },
        ],
      },
    ],
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'fixture' };
      },
    },
    childConfigurations: [
      {
        id: 'worker',
        version: '1',
        model: child,
        modelId: 'worker',
        toolIds: ['fixture.hold'],
        snapshot: {},
      },
    ],
  });
  const nextQuestion = () =>
    until(async () =>
      (await store.listInteractions({ ...identity, state: 'pending' })).interactions.find(
        (value) => value.definitionId === 'ask_user',
      ),
    );
  const answer = (card: Awaited<ReturnType<typeof nextQuestion>>, answers: Json) =>
    runtime.answerInteraction({
      ...identity,
      commandId: `human-${card.id}`,
      presentationSessionId: card.presentationSessionId,
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'question', answers },
    });
  try {
    await runtime.createWorkspace({
      expectedStoreId: identity.expectedStoreId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(directory).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'handoff',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: rootTask },
    });
    const beforeSpawn = await nextQuestion();
    expect(beforeSpawn.sessionId).toBe('root');
    expect(beforeSpawn.presentationSessionId).toBe('root');
    expect((await store.listExecutions('root')).some((row) => row.childSessionId)).toBe(false);
    const cards = (await store.listInteractions({ ...identity, state: 'pending' })).interactions;
    expect(cards).toHaveLength(2);
    const first = cards.find((card) => JSON.stringify(card.request).includes(primaryQuestion))!;
    const second = cards.find((card) => JSON.stringify(card.request).includes(privateQuestion))!;
    expect(first.id).not.toBe(second.id);
    expect(second.executionId).toBe(first.executionId);
    await answer(second, { q2: { text: rootOnly } });
    expect((await nextQuestion()).id).toBe(first.id);
    await answer(first, { q1: 'q1-o2' });
    const underway = await nextQuestion();
    expect(underway.id).not.toBe(beforeSpawn.id);
    expect(underway.sessionId).toBe('root');
    expect(underway.presentationSessionId).toBe('root');
    const carrier = (await store.getExecution(selected.dispatch_id))!;
    const otherCarrier = (await store.getExecution(sibling.dispatch_id))!;
    expect(carrier.childSessionId).not.toBe(otherCarrier.childSessionId);
    const current = (await store.getView(carrier.childSessionId!)).runs[0]!;
    const otherCurrent = (await store.getView(otherCarrier.childSessionId!)).runs[0]!;
    expect(current.isActive).toBe(true);
    expect(otherCurrent.isActive).toBe(true);
    await answer(underway, { q1: { text: custom } });
    const followUp = await until(async () =>
      (await store.listExecutions('root')).find(
        (row) => row.definitionId === 'task.follow_up' && row.status === 'succeeded',
      ),
    );
    const pending = await store.listPendingInputs({
      ...identity,
      sessionId: carrier.childSessionId!,
      kind: 'input.steer',
      targetRunId: current.id,
    });
    expect(pending.commands).toHaveLength(1);
    const steering = pending.commands[0]!.request as { content: string };
    expect(steering).toMatchObject({ kind: 'input.steer', targetRunId: current.id });
    expect(JSON.parse(steering.content)).toEqual({
      kind: 'agent_message',
      content: clarify + custom,
      sourceSessionId: 'root',
      sourceExecutionId: followUp.id,
      carrierExecutionId: carrier.id,
    });
    expect(
      (
        await store.listPendingInputs({
          ...identity,
          sessionId: otherCarrier.childSessionId!,
          kind: 'input.steer',
          targetRunId: otherCurrent.id,
        })
      ).commands,
    ).toHaveLength(0);
    expect(JSON.stringify([...requests.values()])).not.toContain(custom);
    hold.resolve();
    await runtime.waitForCommand('work', { timeoutMs: 5500 });
    await until(async () =>
      (await store.getExecution(carrier.id))?.status === 'succeeded' &&
      (await store.getExecution(otherCarrier.id))?.status === 'succeeded'
        ? true
        : undefined,
    );
    expect((await store.getView(carrier.childSessionId!)).runs.map(({ id }) => id)).toEqual([
      current.id,
    ]);
    expect((await store.getView(otherCarrier.childSessionId!)).runs.map(({ id }) => id)).toEqual([
      otherCurrent.id,
    ]);
    expect((await store.getCommand(pending.commands[0]!.id))?.status).toBe('applied');
    expect(requests.get(relevant + palette)).toHaveLength(2);
    expect(requests.get(siblingTask)).toHaveLength(2);
  } finally {
    hold.resolve();
    await runtime.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);
