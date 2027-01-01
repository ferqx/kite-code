import { expect, test } from 'bun:test';
import { BrowserTransportError, type BrowserWaitCondition } from '@kite-ai/agent/browser';
import type { OwnedDocumentPort } from '../../src/browser-script/page-driver';
import { waitForCondition } from '../../src/browser-script/wait-condition';

function ax(names: string[] = ['Save'], missing = false) {
  return {
    nodes: [
      {
        nodeId: 'root',
        role: { value: 'RootWebArea' },
        childIds: [...names.map((_, i) => String(i)), ...(missing ? ['gone'] : [])],
      },
      ...names.map((name, i) => ({
        nodeId: String(i),
        backendDOMNodeId: 10 + i,
        name: { value: name },
        role: { value: 'button' },
        properties: [{ name: 'disabled', value: { value: true } }],
      })),
    ],
  };
}

function fixture() {
  const changes = new EventTarget();
  const state = { navigation: 1, url: 'https://example.test/a', title: 'Example' };
  const watched: number[] = [];
  const stopped: number[] = [];
  const calls: { method: string; navigation?: number; params: Record<string, unknown> }[] = [];
  const data = { tree: ax(), visible: true, loaded: true, onAX: () => {}, onWatch: () => {} };
  const port: OwnedDocumentPort = {
    changes,
    watch(navigation) {
      watched.push(navigation);
      data.onWatch();
      return () => {
        stopped.push(navigation);
      };
    },
    async read(signal) {
      signal.throwIfAborted();
      return { ...state };
    },
    async send(method, params, signal, navigation) {
      signal.throwIfAborted();
      calls.push({ method, params, navigation });
      if (state.navigation !== navigation)
        throw new BrowserTransportError('browser_page_observation_changed', false);
      if (method === 'Accessibility.getFullAXTree') {
        const tree = data.tree;
        data.onAX();
        return tree;
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'page' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'node' } };
      if (
        method === 'Runtime.callFunctionOn' &&
        String(params.functionDeclaration).includes('kiteElementPresence')
      )
        return { result: { value: [] } };
      if (method === 'Runtime.callFunctionOn')
        return { result: { value: params.objectId ? { value: data.visible } : data.loaded } };
      if (method === 'Runtime.releaseObject') return {};
      throw Error(method);
    },
  };
  const run = (
    condition: BrowserWaitCondition,
    timeout = 30,
    signal = new AbortController().signal,
  ) => waitForCondition(port, condition, timeout, signal);
  return { run, changes, state, watched, stopped, calls, data, port };
}

test('immediate form checks keep the task card operating, explicit text waits publish before reading', async () => {
  const f = fixture();
  await f.run({ kind: 'load', state: 'domcontentloaded' });
  await f.run({ kind: 'url', url: f.state.url });
  await f.run({ kind: 'element', state: 'visible', locator: { role: 'button', name: 'Save' } });
  expect(f.watched).toEqual([]);
  f.data.tree.nodes[1]!.role.value = 'StaticText';
  f.data.onAX = () => expect(f.watched).toEqual([1]);
  await waitForCondition(
    f.port,
    { kind: 'text', text: 'Save' },
    5000,
    new AbortController().signal,
  );
  expect(f.stopped).toEqual([1]);
});

test('a first miss arms once and immediately rechecks even without a change event', async () => {
  const f = fixture();
  f.data.tree = ax([]);
  f.data.onWatch = () => {
    expect(f.calls.filter((c) => c.method === 'Accessibility.getFullAXTree')).toHaveLength(1);
    f.data.tree = ax();
  };
  const result = await f.run(
    { kind: 'element', state: 'attached', locator: { role: 'button' } },
    5000,
  );
  expect(result.snapshot).toContain('Save');
  expect(f.calls.filter((c) => c.method === 'Accessibility.getFullAXTree')).toHaveLength(2);
  expect(f.watched).toEqual([1]);
  expect(f.stopped).toEqual([1]);
}, 1500);

test('element waits distinguish incomplete, ambiguous, absent, hidden and indexed disabled matches', async () => {
  const f = fixture();
  const locator = { role: 'button', name: 'Save' };
  const hidden = { kind: 'element', state: 'hidden', locator } as const;
  f.data.tree = ax([], true);
  await expect(f.run(hidden)).rejects.toThrow('browser_locator_incomplete');
  f.data.tree = ax(Array(201).fill('Other'));
  await expect(f.run({ ...hidden, state: 'detached' })).rejects.toThrow(
    'browser_locator_incomplete',
  );
  f.data.tree = ax(['Save', 'Save']);
  await expect(f.run(hidden)).rejects.toThrow('browser_locator_ambiguous');
  f.data.visible = false;
  expect(await f.run({ ...hidden, locator: { ...locator, index: -1 } })).not.toHaveProperty(
    'waitExpired',
  );
  expect(f.calls.find((call) => call.method === 'DOM.resolveNode')?.params.backendNodeId).toBe(11);
  expect(
    await f.run({ ...hidden, state: 'detached', locator: { ...locator, index: 0 } }),
  ).toHaveProperty('waitExpired', true);
  f.data.tree = ax([]);
  expect(await f.run({ ...hidden, state: 'detached' })).not.toHaveProperty('waitExpired');
  expect(f.stopped).toEqual(f.watched);
});

