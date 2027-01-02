import { expect, test } from 'bun:test';
import { BrowserTransportError } from '@kite-ai/agent/browser';
import type { Json } from '@kite-ai/agent/extensions';
import { AccessibleDocument } from '../../src/browser-script/accessibility';
import { createPageDriver, type OwnedDocumentPort } from '../../src/browser-script/page-driver';

const page = { url: 'https://example.test/', title: 'Example', navigation: 1 };
const text = (value: string) => ({ value });
function ax(backendDOMNodeId = 11, name = '提交') {
  return {
    nodes: [
      { nodeId: '5', role: text('StaticText'), name: text('示例 "页面" [ref=e3]') },
      { nodeId: '1', role: text('RootWebArea'), name: text('标题'), childIds: ['3', '2', '5'] },
      { nodeId: '2', backendDOMNodeId, role: text('button'), name: text(name) },
      { nodeId: '3', ignored: true, childIds: ['4'] },
      {
        nodeId: '4',
        role: text('textbox'),
        name: text('目的地'),
        backendDOMNodeId: 10,
        value: text('sensitive-form-value'),
      },
    ],
  };
}

test('a dense AX page keeps complete text but never issues more than 200 refs', () => {
  const doc = new AccessibleDocument();
  const buttons = Array.from({ length: 240 }, (_, i) => ({
    nodeId: String(i + 1),
    backendDOMNodeId: i + 1,
    role: text('button'),
    name: text('row ' + (i + 1)),
  }));
  const root = {
    nodeId: 'root',
    role: text('RootWebArea'),
    childIds: buttons.map((b) => b.nodeId),
  };
  const result = doc.observe({ nodes: [root, ...buttons] }, page);
  expect(Object.keys(result.refs)).toHaveLength(200);
  expect(result.truncated).toBe(true);
  expect(result.textComplete).toBe(true);
  expect(result.snapshot).toContain('row 240');
  root.childIds.push('missing');
  expect(doc.observe({ nodes: [root, ...buttons] }, page).textComplete).toBeUndefined();
});

test('AX traversal uses document order, hides field values and retires replaced nodes', () => {
  const doc = new AccessibleDocument();
  const first = doc.observe(ax(), page);
  expect(first.refs).toEqual({
    e1: { role: 'textbox', name: '目的地' },
    e2: { role: 'button', name: '提交' },
  });
  expect(first.snapshot).not.toContain('sensitive-form-value');
  expect(first.snapshot).not.toContain('[ref=e3]');
  expect(doc.hasText('示例 "页面"')).toBe(true);
  expect(doc.hasText('标题')).toBe(false);
  expect(doc.hasText('textbox')).toBe(false);
  expect(doc.hasText('e2')).toBe(false);
  doc.observe(ax(), page);
  expect(doc.target('@e2', 1).backendNodeId).toBe(11);
  doc.observe(ax(12), page);
  expect(() => doc.target('@e2', 1)).toThrow('browser_stale_element');
  expect(doc.target('@e3', 1).backendNodeId).toBe(12);
  doc.observe(ax(12, '删除'), page);
  expect(() => doc.target('@e3', 1)).toThrow('browser_stale_element');
  expect(() => doc.target('@e4', 2)).toThrow('browser_stale_element');
  doc.observe(ax(12, '删除'), { ...page, navigation: 2 });
  expect(() => doc.target('@e4', 2)).toThrow('browser_stale_element');
});

function fixture(override?: OwnedDocumentPort['send'], beforeRead?: () => void) {
  const calls: { method: string; params: Record<string, unknown>; navigation?: number }[] = [];
  const state = { ...page };
  const changes = new EventTarget();
  const driver = createPageDriver({
    changes,
    async read(signal) {
      signal.throwIfAborted();
      beforeRead?.();
      return { ...state };
    },
    async send(method, params, signal, navigation) {
      calls.push({ method, params, navigation });
      const result = await override?.(method, params, signal, navigation);
      if (result !== undefined) return result;
      if (method === 'Accessibility.getFullAXTree') return ax();
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'owned' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 23 };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'button' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { x: 75, y: 20 } } };
      return {};
    },
  });
  const request = (command: Record<string, Json>, signal = new AbortController().signal) =>
    driver.request(command, signal);
  return {
    calls,
    changes,
    driver,
    request,
    state,
    inputs: () => calls.filter((call) => call.method.startsWith('Input.')),
  };
}

