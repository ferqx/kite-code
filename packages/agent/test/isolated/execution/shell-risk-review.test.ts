import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createFixedModel,
  ModelAttemptError,
  type ModelEvent,
  type ModelRequest,
} from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import type { Extension } from '../../../src/extensions';
import { createPermissionPolicy } from '../../../src/permissions';
import { createShellRiskPreparer } from '../../../src/permissions/shell-risk-facts';
import { openSqliteStore } from '../../../src/sqlite';
import { fixtureReviewBinding, fixtureRiskBehavior } from '../../fixtures/review-behavior';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
async function fixture(
  options: {
    risk?: 'ordinary' | 'high' | 'critical';
    disconnects?: number;
    changeDuringReview?: boolean;
    replaceScriptAt?: 'retry' | 'complete';
    hangReview?: boolean;
    invalid?: boolean;
    changed?: boolean;
    reusable?: boolean;
    hangPreparation?: boolean;
    preparationFails?: boolean;
    delayedEnsure?: boolean;
    reviewBudgetMs?: number;
    calls?: number;
    mode?: 'auto' | 'accept_edits' | 'full';
    shellPolicy?: boolean;
    verifiedUpload?: boolean;
  } = {},
) {
  const root = temporaryDirectory('kite-shell-risk-loop-');
  const profile = { dataRoot: root, profile: 'test' };
  const script = join(root, 'script.sh');
  if (options.replaceScriptAt) writeFileSync(script, '#!/bin/sh\nprintf before\n');
  const replaceScript = () => {
    writeFileSync(`${script}.new`, '#!/bin/sh\nprintf after\n');
    renameSync(`${script}.new`, script);
  };
  const nativeReview = options.replaceScriptAt
    ? createShellRiskPreparer({
        workspaceRoot: root,
        cwd: root,
        env: { PATH: '/bin' },
        rgPath: '/usr/bin/false',
        interpreterPaths: ['/bin/sh'],
        protectedPaths: [],
        binding: { fixture: 'native' },
        sanitizedEnvironment: true,
        classify: async () => ({ plainCommands: [['./script.sh']] }),
        rewritten: async () => false,
      })
    : undefined;
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  if (options.delayedEnsure) {
    const ensure = store.ensureAuthorizationCheck.bind(store);
    store.ensureAuthorizationCheck = async (input) => {
      await Bun.sleep(80);
      return ensure(input);
    };
  }
  let effects = 0,
    contexts = 0,
    preparations = 0,
    revision = 0;
  const requests: ModelRequest[] = [];
  const reviewedExecutions: boolean[] = [];
  let releaseReview!: () => void;
  const reviewGate = new Promise<void>((resolve) => {
    releaseReview = resolve;
  });
  let releasePreparation!: () => void;
  const preparationGate = new Promise<void>((resolve) => {
    releasePreparation = resolve;
  });
  const task = options.verifiedUpload ? '把制作包的 cover.png 上传到 HappyWan' : 'BUSINESS-SECRET';
  const command = options.verifiedUpload ? 'happywan upload --file cover.png' : 'bounded fixture';
  const model = createFixedModel([
    ...Array.from({ length: options.calls ?? 2 }, (_, i): ModelEvent[] => [
      {
        type: 'tool_call',
        id: `call-${i}`,
        name: 'fixture.effect',
        arguments: JSON.stringify({ command }),
      },
      { ...finish, reason: 'tool_calls' },
    ]),
    [{ type: 'text_delta', text: 'Continued using the actual result.' }, finish],
  ]);
  const policy = createPermissionPolicy({
    readPolicy: () => ({
      mode: options.mode ?? 'auto',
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
      revision: 'registered',
      hardAllowed: true,
      safeRead: false,
      effects: ['unknown'],
      ...(request.kind === 'tool'
        ? { autoReview: 'check' as const, reviewBehavior: fixtureReviewBinding(behaviors, request) }
        : {}),
    }),
    readCheckContext: () => {
      contexts++;
      return {
        reviewInput: 'task_authorization',
        task: 'PRIVATE-TASK',
        plan: 'PRIVATE-PLAN',
        rejectionReasons: [],
      };
    },
  });
  const prepareRiskReview = async () => {
    preparations++;
    if (options.hangPreparation) await preparationGate;
    if (options.preparationFails) throw new Error('private preparation body');
    if (nativeReview) {
      const { material, fingerprint, reusable } = await nativeReview.prepare(
        './script.sh',
        { filesystem: 'workspace_write', network: 'none' },
        new AbortController().signal,
      );
      return { material, fingerprint, reusable };
    }
    return {
      material: { command, cwd: root, revision },
      fingerprint: createHash('sha256').update(String(revision)).digest('hex'),
      reusable: options.reusable ?? true,
    };
  };
  const extensions: Extension[] = [
    {
      id: 'fixture',
      version: '1',
      apiMajor: 1,
      tools: [
        {
          id: 'fixture.effect',
          version: '1',
          description: 'Governed fixture',
          inputSchema: { type: 'object' },
          async execute(_input, context) {
            effects++;
            reviewedExecutions.push(context.dispatchAuthorization?.materialReviewed === true);
            if (options.changed) revision++;
            return { outcome: 'succeeded', content: 'Effect confirmed.' };
          },
        },
      ],
    },
  ];
  const fixtureBehavior = fixtureRiskBehavior(extensions[0]!.tools![0]!, 'tool', prepareRiskReview);
  const behaviors = [
    options.shellPolicy
      ? { ...fixtureBehavior, contractRef: 'builtin.shell.risk-and-command' }
      : fixtureBehavior,
  ];
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    permissions: policy,
    authorizationCheck: {
      id: 'risk',
      version: 'fixture-risk',
      modelId: 'reviewer',
      timeoutMs:
        options.reviewBudgetMs ?? (options.hangPreparation || options.delayedEnsure ? 30 : 5000),
      model: {
        async *stream(input, { signal }) {
          requests.push(structuredClone(input));
          if (requests.length <= (options.disconnects ?? 0)) {
            if (options.changeDuringReview) revision++;
            if (options.replaceScriptAt === 'retry') replaceScript();
            throw new ModelAttemptError('connection_failed', 'connection_interrupted');
          }
          if (options.hangReview)
            await Promise.race([
              reviewGate,
              new Promise<void>((resolve) => {
                if (signal.aborted) resolve();
                else signal.addEventListener('abort', () => resolve(), { once: true });
              }),
            ]);
          const user = input.messages.find((message) => message.role === 'user')!.content;
          const payload = JSON.parse(user);
          expect(payload.purpose).toBe('shell_risk');
          expect(payload.operation).toMatchObject({ kind: 'tool', definitionId: 'fixture.effect' });
          expect(payload.material.command).toBe(nativeReview ? './script.sh' : command);
          expect(user).not.toContain('PRIVATE-TASK');
          expect(user).not.toContain('PRIVATE-PLAN');
          if (options.shellPolicy) {
            expect(payload.authorizationContext.availability).toBe('available');
            expect(payload.authorizationContext.taskInputs).toContainEqual(
              expect.objectContaining({ commandId: 'work', source: 'user', content: task }),
            );
          } else {
            expect(user).not.toContain('BUSINESS-SECRET');
            expect(payload.authorizationContext).toBeUndefined();
          }
          expect(payload.decisionContext).toBeUndefined();
          yield {
            type: 'text_delta',
            text: JSON.stringify(
              options.invalid
                ? { decision: 'approve_once', reason: 'Wrong output contract.' }
                : {
                    risk: options.risk ?? 'ordinary',
                    authorization: options.verifiedUpload ? 'high' : 'medium',
                    scopeMatch:
                      options.risk === 'high' && !options.verifiedUpload ? 'uncertain' : 'matched',
                    reason: 'Exact bounded fixture effect.',
                  },
            ),
          };
          if (options.replaceScriptAt === 'complete') replaceScript();
          yield finish;
        },
      },
    },
    extensions,
    toolBehaviors: behaviors,
  });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: pathToFileURL(root).href,
    name: 'fixture',
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 'Risk',
  });
  return {
    runtime,
    store,
    model,
    requests,
    expectedStoreId,
    reviewedExecutions,
    counts: () => ({ effects, contexts, preparations, reviews: requests.length }),
    async run() {
      await runtime.submitCommand({
        expectedStoreId,
        commandId: 'work',
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: task },
      });
      await runtime.waitForCommand('work', { timeoutMs: 10000 });
      return (await store.getView('s')).runs[0]!;
    },
    async close() {
      releasePreparation();
      releaseReview();
      await runtime.close();
      await store.close();
      removeTemporaryDirectory(root);
    },
  };
}

