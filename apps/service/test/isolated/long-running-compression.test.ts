import { expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { ModelAttemptError } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import { jsonBody } from '../../../../packages/agent/src/model-body';
import type { AgentRuntime as RuntimeCore } from '../../../../packages/agent/src/runtime/core';
import { readSourceRequestJournal } from '../../../../packages/agent/src/source-request-journal';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

for (const { window, thresholdTokens, optimize, cached, reuse } of [
  { window: 160000, thresholdTokens: 54000, optimize: true, reuse: true },
  { window: 160000, thresholdTokens: 54000, optimize: true, cached: 44000 },
  { window: 160000, thresholdTokens: 54000, optimize: true, cached: 0 },
  { window: 70000, thresholdTokens: 23000, optimize: false },
  { window: undefined, thresholdTokens: 32768, optimize: false },
  { window: 160000, thresholdTokens: 54000, optimize: true },
  { window: 262144, thresholdTokens: undefined, optimize: true },
]) {
  test(reuse
    ? 'SDK reuses verified reads inside a later automatic summary without losing unique results'
    : cached !== undefined
      ? `SDK optimizes identical input regardless of the ${cached} cached tokens`
      : thresholdTokens === undefined
        ? 'SDK keeps all repeated reads near 55k when the 256K window uses its default waterline'
        : optimize
          ? 'SDK optimizes repeated reads without a summary and retains the original receipts'
          : `SDK assembly repeatedly compresses one task after an interrupted summary; ${window ? `declared window=${window}` : 'unknown window'}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-default-long-compression-')));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    writeFileSync(
      join(profile.profilePath, 'CLAUDE.md'),
      'PERSONAL_RULE_STAYS' + (window === 70000 ? '雪'.repeat(12000) : ''),
    );
    writeFileSync(join(workspace, 'AGENTS.md'), 'ROOT_RULE_STAYS\n');
    if (reuse) writeFileSync(join(workspace, 'details.txt'), 'ORIGINAL_DETAIL_雪');
    for (let i = 1; i <= 5; i++) {
      const directory = join(workspace, `area-${i}`);
      mkdirSync(directory);
      writeFileSync(join(directory, 'AGENTS.md'), `TARGET_RULE_${i}_END\n`);
      writeFileSync(join(directory, 'input.txt'), `Original tool evidence ${i}\n`.repeat(2900));
    }
    const requests: { messages: { role: string; content: unknown }[]; tools?: unknown[] }[] = [];
    let summaries = 0,
      decisions = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as (typeof requests)[number];
        requests.push(body);
        const summarizing = body.messages.some(
          (message) =>
            typeof message.content === 'string' &&
            message.content.startsWith('Summarize the preceding recorded conversation'),
        );
        if (summarizing) {
          expect(JSON.stringify(body.messages)).not.toContain('TARGET_RULE_');
          expect(JSON.stringify(body.messages)).not.toContain('ROOT_RULE_STAYS');
          expect(JSON.stringify(body.messages)).not.toContain('PERSONAL_RULE_STAYS');
          if (summaries === 0 && !reuse && cached === undefined) {
            renameSync(join(workspace, 'area-1'), join(workspace, 'previous-area'));
            writeFileSync(join(workspace, 'area-1'), 'replaced by ordinary file');
          }
        }
        if (summarizing && ++summaries === 1 && cached === undefined && !reuse)
          return Response.json(
            { error: { message: 'Temporary test-owned summary interruption' } },
            { status: 500 },
          );
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'owned', object: 'chat.completion.chunk', created: 1, model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        let delta: unknown, reason: string;
        if (summarizing) {
          expect(body.tools?.length ?? 0).toBe(0);
          delta = {
            content: `Original task and exact evidence summarized at checkpoint ${summaries}`,
          };
          reason = 'stop';
        } else if (++decisions <= (reuse ? 7 : 5)) {
          const extra = !!reuse && decisions === 1;
          delta = {
            tool_calls: [
              ...(extra
                ? [
                    {
                      index: 0,
                      id: 'detail',
                      type: 'function',
                      function: {
                        name: 'read_file',
                        arguments: JSON.stringify({ path: 'details.txt' }),
                      },
                    },
                  ]
                : []),
              {
                index: extra ? 1 : 0,
                id: `read-${decisions}`,
                type: 'function',
                function: {
                  name: 'read_file',
                  arguments: JSON.stringify({
                    path: `area-${reuse && decisions > 5 ? decisions - 4 : optimize ? 1 : decisions}/input.txt`,
                    limit: 2900,
                  }),
                },
              },
            ],
          };
          reason = 'tool_calls';
        } else if (reuse && decisions === 8) {
          delta = {
            tool_calls: [
              {
                index: 0,
                id: 'write-after-summary',
                type: 'function',
                function: {
                  name: 'write_file',
                  arguments: JSON.stringify({ path: 'progress.txt', content: 'verified' }),
                },
              },
            ],
          };
          reason = 'tool_calls';
        } else {
          delta = { content: 'Original long task completed after repeated compression' };
          reason = 'stop';
        }
        const usage =
          cached !== undefined && !summarizing && decisions === 5
            ? `data: ${JSON.stringify({
                id: 'owned',
                object: 'chat.completion.chunk',
                created: 1,
                model: 'fixed',
                choices: [],
                usage: {
                  prompt_tokens: 45000,
                  completion_tokens: 40,
                  total_tokens: 45040,
                  prompt_tokens_details: { cached_tokens: cached },
                },
              })}\n\n`
            : '';
        return new Response(`${frame(delta, null)}${frame({}, reason)}${usage}data: [DONE]\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    writeFileSync(
      join(profile.profilePath, 'config.jsonc'),
      JSON.stringify({
        agent: {
          ...(thresholdTokens === undefined ? {} : { compression: { thresholdTokens } }),
          tools: {
            mode: 'selected',
            include: reuse ? ['files.read', 'files.write'] : ['files.read'],
          },
        },
        providers: {
          local: {
            type: 'openai-compatible',
            protocol: 'chat-completions',
            baseURL: `${provider.url.href}v1`,
            models: { fixed: window ? { contextWindowTokens: window, maxOutputTokens: 512 } : {} },
          },
        },
      }),
    );
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
      credentialBackend: createTemporaryCredentialBackend(),
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'owned' };
        },
      },
    });
    const expectedStoreId = (await store.getMetadata()).storeId;
    const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
    const runtime = createRuntime({
      ...host,
      workspaceSerialLocks,
      store,
      permissions: host.permissions!,
      artifacts: createArtifactStore({ profile, store }),
    });
    host.permissionManagement!(runtime);
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'w',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        expectedStoreId,
        sessionId: 's',
        workspaceId: 'w',
        commandId: 'create',
        subjectId: 'owner',
        title: 'long task',
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        expectedStoreId,
        subjectId: 'owner',
        sessionId: 's',
        workspaceId: 'w',
        mode: 'full',
        trusted: true,
      });
      await runtime.submitCommand({
        expectedStoreId,
        sessionId: 's',
        commandId: 'work',
        subjectId: 'owner',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'fixed'),
          content:
            'Complete all five evidence reads in this original task' +
            (reuse ? ' using details.txt' : ''),
        },
      });
      expect((await runtime.waitForCommand('work', { timeoutMs: 15000 })).status).toBe('applied');
      const view = await store.getView('s');
      if (view.runs[0]!.status !== 'completed')
        throw Error(
          JSON.stringify({
            status: view.runs[0]!.status,
            reason: view.runs[0]!.reason,
            decisions,
            summaries,
            executions: view.executions.map((execution) => ({
              kind: execution.kind,
              definition: execution.definitionId,
              status: execution.status,
              code: (execution.result as Record<string, unknown> | null)?.code,
            })),
          }),
        );
      expect(view.runs).toHaveLength(1);
      expect(view.runs[0]).toMatchObject({ status: 'completed', reason: null, deadlineAt: null });
      expect(decisions).toBe(reuse ? 9 : 6);
      if (optimize) {
        const facts = (await runtime.getSessionState('s')).messages.filter((m) =>
          m.id.startsWith('optimization-'),
        );
        const tools = requests.map((r) =>
          r.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)),
        );
        if (reuse) {
          const recovered = JSON.stringify(requests.at(-1)!.messages);
          expect(recovered).toContain('Recorded tool receipts through message');
          expect(recovered).toContain('details.txt');
          expect(recovered).not.toContain('ORIGINAL_DETAIL_雪');
          expect(JSON.stringify(requests[7]!.messages)).toContain('ORIGINAL_DETAIL_雪');
          expect(JSON.stringify(requests)).not.toMatch(
            /Successful reads of this version|non-consecutive|successfulReadCalls|verified_history|Historical complete reads/i,
          );
          expect(recovered).toContain('area-1/input.txt');
          expect(facts).toHaveLength(1);
          expect(summaries).toBe(1);
          const summary = tools[7]!.slice(1);
          expect(summary.slice(0, 2)).toEqual(tools[5]!.slice(1, 3));
          expect(summary[0]).toContain('Identical lines');
          expect(summary[2]).toContain('Original tool evidence 1\n'.repeat(2900));
          // The unique result must appear exactly once, either in the summary input or the tail.
          const delivered = [...summary, ...tools.at(-1)!];
          expect(
            delivered.filter((t) => t.includes('Original tool evidence 2\n'.repeat(2900))),
          ).toHaveLength(1);
          expect(summary.join('')).not.toContain('historicalExcerpt');
          expect(tools.at(-1)!.join('')).toContain('Original tool evidence 3');
          const write = view.executions.find((e) => e.definitionId === 'files.write');
          expect(write?.status, JSON.stringify(write?.result)?.slice(0, 300)).toBe('succeeded');
          expect(readFileSync(join(workspace, 'progress.txt'), 'utf8')).toBe('verified');
          expect((await store.listMessages('s')).filter((m) => m.role === 'tool')).toHaveLength(9);
          return;
        }
        if (thresholdTokens === undefined) {
          expect(facts).toHaveLength(0);
          expect(summaries).toBe(0);
          expect(tools).toHaveLength(6);
          for (const [index, batch] of tools.entries()) {
            expect(batch).toHaveLength(index);
            expect(batch).toEqual(tools[5]!.slice(0, index));
            for (const text of batch)
              expect(text).toContain('Original tool evidence 1\n'.repeat(2900));
          }
          return;
        }
        expect(facts).toHaveLength(1);
        const fact = facts[0]!;
        expect(fact).toMatchObject({
          role: 'system',
          compression: { id: fact.id, trigger: 'automatic', status: 'completed' },
        });
        const accounting = fact.compression!.accounting!;
        const optimized = view.executions.find(
          (execution) => `optimization-${execution.id}` === fact.id,
        );
        const source = optimized?.decisionSource as {
          toolHistoryProjectedInputTokens: number;
          toolHistoryOptimization: typeof accounting;
        };
        expect(source.toolHistoryOptimization).toEqual(accounting);
        expect(
          source.toolHistoryProjectedInputTokens - accounting.afterTokens,
        ).toBeGreaterThanOrEqual(16200);
        expect(JSON.stringify(requests)).not.toContain('toolHistoryProjectedInputTokens');
        expect(accounting.beforeTokens - accounting.afterTokens).toBeGreaterThanOrEqual(16200);
        expect(accounting.afterTokens).toBeLessThanOrEqual(40500);
        expect(summaries).toBe(0);
        expect(tools.at(-1)![0]).toContain('Identical lines');
        expect(tools[3]![0]).toContain('Original tool evidence 1');
        // Four reads exceed the old 75% trigger, but still fit the summary waterline.
        expect(tools[4]!.slice(0, 3)).toEqual(tools[3]!);
        expect(tools[5]!.slice(-3).slice(0, 2)).toEqual(tools[4]!.slice(-2));
        const ref = /in retained read execution_id=("[^"]+")/.exec(tools[5]![0]!)![1];
        expect(tools[5]!.slice(-3).some((text) => text.includes(`execution_id: ${ref}`))).toBe(
          true,
        );
        expect(tools[5]![0]!.split('Original content (')[0]).toBe(
          tools[4]![0]!.split('Content (')[0],
        );
        for (const tool of tools.at(-1)!.slice(-3))
          expect(tool).toContain('Original tool evidence 1');
        const receipts = (await store.listMessages('s')).filter((m) => m.role === 'tool');
        expect(receipts).toHaveLength(5);
        expect(receipts.every((m) => m.content.includes('Original tool evidence 1'))).toBe(true);
        expect(
          (await store.getSelectedContext({ expectedStoreId, sessionId: 's' })).compression,
        ).toBeFalsy();
        await runtime.submitCommand({
          expectedStoreId,
          sessionId: 's',
          commandId: 'continue',
          subjectId: 'owner',
          request: {
            kind: 'run.start',
            modelId: routeId('local', 'fixed'),
            content: 'Continue using the previous evidence',
          },
        });
        await runtime.waitForCommand('continue', { timeoutMs: 10000 });
        expect(decisions).toBe(7);
        expect(summaries).toBe(0);
        const followUp = requests.at(-1)!.messages;
        expect(followUp.find((m) => m.role === 'tool')?.content).toBe(tools[5]![0]);
        expect(JSON.stringify(followUp)).toContain('Continue using the previous evidence');
        expect(
          (await runtime.getSessionState('s')).messages.filter((m) =>
            m.id.startsWith('optimization-'),
          ),
        ).toEqual(facts);
        return;
      }
      expect(summaries).toBeGreaterThanOrEqual(3);
      const context = await store.getSelectedContext({ expectedStoreId, sessionId: 's' });
      expect(context.compression).toMatchObject({ trigger: 'automatic', runId: view.runs[0]!.id });
      expect(context.compression!.previousCompressionId).not.toBeNull();
      const normalRequests = requests.filter((request) => request.tools?.length);
      for (let i = 1; i <= 5; i++)
        expect(JSON.stringify(normalRequests[i]!.messages)).toContain(
          `Original tool evidence ${i}`,
        );
      const latest = JSON.stringify(normalRequests.at(-1)!.messages);
      expect(latest).not.toContain('## Task state');
      expect(latest).not.toContain('summarized at checkpoint 1');
      expect(latest).toContain(`summarized at checkpoint ${summaries}`);
      if (window === 70000) expect(latest.split('Truncated by instruction budget')).toHaveLength(2);
      expect(latest.split('ROOT_RULE_STAYS')).toHaveLength(2);
      expect(latest.split('PERSONAL_RULE_STAYS')).toHaveLength(2);
      // Compression must preserve every active directory in this Run, exactly once.
      for (let i = 1; i <= 5; i++)
        expect(latest.split('TARGET_RULE_' + i + '_END')).toHaveLength(2);
      expect(latest).toContain('Original tool evidence 5');
      const failed = view.executions.filter(
        (execution) => execution.kind === 'model' && execution.status === 'failed',
      );
      expect(failed).toHaveLength(1);
      expect(view.executions.filter((execution) => execution.kind === 'tool')).toHaveLength(5);
      const originals = (await store.listMessages('s')).filter(
        (message) => message.role === 'tool',
      );
      expect(originals).toHaveLength(5);
      const models = (await store.listExecutions('s')).filter((e) => e.kind === 'model');
      const checkpoints = await Promise.all(
        models.map(
          async (e) =>
            await (runtime as RuntimeCore).readResumeModelSource(
              e,
              'owner',
              new AbortController().signal,
            ),
        ),
      );
      const checkpoint = checkpoints.filter((c) => c.compressionId).at(-1)!;
      const summary = checkpoint.continuation as Record<
        string,
        import('@kite-ai/agent/extensions').Json
      >;
      const business = checkpoints.at(-1)!.continuation as typeof summary;
      const readWindow = async (head: import('@kite-ai/agent/extensions').Json) => {
        let pages = 0;
        const items = await readSourceRequestJournal(
          head,
          {
            storeId: expectedStoreId,
            sessionId: 's',
            workspaceId: 'w',
            subjectId: 'owner',
            runId: view.runs[0]!.id,
          },
          async (ref) => {
            pages++;
            return jsonBody(await (runtime as RuntimeCore).readBody(ref));
          },
          new AbortController().signal,
        );
        return { pages, paths: [...items.values()].map((r) => (r.input as { path: string }).path) };
      };
      const tail = await readWindow(summary.retainedRequests!);
      expect(tail.paths).not.toContain('area-1/input.txt');
      expect(tail.paths).toContain('area-5/input.txt');
      expect(tail.pages).toBe(1);
      expect(business.sourceRequestJournal).toEqual(summary.retainedRequests);
      expect(await readWindow(business.sourceRequestJournal!)).toEqual(tail);
      expect((await readWindow(summary.sourceRequestJournal!)).paths.length).toBeGreaterThan(
        tail.paths.length,
      );
      const last = requests.length;
      await runtime.submitCommand({
        expectedStoreId,
        sessionId: 's',
        subjectId: 'owner',
        commandId: 'new-task',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'fixed'),
          content: 'Independent task after compression',
        },
      });
      await runtime.waitForCommand('new-task', { timeoutMs: 10000 });
      const fresh = requests.slice(last).filter((req) => req.tools?.length);
      expect(fresh).toHaveLength(1);
      const messages = JSON.stringify(fresh[0]!.messages);
      expect(messages).not.toContain('TARGET_RULE_');
      expect(messages.split('ROOT_RULE_STAYS')).toHaveLength(2);
      expect(messages.split('PERSONAL_RULE_STAYS')).toHaveLength(2);
    } finally {
      await runtime.close();
      await workspaceSerialLocks.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
}