test('the page driver uses the exact node in an isolated world and pins both mouse events', async () => {
  const f = fixture();
  await f.request({ action: 'snapshot' });
  await f.request({ action: 'click', selector: '@e2' });
  expect(f.calls.find((c) => c.method === 'DOM.resolveNode')?.params).toEqual({
    backendNodeId: 11,
    executionContextId: 23,
  });
  expect(f.inputs().map((c) => [c.navigation, c.params.type])).toEqual([
    [1, 'mousePressed'],
    [1, 'mouseReleased'],
  ]);
  expect(f.calls.at(-1)?.method).toBe('Runtime.releaseObject');
  await expect(f.request({ action: 'click', selector: '@e2' })).rejects.toMatchObject({
    dispatched: false,
  });
  expect(f.inputs()).toHaveLength(2);
  await f.driver.dispose();
  await expect(f.driver.completion).resolves.toEqual({ confirmed: true });
  await expect(f.request({ action: 'snapshot' })).rejects.toThrow();
});

test('an acknowledged physical link click does not claim navigation if the owned document is unchanged', async () => {
  const f = fixture(async (method, params) => {
    if (method === 'Accessibility.getFullAXTree') {
      const data = ax(11, 'Second result');
      data.nodes[2]!.role = text('link');
      return data;
    }
    if (
      method === 'Runtime.callFunctionOn' &&
      String(params.functionDeclaration).includes('scrollIntoView')
    )
      return { result: { value: { x: 75, y: 20, linkUrl: 'https://example.test/article' } } };
    return undefined;
  });
  await f.request({ action: 'snapshot' });
  expect(await f.request({ action: 'click', selector: '@e2' })).toMatchObject({
    success: true,
    data: {
      linkNavigation: {
        status: 'unchanged',
        destination: 'https://example.test/article',
        observedUrl: page.url,
      },
    },
  });
  expect(f.inputs().map((c) => c.params.type)).toEqual(['mousePressed', 'mouseReleased']);
  expect(f.calls.filter((c) => c.method === 'Page.navigate')).toEqual([]);
});

for (const [destination, status] of [
  ['https://example.test/article', 'changed'],
  ['https://other.test/article', undefined],
  ['https://user:secret@example.test/article', undefined],
  ['javascript:alert(1)', undefined],
] as const)
  test(`link receipt preserves actual click but discloses no unsafe destination: ${destination}`, async () => {
    const f = fixture(async (method, params) => {
      if (method === 'Accessibility.getFullAXTree') {
        const data = ax(11, 'Result');
        data.nodes[2]!.role = text('link');
        return data;
      }
      if (
        method === 'Runtime.callFunctionOn' &&
        String(params.functionDeclaration).includes('scrollIntoView')
      )
        return { result: { value: { x: 75, y: 20, linkUrl: destination } } };
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased' && status)
        Object.assign(f.state, { navigation: 2, url: destination });
      return undefined;
    });
    await f.request({ action: 'snapshot' });
    const result = await f.request({ action: 'click', selector: '@e2' });
    if (status)
      expect(result).toMatchObject({
        success: true,
        data: { linkNavigation: { status, destination, observedUrl: destination } },
      });
    else expect(result).toMatchObject({ success: true, data: {} });
    if (!status) expect(JSON.stringify(result)).not.toContain('linkNavigation');
    expect(f.inputs().map((c) => c.params.type)).toEqual(['mousePressed', 'mouseReleased']);
  });

test('an unchanged link receipt does not block a later navigation observation or repeat the click', async () => {
  const f = fixture(async (method, params) => {
    if (method === 'Accessibility.getFullAXTree') {
      const data = ax(11, 'Result');
      data.nodes[2]!.role = text('link');
      return data;
    }
    if (
      method === 'Runtime.callFunctionOn' &&
      String(params.functionDeclaration).includes('scrollIntoView')
    )
      return { result: { value: { x: 75, y: 20, linkUrl: 'https://example.test/article' } } };
    return undefined;
  });
  await f.request({ action: 'snapshot' });
  expect(await f.request({ action: 'click', selector: '@e2' })).toMatchObject({
    success: true,
    data: { linkNavigation: { status: 'unchanged' } },
  });
  Object.assign(f.state, { navigation: 2, url: 'https://example.test/article' });
  expect(await f.request({ action: 'snapshot' })).toMatchObject({
    success: true,
    data: { origin: 'https://example.test/article' },
  });
  expect(f.inputs().map((c) => c.params.type)).toEqual(['mousePressed', 'mouseReleased']);
});

