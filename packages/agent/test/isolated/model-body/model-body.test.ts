import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent, type ModelRequest } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import type { ArtifactContentStore } from '../../../src/artifact-port';
import { createArtifactStore } from '../../../src/artifacts';
import { artifactPath } from '../../../src/artifacts-files';
import type { UnifiedExecution } from '../../../src/execution/dispatch/core';
import type { AuthorizationRequest } from '../../../src/extensions';
import { bodyReference } from '../../../src/model-body';
import { openSqliteStore } from '../../../src/sqlite';
import type { ArtifactReference } from '../../../src/storage/types';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (name: string): ModelEvent[] => [
  { type: 'tool_call', id: crypto.randomUUID(), name, arguments: '{}' },
  { ...finish, type: 'finish', reason: 'tool_calls' } as ModelEvent,
];
const body = `begin\n${'x'.repeat(17 * 1024 * 1024)}\nend`;
const dispatchBody = 'verified external model body 你好\n'.repeat(4096);
async function setup(
  mode:
    | 'normal'
    | 'corrupt'
    | 'tool-error'
    | 'cancel'
    | 'foreign'
    | 'source'
    | 'ask'
    | 'receipt'
    | 'origin' = 'normal',
  dispatch?: {
    content: string;
    authorize(request: AuthorizationRequest): void;
    corruptRead?(reference: ArtifactReference): boolean;
  },
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-model-body-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  let effects = 0,
    readEntered = false;
  const cacheRequests: { bytes: number; request: unknown }[] = [];
  const bodyReads: { reference: ArtifactReference; bytes?: number }[] = [];
  let releaseRead: () => void = () => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  async function holdRead(reading: Promise<Uint8Array>) {
    const bytes = await reading;
    if (mode === 'cancel') {
      readEntered = true;
      await readGate;
    }
    return bytes;
  }
  const port: ArtifactContentStore = {
    ...artifacts,
    async publish(input) {
      if (input.refId?.startsWith('authorization-check-request-'))
        throw Error('unexpected check archive');
      return artifacts.publish(input);
    },
    read: (input) => holdRead(artifacts.read(input)),
    async readReference(input) {
      const reading = holdRead(artifacts.readReference(input));
      if (!dispatch || !input.reference.id.startsWith('model-body-')) return reading;
      const observed: (typeof bodyReads)[number] = { reference: input.reference };
      bodyReads.push(observed);
      const bytes = await reading;
      observed.bytes = bytes.byteLength;
      if (!dispatch.corruptRead?.(input.reference)) return bytes;
      const corrupted = Uint8Array.from(bytes);
      corrupted[0] = corrupted[0]! ^ 1;
      return corrupted;
    },
  };
  const model = createFixedModel(
    dispatch
      ? [[finish]]
      : mode === 'corrupt' || mode === 'tool-error' || mode === 'foreign'
        ? [
            call('sample.body'),
            [
              {
                type: 'text_delta',
                text: 'The original result could not be verified; no effect was requested.',
              },
              finish,
            ],
          ]
        : mode === 'source' || mode === 'origin'
          ? [call('sample.effect'), [finish]]
          : [call('sample.body'), call('sample.effect'), [finish]],
  );
  const reviewer = createFixedModel([
    [
      {
        type: 'text_delta',
        text:
          mode === 'ask'
            ? '{"decision":"ask_user","reason":"human must decide"}'
            : '{"decision":"approve_once","reason":"exact complete body reviewed"}',
      },
      finish,
    ],
  ]);
  const extensions = [
    {
      id: 'sample',
      version: '1',
      apiMajor: 1 as const,
      tools: [
        {
          id: 'sample.body',
          version: '1',
          description: 'Complete immutable text',
          inputSchema: { type: 'object' },
          async execute(_input: unknown, ctx: import('../../../src/extensions').ToolContext) {
            const ref = await ctx.artifacts!.publish({
              key: 'full',
              content: Buffer.from(body),
              mediaType: 'text/plain',
            });
            if (mode === 'tool-error') throw new Error('fixture failure after publication');
            if (mode === 'corrupt') {
              const full = await store.getArtifactReference({
                expectedStoreId,
                sessionId: 's',
                subjectId: 'owner',
                refId: ref.id,
                scope: ref.scope!,
              });
              const path = artifactPath(fileURLToPath(artifacts.resourceRootUri), full!.hash);
              chmodSync(path, 0o600);
              writeFileSync(path, body.replace('begin', 'WRONG'));
              chmodSync(path, 0o400);
            }
            return {
              outcome: 'succeeded' as const,
              content: 'complete body stored',
              artifactRefs: [ref],
              modelContent: {
                kind: 'artifact' as const,
                reference:
                  mode === 'foreign'
                    ? { ...ref, scope: { kind: 'session' as const, id: 'another-session' } }
                    : ref,
                encoding: 'utf-8' as const,
              },
            };
          },
        },
        {
          id: 'sample.effect',
          version: '1',
          description: 'Count',
          inputSchema: { type: 'object' },
          async execute() {
            effects++;
            return { outcome: 'succeeded' as const, content: 'effect' };
          },
        },
      ],
    },
  ];
  const runtime = createRuntime({
    store: new Proxy(store, {
      get(target, property) {
        if (property === 'resolveAutoAuthorization')
          return async (input: Parameters<typeof store.resolveAutoAuthorization>[0]) => {
            cacheRequests.push({
              bytes: Buffer.byteLength(JSON.stringify(input)),
              request: structuredClone(input.decision.check?.request),
            });
            return store.resolveAutoAuthorization(input);
          };
        if (mode !== 'receipt' || property !== 'finishExecution')
          return Reflect.get(target, property);
        return async (input: Parameters<typeof store.finishExecution>[0]) => {
          if (
            input.status === 'succeeded' &&
            input.result &&
            typeof input.result === 'object' &&
            !Array.isArray(input.result) &&
            input.result.modelInputBodyHash
          )
            return store.finishExecution({
              ...input,
              result: { ...input.result, modelInputBodyHash: '0'.repeat(64) },
            });
          return store.finishExecution(input);
        };
      },
    }),
    artifacts: port,
    model,
    modelId: 'fixed',
    modelConcurrency: 1,
    maxConcurrentSubagents: 1,
    extensions,
    ...(mode === 'source'
      ? {
          sources: {
            async capture() {
              return [
                {
                  id: 'host.large',
                  kind: 'instruction',
                  scope: 'session',
                  digest: 'exact-v1',
                  content: body,
                  role: 'user' as const,
                },
              ];
            },
          },
        }
      : {}),
    permissions: {
      async authorize(request) {
        if (request.kind === 'model') dispatch?.authorize(request);
        return request.kind === 'model' || request.definitionId === 'sample.body'
          ? { allowed: true, revision: 'p1' }
          : mode === 'ask'
            ? {
                allowed: false,
                revision: 'p1',
                approval: { request: { title: 'Confirm exact effect' } },
              }
            : {
                allowed: false,
                revision: 'p1',
                check: {
                  request:
                    mode === 'source' || mode === 'origin'
                      ? { task: 'actual complete source', plan: null }
                      : { task: body, plan: { full: body } },
                },
              };
      },
    },
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 's',
    subjectId: 'owner',
  });
  const start = async () => {
    await runtime.submitCommand({
      expectedStoreId,
      commandId: 'work',
      sessionId: 's',
      subjectId: 'owner',
      request: {
        kind: 'run.start',
        content:
          dispatch?.content ??
          (mode === 'origin'
            ? '\0'.repeat(1024 * 1024)
            : 'read complete body and perform harmless effect'),
      },
    });
  };
  return {
    root,
    profile,
    store,
    artifacts,
    runtime,
    model,
    reviewer,
    extensions,
    expectedStoreId,
    start,
    effects: () => effects,
    cacheRequests,
    bodyReads,
    readEntered: () => readEntered,
    releaseRead,
    async close() {
      releaseRead();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function assertInvalidBodyFeedback(
  f: Awaited<ReturnType<typeof setup>>,
  reason: string,
  explanation: string,
) {
  await f.start();
  await f.runtime.waitForCommand('work');
  expect(f.model.requests).toHaveLength(2);
  expect(f.reviewer.requests).toHaveLength(0);
  expect(f.effects()).toBe(0);
  const executions = await f.store.listExecutions('s');
  const original = executions.find((value) => value.kind === 'tool')!;
  expect(original).toMatchObject({
    definitionId: 'sample.body',
    status: 'outcome_unknown',
    result: {
      outcome: 'outcome_unknown',
      content: reason,
      details: { code: reason, adapterAttempted: true, dispatchCommitted: true },
    },
  });
  const originalCall = (
    executions.find((value) => value.kind === 'model')!.result as { toolCalls: { id: string }[] }
  ).toolCalls[0]!;
  const feedback = f.model.requests[1]!.messages.filter((message) => message.role === 'tool');
  expect(feedback).toHaveLength(1);
  expect(feedback[0]!.toolCallId).toBe(originalCall.id);
  expect(feedback[0]!.content).toBe(
    [
      'Outcome unknown. The operation may have produced effects. Verify the original operation and its actual outcome before any further mutation; do not repeat it or switch tools to reproduce it.',
      explanation,
    ].join('\n'),
  );
  expect(JSON.stringify(f.model.requests[1])).not.toContain(body);
  expect(JSON.stringify(f.model.requests[1])).not.toContain(body.replace('begin', 'WRONG'));
  expect(executions.filter((value) => value.kind === 'tool')).toHaveLength(1);
  await f.start();
  await f.runtime.waitForCommand('work');
  expect(f.model.requests).toHaveLength(2);
  expect(f.effects()).toBe(0);
  expect(await f.store.getExecution(original.id)).toEqual(original);
}

test('17 MiB Tool body reaches only the actual Model through immutable Model intent refs and survives cold reopen', async () => {
  const f = await setup();
  try {
    await f.start();
    await f.runtime.waitForCommand('work');
    expect(f.cacheRequests).toEqual([]);
    expect(f.effects()).toBe(0);
    expect(f.model.requests).toHaveLength(3);
    expect(
      f.model.requests[1]!.messages.find((message) => message.role === 'tool')!.content.endsWith(
        body,
      ),
    ).toBe(true);
    expect(
      f.model.requests[1]!.messages.find((message) => message.role === 'tool')!.content,
    ).toContain('complete body stored');
    expect(f.reviewer.requests).toEqual([]);
    const executions = await f.store.listExecutions('s');
    const actual = executions.find(
      (execution) =>
        execution.kind === 'model' &&
        execution.input &&
        typeof execution.input === 'object' &&
        !Array.isArray(execution.input) &&
        execution.input.body,
    )!;
    expect(actual.status).toBe('succeeded');
    expect(JSON.stringify(actual.input).length).toBeLessThan(4096);
    const descriptor = (
      actual.input as unknown as {
        body: { reference: import('../../../src/storage/types').ArtifactReference };
      }
    ).body.reference;
    expect(BigInt(descriptor.size)).toBeGreaterThan(17n * 1024n * 1024n);
    expect(descriptor.scope).toEqual({ kind: 'session', id: 's' });
    await f.runtime.close();
    const store = await openSqliteStore(f.profile);
    const artifacts = createArtifactStore({ profile: f.profile, store });
    const model = createFixedModel([[finish]]);
    const reopened = createRuntime({
      store,
      artifacts,
      model,
      modelId: 'fixed',
      extensions: f.extensions,
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'p2' };
        },
      },
    });
    try {
      const persisted = JSON.parse(
        Buffer.from(
          await artifacts.read({
            expectedStoreId: f.expectedStoreId,
            sessionId: 's',
            subjectId: 'owner',
            refId: descriptor.id,
            scope: descriptor.scope,
          }),
        ).toString('utf8'),
      );
      expect(
        persisted.messages.some((message: { content: string }) => message.content.endsWith(body)),
      ).toBe(true);
      await reopened.submitCommand({
        expectedStoreId: f.expectedStoreId,
        sessionId: 's',
        commandId: 'cold',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'New task: read precise original history' },
      });
      const command = await reopened.waitForCommand('cold');
      expect(command).toMatchObject({
        status: 'applied',
        request: { kind: 'run.start', content: 'New task: read precise original history' },
      });
      const receipt = command.receipt as { runId: string };
      expect(receipt).not.toHaveProperty('businessCommandId');
      expect(receipt).not.toHaveProperty('humanInputCommandId');
      expect(await store.getCommand(command.id)).toMatchObject({
        status: 'applied',
        request: command.request,
        receipt: { runId: receipt.runId },
      });
      expect(await store.getRun(receipt.runId)).toMatchObject({
        status: 'completed',
        originCommandId: command.id,
        rootWorkCommandId: command.id,
      });
      expect(model.requests).toHaveLength(1);
      expect(await store.getExecution(model.requests[0]!.requestId)).toMatchObject({
        runId: receipt.runId,
        originCommandId: command.id,
        status: 'succeeded',
      });
      expect(
        model.requests[0]!.messages.find(
          (m) => m.content === 'New task: read precise original history',
        )?.sourceIds,
      ).toEqual([command.id]);
      expect(model.requests[0]!.messages.some((message) => message.content.endsWith(body))).toBe(
        true,
      );
      expect(f.effects()).toBe(0);
    } finally {
      await reopened.close();
    }
  } finally {
    await f.close();
  }
}, 30000);

