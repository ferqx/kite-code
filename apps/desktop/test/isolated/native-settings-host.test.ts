import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { IpcMain, WebContentsView } from 'electron';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { addNativeWindowView } from '../../electron/native-overlay-layer';
import type { NativeRootWindow } from '../../electron/native-root-window';
import { createNativeSettingsHost } from '../../electron/native-settings-host';
import type { NativeUserMcpSubmission } from '../../src/mcp-bridge';
import { nativeEventChannel } from '../../src/native-bridge';
import {
  isNativeSettingsReply,
  isNativeSettingsRequest,
  isNativeSettingsState,
  type NativeSettingsState,
  nativeSettingsActionChannel,
  nativeSettingsCloseChannel,
  nativeSettingsOverlayEventChannel,
  nativeSettingsOverlayRequestChannel,
  nativeSettingsPresentChannel,
  nativeSettingsPrewarmChannel,
  nativeSettingsReplyChannel,
  nativeSettingsRequestCloseChannel,
  nativeSettingsStateChannel,
  projectNativeSettingsReply,
  projectNativeSettingsState,
} from '../../src/native-settings-bridge';

const rootUrl = 'file:///kite/index.html';
const url = 'file:///kite/settings.html';
const state = {
  instanceId: 'first',
  generation: 12,
  storeId: 'store',
  selection: { storeId: 'store', session: { id: 'session' } },
  webSearchSessionId: 'session',
  canReadWebSearch: true,
  windowsShell: false,
  editor: 'vscode',
  appearance: 'system',
  theme: 'light',
} as const satisfies NativeSettingsState;

test('worktree directory browse accepts only a picker request and a selected folder or cancellation', () => {
  const request = { method: 'settings.general.worktree.pick', generation: 12 };
  const picked = { kind: 'settings.general.worktree.picked', directoryPath: 'C:/Work Trees' };
  expect(isNativeSettingsRequest(request)).toBe(true);
  expect(isNativeSettingsRequest({ ...request, directoryPath: 'C:/Work Trees' })).toBe(false);
  expect(isNativeSettingsReply({ ok: true, value: picked })).toBe(true);
  expect(isNativeSettingsReply({ ok: true, value: null })).toBe(true);
  expect(isNativeSettingsReply({ ok: true, value: { ...picked, directoryPath: 5 } })).toBe(false);
});

test('the application catalogue relays only opaque app identifiers and display data', () => {
  const request = { method: 'settings.general.fileApplications.read', generation: 12 };
  const app = { id: 'app:0123456789abcdef0123456789abcdef', label: 'Editor' };
  const result = {
    kind: 'settings.general.fileApplications',
    applications: [{ id: 'system-default', label: '系统默认应用' }, app],
    preferred: app.id,
    incomplete: false,
  };
  expect(isNativeSettingsRequest(request)).toBe(true);
  expect(isNativeSettingsRequest({ ...request, path: '/path/to/editor' })).toBe(false);
  expect(isNativeSettingsReply({ ok: true, value: result })).toBe(true);
  expect(isNativeSettingsReply({ ok: true, value: { ...result, applications: [app, app] } })).toBe(
    false,
  );
  expect(
    isNativeSettingsReply({
      ok: true,
      value: { ...result, applications: [...result.applications, { ...app, path: '/app' }] },
    }),
  ).toBe(false);
  expect(
    isNativeSettingsReply({
      ok: true,
      value: { ...result, applications: [...result.applications, { ...app, icon: 'file:///app' }] },
    }),
  ).toBe(false);
});

