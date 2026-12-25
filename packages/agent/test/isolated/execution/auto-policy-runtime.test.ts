import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import {
  createFixedModel,
  type ModelAdapter,
  type ModelEvent,
  type ModelRequest,
} from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import { createPermissionPolicy } from '../../../src/permissions';
import { openSqliteStore } from '../../../src/sqlite';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (id: string, value = 1): ModelEvent[] => [
  { type: 'tool_call', id, name: 'fixture.effect', arguments: JSON.stringify({ value }) },
  { ...finish, reason: 'tool_calls' },
];
async function fixture(options: {
  slow?: boolean;
  reject?: boolean;
  different?: boolean;
  fallback?: boolean;
  parallel?: boolean;
}) {
  const root = temporaryDirectory('kite-auto-policy-');
  const profile = { dataRoot: root, profile: 'test' };
  const store = await openSqliteStore(profile);
  let effects = 0,
    reviews = 0;
  const reviewInputs: ModelRequest[] = [];
  const model = createFixedModel([
    ...(options.parallel
      ? [
          [
            ...call('first').slice(0, 1),
            ...call('second').slice(0, 1),
            { ...finish, reason: 'tool_calls' } as ModelEvent,
          ],
        ]
      : [call('first'), call('second', options.different ? 2 : 1)]),
    [{ type: 'text_delta', text: 'Explained the actual outcomes.' }, finish],
  ]);
  const reviewer: ModelAdapter = {
    async *stream(input) {
      reviews++;
      reviewInputs.push(structuredClone(input));
      const payload = JSON.parse(
        input.messages.find((message) => message.role === 'user')!.content,
      );
      expect(payload.authorizationContext).toMatchObject({ availability: 'available' });
      expect(payload.authorizationContext.taskInputs).toContainEqual(
        expect.objectContaining({ source: 'user', kind: 'run.start' }),
      );
      expect(payload.decisionContext).toBeUndefined();
      if (options.slow) await new Promise((resolve) => setTimeout(resolve, 150));
      yield {
        type: 'text_delta',
        text: JSON.stringify({
          decision: options.reject ? 'reject' : 'approve_once',
          reason: 'Fixture operation decision.',
        }),
      };
      yield finish;
    },
  };
  const policy = createPermissionPolicy({
    readCheckContext: () => ({
      reviewInput: 'task_authorization',
      task: { availability: 'available' },
      plan: null,
      rejectionReasons: [],
    }),
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'current',
      allowed: [
        { kind: 'model', definitionId: 'fixed', definitionVersion: '1' },
        { kind: 'tool', definitionId: 'fixture.effect', definitionVersion: '1' },
      ],
    }),
    describeCapability: (request) => ({
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      revision: 'effect-1',
      hardAllowed: true,
      safeRead: false,
      effects: request.kind === 'model' ? [] : ['workspace_write'],
      ...(options.fallback !== false ? { autoTimeoutScope: 'governed' as const } : {}),
    }),
  });
  const permissions = policy;
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    permissions,
    authorizationCheck: {
      id: 'checker',
      version: '1',
      modelId: 'reviewer',
      model: reviewer,
      timeoutMs: 40,
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.effect',
            version: '1',
            description: 'One governed fixture effect',
            inputSchema: { type: 'object' },
            async execute() {
              effects++;
              return { outcome: 'succeeded', content: 'Effect confirmed.' };
            },
          },
        ],
      },
    ],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'test',
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Auto policy',
  });
  return {
    runtime,
    store,
    model,
    reviewInputs,
    counts: () => ({ effects, reviews }),
    async run() {
      await runtime.submitCommand({
        expectedStoreId,
        commandId: 'work',
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'Perform these governed operations.' },
      });
      await runtime.waitForCommand('work');
      return (await store.getView('s')).runs[0]!;
    },
    async close() {
      await runtime.close();
      await store.close();
      removeTemporaryDirectory(root);
    },
  };
}

for (const options of [
  {},
  { slow: true },
  { different: true },
  { parallel: true },
  { fallback: false },
  { reject: true },
])
  test(`Auto waits for distinct user decisions despite stale reviewer settings ${JSON.stringify(options)}`, async () => {
    const f = await fixture(options);
    try {
      const work = f.run();
      void work.catch(() => {});
      const expectedStoreId = (await f.store.getMetadata()).storeId;
      for (let i = 0; i < 2; i++) {
        let card:
          | Awaited<ReturnType<typeof f.runtime.listInteractions>>['interactions'][number]
          | undefined;
        const deadline = Date.now() + 3000;
        while (!card && Date.now() < deadline) {
          card = (
            await f.runtime.listInteractions({ expectedStoreId, sessionId: 's', state: 'pending' })
          ).interactions[0];
          if (!card) await Bun.sleep(5);
        }
        expect(card).toBeDefined();
        if (!options.parallel) expect(f.counts().effects).toBe(i);
        await Bun.sleep(70);
        expect(f.counts().reviews).toBe(0);
        expect(
          (
            await f.runtime.listInteractions({ expectedStoreId, sessionId: 's', state: 'pending' })
          ).interactions.some((item) => item.id === card!.id),
        ).toBe(true);
        expect(JSON.stringify(card!.request)).not.toContain('approval_after_check_timeout');
        await f.runtime.answerInteraction({
          expectedStoreId,
          commandId: `answer-${i}`,
          presentationSessionId: 's',
          interactionId: card!.id,
          expectedRevision: card!.revision,
          subjectId: 'owner',
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
      expect((await work).status).toBe('completed');
      expect(f.counts()).toEqual({ effects: 2, reviews: 0 });
    } finally {
      await f.close();
    }
  });