for (const storage of ['inline', 'external'] as const)
  test(`final model authorization has its own ${storage} input`, async () => {
    const content = storage === 'inline' ? 'verified inline model body' : dispatchBody;
    const authorizations: { sealed: boolean; bodyReads: number }[] = [];
    const f = await setup('normal', {
      content,
      authorize(request) {
        const input = request.input as unknown as ModelRequest & { body?: unknown };
        authorizations.push({ sealed: !!input.body, bodyReads: f.bodyReads.length });
        if (authorizations.length === 2)
          Object.assign(input.messages.find((message) => message.role === 'user')!, {
            content: 'fixture policy edit',
          });
      },
    });
    try {
      await f.start();
      await f.runtime.waitForCommand('work');
      expect(authorizations).toEqual(
        storage === 'inline'
          ? [
              { sealed: false, bodyReads: 0 },
              { sealed: false, bodyReads: 0 },
            ]
          : [
              { sealed: true, bodyReads: 1 },
              { sealed: false, bodyReads: 2 },
            ],
      );
      expect(f.model.requests).toHaveLength(1);
      const sent = f.model.requests[0]!;
      expect(sent.messages.find((message) => message.role === 'user')?.content).toBe(content);
      const execution = await f.store.getExecution(sent.requestId);
      expect(execution).toMatchObject({ status: 'succeeded', modelDispatched: true });
      const descriptor = (execution!.input as { body?: unknown }).body;
      const archived = bodyReference(descriptor);
      expect(!!archived).toBe(storage === 'external');
      let persisted = execution!.input as unknown as ModelRequest;
      if (archived) {
        const { reference } = archived;
        const dispatchReads = f.bodyReads.slice(0, authorizations[1]!.bodyReads);
        expect(dispatchReads.map((read) => ({ id: read.reference.id, bytes: read.bytes }))).toEqual(
          [
            { id: reference.id, bytes: Number(reference.size) },
            { id: reference.id, bytes: Number(reference.size) },
          ],
        );
        const bytes = await f.artifacts.readReference({
          expectedStoreId: f.expectedStoreId,
          reference,
        });
        persisted = JSON.parse(Buffer.from(bytes).toString('utf8')) as ModelRequest;
      }
      expect(persisted.messages.find((message) => message.role === 'user')?.content).toBe(content);
    } finally {
      await f.close();
    }
  });