test('the settings overlay admits only scoped plugin state and rollback requests', () => {
  const scope = {
    generation: 12,
    expectedStoreId: 'store',
    workspaceId: 'workspace',
    pluginId: 'plugin',
  };
  const toggle = { ...scope, method: 'settings.plugins.setEnabled', enabled: false };
  const rollback = { ...scope, method: 'settings.plugins.rollback', revision: 'a'.repeat(40) };
  expect(isNativeSettingsRequest(toggle)).toBe(true);
  expect(isNativeSettingsRequest(rollback)).toBe(true);
  expect(isNativeSettingsRequest({ ...toggle, enabled: 'false' })).toBe(false);
  expect(isNativeSettingsRequest({ ...rollback, revision: 'main' })).toBe(false);
  expect(isNativeSettingsRequest({ ...rollback, path: 'plugins/docs' })).toBe(false);
  expect(
    isNativeSettingsRequest({
      method: 'settings.plugins.marketplace.list',
      generation: 12,
      expectedStoreId: 'store',
    }),
  ).toBe(false);
});

test('Python preparation accepts only a scoped confirmation or cancellation and verified display facts', () => {
  const prepare = {
    method: 'settings.plugins.mcp.python',
    generation: 12,
    expectedStoreId: 'store',
    workspaceId: 'workspace',
    sessionId: 'session',
    pluginId: 'plugin',
    serverId: 'registry-server',
    observationId: 140,
    operation: 'prepare',
  };
  expect(isNativeSettingsRequest(prepare)).toBe(true);
  expect(isNativeSettingsRequest({ ...prepare, attemptId: 'attempt' })).toBe(false);
  expect(isNativeSettingsRequest({ ...prepare, origin: 'https://example.com' })).toBe(false);
  expect(isNativeSettingsRequest({ ...prepare, observationId: 0 })).toBe(false);
  expect(isNativeSettingsRequest({ ...prepare, operation: 'cancel' })).toBe(false);
  expect(isNativeSettingsRequest({ ...prepare, operation: 'cancel', attemptId: 'attempt' })).toBe(
    true,
  );
  const release = { version: '3.14.7', origin: 'https://www.python.org', sha256: 'a'.repeat(64) };
  const python = { status: 'preparing', attemptId: 'attempt', release };
  const result = (facts: unknown) => ({
    ok: true,
    value: { kind: 'settings.plugins.mcp.python', serverId: 'registry-server', python: facts },
  });
  expect(isNativeSettingsReply(result(python))).toBe(true);
  expect(isNativeSettingsReply(result({ ...python, attemptId: undefined }))).toBe(false);
  expect(
    isNativeSettingsReply(result({ ...python, release: { ...release, path: 'unexpected' } })),
  ).toBe(false);
  expect(
    isNativeSettingsReply(
      result({ ...python, release: { ...release, origin: 'https://user@example.com' } }),
    ),
  ).toBe(false);
  expect(
    isNativeSettingsReply(
      result({ status: 'unavailable', error: 'mcp_registry_python_unavailable' }),
    ),
  ).toBe(true);
});

class Contents extends EventEmitter {
  readonly mainFrame: { url: string };
  readonly messages: { channel: string; value: unknown }[] = [];
  private destroyed = false;
  private windowOpen?: (input: { url: string }) => { action: string };
  constructor(url: string) {
    super();
    this.mainFrame = { url };
  }
  send(channel: string, value: unknown) {
    this.messages.push({ channel, value });
  }
  sent(channel: string) {
    return this.messages.filter((item) => item.channel === channel).map((item) => item.value);
  }
  isDestroyed() {
    return this.destroyed;
  }
  isFocused() {
    return false;
  }
  getZoomFactor() {
    return 1;
  }
  focus() {}
  setWindowOpenHandler(handler: NonNullable<Contents['windowOpen']>) {
    this.windowOpen = handler;
  }
  tryOpen(url: string) {
    return this.windowOpen?.({ url });
  }
  async loadURL() {}
  close() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}
class Surface {
  readonly webContents: Contents;
  visible = true;
  bounds = { x: 13, y: 22, width: 500, height: 450 };
  constructor(url: string) {
    this.webContents = new Contents(url);
  }
  setVisible(visible: boolean) {
    this.visible = visible;
  }
  getVisible() {
    return this.visible;
  }
  getBounds() {
    return this.bounds;
  }
  setBounds(bounds: typeof this.bounds) {
    this.bounds = bounds;
  }
  setBackgroundColor() {}
}

