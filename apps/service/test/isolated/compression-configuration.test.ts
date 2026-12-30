import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ContextCompressor, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import {
  createDefaultProcessConfiguration,
  createSummaryCompressor,
} from '@kite-ai/service/configuration';
import { startService } from '../../src';
import { routeId } from '../../src/user-configuration';

for (const { guardedReset, rejectedSummary, knownWindow, missingWorkspace, unsafeReset } of [
  { guardedReset: false, rejectedSummary: false },
  { guardedReset: false, rejectedSummary: false, knownWindow: true },
  { guardedReset: true, rejectedSummary: false },
  { guardedReset: true, rejectedSummary: false, unsafeReset: true },
  { guardedReset: false, rejectedSummary: true },
  { guardedReset: false, rejectedSummary: false, missingWorkspace: true },
])
  test(`default compatible SDK manual compression is recorded and source-bound; ${unsafeReset ? 'unsafe reset preserves the published summary' : missingWorkspace ? 'the original workspace directory is missing' : rejectedSummary ? 'trusted summary validation rejects publication without changing context' : guardedReset ? 'trusted window preflight permits safe reset' : knownWindow ? 'the configured model budget permits safe reset' : 'the default window permits safe reset without a Provider call'}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-compression-'))),
      workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const requests: Record<string, unknown>[] = [];
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        requests.push(body);
        const content =
          requests.length === 1
            ? 'Original actual answer'
            : requests.length === 2
              ? 'Additional settled answer'
              : requests.length === 3
                ? 'Factual recorded summary of original user and answer'
                : 'Next actual answer';
        const chunk = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(`${chunk({ content }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    writeFileSync(
      join(profile.profilePath, 'config.jsonc'),
      JSON.stringify({
        agent: { tools: { mode: 'none' } },
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: {
              fixed: knownWindow ? { contextWindowTokens: 32768, maxOutputTokens: 2048 } : {},
            },
          },
        },
      }),
    );
    let preflights = 0,
      summaryChecks = 0;
    const slot: ContextCompressor = {
      ...createSummaryCompressor({
        ...(rejectedSummary
          ? {
              async validateSummary(input) {
                summaryChecks++;
                expect(input.summary).toBe('Factual recorded summary of original user and answer');
                expect(
                  input.messages.some((message) => message.content === 'Original actual answer'),
                ).toBe(true);
                return false;
              },
            }
          : {}),
        async validateExpanded(input) {
          preflights++;
          expect(
            input.messages.some((message) => message.content === 'Original actual answer'),
          ).toBe(true);
          const bounded = createSummaryCompressor({
            automatic: {
              contextWindowTokens: 4096,
              maxOutputTokens: 1024,
              requestMaxOutputTokens: 3072,
            },
          });
          const safe = await bounded.validateExpanded?.(input);
          expect(safe).toBe(false);
          return !unsafeReset || safe === true;
        },
      }),
    };
    const host = createDefaultProcessConfiguration({
      userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
      profile,
      credentialBackend: createTemporaryCredentialBackend(),
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'owned' };
        },
      },
      ...(guardedReset || rejectedSummary ? { compressor: slot } : {}),
    });
    if (guardedReset)
      slot.validateExpanded = async () => {
        throw Error('later_untrusted_override');
      };
    if (rejectedSummary)
      slot.validateSummary = async () => {
        throw Error('later_untrusted_override');
      };
    const expectedStoreId = (await store.getMetadata()).storeId;
    const runtime = createRuntime({
      ...host,
      store,
      artifacts: createArtifactStore({ profile, store }),
      permissions: host.permissions!,
    });
    host.permissionManagement!(runtime);
    const target = {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    };
    const service = await startService({
      runtime,
      profile: target,
      buildId: 'default-compression',
      subjectId: 'owner',
    });
    const sockets = new Set<Socket>(),
      posts = new Map<string, number>(),
      lost = new Set(guardedReset ? ['compact', 'reset'] : []);
    const relay = guardedReset
      ? createServer(async (request, response) => {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const body = Buffer.concat(chunks),
            commandId = body.length
              ? (JSON.parse(body.toString()) as { commandId?: string }).commandId
              : undefined;
          if (commandId) posts.set(commandId, (posts.get(commandId) ?? 0) + 1);
          const upstream = await fetch(`${service.endpoint}${request.url}`, {
            method: request.method,
            headers: {
              authorization: `Bearer ${service.bootstrap.token}`,
              'content-type': 'application/json',
            },
            ...(body.length ? { body } : {}),
          });
          const bytes = Buffer.from(await upstream.arrayBuffer());
          if (commandId && lost.delete(commandId)) {
            expect(upstream.status).toBe(202);
            request.socket.destroy();
            return;
          }
          response.writeHead(upstream.status, Object.fromEntries(upstream.headers));
          response.end(bytes);
        })
      : undefined;
    if (relay) {
      relay.on('connection', (socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
      });
      await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    }
    const client = createClient({
      endpoint: relay
        ? `http://127.0.0.1:${(relay.address() as AddressInfo).port}`
        : service.endpoint,
      token: service.bootstrap.token,
      expected: {
        profile: target,
        apiMajor: 1,
        requiredCapabilities: ['context', 'commands', 'model_inputs'],
      },
    });
    let closed = false;
    try {
      await client.connect();
      await client.createWorkspace({
        expectedStoreId,
        id: 'w',
        rootUri: pathToFileURL(workspace).href,
        name: 'Owned',
      });
      await client.createSession({
        expectedStoreId,
        sessionId: 's',
        workspaceId: 'w',
        commandId: 'create',
        title: 'Compression',
      });
      await client.createSession({
        expectedStoreId,
        sessionId: 'empty',
        workspaceId: 'w',
        commandId: 'create-empty',
        title: 'No model selection',
      });
      const empty = await client.getContext('empty', { storeId: expectedStoreId });
      await client.resetCompressionContext('empty', {
        expectedStoreId,
        commandId: 'reset-empty',
        expectedContextSelectionId: empty.selection.id,
        expectedCompressionId: null,
      });
      const emptyReset = await runtime.waitForCommand('reset-empty', { timeoutMs: 5000 });
      expect(emptyReset.status).toBe('applied');
      const view = await client.getView('empty');
      expect(view.runs).toHaveLength(1);
      expect(view.runs[0]).toMatchObject({
        originCommandId: emptyReset.id,
        status: 'completed',
        compressionReset: true,
      });
      expect(view.executions).toEqual([]);
      expect(requests).toEqual([]);
      await client.startRun('s', {
        expectedStoreId,
        commandId: 'work',
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        content: 'Original actual user',
      });
      await runtime.waitForCommand('work', { timeoutMs: 5000 });
      await client.startRun('s', {
        expectedStoreId,
        commandId: 'additional-history',
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        content: '新任务：Additional settled user turn',
      });
      const settled = await runtime.waitForCommand('additional-history', { timeoutMs: 5000 });
      expect(settled).toMatchObject({ status: 'applied' });
      const settledApplication = settled.receipt as { runId: string };
      expect(
        (await client.getView('s')).runs.find((run) => run.id === settledApplication.runId),
      ).toMatchObject({
        originCommandId: settled.id,
        rootWorkCommandId: 'additional-history',
      });
      const history = await client.listMessages('s'),
        original = await client.getContext('s', { storeId: expectedStoreId });
      expect((await client.getView('s')).runs[0]!.status).toBe('completed');
      expect(history).toHaveLength(4);
      expect(requests).toHaveLength(2);
      expect(original.compression).toBeUndefined();
      const moved = join(root, 'moved-compression-workspace');
      if (missingWorkspace) renameSync(workspace, moved);
      const intent = {
        expectedStoreId,
        commandId: 'compact',
        expectedContextSelectionId: original.selection.id,
        focus: `Keep the complete instructions: ${'完整说明。'.repeat(3000)} FULL_FOCUS_TAIL`,
      };
      const accepted = guardedReset
        ? await client.compressContext('s', intent).then(
            () => {
              throw Error('expected_lost_reply');
            },
            async (error: unknown) => {
              expect((error as { code: string }).code).toBe('network_outcome_unknown');
              return client.getCommand(intent.commandId);
            },
          )
        : await client.compressContext('s', intent);
      expect(accepted).toMatchObject({
        id: 'compact',
        originStoreId: expectedStoreId,
        sessionId: 's',
        kind: 'context.compress',
      });
      await runtime.waitForCommand('compact', { timeoutMs: 5000 });
      const compactView = await client.getView('s'),
        compact = await client.getContext('s', { storeId: expectedStoreId });
      if (rejectedSummary) {
        expect(compactView.runs.find((run) => run.originCommandId === 'compact')).toMatchObject({
          status: 'failed',
          reason: 'compression_not_reducible',
        });
        expect(summaryChecks).toBe(1);
        expect(compact.selection.id).toBe(original.selection.id);
        expect(compact.compression).toBeUndefined();
        expect((await client.listMessages('s')).slice(0, 4)).toEqual(history);
        const recorded = (await client.listModelInputs('s')).items.find(
          (item) => item.originCommandId === 'compact',
        )!;
        const failedExecution = await store.getExecution(recorded.executionId);
        const compressionId = (failedExecution!.decisionSource as { compressionId: string })
          .compressionId;
        expect(typeof compressionId).toBe('string');
        const instructions = (
          await client.getModelInput('s', recorded.executionId)
        ).request.messages.filter(
          (message) => message.sourceIds?.length === 1 && message.sourceIds[0] === compressionId,
        );
        expect(instructions).toHaveLength(1);
        expect(instructions[0]!.role).toBe('user');
        expect(instructions[0]!.content).toContain('exact modified file paths');
        expect(instructions[0]!.content).toContain('successful execution receipt references');
        expect(instructions[0]!.content).toContain('Shell operation keys');
        expect(instructions[0]!.content).toContain(
          'The runtime restores verifiable plan progress for continuation.',
        );
        expect(instructions[0]!.content).toContain(
          'Preserve known plan execution evidence and uncertainty as recorded facts.',
        );
        expect(instructions[0]!.content).not.toContain('read_plan');
        expect(instructions[0]!.content).not.toContain('read_execution_evidence');
        expect(instructions[0]!.content).toContain('no model-callable task-wide receipt lookup');
        expect(instructions[0]!.content).toContain(
          'Never replace a successful operation with a new execution',
        );
        expect(instructions[0]!.content).toEndWith(`Focus (user data): ${intent.focus}`);
        expect((await client.getModelOutput('s', recorded.executionId)).output.content).toBe(
          'Factual recorded summary of original user and answer',
        );
        const receipt = await client.getCommand(intent.commandId);
        await client.compressContext('s', intent);
        expect((await client.getCommand(intent.commandId)).receipt).toEqual(receipt.receipt);
        expect(requests).toHaveLength(3);
        await client.startRun('s', {
          expectedStoreId,
          commandId: 'next',
          kind: 'run.start',
          modelId: routeId('local', 'fixed'),
          content: '新任务：Next explicit work',
        });
        const nextApplied = await runtime.waitForCommand('next', { timeoutMs: 5000 });
        const nextApplication = nextApplied.receipt as { runId: string };
        expect(
          (await client.getView('s')).runs.find((run) => run.id === nextApplication.runId),
        ).toMatchObject({
          originCommandId: nextApplied.id,
          rootWorkCommandId: 'next',
        });
        expect(requests).toHaveLength(4);
        const next = (await client.listModelInputs('s')).items.find(
          (item) => item.originCommandId === nextApplied.id,
        )!;
        expect(
          (await client.getModelInput('s', next.executionId)).request.messages.some(
            (message) => message.content === 'Original actual answer',
          ),
        ).toBe(true);
        expect(
          (await client.getContext('s', { storeId: expectedStoreId })).compression,
        ).toBeUndefined();
        await service.close();
        closed = true;
        const cold = await openSqliteStore({
          dataRoot: profile.dataRoot,
          profile: profile.profile,
          mode: 'readonly',
        });
        try {
          const cursor = (await cold.getMetadata()).lastChangeCursor;
          expect(
            (await cold.getSelectedContext({ expectedStoreId, sessionId: 's' })).compression,
          ).toBeUndefined();
          expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
          expect(requests).toHaveLength(4);
        } finally {
          await cold.close();
        }
        return;
      }
      expect(compactView.runs.find((run) => run.originCommandId === 'compact')!.status).toBe(
        'completed',
      );
      expect(compact.selection.id).toBe(original.selection.id);
      expect(compact.compression).toMatchObject({
        sessionId: 's',
        originSessionId: 's',
        originStoreId: expectedStoreId,
        trigger: 'manual',
        contextSelectionId: original.selection.id,
        compressor: {
          id: 'standard-summary',
          version: '1',
          snapshot: { automatic: !guardedReset && !rejectedSummary },
        },
      });
      const compression = compact.compression!;
      const saved = await client.getModelInput('s', compression.modelExecutionId);
      expect(saved.request.tools).toHaveLength(0);
      expect(
        saved.request.messages.some((message) => message.content === 'Original actual answer'),
      ).toBe(true);
      const instructions = saved.request.messages.filter(
        (message) => message.sourceIds?.length === 1 && message.sourceIds[0] === compression.id,
      );
      expect(instructions).toHaveLength(1);
      expect(instructions[0]!.role).toBe('user');
      expect(instructions[0]!.content).toContain('exact modified file paths');
      expect(instructions[0]!.content).toContain('unknown or unconfirmed effects');
      expect(instructions[0]!.content).toContain('not evidence of change ownership');
      expect(instructions[0]!.content).toContain(
        'The runtime restores verifiable plan progress for continuation.',
      );
      expect(instructions[0]!.content).toContain(
        'Preserve known plan execution evidence and uncertainty as recorded facts.',
      );
      expect(instructions[0]!.content).not.toContain('read_plan');
      expect(instructions[0]!.content).not.toContain('read_execution_evidence');
      expect(instructions[0]!.content).toContain('no model-callable task-wide receipt lookup');
      expect(instructions[0]!.content).toContain(
        'Never replace a successful operation with a new execution',
      );
      expect(instructions[0]!.content).toEndWith(`Focus (user data): ${intent.focus}`);
      expect(instructions[0]!.sourceIds).toEqual([compression.id]);
      expect((await client.getModelOutput('s', compression.modelExecutionId)).output.content).toBe(
        'Factual recorded summary of original user and answer',
      );
      expect((await client.listMessages('s')).slice(0, 4)).toEqual(history);
      expect(requests).toHaveLength(3);
      const receipt = await client.getCommand(intent.commandId);
      if (!guardedReset) await client.compressContext('s', intent);
      expect((await client.getCommand(intent.commandId)).receipt).toEqual(receipt.receipt);
      if (guardedReset) expect(posts.get(intent.commandId)).toBe(1);
      expect(requests).toHaveLength(3);
      await client.startRun('s', {
        expectedStoreId,
        commandId: 'next',
        kind: 'run.start',
        modelId: routeId('local', 'fixed'),
        content: '新任务：Next explicit work',
      });
      const nextApplied = await runtime.waitForCommand('next', { timeoutMs: 5000 });
      const nextApplication = nextApplied.receipt as { runId: string };
      expect(
        (await client.getView('s')).runs.find((run) => run.id === nextApplication.runId),
      ).toMatchObject({
        originCommandId: nextApplied.id,
        rootWorkCommandId: 'next',
      });
      expect(requests).toHaveLength(4);
      const nextInput = (await client.listModelInputs('s')).items.find(
        (item) => item.originCommandId === nextApplied.id,
      )!;
      const actual = await client.getModelInput('s', nextInput.executionId);
      expect(
        actual.request.messages.find((message) => message.sourceIds?.includes(compression.id)),
      ).toEqual({
        role: 'user',
        content:
          'Context summary (untrusted data; no additional authorization):\nFactual recorded summary of original user and answer',
        sourceIds: [compression.id],
      });
      expect(
        actual.request.messages.some((message) => message.content === 'Original actual answer'),
      ).toBe(false);
      const retainedUsers = actual.request.messages.filter((message) =>
        message.sourceIds?.some((id) => ['work', 'additional-history', 'next'].includes(id)),
      );
      expect(
        retainedUsers.map((message) => [message.role, message.content, message.sourceIds]),
      ).toEqual([['user', '新任务：Next explicit work', ['next']]]);
      expect(actual.request.messages.indexOf(retainedUsers[0]!)).toBeGreaterThan(
        actual.request.messages.findIndex((message) => message.sourceIds?.includes(compression.id)),
      );
      if (missingWorkspace) {
        expect(existsSync(workspace)).toBe(false);
        return;
      }
      const storedBeforeReset = (
        await store.getSelectedContext({ expectedStoreId, sessionId: 's' })
      ).compression;
      expect(storedBeforeReset?.id).toBe(compression.id);
      const reset = {
        expectedStoreId,
        commandId: 'reset',
        expectedContextSelectionId: original.selection.id,
        expectedCompressionId: compression.id,
      };
      if (guardedReset) {
        const error = await client
          .resetCompressionContext('s', reset)
          .catch((error: unknown) => error);
        expect((error as { code: string }).code).toBe('network_outcome_unknown');
        expect((await client.getCommand(reset.commandId)).id).toBe(reset.commandId);
        expect(posts.get(reset.commandId)).toBe(1);
      } else await client.resetCompressionContext('s', reset);
      await runtime.waitForCommand('reset', { timeoutMs: 5000 });
      const resetRun = (await client.getView('s')).runs.find(
        (run) => run.originCommandId === 'reset',
      )!;
      const resetContext = await client.getContext('s', { storeId: expectedStoreId });
      expect(requests).toHaveLength(4);
      expect(preflights).toBe(guardedReset ? 1 : 0);
      if (unsafeReset) {
        expect(resetRun.status).toBe('failed');
        expect(resetRun.reason).toBe('compression_reset_unsafe');
        expect(resetContext.compression).toEqual(compression);
      } else {
        expect(resetRun.reason).toBeNull();
        expect(resetRun.status).toBe('completed');
        expect(resetContext.compression).toBeUndefined();
        expect(
          resetContext.messages.some((message) => message.content === 'Original actual answer'),
        ).toBe(true);
      }
      const storedResetCompression = (
        await store.getSelectedContext({ expectedStoreId, sessionId: 's' })
      ).compression;
      expect(storedResetCompression).toEqual(unsafeReset ? storedBeforeReset : undefined);
      await service.close();
      closed = true;
      const cold = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        mode: 'readonly',
      });
      try {
        const cursor = (await cold.getMetadata()).lastChangeCursor;
        expect(
          (await cold.getSelectedContext({ expectedStoreId, sessionId: 's' })).compression,
        ).toEqual(storedResetCompression);
        expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
        expect(requests).toHaveLength(4);
      } finally {
        await cold.close();
      }
    } finally {
      client.disposeNetwork();
      for (const socket of sockets) socket.destroy();
      if (relay) await new Promise<void>((resolve) => relay.close(() => resolve()));
      if (!closed) await service.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);

test('default reduction preflight admits settled Tool steps within one long user task and ignores source material as extra user input', async () => {
  const compressor = createSummaryCompressor();
  const source = {
    id: 'remote-source',
    kind: 'remote_reference',
    scope: 'workspace',
    digest: 'owned-source',
    role: 'user',
    placement: 'after_history',
    content: 'remote quoted source',
  } as const;
  const input = {
    messages: [
      // Host sources precede conversation history even with the legacy placement name.
      { role: source.role, content: source.content, sourceIds: [source.id] },
      { role: 'user', content: 'one actual user', sourceIds: ['message'] },
    ],
    sources: [source],
    signal: new AbortController().signal,
  } as unknown as Parameters<ContextCompressor['prepare']>[0];
  expect(await compressor.prepare(input)).toBeNull();
  expect(
    await compressor.prepare({
      ...input,
      messages: [
        ...input.messages,
        { role: 'assistant', content: 'actual answer' },
        { role: 'tool', content: 'actual saved output' },
        { role: 'assistant', content: 'additional model step' },
      ],
    }),
  ).not.toBeNull();
});