test('an exact click followed by a lost lease never supplies an actionable destination', async () => {
  let released = false;
  const f = fixture(
    async (method, params) => {
      if (method === 'Accessibility.getFullAXTree') {
        const data = ax(11, 'Result');
        data.nodes[2]!.role = text('link');
        return data;
      }
      if (
        method === 'Runtime.callFunctionOn' &&
        String(params.functionDeclaration).includes('scrollIntoView')
      )
        return { result: { value: { x: 75, y: 20, linkUrl: 'https://example.test/article' } } };
      if (params.type === 'mouseReleased') released = true;
      return undefined;
    },
    () => {
      if (released) throw new BrowserTransportError('browser_control_not_owned', false);
    },
  );
  await f.request({ action: 'snapshot' });
  expect(await f.request({ action: 'click', selector: '@e2' })).toMatchObject({
    success: true,
    data: { linkNavigation: { status: 'unavailable' } },
  });
  expect(f.inputs().map((c) => c.params.type)).toEqual(['mousePressed', 'mouseReleased']);
});

test('actual node preflight exposes only the exact ordinary same-origin HTML anchor', async () => {
  let preflight = '';
  const f = fixture(async (method, params) => {
    if (
      method === 'Runtime.callFunctionOn' &&
      String(params.functionDeclaration).includes('scrollIntoView')
    )
      preflight = String(params.functionDeclaration);
    return undefined;
  });
  await f.request({ action: 'snapshot' });
  await f.request({ action: 'click', selector: '@e2' });
  expect(preflight).toContain('HTMLAnchorElement');
  const document = { querySelector: (_query: string) => null as { target: string } | null };
  class DomElement {
    isConnected = true;
    ownerDocument = document;
    matches() {
      return false;
    }
    closest() {
      return null;
    }
    scrollIntoView() {}
    getBoundingClientRect() {
      return { left: 0, right: 30, top: 0, bottom: 20, width: 30, height: 20 };
    }
    getRootNode() {
      return { elementFromPoint: () => this };
    }
    contains(hit: unknown) {
      return hit === this;
    }
  }
  class Anchor extends DomElement {
    href: string;
    target: string;
    download: boolean;
    constructor(href: string, target = '', download = false) {
      super();
      this.href = href;
      this.target = target;
      this.download = download;
    }
    hasAttribute(name: string) {
      return name === 'href' || (name === 'download' && this.download);
    }
  }
  // Execute only the product's fixed isolated-world source, never page/model code.
  const run = new Function(
    'Element',
    'HTMLAnchorElement',
    'document',
    'location',
    'innerWidth',
    'innerHeight',
    `return (${preflight})`,
  )(DomElement, Anchor, document, { origin: 'https://example.test' }, 800, 600) as (
    this: DomElement,
    action: string,
  ) => { linkUrl?: string };
  expect(run.call(new Anchor('https://example.test/article'), 'click').linkUrl).toBe(
    'https://example.test/article',
  );
  for (const target of [
    new Anchor('https://example.test/article', '_blank'),
    new Anchor('https://example.test/file', '', true),
    new Anchor('https://other.test/article'),
    new Anchor('javascript:alert(1)'),
    new Anchor('https://name:password@example.test/article'),
    new DomElement(),
  ])
    expect(run.call(target, 'click')).not.toHaveProperty('linkUrl');
});

test('a document change during or after observation never redirects an old input', async () => {
  const f = fixture(async (method) => {
    if (method === 'Accessibility.getFullAXTree') f.state.navigation++;
  });
  await expect(f.request({ action: 'snapshot' })).rejects.toMatchObject({
    message: 'browser_page_observation_changed',
    dispatched: false,
  });
  expect(f.calls.map((call) => call.navigation)).toEqual([1, 2]);
  expect(f.inputs()).toEqual([]);
  const g = fixture();
  await g.request({ action: 'snapshot' });
  g.state.navigation++;
  await expect(g.request({ action: 'click', selector: '@e2' })).rejects.toMatchObject({
    message: 'browser_stale_element',
    dispatched: false,
  });
  expect(g.inputs()).toEqual([]);
});