function fixture({ failFirstCreation = false, prewarm = true } = {}) {
  const root = new Surface(rootUrl);
  const browser = new Surface('https://example.test');
  const preview = new Surface('file:///kite/preview.html');
  const layer = new Surface(url);
  const content = Object.assign(new EventEmitter(), {
    children: [root, browser, preview],
    addChildView(view: Surface, index?: number) {
      this.removeChildView(view);
      this.children.splice(index ?? this.children.length, 0, view);
    },
    removeChildView(view: Surface) {
      const index = this.children.indexOf(view);
      if (index >= 0) this.children.splice(index, 1);
    },
  });
  const window = Object.assign(new EventEmitter(), {
    contentView: content,
    webContents: root.webContents,
    getContentSize: () => [1000, 800],
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => true,
  });
  let higher = false;
  let handler: ((...args: unknown[]) => unknown) | undefined;
  const ipc = Object.assign(new EventEmitter(), {
    handle(channel: string, listener: (...args: unknown[]) => unknown) {
      if (channel === nativeSettingsOverlayRequestChannel) handler = listener;
    },
    removeHandler() {
      handler = undefined;
    },
  });
  const external: string[] = [];
  let creations = 0;
  const independent = Object.assign(new EventEmitter(), {
    contentView: { ...content, children: [] as Surface[] },
    shows: 0,
    focuses: 0,
    focus() {
      this.focuses++;
    },
    show() {
      this.shows++;
    },
    hide() {},
    destroy() {},
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getContentSize: () => [900, 700],
  });
  const host = createNativeSettingsHost({
    prewarm,
    createWindow: () => independent as unknown as import('electron').BaseWindow,
    window: window as unknown as NativeRootWindow,
    ipcMain: ipc as unknown as IpcMain,
    rootUrl,
    url,
    createView: () => {
      creations++;
      if (failFirstCreation && creations === 1) throw Error('test_settings_create_failed');
      return layer as unknown as WebContentsView;
    },
    theme: () => 'dark',
    higherModalActive: () => higher,
    openRepository: (url) => {
      external.push(url);
    },
  });
  const source = (sender: Contents, senderFrame = sender.mainFrame) => ({ sender, senderFrame });
  const rootSource = source(root.webContents);
  const layerSource = source(layer.webContents);
  return {
    host,
    independent,
    external,
    root,
    browser,
    preview,
    layer,
    window,
    creations: () => creations,
    prewarm(from = rootSource, ...args: unknown[]) {
      ipc.emit(nativeSettingsPrewarmChannel, from, ...args);
    },
    preempt(value: boolean) {
      higher = value;
    },
    open(value: unknown = state, opening = true) {
      ipc.emit(nativeSettingsPresentChannel, rootSource, value, opening);
    },
    ready() {
      ipc.emit(nativeSettingsOverlayEventChannel, layerSource, 'ready');
    },
    presented(id = 'first', from = layerSource) {
      ipc.emit(nativeSettingsOverlayEventChannel, from, id, 'presented');
    },
    request(value: unknown, origin: 'layer' | 'root' | 'child' = 'layer', id = 'first') {
      const sender =
        origin === 'root'
          ? rootSource
          : origin === 'child'
            ? source(layer.webContents, { ...layer.webContents.mainFrame })
            : layerSource;
      return handler?.(sender, id, value);
    },
    intent(value: unknown) {
      ipc.emit(nativeSettingsOverlayEventChannel, layerSource, 'first', value);
    },
    reply(request: { requestId: string }, value: unknown, foreign = false) {
      ipc.emit(
        nativeSettingsReplyChannel,
        foreign ? layerSource : rootSource,
        'first',
        request.requestId,
        value,
      );
    },
    close(id = 'first') {
      ipc.emit(nativeSettingsCloseChannel, rootSource, id);
    },
    actions: () => root.webContents.sent(nativeSettingsActionChannel),
  };
}

