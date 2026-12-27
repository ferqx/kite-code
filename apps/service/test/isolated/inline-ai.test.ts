import { expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

test('paired Inline AI validates single and multi-object edits without chat turns or tools', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-inline-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const requests: Array<{ messages: { role: string; content: string }[]; tools?: unknown[] }> = [];
  let responseText: string | undefined;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as (typeof requests)[number];
      requests.push(body);
      const chunk = (delta: unknown, finishReason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'local',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixed',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
          ...(finishReason && requests.length === 2
            ? {
                usage: {
                  prompt_tokens: 2000,
                  completion_tokens: 10,
                  prompt_tokens_details: { cached_tokens: 1024 },
                },
              }
            : {}),
        }) +
        '\n\n';
      const content = JSON.stringify(
        requests.length === 4
          ? [{ id: '7', options: { palette: ['154F46'], grid: true } }]
          : [
              {
                id: requests.length === 3 ? 'outside' : '2',
                text: [requests.length === 1 ? '改后' : '再改'],
              },
            ],
      );
      return new Response(
        chunk({ role: 'assistant', content: responseText ?? content }, null) +
          chunk({}, 'stop') +
          'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  const userConfigurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(userConfigurationPath, '{}');
  const hostConfiguration = {
    models: [
      { id: 'fixed', provider: 'compatible', model: 'fixed', baseURL: provider.url.href + 'v1' },
    ],
  };
  const host = createDefaultProcessConfiguration({
    hostConfiguration: { configuration: hostConfiguration },
    userConfigurationPath,
    profile,
    credentialBackend: createTemporaryCredentialBackend(),
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const runtime = createRuntime({
    ...host,
    store,
    artifacts: createArtifactStore({ profile, store }),
    permissions: host.permissions!,
  });
  const target = {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  };
  const service = await startService({
    runtime,
    profile: target,
    buildId: 'inline',
    desktopPaired: true,
    subjectId: 'owner',
    permissionManagement: host.permissionManagement?.(runtime),
    inlineEditor: host.inlineEditor,
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: { profile: target, apiMajor: 1, requiredCapabilities: ['sessions'] },
  });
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
      title: 'Private',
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
    let before = await runtime.listMessages('s');
    const threadId = crypto.randomUUID();
    const receipts: number[][] = [];
    const call = (text: string, previous: string[]) =>
      client.editInline(
        {
          sessionId: 's',
          expectedStoreId,
          instruction: '改短',
          threadId,
          context: {
            items: [{ id: '2', kind: 'text', text: [text] }],
            previous,
            document: previous.length
              ? {
                  page: 2,
                  pages: 3,
                  palette: ['154F46'],
                  title: { size: 36 },
                  outline: [{ page: 1, title: '试销复盘' }],
                }
              : undefined,
          },
        },
        AbortSignal.timeout(6000),
        (total, cached) => receipts.push([total, cached]),
      );
    expect(await call('原始', []).catch((e: Error) => e.message)).toBe('inline_model_unavailable');
    expect(requests).toHaveLength(0);
    await client.startRun('s', {
      kind: 'run.start',
      commandId: 'select-fixed',
      expectedStoreId,
      modelId: 'fixed',
      content: 'New task: ready',
    });
    await runtime.waitForCommand('select-fixed', { timeoutMs: 5000 });
    expect((await client.getView('s')).runs.at(-1)?.status).toBe('completed');
    before = await runtime.listMessages('s');
    requests.length = 0;
    expect(await call('原始', [])).toEqual([{ id: '2', text: ['改后'] }]);
    expect(await call('改后', ['改短'])).toEqual([{ id: '2', text: ['再改'] }]);
    expect(receipts).toEqual([[2000, 1024]]);
    expect(JSON.stringify(requests)).not.toContain(threadId);
    await expect(call('再改', [])).rejects.toThrow();
    const chart = await client.editInline(
      {
        sessionId: 's',
        expectedStoreId,
        instruction: '让图表更好看一些',
        context: {
          items: [
            {
              id: '7',
              kind: 'bar',
              rows: [
                ['A', '32'],
                ['B', '48'],
              ],
              options: { labels: true },
            },
          ],
          previous: [],
        },
      },
      AbortSignal.timeout(6000),
    );
    expect(chart).toEqual([{ id: '7', options: { palette: ['154F46'], grid: true } }]);
    expect(requests[3]?.messages[0]?.content).toContain('legend');
    expect(requests).toHaveLength(4);
    const items = ['01', '需求洞察', '02', '产品定位', '03', '试销复盘'].map((text, i) => ({
      id: String(i + 2),
      kind: i % 2 ? 'text' : 'ellipse',
      text: [text],
    }));
    const optimize = () =>
      client.editInline(
        {
          sessionId: 's',
          expectedStoreId,
          instruction: '优化一下',
          context: { items, previous: [] },
        },
        AbortSignal.timeout(6000),
      );
    responseText = JSON.stringify({
      changes: items.map((item) => ({
        id: Number(item.id),
        kind: item.kind,
        text: item.text[0],
        format:
          item.kind === 'ellipse'
            ? { fill: '#E9AE60' }
            : { color: '#FFFFFF', bold: true, align: 'left' },
      })),
    });
    const optimized = await optimize();
    if (!Array.isArray(optimized)) throw Error('expected edits');
    expect(optimized).toHaveLength(6);
    expect(optimized[0]).toEqual({ id: '2', format: { fill: 'E9AE60' } });
    expect(optimized[1]).toEqual({ id: '3', format: { color: 'FFFFFF', bold: true, align: 'l' } });
    expect(requests).toHaveLength(5);
    responseText = JSON.stringify({
      items: [
        { id: 2, text: ['01'] },
        { id: 3, style: { align: 'center' } },
      ],
    });
    expect(await optimize()).toEqual([{ id: '3', format: { align: 'ctr' } }]);
    responseText = JSON.stringify({ id: 2, text: '一' });
    expect(await optimize()).toEqual([{ id: '2', text: ['一'] }]);
    for (const invalid of [
      [
        { id: '2', format: { bold: true } },
        { id: 2, format: { italic: true } },
      ],
      [
        { id: '2', format: { bold: true } },
        { id: '9', format: { bold: true } },
      ],
      [{ id: '2', text: ['wrong', 'runs'] }],
      [{ id: '2', format: { color: 'not a color' } }],
      [{ id: '2', format: { bold: true }, unexpected: 'unexpected' }],
      [
        { id: '2', format: { bold: true } },
        { id: 10, text: '01' },
      ],
    ]) {
      responseText = JSON.stringify(invalid);
      await expect(optimize()).rejects.toMatchObject({ code: 'inline_invalid_result' });
    }
    responseText = '[]';
    await expect(optimize()).rejects.toMatchObject({ code: 'inline_no_changes' });
    const discuss = (instruction: string, turns: import('@kite-ai/trajectory').InlineTurn[] = []) =>
      client.editInline(
        {
          sessionId: 's',
          expectedStoreId,
          instruction,
          turns,
          context: { items: instruction === '你好' ? [] : items, previous: [] },
        },
        AbortSignal.timeout(6000),
      );
    responseText = '你好！';
    expect(await discuss('你好')).toEqual({ kind: 'answer', message: '你好！' });
    const suggestion = { kind: 'answer' as const, message: '建议用橙色突出第二个节点。' };
    responseText = JSON.stringify(suggestion);
    expect(await discuss('你觉得怎么样？')).toEqual(suggestion);
    responseText = JSON.stringify({ kind: 'clarify', message: '想突出哪个节点？' });
    expect(await discuss('突出那个')).toEqual({ kind: 'clarify', message: '想突出哪个节点？' });
    responseText = '[{"id":"4","format":{"fill":"E9AE60"}}]';
    expect(
      await discuss('按你的建议改', [{ instruction: '你觉得怎么样？', ...suggestion }]),
    ).toEqual([{ id: '4', format: { fill: 'E9AE60' } }]);
    expect(requests.at(-1)?.messages[0]?.content).toContain(suggestion.message);
    await expect(discuss('你好')).rejects.toMatchObject({ code: 'inline_invalid_result' });
    responseText = JSON.stringify({ ...suggestion, changes: [{ id: '4', text: ['X'] }] });
    await expect(discuss('你觉得怎么样？')).rejects.toMatchObject({
      code: 'inline_invalid_result',
    });
    for (const body of requests) {
      expect(body.messages.map((m) => m.role)).toEqual(['user']);
      expect(body.tools ?? []).toHaveLength(0);
    }
    expect(requests[1]?.messages[0]?.content).toContain('改后');
    expect(requests[0]?.messages[0]?.content).not.toContain('"document":');
    expect(requests[1]?.messages[0]?.content).toContain('试销复盘');
    expect(requests[1]?.messages[0]?.content).toContain('154F46');
    const marker = crypto.randomUUID();
    responseText = JSON.stringify({ kind: 'answer', message: 'reply-' + marker });
    await discuss('prompt-' + marker, [
      { instruction: 'prior-' + marker, kind: 'edit', message: 'summary-' + marker },
    ]);
    expect(requests.at(-1)?.messages[0]?.content).toContain(marker);
    const files = readdirSync(profile.profilePath, { recursive: true, encoding: 'utf8' });
    expect(files).toContain('core.db');
    for (const path of files.filter((path) =>
      /\.(db|sqlite)(-wal|-journal)?$|\.(log|jsonl)$/i.test(path),
    )) {
      const bytes = readFileSync(join(profile.profilePath, path));
      expect(bytes.includes(marker)).toBe(false);
      expect(bytes.includes(Buffer.from(marker, 'utf16le'))).toBe(false);
    }
    expect(await runtime.listMessages('s')).toEqual(before);
  } finally {
    client.disposeNetwork();
    await service.close();
    provider.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
