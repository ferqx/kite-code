import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import type {
  NativeBrowserBridge,
  NativeBrowserMenuRequest,
  NativeBrowserRequest,
  NativeBrowserState,
  NativeBrowserTaskFrame,
  NativeBrowserTaskFrameRequest,
} from '../../src/native-browser-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const scope = { storeId: 'store', sessionId: 'session', generation: 1, viewSelection: 1 };
const turnId = JSON.stringify(['native-run', scope.storeId, scope.sessionId, 'run']);
const bootstrap = new JSDOM('<!doctype html><div></div>', { pretendToBeVisual: true });
Object.assign(globalThis, {
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
});
const { createRoot } = await import('react-dom/client');
const { SessionPage } = await import('@kite-ai/ui/desktop');
const { NativeBrowserPane } = await import('../../src/native-browser-pane');
bootstrap.window.close();

type Phase = NonNullable<NativeBrowserState['control']>['phase'];
const page = (id: string, phase: Phase, sequence?: number): NativeBrowserState => ({
  id,
  title: `Page ${id}`,
  url: 'https://example.test/same',
  pageToken: `token-${id}`,
  loading: false,
  display: 'ready',
  canGoBack: true,
  canGoForward: false,
  control: {
    phase,
    sessionId: scope.sessionId,
    incarnation: `inc-${id}`,
    navigation: 1,
    ...(phase === 'human' ? {} : { browserId: 'agent' }),
    ...(sequence ? { task: { runId: 'run', sequence } } : {}),
  },
});
async function fixture(
  lastResult: 'completed' | 'failed' | 'cancelled' | 'unknown' | 'running' = 'completed',
  terminal?: 'cancelled' | 'failed',
  browserTaskFrame?: NativeBrowserBridge['browserTaskFrame'],
) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const pixels: number[] = [];
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    value: () => ({
      createImageData: () => ({ data: new Uint8Array(1024) }),
      putImageData: (image: { data: Uint8Array }) => pixels.push(image.data[0]!),
    }),
  });
  const requests: NativeBrowserRequest[] = [];
  const menus: NativeBrowserMenuRequest[] = [];
  const close: string[] = [];
  const listeners = new Set<(item: NativeBrowserState) => void>();
  const previewObservers = new Set<IntersectionObserverCallback>();
  if (browserTaskFrame)
    Object.assign(dom.window, {
      IntersectionObserver: class {
        private readonly callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }
        observe(element: Element) {
          if (element.matches('.browser-task-viewport')) previewObservers.add(this.callback);
        }
        disconnect() {
          previewObservers.delete(this.callback);
        }
      },
    });
  const pages = [page('manual', 'human'), page('target', 'agent', 2), page('earlier', 'human', 1)];
  Object.assign(dom.window, {
    kiteNative: {
      browserTaskFrame,
      async browserRequest(request) {
        requests.push(request);
        return pages.find((item) => item.id === request.id) ?? null;
      },
      watchBrowser(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async showBrowserMenu(input) {
        menus.push(input);
        return null;
      },
      async restoreBrowser(scope) {
        return { scope, page: pages[0]!, pages };
      },
    } satisfies NativeBrowserBridge,
  });
  const root = createRoot(document.getElementById('root')!);
  const flush = (action: () => void) =>
    act(async () => {
      action();
      await Bun.sleep(20);
    });
  const render = (pending = false, replacingLiveRow = false) =>
    flush(() =>
      root.render(
        <SessionPage
          selected="session"
          readingKey="session"
          sessionLabel="Session"
          workspaces={[]}
          messages={[
            { id: 'u', role: 'user', turnId, text: 'Open a page', settled: true },
            {
              id: 'load',
              role: 'tool',
              turnId,
              toolName: 'load_skill',
              target: 'browser-use',
              text: '',
              status: 'completed',
              settled: true,
            },
            {
              id: 'a',
              role: 'tool',
              toolName: 'browser_execute',
              turnId,
              status: 'completed',
              text: '',
              settled: true,
            },
            {
              id: 'b',
              role: 'tool',
              toolName: 'browser_execute',
              turnId,
              status: replacingLiveRow ? 'running' : lastResult,
              executionUnconfirmed: replacingLiveRow,
              text: '',
              settled: !replacingLiveRow && lastResult !== 'running',
            },
            ...(terminal
              ? [
                  {
                    id: 'c',
                    role: 'system' as const,
                    systemKind: 'turn_terminal' as const,
                    turnTerminalStatus: terminal,
                    turnId,
                    text: '',
                    settled: true,
                  },
                ]
              : !replacingLiveRow && lastResult !== 'running'
                ? [
                    {
                      id: 'c',
                      role: 'assistant' as const,
                      finalReply: true,
                      turnId,
                      text: 'Done',
                      settled: true,
                    },
                  ]
                : []),
          ]}
          traceTurns
          loading={false}
          connected
          connectionLabel=""
          actions={{}}
          restoreBrowser={async () => ({ ...pages[0]!, pages, activeId: 'manual' })}
          browserPending={pending}
          closeBrowser={(id) => {
            close.push(id);
          }}
          renderBrowser={(props) => (
            <NativeBrowserPane
              {...props}
              scope={scope}
              initialHint={pages.find((item) => item.id === props.id)}
            />
          )}
        />,
      ),
    );
  await render();
  await flush(() => {});
  return {
    flush,
    visible: (isIntersecting: boolean) =>
      flush(() => {
        for (const listener of previewObservers)
          listener([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
      }),
    render,
    requests,
    menus,
    close,
    pixels,
    update: (state: NativeBrowserState) =>
      flush(() => {
        for (const listener of listeners) listener(state);
      }),
    tab: (id: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (node) => node.textContent === `Page ${id}`,
      )!,
    card: () => document.querySelector<HTMLButtonElement>('.browser-task-card')!,
    async dispose() {
      await act(() => root.unmount());
      restore();
      dom.window.close();
      Object.assign(globalThis, prior);
    },
  };
}

test('the visible mini browser follows verified frames and ignores late images from a replaced tab or lease', async () => {
  const reads: {
    input: NativeBrowserTaskFrameRequest;
    resolve: (frame: NativeBrowserTaskFrame | null) => void;
  }[] = [];
  const f = await fixture(
    'completed',
    undefined,
    (input) => new Promise((resolve) => reads.push({ input, resolve })),
  );
  try {
    const card = f.card();
    const src = () => card.querySelector('img')?.getAttribute('src');
    const pointer = () => card.querySelector<HTMLElement>('.browser-task-pointer');
    const first = { jpeg: '/9j/AQ==', cursor: { x: 0.25, y: 0.5, phase: 'press' as const } };
    expect(reads).toHaveLength(0);
    await f.visible(true);
    expect(reads[0]!.input).toEqual({
      id: 'target',
      pageToken: 'token-target',
      sequence: 2,
      scope,
    });
    await act(async () => {
      await Bun.sleep(320);
    });
    expect(reads).toHaveLength(1);
    await f.flush(() => reads[0]!.resolve(first));
    expect(src()).toBe('data:image/jpeg;base64,/9j/AQ==');
    expect(pointer()?.style.left).toBe('25%');
    expect(pointer()?.style.top).toBe('50%');
    expect(pointer()?.dataset.phase).toBe('press');
    expect(pointer()?.textContent).toBe('');
    expect(pointer()?.querySelector('svg path')).not.toBeNull();
    await f.visible(false);
    await act(async () => {
      await Bun.sleep(320);
    });
    expect(reads).toHaveLength(1);
    await f.visible(true);
    await f.flush(() =>
      reads[1]!.resolve({ jpeg: '/9j/Ag==', cursor: { x: 0.9, y: 0.8, phase: 'type' } }),
    );
    expect(pointer()?.dataset.phase).toBe('type');
    expect(pointer()?.style.left).toBe('90%');
    expect(pointer()?.style.top).toBe('80%');
    expect(pointer()?.textContent).toBe('');
    expect(src()).toBe('data:image/jpeg;base64,/9j/Ag==');
    await act(async () => {
      await Bun.sleep(320);
    });
    expect(reads).toHaveLength(3);
    await f.update(page('earlier', 'agent', 3));
    expect(f.card()).toBe(card);
    expect(src()).toBeUndefined();
    await f.flush(() => reads[2]!.resolve(first));
    expect(pointer()).toBeNull();
    await f.visible(true);
    expect(reads[3]!.input).toEqual({
      id: 'earlier',
      pageToken: 'token-earlier',
      sequence: 3,
      scope,
    });
    await f.update(page('earlier', 'human', 3));
    await f.visible(true);
    await f.flush(() => reads[4]!.resolve({ jpeg: '/9j/Aw==' }));
    await f.flush(() => reads[3]!.resolve(first));
    await act(async () => {
      await Bun.sleep(320);
    });
    expect(src()).toBe('data:image/jpeg;base64,/9j/Aw==');
    expect(pointer()).toBeNull();
    expect(reads).toHaveLength(5);
    const finalImage = card.querySelector('img');
    await f.render(true, true);
    expect(card.disabled).toBe(true);
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('已完成');
    await f.render();
    await f.visible(true);
    expect(card.disabled).toBe(false);
    expect(card.querySelector('img')).toBe(finalImage);
    expect(reads).toHaveLength(5);
    await f.update({ ...page('earlier', 'human', 3), pageToken: 'different-document' });
    expect(src()).toBeUndefined();
    await f.visible(true);
    expect(reads[5]!.input.pageToken).toBe('different-document');
    await f.flush(() => reads[5]!.resolve(null));
    expect(card.parentElement?.dataset.result).toBe('true');
    await f.flush(() => card.click());
    expect(f.tab('earlier').getAttribute('aria-selected')).toBe('true');
  } finally {
    await f.dispose();
  }
});

test('the pointer follows the complete preview image and its removal never moves the viewport', async () => {
  let cursor: NativeBrowserTaskFrame['cursor'] = { x: 0.5, y: 0.85, phase: 'press' };
  const f = await fixture('completed', undefined, async () => ({ jpeg: '/9j/AQ==', cursor }));
  try {
    const card = f.card();
    const viewport = () => card.querySelector<HTMLElement>('.browser-task-viewport')!;
    await f.visible(true);
    const first = viewport();
    const image = first.querySelector('img');
    const pointer = first.querySelector<HTMLElement>('.browser-task-pointer')!;
    expect(pointer.style.top).toBe('85%');
    expect(pointer.parentElement).toBe(image!.parentElement);
    expect(first.style.top).toBe('');
    expect(first.style.transform).toBe('');
    cursor = undefined;
    await f.update(page('target', 'human', 2));
    await f.visible(true);
    expect(viewport()).toBe(first);
    expect(first.querySelector('img')).toBe(image);
    expect(first.querySelector('.browser-task-pointer')).toBeNull();
    expect(first.style.top).toBe('');
    expect(first.style.transform).toBe('');
    await f.update({ ...page('target', 'human', 2), pageToken: 'new-page' });
    await f.visible(true);
    expect(viewport()).not.toBe(first);
    expect(viewport().style.transform).toBe('');
  } finally {
    await f.dispose();
  }
});

test('one card follows the newest exact task tab across progress and release, with no implicit navigation', async () => {
  const f = await fixture();
  try {
    const card = f.card();
    expect(document.querySelectorAll('.browser-task-card')).toHaveLength(1);
    const header = card.querySelector('.browser-task-bar')!;
    expect(header.firstElementChild?.matches('.browser-task-surface')).toBe(true);
    expect(header.textContent).toBe('内置浏览器');
    expect(header.querySelector('bdi, canvas, .browser-task-site-icon')).toBeNull();
    expect(card.querySelector('.browser-task-caption bdi')?.textContent).toBe('Page target');
    expect(card.querySelector('.browser-task-viewport')?.getAttribute('aria-hidden')).toBe('true');
    const status = card.querySelector('.browser-task-status')!;
    expect(status.textContent).toBe('Agent 正在操作');
    expect(card.getAttribute('data-state')).toBe('running');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.childElementCount).toBe(0);
    expect(card.querySelector('.browser-task-surface')?.textContent).toBe('内置浏览器');
    expect(card.getAttribute('aria-label')).toBe('在内置浏览器中查看 Page target');
    expect(f.tab('manual').getAttribute('aria-selected')).toBe('true');
    expect(f.tab('target').getAttribute('aria-description')).toBe('Agent 正在操作');
    const heading = card.nextElementSibling!.querySelector('.conversation-trace-trigger')!;
    expect(heading).not.toBeNull();
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(
      card.closest(
        '.conversation-trace,.agent-turn-content,.conversation-trace-process,[data-slot="trace"]',
      ),
    ).toBeNull();
    const tool = heading.querySelector('svg')!;
    expect(tool).not.toBeNull();
    expect(tool.innerHTML).toBe(f.tab('target').querySelector('svg')!.innerHTML);
    expect(heading.textContent).toBe('浏览器操作 · 进行中');
    const summary = document.querySelector<HTMLButtonElement>('button.agent-turn-summary')!;
    expect(summary).not.toBeNull();
    for (const expanded of [false, true, false]) {
      if (summary.getAttribute('aria-expanded') !== String(expanded))
        await f.flush(() => summary.click());
      expect(summary.getAttribute('aria-expanded')).toBe(String(expanded));
      expect(f.card()).toBe(card);
      expect(f.card().nextElementSibling?.querySelector('.conversation-trace-trigger')).toBe(
        heading,
      );
      expect(document.querySelectorAll('.browser-task .conversation-trace-trigger')).toHaveLength(
        1,
      );
      expect(document.querySelectorAll('.browser-task-card')).toHaveLength(1);
    }
    await f.flush(() => card.click());
    expect(f.tab('target').getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('session-tabs')?.getAttribute('aria-hidden')).toBe('false');
    expect(card.querySelector('.browser-panel-notice')?.textContent).toBe(
      '浏览器已在侧边面板中打开',
    );
    const original = f.tab('target');
    const icon = Buffer.alloc(1024, 24).toString('base64');
    await f.update({ ...page('target', 'agent', 2), siteIconPixels: icon });
    expect(original.querySelector('.session-tab-control-icon')).not.toBeNull();
    expect(original.querySelector('canvas')).toBeNull();
    await f.update({ ...page('target', 'revoking', 2), siteIconPixels: icon });
    expect(card.getAttribute('aria-description')).toBe('进行中');
    expect(status.textContent).toBe('Agent 正在操作');
    await f.update({ ...page('target', 'human', 2), siteIconPixels: icon });
    expect(f.tab('target')).toBe(original);
    expect(original.querySelector('.session-tab-control-icon')).toBeNull();
    expect(original.querySelector('.session-tab-site-icon canvas')).not.toBeNull();
    expect(header.querySelector('canvas')).toBeNull();
    expect(original.hasAttribute('aria-description')).toBe(false);
    expect(f.pixels).toContain(24);
    expect(f.card()).toBe(card);
    expect(card.getAttribute('aria-description')).toBe('已完成');
    expect(card.querySelector('.browser-task-status')).toBe(status);
    expect(status.textContent).toBe('已完成');
    expect(card.getAttribute('data-state')).toBe('completed');
    expect(status.childElementCount).toBe(0);
    await f.flush(() =>
      f
        .tab('manual')
        .dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 })),
    );
    expect(f.tab('manual').getAttribute('aria-selected')).toBe('true');
    await f.flush(() => card.click());
    expect(f.tab('target')).toBe(original);
    expect(original.getAttribute('aria-selected')).toBe('true');
    expect(f.requests.every((r) => r.action === 'state' || r.action === 'present')).toBe(true);
    expect(f.menus).toHaveLength(0);
  } finally {
    await f.dispose();
  }
});

