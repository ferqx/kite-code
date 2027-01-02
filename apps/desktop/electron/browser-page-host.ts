import { randomUUID } from 'node:crypto';
import type { BrowserDecoration } from './browser-decoration';
import {
  type BrowserControlLease,
  type BrowserCursor,
  BrowserPageLease,
  type BrowserPageScope,
} from './browser-lease';
import { BrowserNavigationLoadError } from './browser-navigation';
import { type PageImagePort, pageImageOptions } from './browser-page-image';
import { methods, readMethods } from './browser-page-methods';
import { BrowserPagePdf, type PagePdfPort } from './browser-page-pdf';
import { sendBrowserPointer } from './browser-page-pointer';
import { uploadRefusal } from './browser-page-transfer';
import { nativeText } from './native-copy';

export interface BrowserPageFailure {
  readonly kind: 'not_dispatched' | 'read_failed' | 'effect_unknown' | 'navigation_failed';
  readonly op: string;
  readonly leaseId?: string;
  readonly method?: string;
}
const localErrors = new WeakSet<Error>();
const failures = new WeakMap<object, BrowserPageFailure>();
const unsentPreflights = new WeakMap<Error, { pageId: string; method: string }>();
/** Main-only evidence: Native's fixed preflight failed before invoking the requested CDP method. */
export class BrowserPagePreflightError extends Error {
  constructor(
    pageId: string,
    method: 'Runtime.evaluate' | 'Runtime.callFunctionOn',
    kind: 'stale' | 'failed',
    cause?: unknown,
  ) {
    super(kind === 'stale' ? 'browser_page_read_stale' : 'browser_page_preflight_failed', {
      cause,
    });
    localErrors.add(this);
    unsentPreflights.set(this, { pageId, method });
  }
}
function hostError(code: string) {
  const error = Error(code);
  localErrors.add(error);
  return error;
}
function failureBinding(input: Record<string, unknown>) {
  return {
    op: String(input.op),
    ...(typeof input.leaseId === 'string' ? { leaseId: input.leaseId } : {}),
    ...(input.op === 'cdp' && typeof input.method === 'string' ? { method: input.method } : {}),
  };
}
/** Only errors created at this Host's dispatch boundary carry a private proof. */
export function serializeBrowserPageFailure(
  error: unknown,
  input: unknown,
): BrowserPageFailure | undefined {
  if (
    !error ||
    typeof error !== 'object' ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  )
    return;
  const proof = failures.get(error),
    binding = failureBinding(input as Record<string, unknown>);
  if (
    proof &&
    proof.op === binding.op &&
    proof.leaseId === binding.leaseId &&
    proof.method === binding.method
  )
    return { ...proof };
  return undefined;
}
type DispatchBoundary = { kind: BrowserPageFailure['kind'] };

