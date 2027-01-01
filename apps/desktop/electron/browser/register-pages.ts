import * as electron from 'electron';
import {
  browserAddress,
  isNativeBrowserRestoreScope,
  isNativeBrowserTaskFrameRequest,
  type NativeBrowserMenuAction,
  type NativeBrowserReply,
  type NativeBrowserRequest,
  nativeBrowserChannel,
  nativeBrowserEventChannel,
  nativeBrowserHistoryChannel,
  nativeBrowserLayoutChannel,
  nativeBrowserMenuCancelChannel,
  nativeBrowserMenuChannel,
  nativeBrowserPresentationChannel,
  nativeBrowserResultChannel,
  nativeBrowserSuggestionsChannel,
  nativeBrowserTaskFrameChannel,
  parseNativeBrowserMenuRequest,
  parseNativeBrowserRequest,
  parseNativeBrowserSuggestions,
  projectNativeBrowserLayout,
} from '../../src/native-browser-bridge';
import { assertPanelMeasurement, currentPanelMeasurement } from '../../src/native-content-geometry';
import { createAddressPopup } from '../browser-address-popup';
import { nativeContentBounds, watchNativeContentWindow } from '../native-content-layout';
import { nativeText } from '../native-copy';
import { type NativeFrameObservation, waitForNativeFrame } from '../native-frame-readiness';
import { assertNativeSender } from '../native-ipc';
import { addNativeWindowView } from '../native-overlay-layer';
import { onNativeRootWillShow } from '../native-root-window';
import { sourceIconOrigin } from '../visited-site-icons';
import type { createPageContext } from './create-page-context';
import type { createTabFactory } from './create-tab-factory';
import { type BrowserTab, matchesSelection, popupTarget, sameRectangle } from './shared';
import { confirmPageCapability } from './task-confirmation';