test('dismissing a live page keeps its preview and exact target, then closing a released page leaves an inert record', async () => {
  let frames = 0;
  const f = await fixture('completed', undefined, async () => {
    frames++;
    return { jpeg: '/9j/AQ==' };
  });
  try {
    const card = f.card();
    await f.render(true);
    expect(f.card().disabled).toBe(true);
    await f.flush(() => f.card().click());
    expect(f.tab('manual').getAttribute('aria-selected')).toBe('true');
    await f.render(false);
    await f.flush(() => f.card().click());
    const close = (id: string) =>
      document.querySelector<HTMLButtonElement>(`[aria-label="关闭标签页：Page ${id}"]`)!.click();
    await f.flush(() => close('earlier'));
    expect(f.card().querySelector('.browser-task-caption bdi')?.textContent).toBe('Page target');
    expect(f.card().getAttribute('aria-description')).toBe('进行中');
    await f.flush(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="移至后台：Page target"]')!.click(),
    );
    expect(f.close).toEqual(['earlier']);
    expect(f.tab('target')).toBeUndefined();
    expect(f.tab('manual').getAttribute('aria-selected')).toBe('true');
    expect(f.card()).toBe(card);
    expect(card.getAttribute('aria-label')).toBe('恢复后台网页 Page target');
    await f.visible(true);
    expect(card.querySelector('img')).not.toBeNull();
    await f.render(true);
    expect(card.disabled).toBe(true);
    await f.render();
    expect(f.tab('target')).toBeUndefined();
    await f.update(page('target', 'human', 2));
    await f.visible(true);
    expect(card.getAttribute('aria-description')).toBe('已完成');
    expect(card.textContent).toContain('内置浏览器');
    expect(f.tab('target')).toBeUndefined();
    const finalImage = card.querySelector('img');
    const reads = frames;
    await f.flush(() => card.click());
    expect(f.tab('target').getAttribute('aria-selected')).toBe('true');
    await f.flush(() => close('target'));
    expect(f.close).toEqual(['earlier', 'target']);
    expect(f.card()).toBe(card);
    expect(card.disabled).toBe(true);
    expect(card.hasAttribute('aria-controls')).toBe(false);
    expect(card.querySelector('.browser-task-bar')?.textContent).not.toContain('已关闭');
    expect(card.querySelector('.browser-task-surface')?.textContent).toBe('内置浏览器');
    expect(card.title).toBe('网页已关闭');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('已完成');
    expect(card.querySelector('img')).toBe(finalImage);
    await f.visible(true);
    await f.flush(() => card.click());
    expect(frames).toBe(reads);
    expect(f.tab('target')).toBeUndefined();
    expect(f.tab('manual').getAttribute('aria-selected')).toBe('true');
    expect(window.localStorage.getItem('kite.browserCards:session')).toBe(JSON.stringify([turnId]));
    expect(f.requests.some((r) => ['grant', 'navigate', 'reload'].includes(r.action))).toBe(false);
  } finally {
    await f.dispose();
  }
});