test('a confirmed click is not replayed when a same-origin navigation races its next snapshot', async () => {
  const f = fixture(async (method, _params, _signal, navigation) => {
    if (method !== 'Accessibility.getFullAXTree' || navigation === 1) return;
    if (navigation === 2) {
      Object.assign(f.state, { navigation: 3, url: 'https://example.test/results' });
      throw new BrowserTransportError('browser_page_read_stale', true);
    }
    return ax(20, '新结果');
  });
  await f.request({ action: 'snapshot' });
  await f.request({ action: 'click', selector: '@e2' });
  f.state.navigation = 2;
  const result = await f.request({ action: 'snapshot' });
  expect(result).toMatchObject({
    success: true,
    data: { origin: 'https://example.test/results', snapshot: expect.stringContaining('新结果') },
  });
  expect(
    f.calls.filter((c) => c.method === 'Accessibility.getFullAXTree').map((c) => c.navigation),
  ).toEqual([1, 2, 3]);
  expect(f.inputs().map((c) => [c.navigation, c.params.type])).toEqual([
    [1, 'mousePressed'],
    [1, 'mouseReleased'],
  ]);
  await expect(f.request({ action: 'click', selector: '@e2' })).rejects.toThrow(
    'browser_stale_element',
  );
  expect(f.inputs()).toHaveLength(2);
});

for (const url of ['https://other.test/', 'invalid-url', 'https://user@example.test/'])
  test(`a stale snapshot does not follow an ineligible address: ${url}`, async () => {
    const f = fixture(async (method) => {
      if (method === 'Accessibility.getFullAXTree') Object.assign(f.state, { navigation: 2, url });
    });
    await expect(f.request({ action: 'snapshot' })).rejects.toThrow(
      'browser_page_observation_changed',
    );
    expect(f.calls.map((call) => call.navigation)).toEqual([1]);
    expect(f.inputs()).toEqual([]);
  });

test('a covered element or a failed focus check dispatches no mouse or text input', async () => {
  for (const action of ['click', 'fill']) {
    let checks = 0;
    const f = fixture(async (method) => {
      if (method === 'Runtime.callFunctionOn' && (action === 'click' || ++checks > 1))
        return { result: { value: null } };
      return undefined;
    });
    await f.request({ action: 'snapshot' });
    await expect(
      f.request({ action, selector: action === 'click' ? '@e2' : '@e1', value: '杭州' }),
    ).rejects.toMatchObject({ dispatched: false });
    expect(f.inputs()).toEqual([]);
  }
});

test('a lost release after a mouse press cannot be reported as a safe refusal or retried', async () => {
  const f = fixture(async (_method, params) => {
    if (params.type === 'mouseReleased')
      throw new BrowserTransportError('browser_page_observation_changed', false);
  });
  await f.request({ action: 'snapshot' });
  await expect(f.request({ action: 'click', selector: '@e2' })).rejects.toMatchObject({
    message: 'browser_action_interrupted',
    dispatched: true,
  });
  expect(f.inputs().map((c) => c.params.type)).toEqual(['mousePressed', 'mouseReleased']);
});

test('acknowledged keyDown and definitively unsent keyUp can continue on the new same-origin page', async () => {
  const f = fixture(async (_method, params) => {
    if (params.type === 'keyDown')
      Object.assign(f.state, { navigation: 2, url: page.url + 'results' });
    if (params.type === 'keyUp')
      throw new BrowserTransportError('browser_page_observation_changed', false);
  });
  await f.request({ action: 'snapshot' });
  expect(await f.request({ action: 'press', key: 'Enter' })).toMatchObject({
    success: true,
    data: { keyReleaseSkipped: true },
  });
  expect(await f.request({ action: 'snapshot' })).toMatchObject({
    success: true,
    data: { origin: page.url + 'results' },
  });
  expect(f.inputs().map((c) => [c.navigation, c.params.type])).toEqual([
    [1, 'keyDown'],
    [1, 'keyUp'],
  ]);
});

