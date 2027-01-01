import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type BrowserReleasedPage,
  type BrowserSharedPageIdentity,
  BrowserTransportError,
  browserWaitMaximumMs,
  createNativeBrowserTransport,
  type NativeBrowserTransport,
  type NativeBrowserTransportOptions,
  nativeBrowserUnavailableReason,
} from '@kite-ai/agent/browser';
import type { JobContext, Json } from '@kite-ai/agent/extensions';
import { InputDialog } from './browser-script/input-dialog';
import { type OwnedDocumentPort, waitForPageText } from './browser-script/page-driver';
import { readPagePdf } from './browser-script/page-pdf';
import { type BridgeSocket, listenWebSocket } from './websocket-listener';

export interface DesktopBrowserEndpoint {
  readonly endpoint: string;
  readonly token: string;
}
type Lease = { leaseId: string; pageId: string; incarnation: string; navigation: number };
type OwnedPageState = Lease & { url: string; title: string; popupBlocked?: true };
type ExpectedPage = Pick<OwnedPageState, 'url' | 'navigation'>;
function isExpectedPage(value: unknown): value is ExpectedPage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const page = value as Record<string, unknown>;
  return (
    Object.keys(page).sort().join(',') === 'navigation,url' &&
    typeof page.url === 'string' &&
    page.url.length > 0 &&
    page.url.length <= 8192 &&
    Number.isSafeInteger(page.navigation) &&
    Number(page.navigation) >= 0
  );
}
const boundedIdentity = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;
function completeLease(value: unknown): value is Lease {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const lease = value as Record<string, unknown>;
  return (
    Object.keys(lease).sort().join(',') === 'incarnation,leaseId,navigation,pageId' &&
    [lease.leaseId, lease.pageId, lease.incarnation].every(boundedIdentity) &&
    Number.isSafeInteger(lease.navigation) &&
    Number(lease.navigation) >= 0
  );
}
function ownedPageState(value: unknown, lease: Lease, minimumNavigation: number): OwnedPageState {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BrowserTransportError('desktop_browser_page_state_invalid', true);
  const page = value as Record<string, unknown>;
  if (
    Object.keys(page).sort().join(',') !==
      (page.popupBlocked === true
        ? 'incarnation,leaseId,navigation,pageId,popupBlocked,title,url'
        : 'incarnation,leaseId,navigation,pageId,title,url') ||
    page.leaseId !== lease.leaseId ||
    page.pageId !== lease.pageId ||
    page.incarnation !== lease.incarnation ||
    !Number.isSafeInteger(page.navigation) ||
    Number(page.navigation) < minimumNavigation ||
    typeof page.url !== 'string' ||
    page.url.length > 8192 ||
    typeof page.title !== 'string' ||
    page.title.length > 128
  )
    throw new BrowserTransportError('desktop_browser_page_state_invalid', true);
  try {
    const url = new URL(page.url);
    if (
      page.url !== 'about:blank' &&
      (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    )
      throw Error('invalid');
  } catch {
    throw new BrowserTransportError('desktop_browser_page_state_invalid', true);
  }
  return {
    ...lease,
    navigation: Number(page.navigation),
    url: page.url,
    title: page.title,
    ...(page.popupBlocked === true ? { popupBlocked: true } : {}),
  };
}
function retainedPage(value: unknown, lease: Lease): BrowserReleasedPage | null {
  if (!completeLease(lease) || !value || typeof value !== 'object' || Array.isArray(value))
    return null;
  const page = value as Record<string, unknown>;
  if (
    Object.keys(page).sort().join(',') !== 'incarnation,leaseId,pageId,title,url' ||
    page.leaseId !== lease.leaseId ||
    page.pageId !== lease.pageId ||
    page.incarnation !== lease.incarnation ||
    typeof page.url !== 'string' ||
    page.url.length > 8192 ||
    typeof page.title !== 'string' ||
    page.title.length > 128
  )
    return null;
  try {
    const url = new URL(page.url);
    if (
      page.url !== 'about:blank' &&
      (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    )
      return null;
  } catch {
    return null;
  }
  return {
    url: page.url,
    title: page.title,
    identity: { pageId: lease.pageId, incarnation: lease.incarnation },
  };
}
function confirmsDestroyedPage(value: unknown, lease: Lease) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proof = value as Record<string, unknown>;
  return (
    Object.keys(proof).sort().join(',') === 'incarnation,kind,leaseId,pageId' &&
    proof.kind === 'page_destroyed' &&
    proof.leaseId === lease.leaseId &&
    proof.pageId === lease.pageId &&
    proof.incarnation === lease.incarnation
  );
}
type FailureKind = 'not_dispatched' | 'read_failed' | 'effect_unknown' | 'navigation_failed';
class DesktopBrowserRequestError extends BrowserTransportError {
  readonly kind: FailureKind;
  constructor(code: string, kind: FailureKind) {
    super(code, kind !== 'not_dispatched', kind === 'navigation_failed');
    this.kind = kind;
  }
}
function pairedFailure(reply: Record<string, unknown>, input: Record<string, unknown>) {
  const raw = reply.failure;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as Record<string, unknown>;
  const fields = ['kind', 'op'];
  if (typeof input.leaseId === 'string') fields.push('leaseId');
  if (input.op === 'cdp' && typeof input.method === 'string') fields.push('method');
  if (
    Object.keys(value).sort().join(',') !== fields.sort().join(',') ||
    typeof value.kind !== 'string' ||
    !['not_dispatched', 'read_failed', 'effect_unknown', 'navigation_failed'].includes(
      value.kind,
    ) ||
    (value.kind === 'navigation_failed' &&
      (input.op !== 'navigate' ||
        ![
          'browser_page_navigation_connection_refused',
          'browser_page_navigation_name_not_resolved',
        ].includes(String(reply.error)))) ||
    value.op !== input.op ||
    value.leaseId !== input.leaseId ||
    value.method !== (input.op === 'cdp' ? input.method : undefined) ||
    typeof reply.error !== 'string' ||
    !/^(?:browser_page_|browser_session_page_|browser_capture_|page_request_)[a-z_]{1,100}$/.test(
      reply.error,
    )
  )
    return;
  return new DesktopBrowserRequestError(reply.error, value.kind as FailureKind);
}
function endpoint(input: DesktopBrowserEndpoint) {
  const url = new URL(input.endpoint);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/kite-page' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^[a-f0-9-]{72}$/.test(input.token)
  )
    throw Error('desktop_browser_endpoint_invalid');
  return url.href;
}

