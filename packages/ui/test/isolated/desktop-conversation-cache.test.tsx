import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import {
  act,
  type CSSProperties,
  cloneElement,
  Profiler,
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import {
  useConversationActivity,
  useConversationReadActive,
  useConversationResourceRetention,
} from '../../src/conversation-activity';
import {
  ConversationCache,
  type ConversationCacheAdmission,
} from '../../src/desktop/ConversationCache';

async function fixture(resumeAtRoot = false) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const original = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const costTasks = new Map<number, () => void>();
  let timerId = 0;
  dom.window.setTimeout = ((task: () => void) => {
    const id = ++timerId;
    costTasks.set(id, task);
    return id;
  }) as typeof dom.window.setTimeout;
  dom.window.clearTimeout = (id) => {
    costTasks.delete(id!);
  };
  let scans = 0;
  const createTreeWalker = dom.window.document.createTreeWalker.bind(dom.window.document);
  dom.window.document.createTreeWalker = (...args) => {
    if (
      args[0] instanceof dom.window.HTMLElement &&
      args[0].className === 'conversation-cache-container'
    )
      scans++;
    return createTreeWalker(...args);
  };
  const flushCosts = () =>
    act(async () => {
      await Promise.resolve();
      for (let count = 0; costTasks.size; count++) {
        expect(count).toBeLessThan(1000);
        const [id, task] = costTasks.entries().next().value!;
        costTasks.delete(id);
        task();
        await Promise.resolve();
      }
    });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  host.className = 'history-panel';
  let panelWidth = 700;
  host.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, panelWidth, 500);
  const rectangle = (element: HTMLElement | null) => {
    if (element) element.getBoundingClientRect = () => new dom.window.DOMRect(10, 30, 600, 100);
  };
  const admission = { current: undefined as ConversationCacheAdmission | undefined };
  let invalidViewportPreviews = 0;
  const effects = new Set<string>(),
    reads = new Set<string>(),
    calls: string[] = [],
    released: string[] = [];
  const layouts: { id: string; connected: boolean; top?: number }[] = [];
  const visibleCommits: { id: string; connected: boolean }[] = [];
  const commits: string[] = [];
  const permissions: {
    id: string;
    phase: string;
    readable: boolean;
    contextualResume: number;
    rootResume?: number;
  }[] = [];
  const resumeProbe = (content: ReactElement, version: number) =>
    cloneElement(content as ReactElement<{ rootResume?: number }>, { rootResume: version });
  function Probe({
    id,
    text,
    nodes = 0,
    mediaBytes = 0,
    withViewport = false,
    withWarmViewport = false,
    rootResume,
    repeatMediaRegistration = false,
  }: {
    id: string;
    text: string;
    nodes?: number;
    mediaBytes?: number;
    withViewport?: boolean;
    withWarmViewport?: boolean;
    rootResume?: number;
    repeatMediaRegistration?: boolean;
  }) {
    const readable = useConversationReadActive();
    const { resume: contextualResume, localActive } = useConversationActivity();
    const retention = useConversationResourceRetention();
    useEffect(() => {
      if (!mediaBytes || !retention) return;
      const release = () => {
        released.push(id);
        unregister();
      };
      const resource = { bytes: mediaBytes, release };
      const original = retention.retain(resource);
      const unregister = repeatMediaRegistration ? retention.retain(resource) : original;
      if (repeatMediaRegistration) original();
      return () => {
        if (!retention.isPaused()) release();
      };
    }, [id, mediaBytes, repeatMediaRegistration, retention]);
    const [count, setCount] = useState(0);
    const element = useRef<HTMLElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const reading = useRef(0);
    useLayoutEffect(() => {
      visibleCommits.push({ id, connected: element.current!.isConnected });
    });
    useLayoutEffect(() => {
      permissions.push({ id, phase: 'layout', readable, contextualResume, rootResume });
    }, [id, readable, contextualResume, rootResume]);
    useEffect(() => {
      permissions.push({ id, phase: 'passive', readable, contextualResume, rootResume });
    }, [id, readable, contextualResume, rootResume]);
    useLayoutEffect(() => {
      const view = viewport.current;
      if (view) view.scrollTop = reading.current;
      layouts.push({ id, connected: element.current!.isConnected, top: view?.scrollTop });
      return () => {
        if (view) reading.current = view.scrollTop;
      };
    }, [id]);
    useEffect(() => {
      effects.add(id);
      return () => {
        effects.delete(id);
      };
    }, [id]);
    useEffect(() => {
      if (!readable) return;
      reads.add(id);
      return () => {
        reads.delete(id);
      };
    }, [readable, id]);
    return (
      <section data-probe={id} ref={element}>
        {withWarmViewport && (
          <section className="conversation-viewport" data-warm-preview ref={rectangle}>
            <div className="reading-column" ref={rectangle}>
              <div data-conversation-layout-row={id} ref={rectangle}>
                <div className="agent-turn-summary-row">
                  <button className="agent-turn-summary" type="button" ref={rectangle}>
                    用时 49 秒
                  </button>
                </div>
                <button className="conversation-trace-trigger" type="button" ref={rectangle}>
                  工具执行
                </button>
                <article className="message assistant" ref={rectangle}>
                  <p>
                    {text} <a href="https://example.invalid/">source link</a>
                  </p>
                  <pre>
                    <code>real code</code>
                    <button type="button">copy code</button>
                  </pre>
                  <div className="prompt-markdown" data-expanded>
                    <div
                      className="prompt-markdown-viewport"
                      style={{ '--prompt-line-trim': '6px' } as CSSProperties}
                    >
                      prompt text
                    </div>
                    <div className="prompt-markdown-controls">
                      <button className="prompt-markdown-toggle" type="button">
                        Collapse prose
                      </button>
                    </div>
                  </div>
                  <span role="status">stale tool status</span>
                  <footer className="message-meta" data-default-visible ref={rectangle}>
                    <button className="message-copy" type="button" title="复制回复">
                      <svg aria-hidden="true" viewBox="0 0 16 16">
                        <path d="M1 1h7v7H1z" stroke="currentColor" />
                      </svg>
                    </button>
                    <time>昨天 23:35</time>
                  </footer>
                  <img alt="" src="https://example.invalid/" />
                </article>
                <article className="message user" ref={rectangle}>
                  <div className="user-message-body" ref={rectangle}>
                    结论如何
                  </div>
                </article>
              </div>
            </div>
          </section>
        )}
        {withViewport && (
          <div className="conversation-viewport" ref={viewport} style={{ overflow: 'auto' }}>
            <div style={{ height: 1000 }}>reading viewport</div>
          </div>
        )}
        <textarea defaultValue={id} />
        {localActive && (
          <button type="button" aria-expanded={count > 0} onClick={() => setCount(count + 1)}>
            附近的工具结果
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            calls.push(id);
            setCount((value) => value + 1);
          }}
        >
          count {count}
        </button>
        <pre>{text}</pre>
        <div data-table="" style={{ overflow: 'auto', width: 30 }}>
          <table>
            <tbody>
              <tr>
                <td>wide table content</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div>
          {Array.from({ length: nodes }, (_, index) => (
            <span key={index}>node</span>
          ))}
        </div>
      </section>
    );
  }
  return {
    host,
    effects,
    reads,
    permissions,
    calls,
    released,
    layouts,
    visibleCommits,
    commits,
    flushCosts,
    admission,
    get invalidViewportPreviews() {
      return invalidViewportPreviews;
    },
    resizePanel(width: number) {
      panelWidth = width;
    },
    paint() {
      return act(async () => {
        await new Promise<void>((resolve) => dom.window.requestAnimationFrame(() => resolve()));
      });
    },
    get scans() {
      return scans;
    },
    get pendingCosts() {
      return costTasks.size;
    },
    async render(
      id: string,
      options: {
        loading?: boolean;
        readable?: boolean;
        restoreInteractive?: boolean;
        visible?: boolean;
        scope?: string;
        revision?: string;
        text?: string;
        nodes?: number;
        mediaBytes?: number;
        accounted?: boolean;
        withViewport?: boolean;
        withWarmViewport?: boolean;
        showViewportPreview?: boolean;
        repeatMediaRegistration?: boolean;
      } = {},
    ) {
      await act(async () =>
        root.render(
          <Profiler
            id="cache"
            onRender={(_id, phase) => {
              commits.push(phase);
            }}
          >
            <ConversationCache
              identity={id}
              admission={admission}
              showViewportPreview={options.showViewportPreview}
              onViewportPreviewInvalid={() => invalidViewportPreviews++}
              resumeContent={resumeAtRoot ? resumeProbe : undefined}
              loading={options.loading ?? false}
              visible={options.visible ?? true}
              cache={{
                scope: options.scope ?? 'store/window',
                revision: options.revision ?? '1',
                readActive: options.readable ?? true,
                restoreInteractive: options.restoreInteractive,
                warmViewport: options.withWarmViewport,
              }}
            >
              <Probe
                id={id}
                text={options.text ?? id}
                nodes={options.nodes}
                mediaBytes={options.mediaBytes}
                withViewport={options.withViewport}
                withWarmViewport={options.withWarmViewport}
                repeatMediaRegistration={options.repeatMediaRegistration}
              />
            </ConversationCache>
          </Profiler>,
        ),
      );
      if (options.accounted !== false) await flushCosts();
      return host.querySelector<HTMLElement>('[data-probe]')!;
    },
    async close() {
      await act(async () => root.unmount());
      expect(effects.size).toBe(0);
      expect(reads.size).toBe(0);
      expect(costTasks.size).toBe(0);
      dom.window.close();
      for (const [key, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('oversized live history keeps a scoped passive viewport and hands off to the real reader', async () => {
  const f = await fixture();
  const view = { scope: 'store/window', revision: '1', readActive: false, warmViewport: true };
  try {
    await f.render('a', {
      text: 'Live answer in A',
      mediaBytes: 9 * 1024 * 1024,
      withWarmViewport: true,
    });
    await f.paint();
    await f.render('b', { text: 'Only B', withWarmViewport: true });
    expect(f.host.textContent).not.toContain('Live answer in A');
    expect(f.released).toEqual(['a']);
    expect(f.admission.current?.('unknown', view)).toBe(false);
    expect(f.admission.current?.('a', { ...view, revision: '2' })).toBe(false);
    expect(f.admission.current?.('a', { ...view, warmViewport: false })).toBe(false);
    expect(f.admission.current?.('a', view)).toBe('viewport');
    const replacement = await f.render('a', {
      text: 'New A answer',
      loading: true,
      readable: false,
      withWarmViewport: true,
      showViewportPreview: true,
    });
    const preview = f.host.querySelector('.conversation-viewport-preview')!;
    expect(preview.getAttribute('aria-hidden')).toBeNull();
    expect(preview.textContent).toContain('Live answer in A');
    expect(preview.textContent).toContain('real code');
    expect(preview.textContent).not.toContain('stale tool status');
    expect(preview.querySelector('span.agent-turn-summary')?.textContent).toBe('用时 49 秒');
    expect(preview.querySelector('span.conversation-trace-trigger')?.textContent).toBe('工具执行');
    expect(preview.querySelector('.message-meta time')?.textContent).toBe('昨天 23:35');
    expect(preview.querySelector('.message-copy svg path')?.getAttribute('d')).toBe('M1 1h7v7H1z');
    expect(preview.querySelector<HTMLElement>('.user-message-body')?.style.width).toBe('600px');
    expect(preview.querySelectorAll('button, a[href], img')).toHaveLength(0);
    expect(preview.querySelector('.prompt-markdown')?.hasAttribute('data-expanded')).toBe(true);
    const crop = preview.querySelector<HTMLElement>('.prompt-markdown-viewport')!;
    expect(crop.style.getPropertyValue('--prompt-line-trim')).toBe('6px');
    expect(
      preview.querySelector('span.prompt-markdown-toggle[aria-hidden="true"]')?.textContent,
    ).toBe('Collapse prose');
    expect(replacement.closest('fieldset')?.hasAttribute('inert')).toBe(true);
    expect(f.reads.has('a')).toBe(false);

    f.resizePanel(660);
    await f.render('a', {
      text: 'New A answer',
      loading: true,
      readable: false,
      withWarmViewport: true,
      showViewportPreview: true,
    });
    expect(f.invalidViewportPreviews).toBe(1);
    expect(f.host.querySelector('.conversation-viewport-preview')).toBeNull();
    const confirmed = await f.render('a', {
      text: 'New A answer',
      readable: true,
      withWarmViewport: true,
    });
    expect(confirmed).toBe(replacement);
    expect(confirmed.closest('fieldset')?.hasAttribute('inert')).toBe(false);
    expect(confirmed.textContent).toContain('New A answer');
    expect(f.reads.has('a')).toBe(true);
  } finally {
    await f.close();
  }
});

test('display restoration is visible to its owner while the retained tree stays unauthorized until readmission', async () => {
  for (const resumeAtRoot of [false, true]) {
    const f = await fixture(resumeAtRoot);
    try {
      const a = await f.render('a');
      await f.render('b');
      f.permissions.length = 0;
      expect(await f.render('a', { loading: true, readable: false })).toBe(a);
      expect(f.permissions).toEqual(
        ['layout', 'passive'].map((phase) => ({
          id: 'a',
          phase,
          readable: false,
          contextualResume: resumeAtRoot ? 0 : 1,
          rootResume: resumeAtRoot ? 1 : undefined,
        })),
      );
      await act(async () => a.querySelector('button')!.click());
      expect(f.calls).toEqual([]);
      expect([...f.reads]).toEqual([]);
      f.permissions.length = 0;
      expect(await f.render('a')).toBe(a);
      expect(f.permissions.map(({ phase, readable }) => [phase, readable])).toEqual([
        ['layout', true],
        ['passive', true],
      ]);
      expect([...f.reads]).toEqual(['a']);
      f.permissions.length = 0;
      expect(await f.render('a', { readable: false })).toBe(a);
      expect(f.permissions.map(({ phase, readable }) => [phase, readable])).toEqual([
        ['layout', false],
        ['passive', false],
      ]);
      expect([...f.reads]).toEqual([]);
      await act(async () => a.querySelector('button')!.click());
      expect(f.calls).toEqual([]);
    } finally {
      await f.close();
    }
  }
});

test.each([
  0, 1850,
])('live edits with %i extra transcript elements preserve immediate local disclosure', async (nodes) => {
  const f = await fixture();
  try {
    const options = { restoreInteractive: true, accounted: false };
    const original = await f.render('a', { ...options, nodes, text: 'Original body' });
    await f.render('a', {
      ...options,
      nodes,
      text: 'An additional streamed paragraph before switching',
    });
    await f.render('b', options);
    expect(original.isConnected).toBe(false);
    const returning = await f.render('a', { ...options, loading: true, readable: false });
    expect(returning === original).toBe(true);
    expect(returning.textContent).toContain('An additional streamed paragraph before switching');
    expect(f.reads.has('a')).toBe(false);
    const toggle = returning.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () =>
      returning.querySelector<HTMLButtonElement>('button:not([aria-expanded])')!.click(),
    );
    expect(f.calls).toEqual([]);
  } finally {
    await f.close();
  }
});

test('KeepAlive restores the same DOM, component state and table position while hidden effects stop and cached preview rejects operations', async () => {
  const f = await fixture();
  try {
    const a = await f.render('a');
    a.querySelector('textarea')!.value = 'local DOM draft';
    const table = a.querySelector<HTMLElement>('[data-table]')!;
    table.scrollLeft = 39;
    await act(async () =>
      table.dispatchEvent(new table.ownerDocument.defaultView!.Event('scroll')),
    );
    await act(async () => a.querySelector('button')!.click());
    await f.flushCosts();
    const b = await f.render('b');
    table.scrollLeft = 0; // Real browsers can clear detached nested scroll offsets.
    expect(a.isConnected).toBe(false);
    expect(f.host.textContent?.includes('count 1')).toBe(false);
    expect([...f.effects]).toEqual(['b']);
    expect([...f.reads]).toEqual(['b']);
    await act(async () => a.querySelector('button')!.click());
    expect(f.calls).toEqual(['a']);
    const cached = await f.render('a', {
      loading: true,
      readable: false,
      text: 'unverified replacement',
    });
    expect(cached === a).toBe(true);
    expect(a.querySelector('button')!.matches(':disabled')).toBe(false);
    expect(a.closest('fieldset')!.getAttribute('aria-disabled')).toBe('true');
    expect(b.isConnected).toBe(false);
    expect(a.querySelector('textarea')!.value).toBe('local DOM draft');
    expect(table.scrollLeft).toBe(39);
    expect(a.textContent?.includes('count 1')).toBe(true);
    expect(a.textContent?.includes('unverified replacement')).toBe(false);
    expect([...f.effects]).toEqual(['a']);
    expect(f.reads.size).toBe(0);
    await act(async () => a.querySelector('button')!.click());
    expect(f.calls).toEqual(['a']);
    expect((await f.render('a', { text: 'fresh replacement' })) === a).toBe(true);
    expect(a.textContent?.includes('fresh replacement')).toBe(true);
    expect(a.querySelector('[data-table]') === table).toBe(true);
    expect([...f.reads]).toEqual(['a']);
  } finally {
    await f.close();
  }
});

test('eight inactive trees use recent access for eviction and a reset retires inactive trees without replacing the active DOM', async () => {
  const f = await fixture();
  try {
    const a = await f.render('a');
    const b = await f.render('b');
    for (const id of ['c', 'd', 'e', 'f', 'g', 'h', 'i']) await f.render(id);
    expect((await f.render('a')) === a).toBe(true);
    await f.render('j');
    expect((await f.render('b')) === b).toBe(false);
    const current = f.host.querySelector('[data-probe]');
    expect((await f.render('b', { revision: 'reset' })) === current).toBe(true);
    expect((await f.render('a', { revision: 'reset' })) === a).toBe(false);
    const previous = f.host.querySelector('[data-probe]');
    expect((await f.render('a', { scope: 'new-store' })) === previous).toBe(false);
    expect(f.effects.size).toBe(1);
  } finally {
    await f.close();
  }
});

test('an oversized active conversation remains complete but its DOM is released on leaving', async () => {
  const f = await fixture();
  try {
    const text = 'x'.repeat(4 * 1024 * 1024 + 1);
    const a = await f.render('a', { text });
    expect(a.querySelector('pre')!.textContent?.length).toBe(text.length);
    await f.render('b');
    expect((await f.render('a', { text })) === a).toBe(false);
    expect(f.host.querySelector('pre')!.textContent?.length).toBe(text.length);
    await f.render('a', { visible: false });
    expect(f.host.textContent).toBe('');
    expect(f.effects.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('node budgets evict large trees before the session count limit without truncating the active view', async () => {
  const f = await fixture();
  try {
    const a = await f.render('a', { nodes: 4000 });
    expect(a.querySelectorAll('span').length).toBe(4000);
    await f.render('b', { nodes: 4000 });
    await f.render('c', { nodes: 4000 });
    await f.render('d');
    expect((await f.render('a', { nodes: 4000 })) === a).toBe(false);
    expect(f.host.querySelectorAll('span').length).toBe(4000);
    for (let index = 0; index < 100; index++) {
      await f.render(`session-${index}`);
      expect(f.effects.size).toBe(1);
      expect(f.reads.size).toBe(1);
      expect(f.host.querySelectorAll('[data-probe]').length).toBe(1);
    }
  } finally {
    await f.close();
  }
});

test('retained media participates in the entry and total budgets and is released on eviction and scope disposal', async () => {
  const f = await fixture();
  try {
    const large = await f.render('large', { mediaBytes: 8 * 1024 * 1024 });
    await f.render('a', { mediaBytes: 6 * 1024 * 1024 });
    expect(f.released).toEqual(['large']);
    const a = await f.render('a', { mediaBytes: 6 * 1024 * 1024 });
    await f.render('b', { mediaBytes: 6 * 1024 * 1024 });
    await f.render('c', { mediaBytes: 6 * 1024 * 1024 });
    await f.render('d');
    expect(f.released).toEqual(['large', 'a']);
    expect(large.isConnected || a.isConnected).toBe(false);
    await f.render('d', { scope: 'another-store' });
    expect(f.released).toEqual(['large', 'a', 'b', 'c']);
  } finally {
    await f.close();
  }
});

test('a stale resource unregister cannot omit the current resource from budget eviction or unmount release', async () => {
  const f = await fixture();
  try {
    const options = { mediaBytes: 6 * 1024 * 1024, repeatMediaRegistration: true };
    const a = await f.render('a', options);
    await f.render('b', options);
    await f.render('c', options);
    await f.render('d');
    expect(a.isConnected).toBe(false);
    expect(f.released).toEqual(['a']);
  } finally {
    await f.close();
  }
  expect(f.released).toEqual(['a', 'b', 'c']);
});

test('unchanged commits and admitted warm switches do not scan the DOM in their layout path', async () => {
  const f = await fixture();
  try {
    const a = await f.render('a');
    const firstScans = f.scans;
    for (let index = 0; index < 5; index++) await f.render('a', { readable: index % 2 === 0 });
    expect(f.scans).toBe(firstScans);
    expect(f.pendingCosts).toBe(0);
    await f.render('b');
    const beforeSwitch = f.scans;
    expect((await f.render('a', { loading: true, readable: false, accounted: false })) === a).toBe(
      true,
    );
    expect(f.scans).toBe(beforeSwitch);
    expect(f.pendingCosts).toBe(0);
  } finally {
    await f.close();
  }
});

test('unmeasured and newly dirty outgoing DOM is released without performing a switch-time scan', async () => {
  const f = await fixture();
  try {
    const unknown = await f.render('unknown', { accounted: false });
    expect(f.scans).toBe(0);
    await f.render('b', { accounted: false });
    expect(unknown.isConnected).toBe(false);
    expect(f.scans).toBe(0);
    expect((await f.render('unknown')) === unknown).toBe(false);
    const measured = f.host.querySelector<HTMLElement>('[data-probe]')!;
    measured.querySelector('pre')!.firstChild!.nodeValue = 'changed after the last measurement';
    const beforeSwitch = f.scans;
    await f.render('b', { accounted: false });
    expect(measured.isConnected).toBe(false);
    expect(f.scans).toBe(beforeSwitch);
    expect((await f.render('unknown')) === measured).toBe(false);
  } finally {
    await f.close();
  }
});

test('hidden DOM changes retire the original cache entry and scope disposal cancels pending accounting', async () => {
  const f = await fixture();
  try {
    const a = await f.render('a');
    await f.render('b');
    const before = f.scans;
    await act(async () => {
      a.querySelector('pre')!.firstChild!.nodeValue = 'late hidden mutation';
      await Promise.resolve();
    });
    expect(f.scans).toBe(before);
    expect((await f.render('a')) === a).toBe(false);
    await f.render('pending', { nodes: 2000, accounted: false });
    expect(f.pendingCosts).toBeGreaterThan(0);
    await f.render('other-scope', { scope: 'new-scope', accounted: false });
    const beforeFlush = f.scans;
    await f.flushCosts();
    expect(f.scans).toBe(beforeFlush + 1);
    expect(f.pendingCosts).toBe(0);
  } finally {
    await f.close();
  }
});

test('a warm portal connects before descendant layout restoration without a nested visible commit', async () => {
  const f = await fixture();
  try {
    const a = await f.render('a', { withViewport: true });
    const viewport = a.querySelector<HTMLElement>('.conversation-viewport')!;
    const nested = a.querySelector<HTMLElement>('[data-table]')!;
    viewport.scrollTop = 87;
    nested.scrollLeft = 39;
    await act(async () =>
      nested.dispatchEvent(new nested.ownerDocument.defaultView!.Event('scroll')),
    );
    await f.render('b', { withViewport: true });
    expect(a.isConnected).toBe(false);
    viewport.scrollTop = 0;
    nested.scrollLeft = 0;
    const before = f.commits.length;
    const beforeVisible = f.visibleCommits.length;
    expect(
      (await f.render('a', {
        withViewport: true,
        loading: true,
        readable: false,
        accounted: false,
      })) === a,
    ).toBe(true);
    // Activity may finish a hidden tree in another background update. Restoring
    // the visible tree must not schedule the former nested setAttached commit.
    expect(f.commits.slice(before).every((phase) => phase === 'update')).toBe(true);
    expect(f.visibleCommits.slice(beforeVisible)).toEqual([{ id: 'a', connected: true }]);
    expect(f.layouts.every((layout) => layout.connected)).toBe(true);
    expect(f.layouts.at(-1)).toEqual({ id: 'a', connected: true, top: 87 });
    expect(viewport.scrollTop).toBe(87);
    expect(nested.scrollLeft).toBe(39);
    expect(a.closest('.conversation-cache-container')?.hasAttribute('data-restoring')).toBe(true);
    expect(a.closest('fieldset')?.getAttribute('aria-disabled')).toBe('true');
    expect(f.reads.size).toBe(0);
    expect([...f.effects]).toEqual(['a']);
  } finally {
    await f.close();
  }
});
