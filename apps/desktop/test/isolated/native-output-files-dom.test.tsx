import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { OutputFilesPage } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type { NativeBridge, NativeRequest, NativeResult } from '../../src/native-bridge';

const file = (index: number, sessionId = 'session') => ({
  storeId: 'store',
  sessionId,
  fileId: `file-${index}`,
  locator: { kind: 'delivery' as const, key: `delivery/00000000000000000001/job/file-${index}` },
  ownerRunId: 'run',
  name: `report-${index}.docx`,
  mediaType: 'application/octet-stream',
  size: '10',
  publishedAt: '2026-11-11T00:00:00Z',
});

test('new browser tabs show session tools below search with saved attachments and session outputs', async () => {
  const { fixture } = await import('./native-session-shell-dom.fixture');
  const f = fixture({ active: false });
  const request = f.bridge.request.bind(f.bridge);
  const upload = {
    name: '上传文档.docx',
    uri: 'file:///private/saved-artifact',
    reference: {
      id: 'upload-1',
      storeId: 'store',
      sessionId: 'a',
      subjectId: 'subject',
      scope: { kind: 'session' as const, id: 'a' },
      hash: 'a'.repeat(64),
      size: '18',
      mediaType: 'application/octet-stream',
    },
  };
  const sourceIdentity = 'd'.repeat(64);
  f.bridge.request = async (input) => {
    const result = await request(input);
    if (result && 'generation' in result && 'selection' in result && result.selection)
      return { ...result, selection: { ...result.selection, canReadTrajectory: true } };
    if (input.method === 'messages' && result && 'messages' in result)
      return {
        ...result,
        messages: result.messages.map((m) => (m.role === 'user' ? { ...m, files: [upload] } : m)),
      };
    if (input.method === 'outputs.sources')
      return { kind: 'outputs.sources', scope: input.scope, sources: [] };
    if (input.method === 'outputs.query')
      return {
        kind: 'outputs.page',
        page: {
          scope: input.scope,
          revision: '1',
          items: [
            { ...file(1, 'a'), ownerRunId: 'run-a', name: '报告.md', mediaType: 'text/markdown' },
          ],
          collections: [],
        },
      };
    if (input.method === 'input.file.preview')
      return {
        kind: 'input.file.preview',
        handleId: input.expectedSourceIdentity ? 'upload-renewed' : 'upload-preview',
        sourceIdentity,
        storeId: 'store',
        sessionId: 'a',
        name: upload.name,
        mediaType: upload.reference.mediaType,
      };
    if (input.method === 'localPreview.open')
      return { kind: 'outputs.preview', status: 'ready', mediaType: upload.reference.mediaType };
    return result;
  };
  const click = (label: string) =>
    act(async () => f.query<HTMLButtonElement>(`button[aria-label="${label}"]`).click());
  const sessionReads = () =>
    f.requests.filter((input) => input.method === 'outputs.query' && !input.runId);
  const checkNewTab = () => {
    const tools = f.query('[data-new-tab] .native-browser-new-tab-tools');
    expect(tools.querySelector('h2')?.textContent).toBe('工具');
    expect([...tools.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
      '变更',
      '执行轨迹',
    ]);
    expect(f.query('[data-new-tab] input[aria-label="搜索或输入网址"]')).not.toBeNull();
    expect(
      f.host.querySelectorAll('[aria-label="最近浏览"], [data-new-tab] .output-references').length,
    ).toBe(0);
  };
  try {
    f.host.ownerDocument.defaultView?.localStorage.setItem(
      'kite.desktop.summary-visibility',
      'closed',
    );
    await f.render();
    expect(f.query('[aria-label="预览 上传文档.docx"]')).not.toBeNull();
    expect(
      f.host.querySelector('button[aria-label="变更"],button[aria-label="执行轨迹"]'),
    ).toBeNull();
    await click('浏览面板');
    checkNewTab();
    expect(sessionReads()).toHaveLength(0);
    await click('显示会话摘要');
    await f.until(() => !!f.query('[aria-label="输出"] [title="报告.md"]'));
    expect(sessionReads()).toHaveLength(1);
    checkNewTab();
    await click('隐藏会话摘要');
    await click('预览 上传文档.docx');
    expect(f.requests.filter((input) => input.method === 'input.file.preview')).toEqual([
      {
        method: 'input.file.preview',
        generation: 1,
        viewSelection: 1,
        historyEpoch: 0,
        messageId: 'u-a',
        referenceId: 'upload-1',
      },
    ]);
    await f.until(() => f.query('[role="tab"][aria-selected="true"]')?.textContent === upload.name);
    await click('新建标签页');
    expect(f.query('[role="tab"][aria-selected="true"]').textContent).toBe('新标签页');
    checkNewTab();
    expect(sessionReads()).toHaveLength(1);
    for (const tool of ['变更', '执行轨迹']) {
      for (let attempt = 0; attempt < 2; attempt++) {
        await click(tool);
        const tabs = [...f.host.querySelectorAll('[role="tab"]')].filter(
          (tab) => tab.textContent === tool,
        );
        expect(tabs).toHaveLength(1);
        expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
        expect(
          f.host.querySelector('#session-changes-panel, #session-trajectory-panel'),
        ).toBeNull();
        await click('新建标签页');
        checkNewTab();
      }
    }
    await act(async () =>
      [...f.host.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent === upload.name)!
        .dispatchEvent(new f.dom.window.MouseEvent('mousedown', { bubbles: true, button: 0 })),
    );
    await f.click('b');
    await f.ready('b');
    await f.click('a');
    await f.ready('a');
    await f.until(() =>
      f.requests.some((r) => r.method === 'localPreview.open' && r.handleId === 'upload-renewed'),
    );
    const admissions = f.requests.filter((r) => r.method === 'input.file.preview');
    expect(admissions).toHaveLength(2);
    expect(admissions[1]).toMatchObject({
      method: 'input.file.preview',
      referenceId: 'upload-1',
      messageId: 'u-a',
      expectedSourceIdentity: sourceIdentity,
      generation: 1,
      historyEpoch: 0,
    });
    expect(admissions[1]!.viewSelection).not.toBe(admissions[0]!.viewSelection);
    expect(f.query('[role="tab"][aria-selected="true"]').textContent).toBe(upload.name);
  } finally {
    await f.close();
  }
});