test('on-demand settings skip idle creation and still open on first request', async () => {
  const f = fixture({ prewarm: false });
  try {
    f.prewarm();
    expect(f.creations()).toBe(0);
    f.open(state);
    expect(f.creations()).toBe(1);
    f.ready();
    await Bun.sleep(0);
    expect(f.layer.visible).toBeTrue();
  } finally {
    f.host.dispose();
  }
});

test('settings prewarm loads the hidden surface without admitting input or data', async () => {
  const f = fixture();
  try {
    f.prewarm({ sender: f.browser.webContents, senderFrame: f.browser.webContents.mainFrame });
    f.prewarm({ sender: f.root.webContents, senderFrame: { ...f.root.webContents.mainFrame } });
    f.prewarm(undefined, state);
    expect(f.creations()).toBe(0);
    f.prewarm();
    f.prewarm();
    expect(f.creations()).toBe(1);
    expect(f.layer.visible).toBeFalse();
    expect(f.host.active()).toBeFalse();
    expect(f.independent.shows).toBe(0);
    f.ready();
    expect(f.layer.webContents.sent(nativeSettingsStateChannel)).toEqual([null]);
    expect(
      await f.request({ method: 'settings.general.shell.read', generation: state.generation }),
    ).toEqual({ ok: false, code: 'native_settings_not_dispatched' });
    const current = { ...state, generation: state.generation + 1 };
    f.open(current);
    expect(f.creations()).toBe(1);
    expect(f.layer.visible).toBeTrue();
    expect(f.layer.webContents.sent(nativeSettingsStateChannel).at(-1)).toEqual({
      ...current,
      theme: 'dark',
    });
    f.close();
    expect(f.layer.visible).toBeFalse();
  } finally {
    f.host.dispose();
  }
});

test('settings can open after a failed prewarm, and opening joins a pending prewarm', async () => {
  for (const failFirstCreation of [false, true]) {
    const f = fixture({ failFirstCreation });
    try {
      f.prewarm();
      if (failFirstCreation) await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.actions()).toEqual([]);
      f.open();
      f.ready();
      expect(f.creations()).toBe(failFirstCreation ? 2 : 1);
      expect(f.layer.visible).toBeTrue();
      expect(f.layer.webContents.sent(nativeSettingsStateChannel)).toEqual([
        { ...state, theme: 'dark' },
      ]);
    } finally {
      f.host.dispose();
    }
  }
});

test('worktree progress only reaches the overlay for a matching in-flight deletion', async () => {
  const f = fixture();
  try {
    f.open();
    f.ready();
    const event = {
      kind: 'settings.storage.removing',
      generation: 12,
      expectedStoreId: 'store',
      commandId: 'tree',
    } as const;
    f.host.treeRemovalStarted(event);
    const pending = f.request({
      method: 'settings.storage.deleteTrees',
      generation: 12,
      expectedStoreId: 'store',
      targets: [{ id: 'tree', fingerprint: 'a'.repeat(64) }],
    });
    const request = f.actions().at(-1) as { requestId: string };
    f.host.treeRemovalStarted({ ...event, commandId: 'other' });
    f.host.treeRemovalStarted({ ...event, generation: 13 });
    f.host.treeRemovalStarted({ ...event, expectedStoreId: 'other' });
    expect(f.layer.webContents.sent(nativeEventChannel)).toEqual([]);
    f.host.treeRemovalStarted(event);
    expect(f.layer.webContents.sent(nativeEventChannel)).toEqual([event]);
    f.reply(request, { ok: true, value: null });
    await pending;
    f.host.treeRemovalStarted(event);
    expect(f.layer.webContents.sent(nativeEventChannel)).toEqual([event]);
  } finally {
    f.host.dispose();
  }
});

