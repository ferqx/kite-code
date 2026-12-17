import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { AgentClient, Execution, Message, Run } from '@kite-ai/client';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { NativeToolMessages } from '../../electron/tool-messages';
import { desktopToolMessage, desktopToolPresentation } from '../../src/native-tool-messages';
import { fixture, webBatchFixture, webBatchRun } from './fixture';

export function registerFilesTests() {
  test('current and saved workspace write versions retain their known Native presentation', () => {
    for (const definitionVersion of ['2', '3'])
      expect(
        desktopToolPresentation({ definitionId: 'files.write', definitionVersion }),
      ).toMatchObject({ toolName: 'write_file', title: '写入' });
    expect(
      desktopToolPresentation({ definitionId: 'files.write', definitionVersion: 'future' }),
    ).toMatchObject({ title: '写入', toolName: undefined });
  });

  test('retired tools retain only their original ID without specialized presentation', () => {
    for (const [definitionId, versions] of [
      ['files.read_path', ['1', '2']],
      ['files.write_path', ['1']],
      ['files.edit_path', ['1']],
      ['files.list', ['1']],
      ['files.glob', ['2', '3']],
      ['files.search', ['2', '3', '4', '5']],
      ['activate_skill', ['1']],
      ['read_skill_reference', ['1']],
      ['complete_skill', ['1']],
      ['verify_skill', ['1']],
      ['repair_skill', ['1']],
      ['decide_skill_verification', ['1']],
      ['validation.define', ['1']],
      ['validation.check', ['1']],
      ['validation.rebind', ['1']],
      ['validation.request_waiver', ['1']],
      ['validation.auto_check', ['1']],
    ] as const)
      for (const definitionVersion of [...versions, 'future'])
        expect(desktopToolPresentation({ definitionId, definitionVersion })).toEqual({
          toolName: undefined,
          title: definitionId,
        });
  });

  test('future known tools keep stable names without borrowing structured semantics', () => {
    for (const [definitionId, title] of [
      ['files.read', '读取文件'],
      ['files.edit', '编辑'],
      ['shell.execute', '运行命令'],
      ['ask_user', '询问用户'],
      ['task.spawn', '创建子 Agent'],
    ] as const)
      expect(desktopToolPresentation({ definitionId, definitionVersion: '999' })).toEqual({
        toolName: undefined,
        title,
        ...(definitionId === 'task.spawn' ? { presentation: 'standalone' } : {}),
      });
    expect(desktopToolPresentation({ definitionId: 'new.tool', definitionVersion: '999' })).toEqual(
      {
        toolName: undefined,
        title: 'new.tool',
      },
    );
  });

  test('plan and MCP display names retain exact versions and generic MCP fallback', () => {
    for (const [definitionId, title] of [
      ['planning.read', '读取计划'],
      ['planning.write', '写入方案'],
      ['planning.review', '请求计划审阅'],
      ['planning.update', '更新计划'],
      ['mcp.tools.search', '搜索工具'],
      ['mcp.resources.list', '列出 MCP 资源'],
      ['mcp.resources.read', '读取 MCP 资源'],
    ]) {
      expect(
        desktopToolPresentation({ definitionId: definitionId!, definitionVersion: '1' }).title,
      ).toBe(title);
      expect(
        desktopToolPresentation({ definitionId: definitionId!, definitionVersion: 'future' }),
      ).toMatchObject({ title, toolName: undefined });
    }
    const definitionId = `mcp.docs.${'a'.repeat(32)}`;
    expect(desktopToolPresentation({ definitionId, definitionVersion: 'digest' }).title).toBe(
      '调用 MCP 工具',
    );
    expect(
      desktopToolMessage(
        { definitionId, definitionVersion: 'digest', status: 'failed', label: 'MCP · search_docs' },
        'mcp',
        'actual failure',
      ),
    ).toMatchObject({ title: '调用 MCP 工具', status: 'failed', text: 'actual failure' });
  });

  test('plan reads project the saved document name without its path or body', async () => {
    const f = fixture();
    const filePath = 'C:\\owned\\session\\plan.md';
    const read = { current: { version: 2 }, plan: { body: '原计划正文' }, filePath };
    const missing = { current: null, plan: null };
    for (const [id, details] of [
      ['saved-plan', read],
      ['no-plan', missing],
    ] as const) {
      f.add(id, 'succeeded', id, 'planning.read');
      const content = JSON.stringify(details);
      f.messages.get(id)!.content = content;
      f.executions.get(`execution-${id}`)!.result = { outcome: 'succeeded', content, details };
    }
    const page = await f.list(['saved-plan', 'no-plan']);
    expect(page.entries.map(({ target, planReadFile }) => [target, planReadFile])).toEqual([
      ['plan.md', true],
      ['暂无计划', undefined],
    ]);
    expect(desktopToolMessage(page.entries[0]!, 'saved-plan', JSON.stringify(read))).toMatchObject({
      toolName: 'planning.read',
      target: 'plan.md',
      text: '',
    });
  });

  test('only a successful plan file write projects its basename', async () => {
    const f = fixture();
    for (const [id, status, details] of [
      ['plan-written', 'succeeded', { filePath: 'C:\\owned\\session\\plan.md' }],
      ['plan-unknown', 'outcome_unknown', { filePath: 'C:\\owned\\session\\plan.md' }],
      ['legacy-plan', 'succeeded', { planId: 'legacy' }],
    ] as const) {
      f.add(id, status, id, 'planning.write');
      const content = JSON.stringify(details);
      f.messages.get(id)!.content = content;
      f.executions.get(`execution-${id}`)!.result = { outcome: status, content, details };
    }
    const page = await f.list(['plan-written', 'plan-unknown', 'legacy-plan']);
    expect(page.entries.map(({ target, planWriteFile }) => [target, planWriteFile])).toEqual([
      ['plan.md', true],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(desktopToolMessage(page.entries[0]!, 'plan-written', 'original JSON').text).toBe('');
  });

  test('only the original successful plan denial that stops the Run projects a skipped review', async () => {
    const f = fixture();
    for (const [id, decision, stop] of [
      ['deny', 'deny', true],
      ['revise', 'revise', false],
      ['deny-without-stop', 'deny', false],
    ] as const) {
      f.add(id, 'succeeded', 'run', 'planning.review');
      const content = f.messages.get(id)!.content;
      f.executions.get(`execution-${id}`)!.result = {
        outcome: 'succeeded',
        content,
        details: { status: 'not_approved', decision },
        ...(stop ? { control: { kind: 'stop_work' } } : {}),
      };
    }
    const page = await f.list(['deny', 'revise', 'deny-without-stop']);
    expect(page.entries.map((entry) => entry.planReviewSkipped)).toEqual([
      true,
      undefined,
      undefined,
    ]);
  });

  test('profile app execution names and icon come from the exact Run without a session catalogue', async () => {
    const f = fixture(),
      serverId = `mcp-${'a'.repeat(64)}`,
      configDigest = 'd'.repeat(64),
      version = 'e'.repeat(64);
    const name = 'notion-search';
    const definitionId =
      'mcp.' +
      serverId +
      '.' +
      createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32);
    f.add('app', 'succeeded', 'run', definitionId);
    const execution = f.executions.get('execution-app')!;
    execution.definitionVersion = version;
    execution.toolCallId = 'repeated';
    const tool = { name, version, title: 'Search Notion' };
    const snapshot = {
      mcp: {
        servers: [{ id: serverId, configDigest }],
        sources: {
          version: 1,
          selection: { serverIds: [serverId] },
          servers: [{ id: serverId, name: 'notion', configDigest }],
        },
        toolLabels: [{ serverId, configDigest, appId: 'kite-apps:notion', tools: [tool] }],
      },
    };
    f.client.getRun = async () =>
      ({
        id: 'run',
        originStoreId: 'store',
        sessionId: 's',
        configuration: { snapshot },
      }) as unknown as Run;
    let queries = 0;
    f.client.queryExtension = async () => {
      queries++;
      throw Error('no session catalogue');
    };
    try {
      const identity = { label: 'MCP · notion · Search Notion', mcpAppId: 'kite-apps:notion' };
      expect((await f.list(['app'])).entries[0]).toMatchObject(identity);
      const live = await f.manager.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'app-live',
        messageIds: [],
        executionIds: [execution.id],
      });
      expect(live.entries[0]).toMatchObject(identity);
      expect(queries).toBe(0);
      tool.title = '';
      expect((await f.list(['app'])).entries[0]?.label).toBe('MCP · notion · notion-search');
      tool.title = 'Search Notion';
      tool.name = 'wrong';
      expect((await f.list(['app'])).entries[0]?.label).toBeUndefined();
      tool.name = name;
      tool.version = 'wrong';
      expect((await f.list(['app'])).entries[0]?.mcpAppId).toBeUndefined();
    } finally {
      f.manager.release();
    }
  });

  test('Native MCP names come only from exact saved metadata; failed metadata never withdraws an original tool outcome', async () => {
    const f = fixture();
    const hash = 'a'.repeat(64),
      version = 'b'.repeat(64);
    let name = 'search_docs';
    let definitionId = `mcp.docs.${createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32)}`;
    f.add('mcp', 'failed', 'run', definitionId);
    f.executions.get('execution-mcp')!.definitionVersion = version;
    f.executions.get('execution-mcp')!.toolCallId = 'repeated';
    const savedRun = {
      id: 'run',
      originStoreId: 'store',
      sessionId: 's',
      configuration: {
        snapshot: {
          mcp: {
            servers: [{ id: 'docs', configDigest: hash }],
            sources: {
              version: 1,
              selection: { serverIds: ['docs'] },
              servers: [{ id: 'docs', name: 'Docs-Service', configDigest: hash }],
            },
          },
        },
      },
    } as unknown as Run;
    f.client.getRun = async () => savedRun;

    const origin = {
      originStoreId: 'store',
      sessionId: 's',
      serverId: 'docs',
      configDigest: hash,
      connectionExecutionId: 'connection',
      publisherExecutionId: 'publisher',
      generation: 1,
    };
    const ref = {
      id: 'index',
      hash,
      size: '100',
      mediaType: 'application/json; charset=utf-8',
      scope: { kind: 'execution', id: 'publisher' },
    };
    let pageVersion = version,
      label = name,
      labelComplete = true,
      descriptorBytes = '100',
      foreign = false,
      unavailable = false;
    let artifactReads = 0;
    f.client.readArtifact = async () => {
      artifactReads++;
      throw Error('optional title unavailable');
    };
    const queries: string[] = [];
    f.client.queryExtension = async (sessionId, extensionId, query) => {
      expect(sessionId).toBe('s');
      expect(extensionId).toBe('builtin.mcp');
      queries.push(query);
      if (unavailable) throw Error('metadata unavailable');
      return [
        {
          extensionId,
          contentType:
            query === 'mcp.tools.snapshots' ? 'builtin.mcp.tools.snapshots' : 'builtin.mcp.tools',
          contentVersion: 1,
          summary: 'saved metadata',
          actions: [],
          artifactRefs: [],
          payload:
            query === 'mcp.tools.snapshots'
              ? {
                  version: 1,
                  sessionId,
                  items: [
                    {
                      recordKey: `tools/${hash}`,
                      sourceRecordKey: 'source/original',
                      origin: { ...origin, originStoreId: foreign ? 'foreign' : 'store' },
                      availability: 'available',
                      reason: null,
                      toolCount: 1,
                      index: ref,
                    },
                  ],
                  nextAfterKey: null,
                }
              : {
                  version: 1,
                  recordKey: `tools/${hash}`,
                  binding: { ...origin, indexDigest: hash },
                  availability: 'available',
                  reason: null,
                  toolCount: 1,
                  startIndex: 0,
                  entries: [
                    {
                      index: 0,
                      definitionId,
                      definitionVersion: pageVersion,
                      label,
                      labelComplete,
                      descriptorHash: hash,
                      descriptorBytes,
                      manifest: ref,
                    },
                  ],
                  nextIndex: null,
                  complete: true,
                  live: false,
                  currentGeneration: null,
                },
        },
      ] as Awaited<ReturnType<AgentClient['queryExtension']>>;
    };
    try {
      expect((await f.list(['mcp'])).entries[0]).toMatchObject({
        label: 'MCP · Docs-Service · search_docs',
        status: 'failed',
      });
      expect(queries).toEqual(['mcp.tools.snapshots', 'mcp.tools']);
      const live = await f.manager.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'live-mcp',
        messageIds: [],
        executionIds: ['execution-mcp'],
      });
      expect(live.entries[0]).toMatchObject({
        label: 'MCP · Docs-Service · search_docs',
        inputSource: { storeId: 'store', sessionId: 's', runId: 'run', toolCallId: 'repeated' },
      });
      expect(live.entries[0]).not.toHaveProperty('shellInput');
      expect(live.entries[0]).not.toHaveProperty('toolInput');
      expect(live.entries[0]).not.toHaveProperty('result');
      // Cold history does not require a current server or live execution.
      expect((await f.list(['mcp'])).entries[0]?.label).toBe(live.entries[0]?.label);

      for (const change of ['version', 'name', 'origin', 'unavailable']) {
        pageVersion = change === 'version' ? 'c'.repeat(64) : version;
        label = change === 'name' ? 'forged_name' : name;
        foreign = change === 'origin';
        unavailable = change === 'unavailable';
        const fact = (await f.list(['mcp'])).entries[0]!;
        expect(fact.status).toBe('failed');
        expect(fact.label).toBeUndefined();
      }
      unavailable = foreign = false;
      pageVersion = version;
      label = name;
      labelComplete = false;
      descriptorBytes = String(256 * 1024 + 1);
      const beforeCapped = artifactReads;
      const capped = (await f.list(['mcp'])).entries[0]!;
      expect(capped.status).toBe('failed');
      expect(capped.label).toBeUndefined();
      expect(artifactReads).toBe(beforeCapped);
      labelComplete = true;
      descriptorBytes = '100';
      for (const [remote, displayed] of [
        ['search\u202edocs\nnext', 'search docs next'],
        [`${String.fromCharCode(27)}[31msearch_docs${String.fromCharCode(27)}[0m`, 'search_docs'],
        ['<img src=x onerror=alert(1)>', '<img src=x onerror=alert(1)>'],
      ]) {
        name = remote!;
        label = name;
        definitionId = `mcp.docs.${createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32)}`;
        f.executions.get('execution-mcp')!.definitionId = definitionId;
        expect((await f.list(['mcp'])).entries[0]?.label).toBe(`MCP · Docs-Service · ${displayed}`);
      }
      name = label = 'search_docs';
      definitionId = `mcp.docs.${createHash('sha256').update(JSON.stringify(name)).digest('hex').slice(0, 32)}`;
      f.executions.get('execution-mcp')!.definitionId = definitionId;
      f.client.getRun = async () => {
        throw Error('frozen run unavailable');
      };
      expect((await f.list(['mcp'])).entries[0]).toMatchObject({
        label: 'MCP · 未知服务 · search_docs',
        status: 'failed',
      });
      f.client.getRun = async () => savedRun;
      const originalQuery = f.client.queryExtension;
      let start!: () => void, release!: () => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      f.client.queryExtension = async (...args) => {
        start();
        await held;
        return originalQuery(...args);
      };
      const pending = f.list(['mcp']);
      await started;
      f.scope = { ...f.scope, viewSelection: 3 };
      release();
      await expect(pending).rejects.toMatchObject({ code: 'native_selection_changed' });
    } finally {
      f.manager.release();
    }
  });

  for (const [snapshots, tools] of [
    [5, 1024],
    [64, 0],
  ] as const)
    test(`optional MCP labels bound a page shared across tools (${snapshots} snapshots, ${tools} tools)`, async () => {
      const f = fixture(),
        hash = 'a'.repeat(64);
      for (const id of ['first', 'second'])
        f.add(
          id,
          'failed',
          id,
          `mcp.docs.${createHash('sha256').update(JSON.stringify(id)).digest('hex').slice(0, 32)}`,
        );
      f.add('file', 'succeeded', 'file', 'files.read');
      let queries = 0;
      const keys = Array.from(
        { length: snapshots },
        (_, index) => `tools/${String(index + 1).padStart(64, '0')}`,
      );
      const origin = (index: number) => ({
        originStoreId: 'store',
        sessionId: 's',
        serverId: 'docs',
        configDigest: hash,
        connectionExecutionId: 'connection',
        publisherExecutionId: `publisher${index}`,
        generation: index + 1,
      });
      const ref = (index: number) => ({
        id: 'index',
        hash,
        size: '100',
        mediaType: 'application/json; charset=utf-8',
        scope: { kind: 'execution', id: `publisher${index}` },
      });
      const signals: AbortSignal[] = [];
      f.client.queryExtension = async (sessionId, extensionId, query, input, options) => {
        queries++;
        signals.push(options!.signal!);
        const request = input as { afterKey?: string; recordKey?: string; afterIndex?: number };
        const start = request.afterKey ? keys.indexOf(request.afterKey) + 1 : 0;
        const index = keys.indexOf(request.recordKey ?? '');
        const afterIndex = request.afterIndex ?? 0;
        return [
          {
            extensionId,
            contentType:
              query === 'mcp.tools.snapshots' ? 'builtin.mcp.tools.snapshots' : 'builtin.mcp.tools',
            contentVersion: 1,
            summary: 'saved metadata',
            actions: [],
            artifactRefs: [],
            payload:
              query === 'mcp.tools.snapshots'
                ? {
                    version: 1,
                    sessionId,
                    items: keys.slice(start, start + 32).map((recordKey, offset) => ({
                      recordKey,
                      sourceRecordKey: 'source/original',
                      origin: origin(start + offset),
                      availability: 'available',
                      reason: null,
                      toolCount: tools,
                      index: ref(start + offset),
                    })),
                    nextAfterKey: start + 32 < keys.length ? keys[start + 31]! : null,
                  }
                : {
                    version: 1,
                    recordKey: keys[index]!,
                    binding: { ...origin(index), indexDigest: hash },
                    availability: 'available',
                    reason: null,
                    toolCount: tools,
                    startIndex: afterIndex,
                    entries: Array.from(
                      { length: Math.min(32, tools - afterIndex) },
                      (_, offset) => ({
                        index: afterIndex + offset,
                        definitionId: `mcp.docs.${createHash('sha256')
                          .update(JSON.stringify(`another_tool_${afterIndex + offset}`))
                          .digest('hex')
                          .slice(0, 32)}`,
                        definitionVersion: '1',
                        label: `another_tool_${afterIndex + offset}`,
                        labelComplete: true,
                        descriptorHash: hash,
                        descriptorBytes: '100',
                        manifest: ref(index),
                      }),
                    ),
                    nextIndex: afterIndex + 32 < tools ? afterIndex + 32 : null,
                    complete: afterIndex + 32 >= tools,
                    live: false,
                    currentGeneration: null,
                  },
          },
        ] as Awaited<ReturnType<AgentClient['queryExtension']>>;
      };
      try {
        const page = await f.list(['first', 'second', 'file']);
        expect(queries).toBe(32);
        expect(signals.every((signal) => signal === signals[0] && signal.aborted)).toBe(true);
        expect(
          page.entries.map(({ messageId, status, label }) => ({ messageId, status, label })),
        ).toEqual([
          { messageId: 'first', status: 'failed', label: undefined },
          { messageId: 'second', status: 'failed', label: undefined },
          { messageId: 'file', status: 'succeeded', label: undefined },
        ]);
      } finally {
        f.manager.release();
      }
    });

  test('optional MCP deadline aborts only its GET and preserves page and sibling receipts', async () => {
    const f = fixture();
    f.add('mcp', 'failed', 'mcp', `mcp.docs.${'a'.repeat(32)}`);
    f.add('file', 'succeeded', 'file', 'files.read');
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let labelSignal: AbortSignal | undefined;
    let aborted = false;
    const receiptSignals: AbortSignal[] = [];
    const originalExecution = f.client.getExecution;
    f.client.getExecution = async (id, options) => {
      expect(options?.signal?.aborted).toBe(false);
      receiptSignals.push(options!.signal!);
      return originalExecution(id, options);
    };
    f.client.queryExtension = async (_sessionId, _extensionId, _query, _input, options) => {
      labelSignal = options!.signal!;
      start();
      return new Promise((_resolve, reject) => {
        labelSignal!.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(labelSignal!.reason);
          },
          { once: true },
        );
      });
    };
    try {
      const pending = f.list(['mcp', 'file']);
      await started;
      expect((await f.list(['file'])).entries[0]?.status).toBe('succeeded');
      const page = await pending;
      expect(aborted).toBe(true);
      expect(receiptSignals.every((signal) => signal !== labelSignal)).toBe(true);
      expect(
        page.entries.map(({ messageId, status, label }) => ({ messageId, status, label })),
      ).toEqual([
        { messageId: 'mcp', status: 'failed', label: undefined },
        { messageId: 'file', status: 'succeeded', label: undefined },
      ]);
    } finally {
      f.manager.release();
    }
  });

  test('closing MCP label reads forwards cancellation without publishing fallback to a retired page', async () => {
    const f = fixture();
    f.add('mcp', 'failed', 'mcp', `mcp.docs.${'a'.repeat(32)}`);
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let labelSignal: AbortSignal | undefined;
    f.client.queryExtension = async (_sessionId, _extensionId, _query, _input, options) => {
      labelSignal = options!.signal!;
      start();
      return new Promise((_resolve, reject) => {
        labelSignal!.addEventListener('abort', () => reject(labelSignal!.reason), { once: true });
      });
    };
    const pending = f.list(['mcp']);
    const outcome = pending.then(
      () => undefined,
      (error: unknown) => error,
    );
    await started;
    f.manager.release();
    expect(await outcome).toMatchObject({ code: 'native_selection_changed' });
    expect(labelSignal?.aborted).toBe(true);
  });

  test('Web Fetch rows use the supported definition and only a unique original call supplies the URL', async () => {
    expect(
      desktopToolPresentation({ definitionId: 'web_fetch', definitionVersion: '1' }),
    ).toMatchObject({ toolName: 'web_fetch', title: '读取网页' });
    expect(
      desktopToolPresentation({ definitionId: 'web_fetch', definitionVersion: 'future' }),
    ).toMatchObject({ toolName: undefined, title: '读取网页' });
    const f = fixture();
    try {
      for (const id of ['verified', 'future', 'missing']) {
        f.add(id, 'failed', id, 'web_fetch');
        f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify({
          url: 'https://github.com/AppFlowy-IO/AppFlowy',
        });
      }
      f.executions.get('execution-future')!.definitionVersion = 'future';
      f.messages.delete('call-missing');
      expect(
        (await f.list(['verified', 'future', 'missing'])).entries.map((fact) => fact.target),
      ).toEqual(['https://github.com/AppFlowy-IO/AppFlowy', undefined, undefined]);
      const duplicate = { ...f.messages.get('call-verified')!, id: 'duplicate', seq: '1' };
      f.messages.set('duplicate', duplicate);
      expect((await f.list(['verified'])).entries[0]!.target).toBeUndefined();
    } finally {
      f.manager.release();
    }
  });

  test('Web Fetch saved batch reads page outcomes through cold history without leaking URLs or bodies', async () => {
    const f = fixture();
    const mixed = webBatchFixture(f, 'mixed', [
      { index: 0, outcome: 'succeeded', urlDigest: 'not-for-display' },
      { index: 1, outcome: 'failed', code: 'web_http_failed', httpStatus: 404, stage: 'request' },
      { index: 2, outcome: 'failed', code: 'web_timeout', stage: 'queue' },
      { index: 3, outcome: 'succeeded' },
      { index: 4, outcome: 'failed', code: 'web_robots_denied' },
    ]);
    const failure = webBatchFixture(
      f,
      'all-failed',
      [
        { index: 0, outcome: 'failed', code: 'web_url_invalid' },
        { index: 1, outcome: 'failed', code: 'web_parser_unavailable' },
      ],
      { status: 'failed' },
    );
    // A cold lightweight history can omit the Model's calls and defer the original body.
    f.messages.delete('call-mixed');
    f.messages.delete('call-all-failed');
    const originalContent = mixed.message.content;
    mixed.message.deferredText = {
      bytes: String(Buffer.byteLength(originalContent)),
      sha256: createHash('sha256').update(originalContent).digest('hex'),
    } as Message['deferredText'];
    mixed.message.content = '';
    const readRun: string[] = [];
    f.client.getRun = async (id) => {
      readRun.push(id);
      return webBatchRun;
    };
    const before = structuredClone([...f.executions.values()]);
    const cold = new NativeToolMessages(
      f.client,
      () => f.scope,
      () => f.messages,
    );
    try {
      const page = await cold.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'web-cold-reopen',
        messageIds: ['mixed', 'all-failed'],
      });
      expect(readRun).toEqual(['web-batch-run']);
      expect(f.reads).toEqual(['execution-mixed', 'execution-all-failed']);
      expect(page.entries[0]?.webFetchBatch).toEqual({
        pages: [
          { index: 0, outcome: 'succeeded' },
          { index: 1, outcome: 'failed', reason: 'http', httpStatus: 404 },
          { index: 2, outcome: 'failed', reason: 'timeout' },
          { index: 3, outcome: 'succeeded' },
          { index: 4, outcome: 'failed', reason: 'denied' },
        ],
      });
      expect(page.entries[1]?.webFetchBatch).toEqual({
        pages: [
          { index: 0, outcome: 'failed', reason: 'invalid_url' },
          { index: 1, outcome: 'failed', reason: 'unavailable' },
        ],
      });
      expect(JSON.stringify(page.entries)).not.toMatch(
        /PRIVATE|https:\/\/|urlDigest|artifactId|stage|web_parser/,
      );
      expect(
        page.entries.map((fact, index) =>
          desktopToolMessage(fact, ['mixed', 'all-failed'][index]!, 'PRIVATE-ORIGINAL'),
        ),
      ).toMatchObject([
        {
          status: 'completed',
          text: '',
          target: '请求 5 页',
          webFetchBatch: page.entries[0]?.webFetchBatch,
        },
        {
          status: 'failed',
          text: '',
          target: '请求 2 页',
          webFetchBatch: page.entries[1]?.webFetchBatch,
        },
      ]);
      expect([...f.executions.values()]).toEqual(before);
      expect(failure.message.content).toContain('PRIVATE-BODY');
    } finally {
      cold.release();
      f.manager.release();
    }
  });

  test('Web Fetch never infers outcomes from zero, malformed, legacy or unverified batch receipts', async () => {
    const f = fixture();
    const passed = { index: 0, outcome: 'succeeded' };
    const ids = [
      'zero',
      'duplicate',
      'reordered',
      'count',
      'http',
      'status',
      'body',
      'conflict',
      'version',
      'legacy',
    ];
    webBatchFixture(f, 'zero', [], { urls: ['a'] });
    webBatchFixture(f, 'duplicate', [passed, passed]);
    webBatchFixture(f, 'reordered', [{ ...passed, index: 1 }, passed]);
    webBatchFixture(f, 'count', [passed], { urls: ['a', 'b'] });
    webBatchFixture(f, 'http', [
      passed,
      { index: 1, outcome: 'failed', code: 'web_http_failed', httpStatus: 200 },
    ]);
    webBatchFixture(f, 'status', [passed], { status: 'failed' });
    webBatchFixture(f, 'body', [passed], {
      contentDetails: {
        kind: 'web_fetch_batch',
        executionId: 'execution-body',
        pages: [{ index: 0, outcome: 'failed', code: 'web_timeout' }],
      },
    });
    webBatchFixture(f, 'conflict', [passed]).call.arguments =
      '{"urls":["same-count-different-address"]}';
    webBatchFixture(f, 'version', [passed]).execution.definitionVersion = 'future';
    f.add('legacy', 'failed', 'web-batch-run', 'web_fetch');

    const good = webBatchFixture(f, 'requires-builtin', [passed]);
    try {
      f.client.getRun = async () => webBatchRun;
      expect((await f.list(ids)).entries.map((fact) => fact.webFetchBatch)).toEqual(
        ids.map(() => undefined),
      );
      f.client.getRun = async () => ({
        ...webBatchRun,
        configuration: { tools: [{ id: 'web_fetch', version: '1', extensionId: 'other' }] },
      });
      expect((await f.list(['requires-builtin'])).entries[0]?.webFetchBatch).toBeUndefined();
      f.client.getRun = async () => {
        throw new Error('run unavailable');
      };
      const fact = (await f.list(['requires-builtin'])).entries[0]!;
      expect(fact.webFetchBatch).toBeUndefined();
      expect(desktopToolMessage(fact, good.message.id, good.message.content).text).toBe(
        good.message.content,
      );
    } finally {
      f.manager.release();
    }
  });

  test('cache samples use immutable original Model receipts beyond the View, retain sealed origins and reject invented token pairs', async () => {
    const f = fixture();
    const add = (id: string, usage: unknown = { inputTokens: 100, cachedInputTokens: 40 }) => {
      const message: Message = {
        id,
        seq: String(f.messages.size + 1),
        sessionId: 's',
        runId: `run-${id}`,
        role: 'assistant',
        status: 'complete',
        content: `original-${id}`,
        sourceIds: [`model-${id}`],
      };
      f.messages.set(id, message);
      f.executions.set(`model-${id}`, {
        id: `model-${id}`,
        originStoreId: 'store',
        sessionId: 's',
        runId: message.runId,
        kind: 'model',
        definitionId: 'fixed',
        definitionVersion: '1',
        status: 'succeeded',
        result: { content: message.content, usage },
        resultRevision: '1',
        cancelRequestedAt: null,
      } as Execution);
      return message;
    };
    const read = (messageIds: string[]) =>
      f.manager.usage({
        method: 'toolMessages.usage',
        generation: 1,
        viewSelection: f.scope.viewSelection,
        historyEpoch: f.scope.historyEpoch,
        readId: crypto.randomUUID(),
        messageIds,
      });
    try {
      for (let i = 0; i < 241; i++) add(`usage-${i}`);
      expect((await read(['usage-240'])).entries).toEqual([
        {
          messageId: 'usage-240',
          executionId: 'model-usage-240',
          originStoreId: 'store',
          cacheHitTokens: 40,
          cacheMissTokens: 60,
        },
      ]);
      add('no-cache-field', { inputTokens: 100 });
      add('zero-input', { inputTokens: 0, cachedInputTokens: 0 });
      add('observed-zero', { inputTokens: 100, cachedInputTokens: 0 });
      expect((await read(['no-cache-field', 'zero-input', 'observed-zero'])).entries).toMatchObject(
        [{ messageId: 'observed-zero', cacheHitTokens: 0, cacheMissTokens: 100 }],
      );
      const original = f.messages.get('usage-240')!;
      f.messages.set('copied-usage', {
        ...original,
        id: 'copied-usage',
        runId: null,
        originMessage: {
          storeId: 'store',
          sessionId: 's',
          messageId: original.id,
          runId: original.runId ?? null,
        },
      });
      expect((await read(['copied-usage'])).entries).toMatchObject([
        { messageId: 'copied-usage', executionId: 'model-usage-240', cacheHitTokens: 40 },
      ]);
      f.executions.get('model-usage-240')!.originStoreId = 'old-store';
      f.messages.get('copied-usage')!.originMessage!.storeId = 'old-store';
      f.client.getRun = async () => {
        throw new Error('sealed_source_run_state_must_not_be_read');
      };
      expect((await read(['copied-usage'])).entries).toMatchObject([
        {
          messageId: 'copied-usage',
          executionId: 'model-usage-240',
          originStoreId: 'old-store',
          cacheHitTokens: 40,
        },
      ]);
      const restored = add('restored');
      f.executions.get('model-restored')!.originStoreId = 'old-store';
      f.client.getRun = async () =>
        ({
          id: restored.runId,
          sessionId: 's',
          originStoreId: 'old-store',
          status: 'interrupted',
          isActive: false,
        }) as unknown as Run;
      expect((await read(['restored'])).entries[0]?.originStoreId).toBe('old-store');
      f.client.getRun = async () =>
        ({
          id: restored.runId,
          sessionId: 's',
          originStoreId: 'old-store',
          status: 'running',
          isActive: true,
        }) as unknown as Run;
      await expect(read(['restored'])).rejects.toMatchObject({
        code: 'model_usage_identity_mismatch',
      });
      for (const usage of [
        { inputTokens: null, cachedInputTokens: 1 },
        { inputTokens: 10, cachedInputTokens: 11 },
        { inputTokens: 10, cachedInputTokens: -1 },
        { inputTokens: 10.5, cachedInputTokens: 1 },
      ]) {
        add('invalid', usage);
        await expect(read(['invalid'])).rejects.toMatchObject({ code: 'model_usage_unavailable' });
      }
      add('wrong-source');
      f.executions.get('model-wrong-source')!.sessionId = 'other';
      await expect(read(['wrong-source'])).rejects.toMatchObject({
        code: 'model_usage_identity_mismatch',
      });
      expect(() =>
        decodeNativeRequest({
          method: 'toolMessages.usage',
          generation: 1,
          viewSelection: 2,
          historyEpoch: 0,
          readId: 'r',
          messageIds: ['usage-0'],
          executionId: 'unchecked',
        }),
      ).toThrow('invalid_native_request');
    } finally {
      f.manager.release();
    }
  });

  test('late cache metadata is confined to its original observed message and read scope', async () => {
    const f = fixture();
    const message: Message = {
      id: 'm',
      seq: '1',
      sessionId: 's',
      runId: 'r',
      role: 'assistant',
      status: 'complete',
      content: 'original',
      sourceIds: ['model'],
    };
    f.messages.set(message.id, message);
    let entered!: () => void, release!: (value: Execution) => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.client.getExecution = async () => {
      entered();
      return new Promise<Execution>((resolve) => {
        release = resolve;
      });
    };
    const execution = {
      id: 'model',
      originStoreId: 'store',
      sessionId: 's',
      runId: 'r',
      kind: 'model',
      definitionId: 'fixed',
      definitionVersion: '1',
      status: 'succeeded',
      result: { content: 'original', usage: { inputTokens: 10, cachedInputTokens: 5 } },
      resultRevision: '1',
      cancelRequestedAt: null,
    } as Execution;
    const read = f.manager.usage({
      method: 'toolMessages.usage',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'late-usage',
      messageIds: ['m'],
    });
    await started;
    f.scope = { ...f.scope, sessionId: 'other', viewSelection: 3 };
    release(execution);
    await expect(read).rejects.toMatchObject({ code: 'native_selection_changed' });
    f.scope = { ...f.scope, sessionId: 's', viewSelection: 2 };
    f.client.getExecution = async () => execution;
    let verified = 0;
    const verifyConnection = f.client.verifyConnection.bind(f.client);
    f.client.verifyConnection = async () => {
      if (++verified === 2) f.messages.set('m', { ...message, content: 'later body' });
      return verifyConnection();
    };
    await expect(
      f.manager.usage({
        method: 'toolMessages.usage',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'changed-usage',
        messageIds: ['m'],
      }),
    ).rejects.toMatchObject({ code: 'native_selection_changed' });
    f.manager.release();
  });

  test('tool receipts outside the bounded View retain exact outcomes and only unique original call targets; repeated call IDs never establish execution identity', async () => {
    const f = fixture();
    try {
      for (let index = 0; index < 241; index++) f.add(`m${index}`, 'succeeded');
      f.add('failed', 'failed');
      f.add('cancelled', 'cancelled');
      f.add('unknown', 'outcome_unknown');
      f.executions.get('execution-m240')!.authorization = {
        dispatched: true,
        check: {
          executionId: 'original-review',
          status: 'succeeded',
          decision: 'approve_once',
          reason: '原批准原因 雪🙂',
          requireApproval: false,
        },
      };
      const page = await f.list(['m240', 'failed', 'cancelled', 'unknown']);
      expect(page.entries.map((entry) => entry.status)).toEqual([
        'succeeded',
        'failed',
        'cancelled',
        'outcome_unknown',
      ]);
      expect(page.entries.map((entry) => entry.target)).toEqual([
        'm240 雪🙂',
        'failed 雪🙂',
        'cancelled 雪🙂',
        'unknown 雪🙂',
      ]);
      expect(f.reads).toEqual([
        'execution-m240',
        'execution-failed',
        'execution-cancelled',
        'execution-unknown',
      ]);
      expect(page.scope).toEqual(f.scope);
      expect(page.entries[0]!.authorization).toEqual(
        f.executions.get('execution-m240')!.authorization,
      );
      f.add('first-same-run', 'succeeded', 'shared');
      f.add('second-same-run', 'failed', 'shared');
      expect((await f.list(['second-same-run'])).entries[0]).toMatchObject({
        executionId: 'execution-second-same-run',
        status: 'failed',
      });
      expect((await f.list(['second-same-run'])).entries[0]!.target).toBeUndefined();
      const execution = f.executions.get('execution-failed')!;
      execution.result = { outcome: 'succeeded', content: 'original-failed' };
      expect((await f.list(['failed'])).entries).toEqual([]);
      execution.result = { outcome: 'failed', content: 'later unrelated body' };
      expect((await f.list(['failed'])).entries).toEqual([]);
      execution.result = { outcome: 'failed', content: 'original-failed' };
      execution.runId = 'm240';
      await expect(f.list(['failed'])).rejects.toMatchObject({
        code: 'tool_message_identity_mismatch',
      });
      await expect(f.list(['unobserved'])).rejects.toMatchObject({
        code: 'tool_message_unavailable',
      });
    } finally {
      f.manager.release();
    }
  });

  test('incomplete or unsupported matching calls remain conflicts before original call readiness is checked', async () => {
    const f = fixture();
    f.add('command', 'succeeded', 'run', 'shell.execute');
    const original = f.messages.get('call-command')!;
    const duplicate: Message = { ...original, id: 'duplicate-call' };
    try {
      expect((await f.list(['command'])).entries[0]!.shellInput?.command).toBe('command 雪🙂');
      for (const state of [
        { status: 'incomplete' as const },
        { contentFormat: 'unsupported' as const },
      ]) {
        f.messages.set(duplicate.id, { ...duplicate, ...state });
        const fact = (await f.list(['command'])).entries[0]!;
        expect(fact.target).toBeUndefined();
        expect(fact.shellInput?.command).toBeUndefined();
        f.messages.delete(duplicate.id);
        expect((await f.list(['command'])).entries[0]!.shellInput?.command).toBe('command 雪🙂');
        f.messages.set(original.id, { ...original, ...state });
        expect((await f.list(['command'])).entries[0]!.shellInput?.command).toBeUndefined();
        f.messages.set(original.id, original);
      }
    } finally {
      f.manager.release();
    }
  });

  test('retired directory receipts retain original results without inferring default or explicit targets', async () => {
    const f = fixture();
    try {
      for (const [id, input] of [
        ['omitted', { limit: 50 }],
        ['empty', { path: '' }],
        ['dot', { path: '.' }],
        ['absolute', { path: 'C:\\workspace\\project' }],
        ['invalid', { path: null }],
        ['future', {}],
      ] as const) {
        f.add(id, 'succeeded', id, 'files.list');
        f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = JSON.stringify(input);
      }
      f.executions.get('execution-future')!.definitionVersion = '9';
      expect(
        (await f.list(['omitted', 'empty', 'dot', 'absolute', 'invalid', 'future'])).entries.map(
          (entry) => entry.target,
        ),
      ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
      f.messages.delete('call-omitted');
      expect((await f.list(['omitted'])).entries[0]!.target).toBeUndefined();
      f.add('ambiguous-first', 'succeeded', 'shared', 'files.list');
      f.add('ambiguous-second', 'succeeded', 'shared', 'files.list');
      for (const id of ['ambiguous-first', 'ambiguous-second'])
        f.messages.get(`call-${id}`)!.toolCalls![0]!.arguments = '{}';
      expect((await f.list(['ambiguous-second'])).entries[0]!.target).toBeUndefined();
    } finally {
      f.manager.release();
    }
  });

  test('sealed Fork provenance is read-only, mismatched original Stores are rejected, unsupported results cause no Execution GET, and close/selection change abort only the owned metadata read', async () => {
    const f = fixture();
    try {
      f.add('fork', 'failed');
      const message = f.messages.get('fork')!;
      message.originMessage = {
        storeId: 'store',
        sessionId: 'source',
        runId: 'source-run',
        messageId: 'original',
      };
      const execution = f.executions.get('execution-fork')!;
      execution.sessionId = 'source';
      execution.runId = 'source-run';
      execution.authorization = {
        dispatched: false,
        check: {
          executionId: 'later-review',
          status: 'succeeded',
          decision: 'reject',
          reason: 'later source state',
          requireApproval: false,
        },
      };
      expect((await f.list(['fork'])).entries[0]).toMatchObject({
        executionId: execution.id,
        status: 'failed',
      });
      expect((await f.list(['fork'])).entries[0]!.authorization).toBeUndefined();
      f.reads.length = 0;
      message.originMessage.storeId = 'old-store';
      await expect(f.list(['fork'])).rejects.toMatchObject({
        code: 'tool_message_identity_mismatch',
      });
      expect(f.reads).toEqual([execution.id]);
      f.reads.length = 0;
      message.originMessage.storeId = 'store';
      message.originMessage.runId = null;
      expect((await f.list(['fork'])).entries).toEqual([]);
      expect(f.reads).toEqual([]);
      message.originMessage.runId = 'source-run';
      message.contentFormat = 'unsupported';
      expect((await f.list(['fork'])).entries).toEqual([]);
      expect(f.reads).toEqual([]);
      delete message.contentFormat;
      let release!: (value: Execution) => void, signal: AbortSignal | undefined;
      let started!: () => void;
      let ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      f.client.getExecution = (async (_id, options) => {
        signal = options?.signal;
        started();
        return new Promise<Execution>((resolve) => {
          release = resolve;
        });
      }) as AgentClient['getExecution'];
      const pending = f.manager.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'held',
        messageIds: ['fork'],
      });
      const rejection = pending.catch((error: unknown) => error);
      await ready;
      f.manager.close('held');
      expect(signal?.aborted).toBe(true);
      release(execution);
      expect(await rejection).toMatchObject({ code: 'native_selection_changed' });
      ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const next = f.manager.list({
        method: 'toolMessages.list',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'later',
        messageIds: ['fork'],
      });
      const changed = next.catch((error: unknown) => error);
      await ready;
      f.scope = { ...f.scope, historyEpoch: 1 };
      release(execution);
      expect(await changed).toMatchObject({ code: 'native_selection_changed' });
      expect(signal?.aborted).toBe(true);
    } finally {
      f.manager.release();
    }
  });

  test('tool metadata IPC has the same closed 32-message request and current reading scope', () => {
    const request = {
      method: 'toolMessages.list' as const,
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'owned',
      messageIds: ['observed'],
    };
    expect(decodeNativeRequest(request)).toEqual(request);
    for (const change of [
      { executionId: 'arbitrary' },
      { messageIds: Array.from({ length: 33 }, (_, index) => `m${index}`) },
      { messageIds: ['same', 'same'] },
      { messageIds: ['../path'] },
      { viewSelection: 0 },
      { historyEpoch: -1 },
    ])
      expect(() => decodeNativeRequest({ ...request, ...change })).toThrow(
        'invalid_native_request',
      );
    expect(
      decodeNativeRequest({ method: 'toolMessages.close', generation: 1, readId: 'owned' }),
    ).toMatchObject({ method: 'toolMessages.close' });
  });

  test('observed Run history beyond the bounded View preserves restored terminal origins; sealed sources and foreign active Runs acquire no hot facts', async () => {
    const f = fixture(),
      reads: string[] = [];
    const run = (id: string): Run => ({
      id,
      originStoreId: 'store',
      originCommandId: `c-${id}`,
      sessionId: 's',
      status: 'completed',
      isActive: false,
      createdAt: 1000,
      finishedAt: 3000,
      reason: null,
    });
    f.client.getRun = async (id) => {
      reads.push(id);
      return { ...run(id), agentContinuationOf: 'dispatch-r', conversationTurnId: 'later-user-r' };
    };
    for (let index = 0; index < 241; index++)
      f.messages.set(`m-${index}`, {
        id: `m-${index}`,
        role: 'user',
        seq: String(index + 1),
        runId: `r-${index}`,
        sessionId: 's',
        status: 'complete',
        content: `exact ${index}`,
      });
    const request = (messageIds: string[], readId: string = crypto.randomUUID()) =>
      f.manager.runs({
        method: 'toolMessages.runs',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        messageIds,
        readId,
      });
    const page = await request(['m-240']);
    expect(page.runs).toEqual([
      {
        id: 'r-240',
        originStoreId: 'store',
        sessionId: 's',
        status: 'completed',
        isActive: false,
        createdAt: 1000,
        finishedAt: 3000,
        reason: null,
        agentContinuationOf: 'dispatch-r',
        conversationTurnId: 'later-user-r',
      },
    ]);
    expect('configuration' in page.runs[0]!).toBe(false);
    await expect(request(['never-observed'])).rejects.toMatchObject({
      code: 'tool_message_unavailable',
    });
    expect(reads).toEqual(['r-240']);
    const original = f.messages.get('m-240')!;
    f.messages.set('copied', {
      ...original,
      id: 'copied',
      originMessage: {
        storeId: 'store',
        sessionId: 's',
        messageId: original.id,
        runId: original.runId,
      },
    });
    expect((await request(['copied'])).runs).toEqual([]);
    expect(reads).toEqual(['r-240']);
    f.client.getRun = async (id) => ({ ...run(id), originStoreId: 'foreign' });
    expect((await request(['m-239'])).runs).toMatchObject([
      {
        id: 'r-239',
        originStoreId: 'foreign',
        sessionId: 's',
        status: 'completed',
        isActive: false,
      },
    ]);
    f.client.getRun = async (id) => ({
      ...run(id),
      originStoreId: 'foreign',
      status: 'running',
      isActive: true,
      finishedAt: null,
    });
    expect((await request(['m-239'])).runs).toEqual([]);
    f.client.getRun = async (id) => ({ ...run(id), id: 'other' });
    await expect(request(['m-238'])).rejects.toMatchObject({
      code: 'tool_message_identity_mismatch',
    });
    expect(() =>
      decodeNativeRequest({
        method: 'toolMessages.runs',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'r',
        messageIds: Array.from({ length: 33 }, (_, i) => `m-${i}`),
      }),
    ).toThrow('invalid_native_request');
    expect(() =>
      decodeNativeRequest({
        method: 'toolMessages.runs',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'r',
        messageIds: ['m-1'],
        runId: 'unchecked',
      }),
    ).toThrow('invalid_native_request');
    let entered!: () => void, release!: (value: Run) => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.client.getRun = async () => {
      entered();
      return new Promise<Run>((resolve) => {
        release = resolve;
      });
    };
    const pending = request(['m-237'], 'held').then(
      () => undefined,
      (cause: unknown) => cause,
    );
    await started;
    f.manager.close('held');
    release(run('r-237'));
    expect(await pending).toMatchObject({ code: 'native_selection_changed' });
  });

  test('historical Run reads deduplicate representatives, enforce the parallel bound and keep original order', async () => {
    const f = fixture();
    for (let index = 0; index < 18; index++) f.add(`m-${index}`, 'succeeded', `r-${index}`);
    f.add('duplicate', 'succeeded', 'r-0');
    const reads: string[] = [];
    const releases = new Map<string, () => void>();
    let entered!: () => void;
    let ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.client.getRun = async (id) => {
      reads.push(id);
      await new Promise<void>((resolve) => {
        releases.set(id, resolve);
        if (releases.size === 8 || reads.length === 18) entered();
      });
      releases.delete(id);
      return {
        id,
        originStoreId: 'store',
        originCommandId: `work-${id}`,
        sessionId: 's',
        status: 'completed',
        isActive: false,
        createdAt: 1000,
        finishedAt: 3000,
        reason: null,
      };
    };
    const response = f.manager.runs({
      method: 'toolMessages.runs',
      generation: 1,
      viewSelection: 2,
      historyEpoch: 0,
      readId: 'bounded-run-lookups',
      messageIds: ['m-0', 'duplicate', ...Array.from({ length: 17 }, (_, i) => `m-${i + 1}`)],
    });
    for (const admittedCount of [8, 16, 18]) {
      await ready;
      expect(reads).toHaveLength(admittedCount);
      ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      for (const release of [...releases.values()].reverse()) release();
    }
    expect((await response).runs.map(({ id }) => id)).toEqual(
      Array.from({ length: 18 }, (_, i) => `r-${i}`),
    );
    expect(reads.filter((id) => id === 'r-0')).toHaveLength(1);

    f.client.getRun = async (id) => {
      if (id === 'r-1') f.messages.set('m-0', { ...f.messages.get('m-0')!, runId: 'rebound' });
      return {
        id,
        originStoreId: 'store',
        originCommandId: `work-${id}`,
        sessionId: 's',
        status: 'completed',
        isActive: false,
        createdAt: 1000,
        finishedAt: 3000,
        reason: null,
      };
    };
    await expect(
      f.manager.runs({
        method: 'toolMessages.runs',
        generation: 1,
        viewSelection: 2,
        historyEpoch: 0,
        readId: 'rebound-run-representative',
        messageIds: ['m-0', 'm-1'],
      }),
    ).rejects.toMatchObject({ code: 'native_selection_changed' });
  });
}