test('model body corrupted while waiting for a model slot fails before final authorization', async () => {
  let corruptRefId: string | undefined;
  const authorizations: string[] = [];
  const f = await setup('normal', {
    content: dispatchBody,
    authorize(request) {
      authorizations.push(request.executionId);
    },
    corruptRead: (reference) => reference.id === corruptRefId,
  });
  const { execution } = f.runtime as unknown as { execution: UnifiedExecution };
  const { resources } = execution.options;
  const acquire = resources.acquire.bind(resources);
  const releaseSlot = await acquire(
    { slot: 'model' },
    { sessionId: 's', workspaceId: 'w' },
    new AbortController().signal,
  );
  const queued = Promise.withResolvers<void>();
  resources.acquire = (request, scope, signal) => {
    const pending = acquire(request, scope, signal);
    if (request?.slot === 'model') queued.resolve();
    return pending;
  };
  try {
    await f.start();
    const completed = f.runtime.waitForCommand('work');
    await Promise.race([
      queued.promise,
      completed.then(() => {
        throw new Error('model never requested its slot');
      }),
    ]);
    expect(authorizations).toHaveLength(1);
    expect(f.bodyReads).toHaveLength(1);
    const { reference, bytes } = f.bodyReads[0]!;
    expect(bytes).toBe(Number(reference.size));
    expect(await f.store.getExecution(authorizations[0]!)).toMatchObject({
      status: 'planned',
      modelDispatched: false,
    });
    corruptRefId = reference.id;
    releaseSlot();
    await completed;
    expect(f.bodyReads).toEqual([
      { reference, bytes },
      { reference, bytes },
    ]);
    expect(authorizations).toHaveLength(1);
    expect(f.model.requests).toHaveLength(0);
    expect(await f.store.getExecution(authorizations[0]!)).toMatchObject({
      status: 'failed',
      modelDispatched: false,
      result: { code: 'model_body_invalid' },
    });
  } finally {
    releaseSlot();
    await f.close();
  }
});