test('settings forwards progress only for its matching outstanding request', async () => {
  const f = fixture();
  try {
    f.open();
    f.ready();
    const input = {
      method: 'settings.plugins.inspect',
      generation: 12,
      expectedStoreId: 'store',
      repository: 'owner/repo',
      progressId: 'progress',
    };
    const event = {
      kind: 'settings.plugins.progress',
      generation: 12,
      expectedStoreId: 'store',
      progressId: 'progress',
      progress: { phase: 'fetch' },
    } as const;
    f.host.pluginProgress(event);
    expect(f.layer.webContents.sent(nativeEventChannel)).toEqual([]);
    const pending = f.request(input);
    const request = f.actions().at(-1) as { requestId: string };
    f.host.pluginProgress({ ...event, workspaceId: 'another' });
    f.host.pluginProgress({ ...event, progressId: 'another' });
    f.host.pluginProgress(event);
    expect(f.layer.webContents.sent(nativeEventChannel)).toEqual([event]);
    f.reply(request, { ok: true, value: null });
    expect(await pending).toEqual({ ok: true, value: null });
    f.host.pluginProgress(event);
    expect(f.layer.webContents.sent(nativeEventChannel)).toEqual([event]);
  } finally {
    f.host.dispose();
  }
});

test('settings use an independent window and preserve Root and preview input', () => {
  const f = fixture();
  try {
    const b = f.browser.bounds;
    const o = f.preview.bounds;
    f.open();
    f.presented();
    expect(f.independent.shows).toBe(0);
    f.ready();
    expect(f.layer.webContents.sent(nativeSettingsStateChannel)).toEqual([
      { ...state, theme: 'dark' },
    ]);
    f.presented('previous');
    f.presented('first', { sender: f.root.webContents, senderFrame: f.root.webContents.mainFrame });
    expect(f.independent.shows).toBe(0);
    f.presented();
    expect(f.independent.shows).toBe(1);
    expect(f.independent.focuses).toBe(1);
    f.open(state, false);
    expect(f.independent.focuses).toBe(1);
    f.open();
    expect(f.independent.focuses).toBe(2);
    expect(f.creations()).toBe(1);
    const shield = new Surface('file:///kite/shield.html');
    addNativeWindowView(
      f.window as unknown as NativeRootWindow,
      shield as unknown as WebContentsView,
    );
    expect(f.window.contentView.children.at(-1)).toBe(shield);
    expect(f.independent.contentView.children).toEqual([f.layer]);
    expect(f.layer.bounds).toEqual({ x: 0, y: 0, width: 900, height: 700 });
    f.window.emit('blur');
    f.window.emit('hide');
    f.window.emit('minimize');
    expect(f.host.active()).toBeTrue();
    expect(f.browser.visible).toBeTrue();
    expect(f.preview.visible).toBeTrue();
    expect(f.browser.bounds).toBe(b);
    expect(f.preview.bounds).toBe(o);
    let blocked = 0;
    const event = { preventDefault: () => blocked++ };
    f.browser.webContents.emit('before-mouse-event', event);
    expect(blocked).toBe(0);
    f.root.webContents.emit('before-input-event', event);
    f.root.webContents.emit('before-mouse-event', event);
    expect(blocked).toBe(0);
    f.independent.emit('close', event);
    expect(blocked).toBe(1);
    expect(f.layer.webContents.sent(nativeSettingsRequestCloseChannel)).toEqual(['first']);
    expect(f.host.active()).toBeTrue();
    f.intent({ type: 'close' });
    expect(f.actions().at(-1)).toEqual({ type: 'close', instanceId: 'first' });
    f.close('wrong');
    expect(f.host.active()).toBeTrue();
    f.close();
    expect(f.host.active()).toBeFalse();
    expect(f.layer.visible).toBeFalse();
    f.presented();
    expect(f.independent.shows).toBe(2);
    f.open(state, false);
    expect(f.host.active()).toBeFalse();
  } finally {
    f.host.dispose();
  }
});