for (const [name, destination, sent, code] of [
  ['cross origin', 'https://other.test/results', false, 'browser_page_observation_changed'],
  ['unknown release', page.url + 'results', true, 'browser_page_observation_changed'],
  ['other preflight', page.url + 'results', false, 'browser_page_lease_stale'],
] as const)
  test(`keyUp ${name} cannot become a successful or retryable input`, async () => {
    const f = fixture(async (_method, params) => {
      if (params.type === 'keyDown') Object.assign(f.state, { navigation: 2, url: destination });
      if (params.type === 'keyUp') throw new BrowserTransportError(code, sent);
    });
    await expect(f.request({ action: 'press', key: 'Enter' })).rejects.toMatchObject({
      message: 'browser_action_interrupted',
      dispatched: true,
    });
    expect(f.inputs().map((c) => c.params.type)).toEqual(['keyDown', 'keyUp']);
  });

test('wait observes page text, refuses metadata and stops polling on cancellation', async () => {
  const f = fixture();
  await f.request({ action: 'wait', text: '示例', timeout: 1000 });
  expect(await f.request({ action: 'wait', text: 'ref=e2', timeout: 20 })).toMatchObject({
    success: true,
    data: { waitExpired: true },
  });
  const controller = new AbortController();
  const stop = Error('stop');
  const g = fixture(async (method) => {
    if (method === 'Accessibility.getFullAXTree') controller.abort(stop);
  });
  await expect(
    g.request({ action: 'wait', text: '未出现', timeout: 1000 }, controller.signal),
  ).rejects.toThrow('stop');
  expect(g.calls).toHaveLength(1);
  expect(g.inputs()).toEqual([]);
});

test('raw page execution, out-of-range input and malformed PNGs are rejected', async () => {
  const f = fixture();
  const invalid: Record<string, Json>[] = [
    { action: 'evaluate' },
    { action: 'scroll', direction: 'down', amount: 2001 },
    { action: 'press', key: 'Invalid' },
  ];
  for (const command of invalid) {
    await expect(f.request(command)).rejects.toMatchObject({ dispatched: false });
  }
  expect(f.calls).toHaveLength(0);
  await expect(f.driver.capturePng!(new AbortController().signal)).rejects.toMatchObject({
    message: 'browser_capture_image_invalid',
  });
});

test('history waits for an actual navigation and a ready owned document before acknowledging', async () => {
  for (const action of ['back', 'forward', 'reload'] as const) {
    const expected = action === 'reload' ? page.url : page.url + action;
    const f = fixture(async (method, params, _, navigation) => {
      if (method === 'Runtime.callFunctionOn' || method === 'Page.reload') {
        expect(navigation).toBe(1);
        if (action !== 'reload')
          expect(params).toMatchObject({
            executionContextId: 23,
            arguments: [{ value: action === 'back' ? -1 : 1 }],
          });
        f.state.navigation++;
        f.state.url = expected;
        return { result: { value: expected } };
      }
      return undefined;
    });
    await f.request({ action: 'snapshot' });
    expect(await f.request({ action })).toEqual({
      success: true,
      data: { url: expected, title: page.title },
    });
    expect(f.calls.at(-1)).toMatchObject({ method: 'Page.getFrameTree', navigation: 2 });
    expect(f.calls.some((c) => c.method === 'Page.navigate')).toBe(false);
    await expect(f.request({ action: 'click', selector: '@e2' })).rejects.toMatchObject({
      message: 'browser_stale_element',
      dispatched: false,
    });
  }
});

test('history distinguishes a missing adjacent entry from an uncertain destination or interruption', async () => {
  for (const mode of ['missing', 'redirect', 'cancel', 'exception'] as const) {
    const controller = new AbortController();
    const f = fixture(async (method) => {
      if (method !== 'Runtime.callFunctionOn') return;
      if (mode === 'missing') return { result: { value: null } };
      if (mode === 'exception') return { exceptionDetails: {}, result: { value: null } };
      if (mode === 'cancel') controller.abort();
      else f.state.navigation++;
      return { result: { value: 'https://example.test/other' } };
    });
    await expect(f.request({ action: 'forward' }, controller.signal)).rejects.toMatchObject({
      message: mode === 'missing' ? 'browser_history_unavailable' : 'browser_action_interrupted',
      dispatched: mode !== 'missing',
    });
    expect(f.calls.filter((c) => c.method === 'Runtime.callFunctionOn')).toHaveLength(1);
    expect(f.inputs()).toHaveLength(0);
  }
});

