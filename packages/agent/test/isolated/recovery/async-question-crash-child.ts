import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import { createAskUserExtension } from '../../../src/tools/ask-user';
import { splitAskUser } from '../../fixtures/split-ask-user';

const directory = process.argv[2]!;
const split = process.argv[3] === 'split';
const grouped = split || process.argv[3] === 'grouped';
const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
const store = await openSqliteStore(profile);
const expectedStoreId = (await store.getMetadata()).storeId;
const subjectId = 'owner',
  sessionId = 's';
const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const;
const runtime = createRuntime({
  store,
  artifacts: createArtifactStore({ profile, store }),
  model: createFixedModel([
    [
      {
        type: 'tool_call',
        id: 'original-ask',
        name: 'ask_user',
        arguments: JSON.stringify({
          questions: [
            { question: 'Which final label goes on the report?' },
            ...(grouped ? [{ question: 'Which revision goes on the report?' }] : []),
          ],
        }),
      },
      { ...finish, reason: 'tool_calls' },
    ],
    [{ type: 'text_delta', text: 'Awaiting the final label.' }, finish],
  ]),
  modelId: 'fixture',
  extensions: [split ? splitAskUser(createAskUserExtension()) : createAskUserExtension()],
  permissions: {
    async authorize() {
      return { allowed: true, revision: 'fixture' };
    },
  },
});
await runtime.createWorkspace({
  expectedStoreId,
  id: 'w',
  name: 'Cold async question',
  rootUri: pathToFileURL(directory).href,
});
await runtime.createSession({
  expectedStoreId,
  subjectId,
  sessionId,
  commandId: 'create',
  workspaceId: 'w',
  title: 'Cold async question',
});
await runtime.submitCommand({
  expectedStoreId,
  subjectId,
  sessionId,
  commandId: 'work',
  request: { kind: 'run.start', content: 'Ask for and apply the label.' },
});
const deadline = Date.now() + 8000;
for (;;) {
  const view = await store.getView(sessionId);
  const run = view.runs[0];
  if (run?.status === 'completed') {
    const cards = (await runtime.listInteractions({ expectedStoreId, sessionId, state: 'pending' }))
      .interactions;
    const target = split ? 'q2' : 'q1';
    const card = cards.find(
      (item) =>
        (item.request as { schema: { oneOf: { required: string[] }[] } }).schema.oneOf[0]
          ?.required[0] === target,
    );
    const execution = card && (await store.getExecution(card.executionId));
    if (card?.runId === run.id && execution?.status === 'succeeded') {
      writeFileSync(
        join(directory, 'ready.tmp'),
        JSON.stringify({
          expectedStoreId,
          runId: run.id,
          cardId: card.id,
          cardIds: cards.map((item) => item.id),
          toolId: execution.id,
        }),
      );
      renameSync(join(directory, 'ready.tmp'), join(directory, 'ready.json'));
      break;
    }
  }
  if (Date.now() > deadline)
    throw Error('original async question did not reach normal completion before answer');
  await Bun.sleep(10);
}
await new Promise<never>(() => {});