test('file references show only files across reads, pagination, and scope changes', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
  const intersections = new Map<Element, (visible: boolean) => void>();
  Object.defineProperty(dom.window, 'IntersectionObserver', {
    value: class {
      private readonly callback: IntersectionObserverCallback;
      private target?: Element;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        this.target = target;
        intersections.set(target, (isIntersecting) =>
          this.callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {
        if (this.target) intersections.delete(this.target);
      }
      takeRecords() {
        return [];
      }
    },
  });
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'Node',
    'Element',
    'NodeFilter',
    'CustomEvent',
    'MutationObserver',
    'getComputedStyle',
    'IS_REACT_ACT_ENVIRONMENT',
  ] as const;
  const old = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys)
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key),
    });
  const { createRoot } = await import('react-dom/client');
  const { useNativeOutputFiles } = await import('../../src/native-output-files');
  const { useNativeErrorFeedback } = await import('../../src/native-error-feedback');
  const { NativeToast } = await import('../../src/native-message');
  const root = createRoot(document.getElementById('root')!);
  const calls: NativeRequest[] = [];
  const page: OutputFilesPage = {
    scope: { storeId: 'store', sessionId: 'session' },
    revision: '999',
    items: Array.from({ length: 7 }, (_, i) => file(i)),
    collections: [
      {
        collectionId: 'collection',
        revision: '7',
        ownerRunId: 'run',
        state: 'failed',
        expectedCount: 8,
        publishedCount: 7,
        errorCode: 'archive_failed',
        retryUntil: '2099-01-01T00:00:00Z',
      },
    ],
  };
  let late: ((value: NativeResult) => void) | undefined;
  let hold = false;
  let queryPage:
    | ((request: Extract<NativeRequest, { method: 'outputs.query' }>) => OutputFilesPage)
    | undefined;
  const bridge = {
    watch: () => () => {},
    async request(request: NativeRequest) {
      calls.push(request);
      if (request.method === 'outputs.sources')
        return { kind: 'outputs.sources', scope: request.scope, sources: [] };
      if (request.method === 'outputs.save') throw Error('output_save_failed');
      if (request.method === 'outputs.reveal') throw Error('output_reveal_failed');
      if (request.method === 'outputs.openInApp') throw Error('output_open_in_app_failed');
      if (request.method === 'outputs.query') {
        if (queryPage) return { kind: 'outputs.page', page: queryPage(request) };
        if (hold && request.scope.sessionId === 'old')
          return await new Promise((resolve) => {
            late = resolve;
          });
        return {
          kind: 'outputs.page',
          page: {
            ...page,
            scope: request.scope,
            items: page.items.map((item) => ({
              ...item,
              sessionId: request.scope.sessionId,
              name: `${request.scope.sessionId}-${item.name}`,
            })),
          },
        };
      }
      return null;
    },
  } as NativeBridge;
  function Harness({
    sessionId = 'session',
    revision = 1,
    finalReplyText,
  }: {
    sessionId?: string;
    revision?: number;
    finalReplyText?: string;
  }) {
    const feedback = useNativeErrorFeedback(sessionId);
    const output = useNativeOutputFiles({
      bridge,
      generation: 1,
      storeId: 'store',
      sessionId,
      revision,
      viewSelection: 2,
      historyEpoch: 0,
      onError: feedback.report,
      turnLabel: () => '第 1 轮',
      async onEdit() {},
    });
    return (
      <>
        <NativeToast message={feedback.message} onDismiss={feedback.dismiss} />
        <output data-testid="opened-file">
          {output.request &&
            ('handleId' in output.request.target
              ? output.request.target.handleId
              : 'fileId' in output.request.target
                ? output.request.target.fileId
                : undefined)}
        </output>
        <div data-testid="summary-scroll-container">{output.references}</div>
        <div data-testid="turn-outputs">
          {output.renderTurnOutputs({
            turnId: JSON.stringify(['native-run', 'store', sessionId, 'run']),
            finalReplyText,
          })}
        </div>
      </>
    );
  }
  try {
    await act(async () => {
      root.render(<Harness />);
    });
    expect(calls.some((call) => call.method === 'outputs.query' && call.runId === 'run')).toBe(
      true,
    );
    await act(async () => {
      await Bun.sleep(130);
    });
    const references = () => document.querySelector('[aria-label="输出"]');
    expect(references()?.querySelectorAll('li')).toHaveLength(7);
    expect(references()?.querySelector('[aria-haspopup="menu"]')).not.toBeNull();
    expect(calls.filter((call) => call.method === 'outputs.query' && !call.runId)).toHaveLength(1);
    const link = references()!.querySelector<HTMLButtonElement>(
      '[aria-label="打开 session-report-0.docx"]',
    )!;
    const icon = link.querySelector('svg[data-document-icon="word"]')!;
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    await act(() => icon.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    expect(references()?.querySelector('button')).toBe(link);
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-0');
    const preview = document.querySelector<HTMLButtonElement>(
      '.output-file-card [aria-label="预览 session-report-1.docx"]',
    )!;
    await act(() => preview.click());
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-1');
    const openInApp = document.querySelector<HTMLButtonElement>(
      '.output-file-card [aria-label="打开 session-report-0.docx"]',
    )!;
    await act(async () => openInApp.click());
    expect(calls.at(-1)).toEqual({
      method: 'outputs.openInApp',
      generation: 1,
      target: {
        storeId: 'store',
        sessionId: 'session',
        fileId: 'file-0',
        locator: file(0).locator,
      },
    });
    expect(document.querySelector('.native-toast-card')?.textContent).toContain('检查系统默认应用');
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-1');
    await act(() => document.querySelector<HTMLButtonElement>('.native-toast-close')!.click());
    await act(() => link.click());
    const moreLabel = '[aria-label="session-report-0.docx 的更多操作"]';
    const openFileActions = (moreAction: HTMLButtonElement) =>
      act(() => {
        moreAction.focus();
        moreAction.dispatchEvent(
          new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        );
      });
    await openFileActions(
      document.querySelector<HTMLButtonElement>(`.output-file-card ${moreLabel}`)!,
    );
    const menu = document.querySelector('[role="menu"]')!;
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(
      ['另存为', '在资源管理器中显示'],
    );
    expect(calls.every((call) => call.method.startsWith('outputs.'))).toBe(true);
    const save = menu.querySelector<HTMLElement>('[role="menuitem"]')!;
    await act(async () => save.click());
    expect(document.querySelector('.native-toast-card')?.textContent).toContain('另存失败');
    expect(references()?.textContent).not.toContain('另存失败');
    const outputs = document.querySelector('[data-testid="turn-outputs"]');
    expect(outputs?.querySelector('[role="alert"], [role="status"]')).toBeNull();
    expect(outputs?.textContent).not.toContain('重试整理');
    expect(references()?.querySelector('[role="alert"], [role="status"]')).toBeNull();
    expect(document.querySelector('[aria-label="文件整理"]')).toBeNull();
    await act(() => document.querySelector<HTMLButtonElement>('.native-toast-close')!.click());
    await openFileActions(references()!.querySelector<HTMLButtonElement>(moreLabel)!);
    const reveal = document.querySelector<HTMLElement>('[role="menuitem"]')!;
    expect(reveal.textContent).toBe('在资源管理器中显示');
    await act(async () => reveal.click());
    expect(calls.at(-1)).toEqual({
      method: 'outputs.reveal',
      generation: 1,
      target: {
        storeId: 'store',
        sessionId: 'session',
        fileId: 'file-0',
        locator: file(0).locator,
      },
    });
    expect(document.querySelector('.native-toast-card')?.textContent).toContain(
      '无法在资源管理器中显示文件',
    );
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-0');
    await act(() => document.querySelector<HTMLButtonElement>('.native-toast-close')!.click());
    const settle = async () => {
      await act(async () => {
        await Bun.sleep(130);
      });
    };
    const turnOutputs = () => document.querySelector('[data-testid="turn-outputs"]')!;
    queryPage = () => {
      throw Error('output_query_failed');
    };
    await act(async () => root.render(<Harness sessionId="no-outputs" />));
    expect(turnOutputs().childNodes).toHaveLength(0);
    expect(references()).toBeNull();
    await settle();
    expect(turnOutputs().childNodes).toHaveLength(0);
    expect(references()).toBeNull();
    expect(document.querySelector('.native-toast-card')).toBeNull();

    let lateBatch = false;
    let failedContinuation = false;
    queryPage = (request) => {
      const all = Array.from({ length: lateBatch ? 200 : 100 }, (_, i) => {
        const output = file((lateBatch ? 199 : 99) - i, request.scope.sessionId);
        if (i === 0 || i === 50 || i === 51) return { ...output, name: '同名文件.docx' };
        return output;
      });
      const offset = Number(request.beforeKey ?? 0);
      if (!request.runId && offset === 50 && !failedContinuation) {
        failedContinuation = true;
        throw Error('output_continuation_failed');
      }
      return {
        ...page,
        scope: request.scope,
        items: all.slice(offset, offset + 50),
        collections: [],
        nextCursor: offset + 50 < all.length ? String(offset + 50) : undefined,
      };
    };
    await act(async () => root.render(<Harness sessionId="pages" revision={2} />));
    await settle();
    expect(references()?.querySelectorAll('li')).toHaveLength(50);
    expect(references()?.textContent).not.toContain('加载更多');
    const inlineList = () => turnOutputs().querySelector('.turn-output-files > ul');
    const inlineViewport = inlineList()!;
    expect(inlineViewport.querySelectorAll('li')).toHaveLength(100);
    expect(turnOutputs().textContent).not.toContain('加载更多');
    expect(
      calls.filter(
        (call) =>
          call.method === 'outputs.query' &&
          call.runId === 'run' &&
          call.scope.sessionId === 'pages' &&
          call.beforeKey === '50',
      ),
    ).toHaveLength(1);
    const lastPreview = inlineViewport.querySelector<HTMLButtonElement>(
      '[aria-label="预览 report-0.docx"]',
    )!;
    await act(() => lastPreview.click());
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-0');
    inlineViewport.scrollTop = 450;
    const sameName = '[title="同名文件.docx"]';
    const firstLink = references()!.querySelector<HTMLButtonElement>(sameName)!;
    expect(firstLink).toBeTruthy();
    const viewport = references()!.parentElement!;
    const reportSummaryEnd = intersections.get(
      references()!.querySelector(':scope > div[aria-hidden="true"]')!,
    );
    expect(reportSummaryEnd).toBeDefined();
    await act(async () => {
      reportSummaryEnd!(false);
    });
    expect(failedContinuation).toBe(false);
    await act(async () => {
      viewport.scrollTop = 1472;
      reportSummaryEnd!(true);
      reportSummaryEnd!(true);
    });
    expect(failedContinuation).toBe(true);
    expect(references()?.querySelectorAll('li')).toHaveLength(50);
    const deadline = Date.now() + 2000;
    while (references()?.querySelectorAll('li').length === 50 && Date.now() < deadline)
      await settle();
    expect(references()?.querySelectorAll('li')).toHaveLength(100);
    expect(references()?.parentElement).toBe(viewport);
    expect(viewport.scrollTop).toBe(1472);
    expect(references()?.querySelectorAll(sameName)).toHaveLength(3);
    expect(references()?.querySelector(sameName)).toBe(firstLink);
    await act(() => firstLink.click());
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-99');
    expect(
      calls.filter(
        (request) =>
          request.method === 'outputs.query' &&
          request.scope.sessionId === 'pages' &&
          !request.runId &&
          request.beforeKey === '50',
      ),
    ).toHaveLength(2);
    expect(document.querySelector('[aria-label="本次产出"]')?.querySelectorAll('li')).toHaveLength(
      100,
    );
    // A status-only head refresh keeps the same list and scroll offset.
    await act(async () => root.render(<Harness sessionId="pages" revision={3} />));
    await settle();
    expect(document.querySelector('[aria-label="本次产出"]')?.querySelectorAll('li')).toHaveLength(
      100,
    );
    expect(inlineList()).toBe(inlineViewport);
    expect(inlineViewport.scrollTop).toBe(450);
    // A burst larger than one page is fetched to the end with no extra interaction.
    lateBatch = true;
    await act(async () => root.render(<Harness sessionId="pages" revision={4} />));
    await settle();
    expect(document.querySelector('[aria-label="本次产出"]')?.querySelectorAll('li')).toHaveLength(
      200,
    );
    expect(turnOutputs().textContent).not.toContain('加载更多');
    queryPage = (request) => ({
      ...page,
      scope: request.scope,
      revision: request.beforeKey ? '1001' : '1000',
      items: Array.from({ length: 50 }, (_, i) => file(500 + i, request.scope.sessionId)),
      collections: [],
      nextCursor: request.beforeKey ? undefined : 'mixed',
    });
    await act(async () => root.render(<Harness sessionId="pages" revision={40} />));
    await settle();
    expect(document.querySelector('[aria-label="本次产出"]')?.querySelectorAll('li')).toHaveLength(
      200,
    );
    expect(turnOutputs().querySelector('[role="alert"]')).toBeNull();
    expect(turnOutputs().textContent).not.toContain('读取文件失败');
    queryPage = (request) => ({
      ...page,
      scope: request.scope,
      revision: '1001',
      items: [{ ...file(999, request.scope.sessionId), name: '替换后的文件.xlsx' }],
      collections: [],
    });
    await act(async () => root.render(<Harness sessionId="pages" revision={41} />));
    await settle();
    const output = document.querySelector('[aria-label="本次产出"]')!;
    expect(output.querySelectorAll('li')).toHaveLength(1);
    expect(output.textContent).toContain('替换后的文件.xlsx');
    expect(output.textContent).not.toContain('report-199');
    const newPreview = output.querySelector<HTMLButtonElement>(
      '[aria-label="预览 替换后的文件.xlsx"]',
    )!;
    await act(() => newPreview.click());
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe('file-999');
    queryPage = (request) => ({
      ...page,
      scope: request.scope,
      revision: '1002',
      items: [
        { ...file(1000, request.scope.sessionId), name: '并发.xlsx' },
        { ...file(1001, request.scope.sessionId), name: '并发.xlsx' },
      ],
      collections: [],
    });
    await act(async () => root.render(<Harness sessionId="pages" revision={42} />));
    await settle();
    expect(document.querySelector('[aria-label="本次产出"]')?.querySelectorAll('li')).toHaveLength(
      2,
    );
    const names = () =>
      [...turnOutputs().querySelectorAll('.output-file-name')].map((node) => node.textContent);
    const first = file(1010, 'ordered'),
      second = file(1011, 'ordered');
    let arrived = false;
    queryPage = ({ scope, runId }) => ({
      scope,
      revision: arrived ? '1004' : '1003',
      collections: [],
      items: arrived
        ? [first, second].map((item) => ({
            ...item,
            ...(runId
              ? {
                  replyKeys: [item.name, `/work/${item.name}`].map((path) =>
                    createHash('sha256')
                      .update(JSON.stringify(['store', 'ordered', path]))
                      .digest('hex'),
                  ),
                }
              : {}),
          }))
        : [],
    });
    const finalReplyText = `[交付](<${second.name}>)`;
    await act(async () =>
      root.render(<Harness sessionId="ordered" revision={43} finalReplyText={finalReplyText} />),
    );
    await settle();
    expect(names()).toEqual([]);
    arrived = true;
    await act(async () =>
      root.render(<Harness sessionId="ordered" revision={44} finalReplyText={finalReplyText} />),
    );
    await settle();
    expect(names()).toEqual([second.name, first.name]);
    expect(references()?.querySelector('li')?.textContent).toContain(first.name);
    const reads = calls.filter((call) => call.method === 'outputs.query').length;
    const previewButton = turnOutputs().querySelector<HTMLButtonElement>(
      `button[aria-label="预览 ${second.name}"]`,
    )!;
    await act(() => previewButton.click());
    expect(document.querySelector('[data-testid="opened-file"]')?.textContent).toBe(second.fileId);
    await act(async () => root.render(<Harness sessionId="ordered" revision={44} />));
    expect(names()).toEqual([first.name, second.name]);
    expect(turnOutputs().querySelector(`button[aria-label="预览 ${second.name}"]`)).toBe(
      previewButton,
    );
    expect(calls.filter((call) => call.method === 'outputs.query')).toHaveLength(reads);
    queryPage = (request) => ({
      ...page,
      scope: request.scope,
      items: [],
      collections: [
        ...page.collections,
        {
          ...page.collections[0]!,
          collectionId: 'pending',
          state: 'pending',
          errorCode: undefined,
        },
        {
          ...page.collections[0]!,
          collectionId: 'expired',
          retryUntil: '2000-01-01T00:00:00Z',
        },
      ],
      nextCollectionCursor: '50',
    });
    await act(async () => root.render(<Harness sessionId="statuses" revision={5} />));
    await settle();
    expect(turnOutputs().childNodes).toHaveLength(0);
    expect(references()).toBeNull();
    expect(document.querySelector('[role="alert"], [role="status"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/文件整理|重试|暂存文件/);
    queryPage = undefined;
    hold = true;
    await act(async () => root.render(<Harness sessionId="old" />));
    await act(async () => {
      await Bun.sleep(130);
    });
    expect(late).toBeDefined();
    await act(async () => root.render(<Harness sessionId="new" />));
    await act(async () => {
      await Bun.sleep(130);
    });
    await act(async () =>
      late!({
        kind: 'outputs.page',
        page: { ...page, scope: { storeId: 'store', sessionId: 'old' }, items: [file(99, 'old')] },
      }),
    );
    expect(document.body.textContent).toContain('new-report-0.docx');
    expect(document.body.textContent).not.toContain('report-99.docx');
    expect(
      calls.some(
        (call) =>
          call.method === 'outputs.retry' ||
          (call.method === 'outputs.query' && call.collectionBeforeKey !== undefined),
      ),
    ).toBe(false);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 15_000);