/** CDP and owned navigation waits belong to their original owner; passive RPCs remain short. */
export function createDesktopBrowserClient(remote: DesktopBrowserEndpoint) {
  const address = endpoint(remote);
  return async function call(input: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
    const ownerTimed = [
      'cdp',
      'navigate',
      'pointer',
      'pagePdf',
      'pageTransfer',
      'pageImage',
      'closeOwnedTab',
      'pageManagement',
    ].includes(String(input.op));
    if (ownerTimed && !signal) throw Error('desktop_browser_cdp_signal_required');
    // startNative supplies this exact attachment's pollStop signal. Its original
    // Native request deadline/cancellation closes the transport and aborts that
    // signal. Pointer dispatch can also be paused in Chromium until a later
    // script cell answers a synchronous dialog or the lease is revoked.
    const requestSignal =
      ownerTimed || (input.op === 'commitGrant' && signal)
        ? signal
        : signal
          ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
          : AbortSignal.timeout(10000);
    const response = await fetch(address, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${remote.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: requestSignal,
    });
    const reader = response.body?.getReader();
    if (!reader) throw Error('desktop_browser_response_missing');
    const chunks: Uint8Array[] = [];
    let length = 0;
    const maximum =
      input.op === 'computerVisual' ||
      input.op === 'pagePdf' ||
      input.op === 'pageTransfer' ||
      input.op === 'pageImage' ||
      (input.op === 'cdp' && input.method === 'Page.captureScreenshot')
        ? 6 * 1024 * 1024
        : input.op === 'cdp' && input.method === 'Accessibility.getFullAXTree'
          ? 2 * 1024 * 1024
          : 512 * 1024;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        length += part.value.length;
        if (length > maximum) throw Error('desktop_browser_response_limit');
        chunks.push(part.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks, length);
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new BrowserTransportError('desktop_browser_response_invalid', true);
    const reply = parsed as Record<string, unknown>;
    if (!response.ok || reply.ok !== true) {
      // This endpoint and its credential come only from the paired Main. Main
      // produces proof at its own dispatch boundary; a daemon/error string does not.
      const proven = response.status === 400 && reply.ok === false && pairedFailure(reply, input);
      throw (
        proven ||
        new BrowserTransportError(
          typeof reply.error === 'string' && /^[a-z][a-z0-9_]{1,127}$/.test(reply.error)
            ? reply.error
            : 'desktop_browser_request_failed',
          true,
        )
      );
    }
    return reply.value;
  };
}

/** Reads only the current address of an exact, previously released tab. */
export async function readDesktopRetainedPage(
  call: ReturnType<typeof createDesktopBrowserClient>,
  scope: { storeId: string; sessionId: string },
  identity: BrowserSharedPageIdentity,
  signal: AbortSignal,
): Promise<BrowserReleasedPage | null> {
  let value: unknown;
  try {
    value = await call({ op: 'retainedPageState', ...scope, ...identity }, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof BrowserTransportError && !error.dispatched) {
      if (error.message === 'browser_page_existing_missing') return null;
      if (error.message === 'browser_page_existing_mismatch') throw error;
    }
    throw Error('browser_page_current_address_unavailable');
  }
  const page = value as Record<string, unknown> | null;
  if (
    !page ||
    Object.keys(page).sort().join(',') !== 'incarnation,pageId,sessionId,storeId,title,url' ||
    page.storeId !== scope.storeId ||
    page.sessionId !== scope.sessionId ||
    page.pageId !== identity.pageId ||
    page.incarnation !== identity.incarnation ||
    typeof page.url !== 'string' ||
    page.url.length > 8192 ||
    typeof page.title !== 'string' ||
    page.title.length > 128
  )
    throw Error('browser_page_current_address_unavailable');
  return { url: page.url, title: page.title, identity: { ...identity } };
}