test('public HTTP and generated Client retain the fifth reconnection with no hard limit', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-public-long-retry-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  let attempts = 0;
  const runtime = createRuntime({
    store,
    modelId: 'fixed',
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'owned' };
      },
    },
    model: {
      async *stream() {
        if (++attempts <= 5) throw new ModelAttemptError('provider_unavailable');
        yield { type: 'text_delta', text: 'Recovered original public Run' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    },
  });
  const target = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: target,
    buildId: 'long-retry',
    subjectId: 'owner',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: { profile: target, apiMajor: 1, requiredCapabilities: ['commands', 'sessions'] },
  });
  try {
    await client.connect();
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await client.createSession({
      expectedStoreId,
      sessionId: 's',
      workspaceId: 'w',
      commandId: 'create',
      title: 'retry',
    });
    await client.startRun('s', {
      expectedStoreId,
      commandId: 'work',
      kind: 'run.start',
      modelId: routeId('local', 'fixed'),
      content: 'New task: Continue through temporary failure',
    });
    await runtime.waitForCommand('work', { timeoutMs: 35_000 });
    const view = await client.getView('s');
    expect(view.runs[0]!.status).toBe('completed');
    expect(attempts).toBe(6);
    expect(
      view.executions.find((execution) => execution.modelRetry?.attempt === 6)?.modelRetry,
    ).toMatchObject({ maxAttempts: null, reason: 'provider_unavailable' });
    expect(view.runs).toHaveLength(1);
  } finally {
    client.disposeNetwork();
    await service.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);