test('Accept Edits retains its original exact call without review', async () => {
  const mode = 'accept_edits';
  const f = await fixture({ risk: 'high', mode, shellPolicy: true, calls: 1 });
  try {
    const work = f.run();
    void work.catch(() => {});
    let card:
      | Awaited<ReturnType<typeof f.runtime.listInteractions>>['interactions'][number]
      | undefined;
    const deadline = Date.now() + 5000;
    while (!card && Date.now() < deadline) {
      card = (
        await f.runtime.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          state: 'pending',
        })
      ).interactions[0];
      if (!card) await Bun.sleep(10);
    }
    expect(card).toBeDefined();
    expect(f.counts().effects).toBe(0);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      commandId: 'answer',
      presentationSessionId: card!.presentationSessionId,
      interactionId: card!.id,
      expectedRevision: card!.revision,
      subjectId: 'owner',
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    expect((await work).status).toBe('completed');
    expect(f.counts()).toMatchObject({ effects: 1, reviews: 0 });
    expect(f.reviewedExecutions).toEqual([false]);
  } finally {
    await f.close();
  }
});

test('Full bypasses the semantic reviewer and fact preparation under the original policy', async () => {
  const f = await fixture({ mode: 'full', calls: 1 });
  try {
    expect((await f.run()).status).toBe('completed');
    expect(f.counts()).toEqual({ effects: 1, contexts: 0, preparations: 0, reviews: 0 });
  } finally {
    await f.close();
  }
});

