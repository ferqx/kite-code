import { createHash, randomUUID } from 'node:crypto';
import * as electron from 'electron';
import { WebContentsView } from 'electron';
import { nativeBrowserEventChannel } from '../../src/native-browser-bridge';
import { createBrowserAnnotationStyle } from '../browser-annotation-style';
import { withCapturePrivacy } from '../browser-capture-privacy';
import { browserDecorationScript } from '../browser-decoration';
import { createBrowserDocumentReady } from '../browser-document-ready';
import type { BrowserPageScope } from '../browser-lease';
import { browserLoadFailure } from '../browser-load-failure';
import { createBrowserNavigation } from '../browser-navigation';
import { BrowserPagePreflightError } from '../browser-page-host';
import { captureBrowserPageImage } from '../browser-page-image';
import { printBrowserPage } from '../browser-page-pdf';
import { transferBrowserFile } from '../browser-transfer';
import { browserTypingCursorScript } from '../browser-typing-cursor';
import { nativeText } from '../native-copy';
import { addNativeWindowView } from '../native-overlay-layer';
import { isSiteIconPixels, readVisitedIcon, sourceIconOrigin } from '../visited-site-icons';
import { closeTaskTab } from './close-task-tab';
import type { createPageContext } from './create-page-context';
import { pageDialogs } from './page-dialogs';
import { createPageManagement } from './page-management';
import { createPageMedia } from './page-media';
import type { registerPages } from './register-pages';
import { type BrowserTab, httpUrl, popupTarget } from './shared';
import { createTaskSurface } from './task-surface';
import { watchTextChanges } from './text-changes';

