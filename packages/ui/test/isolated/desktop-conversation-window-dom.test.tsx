import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  Conversation as ConversationType,
  ReadingState,
} from '../../src/desktop/Conversation';
import type { Message } from '../../src/desktop/types';

type Props = ComponentProps<typeof ConversationType>;
let Conversation: typeof ConversationType;
const messages = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `u-${index}`,
    role: 'user',
    text: `History #${index} marker.`,
    settled: true,
  }));

async function fixture(count = 220, holdAnimationFrames = false) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const original = new Map<string, PropertyDescriptor | undefined>();
  const resizeObservers = new Set<ResizeObserverStub>();
  class ResizeObserverStub {
    readonly callback: ResizeObserverCallback;
    readonly targets = new Set<Element>();
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      this.targets.add(target);
      resizeObservers.add(this);
    }
    unobserve(target: Element) {
      this.targets.delete(target);
    }
    disconnect() {
      this.targets.clear();
      resizeObservers.delete(this);
    }
  }
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    ResizeObserver: ResizeObserverStub,
    requestAnimationFrame: holdAnimationFrames
      ? (): number => 1
      : dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: holdAnimationFrames
      ? (): void => {}
      : dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const host = dom.window.document.getElementById('root')!;
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-conversation-entry-key]')];
  const rowHeight = () => 30;
  let viewportHeight = 100;
  let viewportWidth = 800;
  if (holdAnimationFrames) {
    dom.window.requestAnimationFrame = () => 1;
    dom.window.cancelAnimationFrame = () => {};
  }
  const directRows = () => Array.from(host.querySelector('.reading-column')?.children ?? []);
  const occupied = (row: Element) =>
    (row.getAttribute('aria-hidden') === 'true' &&
      Number.parseFloat((row as HTMLElement).style.height)) ||
    rowHeight();
  const isViewport = (node: HTMLElement) => node.classList.contains('conversation-viewport');
  const scrollPositions = new WeakMap<HTMLElement, number>();
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    scrollTo: {
      configurable: true,
      value(options: ScrollToOptions) {
        this.scrollTop = options.top ?? this.scrollTop;
      },
    },
    clientHeight: {
      configurable: true,
      get() {
        return isViewport(this) ? viewportHeight : 0;
      },
    },
    clientWidth: { configurable: true, get: () => viewportWidth },
    scrollHeight: {
      configurable: true,
      get() {
        return isViewport(this) ? directRows().reduce((size, row) => size + occupied(row), 0) : 0;
      },
    },
    scrollTop: {
      configurable: true,
      get() {
        return scrollPositions.get(this) ?? 0;
      },
      set(value: number) {
        scrollPositions.set(
          this,
          isViewport(this)
            ? Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight))
            : value,
        );
      },
    },
  });
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const viewport = host.querySelector<HTMLElement>('.conversation-viewport');
    const all = directRows();
    const index = all.indexOf(this);
    const top =
      index >= 0
        ? all.slice(0, index).reduce((size, row) => size + occupied(row), 0) -
          (viewport?.scrollTop ?? 0)
        : this.classList.contains('reading-column')
          ? -(viewport?.scrollTop ?? 0)
          : 0;
    const height = isViewport(this) ? viewportHeight : index >= 0 ? rowHeight() : 0;
    return {
      x: 0,
      y: top,
      top,
      bottom: top + height,
      left: 0,
      right: 800,
      width: 800,
      height,
      toJSON() {},
    };
  };
  Conversation ??= (await import('../../src/desktop/Conversation')).Conversation;
  const root = createRoot(host);
  let identity = 0;
  let saved: ReadingState | undefined;
  const props: Props = {
    messages: messages(count),
    loading: false,
    connected: true,
    selected: true,
    preserveReadingAnchor: true,
    saveReading(value) {
      saved = structuredClone(value);
    },
    renderMessageContent: (message) => <p>{message.text}</p>,
  };
  const render = (update: Partial<Props> = {}) =>
    act(async () => {
      Object.assign(props, update);
      root.render(<Conversation key={identity} {...props} />);
    });
  const viewport = () => host.querySelector<HTMLElement>('.conversation-viewport')!;
  return {
    dom,
    host,
    rows,
    render,
    viewport,
    setViewportHeight(height: number) {
      viewportHeight = height;
    },
    setViewportWidth(width: number) {
      viewportWidth = width;
    },
    resize() {
      for (const observer of resizeObservers)
        observer.callback(
          [...observer.targets].map((target) => ({
            target,
            contentRect: new dom.window.DOMRect(0, 0, 800, target.clientHeight),
          })) as ResizeObserverEntry[],
          observer as unknown as ResizeObserver,
        );
    },
    get saved() {
      return saved;
    },
    row: (key: string) => rows().find((row) => row.dataset.conversationEntryKey === key),
    async scroll(top: number) {
      viewport().scrollTop = top;
      await act(async () =>
        viewport().dispatchEvent(new dom.window.Event('scroll', { bubbles: true })),
      );
    },
    async selectAll() {
      await act(async () =>
        viewport().dispatchEvent(
          new dom.window.KeyboardEvent('keydown', {
            key: 'a',
            ctrlKey: true,
            bubbles: true,
          }),
        ),
      );
      return dom.window.document.getSelection()!.toString();
    },
    async unmount() {
      await act(async () => root.render(null));
    },
    async reopen(initialReading = saved, changes: Partial<Props> = {}) {
      identity++;
      await render({ ...changes, initialReading });
    },
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('message navigation uses every input identity and preserves delivery handoff', async () => {
  const f = await fixture(140);
  const navigation = () => f.host.querySelector('nav[aria-label="会话消息导航"]');
  const markers = () => [...(navigation()?.querySelectorAll('button') ?? [])];
  const current = () => navigation()?.querySelector<HTMLButtonElement>('[aria-current="location"]');
  const click = (button: HTMLButtonElement) => act(async () => button.click());
  try {
    await f.render({ messageNavigation: true });
    expect(markers()).toHaveLength(140);
    expect(current()?.title).toContain('History #139 marker.');
    const target = markers()[110]!;
    await click(target);
    expect(current()).toBe(target);
    expect(f.row('u-110')!.getBoundingClientRect().top).toBe(12);
    expect(f.host.querySelector('.jump-latest')).toBeTruthy();
    await f.scroll(0);

    expect(markers()).toHaveLength(140);
    expect(markers()[110]).toBe(target);
    expect(current()?.title).toContain('History #0 marker.');
    await click(f.host.querySelector<HTMLButtonElement>('.jump-latest')!);
    expect(markers()).toHaveLength(140);

    const history = messages(140);
    const pending: Message = {
      id: 'local',
      presentationKey: 'send',
      role: 'user',
      text: 'History #139 marker.',
      settled: false,
      delivery: 'sending',
    };
    await f.render({
      messages: [
        ...history,
        pending,
        { ...pending, id: 'guidance', presentationKey: 'guidance', inputKind: 'input.steer' },
      ],
    });
    const outgoing = markers().at(-1)!;
    expect(markers()).toHaveLength(141);
    expect(outgoing).not.toBe(markers().at(-2));
    await f.render({
      messages: [...history, { ...pending, id: 'saved', settled: true, delivery: undefined }],
    });
    expect(markers().at(-1)).toBe(outgoing);
    expect(markers()).toHaveLength(141);
    expect(current()).toBe(outgoing);
    f.resize();
    expect(f.viewport().scrollTop).toBe(f.viewport().scrollHeight - f.viewport().clientHeight);

    await f.render({ loading: true });
    expect(navigation()).toBeNull();
    await f.render({ loading: false, messages: [] });
    expect(navigation()).toBeNull();
    await f.render({ messages: messages(1) });
    expect(navigation()).toBeNull();
    f.setViewportHeight(20);
    await act(async () => f.resize());
    expect(markers()).toHaveLength(1);
    f.setViewportHeight(100);
    await act(async () => f.resize());
    expect(navigation()).toBeNull();
  } finally {
    await f.close();
  }
});

test('scrolling overflowing message markers keeps the transcript and highlight in place', async () => {
  const f = await fixture(140);
  try {
    await f.render({ messageNavigation: true });
    const list = f.host.querySelector<HTMLElement>('.conversation-marker-list')!;
    expect(list.classList.contains('scroll-fade-y')).toBe(true);
    const markers = [...list.querySelectorAll('button')];
    expect(list.closest('nav')!.querySelectorAll('button')).toHaveLength(markers.length);
    let markerScroll = 0;
    Object.defineProperties(list, {
      clientHeight: { value: 120 },
      scrollHeight: { value: markers.length * 10 },
      scrollTop: {
        get: () => markerScroll,
        set: (value) => {
          markerScroll = Math.max(0, Math.min(value, markers.length * 10 - list.clientHeight));
        },
      },
    });
    markers.forEach((marker, index) => {
      Object.defineProperties(marker, {
        offsetTop: { value: index * 10 },
        offsetHeight: { value: 10 },
      });
    });
    await act(async () => f.resize());
    expect(list.scrollTop).toBe(1280);
    const transcriptTop = f.viewport().scrollTop;
    await act(async () => {
      list.scrollTop = 0;
      list.dispatchEvent(new f.dom.window.Event('scroll'));
    });
    expect(list.scrollTop).toBe(0);
    expect(f.viewport().scrollTop).toBe(transcriptTop);
    expect(markers.at(-1)!.getAttribute('aria-current')).toBe('location');
    await act(async () => markers[1]!.click());
    expect(markers[1]!.getAttribute('aria-current')).toBe('location');
    expect(f.row('u-1')!.getBoundingClientRect().top).toBe(12);
  } finally {
    await f.close();
  }
});

test('the complete timeline keeps its visible anchor through an update and a reopen', async () => {
  const f = await fixture(140);
  try {
    await f.render();
    expect(f.rows().length).toBeLessThan(140);
    expect(f.row('u-139')).toBeDefined();
    await f.selectAll();
    expect(f.rows()).toHaveLength(140);
    expect(f.host.querySelector('[data-history-placeholder]')).toBeNull();
    expect(f.viewport().scrollTop).toBe(f.viewport().scrollHeight - f.viewport().clientHeight);
    await f.scroll(1507);
    const anchor = f.row('u-50')!;
    expect(anchor.getBoundingClientRect().top).toBe(-7);
    const viewport = f.viewport();
    const viewportBounds = viewport.getBoundingClientRect.bind(viewport);
    let viewportReads = 0;
    viewport.getBoundingClientRect = () => {
      viewportReads++;
      return viewportBounds();
    };
    await f.render({ initialPresentationPending: true });
    expect(viewportReads).toBe(0);
    await f.render({
      initialPresentationPending: false,
      messages: [
        { id: 'inserted', role: 'assistant', text: 'Earlier message', settled: true },
        ...messages(141),
      ],
    });
    expect(f.row('u-50')).toBe(anchor);
    expect(anchor.getBoundingClientRect().top).toBe(-7);
    expect(f.rows()).toHaveLength(142);
    await f.unmount();
    expect(f.saved?.anchor).toEqual({ entryKey: 'u-50', offset: -7 });
    await f.reopen();
    expect(f.rows()).toHaveLength(142);
    expect(f.row('u-50')?.getBoundingClientRect().top).toBe(-7);
    await act(async () => f.host.querySelector<HTMLButtonElement>('.jump-latest')!.click());
    expect(f.viewport().scrollTop).toBe(f.viewport().scrollHeight - f.viewport().clientHeight);
    const selected = await f.selectAll();
    expect(selected).toContain('History #0 marker.');
    expect(selected).toContain('History #140 marker.');
  } finally {
    await f.close();
  }
});
test('a measured long history opens around the saved reader and preserves full text selection', async () => {
  const count = 280;
  const f = await fixture(count, true);
  const reading: ReadingState = {
    top: 4507,
    follow: false,
    expanded: {},
    anchor: { entryKey: 'u-150', offset: -7 },
    rowLayout: {
      width: 800,
      viewportHeight: 100,
      columnTop: 0,
      pixelRatio: f.dom.window.devicePixelRatio,
      keys: messages(count).map(({ id }) => id),
      offsets: Array.from({ length: count }, (_, index) => index * 30),
      heights: Array.from({ length: count }, () => 30),
      rowEnd: count * 30,
    },
  };
  try {
    await f.render({ messageNavigation: true });
    await f.reopen(reading, { messages: messages(count + 1) });
    expect(f.rows().length).toBeLessThan(30);
    expect(f.row('u-150')?.getBoundingClientRect().top).toBe(-7);
    expect(f.row('u-280')?.previousElementSibling?.getAttribute('aria-hidden')).toBe('true');
    expect(f.host.querySelector('[aria-label^="第 270 条"]')).not.toBeNull();
    await act(async () =>
      (f.host.querySelector('[aria-label^="第 270 条"]') as HTMLButtonElement).click(),
    );
    expect(f.row('u-269')?.getBoundingClientRect().top).toBe(12);
    expect(f.rows().length).toBeLessThan(30);
    const selection = await f.selectAll();
    expect(selection).toContain('History #0 marker.');
    expect(selection).toContain('History #279 marker.');
    expect(selection).toContain('History #280 marker.');
    expect(f.rows()).toHaveLength(count + 1);
    await f.unmount();
    f.setViewportWidth(700);
    await f.reopen(reading);
    expect(f.rows()).toHaveLength(count + 1);
    expect(f.row('u-150')?.getBoundingClientRect().top).toBe(-7);
  } finally {
    await f.close();
  }
});

test('an in-progress return stages the saved rows and immediately follows its fresh tail', async () => {
  const f = await fixture(280, true);
  const history = messages(280);
  const appended = messages(281).at(-1)!;
  const turnActivity = { turnId: 'original-active-run', status: 'running' as const };
  const live = (text: string): Message => ({
    role: 'assistant',
    id: 'original-active-reply',
    turnId: turnActivity.turnId,
    settled: false,
    text,
  });
  try {
    await f.render({ messages: [...history, live('Already displayed first chunk')], turnActivity });
    await f.selectAll();
    const keys = Array.from(
      f.host.querySelectorAll<HTMLElement>('[data-conversation-layout-row]'),
      ({ dataset }) => dataset.conversationLayoutRow!,
    );
    expect(keys.length).toBeGreaterThan(280);
    const reading: ReadingState = {
      top: keys.length * 30 - 100,
      follow: true,
      expanded: {},
      rowLayout: {
        width: 800,
        viewportHeight: 100,
        columnTop: 0,
        pixelRatio: f.dom.window.devicePixelRatio,
        keys,
        offsets: keys.map((_, index) => index * 30),
        heights: keys.map(() => 30),
        rowEnd: keys.length * 30,
      },
    };
    await f.unmount();
    await f.reopen(reading, {
      messages: [...history, live('Latest text saved while away'), appended],
    });
    expect(f.rows().length).toBeLessThan(30);
    expect(f.host.textContent).toContain('Latest text saved while away');
    expect(f.host.textContent).toContain(appended.text);
    expect(f.host.textContent).not.toContain('Already displayed first chunk');
    expect(f.viewport().scrollTop).toBe(f.viewport().scrollHeight - f.viewport().clientHeight);
    await f.render({
      messages: [
        ...history,
        live('Latest text saved while away and streamed after return'),
        appended,
      ],
    });
    expect(f.host.textContent).toContain('streamed after return');
    expect(f.rows().length).toBeLessThan(30);
  } finally {
    await f.close();
  }
});

test('continuous history defers closed turn tools until expansion', async () => {
  const f = await fixture();
  let toolCalls = 0;
  const history = Array.from({ length: 20 }, (_, turn) => [
    { id: `question-${turn}`, role: 'user' as const, text: `Question #${turn}`, settled: true },
    ...Array.from({ length: 30 }, (_, step) => ({
      id: `tool:${turn}-${step}`,
      role: 'tool' as const,
      turnId: `run-${turn}`,
      toolName: 'files.read',
      presentation: 'exploration' as const,
      text: `Tool step ${step}`,
      status: 'completed' as const,
      settled: true,
    })),
    {
      id: `answer-${turn}`,
      role: 'assistant' as const,
      turnId: `run-${turn}`,
      text: `Answer #${turn} complete.`,
      finalReply: true,
      settled: true,
    },
  ]).flat();
  try {
    await f.render({
      messages: history,
      renderToolActivity(group) {
        toolCalls++;
        return <div data-host-tools="">Tool records {group.length}</div>;
      },
    });
    expect(history.length).toBeGreaterThan(100);
    await f.selectAll();
    expect(f.rows()).toHaveLength(40);
    expect(f.rows()[0]!.dataset.conversationEntryKey).toBe('question-0');
    expect(f.host.textContent).toContain('Answer #19 complete.');
    expect(toolCalls).toBe(0);
    expect(f.host.querySelector('[data-host-tools]')).toBeNull();
    const summary = f.host.querySelector<HTMLButtonElement>('.agent-turn-summary')!;
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    await act(async () => summary.click());
    expect(summary.getAttribute('aria-expanded')).toBe('true');
    expect(toolCalls).toBe(1);
    expect(f.host.querySelector('[data-host-tools]')!.textContent).toBe('Tool records 30');
  } finally {
    await f.close();
  }
});