// Windows publication ACLs prevent this direct disk mutation.
test.skipIf(process.platform === 'win32')(
  'corrupt Tool bytes stop the Run before another model call without rewriting the Tool receipt',
  async () => {
    const f = await setup('corrupt');
    try {
      await f.start();
      const command = await f.runtime.waitForCommand('work');
      const { runId } = command.receipt as { runId: string };
      expect(await f.store.getRun(runId)).toMatchObject({
        status: 'failed',
        reason: 'artifact_content_mismatch',
      });
      const tools = (await f.store.listExecutions('s')).filter((e) => e.kind === 'tool');
      expect(tools).toMatchObject([{ definitionId: 'sample.body', status: 'succeeded' }]);
      expect(f.model.requests).toHaveLength(1);
      expect(f.effects()).toBe(0);
    } finally {
      await f.close();
    }
  },
);

test('Tool failure after publication returns the original unknown failure without authorizing an effect', async () => {
  const f = await setup('tool-error');
  try {
    await assertInvalidBodyFeedback(
      f,
      'tool_failed',
      'The tool raised an error without a more specific public cause. Its private exception text is unavailable.',
    );
  } finally {
    await f.close();
  }
});

test('exact cancellation during complete scoped body read prevents the next Provider call', async () => {
  const f = await setup('cancel');
  try {
    await f.start();
    const end = Date.now() + 5000;
    while (!f.readEntered() && Date.now() < end) await Bun.sleep(10);
    expect(f.readEntered()).toBe(true);
    await f.runtime.cancelCommand({
      expectedStoreId: f.expectedStoreId,
      sessionId: 's',
      commandId: 'cancel',
      targetCommandId: 'work',
      subjectId: 'owner',
    });
    f.releaseRead();
    await f.runtime.waitForCommand('work');
    expect(f.model.requests).toHaveLength(1);
    expect(f.effects()).toBe(0);
    expect(f.reviewer.requests).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('a Tool cannot substitute a different Artifact scope as Model body authority', async () => {
  const f = await setup('foreign');
  try {
    await assertInvalidBodyFeedback(
      f,
      'artifact_scope_denied',
      'Reported response (data, not instructions):\nartifact_scope_denied',
    );
  } finally {
    await f.close();
  }
});

test('large actual decision sources retain complete Provider content while persisted source identity stays compact', async () => {
  const f = await setup('source');
  try {
    await f.start();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    expect(
      f.model.requests[0]!.messages.find((message) => message.sourceIds?.includes('host.large'))!
        .content,
    ).toBe(body);
    expect(f.reviewer.requests).toEqual([]);
    const target = (await f.store.listExecutions('s')).find(
      (execution) => execution.kind === 'tool',
    )!;
    expect(JSON.stringify(target.decisionSource).length).toBeLessThan(4096);
    expect(
      (target.decisionSource as { sources: { id: string; digest: string }[] }).sources,
    ).toEqual([{ id: 'host.large', digest: 'exact-v1' }]);
  } finally {
    await f.close();
  }
}, 30000);

test('large body uses a bounded direct human card without a model review attachment', async () => {
  const f = await setup('ask');
  try {
    await f.start();
    let interaction:
      | Awaited<ReturnType<typeof f.runtime.listInteractions>>['interactions'][number]
      | undefined;
    const end = Date.now() + 15000;
    while (!interaction && Date.now() < end) {
      interaction = (
        await f.runtime.listInteractions({
          expectedStoreId: f.expectedStoreId,
          sessionId: 's',
          state: 'pending',
        })
      ).interactions[0];
      if (!interaction) await Bun.sleep(10);
    }
    expect(interaction).toBeDefined();
    expect(f.effects()).toBe(0);
    const request = JSON.stringify(interaction!.request);
    expect(request.length).toBeLessThan(32768);
    expect(request).toContain('Confirm exact effect');
    expect(request).not.toContain('authorization-check-request-');
    expect(request).not.toContain('subjectId');
    expect(request).not.toContain('owner');
    expect(f.reviewer.requests).toEqual([]);
    await f.runtime.answerInteraction({
      expectedStoreId: f.expectedStoreId,
      commandId: 'approve',
      presentationSessionId: 's',
      interactionId: interaction!.id,
      expectedRevision: interaction!.revision,
      subjectId: 'owner',
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(1);
    expect(f.reviewer.requests).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 30000);

test('a mismatched Model body receipt cannot become a succeeded decision or grant an Auto target', async () => {
  const f = await setup('receipt');
  try {
    await f.start();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    expect(f.model.requests).toHaveLength(2);
    expect(f.reviewer.requests).toHaveLength(0);
    const executions = await f.store.listExecutions('s');
    const bodyModel = executions.find(
      (execution) =>
        execution.kind === 'model' &&
        execution.input &&
        typeof execution.input === 'object' &&
        !Array.isArray(execution.input) &&
        execution.input.body,
    )!;
    expect(bodyModel.status).toBe('failed');
    expect((bodyModel.result as { code: string }).code).toBe('model_body_receipt_invalid');
  } finally {
    await f.close();
  }
}, 30000);

test('valid one MiB UTF-8 original task with worst-case JSON escaping remains complete in Auto origin and actual Model context', async () => {
  const f = await setup('origin');
  try {
    await f.start();
    await f.runtime.waitForCommand('work');
    expect(f.effects()).toBe(0);
    const content = '\0'.repeat(1024 * 1024);
    expect(f.reviewer.requests).toEqual([]);
    expect(f.model.requests[0]!.messages.some((message) => message.content === content)).toBe(true);
  } finally {
    await f.close();
  }
}, 30000);