export function createTabFactory(
  pageContext: ReturnType<typeof createPageContext>,
  getPageRegistration: () => Pick<ReturnType<typeof registerPages>, 'applyCurrentLayout'>,
) {
  const {
    tabs,
    browsing,
    automation,
    window,
    options,
    owner,
    resetPopup,
    cancelPaint,
    publish,
    menuInput,
    inputShield,
    inputBlocked,
    ensureBlank,
    syncInput,
    pageToken,
    canAllowPopup,
    setPopupStatus,
    popupDocument,
    cancelMenu,
  } = pageContext;

  const create = (
    id: string,
    grantedScope?: BrowserPageScope,
    draft?: string,
    webMcpOrigin?: string,
  ): BrowserTab => {
    if (tabs.has(id)) throw Error('browser_page_already_exists');
    if (
      webMcpOrigin &&
      (!automation || !grantedScope || draft || new URL(webMcpOrigin).origin !== webMcpOrigin)
    )
      throw Error('browser_page_scope_denied');
    const view = new WebContentsView({
      webPreferences: {
        session: browsing,
        ...(webMcpOrigin ? { enableBlinkFeatures: 'WebMCP' } : {}),
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        devTools: false,
        safeDialogs: true,
        // A controlled page must emit real dialog events for the host-issued
        // dialogRef API. Chromium's disabled-dialog path silently dismisses them.
        disableDialogs: !automation,
        navigateOnDragDrop: false,
      },
    });
    view.setVisible(false);
    // A committed page can execute while its session is in the background,
    // before Renderer has ever presented it. Chromium otherwise starts at 0x0.
    view.setBounds({ x: 0, y: 0, width: 960, height: 540 });
    addNativeWindowView(window, view);
    const tab: BrowserTab = {
      view,
      scope: (() => {
        // A committed proposal already pins its exact owner. Renderer-created
        // tabs still require the ordinary current, ready selection projection.
        const selected = draft ? undefined : (grantedScope ?? options.selectedScope?.());
        return selected ? { storeId: selected.storeId, sessionId: selected.sessionId } : undefined;
      })(),
      ...(draft
        ? { draft: { key: draft, frame: owner.mainFrame, epoch: pageContext.rootEpoch } }
        : {}),
      generation: 0,
      documentNavigation: 0,
      documentGeneration: 0,
      sizeEpoch: 0,
      state: {
        id,
        url: '',
        title: nativeText('newTab'),
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
    };
    tabs.set(id, tab);
    const contents = view.webContents;
    const ownsContents = () =>
      tab.taskSurface?.owns() || electron.BrowserWindow.fromWebContents(contents) === window;
    const displayReady = () =>
      readyEpoch === documentEpoch && committedFrame === contents.mainFrame;
    const preview = createPageMedia(
      tab,
      () => !pageContext.disposed && tabs.get(id) === tab && !contents.isDestroyed(),
      () => publish(tab),
      displayReady,
    );
    tab.readTaskFrame = preview.read;
    contents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
      if (!mainFrame || inPlace) return;
      resetPopup(tab);
      if (
        tab.sourceIconVisit?.document !== tab.documentGeneration + 1 ||
        tab.sourceIconVisit.url !== url
      )
        delete tab.sourceIconVisit;
      cancelPaint(tab);
      delete tab.drawable;
      tab.documentNavigation++;
      tab.documentGeneration++;
      delete tab.stoppedDocument;
      tab.sizeEpoch++;
      tab.view.setVisible(false);
      automation?.present(id, false);
      tab.state = {
        ...tab.state,
        loading: true,
        siteIconPixels: undefined,
        error: undefined,
        failure: undefined,
        display: 'loading',
      };
      publish(tab);
    });
    contents.on('did-navigate-in-page', (_event, _url, mainFrame) => {
      if (!mainFrame) return;
      cancelPaint(tab);
      tab.documentNavigation++;
      tab.sizeEpoch++;
      publish(tab);
    });
    const dialogs = automation
      ? pageDialogs(contents, () => automation.state(id)?.phase)
      : undefined;
    contents.on('before-input-event', menuInput);
    tab.unprotect = inputShield.protect(contents, () => inputBlocked(id) || !!tab.paint);
    const documentReady = createBrowserDocumentReady();
    let documentEpoch = 0;
    let readyEpoch: number | undefined = 0;
    let documentUrl: string | undefined;
    let committedFrame: Electron.WebFrameMain | undefined;
    // Display readiness shares the actual document lifecycle, without acquiring
    // an Agent attachment, lease or observation.
    tab.waitForDisplayDocument = async (signal) => {
      const current = () =>
        !pageContext.disposed &&
        tabs.get(id) === tab &&
        !contents.isDestroyed() &&
        !window.isDestroyed() &&
        ownsContents();
      return (
        (await documentReady.wait(signal, current)) &&
        current() &&
        displayReady() &&
        /^https?:/.test(contents.getURL())
      );
    };
    tab.disposeDocument = () => {
      preview.dispose();
      documentReady.dispose();
    };
    contents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) {
        committedFrame = undefined;
        documentUrl = url;
        documentEpoch = documentReady.start();
        readyEpoch = undefined;
      }
    });
    contents.on('did-redirect-navigation', (_event, url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) {
        documentUrl = url;
        if (sourceIconOrigin(url) !== tab.sourceIconVisit?.origin) delete tab.sourceIconVisit;
      }
    });
    contents.on('did-navigate', (_event, url) => {
      documentUrl = url;
      committedFrame = contents.mainFrame;
      documentReady.commit(documentEpoch);
    });
    const displayDocumentReady = () => {
      if (committedFrame === contents.mainFrame) {
        readyEpoch = documentEpoch;
        documentReady.ready(documentEpoch);
        preview.changed();
        if (tab.state.display === 'stopped') tab.state = { ...tab.state, display: 'loading' };
        if (pageContext.active === id && tab.presentation)
          getPageRegistration().applyCurrentLayout(tab);
      }
    };
    contents.on('dom-ready', displayDocumentReady);
    const currentFailure = (
      code: number,
      url: string,
      mainFrame: boolean,
      processId?: number,
      routingId?: number,
    ) =>
      tabs.get(id) === tab &&
      mainFrame &&
      code !== -3 &&
      !(code === -2 && tab.stoppedDocument === tab.documentGeneration) &&
      url === documentUrl &&
      ((processId === undefined && routingId === undefined) ||
        (Number.isSafeInteger(processId) &&
          Number.isSafeInteger(routingId) &&
          contents.mainFrame.processId === processId &&
          contents.mainFrame.routingId === routingId));
    const failedDisplayDocument = (
      _event: unknown,
      code: number,
      description: string,
      url: string,
      mainFrame: boolean,
      processId?: number,
      routingId?: number,
    ) => {
      if (!currentFailure(code, url, mainFrame, processId, routingId)) return;
      documentReady.fail();
      cancelPaint(tab);
      tab.view.setVisible(false);
      automation?.present(id, false);
      tab.state = {
        ...tab.state,
        ...(httpUrl(url) ? { url } : {}),
        loading: false,
        display: 'failed',
        error: 'load_failed',
        failure: browserLoadFailure(code, description),
      };
      publish(tab);
    };
    contents.on('did-fail-load', failedDisplayDocument);
    contents.on('did-fail-provisional-load', failedDisplayDocument);
    contents.on('did-stop-loading', () => {
      if (contents.isLoadingMainFrame?.() !== false) return;
      documentReady.stopped();
      // Chromium may finish a stopped, committed document without another
      // dom-ready event. Read only its isolated readiness, never page effects.
      const epoch = documentEpoch,
        frame = committedFrame;
      if (!frame || readyEpoch === epoch || tab.state.error) return;
      void contents.executeJavaScriptInIsolatedWorld(1004, [{ code: 'document.readyState' }]).then(
        (state) => {
          if (
            !pageContext.disposed &&
            tabs.get(id) === tab &&
            !contents.isDestroyed() &&
            epoch === documentEpoch &&
            frame === committedFrame &&
            frame === contents.mainFrame &&
            !tab.state.error &&
            (state === 'interactive' || state === 'complete')
          )
            displayDocumentReady();
        },
        () => {}, // A retired execution context is not evidence of page failure.
      );
    });
    contents.on('render-process-gone', () => documentReady.fail());
    contents.on('destroyed', () => documentReady.dispose());
    if (automation && tab.scope) {
      const navigation = createBrowserNavigation();
      let pointerTimer: ReturnType<typeof setTimeout> | undefined;
      tab.disposeDocument = () => {
        clearTimeout(pointerTimer);
        preview.dispose();
        documentReady.dispose();
        navigation.dispose();
      };
      const decorationId = `kite-control-${randomUUID()}`;
      let decoration = { agent: false, visible: false, navigation: 0, cursor: null } as Parameters<
        typeof browserDecorationScript
      >[1];
      let painting = false,
        dirty = false;
      let attachment = 0,
        debuggerEpoch = 0,
        captureSequence = 0;
      let captureMeta: {
        value: {
          captureId: string;
          sha256: string;
          navigation: number;
          width: number;
          height: number;
          imageWidth: number;
          imageHeight: number;
        };
        metrics: { dpr: number; x: number; y: number };
        current(): boolean;
      } | null = null;
      const annotationStyle = createBrowserAnnotationStyle({
        insertCSS: (css, options) => contents.insertCSS(css, options),
        removeInsertedCSS: (key) =>
          contents.isDestroyed() ? Promise.resolve() : contents.removeInsertedCSS(key),
      });
      const clearStyle = () => {
        captureMeta = null;
        void annotationStyle.clear().catch(() => {
          if (tabs.get(id) === tab) automation.fail(id);
        });
      };
      const paint = () => {
        dirty = true;
        if (painting) return;
        painting = true;
        void (async () => {
          while (dirty && !contents.isDestroyed()) {
            dirty = false;
            const current = pointerTimer ? decoration : { ...decoration, cursor: null };
            if (current.cursor) preview.paintingPointer(true);
            await contents.executeJavaScriptInIsolatedWorld(1004, [
              { code: browserDecorationScript(decorationId, current) },
            ]);
            if (!current.cursor) preview.paintingPointer(false);
          }
        })()
          .catch(() => {})
          .finally(() => {
            painting = false;
            // An obsolete world can reject after a newer decoration was queued.
            // Drain that update once; a failure without new input never retries.
            if (dirty && !contents.isDestroyed()) paint();
          });
      };
      const bindDocument = () => {
        const binding = automation.state(id),
          attached = attachment,
          epoch = documentEpoch,
          frame = committedFrame,
          dialogSequence = dialogs?.sequence;
        return () => {
          const now = automation.state(id);
          return (
            !pageContext.disposed &&
            tabs.get(id) === tab &&
            tab.view.webContents === contents &&
            contents !== window.webContents &&
            !window.isDestroyed() &&
            !contents.isDestroyed() &&
            ownsContents() &&
            contents.debugger.isAttached() &&
            attached === attachment &&
            !!frame &&
            frame === committedFrame &&
            displayReady() &&
            epoch === documentEpoch &&
            !contents.isLoadingMainFrame() &&
            !tab.state.error &&
            !tab.popupWindow &&
            !!dialogs?.ready &&
            dialogSequence === dialogs.sequence &&
            binding?.phase === 'agent' &&
            now?.phase === 'agent' &&
            now.incarnation === binding.incarnation &&
            now.sessionId === binding.sessionId &&
            now.browserId === binding.browserId &&
            now.navigation === binding.navigation
          );
        };
      };
      const surface = createTaskSurface(
        tab,
        window,
        () => !pageContext.disposed && tabs.get(id) === tab,
        () => {
          captureMeta = null;
          publish(tab);
        },
        () => automation.fail(id),
        () => debuggerEpoch,
      );
      tab.taskSurface = surface;
      const management = createPageManagement(
        contents,
        window,
        electron.dialog,
        surface,
        () => {
          const bound = bindDocument(),
            selection = (options.grantScope ?? options.selectedScope)?.();
          return () =>
            bound() &&
            !!selection &&
            selection.generation !== undefined &&
            selection.viewSelection !== undefined &&
            pageContext.scopeCurrent(tab, {
              ...selection,
              generation: selection.generation,
              viewSelection: selection.viewSelection,
            });
        },
        webMcpOrigin,
      );
      const networkId = contents.id;
      contents.once('destroyed', () => pageContext.activity.forget(networkId));
      tab.unregister = automation.add({
        id,
        scope: tab.scope,
        alive: () => !contents.isDestroyed(),
        async attach() {
          if (!dialogs?.ready) throw Error('browser_page_dialog_guard_unavailable');
          ++attachment;
          ++debuggerEpoch;
          captureMeta = null;
          if (automation.state(id)?.phase !== 'acquiring')
            throw Error('browser_page_control_denied');
          await ensureBlank(tab);
          if (automation.state(id)?.phase !== 'acquiring')
            throw Error('browser_page_control_denied');
          await inputShield.prepare();
          syncInput();
          if (!inputShield.available() || automation.state(id)?.phase !== 'acquiring')
            throw Error('browser_input_shield_unavailable');
          if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
          pageContext.activity.start(networkId);
        },
        idle: () => !contents.isLoading() && pageContext.activity.idle(networkId),
        closeOwnedTab(origin, current, beforeClose, signal) {
          const bound = bindDocument(),
            token = pageToken(tab),
            selected = (options.grantScope ?? options.selectedScope)?.();
          const previous = pageContext.rendererState(tab);
          return closeTaskTab(
            contents,
            window,
            electron.dialog,
            origin,
            () =>
              !!selected &&
              bound() &&
              current() &&
              token === pageToken(tab) &&
              selected.generation !== undefined &&
              selected.viewSelection !== undefined &&
              pageContext.scopeCurrent(tab, {
                ...selected,
                generation: selected.generation,
                viewSelection: selected.viewSelection,
              }),
            beforeClose,
            () => {
              if (tabs.get(id) !== tab) return;
              pageContext.close(id, true);
              if (!owner.isDestroyed())
                owner.send(nativeBrowserEventChannel, { ...previous, retired: true });
            },
            signal,
          );
        },
        webMcp: management.webMcp,
        manage: management.manage,
        resetManaged: management.reset,
        dismissOnRevoke: dialogs?.dismissOnRevoke,
        printPdf(beforePrint) {
          return printBrowserPage(contents, bindDocument(), beforePrint);
        },
        pageImage(options, current) {
          const bound = bindDocument();
          return captureBrowserPageImage(
            contents,
            electron.nativeImage,
            options,
            () => current() && bound(),
          );
        },
        transfer(input, current, dispatched) {
          const bound = bindDocument();
          return transferBrowserFile(
            contents,
            window,
            input,
            () => current() && bound(),
            dispatched,
            electron.dialog,
          );
        },
        async detach() {
          // Retire every Agent read synchronously. Only cleanup may still use
          // the original debugger connection to thaw the exact old document.
          ++attachment;
          pageContext.activity.forget(networkId);
          management.reset();
          dialogs?.cancel();
          navigation.cancel();
          documentReady.check();
          captureMeta = null;
          try {
            try {
              await management.settle();
            } finally {
              await annotationStyle.clear();
            }
          } finally {
            ++debuggerEpoch;
            captureMeta = null;
            if (!contents.isDestroyed() && contents.debugger.isAttached())
              contents.debugger.detach();
          }
          if (contents.isDestroyed()) return true;
          return !contents.debugger.isAttached();
        },
        async waitForDocument(signal) {
          const binding = automation.state(id),
            attached = attachment;
          const current = () => {
            const now = automation.state(id);
            return (
              !pageContext.disposed &&
              tabs.get(id) === tab &&
              !contents.isDestroyed() &&
              !window.isDestroyed() &&
              ownsContents() &&
              contents.debugger.isAttached() &&
              attached === attachment &&
              binding?.phase === 'agent' &&
              now?.phase === 'agent' &&
              now.incarnation === binding.incarnation &&
              now.browserId === binding.browserId &&
              now.sessionId === binding.sessionId &&
              now.navigation === binding.navigation
            );
          };
          return (await documentReady.wait(signal, current)) && current();
        },
        async navigate(url, signal, beforeDispatch) {
          const binding = automation.state(id),
            attached = attachment;
          const current = () => {
            const now = automation.state(id);
            return (
              !pageContext.disposed &&
              tabs.get(id) === tab &&
              tab.view.webContents === contents &&
              contents !== window.webContents &&
              !contents.isDestroyed() &&
              !window.isDestroyed() &&
              ownsContents() &&
              contents.debugger.isAttached() &&
              attachment === attached &&
              binding?.phase === 'agent' &&
              now?.phase === 'agent' &&
              now.sessionId === binding.sessionId &&
              now.incarnation === binding.incarnation &&
              now.browserId === binding.browserId
            );
          };
          await navigation.run({
            url: new URL(url).href,
            epoch: documentEpoch,
            ready: readyEpoch === documentEpoch,
            signal,
            current,
            actualUrl: () => contents.getURL(),
            async confirmMainFrame(frameId) {
              const epoch = documentEpoch;
              const tree = (await contents.debugger.sendCommand('Page.getFrameTree')) as {
                frameTree?: { frame?: { id?: string } };
              };
              return (
                current() &&
                !signal?.aborted &&
                epoch === documentEpoch &&
                tree?.frameTree?.frame?.id === frameId
              );
            },
            dispatch: () => {
              if (!current()) throw Error('browser_page_navigation_stale');
              signal?.throwIfAborted();
              beforeDispatch();
              return contents.debugger.sendCommand('Page.navigate', { url });
            },
          });
          const expectedNavigation = automation.state(id)?.navigation;
          const completed = () =>
            !signal?.aborted &&
            current() &&
            automation.state(id)?.navigation === expectedNavigation;
          if (!completed() || expectedNavigation === undefined)
            throw Error('browser_page_navigation_stale');
          return { navigation: expectedNavigation, current: completed };
        },
        async send(method, params) {
          const waking = surface.wake();
          if (waking) {
            const current = bindDocument();
            await waking;
            if (!current()) throw Error('browser_page_read_stale');
          }
          if (method === 'Page.handleJavaScriptDialog') {
            const binding = automation.state(id),
              attached = attachment,
              dialogSequence = dialogs?.sequence;
            const current = () => {
              const now = automation.state(id);
              return (
                !pageContext.disposed &&
                tabs.get(id) === tab &&
                !contents.isDestroyed() &&
                !window.isDestroyed() &&
                ownsContents() &&
                contents.debugger.isAttached() &&
                attached === attachment &&
                dialogSequence === dialogs?.sequence &&
                binding?.phase === 'agent' &&
                now?.phase === 'agent' &&
                now.sessionId === binding.sessionId &&
                now.incarnation === binding.incarnation &&
                now.browserId === binding.browserId &&
                now.navigation === binding.navigation
              );
            };
            if (!current()) throw Error('browser_page_dialog_stale');
            const result = await contents.debugger.sendCommand(method, params);
            if (!current()) throw Error('browser_page_dialog_cleanup_unknown');
            dialogs?.closed();
            return result;
          }
          if (method === 'Runtime.evaluate' || method === 'Runtime.callFunctionOn') {
            const binding = automation.state(id),
              attached = attachment;
            const current = () => {
              const now = automation.state(id);
              return (
                !pageContext.disposed &&
                tabs.get(id) === tab &&
                tab.view.webContents === contents &&
                contents !== window.webContents &&
                !contents.isDestroyed() &&
                !window.isDestroyed() &&
                ownsContents() &&
                contents.debugger.isAttached() &&
                attached === attachment &&
                !!binding &&
                ['acquiring', 'agent'].includes(binding.phase) &&
                now?.phase === binding.phase &&
                now.sessionId === binding.sessionId &&
                now.incarnation === binding.incarnation &&
                now.browserId === binding.browserId &&
                now.navigation === binding.navigation
              );
            };
            if (!current()) throw new BrowserPagePreflightError(id, method, 'stale');
            try {
              await annotationStyle.ensure(binding!.navigation);
            } catch (cause) {
              throw new BrowserPagePreflightError(
                id,
                method,
                current() ? 'failed' : 'stale',
                cause,
              );
            }
            if (!current()) throw new BrowserPagePreflightError(id, method, 'stale');
          }
          if (method === 'Page.captureScreenshot') {
            const binding = automation.state(id),
              attached = attachment,
              sizeEpoch = tab.sizeEpoch,
              sequence = ++captureSequence;
            captureMeta = null;
            const current = () => {
              const now = automation.state(id);
              return (
                !pageContext.disposed &&
                tabs.get(id) === tab &&
                tab.view.webContents === contents &&
                !window.isDestroyed() &&
                ownsContents() &&
                !contents.isDestroyed() &&
                contents.debugger.isAttached() &&
                sequence === captureSequence &&
                sizeEpoch === tab.sizeEpoch &&
                attached === attachment &&
                !!binding &&
                ['acquiring', 'agent'].includes(binding.phase) &&
                now?.phase === binding.phase &&
                now.incarnation === binding.incarnation &&
                now.browserId === binding.browserId &&
                now.navigation === binding.navigation
              );
            };
            const assertCurrent = () => {
              if (!current()) throw Error('browser_page_read_stale');
            };
            assertCurrent();
            const metrics = await contents.executeJavaScript(
              '({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,x:scrollX,y:scrollY})',
            );
            assertCurrent();
            if (
              !metrics ||
              ![metrics.width, metrics.height, metrics.dpr, metrics.x, metrics.y].every(
                Number.isFinite,
              ) ||
              metrics.width <= 0 ||
              metrics.height <= 0 ||
              metrics.dpr <= 0
            )
              throw Error('browser_capture_metrics_invalid');
            const format = params.format ?? 'png';
            if (format !== 'png' && format !== 'jpeg')
              throw Error('browser_capture_format_invalid');
            const scale = Math.min(1, 1920 / metrics.width, 1080 / metrics.height);
            // CDP clip scaling temporarily resizes Chromium's visible widget, even
            // with captureBeyondViewport=false. Capture the untouched surface and
            // bound its pixels after capture so the user never sees that resize.
            const { clip: _clip, quality: _quality, ...captureParams } = params;
            const capture = () =>
              contents.debugger.sendCommand(method, {
                ...captureParams,
                // Resize lossless pixels, then encode the requested format once.
                format: 'png',
                fromSurface: true,
                captureBeyondViewport: false,
              });
            const captured =
              format === 'png'
                ? await withCapturePrivacy(contents, decorationId, current, capture)
                : await capture();
            assertCurrent();
            const image = electron.nativeImage.createFromBuffer(
              Buffer.from(captured.data, 'base64'),
            );
            if (image.isEmpty()) throw Error('browser_capture_image_invalid');
            const target = {
              width: Math.max(1, Math.round(metrics.width * scale)),
              height: Math.max(1, Math.round(metrics.height * scale)),
            };
            const size = image.getSize();
            // Layout can reach the renderer between reading metrics and copying
            // its surface. Reject that old coordinate basis instead of stretching
            // a new viewport into it; tolerate only physical-pixel rounding.
            if (
              Math.abs(size.width - Math.round(metrics.width * metrics.dpr)) > 1 ||
              Math.abs(size.height - Math.round(metrics.height * metrics.dpr)) > 1
            )
              throw Error('browser_page_read_stale');
            const bounded =
              size.width === target.width && size.height === target.height
                ? image
                : image.resize(target);
            const bytes =
              format === 'jpeg'
                ? bounded.toJPEG(
                    typeof params.quality === 'number' &&
                      params.quality >= 0 &&
                      params.quality <= 100
                      ? params.quality
                      : 80,
                  )
                : bounded.toPNG();
            if (bytes.length > 4 * 1024 * 1024) throw Error('browser_capture_limit');
            assertCurrent();
            captureMeta = {
              value: {
                captureId: randomUUID(),
                sha256: createHash('sha256').update(bytes).digest('hex'),
                navigation: binding!.navigation,
                width: metrics.width,
                height: metrics.height,
                imageWidth: target.width,
                imageHeight: target.height,
              },
              metrics: { dpr: metrics.dpr, x: metrics.x, y: metrics.y },
              current,
            };
            return { ...captured, data: bytes.toString('base64') };
          }
          return contents.debugger.sendCommand(method, params);
        },
        async typingCursor() {
          return contents.executeJavaScriptInIsolatedWorld(1004, [
            { code: browserTypingCursorScript },
          ]);
        },
        captureMeta() {
          return {
            metadata: captureMeta?.current() ? captureMeta.value : null,
            navigation: automation.state(id)?.navigation,
          };
        },
        async validateCapture(captureId, continuingSwipe = false) {
          const proof = captureMeta;
          if (!proof || proof.value.captureId !== captureId || !proof.current()) return false;
          const metrics = await contents.executeJavaScript(
            '({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,x:scrollX,y:scrollY})',
          );
          return (
            captureMeta === proof &&
            proof.current() &&
            !!metrics &&
            metrics.width === proof.value.width &&
            metrics.height === proof.value.height &&
            metrics.dpr === proof.metrics.dpr &&
            // The active touch retains its original target as the page scrolls.
            // Only the private continuation of that swipe may advance the offset.
            Number.isFinite(metrics.x) &&
            Number.isFinite(metrics.y) &&
            (continuingSwipe || (metrics.x === proof.metrics.x && metrics.y === proof.metrics.y))
          );
        },
        watchText: (changed) => watchTextChanges(contents, changed),
        onEvent(listener) {
          const event = (_e: unknown, method: string, params: unknown, sessionId?: string) => {
            if (method.startsWith('WebMCP.')) return;
            if (!sessionId && method === 'Page.javascriptDialogClosed')
              dialogs?.closed((params as { result?: unknown } | undefined)?.result);
            listener(method, params, sessionId);
          };
          // Getting the debugger from an already destroyed WebContents throws.
          // The original emitter remains the only owner of this listener.
          const emitter = contents.debugger;
          emitter.on('message', event);
          return () => emitter.off('message', event);
        },
        decorate(value) {
          // Only show a gesture that actually happened on this visible surface.
          // Reopening a tab must not replay the last click from the background.
          if (!value.visible || !value.agent || value.cursor !== decoration.cursor) {
            clearTimeout(pointerTimer);
            pointerTimer = undefined;
            if (value.visible && value.agent && value.cursor && value.cursor !== decoration.cursor)
              pointerTimer = setTimeout(() => {
                pointerTimer = undefined;
                paint();
              }, 1450);
          }
          decoration = value;
          paint();
        },
        changed() {
          if (contents.isDestroyed()) return;
          documentReady.check();
          navigation.check();
          publish(tab);
          preview.changed(decoration);
        },
        async capture() {
          const image = await contents.capturePage();
          const size = image.getSize();
          const scale = Math.min(1, 1920 / size.width, 1080 / size.height);
          const bounded =
            scale < 1
              ? image.resize({
                  width: Math.round(size.width * scale),
                  height: Math.round(size.height * scale),
                })
              : image;
          const bytes = bounded.toJPEG(35);
          if (bytes.length > 96 * 1024) throw Error('browser_capture_limit');
          const dimensions = bounded.getSize();
          return {
            frame: {
              mimeType: 'image/jpeg',
              data: bytes.toString('base64'),
              width: dimensions.width,
              height: dimensions.height,
            },
            annotations: [],
            url: contents.getURL(),
            title: contents.getTitle(),
          };
        },
      });
      contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (tabs.get(id) === tab && mainFrame && !inPlace) {
          automation.navigate(id);
          navigation.start(documentEpoch);
          clearStyle();
        }
      });
      contents.on('did-navigate', () => {
        automation.documentCommitted(id);
        navigation.commit(documentEpoch);
      });
      contents.on('dom-ready', () => {
        if (committedFrame === contents.mainFrame) {
          navigation.ready(documentEpoch);
        }
      });
      const failedDocument = (
        _event: unknown,
        code: number,
        _description: string,
        url: string,
        mainFrame: boolean,
        processId?: number,
        routingId?: number,
      ) => {
        // An aborted old loader can arrive after a new start, even at the same URL.
        // An actual stop before DOM-ready is handled by did-stop-loading below.
        if (currentFailure(code, url, mainFrame, processId, routingId)) {
          navigation.stopped(documentEpoch);
        }
      };
      contents.on('did-fail-load', failedDocument);
      contents.on('did-fail-provisional-load', failedDocument);
      contents.on('did-stop-loading', () => {
        if (contents.isLoadingMainFrame?.() === false) {
          navigation.stopped(documentEpoch);
        }
      });
      contents.on('render-process-gone', () => {
        navigation.cancel();
      });
      contents.on('destroyed', () => {
        navigation.dispose();
      });
      contents.debugger.on?.('detach', () => {
        dialogs?.cancel();
        ++attachment;
        ++debuggerEpoch;
        documentReady.check();
        navigation.cancel();
      });
      contents.on('did-navigate-in-page', (_event, _url, mainFrame) => {
        if (tabs.get(id) !== tab || !mainFrame) return;
        automation.navigate(id);
        navigation.inPage(documentEpoch);
        // This is still the same document. Its user stylesheet remains valid;
        // clearing it here would cancel a pending insertion before a CDP call.
      });
      contents.on('did-finish-load', () => {
        paint();
      });
      contents.on('destroyed', () => {
        if (tabs.get(id) === tab) automation.fail(id);
      });
    }
    contents.setWindowOpenHandler(({ url, disposition, frameName, features, postBody }) => {
      const blank = url === 'about:blank';
      if ((!blank && !httpUrl(url)) || tab.popupWindow) return { action: 'deny' };
      const token = pageToken(tab);
      const allowance = tab.popupAllowance;
      if (
        allowance?.token === token &&
        canAllowPopup(tab) &&
        (!allowance.target || (!blank && allowance.target === popupTarget(url)))
      ) {
        delete tab.popupAllowance;
        setPopupStatus(tab, 'open');
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: window,
            show: false,
            x: undefined,
            y: undefined,
            width: 560,
            height: 700,
            frame: true,
            fullscreenable: false,
            title: nativeText('webAuthorization'),
            webPreferences: {
              session: browsing,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              nodeIntegrationInSubFrames: false,
              webSecurity: true,
              webviewTag: false,
              devTools: false,
              disableDialogs: true,
              disableHtmlFullscreenWindowResize: true,
              navigateOnDragDrop: false,
            },
          },
          createWindow(windowOptions) {
            const popup = new electron.BrowserWindow(windowOptions);
            tab.popupWindow = popup;
            const guest = popup.webContents;
            guest.setWindowOpenHandler(() => ({ action: 'deny' }));
            guest.on('will-attach-webview', (event) => event.preventDefault());
            guest.on('will-frame-navigate', (event) => {
              if (
                httpUrl(event.url) ||
                event.url === 'about:blank' ||
                (!event.isMainFrame && /^(?:data:|blob:)/i.test(event.url))
              )
                return;
              event.preventDefault();
            });
            guest.on('will-redirect', (event, destination) => {
              if (!httpUrl(destination)) event.preventDefault();
            });
            popup.on('page-title-updated', (event) => event.preventDefault());
            guest.on('did-navigate', (_event, destination) => {
              // Provisional redirects can leave the previous document visible.
              // Only a committed origin may label the visible authorization page.
              popup.setTitle(
                httpUrl(destination)
                  ? `${nativeText('webAuthorization')} · ${new URL(destination).origin}`
                  : nativeText('webAuthorization'),
              );
            });
            guest.on('render-process-gone', () => popup.destroy());
            popup.on('closed', () => {
              if (tab.popupWindow !== popup) return;
              delete tab.popupWindow;
              setPopupStatus(tab, undefined);
              publish(tab);
            });
            popup.show();
            publish(tab);
            return guest;
          },
        };
      }
      // Chromium reports plain window.open() and target=_blank links alike.
      // Preserve the opener and offer the original HTTP GET as an explicit choice.
      const retryOnly =
        blank ||
        !!postBody ||
        disposition === 'new-window' ||
        (frameName !== '' && !/^_(?:blank|self|parent|top|unfencedtop)$/i.test(frameName)) ||
        /(?:^|[\s,])(?:popup|width|height)(?:[\s=,]|$)/i.test(features);
      // A hidden tab can retain a request for its exact document, without
      // retaining permission to open it. The menu still requires presentation.
      if (
        !pageContext.disposed &&
        tabs.get(id) === tab &&
        (tab.scope || tab.draft) &&
        !tab.state.error
      ) {
        const target = retryOnly ? undefined : url;
        const document = popupDocument(tab);
        if (tab.pendingPopup?.document === document && tab.pendingPopup.url === target)
          return { action: 'deny' };
        cancelMenu(id);
        resetPopup(tab);
        tab.pendingPopup = { document, url: target };
        setPopupStatus(tab, retryOnly ? 'blocked' : 'choice');
        publish(tab);
      }
      return { action: 'deny' };
    });
    contents.on('destroyed', () => resetPopup(tab));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-frame-navigate', (event) => {
      if (
        event.isMainFrame &&
        httpUrl(event.url) &&
        automation &&
        !automation.allowsNavigation(id, event.url)
      ) {
        event.preventDefault();
        automation.navigationBlocked(id);
        return;
      }
      if (
        httpUrl(event.url) ||
        (tab.bootstrapping === true && event.isMainFrame && event.url === 'about:blank') ||
        (!event.isMainFrame && /^(?:about:blank$|data:|blob:)/i.test(event.url))
      )
        return;
      event.preventDefault();
      if (event.isMainFrame) {
        tab.state = { ...tab.state, error: 'unsupported_navigation', failure: undefined };
        publish(tab);
      }
    });
    contents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
      if (httpUrl(url)) {
        if (mainFrame !== false && automation && !automation.allowsNavigation(id, url)) {
          event.preventDefault();
          automation.navigationBlocked(id);
        }
        return;
      }
      event.preventDefault();
      tab.state = {
        ...tab.state,
        loading: false,
        error: 'unsupported_navigation',
        failure: undefined,
      };
      publish(tab);
    });
    contents.on('did-start-loading', () => {
      // Only a new main navigation or explicit reload clears its old failure.
      tab.state = { ...tab.state, loading: true };
      publish(tab);
    });
    contents.on('did-stop-loading', () => {
      tab.state = { ...tab.state, loading: false };
      publish(tab);
    });
    const location = () => {
      const url = contents.getURL();
      if (httpUrl(url))
        tab.state = {
          ...tab.state,
          url: url.slice(0, 8192),
          title: tab.state.url ? tab.state.title : new URL(url).hostname,
        };
      publish(tab);
    };
    contents.on('did-navigate', location);
    contents.on('did-navigate-in-page', location);
    const observeIcon = () => {
      const visit = tab.sourceIconVisit;
      if (!visit || visit.busy || visit.attempts >= 3) return;
      const cache = visit.cache.deref();
      const current = () => {
        const selected = options.selectedScope?.();
        return (
          !!selected &&
          tabs.get(id) === tab &&
          tab.sourceIconVisit === visit &&
          tab.documentGeneration === visit.document &&
          !contents.isDestroyed() &&
          contents.mainFrame === committedFrame &&
          sourceIconOrigin(contents.getURL()) === visit.origin &&
          options.visitedSiteIcons?.() === cache &&
          tab.scope?.storeId === selected.storeId &&
          tab.scope.sessionId === selected.sessionId &&
          selected.storeId === visit.selection.storeId &&
          selected.sessionId === visit.selection.sessionId &&
          selected.generation === visit.selection.generation &&
          selected.viewSelection === visit.selection.viewSelection &&
          (automation?.state(id)?.phase ?? 'human') === 'human'
        );
      };
      if (!cache || !current()) return;
      visit.attempts++;
      visit.busy = true;
      void contents
        .executeJavaScriptInIsolatedWorld(1004, [{ code: readVisitedIcon }])
        .then((pixels) => {
          if (!isSiteIconPixels(pixels) || !current()) return;
          cache.record(visit.selection, visit.origin, pixels);
          delete tab.sourceIconVisit;
        })
        .catch(() => {})
        .finally(() => {
          visit.busy = false;
        });
    };
    contents.on('did-finish-load', observeIcon);
    contents.on('page-favicon-updated', observeIcon);
    contents.on('page-title-updated', (_event, title) => {
      tab.state = {
        ...tab.state,
        title:
          title.slice(0, 128) ||
          (tab.state.url ? new URL(tab.state.url).hostname : nativeText('newTab')),
      };
      publish(tab);
    });
    contents.on('render-process-gone', () => {
      if (tabs.get(id) !== tab) return;
      resetPopup(tab);
      cancelPaint(tab);
      delete tab.drawable;
      tab.view.setVisible(false);
      tab.state = { ...tab.state, loading: false, error: 'process_gone', failure: undefined };
      automation?.fail(id);
      publish(tab);
    });
    return tab;
  };
  return { create };
}