test('one card recovers all dismissed task tabs and selects the latest one without exposing unrelated tabs', async () => {
  const f = await fixture('running');
  try {
    const card = f.card();
    const dismiss = (id: string) =>
      f.flush(() =>
        document.querySelector<HTMLButtonElement>(`[aria-label="移至后台：Page ${id}"]`)!.click(),
      );
    await f.flush(() => card.click());
    await dismiss('target');
    await f.update(page('target', 'human', 2));
    await f.update(page('earlier', 'agent', 3));
    await dismiss('earlier');
    expect(f.tab('target')).toBeUndefined();
    expect(f.tab('earlier')).toBeUndefined();
    expect(f.close).toEqual([]);
    expect(f.card()).toBe(card);
    expect(card.getAttribute('aria-label')).toBe('恢复后台网页 Page earlier');
    await f.flush(() => card.click());
    expect(f.tab('earlier').getAttribute('aria-selected')).toBe('true');
    expect(f.tab('target').getAttribute('aria-selected')).toBe('false');
    expect(f.tab('manual').getAttribute('aria-selected')).toBe('false');
    expect(window.sessionStorage.length).toBe(0);
    expect(f.requests.every((r) => r.action === 'state' || r.action === 'present')).toBe(true);
  } finally {
    await f.dispose();
  }
});

