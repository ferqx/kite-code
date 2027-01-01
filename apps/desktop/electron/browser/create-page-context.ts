import { randomUUID } from 'node:crypto';
import { type IpcMain, session, type WebContentsView } from 'electron';
import {
  browserInputBlocked,
  type NativeBrowserState,
  nativeBrowserEventChannel,
} from '../../src/native-browser-bridge';
import type { AddressSuggestions } from '../browser-address-popup';
import { createBrowserInputShield } from '../browser-input-shield';
import type { BrowserPageScope } from '../browser-lease';
import { browserLoadFailure } from '../browser-load-failure';
import type { NativeBrowserPageHost } from '../browser-page-host';
import { createBrowserPaneFrame } from '../browser-pane-frame';
import type { NativeFrameObservation } from '../native-frame-readiness';
import { addNativeWindowView } from '../native-overlay-layer';
import type { NativeRootWindow as BrowserWindow } from '../native-root-window';
import type { VisitedSiteIcons } from '../visited-site-icons';
import { pageActivity } from './page-activity';
import { type BrowserTab, httpUrl, matchesSelection, sameRectangle, webSocketUrl } from './shared';

export function createPageContext(options: {
  readonly ipcMain: IpcMain;
  readonly window: BrowserWindow;
  readonly rendererUrl: string;
  /** Observed only by the Electron compositor regression fixture. */
  readonly observeFrame?: (contentsId: number, event: NativeFrameObservation) => void;
  readonly automation?: NativeBrowserPageHost;
  readonly selectedScope?: () =>
    | (BrowserPageScope & { generation?: number; viewSelection?: number })
    | undefined;
  readonly visitedSiteIcons?: () => VisitedSiteIcons | undefined;
  readonly addressSuggestions?: AddressSuggestions;
  readonly browserResults?: () => import('../private-data').PrivateData['browserResults'];
  readonly addressHistory?: {
    readonly read: () => readonly string[];
    readonly remember: (input: string, url: string) => void;
  };
  readonly grantScope?: () =>
    | (BrowserPageScope & { generation?: number; viewSelection?: number })
    | undefined;
}) {
  const { window, ipcMain, rendererUrl, automation } = options;
  const owner = window.webContents;
  const browsing = session.fromPartition(`kite-sidebar-browser-${randomUUID()}`, { cache: false });
  const tabs = new Map<string, BrowserTab>();
  const lastPresented = new Map<string, string>();
  const replacedPresentation = new Map<string, string>();
  let active: string | undefined;
  let disposed = false;
  let rootEpoch = 0;
  let visibilityEpoch = 0;
  // A Root document has one ordered layout stream across all pages, including
  // withdrawals. An old async positive measurement cannot beat a newer hide.
  let layoutRevision = 0;
  const scopeKey = (scope: BrowserPageScope) => JSON.stringify([scope.storeId, scope.sessionId]);
  const pageToken = (tab: BrowserTab) =>
    JSON.stringify([
      tab.state.id,
      tab.view.webContents.id,
      tab.generation,
      tab.documentNavigation,
      rootEpoch,
      visibilityEpoch,
      automation?.state(tab.state.id)?.incarnation,
      automation?.state(tab.state.id)?.navigation,
    ]);
  const draftCurrent = (tab: BrowserTab, key: string | undefined) =>
    !!key &&
    tab.draft?.key === key &&
    tab.draft.epoch === rootEpoch &&
    tab.draft.frame === owner.mainFrame &&
    !owner.isDestroyed() &&
    !tab.scope &&
    tabs.get(tab.state.id) === tab &&
    !!tab.view.webContents &&
    !tab.view.webContents.isDestroyed();
  const scopeCurrent = (
    tab: BrowserTab,
    scope = tab.presentation?.scope,
    kind: 'presentation' | 'input' = 'presentation',
  ) => {
    if (tab.draft) return draftCurrent(tab, tab.draft.key);
    const selected = (
      kind === 'input' ? options.selectedScope : (options.grantScope ?? options.selectedScope)
    )?.();
    return (
      !!scope &&
      !!tab.scope &&
      tab.scope.storeId === scope.storeId &&
      tab.scope.sessionId === scope.sessionId &&
      matchesSelection(selected, scope)
    );
  };
  const inputBlocked = (id: string) => browserInputBlocked(automation?.state(id)?.phase);
  const popupContext = (tab: BrowserTab) =>
    !disposed &&
    tabs.get(tab.state.id) === tab &&
    active === tab.state.id &&
    !tab.state.error &&
    window.isVisible() &&
    !window.isMinimized() &&
    scopeCurrent(tab);
  const canAllowPopup = (tab: BrowserTab) =>
    popupContext(tab) &&
    scopeCurrent(tab, tab.presentation?.scope, 'input') &&
    (automation?.state(tab.state.id)?.phase ?? 'human') === 'human';
  const setPopupStatus = (tab: BrowserTab, popup: NativeBrowserState['popup']) => {
    if (tab.state.popup !== popup) tab.state = { ...tab.state, popup };
  };
  const popupDocument = (tab: BrowserTab) => `${tab.generation}:${tab.documentNavigation}`;
  const revokePopup = (tab: BrowserTab) => {
    delete tab.popupAllowance;
    const popup = tab.popupWindow;
    delete tab.popupWindow;
    setPopupStatus(
      tab,
      tab.pendingPopup ? (tab.pendingPopup.url ? 'choice' : 'blocked') : undefined,
    );
    if (popup && !popup.isDestroyed()) popup.destroy();
  };
  const resetPopup = (tab: BrowserTab) => {
    delete tab.pendingPopup;
    revokePopup(tab);
  };
  const rootView = () =>
    window.contentView.children.find(
      (view) => 'webContents' in view && view.webContents === owner,
    ) as WebContentsView | undefined;
  const coveredByRoot = (tab: BrowserTab) => {
    const root = rootView(),
      children = window.contentView.children,
      [width = 0, height = 0] = window.getContentSize();
    return (
      !!root &&
      root.getVisible() &&
      sameRectangle(root.getBounds(), { x: 0, y: 0, width, height }) &&
      children.indexOf(tab.view) >= 0 &&
      children.indexOf(tab.view) < children.indexOf(root)
    );
  };
  const promotePage = (tab: BrowserTab) => {
    const root = rootView();
    if (!root) throw Error('browser_presentation_unavailable');
    const children = window.contentView.children,
      rootIndex = children.indexOf(root),
      pageIndex = children.indexOf(tab.view);
    if (pageIndex < 0) throw Error('browser_presentation_unavailable');
    // Retained pages already above Root keep their native sibling position.
    // Only a new document prepared below Root needs an actual promotion.
    if (pageIndex < rootIndex) addNativeWindowView(window, tab.view, rootIndex);
  };
  const paneFrame = createBrowserPaneFrame(window);
  const inputShield = createBrowserInputShield(window, () => {
    for (const tab of tabs.values())
      if (inputBlocked(tab.state.id)) {
        tab.view.setVisible(false);
        automation?.present(tab.state.id, false);
      }
    inputShield.hide();
  });
  const syncInput = () => {
    const tab = active ? tabs.get(active) : undefined;
    // A first document paints below the complete application Root. Root itself
    // receives human input there; a shield must not rise above the loading UI.
    if (tab?.paint?.underlay && coveredByRoot(tab)) {
      inputShield.hide();
      return;
    }
    if (tab && inputBlocked(tab.state.id) && !inputShield.available()) {
      tab.view.setVisible(false);
      automation?.present(tab.state.id, false);
      inputShield.hide();
      return;
    }
    inputShield.sync(tab?.view, !!tab && inputBlocked(tab.state.id));
  };
  let menu: { id: string; pageId: string; current(): boolean; close(): void } | undefined;
  let menuEscapeHeld = false;
  const cancelMenu = (pageId?: string) => {
    if (menu && (!pageId || menu.pageId === pageId)) menu.close();
  };
  const menuInput = (event: Electron.Event, input: Electron.Input) => {
    if (input.key !== 'Escape') return;
    if (input.type === 'keyUp') {
      if (menuEscapeHeld) event.preventDefault();
      menuEscapeHeld = false;
      return;
    }
    if (input.type !== 'keyDown') return;
    if (menu && !menu.current()) cancelMenu();
    if (!menu && !menuEscapeHeld) return;
    event.preventDefault();
    menuEscapeHeld = true;
    cancelMenu();
  };
  const resetMenuInput = () => {
    menuEscapeHeld = false;
  };
  owner.on('before-input-event', menuInput);
  window.on('blur', resetMenuInput);
  browsing.setPermissionRequestHandler((_contents, _permission, complete) => complete(false));
  browsing.setPermissionCheckHandler(() => false);
  const activity = pageActivity();
  browsing.webRequest.onCompleted?.(activity.end);
  browsing.webRequest.onErrorOccurred?.(activity.end);
  browsing.webRequest.onBeforeRequest((details, complete) => {
    const allowed =
      httpUrl(details.url) ||
      (details.resourceType === 'webSocket' && webSocketUrl(details.url)) ||
      /^(?:data:|blob:|about:blank$)/i.test(details.url);
    if (allowed && httpUrl(details.url)) activity.begin(details.webContentsId, details.id);
    complete({ cancel: !allowed });
  });
  // State lookups and late layout replies may outlive the selected session.
  // Preview pixels never travel on this shared state channel.
  const rendererState = (tab: BrowserTab): NativeBrowserState => {
    const state = tab.state;
    if (!tab.scope || (!state.siteIconPixels && !state.control?.task)) return state;
    const selected = (options.grantScope ?? options.selectedScope)?.();
    if (selected?.storeId === tab.scope.storeId && selected.sessionId === tab.scope.sessionId)
      return state;
    const { siteIconPixels: _icon, control, ...rest } = state;
    if (!control) return rest;
    const { task: _task, ...publicControl } = control;
    return { ...rest, control: publicControl };
  };
  const publish = (tab: BrowserTab) => {
    if (
      disposed ||
      tabs.get(tab.state.id) !== tab ||
      !tab.view.webContents ||
      tab.view.webContents.isDestroyed()
    )
      return;
    const token = pageToken(tab);
    if (tab.pendingPopup && (tab.pendingPopup.document !== popupDocument(tab) || tab.state.error))
      resetPopup(tab);
    else if (
      ((tab.popupAllowance || tab.popupWindow) && !canAllowPopup(tab)) ||
      (tab.popupAllowance && tab.popupAllowance.token !== token)
    )
      revokePopup(tab);
    const control = tab.scope && automation?.state(tab.state.id);
    tab.state = {
      ...tab.state,
      pageToken: token,
      ...(control ? { control } : {}),
      canGoBack: tab.view.webContents.navigationHistory.canGoBack(),
      canGoForward: tab.view.webContents.navigationHistory.canGoForward(),
    };
    if (tab.state.error) {
      cancelPaint(tab);
      tab.view.setVisible(false);
      if (active === tab.state.id) paneFrame.hide();
      automation?.present(tab.state.id, false);
    }
    syncInput();
    if (tab.notification !== undefined) return;
    tab.notification = setTimeout(() => {
      tab.notification = undefined;
      if (!disposed && tabs.get(tab.state.id) === tab && !window.isDestroyed())
        owner.send(nativeBrowserEventChannel, rendererState(tab));
    }, 16);
  };
  const cancelPaint = (tab: BrowserTab) => {
    const job = tab.paint;
    tab.paint = undefined;
    job?.controller.abort();
    job?.stopFrame?.();
    job?.restoreThrottling?.();
  };
  const withdraw = (tab: BrowserTab, source: 'owner' | 'layout' = 'owner') => {
    cancelPaint(tab);
    cancelMenu(tab.state.id);
    if (tab.popupAllowance || tab.popupWindow) {
      revokePopup(tab);
      publish(tab);
    }
    // A new renderer measurement may repeat a null layout for an already
    // hidden tab. No viewport changed. Owner/scope retirements, and any
    // transition from a real binding, still invalidate the capture proof.
    if (
      source === 'owner' ||
      tab.presentation ||
      tab.resume ||
      tab.nativeProjection ||
      tab.view.getVisible()
    )
      tab.sizeEpoch++;
    delete tab.presentation;
    delete tab.nativeProjection;
    delete tab.resume;
    const contents = tab.view.webContents;
    if (contents && !contents.isDestroyed() && contents.isFocused() && !owner.isDestroyed())
      owner.focus();
    tab.view.setVisible(false);
    automation?.present(tab.state.id, false);
    if (active === tab.state.id) {
      active = undefined;
      paneFrame.hide();
    }
    syncInput();
  };
  const suspendWindow = () => {
    // Native visibility notifications may outlive the ordering operation that
    // produced them. A late hide must not retire a newly visible page/shield.
    if (disposed || window.isDestroyed() || window.isVisible() || window.isMinimized()) return;
    const selected = active ? tabs.get(active) : undefined;
    visibilityEpoch++;
    for (const tab of tabs.values()) {
      const contents = tab.view.webContents;
      if (
        tab !== selected ||
        !tab.presentation ||
        !contents ||
        contents.isDestroyed() ||
        !tab.view.getVisible() ||
        !scopeCurrent(tab) ||
        tab.drawable?.frame !== contents.mainFrame ||
        tab.drawable.document !== tab.documentGeneration
      ) {
        withdraw(tab);
        continue;
      }
      // The hidden parent already removes this native surface from the screen.
      // Retire the live binding and screenshot basis, preserving only an exact
      // candidate until this hidden Root confirms its current display intent.
      const presentation = tab.presentation;
      cancelPaint(tab);
      cancelMenu(tab.state.id);
      tab.sizeEpoch++;
      delete tab.presentation;
      delete tab.nativeProjection;
      tab.resume = {
        root: owner.mainFrame,
        contents,
        frame: contents.mainFrame,
        document: tab.documentGeneration,
        geometry: JSON.stringify([...window.getContentSize(), owner.getZoomFactor()]),
        presentation,
        confirmed: false,
      };
      automation?.present(tab.state.id, false);
    }
    active = undefined;
    paneFrame.hide();
    inputShield.hide();
    // Hidden Renderer commits still maintain intent using the new token. They
    // never grant a live display or revive the old observation/capture basis.
    for (const tab of tabs.values()) {
      publish(tab);
      if (!owner.isDestroyed()) owner.send(nativeBrowserEventChannel, rendererState(tab));
    }
  };
  const hide = () => {
    visibilityEpoch++;
    for (const tab of tabs.values()) withdraw(tab);
    inputShield.hide();
  };
  const minimize = () => {
    if (!disposed && !window.isDestroyed() && window.isMinimized()) hide();
  };
  const close = (id: string, force = false) => {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.taskSurface?.restore();
    withdraw(tab);
    if (!force && automation?.retained(id)) return;
    // Capture the contents before Electron can clear the View's getter. All
    // teardown callbacks continue to belong to this exact object, never an heir.
    const contents = tab.view.webContents;
    tabs.delete(id);
    tab.disposeDocument?.();
    tab.unregister?.();
    tab.unprotect?.();
    if (tab.scope && lastPresented.get(scopeKey(tab.scope)) === id)
      lastPresented.delete(scopeKey(tab.scope));
    if (tab.scope && replacedPresentation.get(scopeKey(tab.scope)) === id)
      replacedPresentation.delete(scopeKey(tab.scope));
    if (tab.notification !== undefined) clearTimeout(tab.notification);
    if (!window.isDestroyed()) window.contentView.removeChildView(tab.view);
    if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
  };
  const navigate = (tab: BrowserTab, url: string) => {
    delete tab.stoppedDocument;
    cancelPaint(tab);
    delete tab.resume;
    delete tab.drawable;
    tab.view.setVisible(false);
    automation?.present(tab.state.id, false);
    tab.sizeEpoch++;
    const generation = ++tab.generation;
    tab.state = {
      ...tab.state,
      url,
      title: new URL(url).hostname,
      siteIconPixels: undefined,
      loading: true,
      error: undefined,
      failure: undefined,
      display: 'loading',
    };
    publish(tab);
    const contents = tab.view.webContents;
    void contents.loadURL(url).catch((cause) => {
      if (
        disposed ||
        generation !== tab.generation ||
        contents.isDestroyed() ||
        tabs.get(tab.state.id) !== tab
      )
        return;
      if (
        cause?.errno === -3 ||
        (cause?.errno === -2 && tab.stoppedDocument === tab.documentGeneration)
      )
        return;
      tab.state = {
        ...tab.state,
        loading: false,
        display: 'failed',
        error: 'load_failed',
        failure: tab.state.failure ?? browserLoadFailure(cause?.errno, cause?.code),
      };
      publish(tab);
    });
  };
  const ensureBlank = (tab: BrowserTab): Promise<void> => {
    if (tab.state.url) return Promise.resolve();
    tab.initialization ??= (async () => {
      const id = tab.state.id,
        contents = tab.view.webContents,
        generation = tab.generation;
      if (contents.getURL() === 'about:blank' && contents.getOSProcessId() > 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      tab.bootstrapping = true;
      try {
        // Constructing a WebContentsView does not guarantee a renderer/DOM.
        // This is local initialization after a real grant, not a public URL.
        await Promise.race([
          contents.loadURL('about:blank'),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(Error('browser_page_initialization_failed')), 5000);
          }),
        ]);
        if (
          disposed ||
          tabs.get(id) !== tab ||
          contents.isDestroyed() ||
          tab.generation !== generation ||
          tab.state.url !== '' ||
          contents.getURL() !== 'about:blank' ||
          contents.getOSProcessId() <= 0
        )
          throw Error('browser_page_initialization_failed');
      } finally {
        clearTimeout(timer);
        tab.bootstrapping = false;
      }
    })();
    const pending = tab.initialization;
    void pending
      .finally(() => {
        // Only concurrent callers share initialization. A later Run must recheck
        // the current page process; an earlier failure cannot poison this tab.
        if (tab.initialization === pending) tab.initialization = undefined;
      })
      .catch(() => {});
    return pending;
  };
  return {
    tabs,
    browsing,
    activity,
    automation,
    window,
    options,
    owner,
    get rootEpoch() {
      return rootEpoch;
    },
    set rootEpoch(value) {
      rootEpoch = value;
    },
    resetPopup,
    cancelPaint,
    publish,
    rendererState,
    menuInput,
    inputShield,
    inputBlocked,
    get disposed() {
      return disposed;
    },
    set disposed(value) {
      disposed = value;
    },
    get active() {
      return active;
    },
    set active(value) {
      active = value;
    },
    ensureBlank,
    syncInput,
    pageToken,
    canAllowPopup,
    setPopupStatus,
    popupDocument,
    cancelMenu,
    close,
    scopeCurrent,
    withdraw,
    paneFrame,
    promotePage,
    coveredByRoot,
    get visibilityEpoch() {
      return visibilityEpoch;
    },
    set visibilityEpoch(value) {
      visibilityEpoch = value;
    },
    rootView,
    lastPresented,
    scopeKey,
    replacedPresentation,
    draftCurrent,
    get layoutRevision() {
      return layoutRevision;
    },
    set layoutRevision(value) {
      layoutRevision = value;
    },
    rendererUrl,
    ipcMain,
    get menu() {
      return menu;
    },
    set menu(value) {
      menu = value;
    },
    navigate,
    suspendWindow,
    minimize,
    resetMenuInput,
  };
}
