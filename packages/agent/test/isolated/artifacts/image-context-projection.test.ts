import { expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  type ModelAdapter,
  ModelAttemptError,
  type ModelEvent,
  type ModelRequest,
} from '@kite-ai/ai';
import { createCanvas } from '@napi-rs/canvas';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { createArtifactStore } from '../../../src/artifacts';
import { createViewImagesTool } from '../../../src/files';
import { openSqliteStore } from '../../../src/sqlite';

for (const scenario of [
  'delivered',
  'unconfirmed',
  'follow-up reconnect',
  'silent image reconnect',
  'silent image reconnect exhausted',
] as const)
  test(`image context projection: ${scenario}`, async () => {
    const delivered = scenario === 'delivered';
    const silentReconnect =
      scenario === 'silent image reconnect' || scenario === 'silent image reconnect exhausted';
    let imageAttempts = 0;
    const root = temporaryDirectory('kite-image-projection-');
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const png = await createCanvas(8, 8).encode('png');
    let pngReads = 0,
      first = true,
      compactions = 0,
      resetChecks = 0;
    let followUp = false;
    let followUpAttempts = 0;
    const requests: ModelRequest[] = [];
    const streaming = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const finish: ModelEvent = {
      type: 'finish',
      reason: 'stop',
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 91 },
    };
    const model: ModelAdapter = {
      describeRequest() {
        return {
          adapterId: 'fixed',
          adapterVersion: '1',
          provider: { availability: 'available', family: 'fixture', modelId: 'fixed' },
          settings: { maxRetries: 0, maxSteps: 1, allowSystemInMessages: true },
          transformation: { id: 'fixture', version: '1' },
        };
      },
      async *stream(request) {
        requests.push(request);
        if (first) {
          first = false;
          yield {
            type: 'tool_call',
            id: 'image',
            name: 'view_images',
            arguments: '{"path":"synthetic"}',
          };
          yield { ...finish, reason: 'tool_calls' };
        } else {
          if (!delivered && request.messages.some((m) => m.images?.length)) {
            if (silentReconnect) {
              imageAttempts++;
              if (imageAttempts === 1 || scenario === 'silent image reconnect exhausted')
                throw new ModelAttemptError('connection_failed', 'connection_interrupted', 'safe');
            } else {
              if (!followUp)
                throw new ModelAttemptError('connection_failed', 'connection_interrupted');
              followUpAttempts++;
              if (followUpAttempts === 1)
                throw new ModelAttemptError('provider_unavailable', 'rate_limited', 'safe');
              if (followUpAttempts === 2)
                throw new ModelAttemptError('connection_failed', 'connection_refused', 'safe');
            }
          }
          yield {
            type: 'text_delta',
            text: compactions ? 'Source-labeled summary.' : 'Original visual answer.',
          };
          if (delivered && requests.length === 2) {
            streaming.resolve();
            await release.promise;
          }
          yield finish;
        }
      },
    };
    const runtime = createRuntime({
      store,
      model,
      modelId: 'fixed',
      artifacts: {
        ...artifacts,
        async readReference(input) {
          if (input.reference.mediaType === 'image/png') pngReads++;
          return artifacts.readReference(input);
        },
      },
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'test' };
        },
      },
      extensions: [
        {
          id: 'builtin.files',
          version: '1',
          apiMajor: 1,
          tools: [
            {
              ...createViewImagesTool(async () => {
                throw Error('not used');
              }),
              async execute(_input, ctx) {
                const reference = await ctx.artifacts!.publish({
                  key: 'image',
                  mediaType: 'image/png',
                  content: png,
                });
                return {
                  outcome: 'succeeded',
                  content: 'Original image metadata.',
                  artifactRefs: [reference],
                  modelImages: [reference],
                };
              },
            },
          ],
        },
      ],
      compressor: {
        id: 'fixture',
        version: '1',
        async prepare(input) {
          compactions++;
          expect(input.messages.flatMap((m) => m.images ?? [])).toHaveLength(0);
          if (delivered)
            expect(
              input.messages.some((m) => m.content.includes('Archived image availability')),
            ).toBe(true);
          return {
            instructions: 'Summarize sources without changing their authority.',
            snapshot: {},
          };
        },
        async validateSummary() {
          return true;
        },
        async validateExpanded(input) {
          resetChecks++;
          expect(input.messages.flatMap((m) => m.images ?? [])).toHaveLength(0);
          expect(
            input.messages.some((m) => m.content.includes('Archived image availability')),
          ).toBe(true);
          return true;
        },
      },
    });
    try {
      const base = {
        expectedStoreId: (await store.getMetadata()).storeId,
        sessionId: 's',
        subjectId: 'owner',
      };
      await runtime.createWorkspace({
        expectedStoreId: base.expectedStoreId,
        id: 'w',
        name: 'fixture',
        rootUri: 'file:///fixture',
      });
      await runtime.createSession({
        ...base,
        commandId: 'create',
        workspaceId: 'w',
        title: 'images',
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'work',
        request: { kind: 'run.start', content: 'Inspect the image' },
      });
      const completion = runtime.waitForCommand('work');
      if (delivered) {
        try {
          const reachedStream = await Promise.race([
            streaming.promise.then(() => true),
            completion.then(() => false),
          ]);
          expect(reachedStream).toBe(true);
          const view = await runtime.getView('s');
          const latest = [...view.messages]
            .reverse()
            .find((message) => message.role === 'assistant' && message.status === 'complete');
          expect(view.runs[0]?.status).toBe('running');
          expect(view.messages.some((message) => message.role === 'tool')).toBe(true);
          expect(latest?.sourceIds).toEqual([requests[0]!.requestId]);
          expect(requests[1]?.messages.some((message) => message.images?.length)).toBe(true);
          const reads = pngReads;
          expect(
            await store.getSessionTokenUsage({
              expectedStoreId: base.expectedStoreId,
              sessionId: base.sessionId,
            }),
          ).toMatchObject({ inputTokens: 100, cachedInputTokens: 91 });
          const error = await runtime
            .readContextEstimate({ ...base, executionId: requests[0]!.requestId })
            .then(
              () => null,
              (error) => error,
            );
          expect(error?.code).toBe('context_estimate_unavailable');
          expect(pngReads).toBe(reads);
          expect(requests).toHaveLength(2);
        } finally {
          release.resolve();
        }
      }
      await completion;
      if (silentReconnect) {
        const view = await runtime.getView('s');
        const failed = scenario === 'silent image reconnect exhausted';
        expect(view.runs).toHaveLength(1);
        expect(view.runs[0]).toMatchObject({
          status: failed ? 'failed' : 'completed',
          reason: failed ? 'model_reconnect_exhausted' : null,
        });
        expect(imageAttempts).toBe(2);
        expect(requests).toHaveLength(3);
        expect(requests[1]!.messages).toEqual(requests[2]!.messages);
        expect(requests[1]!.requestId).not.toBe(requests[2]!.requestId);
        expect(requests[1]!.messages.flatMap((message) => message.images ?? [])).toHaveLength(1);
        const previous = await store.getExecution(requests[1]!.requestId);
        const next = await store.getExecution(requests[2]!.requestId);
        expect(previous?.status).toBe('failed');
        expect(previous?.result).toMatchObject({
          modelFailure: { detail: 'connection_interrupted' },
        });
        expect(previous?.result).not.toHaveProperty('imageWindow');
        expect(next?.decisionSource).toMatchObject({
          retry: { previousExecutionId: previous?.id, attempt: 2, maxAttempts: 2 },
          imageWindow: { kind: 'business' },
        });
        expect(next?.status).toBe(failed ? 'failed' : 'succeeded');
        expect(view.messages.filter((message) => message.role === 'tool')).toHaveLength(1);
        return;
      }
      if (scenario === 'follow-up reconnect') {
        const old = await runtime.getView('s');
        expect(old.runs.find((run) => run.originCommandId === 'work')).toMatchObject({
          status: 'failed',
          reason: 'image_delivery_outcome_unknown',
        });
        const start = requests.length;
        followUp = true;
        await runtime.submitCommand({
          ...base,
          commandId: 'greeting',
          request: { kind: 'run.start', content: '你好' },
        });
        await runtime.waitForCommand('greeting', { timeoutMs: 20_000 });
        const view = await runtime.getView('s');
        expect(view.runs.find((run) => run.originCommandId === 'greeting')).toMatchObject({
          status: 'completed',
          reason: null,
        });
        const attempts = requests.slice(start);
        expect(attempts).toHaveLength(3);
        for (const request of attempts) {
          expect(request.messages.some((message) => message.content === '你好')).toBe(true);
          expect(request.messages.flatMap((message) => message.images ?? [])).toHaveLength(1);
          expect(request.messages).toEqual(attempts[0]!.messages);
        }
        const first = await store.getExecution(attempts[0]!.requestId);
        const second = await store.getExecution(attempts[1]!.requestId);
        const third = await store.getExecution(attempts[2]!.requestId);
        expect(first?.result).toMatchObject({ modelFailure: { detail: 'rate_limited' } });
        expect(first?.result).not.toHaveProperty('imageWindow');
        expect(second?.result).not.toHaveProperty('imageWindow');
        expect(second?.decisionSource).toMatchObject({
          retry: { previousExecutionId: first?.id, attempt: 2, maxAttempts: null },
        });
        expect(third?.decisionSource).toMatchObject({
          retry: { previousExecutionId: second?.id, attempt: 3, maxAttempts: null },
        });
        expect(third?.result).toHaveProperty('imageWindow');
        expect(view.messages.filter((message) => message.role === 'tool')).toHaveLength(1);
        return;
      }
      const requestsBefore = requests.length,
        readsBefore = pngReads;
      if (delivered) {
        const projection = await runtime.readContextEstimate({
          ...base,
          executionId: requests.at(-1)!.requestId,
        });
        expect(projection.modelInputExecutionId).toBe(requests.at(-1)!.requestId);
        expect(pngReads).toBe(readsBefore);
        expect(requests.length).toBe(requestsBefore);
      } else {
        // This earlier request did not contain the later image. Do not estimate it as zero pixels.
        const err = await runtime
          .readContextEstimate({ ...base, executionId: requests[0]!.requestId })
          .then(
            () => null,
            (e) => e,
          );
        expect(err?.code).toBe('context_estimate_unavailable');
        expect(requests.length).toBe(requestsBefore);
      }
      const selection = (await runtime.getView('s')).session.contextSelectionId;
      await runtime.compressContext({
        ...base,
        commandId: 'compact',
        expectedContextSelectionId: selection,
      });
      await runtime.waitForCommand('compact');
      const compactRun = (await store.getView('s')).runs.find(
        (r) => r.originCommandId === 'compact',
      );
      expect(compactRun).toMatchObject({ status: 'completed' });
      expect(compactions).toBe(1);
      expect(requests.length).toBe(requestsBefore + 1);
      const summary = requests.at(-1)!;
      expect(summary.tools).toEqual([]);
      expect(summary.messages.flatMap((m) => m.images ?? [])).toHaveLength(0);
      const imageContext = summary.messages.find((m) => m.toolCallId === 'image');
      expect(imageContext?.content).toContain('Archived image availability');
      if (!delivered) expect(imageContext?.content).toContain('Delivery is unconfirmed');

      const context = await store.getSelectedContext({
        expectedStoreId: base.expectedStoreId,
        sessionId: 's',
      });
      expect(context.compression).toBeDefined();
      const summaryExecution = await store.getExecution(context.compression!.modelExecutionId);
      expect(summaryExecution?.decisionSource).toMatchObject({ imageArchiveDirectory: true });
      expect(summaryExecution?.result).not.toHaveProperty('imageWindow');
      await runtime.resetCompressionContext({
        ...base,
        commandId: 'reset',
        expectedContextSelectionId: selection,
        expectedCompressionId: context.compression!.id,
      });
      await runtime.waitForCommand('reset');
      const resetRun = (await store.getView('s')).runs.find((r) => r.originCommandId === 'reset');
      const afterReset = await store.getSelectedContext({
        expectedStoreId: base.expectedStoreId,
        sessionId: 's',
      });
      if (delivered) {
        expect(resetChecks).toBe(1);
        expect(resetRun?.status).toBe('completed');
        expect(afterReset.compression).toBeUndefined();
      } else {
        expect(resetChecks).toBe(0);
        expect(resetRun).toMatchObject({ status: 'failed', reason: 'compression_reset_unsafe' });
        expect(afterReset.compression?.id).toBe(context.compression!.id);
      }
      expect(requests.length).toBe(requestsBefore + 1);
      expect(pngReads).toBe(readsBefore);
    } finally {
      release.resolve();
      await runtime.close();
      removeTemporaryDirectory(root);
    }
  }, 30000);
