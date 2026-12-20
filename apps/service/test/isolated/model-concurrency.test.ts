import { expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type AgentRuntime, createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { createSessionTitleExtension } from '@kite-ai/agent/session-title';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { createClient } from '@kite-ai/client';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';

async function until(read: () => boolean | Promise<boolean>, phase: string) {
  const deadline = performance.now() + 8000;
  while (!(await read())) {
    if (performance.now() >= deadline) throw Error(`model_concurrency_deadline:${phase}`);
    await Bun.sleep(5);
  }
}

for (const modelConcurrency of [undefined, 4]) {
  test(`ordinary and title Provider dispatch preserve only an explicit local limit: ${modelConcurrency}`, async () => {
    const root = temporaryDirectory('kite-root-model-concurrency-');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const release = Promise.withResolvers<void>();
    const active = { main: new Set<string>(), title: new Set<string>() };
    const arrivals = { main: [] as string[], title: [] as string[] };
    const sessions = Array.from({ length: 11 }, (_, index) => `root-${index}`);
    const peaks = { main: 0, title: 0 };
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          messages: { role: string; content: string }[];
          model: string;
        };
        const lane = body.messages.some(
          ({ role, content }) =>
            role === 'system' && content.includes('readable conversation title'),
        )
          ? 'title'
          : 'main';
        const label = JSON.stringify(body.messages).match(/dispatch-fixture:(root-\d+)/)?.[1];
        if (!label || !sessions.includes(label)) return new Response(null, { status: 401 });
        arrivals[lane].push(label);
        active[lane].add(label);
        peaks[lane] = Math.max(peaks[lane], active[lane].size);
        try {
          await release.promise;
          const chunk = (delta: unknown, finish: 'stop' | null) =>
            `data: ${JSON.stringify({ id: label, object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
          return new Response(
            `${chunk({ role: 'assistant', content: lane === 'title' ? 'Fixture' : 'fixture result' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          );
        } finally {
          active[lane].delete(label);
        }
      },
    });
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'model-concurrency' });
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const binding = createCompatibleModelBinding({
      baseURL: new URL('/v1', provider.url).href,
      modelId: 'fixture-model',
    });
    const model = createSdkModelAdapter({ models: new Map([['fixture-model', binding]]) });
    let runtime!: AgentRuntime;
    const titles = createSessionTitleExtension({
      runtime: () => runtime,
      resolveModel: async () => ({ model, modelId: 'fixture-model', toolIds: [], snapshot: null }),
    });
    runtime = createRuntime({
      store,
      model,
      modelId: 'fixture-model',
      extensions: [titles.extension],
      sessionInputMetadata: { preserve: (command) => titles.preserveInputFallback(command) },
      ...(modelConcurrency === undefined ? {} : { modelConcurrency }),
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
    });
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    try {
      service = await startService({
        runtime,
        subjectId: 'owner',
        buildId: 'root-model-concurrency-test',
        profile: {
          dataRoot: profile.dataRoot,
          name: profile.profile,
          accessKey: profile.profileAccessKey,
        },
      });
      const client = createClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: {
          profile: service.bootstrap.profile,
          apiMajor: 1,
          requiredCapabilities: ['commands'],
        },
      });
      await client.connect();
      try {
        const storeId = (await store.getMetadata()).storeId;
        await client.createWorkspace({
          expectedStoreId: storeId,
          id: 'w',
          name: 'Model concurrency fixture',
          rootUri: pathToFileURL(workspace).href,
        });
        await Promise.all(
          sessions.map(async (id) => {
            await client.createSession({
              expectedStoreId: storeId,
              commandId: `create-${id}`,
              sessionId: id,
              workspaceId: 'w',
              title: '',
            });
            await client.startRun(id, {
              expectedStoreId: storeId,
              commandId: `start-${id}`,
              kind: 'run.start',
              content: `dispatch-fixture:${id}`,
            });
          }),
        );
        const expected = modelConcurrency ?? sessions.length;
        await until(async () => {
          if (active.main.size < expected || active.title.size < expected) return false;
          // Prove all sessions reached both durable attempts, including those held by explicit slots.
          const attempts = await Promise.all(sessions.map((id) => store.listExecutions(id)));
          return attempts.every(
            (executions) =>
              executions.some(({ kind, runId }) => kind === 'model' && runId !== null) &&
              executions.some(({ kind, runId }) => kind === 'model' && runId === null),
          );
        }, 'held at actual provider');
        for (const lane of ['main', 'title'] as const) {
          expect(active[lane].size).toBe(expected);
          expect(arrivals[lane]).toHaveLength(expected);
          expect(peaks[lane]).toBe(expected);
        }

        release.resolve();
        await until(async () => {
          const views = await Promise.all(sessions.map((id) => client.getView(id)));
          return views.every(
            ({ runs, session }) =>
              session.title === 'Fixture' && runs.some(({ status }) => status === 'completed'),
          );
        }, 'independent root completion and title publication');
        for (const lane of ['main', 'title'] as const) {
          expect([...arrivals[lane]].sort()).toEqual([...sessions].sort());
          expect(peaks[lane]).toBe(expected);
        }
      } finally {
        client.disposeNetwork();
      }
    } finally {
      release.resolve();
      try {
        if (service) await service.close();
        else await runtime.close();
      } finally {
        provider.stop(true);
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 20000);
}
