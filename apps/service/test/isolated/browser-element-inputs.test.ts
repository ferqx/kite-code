import { expect, test } from 'bun:test';
import { BrowserTransportError } from '@kite-ai/agent/browser';
import { JSDOM } from 'jsdom';
import type { PageNode } from '../../src/browser-script/accessibility';
import { operateElement, type SendCommand } from '../../src/browser-script/inputs';

const source: PageNode = {
  backendNodeId: 1,
  navigation: 1,
  role: 'button',
  name: 'source',
  disabled: false,
};
const target = { ...source, backendNodeId: 2, name: 'target' };

function fixture(html = '<button>A</button><button>B</button>') {
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  const { document } = window;
  const elements = Array.from(document.body.children);
  const objects = new Map<string, unknown>(elements.map((element, i) => [String(i + 1), element]));
  let offset = 0;
  let scrolls = 0;
  const events: Record<string, unknown>[] = [];
  const released: unknown[] = [];
  for (const [index, element] of elements.entries()) {
    element.checkVisibility = () => true;
    element.scrollIntoView = () => {
      offset = 0;
      scrolls++;
    };
    element.getBoundingClientRect = () => {
      const left = offset + 100 * index;
      return new window.DOMRect(left, 0, 50, 50);
    };
  }
  document.elementFromPoint = (x: number) => elements[Math.floor((x - offset) / 100)] ?? null;
  const send: SendCommand = async (method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'DOM.resolveNode') return { object: { objectId: String(params.backendNodeId) } };
    if (method === 'Runtime.releaseObject') {
      released.push(params.objectId);
      return {};
    }
    if (method === 'Runtime.callFunctionOn') {
      // Only execute the driver's fixed declarations against synthetic elements.
      const fn = window.Function(`return (${params.functionDeclaration})`)();
      const args = ((params.arguments ?? []) as { value?: unknown; objectId?: string }[]).map(
        (arg) => (arg.objectId ? objects.get(arg.objectId) : arg.value),
      );
      const value = fn.apply(objects.get(String(params.objectId)), args);
      if (params.returnByValue === false && value) {
        objects.set('focus', value);
        return { result: { objectId: 'focus' } };
      }
      return { result: { value } };
    }
    if (method.startsWith('Input.')) {
      events.push(params);
      return {};
    }
    throw Error(method);
  };
  return {
    document,
    events,
    released,
    send,
    move: (x: number) => {
      offset = x;
    },
    scrolls: () => scrolls,
  };
}

test('type places the caret after existing text, fill selects all and focus is idempotent', async () => {
  const f = fixture('<input value="hello">');
  const input = f.document.querySelector('input')!;
  const node = { ...source, role: 'textbox' };
  expect(await operateElement(f.send, node, { action: 'focus' })).toEqual({ sent: true });
  expect(await operateElement(f.send, node, { action: 'focus' })).toEqual({ sent: false });
  input.select();
  await operateElement(f.send, node, { action: 'type', value: '!' });
  expect([input.selectionStart, input.selectionEnd]).toEqual([5, 5]);
  await operateElement(f.send, node, { action: 'fill', value: 'other' });
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);
  expect(f.events).toEqual([{ text: '!' }, { text: 'other' }]);
});

test('type refuses protected fields and redirected focus before inserting text', async () => {
  for (const attrs of [
    'type=password',
    'autocomplete=one-time-code',
    'readonly',
    'type=number',
    '',
  ]) {
    const f = fixture(`<input ${attrs}><input>`);
    if (!attrs)
      f.document.querySelector('input')!.onfocus = () =>
        f.document.querySelectorAll('input')[1]!.focus();
    await expect(
      operateElement(f.send, { ...source, role: 'textbox' }, { action: 'type', value: 'text' }),
    ).rejects.toThrow();
    expect(f.events).toEqual([]);
  }
});

