import { expect, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import type { BrowserPagePort, NativeBrowserPageHost } from '../../../electron/browser-page-host';
import type { VisitedSiteIcons } from '../../../electron/visited-site-icons';
import {
  type NativeBrowserBounds,
  type NativeBrowserLayout,
  type NativeBrowserState,
  type NativeBrowserTaskFrame,
  nativeBrowserChannel,
  nativeBrowserLayoutChannel,
  nativeBrowserMenuCancelChannel,
  nativeBrowserMenuChannel,
  nativeBrowserResultChannel,
  nativeBrowserSuggestionsChannel,
  nativeBrowserTaskFrameChannel,
} from '../../../src/native-browser-bridge';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
export const metrics = { width: 800, height: 600, dpr: 2, x: 0, y: 100 };
export const image = {
  data: Buffer.from(JSON.stringify({ width: 1600, height: 1200 })).toString('base64'),
};
export class FakeImage {
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  isEmpty() {
    return !this.width || !this.height;
  }
  getSize() {
    return { width: this.width, height: this.height };
  }
  resize(size: { width: number; height: number }) {
    return new FakeImage(size.width, size.height);
  }
  toPNG() {
    return Buffer.from(JSON.stringify({ ...this.getSize(), format: 'png' }));
  }
  toJPEG(quality: number) {
    return Buffer.from(JSON.stringify({ ...this.getSize(), format: 'jpeg', quality }));
  }
}
let contentsSequence = 0;
export const views: FakeView[] = [];
export const windowOwners = new WeakMap<FakeContents, BrowserWindow>();
class FakeContents extends EventEmitter {
  nativeDialogs = 0;
  constructor() {
    super();
    this.on('-run-dialog', () => {
      this.nativeDialogs++;
    });
  }
  readonly id = ++contentsSequence;
  actualUrl = 'http://localhost/page';
  destroyed = false;
  zoom = 1;
  attached = true;
  mainFrame: { url: string; processId?: number; routingId?: number } = { url: 'http://localhost/' };
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  readMetrics: () => Promise<unknown> = async () => metrics;
  screenshot: (params: Record<string, unknown>) => Promise<unknown> = async () => image;
  paintWorld: (scripts: { code: string }[]) => Promise<void> = async () => {};
  readDocumentState: () => Promise<unknown> = async () => 'loading';
  readonly debugger = Object.assign(new EventEmitter(), {
    isAttached: () => this.attached,
    attach: () => {
      this.attached = true;
    },
    detach: () => {
      this.attached = false;
    },
    sendCommand: async (_method: string, params: Record<string, unknown>) =>
      this.screenshot(params),
  });
  isDestroyed() {
    return this.destroyed;
  }
  isFocused() {
    return false;
  }
  focusCalls = 0;
  focus() {
    this.focusCalls++;
  }
  getZoomFactor() {
    return this.zoom;
  }
  readonly sent: { channel: string; value: unknown }[] = [];
  send(channel: string, value: unknown) {
    this.sent.push({ channel, value });
  }
  frame?: (image: Electron.NativeImage, dirty?: Electron.Rectangle) => void;
  readonly frameCallbacks: ((image: Electron.NativeImage) => void)[] = [];
  frameOnlyDirty?: boolean;
  beginFrameSubscription(
    onlyDirty: boolean | ((image: Electron.NativeImage) => void),
    callback?: (image: Electron.NativeImage, dirty: Electron.Rectangle) => void,
  ) {
    if (this.subscriptionError) throw this.subscriptionError;
    this.frameOnlyDirty = typeof onlyDirty === 'boolean' ? onlyDirty : undefined;
    const receive = typeof onlyDirty === 'function' ? onlyDirty : callback!;
    this.frame = (image, dirty) => receive(image, dirty ?? { x: 0, y: 0, ...image.getSize() });
    this.frameCallbacks.push(this.frame);
  }
  endFrameSubscription() {
    if (this.subscriptionEndError) throw this.subscriptionEndError;
    this.subscriptionEnds++;
    this.frame = undefined;
  }
  invalidations = 0;
  autoPresentationFrame = true;
  nativeSurface = false;
  backgroundThrottling = true;
  getBackgroundThrottling() {
    return this.backgroundThrottling;
  }
  setBackgroundThrottling(value: boolean) {
    this.backgroundThrottling = value;
  }
  nativeVisible: () => boolean = () => true;
  invalidateError?: Error;
  frameImage?: () => Electron.NativeImage;
  subscriptionError?: Error;
  subscriptionEndError?: Error;
  subscriptionEnds = 0;
  lastCaptureImage?: Electron.NativeImage;
  invalidate() {
    this.invalidations++;
    if (this.invalidateError) throw this.invalidateError;
    if (this.autoPresentationFrame && this.frameImage && this.nativeVisible()) {
      const frame = this.frame,
        image = this.frameImage();
      queueMicrotask(() => {
        this.nativeSurface = true;
        frame?.(image);
      });
    }
  }
  setWindowOpenHandler() {}
  getURL() {
    return this.actualUrl;
  }
  getTitle() {
    return 'Local page';
  }
  loadingMain = false;
  isLoadingMainFrame() {
    return this.loadingMain;
  }
  loads = 0;
  loadResult: () => Promise<void> = async () => {};
  readonly document = { value: '', clicks: 0 };
  async loadURL() {
    this.loads++;
    return this.loadResult();
  }
  stops = 0;
  reloads = 0;
  reload() {
    this.reloads++;
  }
  stop() {
    this.stops++;
  }
  captureCalls = 0;
  captureVisible: () => Promise<Electron.NativeImage> = async () => {
    const bytes = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
    bytes.writeUInt32BE(1600, 16);
    bytes.writeUInt32BE(1200, 20);
    return {
      toPNG: () => bytes,
      getSize: () => ({ width: 1600, height: 1200 }),
      isEmpty: () => false,
    } as Electron.NativeImage;
  };
  readonly captureArguments: unknown[][] = [];
  async capturePage(...args: unknown[]) {
    this.captureCalls++;
    this.captureArguments.push(args);
    if (!this.nativeSurface) throw Error('Current display surface not available for capture');
    const image = await this.captureVisible();
    this.lastCaptureImage = image as Electron.NativeImage;
    return image;
  }
  async executeJavaScript() {
    return this.readMetrics();
  }
  async executeJavaScriptInIsolatedWorld(_world: number, scripts: { code: string }[]) {
    if (scripts[0]?.code === 'document.readyState') return this.readDocumentState();
    if (scripts[0]?.code.startsWith('/* formal capture privacy */')) return true;
    return this.paintWorld(scripts);
  }
  async removeInsertedCSS() {}
  closes = 0;
  close() {
    this.closes++;
    this.destroyed = true;
  }
}
export class FakePlainView extends EventEmitter {
  visible = false;
  readonly visibility: boolean[] = [];
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  readonly boundsWrites: Electron.Rectangle[] = [];
  readonly radiusWrites: number[] = [];
  readonly backgrounds: string[] = [];
  setBackgroundBlur(_radius: number) {}
  setVisible(value: boolean) {
    this.visible = value;
    this.visibility.push(value);
  }
  getVisible() {
    return this.visible;
  }
  getBounds() {
    return { ...this.bounds };
  }
  setBounds(bounds: typeof this.bounds) {
    this.boundsWrites.push({ ...bounds });
    this.bounds = { ...bounds };
  }
  setBorderRadius(radius: number) {
    this.radiusWrites.push(radius);
  }
  setBackgroundColor(color: string) {
    this.backgrounds.push(color);
  }
}
export class FakeView extends FakePlainView {
  readonly webContents = new FakeContents();
  readonly options: { webPreferences?: Record<string, unknown> };
  constructor(options: { webPreferences?: Record<string, unknown> } = {}) {
    super();
    this.options = options;
    this.webContents.nativeVisible = () => this.visible;
    views.push(this);
  }
}
class FakeWindow extends EventEmitter {
  destroyed = false;
  visible = false;
  minimized = false;
  readonly size = [1600, 1200];
  readonly contentView = Object.assign(new EventEmitter(), {
    children: [] as FakePlainView[],
    addChildView: (view: FakePlainView, index?: number) => {
      const children = this.contentView.children,
        old = children.indexOf(view);
      if (old >= 0) children.splice(old, 1);
      children.splice(index ?? children.length, 0, view);
      if (view instanceof FakeView)
        windowOwners.set(view.webContents, this as unknown as BrowserWindow);
    },
    removeChildView: (view: FakePlainView) => {
      const children = this.contentView.children,
        old = children.indexOf(view);
      if (old >= 0) children.splice(old, 1);
      if (view instanceof FakeView) windowOwners.delete(view.webContents);
    },
  });
  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return this.minimized;
  }
  getContentSize() {
    return this.size;
  }
  getBounds() {
    return { x: 0, y: 0, width: this.size[0]!, height: this.size[1]! };
  }
  setBackgroundColor() {}
  show() {
    this.visible = true;
    this.emit('show');
  }
  hide() {
    this.visible = false;
    this.emit('hide');
  }
  setTitle() {}
  destroy() {
    this.destroyed = true;
    this.emit('closed');
  }
}
const backingScale = 1;
export let popupTemplate: Electron.MenuItemConstructorOptions[] = [],
  popupOptions: Electron.PopupOptions | undefined;
