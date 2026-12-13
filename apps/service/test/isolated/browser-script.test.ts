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

function fixture(override?: OwnedDocumentPort['send']) {
  const calls: { method: string; params: Record<string, unknown>; navigation?: number }[] = [];
  const state = { ...page };
  const driver = createPageDriver({
    async read(signal) {
      signal.throwIfAborted();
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

test('a document change during or after observation never redirects an old input', async () => {
  const f = fixture(async (method) => {
    if (method === 'Accessibility.getFullAXTree') f.state.navigation++;
  });
  await expect(f.request({ action: 'snapshot' })).rejects.toMatchObject({
    message: 'browser_page_observation_changed',
    dispatched: false,
  });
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

test('wait observes page text, refuses metadata and stops polling on cancellation', async () => {
  const f = fixture();
  await f.request({ action: 'wait', text: '示例', timeout: 1000 });
  await expect(f.request({ action: 'wait', text: 'ref=e2', timeout: 20 })).rejects.toMatchObject({
    message: 'browser_wait_failed',
    dispatched: false,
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