export function registerPages(
  pageContext: ReturnType<typeof createPageContext>,
  tabFactory: ReturnType<typeof createTabFactory>,
) {
  const {
    automation,
    options,
    tabs,
    ensureBlank,
    close,
    window,
    scopeCurrent,
    withdraw,
    owner,
    paneFrame,
    cancelPaint,
    inputBlocked,
    inputShield,
    promotePage,
    coveredByRoot,
    syncInput,
    pageToken,
    rootView,
    publish,
    rendererState,
    lastPresented,
    scopeKey,
    replacedPresentation,
    cancelMenu,
    browsing,
    draftCurrent,
    rendererUrl,
    ipcMain,
    canAllowPopup,
    popupDocument,
    setPopupStatus,
    resetPopup,
    navigate,
    suspendWindow,
    minimize,
    menuInput,
    resetMenuInput,
  } = pageContext;
  const { create } = tabFactory;

  const unconfigureGrants = automation?.configureGrantContext({
    selectedScope() {
      const selected = (options.grantScope ?? options.selectedScope)?.();
      return selected &&
        Number.isSafeInteger(selected.generation) &&
        Number.isSafeInteger(selected.viewSelection)
        ? { ...selected, generation: selected.generation!, viewSelection: selected.viewSelection! }
        : undefined;
    },
    confirmWebMcp: (origin, signal) =>
      confirmPageCapability(electron.dialog, window, 'enableWebMcp', origin, signal),
    async create(id, scope, webMcpOrigin) {
      if (pageContext.disposed) throw Error('browser_page_unavailable');
      const prior = tabs.get(id);
      try {
        const tab = create(id, scope, undefined, webMcpOrigin);
        if (!automation.state(id)) throw Error('browser_page_grant_create_failed');
        await ensureBlank(tab);
      } catch (error) {
        // Registered allocations are reclaimed by Host's exact page/epoch guard.
        // A synchronous registration failure has no Host entry to reclaim it.
        const orphan = tabs.get(id);
        if (orphan && orphan !== prior && orphan.state.url === '' && !automation.state(id))
          close(id);
        throw error;
      }
    },
    describe(id) {
      const tab = tabs.get(id);
      return tab &&
        !pageContext.disposed &&
        !window.isDestroyed() &&
        tab.view.webContents !== window.webContents &&
        !tab.view.webContents.isDestroyed() &&
        (tab.taskSurface?.owns() ||
          electron.BrowserWindow.fromWebContents(tab.view.webContents) === window)
        ? {
            title: tab.view.webContents.getTitle().slice(0, 128),
            ...(tab.pendingPopup?.document === popupDocument(tab)
              ? { popupBlocked: true as const }
              : {}),
            url:
              tab.state.url === '' && tab.view.webContents.getURL() === 'about:blank'
                ? ''
                : tab.view.webContents.getURL(),
          }
        : undefined;
    },
    close: (id) => close(id),
  });
  // The measured CSS rectangle and panel policy form the single geometry input.
  // Native resize and Renderer corrections share this calculation and output.
  const applyCurrentLayout = (tab: BrowserTab, beforeShow = false) => {
    const anchor = tab.presentation;
    if (
      !anchor ||
      pageContext.disposed ||
      window.isDestroyed() ||
      tabs.get(tab.state.id) !== tab ||
      !tab.view.webContents ||
      tab.view.webContents.isDestroyed()
    )
      return;
    if (!scopeCurrent(tab)) {
      withdraw(tab);
      return;
    }
    const zoom = owner.getZoomFactor(),
      [width = 0, height = 0] = window.getContentSize();
    const cached = tab.nativeProjection?.source === anchor ? tab.nativeProjection : undefined;
    const projected = anchor.layout
      ? cached?.layout.windowWidth === width / zoom && cached.layout.windowHeight === height / zoom
        ? cached
        : projectNativeBrowserLayout(
            cached?.bounds ?? anchor.bounds,
            cached?.layout ?? anchor.layout,
            width / zoom,
            height / zoom,
          )
      : undefined;
    if (projected) tab.nativeProjection = { source: anchor, ...projected };
    const bounds = anchor.layout ? projected?.bounds : anchor.bounds;
    if (!bounds) {
      withdraw(tab);
      return;
    }
    const next = nativeContentBounds(bounds, zoom, width, height);
    if (!next) {
      withdraw(tab);
      return;
    }
    paneFrame.sync(
      bounds,
      projected?.layout ?? anchor.layout,
      (window.isVisible() || beforeShow) && !window.isMinimized() && !tab.state.error,
    );
    const previous = tab.view.getBounds();
    if (!sameRectangle(previous, next)) {
      if (previous.width !== next.width || previous.height !== next.height) tab.sizeEpoch++;
      cancelPaint(tab);
      tab.view.setBounds(next);
    }
    const radius = Math.floor(
      Math.min(Math.round(bounds.radius * zoom), next.width / 2, next.height / 2),
    );
    if (tab.borderRadius !== radius) {
      tab.view.setBorderRadius(radius);
      tab.borderRadius = radius;
    }
    const contents = tab.view.webContents;
    const drawable =
      tab.drawable?.frame === contents.mainFrame &&
      tab.drawable.document === tab.documentGeneration;
    const visible =
      (window.isVisible() || beforeShow) &&
      !window.isMinimized() &&
      !tab.state.error &&
      drawable &&
      (!inputBlocked(tab.state.id) || inputShield.available());
    if (visible) promotePage(tab);
    const preparing = !drawable && !!tab.paint?.underlay && coveredByRoot(tab);
    if (!preparing && tab.view.getVisible() !== !!visible) tab.view.setVisible(!!visible);
    automation?.present(tab.state.id, !!visible && window.isVisible());
    syncInput();
    if (!drawable && !tab.state.error && tab.state.display !== 'failed') prepareDocument(tab);
  };
  const prepareDocument = (tab: BrowserTab) => {
    if (
      tab.paint ||
      !tab.presentation ||
      pageContext.active !== tab.state.id ||
      !window.isVisible() ||
      window.isMinimized()
    )
      return;
    const contents = tab.view.webContents;
    const job: NonNullable<BrowserTab['paint']> = {
      controller: new AbortController(),
      token: pageToken(tab),
      frame: owner.mainFrame,
      bounds: tab.view.getBounds(),
      geometry: JSON.stringify([
        pageContext.rootEpoch,
        pageContext.visibilityEpoch,
        ...window.getContentSize(),
        owner.getZoomFactor(),
      ]),
    };
    tab.paint = job;
    const cancelled = Error('browser_presentation_cancelled');
    const observe = options.observeFrame
      ? (event: NativeFrameObservation) => options.observeFrame?.(contents.id, event)
      : undefined;
    const contextCurrent = () =>
      !pageContext.disposed &&
      tab.paint === job &&
      tabs.get(tab.state.id) === tab &&
      !contents.isDestroyed() &&
      !owner.isDestroyed() &&
      !window.isDestroyed() &&
      owner.mainFrame === job.frame &&
      pageContext.active === tab.state.id &&
      !!tab.presentation &&
      scopeCurrent(tab) &&
      pageToken(tab) === job.token &&
      sameRectangle(tab.view.getBounds(), job.bounds) &&
      JSON.stringify([
        pageContext.rootEpoch,
        pageContext.visibilityEpoch,
        ...window.getContentSize(),
        owner.getZoomFactor(),
      ]) === job.geometry &&
      window.isVisible() &&
      !window.isMinimized() &&
      !tab.state.error;
    const current = () => contextCurrent() && !job.controller.signal.aborted;
    // A never-shown View has no native copy surface, even after DOM-ready.
    // Paint the exact document under Root's opaque viewport, then promote only
    // after its current full native frame. No screenshot is copied or cached.
    void (async () => {
      try {
        // Loading has the engine's lifetime. A slow document or compositor is
        // not an application failure; ownership/lifecycle cancellation below
        // still retires this exact wait and its native observer.
        const ready = await tab.waitForDisplayDocument!(job.controller.signal);
        if (!current()) throw Error('browser_presentation_cancelled');
        if (!ready) throw cancelled;
        const pageFrame = contents.mainFrame;
        const root = rootView();
        if (!root) throw Error('browser_presentation_unavailable');
        const children = window.contentView.children,
          rootIndex = children.indexOf(root);
        if (children.indexOf(tab.view) >= rootIndex)
          addNativeWindowView(window, tab.view, rootIndex);
        if (!coveredByRoot(tab)) {
          job.controller.abort(cancelled);
          throw cancelled;
        }
        job.underlay = true;
        if (process.platform === 'win32') {
          // Chromium otherwise occludes this BaseWindow child under Root and
          // never produces its first frame. Only this current preparation may
          // draw in the background; retained/hidden tabs keep their own policy.
          const previous = contents.getBackgroundThrottling();
          job.restoreThrottling = () => {
            job.restoreThrottling = undefined;
            if (!contents.isDestroyed()) contents.setBackgroundThrottling(previous);
          };
          contents.setBackgroundThrottling(false);
        }
        tab.view.setVisible(true);
        automation?.present(tab.state.id, false);
        syncInput();
        await waitForNativeFrame({
          contents,
          bounds: job.bounds,
          signal: job.controller.signal,
          cancelled,
          current: () => current() && contents.mainFrame === pageFrame && coveredByRoot(tab),
          setStop: (stop) => {
            job.stopFrame = stop;
          },
          ownsStop: (stop) => job.stopFrame === stop,
          cancel: () => job.controller.abort(cancelled),
          observe,
        });
        if (!current()) throw Error('browser_presentation_cancelled');
        if (contents.mainFrame !== pageFrame || !coveredByRoot(tab)) {
          job.controller.abort(cancelled);
          throw cancelled;
        }
        tab.drawable = { frame: pageFrame, document: tab.documentGeneration };
        tab.state = { ...tab.state, display: 'ready' };
        tab.paint = undefined;
        applyCurrentLayout(tab);
        observe?.({ stage: 'promoted' });
        publish(tab);
      } catch (cause) {
        if (
          tab.paint !== job ||
          pageContext.disposed ||
          tabs.get(tab.state.id) !== tab ||
          contents.isDestroyed() ||
          tab.view.webContents !== contents
        )
          return;
        // Scope, Root or geometry can retire before Renderer sends its hide.
        // Retire only this job's binding; cancellation is not a failed document
        // and must not poison the original page when its owner returns.
        if (!contextCurrent()) {
          withdraw(tab);
          return;
        }
        tab.paint = undefined;
        tab.view.setVisible(false);
        automation?.present(tab.state.id, false);
        // A transient Root cover or document mismatch retires only this paint.
        // Keep the admitted layout for the next real layout notification; it
        // must still pass every document/owner/full-frame gate before showing.
        if (cause === cancelled) return;
        tab.state = { ...tab.state, display: 'failed' };
        publish(tab);
      } finally {
        job.restoreThrottling?.();
        if (tab.paint === job) tab.paint = undefined;
      }
    })();
  };
  const rememberPresentation = (tab: BrowserTab) => {
    const id = tab.state.id;
    if (tab.scope) lastPresented.set(scopeKey(tab.scope), id);
    if (tab.draft) lastPresented.set(`draft:${tab.draft.key}`, id);
    if (tab.scope && replacedPresentation.get(scopeKey(tab.scope)) === id)
      replacedPresentation.delete(scopeKey(tab.scope));
  };
  const present = (tab: BrowserTab, presentation: NonNullable<BrowserTab['presentation']>) => {
    const id = tab.state.id;
    if (pageContext.active !== id) cancelMenu();
    pageContext.active = id;
    delete tab.resume;
    tab.presentation = presentation;
    delete tab.nativeProjection;
    rememberPresentation(tab);
    applyCurrentLayout(tab);
    // Place the exact replacement before withdrawing its predecessor. Both
    // operations belong to this one admitted layout, not separate IPC turns.
    for (const other of tabs.values()) if (other !== tab && other.presentation) withdraw(other);
  };
  const download = (
    event: Electron.Event,
    _item: Electron.DownloadItem,
    contents: Electron.WebContents,
  ) => {
    event.preventDefault();
    for (const tab of tabs.values())
      if (tab.view.webContents === contents) {
        tab.state = {
          ...tab.state,
          loading: false,
          error: 'download_unsupported',
          failure: undefined,
        };
        publish(tab);
      }
  };
  browsing.on('will-download', download);
  const admitLayout = (request: Extract<NativeBrowserRequest, { action: 'present' }>) => {
    const tab = tabs.get(request.id);
    if (!tab) {
      if (request.bounds) throw Error('browser_page_scope_denied');
      return null;
    }
    // Root can retire an admitted placement during a selection or document change.
    // Only that placement's owner may withdraw it while the next view is unverified.
    const retiring = request.bounds ? undefined : (tab.presentation ?? tab.resume?.presentation);
    const token = pageToken(tab);
    if (request.pageToken !== token && (!retiring || request.pageToken !== retiring.token))
      throw Error('browser_page_scope_denied');
    if (
      request.draft
        ? !draftCurrent(tab, request.draft) || !!request.scope
        : tab.draft || !request.scope
    )
      throw Error('browser_page_scope_denied');
    if (request.scope) {
      const current = retiring ? retiring.scope : (options.grantScope ?? options.selectedScope)?.();
      if (
        tab.scope?.storeId !== request.scope.storeId ||
        tab.scope.sessionId !== request.scope.sessionId ||
        !matchesSelection(current, request.scope)
      )
        throw Error('browser_page_scope_denied');
    }
    if (
      !Number.isSafeInteger(request.presentationRevision) ||
      request.presentationRevision! <= pageContext.layoutRevision
    )
      throw Error('browser_layout_stale');
    if (request.bounds) {
      if (window.isMinimized()) throw Error('invalid_browser_request');
      const zoom = owner.getZoomFactor(),
        [width = 0, height = 0] = window.getContentSize();
      if (request.layout) {
        if (!currentPanelMeasurement(request.layout, width / zoom, height / zoom))
          throw Error('browser_layout_stale');
        assertPanelMeasurement(request.bounds, request.layout, width / zoom, height / zoom);
      }
      if (
        request.bounds.width <= 0 ||
        request.bounds.height <= 0 ||
        request.bounds.x + request.bounds.width > width / zoom + 1 ||
        request.bounds.y + request.bounds.height > height / zoom + 1
      )
        throw Error('invalid_browser_request');
    }
    pageContext.layoutRevision = request.presentationRevision!;
    if (request.bounds) tab.taskSurface?.restore();
    if (!request.bounds) {
      if (tab.scope && replacedPresentation.get(scopeKey(tab.scope)) === request.id)
        replacedPresentation.delete(scopeKey(tab.scope));
      withdraw(tab, 'layout');
      return rendererState(tab);
    }
    const presentation = {
      bounds: request.bounds,
      layout: request.layout,
      scope: request.scope,
      token,
    };
    if (!window.isVisible()) {
      // An accurate hidden Root can change its intent, but cannot display or
      // operate a page by doing so. Reopening rechecks this exact record first.
      for (const other of tabs.values())
        if (other !== tab && (other.presentation || other.resume)) withdraw(other);
      cancelPaint(tab);
      delete tab.presentation;
      delete tab.nativeProjection;
      pageContext.active = undefined;
      paneFrame.hide();
      tab.resume = {
        root: owner.mainFrame,
        contents: tab.view.webContents,
        frame: tab.view.webContents.mainFrame,
        document: tab.documentGeneration,
        geometry: JSON.stringify([...window.getContentSize(), owner.getZoomFactor()]),
        presentation,
        confirmed: true,
      };
      automation?.present(tab.state.id, false);
      inputShield.hide();
      return rendererState(tab);
    }
    present(tab, presentation);
    return rendererState(tab);
  };
  const applyLayout = (
    event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
    value: unknown,
  ) => {
    try {
      assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
      const request = parseNativeBrowserRequest(value);
      if (request.action !== 'present') throw Error('invalid_browser_request');
      return { ok: true as const, value: admitLayout(request) };
    } catch (cause) {
      return {
        ok: false as const,
        code:
          cause instanceof Error &&
          ['native_sender_denied', 'browser_page_scope_denied', 'browser_layout_stale'].includes(
            cause.message,
          )
            ? cause.message
            : 'invalid_browser_request',
      };
    }
  };
  const layoutCommit = (event: Electron.IpcMainEvent, value: unknown) => {
    event.returnValue = applyLayout(event, value);
  };
  ipcMain.on?.(nativeBrowserLayoutChannel, layoutCommit);
  ipcMain.handle(nativeBrowserLayoutChannel, applyLayout);
  const menuCancel = (event: Electron.IpcMainEvent, requestId: unknown) => {
    try {
      assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
      if (typeof requestId === 'string' && pageContext.menu?.id === requestId) cancelMenu();
    } catch {}
  };
  ipcMain.on?.(nativeBrowserMenuCancelChannel, menuCancel);
  ipcMain.handle(
    nativeBrowserMenuChannel,
    async (event, value): Promise<NativeBrowserMenuAction | null> => {
      assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
      const request = parseNativeBrowserMenuRequest(value),
        tab = tabs.get(request.id),
        contents = tab?.view.webContents;
      if (!tab || !contents || contents.isDestroyed()) return null;
      const menuPageToken = pageToken(tab),
        pendingPopup = tab.pendingPopup;
      const canChoosePopup = () =>
        canAllowPopup(tab) &&
        !!tab.state.url &&
        !tab.popupWindow &&
        !tab.popupAllowance &&
        pendingPopup === tab.pendingPopup &&
        (!pendingPopup || pendingPopup.document === popupDocument(tab)) &&
        menuPageToken === pageToken(tab);
      const selected = (options.grantScope ?? options.selectedScope)?.();
      const binding = JSON.stringify([
        request.draft ?? selected,
        tab.generation,
        automation?.state(request.id)?.incarnation,
        automation?.state(request.id)?.navigation,
      ]);
      const current = () => {
        const now = (options.grantScope ?? options.selectedScope)?.(),
          control = automation?.state(request.id);
        return (
          !pageContext.disposed &&
          tabs.get(request.id) === tab &&
          tab.view.webContents === contents &&
          !contents.isDestroyed() &&
          (pageContext.active === request.id || !!tab.state.error) &&
          window.isVisible() &&
          !window.isMinimized() &&
          (request.draft
            ? draftCurrent(tab, request.draft) &&
              !request.incarnation &&
              request.navigation === undefined &&
              request.items.every((item) =>
                ['back', 'forward', 'reload', 'stop', 'allowPopup', 'openPopupHere'].includes(
                  item.action,
                ),
              )
            : !!now &&
              !!request.scope &&
              !tab.draft &&
              (['storeId', 'sessionId', 'generation', 'viewSelection'] as const).every(
                (key) => now[key] === request.scope![key],
              ) &&
              !!tab.scope &&
              now.storeId === tab.scope.storeId &&
              now.sessionId === tab.scope.sessionId) &&
          JSON.stringify([
            request.draft ?? now,
            tab.generation,
            control?.incarnation,
            control?.navigation,
          ]) === binding &&
          request.incarnation === control?.incarnation &&
          request.navigation === control?.navigation
        );
      };
      // A collapse/selection change may overtake this asynchronous UI request.
      // Retire it like a late native-menu selection, without failing the page.
      if (!current()) return null;
      if (pageContext.menu) {
        cancelMenu();
        return null;
      }
      const labels: Record<NativeBrowserMenuAction, string> = {
        back: nativeText('back'),
        forward: nativeText('forward'),
        reload: nativeText('reloadPage'),
        stop: nativeText('stopLoading'),
        allowPopup: nativeText('allowThisPageToOpenOneWindow'),
        openPopupHere: nativeText('openInThisTab'),
      };
      return new Promise((resolve) => {
        let chosen: NativeBrowserMenuAction | null = null,
          settled = false,
          cancelled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (pageContext.menu?.id === request.requestId) {
            pageContext.menu = undefined;
          }
          if (cancelled || !current()) return resolve(null);
          if (chosen === 'allowPopup') {
            if (canChoosePopup()) {
              delete tab.pendingPopup;
              tab.popupAllowance = {
                token: menuPageToken,
                target: pendingPopup?.url ? popupTarget(pendingPopup.url) : undefined,
              };
              setPopupStatus(tab, 'allowed');
              publish(tab);
            }
            return resolve(null);
          }
          if (chosen === 'openPopupHere') {
            if (pendingPopup?.url && canChoosePopup()) {
              resetPopup(tab);
              navigate(tab, pendingPopup.url);
            }
            return resolve(null);
          }
          resolve(chosen);
        };
        const template: Electron.MenuItemConstructorOptions[] = [];
        const details = [...request.details];
        if (pendingPopup?.url && request.items.some((item) => item.action === 'openPopupHere'))
          details.push(`${nativeText('destinationOrigin')} ${new URL(pendingPopup.url).origin}`);
        for (const detail of details)
          for (const line of detail.split('\n')) {
            // Retain every character in readable disabled rows; ampersands are literal.
            const characters = Array.from(line);
            for (let offset = 0; offset < characters.length; offset += 80)
              template.push({
                label: characters
                  .slice(offset, offset + 80)
                  .join('')
                  .replaceAll('&', '&&'),
                enabled: false,
              });
          }
        if (template.length && request.items.length) template.push({ type: 'separator' });
        for (const item of request.items) {
          const enabled =
            item.enabled &&
            (item.action !== 'allowPopup' || canChoosePopup()) &&
            (item.action !== 'openPopupHere' || (!!pendingPopup?.url && canChoosePopup()));
          template.push({
            label: labels[item.action],
            enabled,
            click: () => {
              if (!cancelled && enabled && current()) chosen = item.action;
            },
          });
        }
        const popup = electron.Menu.buildFromTemplate(template);
        pageContext.menu = {
          id: request.requestId,
          pageId: request.id,
          current: () => !cancelled && current(),
          close() {
            if (cancelled || settled) return;
            cancelled = true;
            chosen = null;
            // closePopup requests cancellation. The popup still owns the slot
            // until Electron's real close callback; late clicks cannot act.
            popup.closePopup(window);
          },
        };
        const zoom = owner.getZoomFactor(),
          [width = 0, height = 0] = window.getContentSize();
        popup.popup({
          window,
          x: Math.min(width, Math.round(request.x * zoom)),
          y: Math.min(height, Math.round(request.y * zoom)),
          callback: finish,
        });
      });
    },
  );
  const addressPopup =
    options.addressSuggestions &&
    createAddressPopup(
      window,
      () => options.addressHistory?.read() ?? [],
      options.addressSuggestions,
    );
  ipcMain.handle(nativeBrowserSuggestionsChannel, (event, value) => {
    assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
    const request = parseNativeBrowserSuggestions(value);
    return addressPopup ? addressPopup.show(request) : 'unavailable';
  });
  ipcMain.handle(nativeBrowserHistoryChannel, (event) => {
    assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
    return options.addressHistory?.read() ?? [];
  });
  ipcMain.handle(nativeBrowserResultChannel, async (event, key: unknown, source: unknown) => {
    assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
    if (typeof key !== 'string' || key.length > 2048) return null;
    const scope = (options.grantScope ?? options.selectedScope)?.();
    const results = options.browserResults?.();
    if (!isNativeBrowserRestoreScope(scope) || !results) return null;
    try {
      const parts: unknown = JSON.parse(key);
      if (
        !Array.isArray(parts) ||
        JSON.stringify(parts) !== key ||
        parts.length !== 5 ||
        parts[0] !== 'native-tool' ||
        parts[1] !== scope.storeId ||
        parts[2] !== scope.sessionId ||
        !parts.every((v) => typeof v === 'string' && v.length > 0)
      )
        return null;
      const storage = results.session(scope.storeId, scope.sessionId);
      if (source === undefined) return storage.read(key);
      if (
        !source ||
        typeof source !== 'object' ||
        !('pageToken' in source) ||
        !('sequence' in source)
      )
        return null;
      const tab = [...tabs.values()].find((t) => pageToken(t) === source.pageToken);
      if (!tab?.readTaskFrame) return null;
      // Only Main can supply the pixels, after the exact document was released.
      const current = () => {
        const control = tab.state.control;
        return (
          !pageContext.disposed &&
          event.senderFrame === owner.mainFrame &&
          tabs.get(tab.state.id) === tab &&
          scopeCurrent(tab, scope) &&
          pageToken(tab) === source.pageToken &&
          !!control?.task &&
          control.task.runId === parts[3] &&
          control.task.sequence === source.sequence &&
          (control.phase === 'armed' || (control.phase === 'human' && !control.browserId))
        );
      };
      if (!current()) return null;
      const frame = await tab.readTaskFrame();
      if (frame && current())
        storage.remember(key, { title: tab.state.title.slice(0, 1024), jpeg: frame.jpeg });
    } catch {
      // A missing or damaged local preview must not block the conversation.
    }
    return null;
  });
  ipcMain.handle(nativeBrowserTaskFrameChannel, async (event, input: unknown) => {
    assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
    if (!isNativeBrowserTaskFrameRequest(input)) throw Error('invalid_browser_request');
    const tab = tabs.get(input.id);
    if (!tab?.readTaskFrame || !tab.scope) return null;
    const current = () =>
      !pageContext.disposed &&
      !window.isDestroyed() &&
      window.isVisible() &&
      !window.isMinimized() &&
      !owner.isDestroyed() &&
      event.senderFrame === owner.mainFrame &&
      tabs.get(input.id) === tab &&
      scopeCurrent(tab, input.scope) &&
      pageToken(tab) === input.pageToken &&
      tab.state.control?.task?.sequence === input.sequence;
    if (!current()) return null;
    const frame = await tab.readTaskFrame();
    return current() ? frame : null;
  });
  ipcMain.handle(
    nativeBrowserChannel,
    (event, value): NativeBrowserReply | Promise<NativeBrowserReply> => {
      try {
        assertNativeSender(event, pageContext.disposed ? undefined : window, rendererUrl);
        const request = parseNativeBrowserRequest(value);
        if (request.action === 'restoreDraft') {
          const pages = [...tabs.values()].filter(
            (tab) =>
              tab.draft?.key === request.draft &&
              !tab.scope &&
              !!tab.view.webContents &&
              !tab.view.webContents.isDestroyed(),
          );
          for (const tab of pages) {
            if (tab.draft!.epoch === pageContext.rootEpoch && tab.draft!.frame === owner.mainFrame)
              continue;
            // Exact possession restores only this manual inventory. Old Root
            // proofs retire; the actual documents are never navigated or armed.
            withdraw(tab);
            tab.draft = {
              key: request.draft,
              frame: owner.mainFrame,
              epoch: pageContext.rootEpoch,
            };
            publish(tab);
          }
          const selected = pages.find(
            (tab) => tab.state.id === lastPresented.get(`draft:${request.draft}`),
          );
          return {
            ok: true,
            value: {
              pages: pages.map((tab) => tab.state),
              ...(pages.length ? { activeId: (selected ?? pages[0]!).state.id } : {}),
            },
          };
        }
        if (request.action === 'restore') {
          const selected = (options.grantScope ?? options.selectedScope)?.();
          if (!matchesSelection(selected, request.scope)) throw Error('browser_page_scope_denied');
          const pages = [...tabs.values()].filter((tab) => {
            if (
              tab.scope?.storeId !== selected.storeId ||
              tab.scope.sessionId !== selected.sessionId ||
              tab.view.webContents.isDestroyed()
            )
              return false;
            return true;
          });
          for (const page of pages) publish(page);
          const retained = pages.filter((tab) => automation?.retained(tab.state.id));
          if (retained.length > 1) throw Error('browser_session_page_already_bound');
          const presented = pages.find(
            (tab) => tab.state.id === lastPresented.get(scopeKey(selected)),
          );
          const tab = retained[0] ?? presented ?? pages[0];
          if (tab) publish(tab);
          return {
            ok: true,
            value: {
              scope: { ...request.scope },
              page: tab?.state ?? null,
              pages: pages.map((tab) => tab.state),
              ...(tab ? { activeId: (presented ?? tab).state.id } : {}),
              ...(tab &&
              replacedPresentation.get(scopeKey(selected)) === (presented ?? tab).state.id
                ? { reveal: true as const }
                : {}),
            },
          };
        }
        if (request.action === 'close') {
          const tab = tabs.get(request.id);
          const selected = (options.grantScope ?? options.selectedScope)?.();
          if (tab && request.pageToken !== pageToken(tab)) throw Error('browser_page_scope_denied');
          if (
            (request.draft && (!tab || !draftCurrent(tab, request.draft))) ||
            (tab?.draft && !draftCurrent(tab, request.draft))
          )
            throw Error('browser_page_scope_denied');
          if (
            tab?.scope &&
            (!selected ||
              selected.storeId !== tab.scope.storeId ||
              selected.sessionId !== tab.scope.sessionId)
          )
            throw Error('browser_page_scope_denied');
          // An X from an older render can race acquisition of this same document.
          // A live task may only lose its presentation, never its native page.
          const control = automation?.state(request.id);
          if (control?.task && control.phase !== 'armed' && automation?.retained(request.id))
            throw Error('browser_session_page_already_bound');
          close(request.id, true);
          return { ok: true, value: null };
        }
        let tab = tabs.get(request.id);
        const draft = 'draft' in request ? request.draft : undefined;
        if (
          (draft && tab && !draftCurrent(tab, draft)) ||
          (tab?.draft && !draftCurrent(tab, draft))
        )
          throw Error('browser_page_scope_denied');
        const selected = options.selectedScope?.();
        if (request.action === 'navigate' && !draft && !selected)
          throw Error('browser_page_scope_denied');
        // Presentation conveys no navigation/control permission. Main retains this
        // exact selection identity during Core refresh; an installed provider that
        // denies must never fall back to the ready projection.
        const presentationScope =
          request.action === 'present'
            ? (options.grantScope ?? options.selectedScope)?.()
            : selected;
        if (
          tab?.scope &&
          request.action !== 'state' &&
          !(request.action === 'present' && request.bounds === null) &&
          (!presentationScope ||
            presentationScope.storeId !== tab.scope.storeId ||
            presentationScope.sessionId !== tab.scope.sessionId)
        )
          throw Error('browser_page_scope_denied');
        if (request.action === 'grant') {
          if (!tab || !selected || !automation) throw Error('browser_page_unavailable');
          delete tab.sourceIconVisit;
          automation.arm(tab.state.id, selected);
          publish(tab);
        }
        const phase = automation?.state(request.id)?.phase;
        if (
          ['navigate', 'back', 'forward', 'reload', 'stop'].includes(request.action) &&
          inputBlocked(request.id)
        )
          throw Error('browser_page_control_required');
        if (request.action === 'navigate') {
          const url = browserAddress(request.input);
          tab ??= create(request.id, undefined, draft);
          const origin = sourceIconOrigin(url);
          const cache = options.visitedSiteIcons?.();
          tab.sourceIconVisit =
            !draft && selected && origin && cache && (!phase || phase === 'human')
              ? {
                  origin,
                  url,
                  document: tab.documentGeneration + 1,
                  selection: { ...selected },
                  cache: new WeakRef(cache),
                  attempts: 0,
                  busy: false,
                }
              : undefined;
          navigate(tab, url);
          options.addressHistory?.remember(request.input, url);
        } else if (request.action === 'present') {
          admitLayout(request);
        } else if (tab) {
          const contents = tab.view.webContents;
          if (['back', 'forward', 'reload'].includes(request.action)) {
            delete tab.stoppedDocument;
            cancelPaint(tab);
            delete tab.drawable;
            tab.state = { ...tab.state, display: 'loading' };
            tab.generation++;
          }
          if (request.action === 'back' && contents.navigationHistory.canGoBack())
            contents.navigationHistory.goBack();
          if (request.action === 'forward' && contents.navigationHistory.canGoForward())
            contents.navigationHistory.goForward();
          if (request.action === 'reload') {
            tab.state = { ...tab.state, loading: true, error: undefined, failure: undefined };
            contents.reload();
          }
          if (request.action === 'stop') {
            tab.stoppedDocument = tab.documentGeneration;
            cancelPaint(tab);
            if (
              !tab.state.error &&
              !(
                tab.drawable?.frame === contents.mainFrame &&
                tab.drawable.document === tab.documentGeneration
              )
            ) {
              tab.view.setVisible(false);
              automation?.present(tab.state.id, false);
              tab.state = { ...tab.state, loading: false, display: 'stopped' };
            }
            contents.stop();
          }
          publish(tab);
        }
        return { ok: true, value: tab ? rendererState(tab) : null };
      } catch (cause) {
        const code = cause instanceof Error ? cause.message : '';
        return {
          ok: false,
          code: [
            'native_sender_denied',
            'invalid_browser_request',
            'browser_layout_stale',
            'invalid_browser_address',
            'unsupported_browser_protocol',
            'browser_page_scope_denied',
            'browser_page_control_required',
            'browser_page_unavailable',
            'browser_page_grant_denied',
            'browser_session_page_already_bound',
          ].includes(code)
            ? code
            : 'browser_unavailable',
        };
      }
    },
  );
  const replaceRenderer = () => {
    for (const tab of tabs.values()) {
      tab.taskSurface?.restore();
      if (tab.scope && tab.presentation)
        replacedPresentation.set(scopeKey(tab.scope), tab.state.id);
      withdraw(tab);
    }
    pageContext.rootEpoch++;
    pageContext.layoutRevision = 0;
  };
  const navigation = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
    if (mainFrame && !inPlace) replaceRenderer();
  };
  owner.on('did-start-navigation', navigation);
  owner.on('render-process-gone', replaceRenderer);
  owner.on('preload-error', replaceRenderer);
  const resize = () => {
    if (pageContext.disposed || window.isDestroyed()) return;
    cancelMenu();
    const tab = pageContext.active ? tabs.get(pageContext.active) : undefined;
    if (tab?.presentation) {
      cancelPaint(tab);
      applyCurrentLayout(tab);
    }
    syncInput();
  };
  const beforeShow = () => {
    if (pageContext.disposed || window.isDestroyed() || owner.isDestroyed() || window.isVisible())
      return;
    for (const tab of tabs.values()) {
      const intent = tab.resume,
        contents = tab.view.webContents;
      if (!intent) continue;
      const root = rootView();
      if (
        !intent.confirmed ||
        !contents ||
        contents !== intent.contents ||
        contents.isDestroyed() ||
        owner.mainFrame !== intent.root ||
        pageToken(tab) !== intent.presentation.token ||
        contents.mainFrame !== intent.frame ||
        tab.documentGeneration !== intent.document ||
        tab.drawable?.frame !== intent.frame ||
        tab.drawable.document !== intent.document ||
        !scopeCurrent(tab, intent.presentation.scope) ||
        !root?.getVisible() ||
        !sameRectangle(root.getBounds(), {
          x: 0,
          y: 0,
          width: window.getContentSize()[0]!,
          height: window.getContentSize()[1]!,
        }) ||
        JSON.stringify([...window.getContentSize(), owner.getZoomFactor()]) !== intent.geometry ||
        tab.state.error ||
        tab.state.display === 'failed'
      ) {
        withdraw(tab);
        continue;
      }
      delete tab.resume;
      pageContext.active = tab.state.id;
      tab.presentation = intent.presentation;
      try {
        applyCurrentLayout(tab, true);
        if (pageContext.active === tab.state.id && tab.presentation) rememberPresentation(tab);
      } catch {
        withdraw(tab);
      }
    }
  };
  // Reopening requests a fresh Renderer measurement. It never navigates or
  // resurrects a previous display binding from the selected URL.
  const resume = () => {
    if (owner.isDestroyed() || window.isDestroyed() || !window.isVisible() || window.isMinimized())
      return;
    // A system restore may bypass the JS show wrapper. Unconsumed hidden
    // candidates must be withdrawn, never exposed using a stale binding.
    for (const tab of tabs.values()) if (tab.resume) withdraw(tab);
    const tab = pageContext.active ? tabs.get(pageContext.active) : undefined;
    if (tab?.presentation) applyCurrentLayout(tab);
    for (const tab of tabs.values()) {
      publish(tab);
      owner.send(nativeBrowserEventChannel, rendererState(tab));
    }
    owner.send(nativeBrowserPresentationChannel, true);
  };
  const unwatchWindow = watchNativeContentWindow(window, rootView(), {
    resize,
    hide: suspendWindow,
    minimize,
    show: resume,
    restore: resume,
  });
  const unwatchWillShow = onNativeRootWillShow(window, beforeShow);
  const dispose = () => {
    if (pageContext.disposed) return;
    pageContext.disposed = true;
    cancelMenu();
    unconfigureGrants?.();
    for (const id of [...tabs.keys()]) close(id, true);
    inputShield.dispose();
    paneFrame.dispose();
    ipcMain.removeHandler(nativeBrowserChannel);
    ipcMain.removeHandler(nativeBrowserResultChannel);
    ipcMain.removeHandler(nativeBrowserTaskFrameChannel);
    addressPopup?.dismiss();
    ipcMain.removeHandler(nativeBrowserSuggestionsChannel);
    ipcMain.removeHandler(nativeBrowserHistoryChannel);
    ipcMain.removeHandler(nativeBrowserMenuChannel);
    ipcMain.removeHandler(nativeBrowserLayoutChannel);
    ipcMain.off?.(nativeBrowserLayoutChannel, layoutCommit);
    ipcMain.off?.(nativeBrowserMenuCancelChannel, menuCancel);
    browsing.webRequest.onBeforeRequest(null);
    browsing.webRequest.onCompleted?.(null);
    browsing.webRequest.onErrorOccurred?.(null);
    browsing.off('will-download', download);
    browsing.setPermissionRequestHandler(null);
    browsing.setPermissionCheckHandler(null);
    owner.off('before-input-event', menuInput);
    window.off('blur', resetMenuInput);
    owner.off('did-start-navigation', navigation);
    owner.off('render-process-gone', replaceRenderer);
    owner.off('preload-error', replaceRenderer);
    unwatchWindow();
    unwatchWillShow();
  };
  window.once('closed', dispose);
  return { applyCurrentLayout, dispose };
}