test('a retained handoff stays in progress and an unknown release shows the unresolved outcome', async () => {
  const f = await fixture();
  try {
    const card = f.card();
    const human = page('target', 'human', 2);
    await f.update({ ...human, control: { ...human.control!, browserId: 'agent' } });
    expect(card.getAttribute('aria-description')).toBe('进行中');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('进行中');
    await f.update(page('target', 'unknown', 2));
    expect(card.getAttribute('aria-description')).toBe('结果未知');
    expect(card.textContent).not.toContain('已完成');
    await f.update(human);
    expect(f.card()).toBe(card);
    expect(card.getAttribute('aria-description')).toBe('已完成');
  } finally {
    await f.dispose();
  }
});

test('a tab handoff does not show a released page as active again while checking the next tab', async () => {
  const f = await fixture('running');
  try {
    const card = f.card();
    const status = card.querySelector('.browser-task-status')!;
    await f.update(page('target', 'human', 2));
    expect(status.textContent).toBe('进行中');
    await f.render(true);
    expect(status.textContent).toBe('进行中');
    await f.render(false, true);
    expect(status.textContent).toBe('进行中');
    await f.update(page('earlier', 'agent', 3));
    expect(f.card()).toBe(card);
    expect(status.textContent).toBe('Agent 正在操作');
    expect(card.getAttribute('aria-label')).toBe('在内置浏览器中查看 Page earlier');
  } finally {
    await f.dispose();
  }
});