export interface BrowserPagePort {
  readonly id: string;
  readonly scope: BrowserPageScope;
  attach(): void | Promise<void>;
  detach(): boolean | Promise<boolean>;
  dismissOnRevoke?(): Promise<boolean>;
  alive(): boolean;
  waitForDocument?(signal?: AbortSignal): Promise<boolean>;
  navigate?(
    url: string,
    signal: AbortSignal | undefined,
    beforeDispatch: () => void,
  ): Promise<{ navigation: number; current(): boolean }>;
  send(method: string, params: Record<string, unknown>): Promise<unknown>;
  typingCursor(): Promise<{ x: number; y: number } | null>;
  watchText?(changed: () => void): () => void;
  onEvent(listener: (method: string, params: unknown, sessionId?: string) => void): () => void;
  decorate(value: BrowserDecoration): void;
  capture(): Promise<unknown>;
  printPdf?: PagePdfPort;
  pageImage?: PageImagePort;
  idle?(): boolean;
  closeOwnedTab?(
    origin: string,
    current: () => boolean,
    beforeClose: () => void,
    signal: AbortSignal,
  ): Promise<boolean>;
  webMcp?(current: () => boolean, signal: AbortSignal, allowInvocation: boolean): Promise<unknown>;
  manage?(
    request: Record<string, unknown>,
    origin: string,
    current: () => boolean,
    dispatched: () => void,
    signal: AbortSignal,
  ): Promise<unknown>;
  resetManaged?(): void;
  transfer?: (
    input: { kind: 'upload' | 'download'; backendNodeId: number },
    current: () => boolean,
    dispatched: () => void,
  ) => Promise<unknown>;
  captureMeta(): unknown;
  validateCapture?(captureId: string, continuingSwipe?: boolean): Promise<boolean>;
  changed(): void;
}
export type HostedBrowserPage = Page;
type Page = {
  verifiedRootSessionId?: string;
  siteGrant?: 'active' | 'revoked';
  siteOrigin?: string;
  dialogEpoch?: number;
  failedNavigationLease?: string;
  blockedNavigation?: 'browser_page_site_permission_revoked' | 'browser_page_navigation_denied';
  port: BrowserPagePort;
  control: BrowserPageLease;
  lease: BrowserControlLease | null;
  waitingNavigation?: number;
  stopTextWatch?: () => void;
  textChanged?: boolean;
  events: { seq: number; method: string; params: unknown }[];
  sequence: number;
  unwatch?: () => void;
  visible: boolean;
  grantReservation?: string;
  consumedCapture?: string;
  invalidCapture?: string;
  dialog?: {
    dialogRef: string;
    type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
    message?: string;
    origin?: string;
    promptAllowed?: boolean;
    lease: BrowserControlLease;
    navigation: number;
  };
  pressed?: {
    x: number;
    y: number;
    lease: BrowserControlLease;
    navigation: number;
    button?: string;
    modifiers?: number;
    clickCount?: number;
  };
  pointerBusy?: boolean;
  acquiredBefore?: true;
  createdForLease?: BrowserControlLease;
  siteToolLease?: BrowserControlLease;
  creationSelection?: BrowserGrantScope;
  /** Last task to have actually acquired this exact page. Carries no control authority. */
  task?: { runId: string; sequence: number };
};
export interface BrowserGrantScope extends BrowserPageScope {
  generation: number;
  viewSelection: number;
}
export interface BrowserGrantContext {
  selectedScope(): BrowserGrantScope | undefined;
  confirmWebMcp?(origin: string, signal: AbortSignal): Promise<boolean>;
  create(id: string, scope: BrowserPageScope, webMcpOrigin?: string): void | Promise<void>;
  describe(id: string): { title: string; url: string; popupBlocked?: true } | undefined;
  close(id: string): void;
}
type GrantState = 'question' | 'ready' | 'committed' | 'cancelled' | 'expired';
type Grant = {
  requestId: string;
  storeId: string;
  sessionId: string;
  executionId: string;
  taskRunId?: string;
  verifiedRootSessionId?: string;
  browserId: string;
  url: string;
  requireExisting?: true;
  existingPage?: { pageId: string; incarnation: string };
  newPage?: true | 'webMCP';
  state: GrantState;
  page: { kind: 'existing' | 'new'; id?: string; title: string; url: string };
  selection?: BrowserGrantScope;
  binding?: { page: Page; incarnation: string; epoch: number; navigation: number };
  expiresAt: number;
  consumed: boolean;
  creating?: boolean;
  creation?: Promise<void>;
  initializing?: { page: Page; epoch: number };
  receipt?: { executionId: string; authorizationDigest: string };
  timer?: ReturnType<typeof setTimeout>;
};
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const id = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw hostError('page_request_invalid');
  return value as Record<string, unknown>;
}
function http(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
function sameUrl(left: unknown, right: string) {
  return http(left) && new URL(left as string).href === new URL(right).href;
}
/** Only the Main-owned private Service channel calls this host; no renderer endpoint/target/JS input. */
export class NativeBrowserPageHost {
  private readonly pdf = new BrowserPagePdf();
  private taskSequence = 0;
  private readonly pages = new Map<string, Page>();
  private readonly leases = new Map<string, Page>();
  private readonly retiredLeases = new Map<string, { page: Page; lease: BrowserControlLease }>();
  private readonly grants = new Map<string, Grant>();
  // A request's UUIDv7 timestamp fixes its lifetime even after its tombstone is reclaimed.
  private grantClock = Date.now();
  private grantNow() {
    this.grantClock = Math.max(this.grantClock, Date.now());
    return this.grantClock;
  }
  private grantContext?: BrowserGrantContext;
  configureGrantContext(context: BrowserGrantContext) {
    if (this.grantContext)
      for (const grant of this.grants.values()) this.endGrant(grant, 'expired');
    this.grantContext = context;
    return () => {
      if (this.grantContext !== context) return;
      for (const grant of this.grants.values()) this.endGrant(grant, 'expired');
      this.grantContext = undefined;
    };
  }
  private grantResult(grant: Grant) {
    return {
      requestId: grant.requestId,
      state: grant.state,
      page: { ...grant.page },
      url: grant.url,
      ...(grant.requireExisting ? { requireExisting: true } : {}),
      ...(grant.existingPage ? { existingPage: { ...grant.existingPage } } : {}),
      expiresAt: grant.expiresAt,
      consumed: grant.consumed,
    };
  }
  private endGrant(grant: Grant, state: 'cancelled' | 'expired') {
    if (grant.consumed) return;
    if (!['cancelled', 'expired'].includes(grant.state)) grant.state = state;
    clearTimeout(grant.timer);
    const bound = grant.binding,
      page = bound?.page;
    if (!page || !bound) {
      const initializing = grant.initializing;
      if (
        initializing &&
        this.pages.get(initializing.page.port.id) === initializing.page &&
        initializing.page.control.phase === 'human' &&
        !initializing.page.control.retained &&
        initializing.page.control.grantEpoch === initializing.epoch &&
        this.grantContext?.describe(initializing.page.port.id)?.url === ''
      )
        this.grantContext.close(initializing.page.port.id);
      return;
    }
    if (page.grantReservation === grant.requestId) page.grantReservation = undefined;
    const owns =
      page.control.grantSource === grant.requestId && page.control.grantEpoch === bound.epoch;
    const close =
      owns &&
      grant.page.kind === 'new' &&
      page.control.navigation === bound.navigation &&
      this.grantContext?.describe(page.port.id)?.url === '';
    if (owns && page.control.disarm(grant.requestId, bound.epoch)) {
      this.paint(page);
      if (close) this.grantContext?.close(page.port.id);
    }
  }
  private refreshGrant(grant: Grant) {
    if (grant.consumed || ['cancelled', 'expired'].includes(grant.state)) return;
    const selected = this.grantContext?.selectedScope();
    const selectionChanged =
      grant.selection &&
      (!selected ||
        Object.keys(grant.selection).some(
          (key) =>
            selected[key as keyof BrowserGrantScope] !==
            grant.selection![key as keyof BrowserGrantScope],
        ));
    const bound = grant.binding;
    const initializing = grant.initializing;
    const initializationChanged =
      initializing &&
      (this.pages.get(initializing.page.port.id) !== initializing.page ||
        initializing.page.control.grantEpoch !== initializing.epoch ||
        initializing.page.control.phase !== 'human' ||
        initializing.page.control.retained);
    const otherRetained = [...this.pages.values()].some(
      (page) =>
        page !== bound?.page &&
        page.control.retained &&
        page.port.scope.storeId === grant.storeId &&
        page.port.scope.sessionId === grant.sessionId,
    );
    if (
      this.grantNow() >= grant.expiresAt ||
      selectionChanged ||
      initializationChanged ||
      otherRetained ||
      (grant.requireExisting && this.existingGrantFailure(grant)) ||
      (bound &&
        (this.pages.get(bound.page.port.id) !== bound.page ||
          !bound.page.port.alive() ||
          bound.page.control.navigation !== bound.navigation ||
          bound.page.control.grantEpoch !== bound.epoch ||
          bound.page.control.phase !== (grant.state === 'question' ? 'human' : 'armed') ||
          bound.page.grantReservation !== grant.requestId))
    )
      this.endGrant(grant, 'expired');
  }
  private existingGrantFailure(grant: Grant) {
    const bound = grant.binding,
      pageId = grant.page.id,
      current = pageId ? this.pages.get(pageId) : undefined;
    if (!current?.port.alive()) return 'browser_page_existing_missing';
    if (
      !bound ||
      current !== bound.page ||
      current.port.id !== pageId ||
      current.control.binding.incarnation !== bound.incarnation ||
      current.control.binding.pageId !== pageId ||
      current.control.binding.storeId !== grant.storeId ||
      current.control.binding.sessionId !== grant.sessionId ||
      current.port.scope.storeId !== grant.storeId ||
      current.port.scope.sessionId !== grant.sessionId ||
      current.control.navigation !== bound.navigation ||
      !sameUrl(this.grantContext?.describe(current.port.id)?.url, grant.url)
    )
      return 'browser_page_existing_mismatch';
    return undefined;
  }
  private assertExistingGrant(grant: Grant) {
    if (!grant.requireExisting || grant.consumed || grant.state === 'cancelled') return;
    const failure = this.existingGrantFailure(grant);
    if (!failure) return;
    this.endGrant(grant, 'expired');
    throw hostError(failure);
  }
  private async grantRequest(
    input: Record<string, unknown>,
    boundary: DispatchBoundary,
    signal?: AbortSignal,
  ) {
    if (!uuid(input.requestId)) throw hostError('page_request_invalid');
    for (const grant of this.grants.values()) this.refreshGrant(grant);
    let grant = this.grants.get(input.requestId);
    if (input.op === 'prepareGrant') {
      if (
        (input.taskRunId !== undefined && !id(input.taskRunId)) ||
        (input.verifiedRootSessionId !== undefined &&
          (!id(input.verifiedRootSessionId) ||
            !input.taskRunId ||
            input.verifiedRootSessionId === input.sessionId)) ||
        !['storeId', 'sessionId', 'executionId', 'browserId'].every((key) => id(input[key])) ||
        !http(input.url) ||
        (input.requireExisting !== undefined && input.requireExisting !== true) ||
        (input.newPage !== undefined &&
          ((input.newPage !== true && input.newPage !== 'webMCP') ||
            input.requireExisting === true)) ||
        (input.newPage === 'webMCP' &&
          (!input.taskRunId || input.verifiedRootSessionId !== undefined)) ||
        (input.existingPage !== undefined &&
          (input.requireExisting !== true ||
            !record(input.existingPage) ||
            Object.keys(input.existingPage as object)
              .sort()
              .join(',') !== 'incarnation,pageId' ||
            !id((input.existingPage as Record<string, unknown>).pageId) ||
            !uuid((input.existingPage as Record<string, unknown>).incarnation))) ||
        (input.requireExisting === true && input.existingPage === undefined)
      )
        throw hostError('page_request_invalid');
      if (grant) {
        if (
          ['storeId', 'sessionId', 'executionId', 'browserId', 'url'].some(
            (key) => grant![key as 'url'] !== input[key],
          ) ||
          grant.taskRunId !== input.taskRunId ||
          grant.verifiedRootSessionId !== input.verifiedRootSessionId ||
          grant.requireExisting !== input.requireExisting ||
          grant.newPage !== input.newPage ||
          grant.existingPage?.pageId !==
            (input.existingPage as typeof grant.existingPage)?.pageId ||
          grant.existingPage?.incarnation !==
            (input.existingPage as typeof grant.existingPage)?.incarnation
        )
          throw hostError('browser_page_grant_intent_conflict');
        this.assertExistingGrant(grant);
        return this.grantResult(grant);
      }
      if (!this.grantContext) throw hostError('browser_page_grant_unavailable');
      const now = this.grantNow();
      const issuedAt = Number.parseInt(input.requestId.replaceAll('-', '').slice(0, 12), 16);
      if (input.requestId[14] !== '7' || issuedAt > now) throw hostError('page_request_invalid');
      const expiresAt = issuedAt + 10 * 60 * 1000;
      if (expiresAt <= now) throw hostError('browser_page_grant_expired');
      // Keep exact results and intent conflicts for the entire retry window. Never
      // evict an in-flight creator: its cleanup still owns the original page.
      for (const [requestId, prior] of this.grants) {
        if (
          prior.expiresAt <= now &&
          !prior.creating &&
          (prior.consumed || ['cancelled', 'expired'].includes(prior.state))
        )
          this.grants.delete(requestId);
      }
      if (this.grants.size >= 128) throw hostError('browser_page_grant_capacity');
      if (
        [...this.grants.values()].some(
          (prior) =>
            !prior.consumed &&
            !['cancelled', 'expired'].includes(prior.state) &&
            prior.storeId === input.storeId &&
            prior.sessionId === input.sessionId,
        )
      )
        throw hostError('browser_page_grant_pending');
      const owned = [...this.pages.values()].filter(
        (page) =>
          page.port.alive() &&
          page.port.scope.storeId === input.storeId &&
          page.port.scope.sessionId === input.sessionId,
      );
      const armed = owned.filter(
        (page) =>
          page.control.phase === 'armed' &&
          page.control.grantSource === 'manual' &&
          !page.grantReservation,
      );
      if (owned.some((page) => page.control.retained && !armed.includes(page)))
        throw hostError('browser_session_page_already_bound');
      const selected = this.grantContext.selectedScope();
      // A verified parent can present the child request. Pages and leases still belong to the child.
      const existingPage = input.existingPage as Grant['existingPage'];
      if (
        !existingPage &&
        !armed.length &&
        (!selected ||
          selected.storeId !== input.storeId ||
          (selected.sessionId !== input.sessionId &&
            selected.sessionId !== input.verifiedRootSessionId))
      )
        throw hostError('browser_page_scope_denied');
      const matches = owned.filter((page) =>
        sameUrl(this.grantContext?.describe(page.port.id)?.url, String(input.url)),
      );
      if (!input.newPage && !existingPage && matches.length > 1)
        throw hostError('browser_page_existing_ambiguous');
      const blank = owned.filter((page) => {
        const url = this.grantContext?.describe(page.port.id)?.url;
        return (
          !page.acquiredBefore &&
          page.lease === null &&
          page.control.navigation === 0 &&
          ['human', 'armed'].includes(page.control.phase) &&
          !page.grantReservation &&
          (url === '' || url === 'about:blank')
        );
      });
      const target = input.newPage
        ? undefined
        : existingPage
          ? owned.find((page) => page.port.id === existingPage.pageId)
          : (matches[0] ?? (blank.length === 1 ? blank[0] : undefined));
      // A plain URL can match a user-owned page after manual navigation.
      // Once a page has been acquired before, a new URL-only grant must not
      // silently reclaim it. The exact retained identity is required unless
      // the user explicitly armed that page again in the native client.
      if (
        target?.acquiredBefore &&
        target.control.phase === 'human' &&
        !existingPage &&
        !armed.includes(target)
      )
        throw hostError('browser_page_existing_mismatch');
      const detail = target && this.grantContext.describe(target.port.id);
      if (input.requireExisting) {
        if (!target) throw hostError('browser_page_existing_missing');
        if (
          target.control.binding.incarnation !== existingPage!.incarnation ||
          !sameUrl(detail?.url, String(input.url))
        )
          throw hostError('browser_page_existing_mismatch');
      }
      grant = {
        requestId: input.requestId,
        storeId: String(input.storeId),
        sessionId: String(input.sessionId),
        executionId: String(input.executionId),
        ...(input.taskRunId ? { taskRunId: String(input.taskRunId) } : {}),
        ...(input.verifiedRootSessionId
          ? { verifiedRootSessionId: String(input.verifiedRootSessionId) }
          : {}),
        browserId: String(input.browserId),
        url: String(input.url),
        ...(input.newPage === true || input.newPage === 'webMCP'
          ? { newPage: input.newPage as true | 'webMCP' }
          : {}),
        ...(input.requireExisting ? { requireExisting: true } : {}),
        ...(existingPage ? { existingPage: { ...existingPage } } : {}),
        state: target && armed.includes(target) ? 'ready' : 'question',
        consumed: false,
        page: target
          ? {
              kind: 'existing',
              id: target.port.id,
              title: detail?.title.slice(0, 512) ?? nativeText('webPage'),
              url: detail?.url.slice(0, 8192) ?? '',
            }
          : { kind: 'new', title: nativeText('newPage'), url: '' },
        ...(!existingPage && selected ? { selection: { ...selected } } : {}),
        ...(target
          ? {
              binding: {
                page: target,
                incarnation: target.control.binding.incarnation,
                epoch: target.control.grantEpoch,
                navigation: target.control.navigation,
              },
            }
          : {}),
        expiresAt,
      };
      if (target) target.grantReservation = grant.requestId;
      this.grants.set(grant.requestId, grant);
      const pending = grant;
      grant.timer = setTimeout(() => this.endGrant(pending, 'expired'), expiresAt - now);
      grant.timer.unref();
      return this.grantResult(grant);
    }
    if (!grant) throw hostError('browser_page_grant_unavailable');
    if (input.op === 'inspectGrant') return this.grantResult(grant);
    if (input.op === 'cancelGrant') {
      this.endGrant(grant, 'cancelled');
      return this.grantResult(grant);
    }
    const dispatched =
      input.executionId === grant.executionId &&
      typeof input.authorizationDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(input.authorizationDigest);
    if (!dispatched) throw hostError('page_request_invalid');
    const receipt = {
      executionId: input.executionId as string,
      authorizationDigest: input.authorizationDigest as string,
    };
    if (grant.receipt && JSON.stringify(grant.receipt) !== JSON.stringify(receipt))
      throw hostError('browser_page_grant_receipt_conflict');
    this.assertExistingGrant(grant);
    if (grant.state !== 'question') return this.grantResult(grant);
    if (grant.creation) {
      boundary.kind = 'effect_unknown';
      await grant.creation;
      return this.grantResult(grant);
    }
    grant.receipt = receipt;
    const pending = grant,
      context = this.grantContext;
    grant.creation = (async () => {
      let page = pending.binding?.page;
      if (!page) {
        const pageId = `browser-${randomUUID()}`;
        pending.creating = true;
        try {
          const webMcpOrigin =
            pending.newPage === 'webMCP' ? new URL(pending.url).origin : undefined;
          if (webMcpOrigin) {
            const expires = AbortSignal.timeout(Math.max(1, pending.expiresAt - this.grantNow()));
            const stop = signal ? AbortSignal.any([signal, expires]) : expires;
            const selected = context?.selectedScope();
            if (
              !selected ||
              pending.sessionId !== selected.sessionId ||
              pending.storeId !== selected.storeId ||
              !(await context?.confirmWebMcp?.(webMcpOrigin, stop))
            )
              throw hostError('browser_page_webmcp_declined');
            this.refreshGrant(pending);
            const now = context?.selectedScope();
            if (
              stop.aborted ||
              !now ||
              now.generation !== selected.generation ||
              now.viewSelection !== selected.viewSelection ||
              now.sessionId !== selected.sessionId ||
              now.storeId !== selected.storeId ||
              this.grantContext !== context ||
              pending.state !== 'question'
            )
              throw hostError('browser_page_grant_changed');
          }
          let ready: void | Promise<void>;
          try {
            boundary.kind = 'effect_unknown';
            ready = context!.create(
              pageId,
              {
                storeId: pending.storeId,
                sessionId: pending.sessionId,
              },
              webMcpOrigin,
            );
          } finally {
            const allocated = this.pages.get(pageId);
            if (allocated)
              pending.initializing = { page: allocated, epoch: allocated.control.grantEpoch };
          }
          await ready;
          page = this.pages.get(pageId);
          this.refreshGrant(pending);
          if (this.grantContext !== context || pending.state !== 'question')
            throw hostError('browser_page_grant_changed');
          if (
            !page?.port.alive() ||
            page !== pending.initializing?.page ||
            page.control.phase !== 'human' ||
            page.control.retained ||
            page.control.grantEpoch !== pending.initializing.epoch ||
            page.port.scope.storeId !== pending.storeId ||
            page.port.scope.sessionId !== pending.sessionId
          )
            throw hostError('browser_page_grant_create_failed');
          pending.page.id = pageId;
        } catch (error) {
          this.endGrant(pending, 'expired');
          throw error;
        } finally {
          pending.creating = false;
        }
      }
      this.assertExistingGrant(pending);
      boundary.kind = 'effect_unknown';
      page.control.arm(page.port.scope, pending.requestId);
      page.grantReservation = pending.requestId;
      pending.binding = {
        page,
        incarnation: page.control.binding.incarnation,
        epoch: page.control.grantEpoch,
        navigation: page.control.navigation,
      };
      pending.initializing = undefined;
      pending.state = 'committed';
      this.paint(page);
    })();
    await grant.creation;
    return this.grantResult(grant);
  }
  add(port: BrowserPagePort) {
    if (this.pages.has(port.id)) throw hostError('browser_page_already_exists');
    const page: Page = {
      port,
      control: new BrowserPageLease({ ...port.scope, pageId: port.id, incarnation: randomUUID() }),
      lease: null,
      events: [],
      sequence: 0,
      visible: false,
    };
    this.pages.set(port.id, page);
    return () => {
      page.control.fail();
      page.port.resetManaged?.();
      page.unwatch?.();
      for (const [leaseId, owner] of this.leases)
        if (owner === page) {
          if (page.lease?.id === leaseId) {
            this.retiredLeases.set(leaseId, { page, lease: page.lease });
            if (this.retiredLeases.size > 128)
              this.retiredLeases.delete(this.retiredLeases.keys().next().value!);
          }
          this.leases.delete(leaseId);
        }
      page.events = [];
      page.dialog = undefined;
      page.pressed = undefined;
      page.consumedCapture = undefined;
      page.invalidCapture = undefined;
      this.paint(page);
      if (this.pages.get(port.id) === page) this.pages.delete(port.id);
    };
  }
  private paint(page: Page) {
    page.port.decorate({
      agent: page.control.phase === 'agent',
      visible: page.visible,
      navigation: page.control.navigation,
      cursor: page.control.cursor,
    });
    page.port.changed();
  }
  private watch(page: Page) {
    const lease = page.lease;
    page.unwatch?.();
    page.textChanged = false;
    const detach = page.port.onEvent((method, params, sessionId) => {
      // AX notifications can include page data and arrive in bursts. Only
      // forward a coalesced hint, never the nodes or their field values.
      if (
        page.lease === lease &&
        !sessionId &&
        (method === 'Accessibility.nodesUpdated' || method === 'Accessibility.loadComplete')
      ) {
        page.textChanged = true;
        return;
      }
      if (
        page.lease !== lease ||
        sessionId ||
        (!method.startsWith('Page.') &&
          ![
            'DOM.documentUpdated',
            'Runtime.executionContextCreated',
            'Runtime.executionContextDestroyed',
            'Runtime.executionContextsCleared',
          ].includes(method))
      )
        return;
      if (method === 'Page.javascriptDialogOpening' && params && typeof params === 'object') {
        page.dialogEpoch = (page.dialogEpoch ?? 0) + 1;
        const type = (params as Record<string, unknown>).type;
        const { message, defaultPrompt, url } = params as Record<string, unknown>;
        const promptAllowed =
          type === 'prompt' &&
          typeof message === 'string' &&
          !!message.trim() &&
          message.length <= 512 &&
          (defaultPrompt === '' || defaultPrompt === undefined) &&
          !/password|passcode|sign[ -]?in|login|verif|code|token|secret|credential|otp|auth|payment|\bpin\b|密码|登录|验证|授权|秘钥|密钥|支付|口令|验证码/iu.test(
            message.normalize('NFKC'),
          );
        page.dialog =
          lease && ['alert', 'confirm', 'prompt', 'beforeunload'].includes(String(type))
            ? {
                dialogRef: randomUUID(),
                type: type as 'alert' | 'confirm' | 'prompt' | 'beforeunload',
                ...(type === 'confirm' && typeof message === 'string' && message.length <= 4096
                  ? {
                      message,
                      ...(typeof url === 'string' && http(url)
                        ? { origin: new URL(url).origin }
                        : {}),
                    }
                  : {}),
                ...(type === 'prompt' ? { promptAllowed } : {}),
                lease,
                navigation: page.control.navigation,
              }
            : undefined;
      } else if (method === 'Page.javascriptDialogClosed') page.dialog = undefined;
      const event = {
        seq: ++page.sequence,
        method,
        params:
          method === 'Page.javascriptDialogOpening'
            ? { type: page.dialog?.type }
            : method === 'Page.javascriptDialogClosed'
              ? { result: (params as { result?: unknown })?.result === true }
              : params,
      };
      if (
        page.events.length >= 128 ||
        Buffer.byteLength(JSON.stringify([...page.events, event])) > 512 * 1024
      ) {
        this.fail(page.port.id);
        return;
      }
      page.events.push(event);
    });
    page.unwatch = () => {
      page.waitingNavigation = undefined;
      page.stopTextWatch?.();
      page.stopTextWatch = undefined;
      detach();
    };
  }
  documentCommitted(id: string) {
    const page = this.pages.get(id);
    if (page) page.blockedNavigation = undefined;
  }
  navigationBlocked(id: string) {
    const page = this.pages.get(id);
    if (page?.lease && page.control.phase === 'agent')
      page.blockedNavigation =
        page.siteGrant === 'revoked'
          ? 'browser_page_site_permission_revoked'
          : 'browser_page_navigation_denied';
  }
  allowsNavigation(id: string, url: string) {
    const page = this.pages.get(id);
    if (!page?.lease || page.control.phase === 'human' || !page.siteGrant) return true;
    return page.siteGrant !== 'revoked' && http(url);
  }
  state(id: string) {
    const page = this.pages.get(id);
    return page
      ? {
          sessionId: page.port.scope.sessionId,
          phase: page.control.phase,
          ...(page.control.phase === 'agent' && page.waitingNavigation === page.control.navigation
            ? { waitingForText: true as const }
            : {}),
          incarnation: page.control.binding.incarnation,
          navigation: page.control.navigation,
          ...(page.lease ? { browserId: page.lease.browserId } : {}),
          ...(page.task ? { task: page.task } : {}),
        }
      : undefined;
  }
  retained(id: string) {
    return this.pages.get(id)?.control.retained === true;
  }
  arm(id: string, scope: BrowserPageScope) {
    const page = this.pages.get(id);
    if (!page?.port.alive()) throw hostError('browser_page_unavailable');
    if (
      [...this.pages.values()].some(
        (other) =>
          other !== page &&
          other.control.retained &&
          other.port.scope.storeId === scope.storeId &&
          other.port.scope.sessionId === scope.sessionId,
      )
    )
      throw hostError('browser_session_page_already_bound');
    if (
      page.control.phase === 'armed' &&
      page.port.scope.storeId === scope.storeId &&
      page.port.scope.sessionId === scope.sessionId
    ) {
      if (!page.control.disarm()) page.control.fail();
    } else page.control.arm(scope);
    page.grantReservation = undefined;
    this.paint(page);
  }
  present(id: string, visible: boolean) {
    const page = this.pages.get(id);
    if (!page || page.visible === visible) return;
    page.visible = visible;
    this.paint(page);
  }
  navigate(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    page.control.navigate();
    page.port.resetManaged?.();
    page.consumedCapture = undefined;
    page.invalidCapture = undefined;
    page.dialog = undefined;
    page.pressed = undefined;
    this.paint(page);
  }
  fail(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    page.control.fail();
    page.port.resetManaged?.();
    page.dialog = undefined;
    page.unwatch?.();
    this.paint(page);
  }
  private destroyedLease(input: Record<string, unknown>) {
    const retired =
      typeof input.leaseId === 'string' ? this.retiredLeases.get(input.leaseId) : undefined;
    // Unregister alone is not destruction. Main's original port retains the exact
    // WebContents identity; replacement pages and merely detached views cannot qualify.
    if (!retired || retired.page.lease !== retired.lease) return;
    try {
      if (retired.page.port.alive() === false) return retired;
    } catch {}
    return;
  }
  private own(input: Record<string, unknown>) {
    const page = typeof input.leaseId === 'string' ? this.leases.get(input.leaseId) : undefined;
    if (!page || page.lease?.id !== input.leaseId || !page.port.alive())
      throw hostError(
        this.destroyedLease(input) ? 'browser_page_closed' : 'browser_page_lease_stale',
      );
    return page;
  }
  private result(page: Page) {
    return {
      leaseId: page.lease!.id,
      pageId: page.port.id,
      incarnation: page.control.binding.incarnation,
      navigation: page.control.navigation,
    };
  }
  private pageState(page: Page) {
    const detail = this.grantContext?.describe(page.port.id);
    if (
      !detail ||
      typeof detail.url !== 'string' ||
      typeof detail.title !== 'string' ||
      detail.title.length > 128
    )
      throw hostError('browser_page_state_invalid');
    const url = detail.url === '' ? 'about:blank' : detail.url;
    if (url !== 'about:blank' && !http(url)) throw hostError('browser_page_state_invalid');
    return { url, title: detail.title, ...(detail.popupBlocked ? { popupBlocked: true } : {}) };
  }
  private retainedPageState(input: Record<string, unknown>) {
    if (!id(input.storeId) || !id(input.sessionId) || !id(input.pageId) || !uuid(input.incarnation))
      throw hostError('page_request_invalid');
    const page = this.pages.get(input.pageId);
    if (!page?.port.alive()) throw hostError('browser_page_existing_missing');
    const { binding, phase, retained } = page.control;
    if (
      page.port.scope.storeId !== input.storeId ||
      page.port.scope.sessionId !== input.sessionId ||
      binding.storeId !== input.storeId ||
      binding.sessionId !== input.sessionId ||
      binding.pageId !== input.pageId ||
      binding.incarnation !== input.incarnation ||
      page.lease !== null ||
      page.grantReservation ||
      retained ||
      (phase !== 'human' && phase !== 'armed')
    )
      throw hostError('browser_page_existing_mismatch');
    const { url, title } = this.pageState(page);
    if (!http(url)) throw hostError('browser_page_state_invalid');
    return {
      storeId: input.storeId,
      sessionId: input.sessionId,
      pageId: binding.pageId,
      incarnation: binding.incarnation,
      url,
      title,
    };
  }

  private async dialog(
    page: Page,
    lease: BrowserControlLease,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    boundary?: DispatchBoundary,
  ) {
    if (!uuid(input.dialogRef) || !['accept', 'dismiss'].includes(String(input.response)))
      throw hostError('browser_page_dialog_invalid');
    const dialog = page.dialog;
    if (
      !dialog ||
      dialog.dialogRef !== input.dialogRef ||
      dialog.type === 'beforeunload' ||
      (input.value !== undefined &&
        (dialog.type !== 'prompt' ||
          input.response !== 'accept' ||
          typeof input.value !== 'string' ||
          input.value.length > 512 ||
          /\p{Cc}/u.test(input.value))) ||
      (dialog.type === 'prompt' &&
        input.response === 'accept' &&
        (!dialog.promptAllowed || typeof input.value !== 'string')) ||
      dialog.lease !== lease ||
      dialog.navigation !== page.control.navigation ||
      page.control.phase !== 'agent' ||
      signal?.aborted
    )
      throw hostError('browser_page_dialog_stale');
    const done = page.control.dispatch(lease);
    page.dialog = undefined;
    try {
      if (boundary) boundary.kind = 'effect_unknown';
      await page.port.send('Page.handleJavaScriptDialog', {
        accept: input.response === 'accept',
        ...(typeof input.value === 'string' ? { promptText: input.value } : {}),
      });
      if (
        signal?.aborted ||
        this.pages.get(page.port.id) !== page ||
        page.lease !== lease ||
        !page.control.matches(lease) ||
        page.control.phase !== 'agent' ||
        page.control.navigation !== dialog.navigation ||
        page.dialog
      )
        throw hostError('browser_page_dialog_stale');
      // A semantic click can have opened its dialog on mousedown. Complete that
      // exact held button only while this lease/document still owns the page.
      // A coordinate action has its own remaining moves and guarded release.
      const pressed = page.pressed;
      if (pressed && !page.dialog && !page.pointerBusy) {
        if (
          pressed.lease !== lease ||
          pressed.navigation !== page.control.navigation ||
          !page.control.matches(lease) ||
          page.control.phase !== 'agent'
        )
          throw hostError('browser_page_dialog_stale');
        page.pressed = undefined;
        await page.port.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: pressed.x,
          y: pressed.y,
          button: pressed.button ?? 'left',
          ...(pressed.modifiers !== undefined ? { modifiers: pressed.modifiers } : {}),
          buttons: 0,
          clickCount: pressed.clickCount ?? 1,
        });
      }
      return { handled: true };
    } catch {
      done(false);
      page.control.fail();
      this.paint(page);
      throw hostError('browser_page_dialog_outcome_unknown');
    } finally {
      done();
    }
  }
  async request(value: unknown, signal?: AbortSignal): Promise<unknown> {
    return (await this.checkedResponse(value, signal)).value;
  }
  /** Trusted paired HTTP response; serialized and bounded by the same dispatch proof as request(). */
  async requestSerialized(value: unknown, signal?: AbortSignal): Promise<string> {
    return (await this.checkedResponse(value, signal)).body;
  }
  private async checkedResponse(value: unknown, signal?: AbortSignal) {
    const input = record(value);
    const boundary: DispatchBoundary = { kind: 'not_dispatched' };
    try {
      signal?.throwIfAborted();
      const result = await this.dispatchRequest(input, signal, boundary);
      const body = JSON.stringify({ ok: true, value: result });
      const maximum =
        ['pagePdf', 'pageImage', 'pageTransfer'].includes(String(input.op)) ||
        (input.op === 'cdp' && input.method === 'Page.captureScreenshot')
          ? 6 * 1024 * 1024
          : input.op === 'cdp' && input.method === 'Accessibility.getFullAXTree'
            ? 2 * 1024 * 1024
            : 512 * 1024;
      if (Buffer.byteLength(body) > maximum) throw hostError('browser_page_response_limit');
      return { value: result, body };
    } catch (cause) {
      // Foreign errors cannot mint Host codes or claim that dispatch never happened.
      const error = this.destroyedLease(input)
        ? hostError('browser_page_closed')
        : cause instanceof Error && localErrors.has(cause)
          ? cause
          : hostError('browser_page_request_failed');
      failures.set(error, { ...failureBinding(input), kind: boundary.kind });
      throw error;
    }
  }
  private async dispatchRequest(
    input: Record<string, unknown>,
    signal: AbortSignal | undefined,
    boundary: DispatchBoundary,
  ): Promise<unknown> {
    const fields: Record<string, readonly string[]> = {
      clearSiteGrants: ['storeId', 'sessionId'],
      prepareGrant: [
        'requestId',
        'taskRunId',
        'verifiedRootSessionId',
        'storeId',
        'sessionId',
        'executionId',
        'browserId',
        'url',
        'requireExisting',
        'existingPage',
        'newPage',
      ],
      inspectGrant: ['requestId'],
      commitGrant: ['requestId', 'executionId', 'authorizationDigest', 'allSites'],
      cancelGrant: ['requestId'],
      acquire: ['storeId', 'sessionId', 'executionId', 'browserId', 'grantId', 'grantExecutionId'],
      cdp: ['leaseId', 'method', 'params', 'sessionId', 'expectedNavigation'],
      pageState: ['leaseId'],
      pageIdle: ['leaseId', 'expectedNavigation'],
      closeOwnedTab: ['leaseId', 'expectedNavigation'],
      pageWebMcp: ['leaseId', 'expectedNavigation'],
      pageManagement: ['leaseId', 'expectedNavigation', 'request'],
      pagePdf: ['leaseId', 'expectedNavigation'],
      pageImage: ['leaseId', 'expectedNavigation', 'kind', 'format', 'quality'],
      pageTransfer: ['leaseId', 'expectedNavigation', 'kind', 'backendNodeId'],
      retainedPageState: ['storeId', 'sessionId', 'pageId', 'incarnation'],
      navigate: ['leaseId', 'url', 'expectedPage', 'allSites'],
      confirm: ['leaseId'],
      revoke: ['leaseId'],
      resume: ['leaseId'],
      release: ['leaseId', 'pause', 'channelRevoked'],
      events: ['leaseId', 'after', 'watchNavigation'],
      capture: ['leaseId'],
      captureMeta: ['leaseId'],
      pointer: ['leaseId', 'captureId', 'kind', 'from', 'to', 'steps', 'durationMs'],
      dialogs: ['leaseId'],
      dialog: ['leaseId', 'dialogRef', 'response', 'value'],
    };
    if (
      typeof input.op !== 'string' ||
      !fields[input.op] ||
      Object.keys(input).some((key) => key !== 'op' && !fields[input.op as string]!.includes(key))
    )
      throw hostError('page_request_invalid');
    if (['prepareGrant', 'inspectGrant', 'commitGrant', 'cancelGrant'].includes(input.op)) {
      return this.grantRequest(input, boundary, signal);
    }
    if (input.op === 'clearSiteGrants') {
      if (!id(input.storeId) || !id(input.sessionId)) throw hostError('page_request_invalid');
      for (const grant of this.grants.values()) {
        if (
          !grant.consumed &&
          grant.storeId === input.storeId &&
          (grant.sessionId === input.sessionId || grant.verifiedRootSessionId === input.sessionId)
        )
          this.endGrant(grant, 'cancelled');
      }
      for (const page of this.pages.values()) {
        if (
          page.siteGrant &&
          page.port.scope.storeId === input.storeId &&
          (page.port.scope.sessionId === input.sessionId ||
            page.verifiedRootSessionId === input.sessionId)
        ) {
          page.siteGrant = 'revoked';
          page.port.resetManaged?.();
        }
      }
      return { cleared: true };
    }
    if (input.op === 'retainedPageState') return this.retainedPageState(input);
    if (input.op === 'acquire') {
      if (
        Object.keys(input).some(
          (key) =>
            ![
              'op',
              'storeId',
              'sessionId',
              'executionId',
              'browserId',
              'grantId',
              'grantExecutionId',
            ].includes(key),
        ) ||
        !['storeId', 'sessionId', 'executionId', 'browserId'].every(
          (key) =>
            typeof input[key] === 'string' &&
            (input[key] as string).length > 0 &&
            (input[key] as string).length <= 128,
        )
      )
        throw hostError('page_request_invalid');
      let grant: Grant | undefined;
      if (input.grantId !== undefined) {
        if (!uuid(input.grantId) || !id(input.grantExecutionId))
          throw hostError('page_request_invalid');
        grant = this.grants.get(input.grantId);
        if (grant) this.refreshGrant(grant);
        if (grant?.consumed) throw hostError('browser_page_grant_consumed');
        if (grant) this.assertExistingGrant(grant);
        if (
          !grant ||
          !['ready', 'committed'].includes(grant.state) ||
          grant.storeId !== input.storeId ||
          grant.sessionId !== input.sessionId ||
          grant.browserId !== input.browserId ||
          grant.executionId !== input.grantExecutionId
        )
          throw hostError('browser_page_grant_changed');
      } else if (input.grantExecutionId !== undefined) throw hostError('page_request_invalid');
      const found = grant
        ? [grant.binding!.page]
        : [...this.pages.values()].filter(
            (page) =>
              page.port.scope.storeId === input.storeId &&
              page.port.scope.sessionId === input.sessionId &&
              page.control.phase === 'armed' &&
              page.control.grantSource === 'manual' &&
              !page.grantReservation,
          );
      if (found.length !== 1) throw hostError('browser_page_explicit_grant_required');
      const page = found[0]!;
      if (grant) {
        grant.consumed = true;
        grant.state = 'committed';
        clearTimeout(grant.timer);
        page.grantReservation = undefined;
      }
      boundary.kind = 'effect_unknown';
      page.lease = page.control.acquire(
        page.port.scope,
        input.browserId as string,
        input.executionId as string,
      );
      page.blockedNavigation = undefined;
      page.verifiedRootSessionId = grant?.verifiedRootSessionId;
      // Old peers may still include allSites. Only the approved origin is active.
      page.siteGrant = grant ? 'active' : undefined;
      page.siteOrigin = grant ? new URL(grant.url).origin : undefined;
      page.createdForLease =
        grant?.newPage && grant.page.kind === 'new' && !page.acquiredBefore
          ? page.lease
          : undefined;
      page.siteToolLease = grant?.newPage === 'webMCP' ? page.createdForLease : undefined;
      page.creationSelection = page.createdForLease ? grant?.selection : undefined;
      page.acquiredBefore = true;
      this.leases.set(page.lease.id, page);
      const acquired = page.lease;
      try {
        await page.port.attach();
        if (!page.control.matches(acquired) || page.control.phase !== 'acquiring')
          throw hostError('browser_page_lease_stale');
        const existingFailure = grant?.requireExisting
          ? this.existingGrantFailure(grant)
          : undefined;
        if (existingFailure) throw hostError(existingFailure);
        page.task = grant?.taskRunId
          ? { runId: grant.taskRunId, sequence: ++this.taskSequence }
          : undefined;
        this.watch(page);
        this.paint(page);
        return this.result(page);
      } catch (error) {
        page.control.fail();
        this.paint(page);
        throw error;
      }
    }
    const destroyed = this.destroyedLease(input);
    if (destroyed && (input.op === 'revoke' || input.op === 'release')) {
      const closure = {
        kind: 'page_destroyed',
        leaseId: destroyed.lease.id,
        pageId: destroyed.lease.binding.pageId,
        incarnation: destroyed.lease.binding.incarnation,
      };
      if (input.op === 'revoke') return { revoked: true, closure };
      const idle = await destroyed.page.control.waitIdle();
      signal?.throwIfAborted();
      return {
        confirmed: idle && input.channelRevoked === true && input.pause !== true,
        detached: true,
        closure,
      };
    }
    const page = this.own(input),
      lease = page.lease!;
    if (
      input.op === 'pagePdf' ||
      input.op === 'pageImage' ||
      input.op === 'pageTransfer' ||
      input.op === 'pageIdle' ||
      input.op === 'pageManagement' ||
      input.op === 'closeOwnedTab' ||
      input.op === 'pageWebMcp'
    ) {
      const navigation = input.expectedNavigation;
      if (typeof navigation !== 'number' || !Number.isSafeInteger(navigation) || navigation < 0)
        throw hostError('page_request_invalid');
      const epoch = page.dialogEpoch,
        origin = page.siteOrigin;
      let url: string | undefined;
      const verify = () => {
        signal?.throwIfAborted();
        const detail = this.pageState(page);
        if (
          this.pages.get(page.port.id) !== page ||
          !page.port.alive() ||
          page.lease !== lease ||
          !page.control.matches(lease) ||
          page.control.phase !== 'agent'
        )
          throw hostError('browser_page_lease_stale');
        if (
          page.siteGrant !== 'active' ||
          !origin ||
          origin !== page.siteOrigin ||
          !http(detail.url) ||
          new URL(detail.url).origin !== origin
        )
          throw hostError('browser_page_site_permission_revoked');
        if (
          page.dialog ||
          epoch !== page.dialogEpoch ||
          page.pointerBusy ||
          page.pressed ||
          detail.popupBlocked
        )
          throw hostError(
            input.op === 'pagePdf'
              ? 'browser_page_pdf_blocked'
              : 'browser_page_observation_changed',
          );
        if (
          page.blockedNavigation ||
          page.failedNavigationLease === lease.id ||
          page.control.navigation !== navigation ||
          (url !== undefined && url !== detail.url)
        )
          throw hostError('browser_page_observation_changed');
        url = detail.url;
      };
      if (input.op !== 'pagePdf') {
        verify();
        const read = page.control.observe(lease);
        try {
          const current = () => {
            try {
              verify();
              return read.current();
            } catch {
              return false;
            }
          };
          const originalSelection = () => {
            const selection = this.grantContext?.selectedScope(),
              expected = page.creationSelection;
            return (
              !!selection &&
              !!expected &&
              page.createdForLease === lease &&
              selection.storeId === expected.storeId &&
              selection.sessionId === expected.sessionId &&
              selection.generation === expected.generation &&
              selection.viewSelection === expected.viewSelection
            );
          };
          const siteToolAllowed = () => page.siteToolLease === lease && originalSelection();
          if (input.op === 'pageManagement') {
            const request = record(input.request);
            const method = request.action;
            // A native confirmation can outlive the session that opened it.
            // Keep the same selection check through dispatch, receipt and teardown.
            const valid = () =>
              current() &&
              originalSelection() &&
              (method === 'windowNew' || method === 'tabKeep' || page.siteToolLease === lease);
            if (
              !page.port.manage ||
              !page.task ||
              page.verifiedRootSessionId ||
              !origin ||
              !valid()
            )
              throw hostError('browser_page_surface_blocked');
            let sent = false;
            const mark = () => {
              verify();
              if (!valid() || sent) throw hostError('browser_page_read_stale');
              sent = true;
              boundary.kind = 'effect_unknown';
            };
            const value = await page.port
              .manage(request, origin, valid, mark, signal ?? AbortSignal.timeout(60000))
              .catch((error) => {
                if (sent) throw hostError('browser_page_operation_unconfirmed');
                const reason = error instanceof Error ? error.message : '';
                if (
                  [
                    'browser_page_surface_declined',
                    'browser_page_background_required',
                    'browser_page_webmcp_denied',
                    'browser_page_webmcp_handle_invalid',
                    'browser_page_webmcp_arguments_invalid',
                    'browser_page_webmcp_unavailable',
                    'browser_page_webmcp_interrupted',
                  ].includes(reason)
                )
                  throw hostError(reason);
                throw hostError('browser_page_surface_blocked');
              });
            if (!valid()) throw hostError('browser_page_observation_changed');
            return { value, navigation };
          }
          if (input.op === 'closeOwnedTab') {
            if (
              !page.port.closeOwnedTab ||
              page.createdForLease !== lease ||
              !page.task ||
              !origin ||
              !current()
            )
              throw hostError('browser_tab_close_blocked');
            const accepted = await page.port.closeOwnedTab(
              origin,
              current,
              () => {
                verify();
                if (page.createdForLease !== lease || !read.current())
                  throw hostError('browser_tab_close_blocked');
                delete page.createdForLease;
                boundary.kind = 'effect_unknown';
              },
              signal ?? AbortSignal.timeout(30000),
            );
            if (!accepted) throw hostError('browser_tab_close_cancelled');
            if (boundary.kind !== 'effect_unknown' || this.destroyedLease(input)?.lease !== lease)
              throw hostError('browser_tab_close_unconfirmed');
            return {
              closure: {
                kind: 'page_destroyed',
                leaseId: lease.id,
                pageId: lease.binding.pageId,
                incarnation: lease.binding.incarnation,
              },
            };
          }
          if (input.op === 'pageWebMcp') {
            if (!page.port.webMcp || !current()) throw hostError('browser_page_read_stale');
            boundary.kind = 'read_failed';
            const enabled = siteToolAllowed();
            const valid = () => current() && (!enabled || siteToolAllowed());
            const value = await page.port.webMcp(
              valid,
              signal ?? AbortSignal.timeout(5000),
              enabled,
            );
            if (!valid()) throw hostError('browser_page_read_stale');
            return { value, navigation, url };
          }
          if (input.op === 'pageIdle') {
            if (!page.port.idle || !current()) throw hostError('browser_page_read_stale');
            boundary.kind = 'read_failed';
            return { navigation, idle: page.port.idle() };
          }
          if (input.op === 'pageImage') {
            const options = pageImageOptions(input);
            if (!options) throw hostError('page_request_invalid');
            if (!page.port.pageImage) throw hostError('browser_page_image_unavailable');
            boundary.kind = 'read_failed';
            const result = await page.port.pageImage(options, current).catch(() => {
              throw hostError(current() ? 'browser_page_image_blocked' : 'browser_page_read_stale');
            });
            verify();
            return { ...result, navigation, url };
          }
          const { kind, backendNodeId } = input;
          if (
            (kind !== 'upload' && kind !== 'download') ||
            typeof backendNodeId !== 'number' ||
            !Number.isSafeInteger(backendNodeId) ||
            backendNodeId < 1
          )
            throw hostError('page_request_invalid');
          if (!page.port.transfer) throw hostError('browser_page_transfer_unavailable');
          let sent = false;
          const value = await page.port
            .transfer({ kind, backendNodeId }, current, () => {
              verify();
              if (sent || !read.current()) throw hostError('browser_page_observation_changed');
              sent = true;
              boundary.kind = kind === 'upload' ? 'effect_unknown' : 'read_failed';
            })
            .catch((error) => {
              const reason = !sent && kind === 'upload' && uploadRefusal(error);
              if (reason) throw hostError(reason);
              if (error instanceof Error && localErrors.has(error)) throw error;
              throw hostError(
                kind === 'download'
                  ? 'browser_page_download_invalid'
                  : sent
                    ? 'browser_page_upload_unconfirmed'
                    : 'browser_page_transfer_invalid',
              );
            });
          verify();
          if (!sent) throw hostError('browser_page_transfer_unavailable');
          return { value, navigation, url };
        } finally {
          read.finish();
        }
      }
      if (!page.port.printPdf) throw hostError('browser_page_pdf_unavailable');
      const data = await this.pdf.export({
        signal,
        verify,
        error: hostError,
        print: async (beforePrint) => {
          try {
            return await page.port.printPdf!(beforePrint);
          } catch (error) {
            if (error instanceof Error && localErrors.has(error)) throw error;
            throw hostError('browser_page_pdf_blocked');
          }
        },
        begin: () => page.control.observe(lease).finish,
        dispatched: () => {
          boundary.kind = 'read_failed';
        },
      });
      verify();
      return { data, navigation, url };
    }
    if (input.op === 'pageState') {
      const read = page.control.observe(lease);
      try {
        boundary.kind = 'read_failed';
        const detail = this.pageState(page);
        signal?.throwIfAborted();
        if (this.pages.get(page.port.id) !== page || !read.current())
          throw hostError('browser_page_read_stale');
        return { ...this.result(page), ...detail };
      } finally {
        read.finish();
      }
    }
    if (input.op === 'navigate') {
      if (!http(input.url)) throw hostError('browser_page_navigation_denied');
      if (!page.port.navigate) throw hostError('browser_page_navigation_unavailable');
      const expected = input.expectedPage === undefined ? undefined : record(input.expectedPage);
      if (
        expected &&
        (Object.keys(expected).sort().join(',') !== 'navigation,url' ||
          !Number.isSafeInteger(expected.navigation) ||
          Number(expected.navigation) < 0 ||
          (expected.url !== 'about:blank' && !http(expected.url)))
      )
        throw hostError('page_request_invalid');
      const done = page.control.dispatch(lease);
      let dispatched = false;
      const current = () =>
        this.pages.get(page.port.id) === page &&
        page.port.alive() &&
        page.lease === lease &&
        page.control.matches(lease) &&
        page.control.phase === 'agent';
      try {
        const result = await page.port.navigate(String(input.url), signal, () => {
          signal?.throwIfAborted();
          if (dispatched || !current()) throw hostError('browser_page_lease_stale');
          if (
            expected &&
            (expected.navigation !== page.control.navigation ||
              expected.url !== this.pageState(page).url)
          )
            throw hostError('browser_page_observation_changed');
          const raw = page.port.captureMeta() as { metadata?: { captureId?: string } } | null;
          if (raw?.metadata?.captureId) page.invalidCapture = raw.metadata.captureId;

          page.blockedNavigation = undefined;
          page.failedNavigationLease = undefined;
          if (page.siteGrant) {
            page.siteGrant = 'active';
            page.siteOrigin = new URL(String(input.url)).origin;
          }
          // This callback and the one actual Page.navigate are in the same turn.
          dispatched = true;
          boundary.kind = 'effect_unknown';
        });
        signal?.throwIfAborted();
        if (
          !dispatched ||
          !current() ||
          !result.current() ||
          result.navigation !== page.control.navigation
        )
          throw hostError('browser_page_navigation_stale');
        const detail = this.pageState(page);
        if (!http(detail.url)) throw hostError('browser_page_navigation_stale');
        if (!current() || !result.current() || result.navigation !== page.control.navigation)
          throw hostError('browser_page_navigation_stale');
        return { ...this.result(page), ...detail };
      } catch (cause) {
        if (dispatched) {
          page.failedNavigationLease = lease.id;
          done(false);
          // Only the exact Main-owned navigation's bound load-failure proof may
          // distinguish a definite page load failure from lost confirmation.
          if (
            cause instanceof BrowserNavigationLoadError &&
            !page.blockedNavigation &&
            current() &&
            !signal?.aborted
          ) {
            boundary.kind = 'navigation_failed';
            throw hostError(cause.message);
          }
          const error = hostError(
            page.blockedNavigation ?? 'browser_page_navigation_outcome_unknown',
          );
          error.cause = cause;
          throw error;
        }
        throw cause;
      } finally {
        done();
        this.paint(page);
      }
    }
    if (input.op === 'pointer') {
      if (!uuid(input.captureId)) throw hostError('browser_page_pointer_invalid');
      return sendBrowserPointer(
        page,
        lease,
        input,
        hostError,
        () => this.pages.get(page.port.id) === page,
        () => this.paint(page),
        signal,
        boundary,
      );
    }
    if (input.op === 'dialog') return this.dialog(page, lease, input, signal, boundary);
    if (input.op === 'dialogs') {
      if (page.control.phase !== 'agent' || !page.control.matches(lease))
        throw hostError('browser_page_dialog_stale');
      const dialog = page.dialog;
      return {
        dialogs:
          dialog && dialog.lease === lease && dialog.navigation === page.control.navigation
            ? [
                {
                  dialogRef: dialog.dialogRef,
                  type: dialog.type,
                  ...(dialog.message !== undefined
                    ? { message: dialog.message, origin: dialog.origin }
                    : {}),
                  ...(page.pressed?.lease === lease && page.pressed.navigation === dialog.navigation
                    ? { inputPending: true }
                    : {}),
                },
              ]
            : [],
      };
    }
    if (input.op === 'confirm') {
      boundary.kind = 'effect_unknown';
      page.control.confirm(lease);
      this.paint(page);
      return this.result(page);
    }
    if (input.op === 'revoke') {
      boundary.kind = 'effect_unknown';
      const dialog = page.dialog;
      page.dialog = undefined;
      page.waitingNavigation = undefined;
      page.stopTextWatch?.();
      page.stopTextWatch = undefined;
      page.control.revoke(lease);
      page.port.resetManaged?.();
      this.paint(page);
      // An unanswered prompt can hold Input.dispatchMouseEvent open. Cancel
      // it before waiting for idle. Never synthesize a release or an answer
      // for a different dialog, a successor document or a retired lease.
      if (
        dialog?.lease === lease &&
        dialog.navigation === page.control.navigation &&
        (dialog.type === 'confirm' || dialog.type === 'alert' || dialog.type === 'prompt') &&
        (await page.port.dismissOnRevoke?.()) &&
        this.pages.get(page.port.id) === page &&
        page.port.alive() &&
        page.lease === lease &&
        page.control.phase === 'revoking' &&
        dialog.navigation === page.control.navigation &&
        !page.dialog &&
        !page.pressed
      )
        return { revoked: true, dismissedDialogRef: dialog.dialogRef };
      return { revoked: true };
    }
    if (input.op === 'resume') {
      boundary.kind = 'effect_unknown';
      const prior = lease.id;
      page.lease = page.control.reacquire(lease);
      this.leases.delete(prior);
      this.leases.set(page.lease.id, page);
      page.events = [];
      page.sequence = 0;
      const resumed = page.lease;
      try {
        await page.port.attach();
        if (!page.control.matches(resumed) || page.control.phase !== 'acquiring')
          throw hostError('browser_page_lease_stale');
        this.watch(page);
        this.paint(page);
        return this.result(page);
      } catch (error) {
        page.control.fail();
        this.paint(page);
        throw error;
      }
    }
    if (input.op === 'release') {
      boundary.kind = 'effect_unknown';
      page.unwatch?.();
      page.unwatch = undefined;
      await page.control.waitIdle();
      // A cancelled press is not a confirmed manual-input handoff. Never invent
      // a compensating click on behalf of the cancelled operation.
      if (page.pressed?.lease === lease) page.control.fail();
      let detached = false;
      try {
        detached = await page.port.detach();
      } catch {
        page.control.fail();
      }
      const evidence = { channelRevoked: input.channelRevoked === true, detached };
      const confirmed =
        input.pause === true
          ? page.control.pause(lease, evidence)
          : page.control.release(lease, evidence);
      if (confirmed && input.pause !== true) {
        this.leases.delete(lease.id);
        page.lease = null;
      }
      this.paint(page);
      let retainedPage:
        | { leaseId: string; pageId: string; incarnation: string; url: string; title: string }
        | undefined;
      if (confirmed && input.pause !== true) {
        try {
          const navigation = page.control.navigation;
          const detail = this.grantContext?.describe(page.port.id);
          if (
            detail &&
            (http(detail.url) ||
              (page.failedNavigationLease === lease.id &&
                (detail.url === '' || detail.url === 'about:blank'))) &&
            typeof detail.title === 'string' &&
            detail.title.length <= 128 &&
            this.pages.get(page.port.id) === page &&
            page.port.alive() &&
            page.control.binding === lease.binding &&
            page.control.navigation === navigation &&
            page.control.phase === 'human' &&
            page.lease === null
          )
            retainedPage = {
              leaseId: lease.id,
              pageId: page.port.id,
              incarnation: lease.binding.incarnation,
              url: detail.url || 'about:blank',
              title: detail.title,
            };
        } catch {
          // A passive page description cannot prove an unobserved page. Keep
          // the release receipt, but offer no recovery candidate from this read.
        }
      }
      return { confirmed, detached, ...(retainedPage ? { retainedPage } : {}) };
    }
    if (input.op === 'capture' || input.op === 'captureMeta') {
      const read = page.control.observe(lease);
      try {
        boundary.kind = 'read_failed';
        const result = await (input.op === 'capture'
          ? page.port.capture()
          : page.port.captureMeta());
        if (!read.current()) throw hostError('browser_page_read_stale');
        return result;
      } finally {
        read.finish();
      }
    }
    if (input.op === 'events') {
      if (!Number.isSafeInteger(input.after) || Number(input.after) < 0)
        throw hostError('page_request_invalid');
      if (page.control.phase === 'unknown') throw hostError('browser_page_control_unknown');
      if (input.watchNavigation !== undefined && !Number.isSafeInteger(input.watchNavigation))
        throw hostError('page_request_invalid');
      const watching =
        page.control.phase === 'agent' && input.watchNavigation === page.control.navigation
          ? page.control.navigation
          : undefined;
      if (page.waitingNavigation !== watching) {
        page.stopTextWatch?.();
        page.waitingNavigation = watching;
        page.stopTextWatch =
          watching === undefined
            ? undefined
            : page.port.watchText?.(() => {
                if (page.lease === lease && page.control.navigation === watching)
                  page.textChanged = true;
              });
        page.port.changed();
      }
      const events = page.events.filter((event) => event.seq > Number(input.after));
      page.events = page.events.filter((event) => event.seq > Number(input.after));
      const textChanged = page.textChanged;
      page.textChanged = false;
      return { events, cursor: page.sequence, ...(textChanged ? { textChanged: true } : {}) };
    }
    if (
      input.op !== 'cdp' ||
      typeof input.method !== 'string' ||
      !methods.has(input.method) ||
      input.sessionId
    )
      throw hostError('browser_page_method_denied');
    const params = input.params === undefined ? {} : record(input.params);
    if (input.method === 'Page.navigate' && !http(params.url))
      throw hostError('browser_page_navigation_denied');
    const setup = page.control.phase === 'acquiring';
    if (setup && (input.method.startsWith('Input.') || input.method === 'Page.navigate'))
      throw hostError('browser_page_not_ready');
    if (
      page.control.phase === 'agent' &&
      ['Page.getFrameTree', 'Accessibility.getFullAXTree'].includes(input.method) &&
      page.port.waitForDocument
    ) {
      const read = page.control.observe(lease);
      try {
        boundary.kind = 'read_failed';
        const ready = await page.port.waitForDocument(signal);
        signal?.throwIfAborted();
        if (!read.current()) throw hostError('browser_page_read_stale');
        const blocked = page.blockedNavigation;
        page.blockedNavigation = undefined;
        if (!ready) throw hostError(blocked ?? 'browser_page_document_not_ready');
      } finally {
        read.finish();
      }
      // No await before dispatch below: recheck control in the same turn in which
      // the exact document/lease observation was validated and released.
    }
    let cursor: Omit<BrowserCursor, 'navigation'> | null | undefined =
      input.method === 'Input.dispatchMouseEvent' &&
      typeof params.x === 'number' &&
      typeof params.y === 'number'
        ? {
            x: params.x,
            y: params.y,
            phase: params.type === 'mousePressed' ? ('press' as const) : ('move' as const),
          }
        : undefined;
    if (
      input.method === 'Input.insertText' ||
      (input.method === 'Input.dispatchKeyEvent' &&
        ['char', 'keyDown', 'rawKeyDown'].includes(String(params.type)))
    ) {
      // Reserve the focus read too: handoff must drain it. Never send an input after a
      // navigation/revocation that happened while the asynchronous read was pending.
      const read = page.control.observe(lease);
      try {
        const point = await page.port.typingCursor();
        if (!read.current()) throw hostError('browser_page_read_stale');
        cursor =
          point &&
          Number.isFinite(point.x) &&
          Number.isFinite(point.y) &&
          point.x >= 0 &&
          point.y >= 0
            ? { x: point.x, y: point.y, phase: 'type' }
            : null;
      } finally {
        read.finish();
      }
    }
    // A semantic input may span several reads. Recheck its original document
    // after asynchronous preflights and in the same turn as the actual dispatch.
    if (
      input.expectedNavigation !== undefined &&
      input.expectedNavigation !== page.control.navigation
    )
      throw hostError('browser_page_observation_changed');
    const scopedSnapshot =
      !setup &&
      input.method === 'Accessibility.getFullAXTree' &&
      input.expectedNavigation !== undefined &&
      page.siteGrant !== undefined;
    const verifySnapshotScope = () => {
      if (page.siteGrant === 'revoked') throw hostError('browser_page_site_permission_revoked');
      if (!this.allowsNavigation(page.port.id, this.pageState(page).url))
        throw hostError('browser_page_navigation_denied');
    };
    if (scopedSnapshot) verifySnapshotScope();
    const done = page.control.dispatch(lease, cursor, setup);
    try {
      if (
        input.method.startsWith('Input.') ||
        input.method === 'Runtime.evaluate' ||
        input.method === 'Runtime.callFunctionOn' ||
        input.method === 'Page.navigate' ||
        input.method === 'Page.reload'
      ) {
        const raw = page.port.captureMeta() as { metadata?: { captureId?: string } } | null;
        if (raw?.metadata?.captureId) page.invalidCapture = raw.metadata.captureId;
      }
      if (
        input.method === 'Input.dispatchMouseEvent' &&
        params.type === 'mousePressed' &&
        typeof params.x === 'number' &&
        typeof params.y === 'number'
      )
        page.pressed = {
          x: params.x,
          y: params.y,
          lease,
          navigation: page.control.navigation,
          button: params.button === 'right' || params.button === 'middle' ? params.button : 'left',
          ...(typeof params.modifiers === 'number' ? { modifiers: params.modifiers } : {}),
          clickCount: params.clickCount === 2 ? 2 : 1,
        };
      if (input.method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased')
        page.pressed = undefined;
      signal?.throwIfAborted();
      boundary.kind = readMethods.has(input.method) ? 'read_failed' : 'effect_unknown';
      const result = page.port.send(input.method, params);
      this.paint(page);
      const value = await result;
      if (scopedSnapshot) {
        if (
          this.pages.get(page.port.id) !== page ||
          page.lease !== lease ||
          !page.control.matches(lease) ||
          page.control.phase !== 'agent'
        )
          throw hostError('browser_page_lease_stale');
        if (input.expectedNavigation !== page.control.navigation)
          throw hostError('browser_page_observation_changed');
        verifySnapshotScope();
      }
      return value;
    } catch (error) {
      const preflight = error instanceof Error ? unsentPreflights.get(error) : undefined;
      if (error instanceof Error) unsentPreflights.delete(error);
      if (
        preflight?.pageId === page.port.id &&
        preflight.method === input.method &&
        ['Runtime.evaluate', 'Runtime.callFunctionOn'].includes(String(input.method))
      )
        boundary.kind = 'not_dispatched';
      if (boundary.kind === 'effect_unknown') done(false);
      throw error;
    } finally {
      done();
      this.paint(page);
    }
  }
}
