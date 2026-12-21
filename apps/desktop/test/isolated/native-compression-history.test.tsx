import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, type ContextCompressor, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { openSqliteStore, resolveProfile } from '@kite-ai/agent/sqlite';
import { createFixedModel, ModelAttemptError } from '@kite-ai/ai';
import { createClient, type Message } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeCaller } from '../../electron/native-caller';
import { decodeNativeRequest } from '../../electron/native-ipc';
import type { NativeBridge, NativeRequest, NativeSelection } from '../../src/native-bridge';
import { NativeContextView } from '../../src/native-context';
import { desktopTranscript } from '../../src/native-transcript';

async function settle(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() >= deadline) throw Error('native_compression_history_dom_deadline');
    await act(async () => {
      await Bun.sleep(5);
    });
  }
}

test('Native composer compression and original lookup read the terminal Run beyond the actual 200-Run View without replay', async () => {
  const rootPath = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-compression-history-'))),
    selected = { dataRoot: join(rootPath, 'data'), profile: 'new' },
    store = await openSqliteStore(selected),
    storeId = (await store.getMetadata()).storeId,
    profile = {
      dataRoot: realpathSync(selected.dataRoot),
      name: selected.profile,
      accessKey: resolveProfile(selected).profileAccessKey,
    };
  const finish = {
    type: 'finish' as const,
    reason: 'stop' as const,
    usage: { inputTokens: 1, outputTokens: 1 },
  };
  const summary = 'Original complete compression summary',
    model = createFixedModel([
      [{ type: 'text_delta', text: 'Original reply' }, finish],
      [{ type: 'text_delta', text: summary }, finish],
      ...Array.from({ length: 201 }, (_, index) => [
        { type: 'text_delta' as const, text: `Later actual reply ${index}` },
        finish,
      ]),
    ]),
    compressor: ContextCompressor = {
      id: 'fixture.history-compressor',
      version: '1',
      async prepare() {
        return { instructions: 'Summarize original history', snapshot: { fixture: 'history' } };
      },
      async validateSummary(input) {
        return input.summary === summary;
      },
    },
    runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile: selected, store }),
      modelId: 'fixed',
      model,
      compressor,
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
    });
  let service: Awaited<ReturnType<typeof startService>> | undefined,
    client: ReturnType<typeof createClient> | undefined,
    host: NativeCaller | undefined,
    dom: JSDOM | undefined,
    rendered: ReturnType<typeof createRoot> | undefined;
  const originalFetch = globalThis.fetch,
    globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean },
    prior = {
      window: globals.window,
      document: globals.document,
      navigator: globals.navigator,
      IS_REACT_ACT_ENVIRONMENT: globals.IS_REACT_ACT_ENVIRONMENT,
    };
  try {
    service = await startService({
      runtime,
      profile,
      buildId: 'native-compression-history',
      subjectId: 'owner',
    });
    const current = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: { profile, apiMajor: 1, requiredCapabilities: ['context', 'commands'] },
    });
    client = current;
    await current.connect();
    await current.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      name: 'Workspace',
      rootUri: pathToFileURL(rootPath).href,
    });
    await current.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 'session',
      workspaceId: 'workspace',
      title: 'Original history',
    });
    await current.startRun('session', {
      kind: 'run.start',
      expectedStoreId: storeId,
      commandId: 'original',
      content: '新任务：Original user content',
    });
    await runtime.waitForCommand('original', { timeoutMs: 5000 });
    const native = new NativeCaller(current, () => {});
    host = native;
    await native.invoke({ method: 'attach' });
    const generation = native.state().generation;
    await native.invoke({ method: 'select', generation, sessionId: 'session' });
    const viewSelection = native.state().selection!.viewSelection!;
    const submit = {
      method: 'context.compressCurrent',
      generation,
      sessionId: 'session',
      viewSelection,
    };
    await expect(
      native.invoke(decodeNativeRequest({ ...submit, viewSelection: viewSelection - 1 })),
    ).rejects.toThrow('context_view_unavailable');
    await native.invoke({ method: 'permission.refresh', generation });
    await native.invoke(decodeNativeRequest(submit));
    const original = native.state().compressionSubmissions![0]!;
    await runtime.waitForCommand(original.intent.commandId, { timeoutMs: 5000 });
    await native.invoke({
      method: 'lookupCompression',
      generation,
      commandId: original.intent.commandId,
    });
    const context = await current.getContext('session', { storeId }),
      compression = context.compression!;
    expect(compression).toBeDefined();
    const originalCommand = await current.getCommand(original.intent.commandId),
      originalRun = await current.getRun(compression.runId),
      originalModel = await current.getExecution(compression.modelExecutionId);
    expect(originalRun.status).toBe('completed');
    expect(originalRun.originCommandId).toBe(original.intent.commandId);
    for (let index = 0; index < 201; index++) {
      const commandId = `later-${index}`;
      await current.startRun('session', {
        kind: 'run.start',
        expectedStoreId: storeId,
        commandId,
        content: `新任务：Later actual user ${index}`,
      });
      await runtime.waitForCommand(commandId, { timeoutMs: 5000 });
    }
    const boundedView = await current.getView('session');
    expect(boundedView.runs).toHaveLength(201);
    expect(boundedView.runs.some((run) => run.originCommandId === 'original')).toBe(true);
    expect(boundedView.runs.every((run) => run.status === 'completed')).toBe(true);
    expect(boundedView.runs.some((run) => run.id === originalRun.id)).toBe(false);
    expect(await current.getRun(originalRun.id)).toEqual(originalRun);
    const readHistory = async () => {
      const messages: Message[] = [];
      let afterSeq = '0';
      for (;;) {
        const page = await current.listMessages('session', {
          afterSeq,
          upperSeq: boundedView.session.nextSeq,
          limit: 200,
        });
        messages.push(...page);
        if (page.length < 200) return messages;
        afterSeq = page.at(-1)!.seq;
      }
    };
    const beforeHistory = await readHistory(),
      beforeMetadata = await store.getMetadata(),
      beforeRequests = model.requests;
    expect(beforeRequests).toHaveLength(203);
    const wire: { method: string; path: string }[] = [];
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const input = args[0],
          init = args[1],
          url = new URL(input instanceof Request ? input.url : String(input));
        wire.push({
          method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
          path: url.pathname,
        });
        return originalFetch(...args);
      },
      { preconnect: originalFetch.preconnect },
    );
    dom = new JSDOM('<div id="root"></div>', { url: 'https://kite.test/' });
    dom.window.localStorage.setItem('kite.ui.language', 'zh-CN');
    Object.assign(globals, {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    rendered = createRoot(dom.window.document.getElementById('root')!);
    const calls: NativeRequest[] = [],
      lookupErrors: string[] = [];
    let lookups = 0;
    const bridge: NativeBridge = {
      watch: () => () => {},
      async request(input) {
        const request = decodeNativeRequest(input);
        calls.push(request);
        switch (request.method) {
          case 'lookupCompression':
            try {
              return await native.invoke(request);
            } catch (error) {
              lookupErrors.push((error as { code?: string }).code ?? 'lookup_failed');
              throw error;
            } finally {
              lookups++;
            }
          case 'context.close':
            return await native.invoke(request);
          default:
            throw Error('unexpected_history_request');
        }
      },
    };
    const selection: NativeSelection = {
      storeId,
      viewGeneration: 1,
      viewSelection: 1,
      canReadModelOutput: false,
      canReadContext: true,
      session: boundedView.session,
      runs: boundedView.runs,
      executions: boundedView.executions,
      interactions: [],
      interactionsAfterId: null,
    };
    const renderPage = () =>
      act(async () =>
        rendered!.render(
          <NativeContextView
            bridge={bridge}
            generation={generation}
            selection={selection}
            compressionSubmissions={native.state().compressionSubmissions}
            onRefresh={async () => {}}
          />,
        ),
      );
    await renderPage();
    const button = [...dom.window.document.querySelectorAll('button')].find(
      (value) => value.textContent === '查询原压缩命令与执行',
    )!;
    expect(button).toBeDefined();
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    await settle(() => lookups === 1);
    await renderPage();
    expect(lookupErrors).toEqual([]);
    expect(Boolean(dom.window.document.querySelector('[role="alert"]'))).toBe(false);
    expect(dom.window.document.body.textContent).toContain('压缩原轮次：completed');
    const { configuration: _historicalConfiguration, ...originalStatus } = originalRun;
    expect(native.state().compressionSubmissions?.[0]?.run).toEqual(originalStatus);
    expect(calls.filter((call) => call.method === 'lookupCompression')).toEqual([
      { method: 'lookupCompression', generation, commandId: original.intent.commandId },
    ]);
    expect(wire.some((request) => request.path === `/v1/runs/${originalRun.id}`)).toBe(true);
    expect(wire.every((request) => request.method === 'GET')).toBe(true);
    expect(await current.getCommand(original.intent.commandId)).toEqual(originalCommand);
    expect(await current.getRun(originalRun.id)).toEqual(originalRun);
    expect(await current.getExecution(compression.modelExecutionId)).toEqual(originalModel);
    expect(await readHistory()).toEqual(beforeHistory);
    expect(await current.getView('session')).toEqual(boundedView);
    expect(await store.getMetadata()).toEqual(beforeMetadata);
    expect(model.requests).toEqual(beforeRequests);
  } finally {
    globalThis.fetch = originalFetch;
    if (rendered) await act(async () => rendered!.unmount());
    await host?.close();
    dom?.window.close();
    Object.assign(globals, prior);
    client?.disposeNetwork();
    try {
      if (service) await service.close();
      else await runtime.close();
    } finally {
      await store.close();
      rmSync(rootPath, { recursive: true, force: true });
    }
  }
}, 90000);