test('a pending receipt cannot flash an unknown or completed label during live browser work', async () => {
  const f = await fixture();
  try {
    const card = f.card();
    await f.render(false, true);
    expect(card.getAttribute('aria-description')).toBe('进行中');
    await f.render(true, true);
    await f.update(page('target', 'human', 2));
    expect(card.getAttribute('aria-description')).toBe('进行中');
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('Agent 正在操作');
    expect(card.hasAttribute('data-live')).toBe(false);
    await f.render(false, true);
    expect(card.querySelector('.browser-task-status')?.textContent).toBe('Agent 正在操作');
    await f.render();
    expect(f.card()).toBe(card);
    expect(card.getAttribute('aria-description')).toBe('已完成');
  } finally {
    await f.dispose();
  }
});

for (const [result, terminal, status] of [
  ['running', undefined, '进行中'],
  ['unknown', undefined, '结果未知'],
  ['failed', 'failed', '未完成'],
  ['cancelled', undefined, '已停止'],
  ['completed', 'cancelled', '已停止'],
] as const)
  test(`released browser with ${result} action and ${terminal ?? 'no'} terminal shows ${status}`, async () => {
    const f = await fixture(result, terminal);
    try {
      await f.update(page('target', 'human', 2));
      expect(f.card().querySelector('.browser-task-status')?.textContent).toBe(status);
      expect(f.card().disabled).toBe(false);
    } finally {
      await f.dispose();
    }
  });

