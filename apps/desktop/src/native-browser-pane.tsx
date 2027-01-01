import { type SessionBrowserPageProps, Spinner } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  NativeBrowserBounds,
  NativeBrowserLayout,
  NativeBrowserRequest,
  NativeBrowserRestoreScope,
  NativeBrowserState,
} from './native-browser-bridge';
import { browserInputBlocked } from './native-browser-bridge';
import { rememberNativeBrowserState } from './native-browser-display-state';
import { NativeBrowserError } from './native-browser-error';
import { useNativeBrowserPopup } from './native-browser-menu';
import { NativeBrowserToolbar } from './native-browser-toolbar';
import './native-browser-new-tab.css';
import type {
  NativeBrowserToolbarAction,
  NativeBrowserToolbarPresentation,
} from './native-browser-toolbar-types';
import { clippedViewport, measuredLayout, visibleElement } from './native-content-measurement';
import { observeNativeContent } from './native-content-observer';

const presentationRevisionKey = Symbol.for('kite.native.browser.presentationRevision');
// Sibling layout effects run in tree order. Retire a deselected page at the
// end of this commit, so the newly selected page can replace it in Main first.
// A successful positive commit already withdraws every other Main binding.
const pendingWithdrawals = new WeakMap<Document, Set<() => void>>();
const committedLayout = new WeakMap<Document, { host: object; id: string; token?: string }>();
function nextPresentationRevision(draft?: string) {
  // Fast Refresh can reevaluate this module while Main still owns the same
  // Root document and Caller generation. Keep ordering with that document;
  // a real document replacement obtains a new Caller generation in Main.
  const previous: unknown = Reflect.get(document, presentationRevisionKey) ?? 0;
  if (!Number.isSafeInteger(previous) || Number(previous) < 0)
    throw Error('browser_presentation_unavailable');
  let floor = Number(previous);
  const savedKey = draft && `kite.browserDraftRevision:${draft}`;
  if (savedKey) {
    try {
      const saved = window.sessionStorage.getItem(savedKey);
      if (saved !== null) {
        const revision = Number(saved);
        if (!Number.isSafeInteger(revision) || revision < 0 || String(revision) !== saved)
          throw Error('browser_presentation_unavailable');
        floor = Math.max(floor, revision);
      }
    } catch {
      throw Error('browser_presentation_unavailable');
    }
  }
  const next = floor + 1;
  if (!Number.isSafeInteger(next)) throw Error('browser_presentation_unavailable');
  if (savedKey) {
    try {
      window.sessionStorage.setItem(savedKey, String(next));
    } catch {
      throw Error('browser_presentation_unavailable');
    }
  }
  Object.defineProperty(document, presentationRevisionKey, { value: next, configurable: true });
  return next;
}

const errors = {
  get unsupported_navigation() {
    return displayText('activity', 'unsupportedAddressUseHttpOrHttps');
  },
  get download_unsupported() {
    return displayText('activity', 'basicBrowserDoesNotSupportDownloads');
  },
  get process_gone() {
    return displayText('activity', 'pageStoppedReloadAndRetry');
  },
};
function requestError(cause: unknown): string | undefined {
  const code = cause instanceof Error ? cause.message : '';
  if (code === 'unsupported_browser_protocol') return errors.unsupported_navigation;
  if (code === 'invalid_browser_address')
    return displayText('activity', 'enterAValidUrlOrSearchTerm');
  if (code === 'browser_page_control_required')
    return displayText('activity', 'navigationDisabledUntilControlIsVerified');
  if (code === 'browser_page_scope_denied') return;
  if (code === 'browser_page_grant_denied' || code === 'browser_session_page_already_bound')
    return displayText('activity', 'anotherPageIsTakingOrRetainingControl');
  if (code === 'browser_presentation_unavailable')
    return displayText('activity', 'pageDisplayUnconfirmedCheckThePageStop');
  return displayText('activity', 'browserUnavailableQuitAndRestartTheApp');
}

function hasPageSurface(state: NativeBrowserState): boolean {
  // A selected background tab can still be awaiting its first document.
  return !!state.url || (state.loading && !!state.control?.browserId);
}