/** Trusted paired startup only. No public URL/target/JS setting and no credentials on disk. */
export function createDesktopBrowserTransport(
  options:
    | NativeBrowserTransportOptions
    | {
        readonly driver: (port: OwnedDocumentPort) => NativeBrowserTransport;
        readonly requestTimeoutMs?: number;
      },
  remote: DesktopBrowserEndpoint,
  context: JobContext,
  binding: {
    browserId: string;
    storeId?: () => Promise<string>;
    grant?: () => Promise<{ grantId: string; grantExecutionId: string } | undefined>;
    manualDialogs?: () => Promise<boolean>;
  },
): NativeBrowserTransport {
  const call = createDesktopBrowserClient(remote);
  let lease: Lease | undefined, inner: NativeBrowserTransport | undefined;
  let server: Awaited<ReturnType<typeof listenWebSocket>> | undefined;
  let socket: BridgeSocket | undefined;
  let socketReceipt: { socket: BridgeSocket; closed: Promise<void>; finish(): void } | undefined;
  let pollStop: AbortController | undefined, poll: Promise<void> | undefined;
  let closingDestroyedPage: Lease | undefined;
  let explicitClose: Lease | undefined;
  let paused = false,
    stopping = false,
    unknown = false,
    changing = false,
    noLeaseConfirmed = true;
  let stopPromise: Promise<{ confirmed: boolean }> | undefined;
  let releasedPage: BrowserReleasedPage | null = null,
    disposed = false;
  let watchingPage: { lease: Lease; navigation: number } | undefined;
  let documentPort: OwnedDocumentPort | undefined;
  let lastPageState: { lease: Lease; navigation: number } | undefined;
  let transition: Promise<void> | undefined;
  let resolveEnd!: (value: { confirmed: boolean }) => void;
  const completion = new Promise<{ confirmed: boolean }>((resolve) => {
    resolveEnd = resolve;
  });
  const inflight = new Set<Promise<unknown>>();
  const ownedStop = new AbortController();
  let inputDialog: InputDialog | undefined;
  let dialogNotice: Lease | undefined;
  type NativeCommand = {
    pending: number;
    inputTail?: Promise<unknown>;
    possibleEffects: number;
    optionalWebMcp: boolean;
    strictElement: boolean;
    failure?: BrowserTransportError;
  };
  let nativeCommand: NativeCommand | undefined;
  const readCdp = new Set([
    'Browser.getVersion',
    'Page.enable',
    'Page.getFrameTree',
    'Page.getLayoutMetrics',
    'Page.captureScreenshot',
    'Page.setLifecycleEventsEnabled',
    'Runtime.enable',
    'Runtime.getProperties',
    'Runtime.releaseObject',
    'Runtime.releaseObjectGroup',
    'Accessibility.enable',
    'Accessibility.getFullAXTree',
    'Accessibility.getPartialAXTree',
    'DOM.enable',
    'DOM.getDocument',
    'DOM.describeNode',
    'DOM.resolveNode',
    'DOM.getBoxModel',
    'DOM.getNodeForLocation',
    'DOM.querySelector',
    'DOM.querySelectorAll',
    'Network.enable',
  ]);
  async function nativeResult<T>(
    operation: () => Promise<T>,
    reading = false,
    optionalWebMcp = false,
    strictElement = false,
  ): Promise<T> {
    if (nativeCommand) throw new BrowserTransportError('browser_native_busy', false);
    const current: NativeCommand = {
      pending: 0,
      possibleEffects: 0,
      optionalWebMcp,
      strictElement,
    };
    nativeCommand = current;
    let value: T | undefined,
      cause: unknown,
      rejected = false;
    try {
      try {
        value = await operation();
      } catch (error) {
        rejected = true;
        cause = error;
      }
      // The daemon can return dialogOpened while Chromium still holds the
      // triggering input. Preserve that exact input's lifetime across every
      // decision. A second synchronous confirm can then interrupt the same
      // operation instead of racing a snapshot of a still-paused page.
      if (!rejected && current.inputTail && lease && inputDialog?.pending(lease.leaseId))
        await current.inputTail;
      // The fixed daemon flattens CDP errors. Retain the paired Host's original
      // proof beside this one outstanding native command instead of parsing its
      // diagnostic string. Earlier possible page effects forbid a downgrade.
      if (current.failure) {
        if (current.pending === 0 && reading) throw current.failure;
        throw new BrowserTransportError(
          current.failure.message,
          current.pending !== 0 ||
            current.possibleEffects !== 0 ||
            !(current.failure instanceof DesktopBrowserRequestError) ||
            current.failure.kind === 'effect_unknown',
        );
      }
      if (rejected) {
        if (
          cause instanceof DesktopBrowserRequestError &&
          cause.kind === 'navigation_failed' &&
          (current.pending !== 0 || current.possibleEffects !== 1)
        )
          throw new BrowserTransportError('browser_page_navigation_outcome_unknown', true);
        throw cause;
      }
      return value as T;
    } finally {
      if (nativeCommand === current) nativeCommand = undefined;
    }
  }
  function retain<T>(promise: Promise<T>): Promise<T> {
    inflight.add(promise);
    void promise.finally(() => inflight.delete(promise)).catch(() => {});
    return promise;
  }
  async function readOwnedPage(
    current: Lease,
    input: { op: 'pageState' } | { op: 'navigate'; url: string; expectedPage?: ExpectedPage },
    signal: AbortSignal,
  ): Promise<OwnedPageState> {
    const available = () => lease === current && !paused && !stopping && !changing && !unknown;
    const requestSignal = AbortSignal.any([signal, ownedStop.signal]);
    if (!available()) throw new BrowserTransportError('browser_control_not_owned', false);
    requestSignal.throwIfAborted();
    const evidence = input.op === 'navigate' ? nativeCommand : undefined;
    if (evidence) evidence.possibleEffects++;
    let reply: unknown;
    try {
      reply = await retain(call({ ...input, leaseId: current.leaseId }, requestSignal));
    } catch (error) {
      // This owned navigation participates in the same sticky effect proof as
      // daemon CDP. Only its own exact paired no-dispatch receipt can retract it.
      if (
        evidence &&
        error instanceof DesktopBrowserRequestError &&
        error.kind === 'not_dispatched'
      )
        evidence.possibleEffects--;
      if (
        error instanceof DesktopBrowserRequestError &&
        error.kind === 'navigation_failed' &&
        (requestSignal.aborted || !available())
      )
        throw new BrowserTransportError('browser_page_navigation_outcome_unknown', true);
      if (error instanceof BrowserTransportError) throw error;
      throw new BrowserTransportError('browser_native_connection_failed', true);
    }
    requestSignal.throwIfAborted();
    if (!available()) throw new BrowserTransportError('desktop_browser_read_stale', true);
    const minimum =
      lastPageState?.lease === current ? lastPageState.navigation : current.navigation;
    let state: OwnedPageState;
    try {
      state = ownedPageState(reply, current, minimum);
    } catch (error) {
      // A mismatched paired receipt is not a new page binding. Retain the
      // integrity fence while the original resources are drained.
      unknown = true;
      void close();
      throw error;
    }
    lastPageState = { lease: current, navigation: state.navigation };
    return state;
  }
  async function startBridge(current: Lease, token: string, signal: AbortSignal) {
    let cdpTail: Promise<unknown> = Promise.resolve(),
      queued = 0;
    server = await listenWebSocket({
      allow(url, hasOrigin) {
        const supplied = url.pathname.slice('/kite-native/'.length);
        return !(
          stopping ||
          signal.aborted ||
          socket ||
          hasOrigin ||
          url.search ||
          !url.pathname.startsWith('/kite-native/') ||
          supplied.length !== token.length ||
          !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))
        );
      },
      websocket: {
        maxPayloadLength: 256 * 1024,
        open(ws) {
          socket = ws;
          let finish!: () => void;
          const closed = new Promise<void>((resolve) => {
            finish = resolve;
          });
          socketReceipt = { socket: ws, closed, finish };
        },
        async message(ws: BridgeSocket, value: string) {
          let id: unknown;
          try {
            const request = JSON.parse(String(value));
            id = request.id;
            if (
              !Number.isSafeInteger(id) ||
              typeof request.method !== 'string' ||
              current !== lease ||
              signal.aborted
            )
              throw Error('desktop_browser_binding_changed');
            if (++queued > 256) {
              queued--;
              throw Error('desktop_browser_queue_limit');
            }
            const evidence = nativeCommand;
            if (evidence) evidence.pending++;
            const operation = cdpTail.then(async () => {
              signal.throwIfAborted();
              if (evidence?.failure)
                throw new BrowserTransportError('browser_page_command_stopped', false);
              // The pinned engine's role/name fallback queries the AX tree when
              // an exact node detached between observation and dispatch.
              if (evidence?.strictElement && request.method === 'Accessibility.getFullAXTree') {
                evidence.failure = new DesktopBrowserRequestError(
                  'browser_stale_element',
                  'not_dispatched',
                );
                throw evidence.failure;
              }
              const effect = !readCdp.has(request.method);
              if (evidence && effect) evidence.possibleEffects++;
              try {
                return await call(
                  {
                    op: 'cdp',
                    leaseId: current.leaseId,
                    method: request.method,
                    params: request.params,
                    ...(request.sessionId ? { sessionId: request.sessionId } : {}),
                  },
                  signal,
                );
              } catch (error) {
                if (evidence) {
                  if (error instanceof DesktopBrowserRequestError) {
                    if (effect && error.kind !== 'effect_unknown') evidence.possibleEffects--;
                    // Pinned browser.rs::enable_domains_direct ignores this optional
                    // probe even with webmcp:false. Keep Main's refusal on the CDP
                    // response; it is not a failed page operation. No other denial,
                    // dispatched failure, or ordinary command gets this exception.
                    if (
                      evidence.optionalWebMcp &&
                      request.method === 'WebMCP.enable' &&
                      request.sessionId === undefined &&
                      (request.params === undefined ||
                        (request.params !== null &&
                          typeof request.params === 'object' &&
                          !Array.isArray(request.params) &&
                          Object.keys(request.params).length === 0)) &&
                      error.kind === 'not_dispatched' &&
                      error.message === 'browser_page_method_denied'
                    )
                      throw error;
                  }
                  evidence.failure ??=
                    error instanceof BrowserTransportError
                      ? error
                      : new BrowserTransportError('desktop_browser_command_failed', true);
                }
                throw error;
              }
            });
            cdpTail = operation.catch(() => {});
            if (evidence && inputDialog && request.method.startsWith('Input.'))
              evidence.inputTail = cdpTail;
            let result: unknown;
            try {
              result = await retain(operation);
            } finally {
              queued--;
              if (evidence) evidence.pending--;
            }
            if (ws.readyState === 1) ws.send(JSON.stringify({ id, result }));
          } catch (error) {
            if (ws.readyState === 1)
              ws.send(
                JSON.stringify({
                  id,
                  error: {
                    code: -32000,
                    message:
                      error instanceof DesktopBrowserRequestError
                        ? error.message
                        : 'desktop_browser_command_failed',
                  },
                }),
              );
          }
        },
        close(ws) {
          if (socket === ws) socket = undefined;
          if (socketReceipt?.socket === ws) socketReceipt.finish();
        },
      },
    });
  }
  async function startNative() {
    if (stopping) throw Error('desktop_browser_closed');
    const current = lease!;
    pollStop = new AbortController();
    const signal = pollStop.signal;
    const direct = 'driver' in options;
    const manualDialogs = await binding.manualDialogs?.();
    inputDialog = manualDialogs ? new InputDialog() : undefined;
    const changes = new EventTarget();
    documentPort = {
      changes,
      watch(navigation) {
        const watch = { lease: current, navigation };
        watchingPage = watch;
        return () => {
          if (watchingPage === watch) watchingPage = undefined;
        };
      },
      read: (request) => readOwnedPage(current, { op: 'pageState' }, request),
      async idle(navigation, request) {
        const active = AbortSignal.any([request, signal, context.signal, ownedStop.signal]);
        const guard = () => {
          active.throwIfAborted();
          if (
            lease !== current ||
            stopping ||
            paused ||
            changing ||
            unknown ||
            inputDialog?.pending(current.leaseId)
          )
            throw new BrowserTransportError('browser_control_not_owned', false);
        };
        guard();
        const answer = await retain(
          call(
            { op: 'pageIdle', leaseId: current.leaseId, expectedNavigation: navigation },
            active,
          ),
        );
        guard();
        if (answer?.navigation !== navigation || typeof answer.idle !== 'boolean')
          throw new BrowserTransportError('browser_page_read_stale', false);
        return answer.idle;
      },
      async evidence(operation, request) {
        const active = AbortSignal.any([request, signal, context.signal, ownedStop.signal]);
        const guard = () => {
          active.throwIfAborted();
          if (
            lease !== current ||
            stopping ||
            paused ||
            changing ||
            unknown ||
            inputDialog?.pending(current.leaseId)
          )
            throw new BrowserTransportError('browser_control_not_owned', false);
        };
        guard();
        const answer = await retain(call({ ...operation, leaseId: current.leaseId }, active));
        try {
          guard();
        } catch (error) {
          if (operation.op === 'pageTransfer' && operation.kind === 'upload')
            throw new BrowserTransportError('browser_page_upload_unconfirmed', true);
          throw error;
        }
        return answer;
      },
      async send(method, params, request, expectedNavigation) {
        const active = AbortSignal.any([request, signal, context.signal, ownedStop.signal]);
        active.throwIfAborted();
        if (inputDialog?.pending(current.leaseId) && method === 'Accessibility.getFullAXTree')
          throw new BrowserTransportError('browser_page_dialog_pending', false);
        if (lease !== current || stopping || unknown)
          throw new BrowserTransportError('browser_control_not_owned', false);
        const result = await retain(
          call(
            {
              op: 'cdp',
              leaseId: current.leaseId,
              method,
              params,
              ...(expectedNavigation === undefined ? {} : { expectedNavigation }),
            },
            active,
          ),
        );
        // Main releases a held mouse button itself when answering a
        // dialog that was opened by mousedown.
        if (
          method === 'Input.dispatchMouseEvent' &&
          params.type === 'mousePressed' &&
          inputDialog?.pending(current.leaseId)
        )
          return { dialogOpened: true };
        return result;
      },
    };
    if (direct) {
      // The paired Windows driver uses the existing Electron page and no native daemon.
      const reason =
        process.platform === 'win32' && process.arch === 'x64'
          ? undefined
          : nativeBrowserUnavailableReason();
      if (reason) throw new BrowserTransportError(reason, false);
      if (!manualDialogs) throw Error('desktop_browser_script_owner_required');
      inner = options.driver(documentPort);
    } else {
      const token = randomUUID() + randomUUID();
      await startBridge(current, token, signal);
      inner = createNativeBrowserTransport(
        {
          ...options,
          ...(manualDialogs ? { manualDialogs: true as const } : {}),
          attachment: {
            cdpUrl: `ws://127.0.0.1:${server!.port}/kite-native/${token}`,
            async readPageState(signal) {
              const state = await readOwnedPage(current, { op: 'pageState' }, signal);
              return { url: state.url, title: state.title };
            },
          },
        },
        context,
      );
    }
    poll = (async () => {
      let after = 0;
      while (!signal.aborted) {
        if (!socket && !direct) {
          await delay(50);
          continue;
        }
        const result = await call(
          {
            op: 'events',
            leaseId: current.leaseId,
            after,
            ...(watchingPage?.lease === current
              ? { watchNavigation: watchingPage.navigation }
              : {}),
          },
          signal,
        );
        if (
          !Array.isArray(result.events) ||
          !Number.isSafeInteger(result.cursor) ||
          result.events.length > 128
        )
          throw Error('desktop_browser_events_invalid');
        if (result.textChanged === true) changes.dispatchEvent(new Event('change'));
        for (const event of result.events) {
          if (
            ['DOM.documentUpdated', 'Page.frameNavigated', 'Page.javascriptDialogOpening'].includes(
              event.method,
            )
          )
            changes.dispatchEvent(new Event('change'));
          if (event.sessionId !== undefined && event.sessionId !== '')
            throw Error('desktop_browser_events_invalid');
          if (inputDialog && event.method === 'Page.javascriptDialogOpening') {
            dialogNotice = current;
            await inputDialog.opening(
              current.leaseId,
              async () => (await call({ op: 'dialogs', leaseId: current.leaseId }, signal)).dialogs,
            );
          } else if (event.method === 'Page.javascriptDialogClosed' && dialogNotice === current)
            dialogNotice = undefined;
          if (socket?.readyState === 1)
            // The fixed provider represents its sole direct-page session as "".
            // Unlike outgoing commands, its lifecycle reader requires Some("").
            socket.send(
              JSON.stringify({ method: event.method, params: event.params, sessionId: '' }),
            );
        }
        after = result.cursor;
        await delay(50);
      }
    })().catch((error: unknown) => {
      if (!signal.aborted) {
        if (
          error instanceof DesktopBrowserRequestError &&
          error.kind === 'not_dispatched' &&
          ['browser_page_closed', 'browser_page_lease_stale'].includes(error.message)
        ) {
          closingDestroyedPage = current;
          if (explicitClose === current) return;
        } else unknown = true;
        void close();
      }
    });
    const owned = inner;
    void owned.completion.then(() => {
      if (!changing && !stopping && inner === owned) void close();
    });
    await owned.ready;
    if (stopping) throw Error('desktop_browser_closed');
    if (direct) return;
    const disabled = (await owned.request({ action: 'stream_disable' }, context.signal)) as any;
    if (disabled.success !== true) throw Error('desktop_browser_stream_disable_failed');
    if (stopping) throw Error('desktop_browser_closed');
    const status = (await owned.request({ action: 'stream_status' }, context.signal)) as any;
    if (status.success !== true || status.data?.enabled !== false)
      throw Error('desktop_browser_stream_disable_failed');
  }
  async function disconnect(pause: boolean) {
    releasedPage = null;
    let confirmed = true,
      destroyedConfirmed = false;
    let retained: BrowserReleasedPage | null = null;
    if (lease)
      try {
        const result = await call({ op: 'revoke', leaseId: lease.leaseId });
        if (inputDialog?.pending(lease.leaseId))
          confirmed =
            result?.revoked === true &&
            inputDialog.revoked(lease.leaseId, result.dismissedDialogRef);
      } catch {
        confirmed = false;
      }
    pollStop?.abort();
    const closingSocket = socketReceipt;
    socket?.close();
    if (server) {
      try {
        await server.stop(true);
        // stop() and close() requests do not themselves acknowledge the exact
        // connection's close callback. Drain it before releasing its page lease.
        await closingSocket?.closed;
      } catch {
        confirmed = false;
      }
      server = undefined;
    }
    await Promise.allSettled([poll, ...inflight]);
    if (inner) {
      try {
        const end = await inner.close();
        confirmed = end.confirmed && confirmed;
        if (end.confirmed) await inner.dispose();
      } catch {
        confirmed = false;
      }
      inner = undefined;
    }
    if (lease)
      try {
        const result = await call({
          op: 'release',
          leaseId: lease.leaseId,
          pause,
          channelRevoked: confirmed,
        });
        confirmed = result.confirmed === true && confirmed;
        destroyedConfirmed = confirmsDestroyedPage(result.closure, lease);
        if (confirmed && !pause && result.detached === true && result.closure === undefined)
          retained = retainedPage(result.retainedPage, lease);
      } catch {
        confirmed = false;
      }
    else confirmed = noLeaseConfirmed && confirmed;
    if (closingDestroyedPage && (closingDestroyedPage !== lease || !destroyedConfirmed))
      confirmed = false;
    if (!confirmed) unknown = true;
    if (confirmed && !unknown && !context.signal.aborted) releasedPage = retained;
    return { confirmed: confirmed && !unknown };
  }
  const ready = (async () => {
    context.signal.throwIfAborted();
    try {
      const storeId = await binding.storeId?.();
      if (!storeId) {
        noLeaseConfirmed = true;
        throw Error('desktop_browser_store_unbound');
      }
      const grant = await binding.grant?.();
      noLeaseConfirmed = false;
      lease = await call(
        {
          op: 'acquire',
          storeId,
          sessionId: context.sessionId,
          executionId: context.executionId,
          browserId: binding.browserId,
          ...grant,
        },
        context.signal,
      );
    } catch (error) {
      if (error instanceof DesktopBrowserRequestError && error.kind === 'not_dispatched')
        noLeaseConfirmed = true;
      throw error;
    }
    if (!completeLease(lease)) throw Error('desktop_browser_lease_invalid');
    context.signal.throwIfAborted();
    await startNative();
  })();
  void ready.catch(() => {});
  function close() {
    if (stopPromise) return stopPromise;
    stopping = true;
    changing = true;
    ownedStop.abort();
    const changingControl = transition;
    stopPromise = (async () => {
      await ready.catch(() => {});
      await changingControl?.catch(() => {});
      const result = await disconnect(false);
      context.signal.removeEventListener('abort', abort);
      resolveEnd(result);
      return result;
    })();
    return stopPromise;
  }
  function change(operation: () => Promise<void>) {
    if (stopping || transition) return Promise.reject(Error('desktop_browser_control_busy'));
    changing = true;
    const running = (async () => {
      await ready;
      if (stopping) throw Error('desktop_browser_closed');
      await operation();
    })();
    transition = running;
    return running.finally(() => {
      if (transition === running) transition = undefined;
      changing = stopping;
    });
  }
  function assertOpen(signal: AbortSignal) {
    if (stopping) throw Error('desktop_browser_closed');
    context.signal.throwIfAborted();
    signal.throwIfAborted();
  }
  const abort = () => {
    void close();
  };
  context.signal.addEventListener('abort', abort, { once: true });
  if (context.signal.aborted) abort();
  return {
    sharedPage: true,
    sharedPageIdentity(): Readonly<BrowserSharedPageIdentity> | null {
      return completeLease(lease) ? { pageId: lease.pageId, incarnation: lease.incarnation } : null;
    },
    releasedSharedPage() {
      // disconnect captured this receipt before cancellation and after confirmed
      // release. A later Job signal cannot revoke that passive cleanup fact.
      return disposed && !unknown && releasedPage ? structuredClone(releasedPage) : null;
    },
    ready,
    completion,
    readProcessEvidence() {
      if (!inner?.readProcessEvidence) throw Error('desktop_browser_not_running');
      return inner.readProcessEvidence();
    },
    async request(command, signal) {
      signal.throwIfAborted();
      await ready;
      if (!inner || paused || stopping)
        throw new BrowserTransportError('browser_control_not_owned', false);
      if (lease && inputDialog?.pending(lease.leaseId))
        throw new BrowserTransportError('browser_page_dialog_pending', false);
      // An async handler can open a modal after the input receipt. The event
      // is only a hint: ask the owning host before reading a paused document.
      const snapshotLease = command.action === 'snapshot' ? lease : undefined;
      const checkModal = async (current: Lease) => {
        const result = await call({ op: 'dialogs', leaseId: current.leaseId }, signal);
        if (current !== lease || stopping || paused || changing || unknown || signal.aborted)
          throw new BrowserTransportError('browser_control_not_owned', false);
        if (result.dialogs.length)
          throw new BrowserTransportError('browser_page_dialog_pending', false);
      };
      if (snapshotLease && dialogNotice === snapshotLease) await checkModal(snapshotLease);
      if (
        ['windowNew', 'tabKeep', 'webMcpInvoke', 'webMcpResult', 'webMcpCancel'].includes(
          String(command.action),
        )
      ) {
        const current = lease;
        if (
          !current ||
          !('driver' in options) ||
          changing ||
          unknown ||
          explicitClose ||
          !Number.isSafeInteger(command.navigation)
        )
          throw new BrowserTransportError('browser_control_not_owned', false);
        const stop = AbortSignal.any([signal, context.signal, ownedStop.signal]);
        const { navigation, ...request } = command;
        const answer = await retain(
          call(
            {
              op: 'pageManagement',
              leaseId: current.leaseId,
              expectedNavigation: navigation,
              request,
            },
            stop,
          ),
        );
        if (
          lease !== current ||
          paused ||
          changing ||
          unknown ||
          stopping ||
          stop.aborted ||
          answer?.navigation !== navigation ||
          !answer.value ||
          typeof answer.value !== 'object' ||
          Array.isArray(answer.value)
        )
          throw new BrowserTransportError('browser_page_observation_changed', true);
        return { success: true, data: { value: answer.value as Json } } as Json;
      }
      if (command.action === 'closeTab') {
        const current = lease;
        if (
          !current ||
          !('driver' in options) ||
          changing ||
          unknown ||
          explicitClose ||
          !Number.isSafeInteger(command.navigation) ||
          Object.keys(command).length !== 2
        )
          throw new BrowserTransportError('browser_tab_close_blocked', false);
        explicitClose = current;
        try {
          const answer = await retain(
            call(
              {
                op: 'closeOwnedTab',
                leaseId: current.leaseId,
                expectedNavigation: command.navigation,
              },
              AbortSignal.any([signal, context.signal, ownedStop.signal]),
            ),
          );
          if (current !== lease || !confirmsDestroyedPage(answer?.closure, current))
            throw new BrowserTransportError('browser_tab_close_unconfirmed', true);
          closingDestroyedPage = current;
          return { success: true, data: { closed: true } };
        } catch (error) {
          explicitClose = undefined;
          if (closingDestroyedPage === current) void close();
          throw error;
        }
      }
      if (command.action === 'url' || command.action === 'title') {
        if (Object.keys(command).length !== 1 || !Object.hasOwn(command, 'action'))
          throw new BrowserTransportError('desktop_browser_metadata_arguments_invalid', false);
        const current = lease!;
        return nativeResult(async () => {
          const state = await readOwnedPage(current, { op: 'pageState' }, signal);
          const data: Record<string, string> =
            command.action === 'url'
              ? { url: state.url, title: state.title }
              : { title: state.title };
          return { success: true, data };
        }, true);
      }
      if (command.action === 'waitFor' && documentPort && 'driver' in options) {
        const timeout = command.timeout;
        if (
          typeof timeout !== 'number' ||
          !Number.isInteger(timeout) ||
          timeout < 1 ||
          timeout > browserWaitMaximumMs
        )
          throw new BrowserTransportError('desktop_browser_wait_arguments_invalid', false);
        const watching = AbortSignal.any([
          signal,
          context.signal,
          ownedStop.signal,
          pollStop!.signal,
          AbortSignal.timeout(timeout + (options.requestTimeoutMs ?? 35000)),
        ]);
        return nativeResult(() => retain(inner!.request(command, watching)), true);
      }
      if (command.action === 'wait' && documentPort) {
        const port = documentPort;
        const timeout = command.timeout;
        if (
          typeof timeout !== 'number' ||
          !Number.isInteger(timeout) ||
          timeout < 1 ||
          timeout > browserWaitMaximumMs ||
          typeof command.text !== 'string' ||
          Object.keys(command).sort().join(',') !== 'action,text,timeout'
        )
          throw new BrowserTransportError('browser_control_arguments_invalid', false);
        const text = command.text;
        const watching = AbortSignal.any([
          signal,
          context.signal,
          ownedStop.signal,
          pollStop!.signal,
          AbortSignal.timeout(timeout + (options.requestTimeoutMs ?? 35000)),
        ]);
        return nativeResult(async () => {
          if ('driver' in options) return retain(inner!.request(command, watching));
          await port.send('Accessibility.enable', {}, watching);
          const data = await waitForPageText(port, text, timeout, watching);
          return { success: true, data };
        }, true);
      }
      if (command.action === 'navigate') {
        const expectedPage = command.expectedPage;
        if (
          (command.allSites !== undefined && command.allSites !== true) ||
          Object.keys(command)
            .filter((key) => key !== 'allSites')
            .sort()
            .join(',') !==
            (expectedPage === undefined
              ? 'action,url,waitUntil'
              : 'action,expectedPage,url,waitUntil') ||
          typeof command.url !== 'string' ||
          command.waitUntil !== 'domcontentloaded' ||
          (expectedPage !== undefined && !isExpectedPage(expectedPage))
        )
          throw new BrowserTransportError('desktop_browser_navigation_arguments_invalid', false);
        const current = lease!;
        const deadline = AbortSignal.timeout(options.requestTimeoutMs ?? 35000);
        const navigationSignal = AbortSignal.any([signal, context.signal, deadline]);
        return nativeResult(async () => {
          const state = await readOwnedPage(
            current,
            {
              op: 'navigate',
              url: command.url as string,
              ...(expectedPage ? { expectedPage } : {}),
            },
            navigationSignal,
          );
          return { success: true, data: { url: state.url, title: state.title } };
        });
      }
      const operation = () =>
        nativeResult(
          () =>
            'driver' in options
              ? retain(
                  inner!.request(
                    command,
                    AbortSignal.any([
                      signal,
                      context.signal,
                      ownedStop.signal,
                      ...(['upload', 'download', 'waitForDownload'].includes(String(command.action))
                        ? []
                        : [AbortSignal.timeout(options.requestTimeoutMs ?? 35000)]),
                    ]),
                  ),
                )
              : inner!.request(command, signal),
          [
            'snapshot',
            'url',
            'title',
            'wait',
            'inspect',
            'highlight',
            'webMcpList',
            'locate',
            'frame',
            'frameRead',
            'pageImage',
            'download',
            'waitForDownload',
            'a11y',
          ].includes(String(command.action)),
          command.action === 'launch' &&
            command.headless === true &&
            command.engine === 'chrome' &&
            command.webmcp === false,
          typeof command.selector === 'string' && /^@e[1-9][0-9]*$/.test(command.selector),
        );
      const input = [
        'upload',
        'keyboard',
        'wheel',
        'frameInput',
        'click',
        'dblclick',
        'tap',
        'drag',
        'focus',
        'scrollintoview',
        'type',
        'press',
        'fill',
        'check',
        'uncheck',
        'select',
        'setvalue',
        'hover',
        'scroll',
      ].includes(String(command.action));
      let answer: Json;
      try {
        answer = await (input && inputDialog && lease
          ? inputDialog.track(lease.leaseId, operation)
          : operation());
      } catch (error) {
        if (
          snapshotLease &&
          dialogNotice === snapshotLease &&
          lease === snapshotLease &&
          !signal.aborted
        )
          await checkModal(snapshotLease);
        throw error;
      }
      if (command.action === 'launch' && (answer as any)?.success === true)
        await call({ op: 'confirm', leaseId: lease!.leaseId }, signal);
      return answer;
    },
    async observationPage(signal) {
      await ready;
      const current = lease;
      if (!current) throw new BrowserTransportError('browser_control_not_owned', false);
      const { url, title, navigation } = await readOwnedPage(current, { op: 'pageState' }, signal);
      return { url, title, navigation };
    },
    async capture(signal) {
      signal.throwIfAborted();
      await ready;
      const current = lease,
        human = paused;
      const validRead = () => {
        signal.throwIfAborted();
        if (stopping || changing || unknown || lease !== current || paused !== human)
          throw Error('desktop_browser_read_stale');
      };
      validRead();
      if (paused) {
        const captured = await call({ op: 'capture', leaseId: lease!.leaseId }, signal);
        validRead();
        return captured;
      }
      if (!inner) throw Error('desktop_browser_not_running');
      const captured = await nativeResult(() => inner!.capture(signal), true);
      validRead();
      const proof = await call({ op: 'captureMeta', leaseId: lease!.leaseId }, signal),
        metadata = proof.metadata;
      validRead();
      if (
        !metadata ||
        metadata.navigation !== proof.navigation ||
        metadata.sha256 !==
          createHash('sha256').update(Buffer.from(captured.frame.data, 'base64')).digest('hex') ||
        !Number.isFinite(metadata.width) ||
        !Number.isFinite(metadata.height) ||
        metadata.width <= 0 ||
        metadata.height <= 0
      )
        throw Error('desktop_browser_capture_identity_changed');
      const sx = captured.frame.width / metadata.width,
        sy = captured.frame.height / metadata.height;
      return {
        ...captured,
        annotations: captured.annotations.map((item) => ({
          ...item,
          box: {
            x: item.box.x * sx,
            y: item.box.y * sy,
            width: item.box.width * sx,
            height: item.box.height * sy,
          },
        })),
      };
    },
    async capturePdf(navigation, signal) {
      await ready;
      assertOpen(signal);
      const current = lease,
        port = documentPort;
      if (
        !current ||
        !port ||
        !('driver' in options) ||
        paused ||
        stopping ||
        changing ||
        unknown ||
        inputDialog?.pending(current.leaseId)
      )
        throw new BrowserTransportError('browser_control_not_owned', false);
      const active = AbortSignal.any([
        context.signal,
        signal,
        ownedStop.signal,
        pollStop!.signal,
        AbortSignal.timeout(25000),
      ]);
      const pdf = await nativeResult(
        () =>
          readPagePdf(port, navigation, active, () =>
            retain(
              call(
                {
                  op: 'pagePdf',
                  leaseId: current.leaseId,
                  expectedNavigation: navigation,
                },
                active,
              ),
            ),
          ),
        true,
      );
      active.throwIfAborted();
      if (
        lease !== current ||
        paused ||
        stopping ||
        changing ||
        unknown ||
        inputDialog?.pending(current.leaseId)
      )
        throw new BrowserTransportError('browser_page_read_stale', false);
      return pdf;
    },
    async capturePng(signal) {
      await ready;
      const current = lease;
      if (!inner?.capturePng || paused || stopping || changing || unknown)
        throw Error('desktop_browser_control_not_owned');
      const captured = await nativeResult(() => inner!.capturePng!(signal), true);
      const proof = await call({ op: 'captureMeta', leaseId: current!.leaseId }, signal);
      signal.throwIfAborted();
      if (
        lease !== current ||
        paused ||
        stopping ||
        changing ||
        unknown ||
        proof.metadata?.navigation !== proof.navigation ||
        proof.metadata?.sha256 !==
          createHash('sha256').update(Buffer.from(captured.data, 'base64')).digest('hex')
      )
        throw Error('desktop_browser_read_stale');
      return {
        ...captured,
        imageRef: proof.metadata.captureId,
        viewport: { width: proof.metadata.width, height: proof.metadata.height },
        navigation: proof.navigation,
      };
    },
    async pointer(input, signal) {
      await ready;
      assertOpen(signal);
      if (paused || changing || unknown || !lease)
        throw new BrowserTransportError('browser_control_not_owned', false);
      const id = lease.leaseId;
      const dispatch = async () => {
        const receipt = await retain(
          call(
            {
              op: 'pointer',
              leaseId: id,
              captureId: input.imageRef,
              kind: input.kind,
              from: input.from,
              ...(input.to ? { to: input.to } : {}),
              ...(input.steps !== undefined
                ? { steps: input.steps, durationMs: input.durationMs }
                : {}),
            },
            signal,
          ),
        );
        if (receipt?.dispatched !== true)
          throw new BrowserTransportError('browser_page_pointer_outcome_unknown', true);
        return { success: true };
      };
      if (inputDialog) await inputDialog.track(id, dispatch);
      else await dispatch();
      assertOpen(signal);
      return inputDialog?.pending(id) ? { dialogOpened: true } : undefined;
    },
    async dialogs(signal) {
      await ready;
      assertOpen(signal);
      if (paused || changing || unknown || !lease)
        throw new BrowserTransportError('browser_control_not_owned', false);
      const result = await call({ op: 'dialogs', leaseId: lease.leaseId }, signal);
      assertOpen(signal);
      return result.dialogs;
    },
    async dialog(input, signal) {
      await ready;
      assertOpen(signal);
      if (paused || changing || unknown || !lease)
        throw new BrowserTransportError('browser_control_not_owned', false);
      const id = lease.leaseId;
      const respond = () => call({ op: 'dialog', leaseId: id, ...input }, signal);
      if (!inputDialog) {
        await respond();
        assertOpen(signal);
        return;
      }
      const next = await inputDialog.respond(
        id,
        input.dialogRef,
        respond,
        async () => (await call({ op: 'dialogs', leaseId: id }, signal)).dialogs,
      );
      assertOpen(signal);
      return next;
    },
    handoff(signal) {
      return change(async () => {
        assertOpen(signal);
        const end = await disconnect(true);
        if (!end.confirmed) throw Error('desktop_browser_handoff_unknown');
        paused = true;
      });
    },
    resume(signal) {
      return change(async () => {
        assertOpen(signal);
        if (!paused || unknown) throw Error('desktop_browser_resume_denied');
        // Keep a late, known new lease for close() to revoke; never discard it merely because stop won.
        lease = await call({ op: 'resume', leaseId: lease!.leaseId }, signal);
        if (!completeLease(lease)) throw Error('desktop_browser_lease_invalid');
        assertOpen(signal);
        await startNative();
        assertOpen(signal);
        const reply = (await inner!.request(
          { action: 'launch', headless: true, engine: 'chrome', webmcp: false },
          signal,
        )) as any;
        assertOpen(signal);
        if (reply.success !== true) throw Error('desktop_browser_resume_failed');
        await call({ op: 'confirm', leaseId: lease!.leaseId }, signal);
        assertOpen(signal);
        paused = false;
      });
    },
    close,
    async dispose() {
      const end = await close();
      if (!end.confirmed) throw Error('desktop_browser_cleanup_unknown');
      disposed = true;
    },
  };
}