for (const phase of ['armed', 'acquiring', 'agent', 'revoking', 'human', 'unknown'] as const)
  test(`ordinary tab during ${phase} has neither Agent actions nor a snapshot picker`, async () => {
    const f = await fixture();
    try {
      await f.update(page('target', phase, 2));
      await f.flush(() => f.card().click());
      const active = document.querySelector('[role="tabpanel"][data-state="active"]')!;
      expect(
        active.querySelector(
          '[aria-label="浏览器控制"],[aria-label="指向注释"],.native-browser-annotations',
        ),
      ).toBeNull();
      expect(active.querySelector<HTMLInputElement>('.native-browser-address')!.readOnly).toBe(
        phase === 'revoking' || phase === 'unknown',
      );
      expect(!!f.tab('target').querySelector('.session-tab-control-icon')).toBe(
        ['acquiring', 'agent'].includes(phase),
      );
      await f.flush(() =>
        active.querySelector<HTMLButtonElement>('[aria-label="页面选项"]')!.click(),
      );
      expect(f.menus.at(-1)?.items.map(({ action }) => action)).toEqual(
        phase === 'human'
          ? ['back', 'forward', 'reload', 'allowPopup']
          : ['back', 'forward', 'reload'],
      );
    } finally {
      await f.dispose();
    }
  });

test('a cancelled turn waits for the original browser receipt before showing a stopped or uncertain result', async () => {
  for (const [result, label] of [
    ['unknown', '结果未知'],
    ['cancelled', '已停止'],
  ] as const) {
    const f = await fixture(result, 'cancelled');
    try {
      await f.render(false, true);
      const card = f.card();
      await f.update(page('target', 'human', 2));
      expect(card.querySelector('.browser-task-status')?.textContent).toBe('进行中');
      await f.render();
      expect(f.card()).toBe(card);
      expect(card.querySelector('.browser-task-status')?.textContent).toBe(label);
    } finally {
      await f.dispose();
    }
  }
});
