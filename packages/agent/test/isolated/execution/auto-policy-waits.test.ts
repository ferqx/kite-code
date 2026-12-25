import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import { createPermissionPolicy } from '../../../src/permissions';
import { openSqliteStore } from '../../../src/sqlite';

function barrier() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}
async function bounded<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('auto_wait_budget_missing')), 3000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};

async function fixture(phase: 'prepare' | 'queue') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-auto-wait-')));
  const profile = { dataRoot: root, profile: 'test' };
  const store = await openSqliteStore(profile);
  const held = barrier();
  const effect = barrier();
  let preparationReleased = false;
  let preparationCalls = 0;
  let holderStarts = 0;
  let effects = 0;
  let reviews = 0;
  const prepare = store.prepareAuthorizationCheck.bind(store);
  if (phase === 'prepare')
    store.prepareAuthorizationCheck = async (input) => {
      preparationCalls++;
      await held.waiting;
      preparationReleased = true;
      return prepare(input);
    };
  const calls: ModelEvent[] = [
    ...(phase === 'queue'
      ? [
          {
            type: 'tool_call' as const,
            id: 'hold-model-permit',
            name: 'fixture.hold',
            arguments: '{}',
          },
        ]
      : []),
    { type: 'tool_call', id: 'effect', name: 'fixture.effect', arguments: '{}' },
    { ...finish, reason: 'tool_calls' } as ModelEvent,
  ];
  const model = createFixedModel([calls, [finish]]);
  const reviewer: ModelAdapter = {
    async *stream() {
      reviews++;
      yield {
        type: 'text_delta',
        text: JSON.stringify({ decision: 'approve_once', reason: 'Governed local fixture only.' }),
      };
      yield finish;
    },
  };
  const permissions = createPermissionPolicy({
    readPolicy: () => ({
      mode: 'auto',
      workspaceTrust: true,
      revision: 'fixture',
      allowed: [
        { kind: 'model', definitionId: 'fixed', definitionVersion: '1' },
        { kind: 'tool', definitionId: 'fixture.hold', definitionVersion: '1' },
        { kind: 'tool', definitionId: 'fixture.effect', definitionVersion: '1' },
      ],
    }),
    describeCapability: (request) => ({
      kind: request.kind,
      definitionId: request.definitionId,
      definitionVersion: request.definitionVersion,
      revision: 'fixture',
      hardAllowed: true,
      safeRead: request.definitionId === 'fixture.hold',
      effects:
        request.kind === 'model'
          ? []
          : request.definitionId === 'fixture.hold'
            ? ['read']
            : ['workspace_write'],
      ...(request.definitionId === 'fixture.effect'
        ? { autoTimeoutScope: 'governed' as const }
        : {}),
    }),
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    modelConcurrency: 1,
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
            id: 'fixture.hold',
            version: '1',
            description: 'Hold the actual shared Model permit without effects',
            inputSchema: { type: 'object' },
            resources: { slot: 'model' },
            async execute() {
              holderStarts++;
              await held.waiting;
              return { outcome: 'succeeded', content: 'Original permit holder ended.' };
            },
          },
          {
            id: 'fixture.effect',
            version: '1',
            description: 'One trusted governed local counter',
            inputSchema: { type: 'object' },
            async execute() {
              effects++;
              effect.release();
              return { outcome: 'succeeded', content: 'Governed counter updated.' };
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
    name: 'test',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Auto waits',
  });
  return {
    runtime,
    store,
    model,
    effect,
    counts: () => ({ effects, reviews, holderStarts, preparationCalls, preparationReleased }),
    release: held.release,
    async start() {
      await runtime.submitCommand({
        expectedStoreId,
        commandId: 'work',
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'Perform the bounded local fixture operation.' },
      });
    },
    async close() {
      held.release();
      await runtime.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

for (const phase of ['prepare', 'queue'] as const)
  test(`no approval workload or implicit timeout grant during ${phase}`, async () => {
    const f = await fixture(phase);
    try {
      await f.start();
      const expectedStoreId = (await f.store.getMetadata()).storeId;
      if (phase === 'queue') {
        await Bun.sleep(100);
        expect(f.counts().effects).toBe(0);
        f.release();
      }
      const card = await bounded(
        (async () => {
          for (let i = 0; i < 300; i++) {
            const found = (
              await f.runtime.listInteractions({
                expectedStoreId,
                sessionId: 's',
                state: 'pending',
              })
            ).interactions[0];
            if (found) return found;
            await Bun.sleep(8);
          }
          throw Error('missing approval');
        })(),
      );
      await Bun.sleep(100);
      expect(f.counts()).toMatchObject({
        reviews: 0,
        effects: 0,
        preparationCalls: 0,
        holderStarts: phase === 'queue' ? 1 : 0,
      });
      expect(
        (await f.store.listExecutions('s')).some((row) => row.definitionId === 'reviewer'),
      ).toBe(false);
      await f.runtime.answerInteraction({
        expectedStoreId,
        subjectId: 'owner',
        commandId: 'allow',
        presentationSessionId: 's',
        interactionId: card.id,
        expectedRevision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      await bounded(f.effect.waiting);
      await f.runtime.waitForCommand('work');
      expect(f.counts()).toMatchObject({ reviews: 0, effects: 1, preparationCalls: 0 });
    } finally {
      await f.close();
    }
  }, 10000);