test('settings rejects retired plugin dialog routes and draft insertion intents', () => {
  const f = fixture();
  const scope = {
    generation: 12,
    expectedStoreId: 'store',
    workspaceId: 'w',
    sessionId: 'session',
  };
  const opened = { ...state, workspaceId: 'w', pluginMcpSessionId: 'session' };
  const pluginRoute = {
    generation: state.generation,
    storeId: state.storeId,
    workspaceId: 'w',
    target: { kind: 'connect', id: 'plugin-id' },
  };
  try {
    expect(isNativeSettingsState({ ...opened, pluginRoute })).toBeFalse();
    f.open(opened);
    f.ready();
    f.intent({ type: 'use-plugin', scope });
    f.intent({ type: 'return-to-plugin-session', scope });
    expect(f.actions()).toEqual([]);
    expect(f.layer.visible).toBeTrue();
  } finally {
    f.host.dispose();
  }
});

test('settings ignores the retired catalogue navigation intent', () => {
  const f = fixture();
  try {
    f.open();
    f.ready();
    f.intent({ type: 'browse-plugins' });
    expect(f.host.active()).toBe(true);
    expect(f.layer.visible).toBe(true);
    expect(f.actions()).toEqual([]);
  } finally {
    f.host.dispose();
  }
});

test('only the admitted exact frame and instance relay allowlisted settings calls; ownership survives a higher approval', async () => {
  const f = fixture();
  try {
    f.open();
    f.ready();
    const read = { method: 'settings.providers.read', generation: 12 };
    const unavailable = { ok: false, code: 'native_settings_unavailable' };
    const notDispatched = { ok: false, code: 'native_settings_not_dispatched' };
    for (const origin of ['root', 'child'] as const)
      expect(f.request(read, origin)).toEqual(notDispatched);
    expect(f.request(read, 'layer', 'wrong')).toEqual(notDispatched);
    expect(f.request({ ...read, generation: 99 })).toEqual(notDispatched);
    expect(f.request({ method: 'conversation.send', generation: 12 })).toEqual(notDispatched);
    expect(
      f.request({
        method: 'webSearch.settings.test',
        generation: 12,
        expectedStoreId: 'store',
        sessionId: 'wrong',
      }),
    ).toEqual(notDispatched);
    expect(f.actions()).toEqual([]);
    const response = f.request(read);
    const action = f.actions()[0] as { requestId: string };
    expect(f.actions()[0]).toMatchObject({ type: 'request', instanceId: 'first', request: read });
    f.reply(action, { ok: true, value: null }, true);
    f.preempt(true);
    expect(f.request(read)).toEqual(notDispatched);
    f.intent({ type: 'close' });
    expect(f.actions()).toHaveLength(1);
    f.reply(action, { ok: true, value: { kind: 'settings.providers', storeId: 'store' } });
    expect(await response).toEqual({
      ok: true,
      value: { kind: 'settings.providers', storeId: 'store' },
    });
    f.preempt(false);
    const next = f.request(read);
    f.root.webContents.emit('did-start-navigation', { isMainFrame: true });
    expect(await next).toEqual(unavailable);
    expect(f.host.active()).toBeFalse();
    expect(f.actions().at(-1)).toEqual({ instanceId: 'first', type: 'retired' });
  } finally {
    f.host.dispose();
  }
});

