import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import { createAskUserExtension } from '../../../src/tools/ask-user';

test('SIGKILL after normal completion retains the pending card; a late reply starts one new Run without replay', async () => {
  const directory = temporaryDirectory('kite-cold-async-question-');
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL('./async-question-crash-child.ts', import.meta.url)),
      directory,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let runtime: ReturnType<typeof createRuntime> | undefined;
  try {
    const deadline = Date.now() + 8000;
    const readyPath = join(directory, 'ready.json');
    while (!existsSync(readyPath)) {
      if (child.exitCode !== null || Date.now() > deadline) {
        child.kill('SIGKILL');
        await child.exited;
        throw Error(
          `async_question_crash_child_failed: ${await new Response(child.stderr).text()}`,
        );
      }
      await Bun.sleep(5);
    }
    const { expectedStoreId, runId, cardId, toolId } = JSON.parse(readFileSync(readyPath, 'utf8'));
    child.kill('SIGKILL');
    const exit = await child.exited;
    expect(child.signalCode === 'SIGKILL' || exit === 137).toBe(true);

    const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
    store = await openSqliteStore(profile);
    const model = createFixedModel([
      [
        { type: 'text_delta', text: 'Recorded the exact final label.' },
        { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } },
      ],
    ]);
    runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixture',
      extensions: [createAskUserExtension()],
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
    });
    const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    const before = await store.getExecution(toolId);
    expect(before).toMatchObject({
      id: toolId,
      runId,
      status: 'succeeded',
      result: { details: { status: 'pending', interactionId: cardId } },
    });
    const original = (await runtime.listInteractions({ ...base, state: 'pending' }))
      .interactions[0]!;
    expect(original).toMatchObject({ id: cardId, runId, executionId: toolId });
    expect(model.requests).toHaveLength(0);
    expect(await store.getRun(runId)).toMatchObject({ status: 'completed', isActive: false });
    const human = 'Final label: NORTH-42';
    const answer = {
      ...base,
      commandId: 'human-answer',
      presentationSessionId: 's',
      interactionId: cardId,
      expectedRevision: original.revision,
      answer: { kind: 'question' as const, answers: { q1: { text: human } } },
    };
    const receipt = await runtime.answerInteraction(answer);
    expect(await runtime.answerInteraction(answer)).toEqual(receipt);
    const deliveryId = (receipt.receipt as { deliveryCommandId: string }).deliveryCommandId;
    await runtime.waitForCommand(deliveryId, { timeoutMs: 5000 });
    expect(model.requests).toHaveLength(1);
    expect(
      model.requests[0]?.messages.filter((m) => m.role === 'user' && m.content.includes(human)),
    ).toHaveLength(1);
    const answers = (await store.listMessages('s')).filter(
      (m) => m.inputKind === 'interaction.answer',
    );
    expect(answers).toHaveLength(1);
    const view = await store.getView('s');
    expect(view.runs).toHaveLength(2);
    const followUp = view.runs.find((run) => run.originCommandId === deliveryId)!;
    expect(followUp.id).not.toBe(runId);
    expect(view.runs.every(({ status }) => status === 'completed')).toBe(true);
    expect(answers[0]).toMatchObject({ role: 'user', runId: followUp.id });
    expect(view.executions.filter((e) => e.definitionId === 'ask_user')).toHaveLength(1);
    expect((await store.getExecution(toolId))?.result).toEqual(before?.result);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await child.exited;
    }
    await runtime?.close();
    await store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);