test('the host completes a held mousedown when it handles its modal, without a second release', async () => {
  const f = fixture(async (_method, params) =>
    params.type === 'mousePressed' ? { dialogOpened: true } : undefined,
  );
  await f.request({ action: 'snapshot' });
  await f.request({ action: 'click', selector: '@e2' });
  expect(f.inputs().map((c) => c.params.type)).toEqual(['mousePressed']);
  expect(f.calls.at(-1)?.method).toBe('Runtime.releaseObject');
});

test('accelerators omit text, wheel axes have signs and an interrupted key pair cannot replay', async () => {
  const f = fixture();
  await f.request({ action: 'press', key: 'Meta+Shift+A' });
  expect(
    f.inputs().map((c) => [c.params.type, c.params.modifiers, c.params.code, c.params.text]),
  ).toEqual([
    ['rawKeyDown', 12, 'KeyA', undefined],
    ['keyUp', 12, 'KeyA', undefined],
  ]);
  for (const [direction, deltaX, deltaY] of [
    ['left', -1, 0],
    ['right', 1, 0],
    ['up', 0, -1],
    ['down', 0, 1],
  ] as const) {
    await f.request({ action: 'scroll', direction, amount: 1 });
    expect(f.inputs().at(-1)).toMatchObject({
      navigation: 1,
      params: { type: 'mouseWheel', deltaX, deltaY },
    });
  }
  const g = fixture(async (_method, params) => {
    if (params.type === 'keyUp') throw new BrowserTransportError('stale', false);
  });
  await expect(g.request({ action: 'press', key: 'Enter' })).rejects.toMatchObject({
    dispatched: true,
  });
  expect(g.inputs().map((c) => c.params.type)).toEqual(['keyDown', 'keyUp']);
});

test('disabled and mixed controls reject writes, checked boxes are idempotent and radios cannot be unchecked', async () => {
  for (const [role, attr, value, action, expected] of [
    ['checkbox', 'checked', 'true', 'check', 'noop'],
    ['checkbox', 'checked', 'false', 'uncheck', 'noop'],
    ['checkbox', 'checked', 'true', 'uncheck', 'click'],
    ['checkbox', 'checked', 'mixed', 'check', 'browser_element_not_checkable'],
    ['radio', 'checked', 'true', 'uncheck', 'browser_element_not_checkable'],
    ['button', 'disabled', true, 'click', 'browser_element_disabled'],
    ['button', 'disabled', false, 'fill', 'browser_element_not_editable'],
  ] as const) {
    let checked = value === 'true';
    const f = fixture(async (method, params) => {
      if (
        method === 'Runtime.callFunctionOn' &&
        String(params.functionDeclaration).includes('kiteCheckedState')
      )
        return { result: { value: checked } };
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased')
        checked = !checked;
      if (method === 'Accessibility.getFullAXTree')
        return {
          nodes: [
            { nodeId: '1', role: text('RootWebArea'), childIds: ['2'] },
            {
              nodeId: '2',
              backendDOMNodeId: 42,
              role: text(role),
              properties: [{ name: attr, value: { value } }],
            },
          ],
        };
      return undefined;
    });
    await f.request({ action: 'snapshot' });
    const input = f.request({ action, selector: '@e1', value: 'test' });
    if (expected === 'noop' || expected === 'click')
      expect(await input).toEqual({
        success: true,
        data: expected === 'noop' ? { inputDispatched: false } : {},
      });
    else await expect(input).rejects.toMatchObject({ message: expected, dispatched: false });
    expect(f.inputs().length).toBe(expected === 'click' ? 2 : 0);
  }
});

test('text control descendants never become page text, wait matches or additional targets', () => {
  for (const role of ['textbox', 'searchbox', 'spinbutton', 'combobox', 'generic']) {
    const doc = new AccessibleDocument();
    const observed = doc.observe(
      {
        nodes: [
          { nodeId: 'root', role: text('RootWebArea'), childIds: ['field', 'status'] },
          {
            nodeId: 'field',
            role: text(role),
            name: text('行程'),
            backendDOMNodeId: 20,
            properties: ['combobox', 'generic'].includes(role)
              ? [{ name: 'editable', value: text('plaintext') }]
              : [],
            value: text('private-field'),
            childIds: ['inner'],
          },
          { nodeId: 'inner', ignored: true, childIds: ['actual', 'link'] },
          { nodeId: 'actual', role: text('StaticText'), name: text('private-field') },
          { nodeId: 'link', role: text('link'), name: text('private-link'), backendDOMNodeId: 21 },
          { nodeId: 'status', role: text('status'), childIds: ['visible'] },
          { nodeId: 'visible', role: text('StaticText'), name: text('页面回执') },
        ],
      },
      page,
    );
    expect(JSON.stringify(observed)).not.toContain('private-');
    expect(doc.hasText('private-field')).toBe(false);
    expect(doc.hasText('页面回执')).toBe(true);
    expect(observed.snapshot).toContain('行程');
    if (role === 'generic') expect(doc.target('@e1', page.navigation).role).toBe('textbox');
  }
});