test('settings relay profile accounts inside a project without accepting a foreign Store or session scope', async () => {
  const f = fixture();
  try {
    f.open({ ...state, workspaceId: 'w', pluginMcpSessionId: 'session' });
    f.ready();
    const read = {
      method: 'settings.plugins.account',
      generation: state.generation,
      expectedStoreId: state.storeId,
      pluginId: `plugin-${'a'.repeat(64)}`,
      serverId: `mcp-${'b'.repeat(64)}`,
      revision: 'c'.repeat(40),
      operation: 'status',
    };
    for (const fields of [
      { expectedStoreId: 'other' },
      { generation: 13 },
      { workspaceId: 'w' },
      { sessionId: 'session' },
      { url: 'https://other.invalid' },
      { secret: 'unexpected' },
    ])
      expect(f.request({ ...read, ...fields })).toEqual({
        ok: false,
        code: 'native_settings_not_dispatched',
      });
    expect(f.actions()).toEqual([]);
    const pending = f.request(read);
    const action = f.actions()[0] as { requestId: string };
    expect(action).toMatchObject({ type: 'request', instanceId: 'first', request: read });
    const value = {
      kind: 'settings.plugins.account',
      serverId: read.serverId,
      observationId: 1,
      credentialPresent: false,
      requiresLogin: true,
    };
    f.reply(action, { ok: true, value });
    expect(await pending).toEqual({ ok: true, value });
  } finally {
    f.host.dispose();
  }
});

test('settings projection drops other stores, raw MCP add secrets and arbitrary application state', () => {
  const raw = {
    kind: 'settings.userMcp.submission',
    commandId: 'one',
    storeId: 'store',
    operation: {
      kind: 'add',
      name: 'example',
      entry: {
        type: 'http',
        url: 'https://example.test/?value=private',
        headers: { Authorization: 'fake fixture value' },
      },
    },
    phase: 'pending',
    association: 'current',
  } satisfies NativeUserMcpSubmission;
  const input = { ...state, userMcpSubmissions: [raw, { ...raw, storeId: 'other' }] };
  expect(isNativeSettingsRequest({ method: 'store.backup', generation: 12 })).toBeFalse();
  expect(
    isNativeSettingsRequest({
      method: 'trace.manage',
      generation: 12,
      operation: { kind: 'list' },
    }),
  ).toBeFalse();
  expect(
    isNativeSettingsReply({ ok: true, value: { kind: 'trace.installations', installations: [] } }),
  ).toBeFalse();
  expect(isNativeSettingsState(input)).toBeFalse();
  const projected = projectNativeSettingsState(input);
  expect(isNativeSettingsState(projected)).toBeTrue();
  expect(projected.userMcpSubmissions).toHaveLength(1);
  expect(JSON.stringify(projected)).not.toMatch(/private|fake fixture value|Authorization/);
  expect(isNativeSettingsReply({ ok: true, value: raw })).toBeFalse();
  const safe = projectNativeSettingsReply({ ok: true, value: raw });
  expect(isNativeSettingsReply(safe)).toBeTrue();
  expect(JSON.stringify(safe)).not.toMatch(/private|fake fixture value|Authorization/);
  const recovery = {
    generation: 12,
    directory: { storeId: 'store', workspaces: [], sessions: [] },
    creationSubmissions: [],
    inputSubmissions: [],
    permissionSubmissions: [],
    interactionSubmissions: [],
  };
  expect(isNativeSettingsReply({ ok: true, value: recovery })).toBeTrue();
  expect(
    isNativeSettingsReply({
      ok: true,
      value: { ...recovery, directory: { ...recovery.directory, sessions: ['transcript'] } },
    }),
  ).toBeFalse();
  expect(isNativeSettingsReply({ ok: true, value: { ...recovery, historyEpoch: 9 } })).toBeFalse();
});

test('the active Settings surface hands only a GitHub repository web link to the OS port', async () => {
  const f = fixture();
  const repo = 'https://github.com/GoogleChrome/modern-web-guidance';
  try {
    f.open();
    expect(f.layer.webContents.tryOpen(repo)).toEqual({ action: 'deny' });
    f.ready();
    await new Promise(setImmediate);
    expect(f.external).toEqual([]);

    expect(f.layer.webContents.tryOpen(repo)).toEqual({ action: 'deny' });
    expect(f.layer.webContents.tryOpen(`${repo}/issues`)).toEqual({ action: 'deny' });
    await new Promise(setImmediate);
    expect(f.external).toEqual([repo]);

    f.preempt(true);
    expect(f.layer.webContents.tryOpen(repo)).toEqual({ action: 'deny' });
    await new Promise(setImmediate);
    expect(f.external).toEqual([repo]);
    f.preempt(false);
    expect(f.layer.webContents.tryOpen(repo)).toEqual({ action: 'deny' });
    f.close();
    await new Promise(setImmediate);
    expect(f.external).toEqual([repo]);
  } finally {
    f.host.dispose();
  }
});