export let popupCloses = 0;
export const popup: { deferClose: boolean; buildError?: Error } = { deferClose: false };

export const pendingPopupCloses: (() => void)[] = [];
mock.module('electron', () => ({
  dialog: {},
  BrowserWindow: {
    fromWebContents: (contents: FakeContents) => windowOwners.get(contents) ?? null,
  },
  Menu: {
    buildFromTemplate(template: Electron.MenuItemConstructorOptions[]) {
      if (popup.buildError) throw popup.buildError;
      popupTemplate = template;
      let originalOptions: Electron.PopupOptions | undefined;
      return {
        popup(options: Electron.PopupOptions) {
          originalOptions = options;
          popupOptions = options;
        },
        closePopup() {
          popupCloses++;
          if (popup.deferClose) pendingPopupCloses.push(() => originalOptions?.callback?.());
          else originalOptions?.callback?.();
        },
      };
    },
  },
  BaseWindow: FakeWindow,
  WebContentsView: FakeView,
  View: FakePlainView,
  nativeTheme: { shouldUseDarkColors: true },
  screen: { getDisplayMatching: () => ({ scaleFactor: backingScale }) },
  nativeImage: {
    createFromBuffer(bytes: Buffer) {
      const size = JSON.parse(bytes.toString());
      return new FakeImage(size.width, size.height);
    },
  },
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        webRequest: { onBeforeRequest() {} },
      }),
  },
}));
const { registerNativeBrowserIpc } = await import('../../../electron/native-browser');
export const { createNativeRootWindow, getNativeRootView, nativeRootWillShowEvent } = await import(
  '../../../electron/native-root-window'
);
export const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
export const bounds = { x: 10, y: 100, width: 800, height: 600, radius: 0 };
export function nativeFrame(width: number, height: number): Electron.NativeImage {
  const bytes = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return {
    getSize: () => ({ width, height }),
    isEmpty: () => !width || !height,
    toPNG: () => bytes,
  } as Electron.NativeImage;
}
export function fixture(
  config: {
    initialPage?: boolean;
    ready?: boolean;
    automation?: boolean;
    draft?: string;
    visitedSiteIcons?: () => VisitedSiteIcons;
    browserResults?: Parameters<typeof registerNativeBrowserIpc>[0]['browserResults'];
    addressHistory?: Parameters<typeof registerNativeBrowserIpc>[0]['addressHistory'];
    addressSuggestions?: Parameters<typeof registerNativeBrowserIpc>[0]['addressSuggestions'];
  } = {},
) {
  views.length = 0;
  let page!: BrowserPagePort;
  const presentation: boolean[] = [];
  const unregistered: string[] = [],
    armed: string[] = [];
  const ports = new Map<string, BrowserPagePort>();
  let selected = true,
    revision = 0,
    repaintOnPresent = false;
  const state = {
    phase: 'human',
    navigation: 0,
    incarnation: 'incarnation',
    browserId: 'browser',
    sessionId: 'session',
  };
  const scope = { storeId: 'store', sessionId: 'session', generation: 1, viewSelection: 1 };
  const controlStates = new Map([['page', state]]);
  const automation = {
    documentCommitted() {},
    configureGrantContext: () => () => {},
    state: (id: string) => (ports.has(id) ? { ...controlStates.get(id)! } : undefined),
    arm(id: string) {
      armed.push(id);
    },
    add(port: BrowserPagePort) {
      page = port;
      if (!controlStates.has(port.id)) controlStates.set(port.id, { ...state, navigation: 0 });
      ports.set(port.id, port);
      return () => {
        ports.delete(port.id);
        unregistered.push(port.id);
      };
    },
    fail(id: string) {
      const current = controlStates.get(id)!;
      current.phase = 'unknown';
      ports.get(id)?.changed();
    },
    navigate(id: string) {
      controlStates.get(id)!.navigation++;
      ports.get(id)?.changed();
    },
    retained(id: string) {
      return controlStates.get(id)?.phase !== 'human';
    },
    present(id: string, visible: boolean) {
      presentation.push(visible);
      if (repaintOnPresent) ports.get(id)?.changed();
    },
  } as unknown as NativeBrowserPageHost;
  const rootWindow = createNativeRootWindow({ show: false, backgroundColor: '#191919' });
  const root = getNativeRootView(rootWindow)! as unknown as FakeView;
  const nativeWindow = rootWindow as unknown as FakeWindow;
  const window = rootWindow as unknown as BrowserWindow;
  const owner = rootWindow.webContents as unknown as FakeContents;
  owner.mainFrame = { url: 'http://localhost/' };
  const contentSize = nativeWindow.size;
  root.setVisible(true);
  nativeWindow.show();
  // Page/shield inventory remains independent of the actual application Root.
  views.splice(views.indexOf(root), 1);
  const events = new Map<string, (event: Electron.IpcMainEvent, input: unknown) => void>();
  const handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, input: unknown, source?: unknown) => unknown
  >();
  const close = registerNativeBrowserIpc({
    window,
    ipcMain: {
      on: (key: string, handler: (event: Electron.IpcMainEvent, input: unknown) => void) =>
        events.set(key, handler),
      off: (key: string) => events.delete(key),
      handle: (key: string, handler: (event: IpcMainInvokeEvent, input: unknown) => unknown) =>
        handlers.set(key, handler),
      removeHandler: (key: string) => handlers.delete(key),
    } as unknown as IpcMain,
    ...(config.automation === false ? {} : { automation }),
    selectedScope: () => (selected ? scope : undefined),
    visitedSiteIcons: config.visitedSiteIcons,
    browserResults: config.browserResults,
    addressHistory: config.addressHistory,
    addressSuggestions: config.addressSuggestions,
    rendererUrl: 'http://localhost/',
  });
  const invokeFromFrame = (input: unknown, frame = owner.mainFrame, sender = owner) =>
    handlers.get(nativeBrowserChannel)!(
      { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent,
      input,
    );
  const invoke = (input: unknown) => invokeFromFrame(input);
  const pageState = (id = 'page') =>
    (
      invoke({ action: 'state', id, ...(config.draft ? { draft: config.draft } : {}) }) as {
        value: NativeBrowserState;
      }
    ).value;
  const pageView = (id: string) =>
    views.find((view) => pageState(id)?.pageToken?.includes(`,${view.webContents.id},`))!;
  const completeDocument = (view: FakeView, url = view.webContents.actualUrl, start = true) => {
    const contents = view.webContents;
    contents.actualUrl = url;
    if (start) contents.emit('did-start-navigation', {}, url, false, true);
    contents.emit('did-navigate', {}, url);
    contents.emit('dom-ready');
    contents.loadingMain = false;
    contents.emit('did-stop-loading');
  };
  const setupFrame = (view: FakeView) => {
    view.webContents.captureVisible = async () =>
      nativeFrame(view.bounds.width * 2, view.bounds.height * 2);
    view.webContents.frameImage = () => nativeFrame(view.bounds.width * 2, view.bounds.height * 2);
  };
  if (config.initialPage !== false) {
    expect(
      invoke({
        action: 'navigate',
        id: 'page',
        input: 'http://localhost/page',
        ...(config.draft ? { draft: config.draft } : {}),
      }),
    ).toMatchObject({ ok: true });
    const view = views.at(-1)!;
    setupFrame(view);
    if (config.ready !== false) completeDocument(view);
    else view.webContents.emit('did-start-navigation', {}, view.webContents.actualUrl, false, true);
    state.navigation = 0;
    state.phase = 'agent';
    page?.changed();
  }
  const layoutRequest = (
    id: string,
    bounds: NativeBrowserBounds | null,
    layout?: NativeBrowserLayout,
  ) => ({
    action: 'present' as const,
    id,
    bounds,
    ...(layout ? { layout } : {}),
    ...(config.draft ? { draft: config.draft } : { scope: { ...scope } }),
    pageToken: pageState(id)?.pageToken,
    presentationRevision: ++revision,
  });
  const presentFor = (
    id: string,
    bounds: NativeBrowserBounds | null,
    layout?: NativeBrowserLayout,
  ) => invoke(layoutRequest(id, bounds, layout));
  const present = (bounds: NativeBrowserBounds | null, layout?: NativeBrowserLayout) =>
    presentFor('page', bounds, layout);
  return {
    invoke,
    invokeFromFrame,
    pageState,
    pageView,
    completeDocument,
    setupFrame,
    layoutRequest,
    presentFor,
    sync(input: unknown, frame = owner.mainFrame, sender = owner) {
      const event = {
        sender,
        senderFrame: frame,
        returnValue: undefined,
      } as unknown as Electron.IpcMainEvent;
      events.get(nativeBrowserLayoutChannel)!(event, input);
      return event.returnValue;
    },
    asyncLayout: (input: unknown, frame = owner.mainFrame, sender = owner) =>
      handlers.get(nativeBrowserLayoutChannel)!(
        { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent,
        input,
      ),
    asyncLayoutRegistered: () => handlers.has(nativeBrowserLayoutChannel),
    result: (key: string, source?: unknown) =>
      handlers.get(nativeBrowserResultChannel)!(
        { sender: owner, senderFrame: owner.mainFrame } as unknown as IpcMainInvokeEvent,
        key,
        source,
      ),
    preview: (input: unknown, frame = owner.mainFrame, sender = owner) =>
      handlers.get(nativeBrowserTaskFrameChannel)!(
        { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent,
        input,
      ) as Promise<NativeBrowserTaskFrame | null>,
    suggestions: (input: unknown, frame = owner.mainFrame, sender = owner) =>
      handlers.get(nativeBrowserSuggestionsChannel)!(
        { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent,
        input,
      ),
    menu: (input: unknown, frame = owner.mainFrame, sender = owner) =>
      handlers.get(nativeBrowserMenuChannel)!(
        { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent,
        input,
      ),
    cancelMenu: (id: string) =>
      events.get(nativeBrowserMenuCancelChannel)!(
        { sender: owner, senderFrame: owner.mainFrame } as unknown as Electron.IpcMainEvent,
        id,
      ),
    scope,
    get page() {
      return page;
    },
    state,
    get contents() {
      return views[0]!.webContents;
    },
    get view() {
      return views[0]!;
    },
    window,
    root,
    aboveRoot(view = views[0]!) {
      return (
        view.visible &&
        window.contentView.children.indexOf(view as unknown as Electron.View) >
          window.contentView.children.indexOf(root as unknown as Electron.View)
      );
    },
    contentSize,
    owner,
    presentation,
    unregistered,
    ports,
    armed,
    present,
    close,
    windowEvent(event: 'hide' | 'show' | 'minimize' | 'restore' | 'focus') {
      if (event === 'hide' || event === 'minimize') nativeWindow.visible = false;
      if (event === 'show' || event === 'restore') nativeWindow.visible = true;
      if (event === 'minimize') nativeWindow.minimized = true;
      if (event === 'restore') nativeWindow.minimized = false;
      window.emit(event);
    },
    selectScope(value: boolean) {
      selected = value;
    },
    repaintOnPresent() {
      repaintOnPresent = true;
    },
    async show(bounds: NativeBrowserBounds, layout?: NativeBrowserLayout, id = 'page') {
      if (config.automation !== false && state.phase === 'agent' && views.length === 1) {
        state.phase = 'acquiring';
        await ports.get(id)!.attach();
        state.phase = 'agent';
      }
      const response = presentFor(id, bounds, layout);
      await turn();
      return response;
    },
  };
}
