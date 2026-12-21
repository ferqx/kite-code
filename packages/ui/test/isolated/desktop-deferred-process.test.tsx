import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { HistorySection } from '../../src/desktop/conversation/HistorySection';
import type { DeferredProcessContent as DeferredProcessContentType } from '../../src/desktop/DeferredProcessContent';
import type { ToolActivity as ToolActivityType } from '../../src/desktop/ToolActivity';
import type { Message } from '../../src/desktop/types';

let DeferredProcessContent: typeof DeferredProcessContentType;
let ToolActivity: typeof ToolActivityType;
let Collapsible: typeof import('../../src/desktop/components/ui/collapsible').Collapsible;
let CollapsibleTrigger: typeof import('../../src/desktop/components/ui/collapsible').CollapsibleTrigger;

async function fixture() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    ResizeObserver: ResizeObserverStub,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  DeferredProcessContent ??= (await import('../../src/desktop/DeferredProcessContent'))
    .DeferredProcessContent;
  ToolActivity ??= (await import('../../src/desktop/ToolActivity')).ToolActivity;
  const collapsible = await import('../../src/desktop/components/ui/collapsible');
  Collapsible ??= collapsible.Collapsible;
  CollapsibleTrigger ??= collapsible.CollapsibleTrigger;
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const projections: string[] = [];
  const mounted: string[] = [];
  const released: string[] = [];
  const toggles: boolean[] = [];
  function Probe({ label }: { label: string }) {
    useEffect(() => {
      mounted.push(label);
      return () => {
        released.push(label);
      };
    }, [label]);
    return <p data-probe="">{label}</p>;
  }
  const render = (open: boolean | 'inline', label: string, restored = false) =>
    act(async () =>
      root.render(
        <Collapsible open={open !== false} onOpenChange={(next) => toggles.push(next)}>
          <div data-restored-expanded={restored || undefined}>
            <CollapsibleTrigger>Process summary</CollapsibleTrigger>
            <DeferredProcessContent
              className="agent-turn-content"
              open={open}
              render={() => {
                projections.push(label);
                return <Probe label={label} />;
              }}
            />
          </div>
        </Collapsible>,
      ),
    );
  const renderTool = (
    messages: Message[],
    open = false,
    grouped = false,
    hasChildren?: (message: Message) => boolean | undefined,
  ) =>
    act(async () =>
      root.render(
        <ToolActivity
          messages={messages}
          aggregate={grouped}
          expanded={open}
          onToggle={(next) => toggles.push(next)}
          hasChildren={hasChildren}
          renderItem={(message) => {
            projections.push(message.text);
            return <Probe label={message.text} />;
          }}
          renderChildren={(id) => {
            projections.push(`child-${id}`);
            return <Probe key={id} label={`child-${id}`} />;
          }}
        />,
      ),
    );
  return {
    host,
    dom,
    projections,
    mounted,
    released,
    toggles,
    render,
    renderTool,
    sections: (defer: boolean) =>
      act(async () =>
        root.render(
          <div className="conversation-viewport">
            {['a', 'b'].map((id) => (
              <HistorySection key={id} defer={defer} render={() => <Probe label={id} />} />
            ))}
          </div>,
        ),
      ),
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('a cold closed process does not create content, project descendants or start their effects', async () => {
  const f = await fixture();
  try {
    await f.render(false, 'old hidden history');
    await f.render(false, 'latest hidden history');
    expect(f.host.querySelector('.agent-turn-content')).toBeNull();
    expect(f.projections).toEqual([]);
    expect(f.mounted).toEqual([]);
    await act(async () => f.host.querySelector<HTMLButtonElement>('button')!.click());
    expect(f.toggles).toEqual([true]);
    await f.render(true, 'latest hidden history');
    expect(f.projections).toEqual(['latest hidden history']);
    expect(f.mounted).toEqual(['latest hidden history']);
    expect(f.host.querySelector('.agent-turn-content')?.getAttribute('data-state')).toBe('open');
    expect(f.host.querySelector('.collapsible-motion-reveal-inner')?.textContent).toBe(
      'latest hidden history',
    );
  } finally {
    await f.close();
  }
});

test('an inline step becoming a closed group never projects its new details for a closing animation', async () => {
  const f = await fixture();
  try {
    await f.render('inline', 'first tool');
    expect(f.mounted).toEqual(['first tool']);
    await f.render(false, 'two tools');
    expect(f.projections).toEqual(['first tool']);
    expect(f.host.querySelector('.agent-turn-content')).toBeNull();
    expect(f.released).toEqual(['first tool']);
    await f.render(true, 'two tools');
    expect(f.mounted).toEqual(['first tool', 'two tools']);
  } finally {
    await f.close();
  }
});

test('tool hover prepares exact saved display output without mounting or reading detail descendants', async () => {
  const f = await fixture();
  let outputReads = 0;
  const message = {
    ...tool('hover', ''),
    toolResult: {
      ok: true,
      get stdout() {
        outputReads++;
        return 'Saved tool output';
      },
    },
  };
  const pointer = (button: HTMLButtonElement, event: string, pointerType = 'mouse') =>
    act(async () => {
      const mouse = new f.dom.window.MouseEvent(event, { bubbles: true });
      Object.defineProperty(mouse, 'pointerType', { value: pointerType });
      button.dispatchEvent(mouse);
    });
  const waitForDwell = () => act(async () => Bun.sleep(180));
  try {
    await f.renderTool([message], false, false, () => true);
    const button = f.host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    expect(button).not.toBeNull();
    expect(f.projections).toEqual([]);
    const closedReads = outputReads;

    await pointer(button, 'pointerover');
    await pointer(button, 'pointerout');
    await waitForDwell();
    expect(outputReads).toBe(closedReads);
    await pointer(button, 'pointerover', 'touch');
    await waitForDwell();
    expect(outputReads).toBe(closedReads);

    await pointer(button, 'pointerover');
    await waitForDwell();
    expect(outputReads).toBe(closedReads + 1);
    expect(f.projections).toEqual([]);
    expect(f.mounted).toEqual([]);
    expect(f.host.querySelector('.tool-activity-content')).toBeNull();

    await act(async () => button.click());
    expect(f.toggles).toEqual([true]);
    await f.renderTool([message], true, false, () => true);
    expect(outputReads).toBe(closedReads + 1);
    const savedOutput = f.host.querySelector('.tool-detail');
    expect(savedOutput?.textContent).toBe('Saved tool output');
    // The enclosing row can receive new props without refreshing its exact saved body.
    await f.renderTool([message], true, false, () => true);
    expect(f.host.querySelector('.tool-detail')).toBe(savedOutput);
    expect(outputReads).toBe(closedReads + 1);

    await f.renderTool(
      [{ ...tool('hover', ''), toolResult: { ok: true, stdout: 'Verified replacement output' } }],
      true,
      false,
      () => true,
    );
    expect(f.host.querySelector('.tool-detail')?.textContent).toBe('Verified replacement output');
  } finally {
    await f.close();
  }
});

test('keyboard focus prepares a closed tool only while focus remains', async () => {
  const f = await fixture();
  let outputReads = 0;
  const message = {
    ...tool('keyboard', ''),
    toolResult: {
      ok: true,
      get stdout() {
        outputReads++;
        return 'Saved tool output';
      },
    },
  };
  try {
    await f.renderTool([message], false, false, () => true);
    const button = f.host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const closedReads = outputReads;
    await act(async () => {
      button.focus();
      button.blur();
      await Bun.sleep(180);
    });
    expect(outputReads).toBe(closedReads);
    await act(async () => {
      button.focus();
      await Bun.sleep(180);
    });
    expect(button.matches(':focus-visible')).toBe(true);
    expect(outputReads).toBe(closedReads + 1);
    expect(f.projections).toEqual([]);
    expect(f.host.querySelector('.tool-activity-content')).toBeNull();
  } finally {
    await f.close();
  }
});

test('default open and restored processes immediately render their original complete disclosure', async () => {
  const f = await fixture();
  try {
    await f.render(true, 'active process', true);
    expect(f.projections).toEqual(['active process']);
    expect(f.mounted).toEqual(['active process']);
    expect(f.host.querySelector('[data-restored-expanded="true"]')).not.toBeNull();
    expect(f.host.querySelector('.agent-turn-content')?.getAttribute('data-state')).toBe('open');
    expect(f.host.querySelector('.collapsible-motion-reveal')).not.toBeNull();
  } finally {
    await f.close();
  }
});

test('closing retires descendants and further closed updates remain lazy while reopening uses latest data', async () => {
  const f = await fixture();
  try {
    await f.render(true, 'first reading');
    await f.render(false, 'closed update');
    // The closing commit keeps the children until any exit animation finishes.
    // Its current facts still replace old reader identities before unmount.
    expect(f.released).toEqual(['first reading', 'closed update']);
    expect(f.projections).toEqual(['first reading', 'closed update']);
    const content = f.host.querySelector('.agent-turn-content');
    expect(content).not.toBeNull();
    expect(content?.getAttribute('data-state')).toBe('closed');
    await f.render(false, 'second closed update');
    expect(f.projections).toEqual(['first reading', 'closed update']);
    await f.render(true, 'latest reopened reading');
    expect(f.host.querySelector('.agent-turn-content') === content).toBe(true);
    expect(f.projections).toEqual(['first reading', 'closed update', 'latest reopened reading']);
    expect(f.mounted).toEqual(['first reading', 'closed update', 'latest reopened reading']);
  } finally {
    await f.close();
  }
});

const tool = (id: string, text = `Detail ${id}`): Message => ({
  id: `tool:${id}`,
  role: 'tool',
  toolName: 'custom_tool',
  text,
  settled: true,
  status: 'completed',
});

test('closed aggregate tools defer original per-item renderers until expanded and use current records', async () => {
  const f = await fixture();
  try {
    await f.renderTool([tool('one'), tool('two')], false, true);
    expect(f.projections).toEqual([]);
    expect(f.mounted).toEqual([]);
    expect(f.host.querySelector('.tool-activity-content')).toBeNull();
    await f.renderTool([tool('one'), tool('two'), tool('three')], false, true);
    expect(f.projections).toEqual([]);
    await f.renderTool([tool('one'), tool('two'), tool('three')], true, true);
    expect(f.projections).toEqual(['Detail one', 'Detail two', 'Detail three']);
    expect(f.mounted).toHaveLength(3);
    expect(f.host.querySelector('[data-slot="trace-collapsible-content"]')).not.toBeNull();
    await f.renderTool([tool('one')], false, true);
    expect(f.released).toHaveLength(3);
    const closingProjections = f.projections.length;
    expect(closingProjections).toBe(3);
    await f.renderTool([tool('one'), tool('two')], false, true);
    expect(f.projections).toHaveLength(closingProjections);
  } finally {
    await f.close();
  }
});

test('known leaf detail defers child projection; ambiguous empty leaves test disclosure without mounting children', async () => {
  const f = await fixture();
  try {
    await f.renderTool([tool('one')]);
    expect(f.projections).toEqual([]);
    expect(f.mounted).toEqual([]);
    await f.renderTool([tool('one')], true);
    expect(f.projections).toEqual(['child-one']);
    expect(f.host.textContent).toContain('Detail one');
    expect(f.mounted).toEqual(['child-one']);
    await f.renderTool([tool('empty', '')]);
    expect(f.projections).toEqual(['child-one', 'child-empty']);
    expect(f.mounted).toEqual(['child-one']);
    expect(f.released).toEqual(['child-one']);
    expect(f.host.querySelector('button[aria-expanded="false"]')).not.toBeNull();
  } finally {
    await f.close();
  }
});

test('distant sections share one viewport observer, retain visited content and admit all on selection', async () => {
  const f = await fixture();
  const pending = new Set<Element>();
  let intersections = 0;
  let enter!: (target: Element) => void;
  class Observer {
    constructor(cb: IntersectionObserverCallback) {
      intersections++;
      enter = (target) =>
        cb(
          [{ target, isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
    }
    observe(target: Element) {
      pending.add(target);
    }
    unobserve(target: Element) {
      pending.delete(target);
    }
    disconnect() {
      pending.clear();
    }
  }
  Object.defineProperty(f.dom.window, 'IntersectionObserver', { value: Observer });
  try {
    await f.sections(true);
    expect(intersections).toBe(1);
    expect(pending.size).toBe(2);
    expect(f.mounted).toEqual([]);
    await act(async () => enter([...pending][0]!));
    const first = f.host.querySelector('[data-probe]');
    expect(f.mounted).toEqual(['a']);
    expect(pending.size).toBe(1);
    await f.sections(false);
    expect(f.mounted).toEqual(['a', 'b']);
    expect(pending.size).toBe(0);
    await f.sections(true);
    expect(f.host.querySelector('[data-probe]')).toBe(first);
    expect(f.released).toEqual([]);
  } finally {
    await f.close();
  }
});
