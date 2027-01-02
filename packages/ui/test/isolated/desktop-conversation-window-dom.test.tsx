import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, type ComponentProps, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  Conversation as ConversationType,
  ReadingState,
} from '../../src/desktop/Conversation';
import { OutputFiles } from '../../src/desktop/OutputFiles';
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
  Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'zh-CN' });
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
  Object.defineProperty(dom.window, 'ResizeObserver', {
    value: ResizeObserverStub,
    configurable: true,
  });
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
  let naturalRowHeight = 30;
  const rowHeight = (row: Element) =>
    row.querySelector('[data-fixture-outputs], .turn-output-files') ? 85.25 : naturalRowHeight;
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
    rowHeight(row);
  const readingColumnHeight = () => directRows().reduce((size, row) => size + occupied(row), 0);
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
        if (isViewport(this)) return viewportHeight;
        return this.classList.contains('reading-column') ? readingColumnHeight() : 0;
      },
    },
    clientWidth: { configurable: true, get: () => viewportWidth },
    offsetTop: {
      configurable: true,
      get() {
        const all = directRows();
        const index = all.indexOf(this);
        return index < 0 ? 0 : all.slice(0, index).reduce((size, row) => size + occupied(row), 0);
      },
    },
    offsetHeight: {
      configurable: true,
      get() {
        return directRows().includes(this) ? occupied(this) : 0;
      },
    },
    scrollHeight: {
      configurable: true,
      get() {
        return isViewport(this) ? readingColumnHeight() : 0;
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
    const height = isViewport(this) ? viewportHeight : index >= 0 ? rowHeight(this) : 0;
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
    setRowHeight(height: number) {
      naturalRowHeight = height;
    },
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
    // Earlier messages are prepended across frames. Measure marker scrolling
    // only once those commits can no longer move a following transcript.
    for (let frame = 0; frame < 16 && f.rows().length < markers.length; frame++)
      await act(async () => {
        await new Promise<number>((resolve) => f.dom.window.requestAnimationFrame(resolve));
      });
    expect(f.rows()).toHaveLength(markers.length);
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

test('a staged stopped Turn mounts its saved input when history expands without a scroll', async () => {
  const f = await fixture(0);
  const tail: Message[] = Array.from({ length: 6 }, (_, index) => ({
    id: `a-${index}`,
    role: 'assistant',
    text: `Saved segment ${index}.`,
    settled: true,
  }));
  const input: Message = {
    id: 'stopped-input',
    role: 'user',
    settled: true,
    text: 'Original input.',
  };
  try {
    f.setViewportHeight(250);
    await f.render({
      messages: tail,
      traceTurns: true,
      windowHistory: true,
      historyStart: 'unconfirmed',
    });
    const existing = f.host.querySelector('article[data-message-id="a-5"]');
    expect(existing).not.toBeNull();
    expect(f.viewport().scrollTop).toBe(0);
    await f.render({ messages: [...messages(35), input, ...tail], historyStart: 'included' });
    expect(f.row(input.id)?.textContent).toContain(input.text);
    expect(f.row(input.id)!.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(f.viewport().scrollTop).toBeGreaterThan(0);
    expect(f.host.querySelector('article[data-message-id="a-5"]')).toBe(existing);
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

test('an unchanged virtual window skips viewport measurement on a parent render', async () => {
  const f = await fixture(60, true);
  try {
    f.setViewportHeight(400);
    await f.render({ windowHistory: true });
    const viewport = f.viewport();
    let reads = 0;
    Object.defineProperty(viewport, 'clientHeight', {
      configurable: true,
      get() {
        reads++;
        return 400;
      },
    });
    await f.render();
    expect(reads).toBe(0);
    await f.render({ messages: messages(61) });
    expect(reads).toBeGreaterThan(0);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - 400);
  } finally {
    await f.close();
  }
});

test('ordinary desktop history reserves all read row heights before the first wheel', async () => {
  const f = await fixture(60);
  try {
    f.setViewportHeight(400);
    await f.render({ windowHistory: true });
    const viewport = f.viewport();
    const total = viewport.scrollHeight;
    expect(f.row('u-0')).toBeUndefined();
    expect(f.rows().length).toBeLessThan(30);
    expect(total).toBe(60 * 30);

    await act(async () =>
      viewport.dispatchEvent(new f.dom.window.WheelEvent('wheel', { deltaY: -450, bubbles: true })),
    );
    await f.scroll(viewport.scrollTop - 450);
    const anchor = f.row('u-41')!;
    const offset = anchor.getBoundingClientRect().top;
    expect(viewport.scrollHeight).toBe(total);

    await f.render({ messages: messages(61) });
    expect(viewport.scrollHeight).toBe(total + 30);
    expect(anchor.getBoundingClientRect().top).toBe(offset);
  } finally {
    await f.close();
  }
});

test('a few tall turns enter the viewport window at their measured heights and keep the reader', async () => {
  const f = await fixture(12);
  try {
    f.setRowHeight(500);
    await f.render({ windowHistory: true });
    await f.scroll(2035);
    const anchor = f.row('u-4')!;
    expect(anchor.getBoundingClientRect().top).toBe(-35);
    expect(f.rows().length).toBeLessThan(12);

    await act(() => f.resize());
    expect(f.row('u-4')).toBe(anchor);
    expect(anchor.getBoundingClientRect().top).toBe(-35);
    expect(f.viewport().scrollHeight).toBe(6000);
    expect(f.row('u-0')).toBeUndefined();
    expect(f.row('u-11')).toBeUndefined();

    f.setViewportWidth(700);
    f.setViewportHeight(175);
    await act(() => f.resize());
    expect(anchor.getBoundingClientRect().top).toBe(-35);
    expect(f.viewport().scrollHeight).toBe(6000);
    await f.scroll(f.viewport().scrollHeight);
    expect(f.row('u-11')?.getBoundingClientRect().bottom).toBe(175);
    expect(await f.selectAll()).toContain('History #0 marker.');
  } finally {
    await f.close();
  }
});

test('a measured desktop window preserves total height while mounting different rows', async () => {
  const count = 220;
  const history = messages(count);
  const f = await fixture(count);
  try {
    await f.reopen(
      {
        top: count * 30 - 100,
        follow: true,
        expanded: {},
        rowLayout: {
          width: 800,
          viewportHeight: 100,
          columnTop: 0,
          pixelRatio: f.dom.window.devicePixelRatio,
          keys: history.map(({ id }) => id),
          offsets: history.map((_, index) => index * 30),
          heights: history.map(() => 30),
          rowEnd: count * 30,
        },
      },
      { windowHistory: true },
    );
    const total = f.viewport().scrollHeight;
    expect(total).toBe(count * 30);
    for (const top of [3000, 0, total]) {
      await f.scroll(top);
      expect(f.viewport().scrollHeight).toBe(total);
      expect(f.rows().length).toBeLessThan(30);
    }
    await f.scroll(2980);
    const spacer = f.host.querySelector('.reading-column > [aria-hidden="true"]')!;
    const before = spacer.getAttribute('style');
    await f.scroll(3010);
    expect(f.host.querySelector('.reading-column > [aria-hidden="true"]')).toBe(spacer);
    expect(spacer.getAttribute('style')).not.toBe(before);
    const anchor = f.row('u-100');
    expect(anchor?.getBoundingClientRect().top).toBe(-10);
    f.setViewportWidth(700);
    await act(async () => f.resize());
    expect(f.viewport().scrollHeight).toBe(total);
    expect(anchor?.getBoundingClientRect().top).toBe(-10);
  } finally {
    await f.close();
  }
});

test('the active viewport sheds rows in both directions and still selects the complete history', async () => {
  const f = await fixture(220);
  try {
    await f.render({
      windowHistory: true,
      forkDivider: { afterMessageId: 'u-120' },
    });
    expect(f.row('u-219')).toBeTruthy();
    expect(f.row('u-0')).toBeUndefined();
    expect(f.rows().length).toBeLessThan(30);
    await f.scroll(0);
    expect(f.row('u-0')).toBeTruthy();
    expect(f.row('u-219')).toBeUndefined();
    expect(f.rows().length).toBeLessThan(30);
    await f.scroll(f.viewport().scrollHeight);
    expect(f.row('u-219')).toBeTruthy();
    expect(f.row('u-0')).toBeUndefined();
    const allText = await f.selectAll();
    expect(allText).toContain('History #0 marker.');
    expect(allText).toContain('History #219 marker.');
    const { document } = f.dom.window;
    const selection = document.getSelection()!;
    const changed = () =>
      act(async () => document.dispatchEvent(new f.dom.window.Event('selectionchange')));
    await changed();
    const retained = selection.toString();
    expect([...retained.matchAll(/History #\d+ marker\./g)].map(([text]) => text)).toEqual(
      messages(220).map((message) => message.text),
    );
    expect(f.host.querySelector('[data-fork-divider]')).toBeTruthy();
    selection.removeAllRanges();
    await changed();
    expect(f.rows().length).toBeLessThan(30);
    await f.scroll(0);
    expect(f.row('u-0')).toBeTruthy();
    expect(f.row('u-219')).toBeUndefined();
    expect(f.rows().length).toBeLessThan(30);
    const outside = document.createElement('p');
    outside.textContent = 'Other panel';
    document.body.append(outside);
    await f.selectAll();
    expect(f.rows()).toHaveLength(220);
    selection.selectAllChildren(outside);
    await changed();
    expect(selection.toString()).toBe('Other panel');
    expect(f.rows().length).toBeLessThan(30);
  } finally {
    await f.close();
  }
});

test('a cold suffix opens at the scroll end once it fills the viewport, before the final prepend', async () => {
  const f = await fixture(10, true);
  const history = messages(10);
  try {
    await f.render({
      messages: history.slice(-3),
      windowHistory: true,
      historyStart: 'unconfirmed',
      earlierHistoryPending: true,
    });
    const viewport = f.viewport();
    const tail = f.row('u-9');
    expect(viewport.scrollTop).toBe(0);
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(true);
    expect(tail?.getBoundingClientRect().bottom).toBe(90);
    await f.render({ messages: history.slice(-7) });
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(viewport.scrollTop).toBe(110);
    expect(f.row('u-9')).toBe(tail);
    expect(f.row('u-9')?.getBoundingClientRect().bottom).toBe(100);
    await f.render({ messages: history, historyStart: 'included', earlierHistoryPending: false });
    expect(viewport.scrollTop).toBe(200);
    expect(f.row('u-9')).toBe(tail);
    expect(f.row('u-9')?.getBoundingClientRect().bottom).toBe(100);

    await f.unmount();
    await f.reopen();
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(f.row('u-9')?.getBoundingClientRect().bottom).toBe(100);

    await f.render({ messages: messages(11) });
    expect(f.viewport().scrollTop).toBe(230);
    expect(f.row('u-10')?.getBoundingClientRect().bottom).toBe(100);

    await f.reopen({ top: 0, follow: false, expanded: {} });
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(false);
  } finally {
    await f.close();
  }
});

test('a complete first page starts at its natural top on open and return', async () => {
  const f = await fixture(1, true);
  try {
    await f.render({ windowHistory: true, historyStart: 'included', retainedPresentation: true });
    expect(f.row('u-0')?.getBoundingClientRect().top).toBe(0);
    await f.unmount();
    await f.reopen();
    expect(f.row('u-0')?.getBoundingClientRect().top).toBe(0);
  } finally {
    await f.close();
  }
});

test('a paginated history that fits opens from the top when its final prepend arrives', async () => {
  const f = await fixture(3, true);
  const history = messages(3);
  try {
    await f.render({
      messages: history.slice(-1),
      windowHistory: true,
      historyStart: 'unconfirmed',
      earlierHistoryPending: true,
      retainedPresentation: true,
    });
    const tail = f.row('u-2');
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(true);
    expect(tail?.getBoundingClientRect().bottom).toBe(30);
    await f.render({ messages: history, historyStart: 'included', earlierHistoryPending: false });
    expect(f.row('u-2')).toBe(tail);
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(f.row('u-0')?.getBoundingClientRect().top).toBe(0);
    expect(tail?.getBoundingClientRect().bottom).toBe(90);
    await f.unmount();
    await f.reopen();
    expect(f.row('u-0')?.getBoundingClientRect().top).toBe(0);
  } finally {
    await f.close();
  }
});

test('a short opening holds a projected input until the first viewport is filled by verified rows', async () => {
  const f = await fixture(7, true);
  const history = messages(7);
  try {
    await f.render({
      messages: [history[1]!, history[6]!],
      openingInputIds: new Set(['u-1']),
      windowHistory: true,
      historyStart: 'unconfirmed',
      earlierHistoryPending: true,
    });
    const viewport = f.viewport();
    const input = f.row('u-1');
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(true);
    expect(input?.getBoundingClientRect().top).toBe(0);
    await f.render({
      messages: [history[1]!, ...history.slice(-2)],
    });
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(true);
    await f.render({
      messages: history,
      openingInputIds: undefined,
      historyStart: 'included',
      earlierHistoryPending: false,
    });
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(f.row('u-1')).toBe(input);
    expect(viewport.scrollTop).toBe(110);
    expect(f.row('u-6')?.getBoundingClientRect().bottom).toBe(100);
  } finally {
    await f.close();
  }
});

test('an input projected across a gap reveals its tools and prose together when the pages reach it', async () => {
  const f = await fixture(3, true);
  f.setViewportHeight(55);
  const input: Message = {
    id: 'input',
    role: 'user',
    turnId: 'run',
    text: 'Original input',
    settled: true,
  };
  const tool: Message = {
    id: 'tool',
    role: 'tool',
    turnId: 'run',
    toolName: 'files.read',
    presentation: 'exploration',
    text: 'Saved tool result',
    status: 'completed',
    settled: true,
  };
  const prose: Message = {
    id: 'prose',
    role: 'assistant',
    turnId: 'run',
    text: 'Saved prose before the tools',
    settled: true,
  };
  const terminal: Message = {
    id: 'terminal',
    role: 'system',
    turnId: 'run',
    text: '',
    settled: true,
    systemKind: 'turn_terminal',
    turnTerminalStatus: 'cancelled',
  };
  const needs: boolean[] = [];
  try {
    await f.render({ messages: [], loading: true, windowHistory: true });
    await f.unmount();
    expect(f.saved).toBeUndefined();
    await f.reopen(undefined, {
      messages: [input, tool, terminal],
      loading: false,
      openingInputIds: new Set([input.id]),
      traceTurns: true,
      windowHistory: true,
      historyStart: 'unconfirmed',
      earlierHistoryPending: true,
      onOpeningNeedsHistory: (value) => needs.push(value),
      renderToolActivity: (group) => (
        <button type="button" data-saved-tool={group[0]?.id}>
          {group[0]?.text}
        </button>
      ),
    });
    expect(f.viewport().scrollHeight).toBeGreaterThan(f.viewport().clientHeight);
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(true);
    expect(needs.at(-1)).toBe(true);
    await f.unmount();
    expect(f.saved).toBeUndefined();
    await f.reopen();
    await f.render({ messages: [input, prose, tool, terminal] });
    const viewport = f.viewport();
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(true);
    expect(needs.at(-1)).toBe(true);
    await f.render({
      openingInputIds: undefined,
      historyStart: 'included',
      earlierHistoryPending: false,
    });
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(viewport.querySelector('[data-message-id="prose"]')?.textContent).toContain(prose.text);
    expect(viewport.querySelector('[data-saved-tool="tool"]')?.textContent).toBe(tool.text);
    expect(needs.at(-1)).toBe(false);
  } finally {
    await f.close();
  }
});

test('an active reopening assembles saved rows before reveal and then follows new deltas', async () => {
  const f = await fixture(7, true);
  const history = messages(7);
  const active: Message = {
    id: 'active',
    role: 'assistant',
    text: 'Already saved active text',
    turnId: 'run',
    settled: false,
  };
  try {
    await f.render({
      messages: [history[1]!, active],
      openingInputIds: new Set(['u-1']),
      turnActivity: { turnId: 'run', status: 'running' },
      windowHistory: true,
      historyStart: 'unconfirmed',
      earlierHistoryPending: true,
    });
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(true);
    const current = { ...active, text: 'Already saved active text + arrived while opening' };
    await f.render({ messages: [history[1]!, current] });
    expect(f.viewport().hasAttribute('data-opening-layout-pending')).toBe(true);
    await f.render({
      messages: [...history.slice(-4), current],
      openingInputIds: undefined,
    });
    const viewport = f.viewport();
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);
    const original = viewport.querySelector('[data-message-id="active"]');
    expect(original?.textContent).toContain(current.text);
    expect(viewport.querySelectorAll('[data-message-id="active"]')).toHaveLength(1);
    await f.render({
      messages: [...history, { ...current, text: `${current.text} + new delta` }],
      historyStart: 'included',
      earlierHistoryPending: false,
    });
    expect(viewport.querySelector('[data-message-id="active"]')).toBe(original);
    expect(original?.textContent).toContain('+ new delta');
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);
  } finally {
    await f.close();
  }
});

test('an already presented viewport notifies a new reader once without showing another gate', async () => {
  const f = await fixture(2, true);
  const oldNeeds: boolean[] = [];
  const newNeeds: boolean[] = [];
  try {
    await f.render({
      windowHistory: true,
      historyStart: 'included',
      onOpeningNeedsHistory: (needed) => oldNeeds.push(needed),
    });
    const viewport = f.viewport();
    expect(oldNeeds).toEqual([false]);
    await f.render({
      earlierHistoryPending: true,
      historyStart: 'unconfirmed',
      onOpeningNeedsHistory: (needed) => newNeeds.push(needed),
    });
    await f.render({ messages: messages(3) });
    expect(newNeeds).toEqual([false]);
    expect(f.viewport()).toBe(viewport);
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
  } finally {
    await f.close();
  }
});

test('a slow opening falls back once and late older rows retain the already shown message', async () => {
  const f = await fixture(8);
  const history = messages(8);
  try {
    await f.render({
      messages: history.slice(-2),
      windowHistory: true,
      historyStart: 'unconfirmed',
      earlierHistoryPending: true,
    });
    const viewport = f.viewport();
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(true);
    await act(async () => {
      await new Promise<number>((resolve) => f.dom.window.requestAnimationFrame(resolve));
    });
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    const original = f.row('u-6');
    expect(original?.getBoundingClientRect().top).toBe(0);
    await f.render({ messages: history, historyStart: 'included', earlierHistoryPending: false });
    expect(viewport.hasAttribute('data-opening-layout-pending')).toBe(false);
    expect(f.row('u-6')).toBe(original);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);
  } finally {
    await f.close();
  }
});

test('a larger viewport starts at the top once the whole conversation fits', async () => {
  const f = await fixture(4, true);
  try {
    await f.render({ windowHistory: true, historyStart: 'included' });
    const first = f.row('u-0');
    expect(f.viewport().scrollTop).toBe(20);
    f.setViewportHeight(160);
    await act(async () => f.resize());
    expect(f.viewport().scrollTop).toBe(0);
    expect(f.row('u-0')).toBe(first);
    expect(first?.getBoundingClientRect().top).toBe(0);
    expect(f.row('u-3')?.getBoundingClientRect().bottom).toBe(120);
  } finally {
    await f.close();
  }
});

test('output cards and the following viewport commit together before ResizeObserver', async () => {
  const f = await fixture(9, true);
  const history = [
    ...messages(9),
    {
      id: 'reply',
      role: 'assistant' as const,
      turnId: 'completed-run',
      settled: true,
      finalReply: true,
      text: 'Saved reply.',
    },
  ];
  let showFiles: () => void = () => {};
  function LateOutputs() {
    const [ready, setReady] = useState(false);
    useLayoutEffect(() => {
      showFiles = () => setReady(true);
    }, []);
    return (
      <OutputFiles
        onOpen={() => {}}
        onSave={() => {}}
        items={
          ready
            ? [
                {
                  storeId: 'store',
                  sessionId: 'session',
                  ownerRunId: 'completed-run',
                  fileId: 'output',
                  locator: { kind: 'delivery', key: 'delivery/output' },
                  name: 'Output.txt',
                  mediaType: 'text/plain',
                  size: '5',
                  publishedAt: '',
                },
              ]
            : []
        }
      />
    );
  }
  try {
    await f.render({
      messages: history,
      traceTurns: true,
      windowHistory: true,
      renderTurnOutputs: () => <LateOutputs />,
    });
    const viewport = f.viewport();
    const before = viewport.scrollTop;
    await act(async () => showFiles());
    expect(viewport.querySelector('.output-file-card')).not.toBeNull();
    expect(viewport.scrollTop - before).toBe(55.25);
    expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBe(0);
  } finally {
    await f.close();
  }
});

test('late output attachments reserve their fractional height and keep the reader on the next message', async () => {
  const f = await fixture();
  const history = messages(220);
  history.splice(210, 0, {
    id: 'reply-with-outputs',
    role: 'assistant',
    turnId: 'completed-output-run',
    settled: true,
    finalReply: true,
    text: 'The output will appear below this reply.',
  });
  try {
    await f.render({ messages: history, traceTurns: true, windowHistory: true });
    const viewport = f.viewport();
    await f.scroll(viewport.scrollTop - 230);
    const anchor = f.row('u-211')!;
    expect(anchor).toBeDefined();
    await f.scroll(viewport.scrollTop + anchor.getBoundingClientRect().top + 7);
    expect(anchor.getBoundingClientRect().top).toBe(-7);
    const previousHeight = viewport.scrollHeight;
    await f.render({
      renderTurnOutputs: ({ turnId }) =>
        turnId === 'completed-output-run' ? <div data-fixture-outputs="">Output files</div> : null,
    });
    await act(async () => f.resize());
    expect(viewport.querySelector('[data-fixture-outputs]')).not.toBeNull();
    expect(f.row('u-211')).toBe(anchor);
    expect(anchor.getBoundingClientRect().top).toBe(-7);
    expect(viewport.scrollHeight - previousHeight).toBe(55.25);
    await f.scroll(0);
    expect(viewport.querySelector('[data-fixture-outputs]')).toBeNull();
    expect(viewport.scrollHeight - previousHeight).toBe(55.25);
  } finally {
    await f.close();
  }
});

test('pinning a focused row does not undo a scroll before the scroll event', async () => {
  const f = await fixture(20);
  try {
    await f.render({ windowHistory: true });
    const viewport = f.viewport();
    const button = f.rows()[0]!.querySelector<HTMLButtonElement>('button')!;
    const tail = viewport.scrollTop;
    expect(tail).toBeGreaterThan(0);
    viewport.scrollTop = tail - 90;
    const reading = viewport.scrollTop;
    await act(async () => button.focus());
    expect(viewport.scrollTop).toBe(reading);
    await f.scroll(reading);
    expect(viewport.scrollTop).toBe(reading);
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

test('an active streaming row stays mounted across distant reads without mounting the intervening history', async () => {
  const f = await fixture(220);
  const prefix = messages(220);
  const reply: Message = {
    id: 'live',
    role: 'assistant',
    turnId: 'run',
    text: 'First',
    settled: false,
  };
  const live = () => f.host.querySelector('[data-message-id="live"]');
  try {
    await f.render({
      windowHistory: true,
      messages: [...prefix, reply],
      turnActivity: { turnId: 'run', status: 'running' },
    });
    const original = live();
    expect(original).not.toBeNull();
    const viewport = f.viewport();
    expect(viewport.scrollTop).toBeGreaterThan(0);
    await act(async () =>
      viewport.dispatchEvent(
        new f.dom.window.WheelEvent('wheel', { deltaY: -viewport.scrollTop, bubbles: true }),
      ),
    );
    await f.scroll(0);
    expect(f.row('u-0')).toBeTruthy();
    expect(f.row('u-110')).toBeUndefined();
    expect(live()).toBe(original);
    await f.render({ messages: [...prefix, { ...reply, text: 'First and second' }] });
    expect(f.viewport().scrollTop).toBe(0);
    expect(live()).toBe(original);
    expect(live()?.textContent).toContain('First and second');
    expect(f.rows().length).toBeLessThan(30);
    await f.render({ messages: [...prefix, { ...reply, settled: true }], turnActivity: undefined });
    expect(live()).toBeNull();
  } finally {
    await f.close();
  }
});

test('cold async history gives the scroller its first content only when real rows arrive', async () => {
  const f = await fixture(0);
  try {
    await f.render({ windowHistory: true, loading: true, messages: [] });
    const viewport = f.viewport();
    expect(viewport.querySelector('.reading-column')).toBeNull();
    await f.render({ loading: false, messages: messages(220) });
    expect(f.viewport()).toBe(viewport);
    expect(viewport.hasAttribute('data-pending-scroll')).toBe(false);
    expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);
    expect(f.row('u-219')).toBeDefined();
    expect(f.row('u-0')).toBeUndefined();
    await f.scroll(100);
    await f.render({ messages: messages(221) });
    expect(viewport.scrollTop).toBe(100);
  } finally {
    await f.close();
  }
});

test('select all invalidates retained sections of one long saved turn and includes every paragraph', async () => {
  const f = await fixture(0);
  try {
    class Offscreen {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(f.dom.window, 'IntersectionObserver', { value: Offscreen });
    const paragraphs: Message[] = Array.from({ length: 96 }, (_, i) => ({
      id: `a${i}`,
      text: `Message ${i}.`,
      role: 'assistant',
      turnId: 'same',
      settled: true,
      finalReply: i === 95,
    }));
    await f.render({
      messages: paragraphs,
      windowHistory: true,
      traceTurns: true,
      historyEntryFacts: () => [],
      plainHistoryFacts: [],
    });
    expect(f.host.querySelectorAll('[data-history-section-pending]').length).toBeGreaterThan(0);
    const text = await f.selectAll();
    for (const row of paragraphs) expect(text).toContain(row.text);
    expect(f.host.querySelectorAll('[data-history-section-pending]').length).toBe(0);
  } finally {
    await f.close();
  }
});

test('expanded history releases distant rows and restores the process when revisited', async () => {
  const f = await fixture();
  const history: Message[] = Array.from({ length: 120 }, (_, i): Message[] => [
    { id: `q-${i}`, role: 'user', text: 'Question', settled: true },
    {
      id: `tool-${i}`,
      role: 'tool',
      turnId: `run-${i}`,
      toolName: 'files.read',
      presentation: 'exploration',
      status: 'completed',
      settled: true,
      text: 'Read',
    },
    {
      id: `a-${i}`,
      role: 'assistant',
      turnId: `run-${i}`,
      text: 'Answer',
      finalReply: true,
      settled: true,
    },
  ]).flat();
  const expanded = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [`turn:run-${i}:complete`, true]),
  );
  try {
    await f.render({
      messages: history,
      windowHistory: true,
      initialReading: { top: 0, follow: true, expanded },
      renderToolActivity: (group) => (
        <div data-disclosure-id={group[0]!.id}>
          <div data-tool={group[0]!.id} className="tool-detail">
            details
          </div>
        </div>
      ),
    });
    expect(f.rows().length).toBeLessThan(30);
    const detail = () => f.host.querySelector('[data-tool="tool-0"]');
    await f.scroll(0);
    const node = detail()!;
    node.scrollTop = 72;
    node.scrollLeft = 31;
    node.dispatchEvent(new f.dom.window.Event('scroll'));
    const late = f.dom.window.document.createElement('div');
    late.className = 'reasoning-text';
    node.parentElement!.append(late);
    late.scrollTop = 55;
    late.dispatchEvent(new f.dom.window.Event('scroll'));
    const motion = node.closest('.collapsible-motion-reveal')!;
    const pending = Promise.withResolvers<void>();
    Object.defineProperty(motion, 'getAnimations', {
      value: () => [{ transitionProperty: 'grid-template-rows', finished: pending.promise }],
    });
    const event = new f.dom.window.Event('transitionrun', { bubbles: true });
    Object.defineProperty(event, 'propertyName', { value: 'grid-template-rows' });
    await act(async () => {
      motion.dispatchEvent(event);
    });
    await f.scroll(f.viewport().scrollHeight - 100);
    expect(detail()).toBe(node);
    await act(async () => {
      pending.resolve();
    });
    expect(detail()).toBeNull();
    for (let i = 0; i < 2; i++) {
      await f.scroll(0);
      expect(detail()?.scrollTop).toBe(72);
      const restored = late.cloneNode() as HTMLElement;
      await act(async () => {
        detail()!.parentElement!.append(restored);
      });
      expect(restored.scrollTop).toBe(55);
      expect(detail()?.scrollLeft).toBe(31);
      await f.scroll(f.viewport().scrollHeight - 100);
      expect(detail()).toBeNull();
    }
  } finally {
    await f.close();
  }
});