test('URL waits follow the same port at expiry, with anchored literal segments and bounded wildcard matching', async () => {
  const f = fixture();
  const pending = f.run({ kind: 'url', url: 'https://*.test/*?q=[x]' }, 60);
  await Bun.sleep(10);
  f.state.navigation++;
  f.state.url = 'https://example.test/done?q=[x]';
  expect(await pending).toMatchObject({ origin: f.state.url });
  expect(f.watched).toEqual([1, 2]);
  expect(f.stopped).toEqual([1, 2]);
  expect(await f.run({ kind: 'url', url: '*.test/*?q=x' })).toHaveProperty('waitExpired', true);
  expect(await f.run({ kind: 'url', url: f.state.url })).not.toHaveProperty('waitExpired');
});

test('navigation racing an element read fails, load rebinds and uses the exact navigation', async () => {
  for (const follow of [false, true]) {
    const f = fixture();
    f.data.onAX = () => {
      f.data.onAX = () => {};
      f.state.navigation++;
    };
    if (!follow) {
      await expect(
        f.run({ kind: 'element', state: 'attached', locator: { role: 'button' } }),
      ).rejects.toThrow('browser_page_observation_changed');
      expect(f.watched).toEqual([]);
    } else {
      expect(await f.run({ kind: 'load', state: 'domcontentloaded' })).not.toHaveProperty(
        'waitExpired',
      );
      const call = f.calls.find((c) => c.method === 'Runtime.callFunctionOn');
      expect(call?.navigation).toBe(2);
      expect(call?.params.arguments).toEqual([{ value: 'domcontentloaded' }]);
    }
    expect(f.stopped).toEqual(f.watched);
  }
});

test('an update during the AX read wakes the wait and a challenge stops it before another check', async () => {
  const f = fixture();
  f.data.tree = ax([]);
  f.data.onAX = () => {
    // Race the read after the initial miss so only the armed listener can
    // wake this long wait before its quiet-page fallback.
    if (!f.watched.length) return;
    f.data.tree = ax(['请拖动滑块完成安全验证', 'Save']);
    f.data.tree.nodes[1]!.role.value = 'StaticText';
    f.changes.dispatchEvent(new Event('change'));
  };
  expect(
    await f.run({ kind: 'element', state: 'visible', locator: { role: 'button' } }, 300000),
  ).toMatchObject({ snapshot: expect.stringContaining('滑块') });
  expect(f.calls.map((c) => c.method)).toEqual([
    'Accessibility.getFullAXTree',
    'Page.getFrameTree',
    'Page.createIsolatedWorld',
    'Runtime.callFunctionOn',
    'Accessibility.getFullAXTree',
    'Page.getFrameTree',
    'Page.createIsolatedWorld',
    'Runtime.callFunctionOn',
    'Accessibility.getFullAXTree',
  ]);
}, 1500);

test('delay cancellation releases the watch and unsupported waits never read the page', async () => {
  const f = fixture();
  await expect(
    f.run({ kind: 'load', state: 'networkidle' } as unknown as BrowserWaitCondition),
  ).rejects.toThrow('browser_api_unavailable');
  await expect(
    f.run({
      kind: 'element',
      state: 'hidden',
      locator: { ref: 'e1' },
    } as unknown as BrowserWaitCondition),
  ).rejects.toThrow('browser_control_arguments_invalid');
  expect(f.watched).toEqual([]);
  const controller = new AbortController();
  const waiting = f.run({ kind: 'delay', ms: 10000 }, 10000, controller.signal);
  await Bun.sleep(10);
  controller.abort(Error('stop'));
  await expect(waiting).rejects.toThrow('stop');
  f.changes.dispatchEvent(new Event('change'));
  expect(f.calls).toHaveLength(2);
  expect(f.stopped).toEqual([1]);
  expect(await f.run({ kind: 'delay', ms: 10 })).not.toHaveProperty('waitExpired');
  expect(await f.run({ kind: 'delay', ms: 100 })).toHaveProperty('waitExpired', true);
});

test('networkidle requires a positive host observation on the current document, not elapsed time', async () => {
  const f = fixture();
  const condition = { kind: 'load', state: 'networkidle' } as const;
  const calls: number[] = [];
  f.port.idle = async (navigation, signal) => {
    signal.throwIfAborted();
    calls.push(navigation);
    return false;
  };
  expect(await f.run(condition, 30)).toHaveProperty('waitExpired', true);
  expect(calls.length).toBeGreaterThanOrEqual(2);
  expect(f.watched).toEqual([]);
  f.port.idle = async (navigation) => {
    calls.push(navigation);
    if (navigation === 1) {
      f.state.navigation++;
      f.state.url = 'https://example.test/after';
    }
    return true;
  };
  expect(await f.run(condition, 500)).toMatchObject({ origin: 'https://example.test/after' });
  expect(calls.slice(-2)).toEqual([1, 2]);
  expect(f.calls.every((call) => call.method === 'Accessibility.getFullAXTree')).toBe(true);
});
test('networkidle preserves cancellation and human verification before any idle success', async () => {
  const f = fixture();
  const condition = { kind: 'load', state: 'networkidle' } as const;
  const controller = new AbortController();
  f.port.idle = async () => {
    controller.abort(Error('stop-idle'));
    return true;
  };
  f.state.title = '请拖动滑块完成安全验证';
  expect(await f.run(condition, 500, controller.signal)).toMatchObject({ title: f.state.title });
  expect(controller.signal.aborted).toBe(false);
  f.state.title = 'Example';
  await expect(f.run(condition, 500, controller.signal)).rejects.toThrow('stop-idle');
});