export function NativeBrowserPane({
  id,
  visible,
  newTabTools,
  onTitleChange,
  initialHint,
  scope,
  draft,
}: SessionBrowserPageProps & {
  scope?: NativeBrowserRestoreScope;
  draft?: string;
  initialHint?: NativeBrowserState;
}) {
  const uiText = useTranslation('activity');
  const settingsText = useTranslation('settings');

  const host = typeof window === 'undefined' ? undefined : window.kiteNative;
  const scopeKey = JSON.stringify(scope);
  const ownerKey = JSON.stringify([id, scope, draft]);
  const presentationScope = useMemo(
    () => (scopeKey ? (JSON.parse(scopeKey) as NativeBrowserRestoreScope) : undefined),
    [scopeKey],
  );
  const identity = useRef({ key: ownerKey, host, token: {} });
  if (identity.current.key !== ownerKey || identity.current.host !== host)
    identity.current = { key: ownerKey, host, token: {} };
  const owner = identity.current.token;
  const [savedState, setState] = useState<{ owner: object; value: NativeBrowserState | null }>();
  // A state read can return no page while this tab is hidden. The matching
  // restore inventory still owns its placement until a newer state arrives.
  const observed = savedState?.owner === owner ? savedState.value : undefined;
  const reported = observed ?? (initialHint?.id === id ? initialHint : observed);
  const state: NativeBrowserState = reported ?? {
    id,
    url: '',
    title: uiText('newTab'),
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
  const [address, setAddress] = useState(state.url);
  const [addressHistory, setAddressHistory] = useState<readonly string[]>([]);
  const historyRead = useRef(0);
  const [addressIssue, setAddressIssue] = useState<string>();
  const addressRevision = useRef(0);
  const [issue, setIssue] = useState<string>();
  const [presentationIssue, setPresentationIssue] = useState<string>();
  const [menuIssue, setMenuIssue] = useState<string>();
  const mounted = useRef(false);
  const focused = useRef(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLElement>(null);
  const placement = useRef<{ owner: object; commit(key: string): void } | undefined>(undefined);
  const current = useRef({ owner, visible, state });
  current.current = { owner, visible, state };
  const stateSequence = useRef(0);
  const apply = useCallback(
    (next: NativeBrowserState | null) => {
      if (next?.retired) return;
      if (!mounted.current || identity.current.token !== owner || (next && next.id !== id)) return;
      stateSequence.current++;
      if (next) {
        current.current = { ...current.current, state: next };
        rememberNativeBrowserState(next, presentationScope, draft);
      }
      setState({ owner, value: next });
    },
    [id, owner, presentationScope, draft],
  );
  const previousOwner = useRef(owner);
  useLayoutEffect(() => {
    if (identity.current.token !== owner) return;
    mounted.current = true;
    // Fast Refresh reexecutes effects even for unchanged dependencies. The
    // retained owner keeps its address edit until the target or host changes.
    if (previousOwner.current !== owner) {
      previousOwner.current = owner;
      focused.current = false;
      const active = document.activeElement;
      if (active instanceof HTMLElement && toolbar.current?.contains(active)) active.blur();
      setAddress(current.current.state.url);
      setAddressIssue(undefined);
      setIssue(undefined);
      setPresentationIssue(undefined);
      setMenuIssue(undefined);
    }
    return () => {
      mounted.current = false;
    };
  }, [owner]);
  useEffect(() => {
    mounted.current = true;
    const unwatch = host?.watchBrowser?.(apply);
    const sequence = stateSequence.current;
    void host
      ?.browserRequest?.({ action: 'state', id, ...(draft ? { draft } : {}) })
      .then((next) => {
        if (stateSequence.current === sequence) apply(next);
      })
      .catch(() => {});
    return () => {
      unwatch?.();
    };
  }, [id, host, draft, apply]);
  const { control, title, siteIconPixels, pageToken, url } = state;
  const sequence = control?.task?.sequence;
  const readFrame = useMemo(() => {
    if (state.error || !host?.browserTaskFrame || !presentationScope || !pageToken || !sequence)
      return;
    const request = { id, pageToken, sequence, scope: presentationScope };
    return () => host.browserTaskFrame!(request);
  }, [host, presentationScope, id, pageToken, sequence, state.error]);
  useLayoutEffect(() => {
    if (reported === undefined) return;
    const task = control?.task;
    onTitleChange(url && title ? title : uiText('newTab'), {
      controlled: control?.phase === 'acquiring' || control?.phase === 'agent',
      siteIconPixels,
      task:
        task &&
        presentationScope &&
        control.sessionId === presentationScope.sessionId &&
        /^https?:\/\//i.test(url)
          ? {
              turnId: JSON.stringify([
                'native-run',
                presentationScope.storeId,
                presentationScope.sessionId,
                task.runId,
              ]),
              sequence: task.sequence,
              waitingForText: control.waitingForText,
              pageIdentity: control.incarnation,
              pageToken,
              // A paused lease can still resume. Only a confirmed release ends it.
              control:
                control.phase === 'unknown'
                  ? 'unknown'
                  : control.phase === 'armed' || (control.phase === 'human' && !control.browserId)
                    ? 'released'
                    : control.phase === 'human'
                      ? 'paused'
                      : 'active',
              readFrame,
            }
          : undefined,
    });
  }, [
    uiText,
    reported,
    title,
    control,
    siteIconPixels,
    pageToken,
    url,
    readFrame,
    onTitleChange,
    presentationScope,
  ]);
  useEffect(() => {
    if (!focused.current && !addressIssue) setAddress(state.url);
  }, [state.url, addressIssue]);
  useLayoutEffect(() => {
    if (visible) return;
    focused.current = false;
    const active = document.activeElement;
    if (active instanceof HTMLElement && toolbar.current?.contains(active)) active.blur();
  }, [visible]);

  const external = hasPageSurface(state);
  useLayoutEffect(() => {
    const node = viewport.current;
    // A local start tab has no WebContentsView to position. Don't subscribe to
    // the whole Root layout until this tab actually owns a page surface.
    if (!external || !host?.browserRequest || !node || (!presentationScope && !draft)) return;
    const originalDocument = node.ownerDocument;
    let stopped = false;
    let last = '';
    let hidden = false;
    let initialPlacement = true;
    let dockArrangement: string | undefined;
    let pageToken = current.current.state.pageToken;
    let pendingHide: (() => void) | undefined;
    let inFlight: object | undefined;
    let dirty = false;
    let frame: number | undefined;
    const owned = () =>
      !stopped &&
      mounted.current &&
      identity.current.token === owner &&
      viewport.current === node &&
      node.isConnected &&
      node.ownerDocument === originalDocument;
    const input = (bounds: NativeBrowserBounds | null, layout?: NativeBrowserLayout) => ({
      action: 'present' as const,
      id,
      bounds,
      presentationRevision: nextPresentationRevision(draft),
      ...(pageToken ? { pageToken } : {}),
      ...(layout ? { layout } : {}),
      ...(presentationScope ? { scope: presentationScope } : {}),
      ...(draft ? { draft } : {}),
    });
    const hide = (defer = false) => {
      delete node.dataset.nativeBrowserFrame;
      // A withdrawal bypasses the positive calibration queue. Its newer
      // revision retires every earlier asynchronous positive request in Main.
      if (pendingHide) {
        if (!defer) pendingHide();
        return;
      }
      if (hidden) return;
      hidden = true;
      initialPlacement = true;
      inFlight = undefined;
      last = '';
      dirty = false;
      const committed = committedLayout.get(originalDocument);
      if (defer && committed?.host === host && committed.id !== id) return;
      const request = input(null);
      const pending = pendingWithdrawals.get(originalDocument) ?? new Set<() => void>();
      pendingWithdrawals.set(originalDocument, pending);
      const send = () => {
        if (pendingHide !== send) return;
        pendingHide = undefined;
        if (!pending.delete(cancel)) return;
        try {
          if (host.presentBrowserLayout) host.presentBrowserLayout(request);
          else void host.browserRequest!(request).catch(() => {});
          if (
            committedLayout.get(originalDocument) === committed &&
            committed?.id === id &&
            committed.token === request.pageToken
          )
            committedLayout.delete(originalDocument);
        } catch {}
      };
      const cancel = () => {
        pending.delete(cancel);
        if (pendingHide === send) pendingHide = undefined;
      };
      pendingHide = send;
      pending.add(cancel);
      if (defer) queueMicrotask(send);
      else send();
    };
    const measure = () => {
      if (
        !owned() ||
        !current.current.visible ||
        !hasPageSurface(current.current.state) ||
        !pageToken ||
        current.current.state.error ||
        current.current.state.display === 'failed' ||
        !visibleElement(node)
      )
        return { bounds: null };
      const bounds = clippedViewport(node);
      if (!bounds) return { bounds: null };
      const measured = measuredLayout(node, bounds);
      if (measured.kind === 'deferred') return;
      if (measured.kind === 'unsupported') return { bounds: null };
      return { bounds, layout: measured.kind === 'measured' ? measured.layout : undefined };
    };
    const publish = () => {
      frame = undefined;
      if (!owned()) return;
      const latestToken = current.current.state.pageToken;
      if (pageToken !== latestToken) {
        // Document/visibility replacement invalidates old async work without
        // tearing down the retained layout observer or hiding its successor.
        pageToken = latestToken;
        inFlight = undefined;
        dirty = false;
        last = '';
        hidden = false;
        initialPlacement = true;
      }
      const measured = measure();
      // An actual resize supplies the next coherent DOM measurement. A mixed
      // window/DOM state must not withdraw a still-valid native resize projection.
      if (!measured) return;
      if (!measured.bounds) {
        hide(!current.current.visible && !originalDocument.hidden);
        return;
      }
      const key = JSON.stringify(measured);
      if (!hidden && last === key) return;
      const moving = node.closest(
        '[data-slot="resizable-panel-group"]:is([data-animate-width="true"], :has(> [data-separator="active"]))',
      );
      const nextDockArrangement =
        node.closest<HTMLElement>('[data-session-dock]')?.dataset.sessionDock;
      const changedDock = nextDockArrangement !== dockArrangement;
      dockArrangement = nextDockArrangement;
      if ((initialPlacement || moving || changedDock) && host.presentBrowserLayout) {
        // The original page must occupy this exact viewport before the Root
        // commit paints its newly selected UI, animation or dragged boundary.
        // ResizeObserver runs before paint; waiting for asynchronous calibration
        // here would leave the page one frame behind the sidebar transition.
        // Stable resize calibration remains asynchronous and coalesced.
        inFlight = undefined;
        dirty = false;
        hidden = false;
        try {
          const placed = host.presentBrowserLayout(input(measured.bounds, measured.layout));
          if (placed?.id !== id || placed.pageToken !== pageToken)
            throw Error('browser_page_scope_denied');
          committedLayout.set(originalDocument, { host, id, token: pageToken });
          if (measured.layout?.frame) node.dataset.nativeBrowserFrame = 'true';
          else delete node.dataset.nativeBrowserFrame;
          for (const cancel of pendingWithdrawals.get(originalDocument) ?? []) cancel();
          initialPlacement = false;
          last = key;
          if (owned()) setPresentationIssue(undefined);
        } catch (cause) {
          // Rendering this admission failure is not a new layout proposal.
          // Stale geometry waits for a real notification; other failures remain
          // readable without retrying from their own DOM mutation.
          const stale = cause instanceof Error && cause.message === 'browser_layout_stale';
          last = key;
          if (!stale && owned()) setPresentationIssue(requestError(cause));
        }
        return;
      }
      if (inFlight) {
        dirty = true;
        return;
      }
      hidden = false;
      const request = input(measured.bounds, measured.layout);
      const operation = {};
      inFlight = operation;
      last = key;
      const send = async () => {
        if (host.presentBrowserLayoutAsync) await host.presentBrowserLayoutAsync(request);
        else await host.browserRequest!(request);
      };
      void Promise.resolve()
        .then(send)
        .then(() => {
          if (owned() && inFlight === operation) {
            if (measured.layout?.frame) node.dataset.nativeBrowserFrame = 'true';
            else delete node.dataset.nativeBrowserFrame;
            initialPlacement = false;
            setPresentationIssue(undefined);
          }
        })
        .catch((cause) => {
          if (owned() && inFlight === operation && !hidden) {
            if (
              cause instanceof Error &&
              ['browser_layout_stale', 'browser_page_scope_denied'].includes(cause.message)
            ) {
              const latest = measure();
              if (latest?.bounds && JSON.stringify(latest) !== key) {
                last = '';
                dirty = true;
              }
            } else {
              last = '';
              setPresentationIssue(requestError(cause));
            }
          }
        })
        .finally(() => {
          if (inFlight !== operation) return;
          inFlight = undefined;
          if (dirty && owned()) {
            dirty = false;
            publish();
          }
        });
    };
    const schedule = () => {
      if (!owned()) return;
      // A genuinely hidden viewport must withdraw with the observer notification;
      // positive placement can wait until the DOM's next completed layout.
      const measured = measure();
      if (measured && !measured.bounds) {
        hide(!current.current.visible && !originalDocument.hidden);
        return;
      }
      if (frame === undefined) frame = requestAnimationFrame(publish);
    };
    const unobserve = observeNativeContent(node, publish, schedule);
    // A layout effect precedes the passive state subscription, so ownership is
    // checked independently here; the node/owner remain the sole layout writer.
    const remeasure = () => {
      last = '';
      publish();
    };
    const unwatchPresentation = host.watchBrowserPresentation?.(remeasure);
    let renderedIntent = '';
    const controller = {
      owner,
      commit(key: string) {
        if (key === renderedIntent) return;
        renderedIntent = key;
        publish();
      },
    };
    placement.current = controller;
    return () => {
      try {
        hide();
      } finally {
        stopped = true;
        if (placement.current === controller) placement.current = undefined;
        unwatchPresentation?.();
        inFlight = undefined;
        unobserve();
        if (frame !== undefined) cancelAnimationFrame(frame);
      }
    };
  }, [id, host, owner, presentationScope, draft, external]);
  const displayIntent = JSON.stringify([
    visible,
    external,
    state.error,
    state.display === 'failed',
    state.pageToken,
  ]);
  useLayoutEffect(() => {
    if (placement.current?.owner === owner) placement.current.commit(displayIntent);
  }, [owner, displayIntent]);

  const refreshHistory = () => {
    const read = ++historyRead.current;
    void host
      ?.browserHistory?.()
      .then((entries) => {
        if (mounted.current && identity.current.token === owner && historyRead.current === read)
          setAddressHistory(entries);
      })
      .catch(() => {});
  };

  const request = async (input: Exclude<NativeBrowserRequest, { action: 'grant' }>) => {
    if (!current.current.visible || current.current.owner !== owner) return;
    const submittedAddress = input.action === 'navigate' ? ++addressRevision.current : undefined;
    setIssue(undefined);
    if (!host?.browserRequest) {
      setIssue(requestError(null));
      return;
    }
    const sequence = stateSequence.current;
    try {
      const next = await host.browserRequest(draft ? { ...input, draft } : input);
      // State events can be newer than an IPC reply from the same document.
      if (next && stateSequence.current === sequence) apply(next);
      if (submittedAddress !== undefined && identity.current.token === owner && mounted.current) {
        refreshHistory();
        if (submittedAddress === addressRevision.current) setAddressIssue(undefined);
      }
    } catch (cause) {
      if (!mounted.current || identity.current.token !== owner) return;
      if (input.action === 'navigate') {
        if (submittedAddress !== addressRevision.current) return;
        const code = cause instanceof Error ? cause.message : '';
        if (code === 'invalid_browser_address' || code === 'unsupported_browser_protocol') {
          setAddress(input.input);
          setAddressIssue(requestError(cause));
          return;
        }
      }
      setIssue(requestError(cause));
    }
  };
  const error =
    issue ||
    presentationIssue ||
    (state.error === 'process_gone' && state.control?.phase === 'unknown'
      ? uiText('pageStoppedControlUnconfirmedStopTheCurrent')
      : state.error && state.error !== 'load_failed' && errors[state.error]) ||
    (state.display === 'failed' && state.error !== 'load_failed'
      ? uiText('pageDisplayUnconfirmedReloadOrReenterThe')
      : undefined);
  const phase = state.control?.phase ?? 'human';
  const canNavigate = !browserInputBlocked(phase);
  const controlNotice = {
    human: undefined,
    armed: uiText('pageWaitingForAgentControl'),
    acquiring: uiText('agentTakingControl'),
    agent: uiText('waitForTheAgentToFinishBefore'),
    revoking: uiText('returningControlPleaseWait'),
    unknown: uiText('controlUnverifiedNavigationDisabled'),
  }[phase];
  const pendingPopup = state.popup === 'choice' || state.popup === 'blocked';
  const popupIssue = pendingPopup
    ? (controlNotice ??
      (state.popup === 'choice'
        ? uiText('pageRequestedANewWindowChooseHow')
        : uiText('windowBlockedAllowInPageOptionsAnd')))
    : undefined;
  const canAllowPopup = !!(scope || draft) && !error && phase === 'human';
  const showOptions = useNativeBrowserPopup({
    identity: JSON.stringify([
      ownerKey,
      state.url,
      state.control,
      state.loading,
      state.canGoBack,
      state.canGoForward,
      state.popup,
      error,
    ]),
    hostKey: 'root',
    visible,
    scope,
    draft,
    page: state,
    items: state.url
      ? [
          { action: 'back', enabled: canNavigate && state.canGoBack },
          { action: 'forward', enabled: canNavigate && state.canGoForward },
          { action: state.loading ? 'stop' : 'reload', enabled: canNavigate },
          ...(state.popup === 'choice'
            ? [{ action: 'openPopupHere' as const, enabled: canAllowPopup }]
            : []),
          ...((canAllowPopup || pendingPopup) && state.popup !== 'open' && state.popup !== 'allowed'
            ? [{ action: 'allowPopup' as const, enabled: canAllowPopup }]
            : []),
        ]
      : [],
    details: [
      error,
      menuIssue,
      popupIssue,
      state.popup === 'choice' && canAllowPopup
        ? uiText('chooseASeparateWindowThenClickThe')
        : undefined,
      state.popup === 'allowed' ? uiText('oneWindowAllowedClickThePageButton') : undefined,
      !popupIssue && !canNavigate ? controlNotice : undefined,
    ].filter((value): value is string => !!value),
    onAction(action) {
      if (['back', 'forward', 'reload', 'stop'].includes(action))
        void request({ action: action as 'back' | 'forward' | 'reload' | 'stop', id });
    },
    onError(cause) {
      setMenuIssue(
        cause instanceof Error && cause.message === 'browser_menu_state_changed'
          ? undefined
          : uiText('pageOptionsUnavailableRetry'),
      );
    },
  });
  const data: NativeBrowserToolbarPresentation = {
    address,
    addressIssue,
    addressHistory: visible && host?.browserHistory ? addressHistory : undefined,
    loading: state.loading,
    hasPage: !!state.url,
    canGoBack: state.canGoBack,
    canGoForward: state.canGoForward,
    canNavigate,
    error,
    optionsIssue: menuIssue || popupIssue,
    optionsAvailable: !!state.url || !!error,
  };
  const handleToolbarAction = (action: NativeBrowserToolbarAction) => {
    if (!visible || identity.current.token !== owner) return;
    switch (action.type) {
      case 'address-change':
        if (canNavigate && action.value.length <= 2048) {
          addressRevision.current++;
          setAddressIssue(undefined);
          setAddress(action.value);
        }
        return;
      case 'address-focus':
        focused.current = action.focused && canNavigate;
        if (focused.current) {
          refreshHistory();
        } else if (!addressIssue) {
          setAddress(state.url);
        }
        return;
      case 'navigate':
        if (canNavigate) {
          if (action.value !== undefined) setAddress(action.value);
          void request({ action: 'navigate', id, input: action.value ?? address });
        }
        return;
      case 'back':
        if (canNavigate && state.canGoBack) void request({ action: 'back', id });
        return;
      case 'forward':
        if (canNavigate && state.canGoForward) void request({ action: 'forward', id });
        return;
      case 'reload':
        if (canNavigate && state.url)
          void request({ action: state.loading ? 'stop' : 'reload', id });
        return;
      case 'show-options':
        if (data.optionsAvailable) {
          setMenuIssue(undefined);
          showOptions(action.anchor);
        }
    }
  };
  const newTab = !external && !initialHint?.url && !error;
  return (
    <section
      className="native-browser-page"
      aria-label={uiText('browserPaneBrowser')}
      data-new-tab={newTab || undefined}
    >
      <div className="native-browser-address-bar" ref={toolbar}>
        <NativeBrowserToolbar
          newTab={newTab}
          addressPopup={host?.browserSuggestions}
          data={data}
          dispatch={handleToolbarAction}
        />
        {newTab && newTabTools && (
          <section className="native-browser-new-tab-tools">
            <h2>{settingsText('mcpComponentsTools')}</h2>
            {newTabTools}
          </section>
        )}
      </div>
      <div className="native-browser-surface">
        {state.error === 'load_failed' && (
          <NativeBrowserError
            url={state.url}
            failure={state.failure}
            canReload={canNavigate}
            onReload={() => void request({ action: 'reload', id })}
          />
        )}
        {state.error !== 'load_failed' &&
          (!external || state.display !== 'ready') &&
          (external || initialHint?.url) && (
            <section className="native-browser-start" aria-label={uiText('pageLoading')}>
              {error ? (
                <p role="alert">{error}</p>
              ) : state.display === 'stopped' ? (
                <p role="status">{uiText('loadingStopped')}</p>
              ) : (
                <div className="native-browser-loading">
                  <Spinner aria-label={uiText('loadingPage')} size={20} />
                </div>
              )}
            </section>
          )}
        <section
          className="native-browser-viewport"
          ref={viewport}
          aria-label={uiText('pageContent')}
          aria-busy={state.loading || (external && state.display === 'loading')}
        />
      </div>
    </section>
  );
}