test('waiting returns the first verified human prompt instead of polling for business success', async () => {
  let reads = 0;
  const f = fixture(async (method) => {
    if (method !== 'Accessibility.getFullAXTree') return;
    const label = ++reads === 1 ? '等待中' : '请拖动滑块完成安全验证';
    return {
      nodes: [
        { nodeId: '1', role: text('RootWebArea'), childIds: ['2'] },
        { nodeId: '2', role: text('StaticText'), name: text(label) },
      ],
    };
  });
  const result = await f.request({ action: 'wait', text: '预约结果', timeout: 1500 });
  expect(result).toMatchObject({
    success: true,
    data: { snapshot: expect.stringContaining('滑块') },
  });
  expect(reads).toBe(2);
  expect(f.inputs()).toEqual([]);
});
test('a scroll uses the measured point, and an ambiguous target receives no wheel event', async () => {
  const f = fixture();
  await f.request({ action: 'scroll', direction: 'down', amount: 120 });
  expect(f.inputs().at(-1)).toMatchObject({
    params: { type: 'mouseWheel', x: 75, y: 20, deltaY: 120 },
  });
  const ambiguous = fixture(async (method) =>
    method === 'Runtime.callFunctionOn' ? { result: { value: null } } : undefined,
  );
  await expect(
    ambiguous.request({ action: 'scroll', direction: 'down', amount: 120 }),
  ).rejects.toMatchObject({
    message: 'browser_scroll_target_unavailable',
    dispatched: false,
  });
  expect(ambiguous.inputs()).toEqual([]);
});
test('a blocked popup is signalled without exposing or following its destination', async () => {
  const f = fixture(async (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased')
      Object.assign(f.state, { popupBlocked: true });
  });
  await f.request({ action: 'snapshot' });
  expect(await f.request({ action: 'click', selector: '@e2' })).toEqual({
    success: true,
    data: { popupBlocked: true },
  });
  expect(await f.request({ action: 'snapshot' })).toMatchObject({ data: { popupBlocked: true } });
  expect(f.inputs()).toHaveLength(2);
  expect(f.calls.some((c) => c.method === 'Page.navigate')).toBe(false);
});

test('an update during the first AX read wakes a long wait without forwarding event contents', async () => {
  let reads = 0;
  const f = fixture(async (method) => {
    if (method !== 'Accessibility.getFullAXTree') return;
    const tree = ax();
    if (++reads === 1) for (let i = 0; i < 100; i++) f.changes.dispatchEvent(new Event('change'));
    else tree.nodes[0]!.name = text('完成');
    return tree;
  });
  const result = await f.request({ action: 'wait', text: '完成', timeout: 300000 });
  expect(result).toMatchObject({
    success: true,
    data: { snapshot: expect.stringContaining('完成') },
  });
  expect(reads).toBe(2);
  expect(f.inputs()).toEqual([]);
}, 1500);

test('a quiet wait checks again at expiry and never follows a replaced document', async () => {
  const f = fixture();
  const pending = f.request({ action: 'wait', text: '未出现', timeout: 550 });
  await Bun.sleep(310);
  expect(f.calls).toHaveLength(1);
  f.state.navigation++;
  // Let the expiry timer run before asserting the rejection on Windows Bun.
  const error = await pending.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe('browser_page_observation_changed');
  expect(f.calls.every((c) => c.navigation === 1)).toBe(true);
});

test('abort while parked removes the listener and does not issue another read', async () => {
  const f = fixture();
  const abort = new AbortController();
  const waiting = f.request({ action: 'wait', text: '未出现', timeout: 180000 }, abort.signal);
  await Bun.sleep(20);
  abort.abort(Error('stop-wait'));
  await expect(waiting).rejects.toThrow('stop-wait');
  f.changes.dispatchEvent(new Event('change'));
  expect(f.calls).toHaveLength(1);
});
