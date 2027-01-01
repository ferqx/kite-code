import { expect, test } from 'bun:test';
import type { Json } from '@kite-ai/agent/extensions';
import { createPageDriver } from '../../src/browser-script/page-driver';

function setup() {
  const state = { navigation: 1, url: 'https://gesture.invalid/', title: 'Demo' };
  const calls: string[] = [];
  const abort = new AbortController();
  const hooks = { onStart: async () => {}, focus: true };
  const driver = createPageDriver({
    async read(signal) {
      signal.throwIfAborted();
      return { ...state };
    },
    async send(method, params, signal, navigation) {
      signal.throwIfAborted();
      expect(navigation).toBe(1);
      if (method === 'Accessibility.getFullAXTree')
        return {
          nodes: [
            { nodeId: 'r', role: { value: 'RootWebArea' }, childIds: ['a', 'b'] },
            {
              nodeId: 'a',
              role: { value: 'button' },
              name: { value: 'Tap' },
              backendDOMNodeId: 42,
            },
            {
              nodeId: 'b',
              role: { value: 'textbox' },
              name: { value: 'Editor' },
              backendDOMNodeId: 43,
            },
          ],
        };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 5 };
      if (method === 'DOM.resolveNode')
        return { object: { objectId: String(params.backendNodeId) } };
      if (method === 'Runtime.callFunctionOn') {
        if (params.returnByValue === false) return { result: { objectId: 'binding' } };
        if (params.objectId === 'binding') {
          const args = params.arguments as { value: string }[] | undefined;
          if (args?.length) calls.push(args[0]!.value);
          return { result: { value: hooks.focus } };
        }
        return { result: { value: { x: 40, y: 20, width: 80, height: 40 } } };
      }
      if (method === 'Runtime.releaseObject') return {};
      if (method === 'Input.dispatchTouchEvent') {
        calls.push(String(params.type));
        if (params.type === 'touchStart') await hooks.onStart();
        return {};
      }
      throw Error('Unexpected unbound event');
    },
  });
  const request = (command: Record<string, Json>, signal = new AbortController().signal) =>
    driver.request(command, signal);
  return { request, abort, calls, hooks, state };
}

test('tap cancellation uses only the original live document and consumes the reference', async () => {
  for (const mode of ['cancel', 'focus', 'replaced', 'modal'] as const) {
    const f = setup();
    await f.request({ action: 'snapshot' });
    const tap = { action: 'tap', selector: '@e1' };
    const gate = Promise.withResolvers<void>(),
      entered = Promise.withResolvers<void>();
    f.hooks.onStart = async () => {
      entered.resolve();
      if (mode === 'replaced') f.state.navigation++;
      if (mode === 'focus') f.hooks.focus = false;
      if (mode === 'cancel' || mode === 'replaced') f.abort.abort();
      if (mode === 'modal') await gate.promise;
    };
    const result = f.request(tap, f.abort.signal);
    await entered.promise;
    expect(f.calls).toEqual(['touchStart']);
    if (mode === 'modal') {
      await expect(f.request(tap)).rejects.toThrow('browser_stale_element');
      gate.resolve();
      expect(await result).toEqual({ success: true, data: {} });
      expect(f.calls).toEqual(['touchStart', 'touchEnd']);
    } else {
      await expect(result).rejects.toMatchObject({ dispatched: true });
      expect(f.calls).toEqual(mode === 'replaced' ? ['touchStart'] : ['touchStart', 'touchCancel']);
    }
    await expect(f.request(tap)).rejects.toThrow('browser_stale_element');
  }
});

test('ordinary type always goes through the bound edit and rejects a changed selection before insertion', async () => {
  for (const focus of [true, false]) {
    const f = setup();
    f.hooks.focus = focus;
    await f.request({ action: 'snapshot' });
    const edit = f.request({ action: 'type', selector: '@e2', value: 'append' });
    if (focus) expect(await edit).toEqual({ success: true, data: {} });
    else await expect(edit).rejects.toMatchObject({ dispatched: false });
    expect(f.calls).toEqual(focus ? ['validate', 'insert', 'dispose'] : ['validate', 'dispose']);
  }
});