test('selection resolves exact option labels or values atomically, with no events for unchanged sets', async () => {
  const f = fixture(
    '<select multiple><option value="">A</option><option value="A" label="B">text</option><option disabled>C</option><option>D</option><option>D</option></select>',
  );
  const select = f.document.querySelector('select')!;
  const changes: string[] = [];
  for (const event of ['input', 'change'])
    select.addEventListener(event, () => changes.push(event));
  const choose = (values: string[], by = 'value') =>
    operateElement(f.send, { ...source, role: 'listbox' }, { action: 'select', values, by });
  expect(await choose(['A', 'B'], 'label')).toEqual({ sent: true });
  expect(await choose(['A', ''])).toEqual({ sent: false });
  for (const values of [['D'], ['A', 'C'], ['A', 'A'], ['missing']])
    await expect(choose(values, 'label')).rejects.toThrow();
  expect(Array.from(select.selectedOptions, (o) => o.value)).toEqual(['', 'A']);
  expect(changes).toEqual(['input', 'change']);
  expect(await choose([''])).toEqual({ sent: true });
  expect(Array.from(select.selectedOptions, (o) => o.value)).toEqual(['']);
});

test('scroll into view leaves visible targets alone and rechecks the scrolled target', async () => {
  const f = fixture();
  expect(await operateElement(f.send, source, { action: 'scrollintoview' })).toEqual({
    sent: false,
  });
  f.move(2000);
  expect(await operateElement(f.send, source, { action: 'scrollintoview' })).toEqual({
    sent: true,
  });
  expect(f.scrolls()).toBe(1);
});

test('double click counts each pair and stops if the first click replaced its target', async () => {
  const f = fixture();
  await operateElement(f.send, source, { action: 'dblclick' });
  expect(f.events.map((e) => [e.type, e.clickCount])).toEqual([
    ['mousePressed', 1],
    ['mouseReleased', 1],
    ['mousePressed', 2],
    ['mouseReleased', 2],
  ]);
  const g = fixture();
  await expect(
    operateElement(
      async (method, params) => {
        const result = await g.send(method, params);
        if (params.type === 'mouseReleased') g.document.querySelector('button')!.remove();
        return result;
      },
      source,
      { action: 'dblclick' },
    ),
  ).rejects.toMatchObject({ dispatched: true });
  expect(g.events).toHaveLength(2);
});

test('drag validates both original nodes and stops on modal, movement, or lease loss', async () => {
  for (const stop of ['none', 'modal', 'movement', 'revoked']) {
    const f = fixture();
    const drag = operateElement(
      async (method, params) => {
        if (stop === 'revoked' && params.type === 'mouseMoved')
          throw new BrowserTransportError('browser_control_not_owned', false);
        const result = await f.send(method, params);
        if (params.type === 'mousePressed') {
          if (stop === 'modal') return { dialogOpened: true };
          if (stop === 'movement') f.move(10);
        }
        return result;
      },
      source,
      { action: 'drag' },
      target,
    );
    if (stop === 'movement' || stop === 'revoked')
      await expect(drag).rejects.toMatchObject({ dispatched: true });
    else expect(await drag).toEqual({ sent: true });
    expect(f.events.map((e) => [e.type, e.x, e.buttons])).toEqual(
      stop === 'none'
        ? [
            ['mousePressed', 25, 1],
            ['mouseMoved', 125, 1],
            ['mouseReleased', 125, 0],
          ]
        : [['mousePressed', 25, 1]],
    );
    expect(f.released).toEqual(['2', '1']);
  }
});

test('native checkbox focus and replacing a disabled select placeholder are supported', async () => {
  const f = fixture(
    '<input type="checkbox"><select><option disabled selected>Choose</option><option value="x">X</option></select>',
  );
  expect(
    await operateElement(f.send, { ...source, role: 'checkbox' }, { action: 'focus' }),
  ).toEqual({ sent: true });
  expect(f.document.activeElement).toBe(f.document.querySelector('input'));
  const select = { ...target, role: 'combobox' };
  expect(await operateElement(f.send, select, { action: 'select', values: ['x'] })).toEqual({
    sent: true,
  });
  expect(f.document.querySelector('select')!.value).toBe('x');
  await expect(operateElement(f.send, select, { action: 'select', values: [] })).rejects.toThrow(
    'browser_control_arguments_invalid',
  );
});

test('check revalidates the exact control after scroll and avoids a second toggle', async () => {
  const box = { ...source, role: 'checkbox', checked: false };
  for (const change of ['checked', 'disabled', 'readonly', 'mixed', 'replaced', 'password']) {
    const f = fixture('<input type="checkbox">');
    const input = f.document.querySelector('input')!;
    input.scrollIntoView = () => {
      if (change === 'checked') input.checked = true;
      if (change === 'disabled') input.disabled = true;
      if (change === 'readonly') input.setAttribute('aria-readonly', 'true');
      if (change === 'mixed') input.indeterminate = true;
      if (change === 'replaced') input.replaceWith(input.cloneNode());
      if (change === 'password') input.type = 'password';
    };
    const result = operateElement(f.send, box, { action: 'check' });
    if (change === 'checked') expect(await result).toEqual({ sent: false });
    else await expect(result).rejects.toMatchObject({ dispatched: false });
    expect(f.events).toEqual([]);
  }
});

