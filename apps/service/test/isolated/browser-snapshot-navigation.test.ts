import { expect, test } from 'bun:test';
import { listenBrowserPageHost } from '../../../desktop/electron/browser-page-channel';
import { NativeBrowserPageHost } from '../../../desktop/electron/browser-page-host';
import { createPageDriver } from '../../src/browser-script/page-driver';
import { createDesktopBrowserTransport } from '../../src/desktop-browser';

test('Main and Service read the new same-origin document once after racing a confirmed click', async () => {
  const host = new NativeBrowserPageHost();
  const id = 'original';
  const scope = { storeId: 'owned-store', sessionId: 'owned-session' };
  const page = { url: 'https://owned.test/start', title: 'Start' };
  const axEpochs: number[] = [];
  const mouse: unknown[] = [];
  let clicked = false;
  function tree(name: string) {
    return {
      nodes: [
        { nodeId: 'root', role: { value: 'RootWebArea' }, childIds: ['button'] },
        {
          nodeId: 'button',
          role: { value: 'button' },
          name: { value: name },
          backendDOMNodeId: 11,
        },
      ],
    };
  }
  host.add({
    id,
    scope,
    alive: () => true,
    attach() {},
    detach: () => true,
    waitForDocument: async () => true,
    async send(method, params) {
      if (method === 'Accessibility.getFullAXTree') {
        axEpochs.push(host.state(id)!.navigation);
        if (clicked && axEpochs.length === 2) {
          Object.assign(page, { url: 'https://owned.test/results', title: 'Results' });
          host.navigate(id);
          return tree('stale start button');
        }
        return tree(clicked ? 'fresh results button' : 'start button');
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'button' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { x: 30, y: 30 } } };
      if (method === 'Input.dispatchMouseEvent') {
        mouse.push(params.type);
        clicked ||= params.type === 'mouseReleased';
      }
      return {};
    },
    typingCursor: async () => null,
    onEvent: () => () => {},
    decorate() {},
    changed() {},
    capture: async () => ({}),
    captureMeta: () => null,
  });
  host.configureGrantContext({
    selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
    create: () => {
      throw Error('must_not_replace_original_tab');
    },
    describe: () => page,
    close() {},
  });
  host.arm(id, scope);
  const channel = await listenBrowserPageHost(host);
  const owner = new AbortController();
  const transport = createDesktopBrowserTransport(
    { driver: createPageDriver },
    channel.startup,
    { sessionId: scope.sessionId, executionId: 'job', signal: owner.signal },
    { browserId: 'browser', storeId: async () => scope.storeId, manualDialogs: async () => true },
  );
  try {
    await transport.ready;
    await transport.request({ action: 'launch' }, owner.signal);
    const identity = transport.sharedPageIdentity!();
    await transport.request({ action: 'snapshot' }, owner.signal);
    await transport.request({ action: 'click', selector: '@e1' }, owner.signal);
    const result = await transport.request({ action: 'snapshot' }, owner.signal);
    expect(result).toMatchObject({
      success: true,
      data: {
        origin: 'https://owned.test/results',
        snapshot: expect.stringContaining('fresh results button'),
      },
    });
    expect(JSON.stringify(result)).not.toContain('stale start button');
    expect(axEpochs).toEqual([0, 0, 1]);
    expect(mouse).toEqual(['mousePressed', 'mouseReleased']);
    expect(transport.sharedPageIdentity!()).toEqual(identity);
  } finally {
    await transport.close();
    owner.abort();
    await channel.close();
  }
});

test('Main and Service retain acknowledged keyDown navigation without sending stale keyUp', async () => {
  const host = new NativeBrowserPageHost();
  const id = 'original';
  const scope = { storeId: 'owned-store', sessionId: 'owned-session' };
  const page = { url: 'https://owned.test/start', title: 'Start' };
  const axEpochs: number[] = [];
  const keys: unknown[] = [];
  let pressed = false;
  function tree(name: string) {
    return {
      nodes: [
        { nodeId: 'root', role: { value: 'RootWebArea' }, childIds: ['button'] },
        {
          nodeId: 'button',
          role: { value: 'button' },
          name: { value: name },
          backendDOMNodeId: 11,
        },
      ],
    };
  }
  host.add({
    id,
    scope,
    alive: () => true,
    attach() {},
    detach: () => true,
    waitForDocument: async () => true,
    async send(method, params) {
      if (method === 'Accessibility.getFullAXTree') {
        axEpochs.push(host.state(id)!.navigation);
        return tree(pressed ? 'fresh results button' : 'start button');
      }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'DOM.resolveNode') return { object: { objectId: 'button' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { x: 30, y: 30 } } };
      if (method === 'Input.dispatchKeyEvent') {
        keys.push(params.type);
        if (params.type === 'keyDown') {
          pressed = true;
          Object.assign(page, { url: 'https://owned.test/results', title: 'Results' });
          host.navigate(id);
        }
      }
      return {};
    },
    typingCursor: async () => null,
    onEvent: () => () => {},
    decorate() {},
    changed() {},
    capture: async () => ({}),
    captureMeta: () => null,
  });
  host.configureGrantContext({
    selectedScope: () => ({ ...scope, generation: 1, viewSelection: 1 }),
    create: () => {
      throw Error('must_not_replace_original_tab');
    },
    describe: () => page,
    close() {},
  });
  host.arm(id, scope);
  const channel = await listenBrowserPageHost(host);
  const owner = new AbortController();
  const transport = createDesktopBrowserTransport(
    { driver: createPageDriver },
    channel.startup,
    { sessionId: scope.sessionId, executionId: 'job', signal: owner.signal },
    { browserId: 'browser', storeId: async () => scope.storeId, manualDialogs: async () => true },
  );
  try {
    await transport.ready;
    await transport.request({ action: 'launch' }, owner.signal);
    const identity = transport.sharedPageIdentity!();
    await transport.request({ action: 'snapshot' }, owner.signal);
    expect(await transport.request({ action: 'press', key: 'Enter' }, owner.signal)).toMatchObject({
      success: true,
      data: { keyReleaseSkipped: true },
    });
    const result = await transport.request({ action: 'snapshot' }, owner.signal);
    expect(result).toMatchObject({
      success: true,
      data: {
        origin: 'https://owned.test/results',
        snapshot: expect.stringContaining('fresh results button'),
      },
    });
    expect(JSON.stringify(result)).not.toContain('stale start button');
    expect(axEpochs).toEqual([0, 1]);
    expect(keys).toEqual(['keyDown']);
    expect(transport.sharedPageIdentity!()).toEqual(identity);
  } finally {
    await transport.close();
    owner.abort();
    await channel.close();
  }
});