test('settings overlay cannot request sandbox operations or receive sandbox status', async () => {
  const { isNativeSettingsRequest, isNativeSettingsReply } = await import(
    '../../src/native-settings-bridge'
  );
  for (const action of ['read', 'dismiss', 'enable']) {
    const request = { method: 'settings.general.sandbox.' + action, generation: 1 };
    expect(isNativeSettingsRequest(request)).toBe(false);
    expect(isNativeSettingsRequest({ ...request, program: 'other.exe' })).toBe(false);
  }
  for (const status of ['ready', 'hidden', 'offer']) {
    const value = { kind: 'settings.general.sandbox', status };
    expect(isNativeSettingsReply({ ok: true, value })).toBe(false);
    expect(isNativeSettingsReply({ ok: true, value: { ...value, command: 'other' } })).toBe(false);
  }
  expect(
    isNativeSettingsReply({
      ok: true,
      value: { kind: 'settings.general.sandbox', status: 'elevated' },
    }),
  ).toBe(false);
});

test('archive settings only relay scoped display metadata, a single restore and reject navigation', async () => {
  const base = { generation: 12, expectedStoreId: 'store' };
  const read = { method: 'settings.archive.read', ...base, offset: 0 };
  const restore = { method: 'settings.archive.restore', ...base, sessionId: 'chat', revision: 1 };
  for (const request of [
    read,
    { ...read, offset: 50, revision: 1 },
    restore,
    { ...restore, method: 'settings.archive.delete' },
  ]) {
    expect(isNativeSettingsRequest(request)).toBe(true);
    expect(decodeNativeRequest(request)).toEqual<unknown>(request);
  }
  for (const request of [
    { ...read, offset: -1 },
    { ...read, offset: 50 },
    { ...restore, revision: undefined },
    { ...restore, sessionId: 'a,b' },
    { ...restore, archived: true },
  ]) {
    expect(isNativeSettingsRequest(request)).toBe(false);
    expect(() => decodeNativeRequest(request)).toThrow('invalid_native_request');
  }
  expect(isNativeSettingsRequest({ method: 'directory.search', generation: 12 })).toBe(false);
  const removed = {
    kind: 'settings.archive.deletion',
    storeId: 'store',
    sessionId: 'chat',
    phase: 'applied',
  };
  expect(isNativeSettingsReply({ ok: true, value: removed })).toBe(true);
  expect(isNativeSettingsReply({ ok: true, value: { ...removed, phase: 'saved' } })).toBe(false);
  const row = { id: 'chat', title: 'One', project: 'Project', workspaceId: 'project' };
  const value = {
    kind: 'settings.archive',
    storeId: 'store',
    canDelete: true,
    revision: 1,
    rows: [row],
  };
  expect(isNativeSettingsReply({ ok: true, value })).toBe(true);
  for (const rows of [[{ ...row, rootUri: 'file:///hidden' }], Array(51).fill(row)])
    expect(isNativeSettingsReply({ ok: true, value: { ...value, rows } })).toBe(false);
  const f = fixture();
  try {
    f.open({ ...state, archiveRevision: 1 });
    f.ready();
    const intent = { type: 'openArchived', generation: 12, storeId: 'store', sessionId: 'chat' };
    f.intent({ ...intent, generation: 11 });
    f.intent({ ...intent, storeId: 'foreign' });
    await f.request({ ...read, expectedStoreId: 'foreign' });
    expect(f.actions()).toEqual([]);
    f.intent(intent);
    expect(f.actions()).toEqual([]);
  } finally {
    f.host.dispose();
  }
});