test('checkbox completion requires positive evidence from the original node and never retries', async () => {
  for (const outcome of ['changed', 'veto', 'detached', 'modal', 'revoked']) {
    const f = fixture('<input type="checkbox">');
    const input = f.document.querySelector('input')!;
    const result = operateElement(
      async (method, params) => {
        if (params.type === 'mouseReleased' && outcome === 'revoked')
          throw new BrowserTransportError('browser_control_not_owned', false);
        const reply = await f.send(method, params);
        if (params.type === 'mousePressed' && outcome === 'modal') return { dialogOpened: true };
        if (params.type === 'mouseReleased') {
          if (outcome === 'changed') input.checked = true;
          if (outcome === 'detached') input.remove();
        }
        return reply;
      },
      { ...source, role: 'checkbox', checked: true },
      { action: 'check' },
    );
    if (outcome === 'changed') expect(await result).toEqual({ sent: true });
    else await expect(result).rejects.toMatchObject({ dispatched: true });
    expect(f.events.map((event) => event.type)).toEqual(
      ['modal', 'revoked'].includes(outcome) ? ['mousePressed'] : ['mousePressed', 'mouseReleased'],
    );
  }
});

test('a tap targets one exact node, verifies focus and geometry, and never repeats touchStart', async () => {
  for (const outcome of ['sent', 'modal', 'replaced', 'moved', 'focus', 'lost', 'before']) {
    const f = fixture();
    if (outcome === 'before') f.document.elementFromPoint = () => null;
    const result = operateElement(
      async (method, params) => {
        const reply = await f.send(method, params);
        if (params.type === 'touchStart') {
          if (outcome === 'modal') return { dialogOpened: true };
          if (outcome === 'replaced') f.document.querySelector('button')!.remove();
          if (outcome === 'moved') f.move(10);
          if (outcome === 'focus') f.document.querySelectorAll('button')[1]!.focus();
          if (outcome === 'lost')
            throw new BrowserTransportError('browser_action_interrupted', true);
        }
        return reply;
      },
      source,
      { action: 'tap' },
    );
    if (outcome === 'sent') expect(await result).toEqual({ sent: true });
    else await expect(result).rejects.toMatchObject({ dispatched: outcome !== 'before' });
    expect(f.events).toEqual(
      outcome === 'before'
        ? []
        : [
            { type: 'touchStart', touchPoints: [{ x: 25, y: 25, id: 0 }] },
            { type: outcome === 'sent' ? 'touchEnd' : 'touchCancel', touchPoints: [] },
          ],
    );
  }
});

test('drag steps follow the bounded path and reject intermediate third-party controls before pressing', async () => {
  const f = fixture();
  const start = performance.now();
  expect(
    await operateElement(f.send, source, { action: 'drag', steps: 4, durationMs: 60 }, target),
  ).toEqual({ sent: true });
  expect(performance.now() - start).toBeGreaterThanOrEqual(55);
  expect(f.events.map((event) => event.x)).toEqual([25, 50, 75, 100, 125, 125]);
  const g = fixture('<button>A</button><button>B</button><button>C</button>');
  const hit = g.document.elementFromPoint;
  g.document.elementFromPoint = (x, y) =>
    x === 75 ? g.document.querySelectorAll('button')[2]! : hit(x, y);
  await expect(
    operateElement(g.send, source, { action: 'drag', steps: 2 }, target),
  ).rejects.toMatchObject({ dispatched: false });
  for (const value of [0, 25, 1.5])
    await expect(
      operateElement(g.send, source, { action: 'drag', steps: value }, target),
    ).rejects.toMatchObject({ dispatched: false });
  for (const value of [-1, 2001, 1.5])
    await expect(
      operateElement(g.send, source, { action: 'drag', durationMs: value }, target),
    ).rejects.toMatchObject({ dispatched: false });
  expect(g.events).toEqual([]);
});