for (const options of [
  { risk: 'critical' },
  { hangReview: true },
  { invalid: true },
  { changeDuringReview: true },
  { disconnects: 2 },
  { delayedEnsure: true },
  { hangPreparation: true },
  { preparationFails: true },
  { verifiedUpload: true },
  { reusable: false },
] as const)
  test(`Auto requires an independent user decision and never starts the old risk path ${JSON.stringify(options)}`, async () => {
    const f = await fixture({ ...options, mode: 'auto', shellPolicy: true, calls: 1 });
    try {
      const work = f.run();
      void work.catch(() => {});
      let card:
        | Awaited<ReturnType<typeof f.runtime.listInteractions>>['interactions'][number]
        | undefined;
      const deadline = Date.now() + 5000;
      while (!card && Date.now() < deadline) {
        card = (
          await f.runtime.listInteractions({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions[0];
        if (!card) await Bun.sleep(10);
      }
      expect(card).toBeDefined();
      expect(f.counts().effects).toBe(0);
      await f.runtime.answerInteraction({
        expectedStoreId: f.expectedStoreId,
        commandId: 'answer',
        presentationSessionId: card!.presentationSessionId,
        interactionId: card!.id,
        expectedRevision: card!.revision,
        subjectId: 'owner',
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      expect((await work).status).toBe('completed');
      expect(f.counts()).toMatchObject({ effects: 1, reviews: 0, preparations: 0 });
      expect(f.reviewedExecutions).toEqual([false]);
    } finally {
      await f.close();
    }
  });