test('Cold Native history restores the original manual compression refusal before a summary was saved', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-compression-failure-')));
  const selected = { dataRoot: join(root, 'data'), profile: 'new' };
  const sessionId = 'session';
  let requests = 0;
  async function open() {
    const store = await openSqliteStore(selected);
    const { storeId } = await store.getMetadata();
    const profile = {
      dataRoot: realpathSync(selected.dataRoot),
      name: selected.profile,
      accessKey: resolveProfile(selected).profileAccessKey,
    };
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile: selected, store }),
      modelId: 'fixed',
      model: {
        async *stream(request) {
          requests++;
          if (request.messages.some(({ content }) => content === 'Summarize compact-provider')) {
            throw new ModelAttemptError('provider_unavailable');
          }
          yield { type: 'text_delta', text: 'Recorded reply or summary' };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 7, outputTokens: 4 } };
        },
      },
      compressor: {
        id: 'fixture.compressor',
        version: '1',
        async prepare({ command }) {
          if (command.id === 'compact-before-model') throw new AgentError('image_delivery_pending');
          return { instructions: 'Summarize ' + command.id, snapshot: {} };
        },
        async validateSummary({ command }) {
          return command.id !== 'compact-after-output';
        },
      },
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
    });
    const service = await startService({
      runtime,
      profile,
      subjectId: 'owner',
      buildId: 'failure',
    });
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: { profile, apiMajor: 1, requiredCapabilities: ['context', 'commands', 'history'] },
    });
    await client.connect();
    return {
      client,
      runtime,
      storeId,
      async close() {
        client.disposeNetwork();
        await service.close();
        await store.close();
      },
    };
  }
  let current: Awaited<ReturnType<typeof open>> | undefined;
  let caller: NativeCaller | undefined;
  try {
    const original = await open();
    current = original;
    const { client, runtime, storeId } = original;
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'workspace',
      name: 'Workspace',
      rootUri: pathToFileURL(root).href,
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId,
      workspaceId: 'workspace',
      title: 'Cold failure',
    });
    await client.startRun(sessionId, {
      kind: 'run.start',
      expectedStoreId: storeId,
      commandId: 'task',
      content: 'Complete the initial task.',
    });
    await runtime.waitForCommand('task');
    const before = await client.getSessionState(sessionId);
    const commandIds = ['compact-before-model', 'compact-provider', 'compact-after-output'];
    for (const commandId of commandIds) {
      await runtime.compressContext({
        expectedStoreId: storeId,
        sessionId,
        subjectId: 'owner',
        expectedContextSelectionId: before.session.contextSelectionId,
        commandId,
      });
      await runtime.waitForCommand(commandId);
    }
    const saved = await client.getSessionState(sessionId);
    const statuses = saved.messages.map((message) => message.compression?.status);
    expect(statuses).toEqual(['failed', 'failed', 'unpublished']);
    expect(saved.messages.map((message) => message.compression?.reason)).toEqual([
      'image_delivery_pending',
      'model_provider_unavailable',
      'compression_not_reducible',
    ]);
    expect(saved.messages.slice(0, 2).map(({ originCommandId }) => originCommandId)).toEqual(
      commandIds.slice(0, 2),
    );
    const delta = await client.listMessageChanges(sessionId, {
      storeId,
      afterCursor: before.snapshotCursor,
      upperCursor: saved.snapshotCursor,
      limit: 30,
    });
    expect(delta.messages.filter((message) => message.compression).map(({ id }) => id)).toEqual(
      saved.messages.map(({ id }) => id),
    );
    expect((await client.getContext(sessionId, { storeId })).compression).toBeUndefined();
    expect(requests).toBe(3);
    await original.close();
    current = undefined;

    current = await open();
    const restarted = current.client;
    const native = new NativeCaller(restarted, () => {});
    caller = native;
    await native.invoke({ method: 'attach' });
    await native.invoke({ method: 'select', generation: native.state().generation, sessionId });
    const selection = native.state().selection!;
    const rows: Message[] = [];
    let afterSeq: string | undefined;
    for (;;) {
      const page = await restarted.listMessages(sessionId, { afterSeq, limit: 1 });
      if (!page.length) break;
      rows.push(...page);
      afterSeq = page.at(-1)!.seq;
    }
    expect(rows.filter((message) => message.compression).map(({ id }) => id)).toEqual(
      saved.messages.map(({ id }) => id),
    );
    const transcript = (messages: Message[], compressionMessages: readonly Message[] = []) =>
      desktopTranscript({
        messages,
        runs: selection.runs,
        tools: [],
        storeId,
        sessionId,
        compressionMessages,
      }).messages.filter((message) => message.systemKind === 'compaction');
    const cold = transcript(rows);
    const hot = transcript(
      rows.filter((message) => !message.compression),
      selection.compressionMessages,
    );
    expect(hot.map(({ title, presentationKey }) => [title, presentationKey])).toEqual(
      cold.map(({ title, presentationKey }) => [title, presentationKey]),
    );
    expect(cold.map(({ title }) => title)).toEqual([
      '上下文压缩失败 · 会话中仍有未完成交付的图片，请先继续原任务',
      '上下文压缩失败 · 模型服务暂时无法生成摘要',
      '上下文压缩未发布 · 当前上下文可缩减的内容不足',
    ]);
    expect(cold.map(({ presentationKey }) => presentationKey)).toEqual(commandIds);
    const pagedOnly = desktopTranscript({
      messages: rows,
      runs: [],
      tools: [],
      storeId,
      sessionId,
    });
    expect(
      pagedOnly.messages
        .filter(({ systemKind }) => systemKind === 'compaction')
        .map(({ title }) => title),
    ).toEqual(cold.map(({ title }) => title));
    expect(requests).toBe(3);
  } finally {
    await caller?.close();
    await current?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 35000);
