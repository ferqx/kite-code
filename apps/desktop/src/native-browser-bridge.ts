import type { NativeBrowserBounds, NativeBrowserLayout } from './native-content-geometry';
import { isNativeBrowserLayout } from './native-content-geometry';

export type {
  NativeBrowserBounds,
  NativeBrowserFrame,
  NativeBrowserGroupLayout,
  NativeBrowserLayout,
  NativeBrowserPanelLayout,
} from './native-content-geometry';
export { projectNativeBrowserBounds, projectNativeBrowserLayout } from './native-content-geometry';
export const nativeBrowserChannel = 'kite:native:browser';
export const nativeBrowserEventChannel = 'kite:native:browser-state';
export const nativeBrowserResultChannel = 'kite:native:browser-result';
export type BrowserResult = { title: string; jpeg: string };
export function isBrowserResult(value: unknown): value is BrowserResult {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return false;
  const result = value as BrowserResult;
  return (
    typeof result.title === 'string' &&
    result.title.length <= 1024 &&
    isNativeBrowserTaskFrame({ jpeg: result.jpeg })
  );
}
export const nativeBrowserTaskFrameChannel = 'kite:native:browser-task-frame';
export const nativeBrowserHistoryChannel = 'kite:native:browser-history';
export const nativeBrowserHistoryLimit = 50;
export const nativeBrowserSuggestionsChannel = 'kite:native:browser-suggestions';

export interface NativeBrowserSuggestions {
  readonly field: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly entries: readonly string[];
  readonly active: number;
}
export type NativeBrowserSuggestionsRequest = NativeBrowserSuggestions | { readonly field: string };
export type NativeBrowserSuggestionsReply = number | null | 'unavailable';

export function parseNativeBrowserSuggestions(value: unknown): NativeBrowserSuggestionsRequest {
  const input = record(value);
  if (typeof input.field !== 'string' || !input.field || input.field.length > 128)
    throw Error('invalid_browser_request');
  if (Object.keys(input).length === 1) return { field: input.field };
  if (
    Object.keys(input).length !== 7 ||
    ![input.x, input.y, input.width, input.height].every(
      (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 32768,
    ) ||
    !input.width ||
    !input.height ||
    !isNativeBrowserHistory(input.entries) ||
    !input.entries.length ||
    input.entries.length > 6 ||
    !Number.isInteger(input.active) ||
    Number(input.active) < -1 ||
    Number(input.active) >= input.entries.length
  )
    throw Error('invalid_browser_request');
  return input as unknown as NativeBrowserSuggestions;
}
export const nativeBrowserLayoutChannel = 'kite:native:browser-layout';
export const nativeBrowserPresentationChannel = 'kite:native:browser-presentation';

export interface NativeBrowserLoadFailure {
  readonly kind:
    | 'dns'
    | 'connection'
    | 'timeout'
    | 'offline'
    | 'certificate'
    | 'secure_connection'
    | 'other';
  /** A single native error name, never a log, stack or remote response body. */
  readonly code?: string;
}
export const nativeBrowserMenuChannel = 'kite:native:browser-menu';
export const nativeBrowserMenuCancelChannel = 'kite:native:browser-menu-cancel';

export interface NativeBrowserState {
  readonly retired?: true;
  /** Opaque Main page/document and display-generation fence; never inferred from its URL. */
  readonly pageToken?: string;
  readonly display?: 'loading' | 'ready' | 'stopped' | 'failed';
  /** Fixed 16 by 16 RGBA pixels. An untrusted page cannot supply a URL to Root. */
  readonly siteIconPixels?: string;
  readonly control?: {
    readonly phase: 'human' | 'armed' | 'acquiring' | 'agent' | 'revoking' | 'unknown';
    readonly waitingForText?: true;
    readonly incarnation: string;
    readonly navigation: number;
    readonly browserId?: string;
    readonly sessionId: string;
    readonly task?: { readonly runId: string; readonly sequence: number };
  };

  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly popup?: 'blocked' | 'choice' | 'allowed' | 'open';
  readonly failure?: NativeBrowserLoadFailure;
  readonly error?:
    | 'load_failed'
    | 'unsupported_navigation'
    | 'download_unsupported'
    | 'process_gone';
}

/** Dispatch authority stays with the lease. Only unresolved release blocks direct user input. */
export function browserInputBlocked(phase?: NonNullable<NativeBrowserState['control']>['phase']) {
  return phase === 'revoking' || phase === 'unknown';
}

export interface NativeBrowserRestoreScope {
  readonly storeId: string;
  readonly sessionId: string;
  readonly generation: number;
  readonly viewSelection: number;
}
export interface NativeBrowserRestoreResult {
  readonly scope: NativeBrowserRestoreScope;
  readonly page: NativeBrowserState | null;
  readonly pages?: readonly NativeBrowserState[];
  readonly activeId?: string;
  /** Restore the page presentation that was visible before this Root replacement. */
  readonly reveal?: true;
}
/** Manual Root-local pages, without any Core session or Agent control grant. */
export interface NativeBrowserDraftRestoreResult {
  readonly pages: readonly NativeBrowserState[];
  readonly activeId?: string;
}
export type NativeBrowserRequest =
  | {
      readonly action: 'navigate';
      readonly id: string;
      readonly input: string;
      readonly draft?: string;
    }
  | {
      readonly action: 'present';
      readonly id: string;
      readonly bounds: NativeBrowserBounds | null;
      readonly layout?: NativeBrowserLayout;
      readonly scope?: NativeBrowserRestoreScope;
      readonly draft?: string;
      readonly presentationRevision?: number;
      readonly pageToken?: string;
    }
  | {
      readonly action: 'state' | 'back' | 'forward' | 'reload' | 'stop';
      readonly id: string;
      readonly draft?: string;
    }
  | {
      readonly action: 'close';
      readonly id: string;
      readonly draft?: string;
      readonly pageToken?: string;
    }
  | { readonly action: 'grant'; readonly id: string; readonly draft?: never };
export type NativeBrowserMenuAction =
  | 'back'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'openPopupHere'
  | 'allowPopup';
export interface NativeBrowserMenuRequest {
  readonly requestId: string;
  readonly scope?: NativeBrowserRestoreScope;
  readonly draft?: string;
  readonly id: string;
  readonly incarnation?: string;
  readonly navigation?: number;
  readonly x: number;
  readonly y: number;
  readonly items: readonly {
    readonly action: NativeBrowserMenuAction;
    readonly enabled: boolean;
  }[];
  readonly details: readonly string[];
}
export function isNativeBrowserMenuAction(value: unknown): value is NativeBrowserMenuAction {
  return (
    typeof value === 'string' &&
    ['back', 'forward', 'reload', 'stop', 'openPopupHere', 'allowPopup'].includes(value)
  );
}
export function parseNativeBrowserMenuRequest(value: unknown): NativeBrowserMenuRequest {
  const input = record(value);
  if (
    Object.keys(input).some(
      (key) =>
        ![
          'requestId',
          'scope',
          'draft',
          'id',
          'incarnation',
          'navigation',
          'x',
          'y',
          'items',
          'details',
        ].includes(key),
    ) ||
    !isNativeBrowserPresentationOwner(input) ||
    ![input.requestId, input.id].every(
      (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v),
    ) ||
    (input.incarnation !== undefined &&
      (typeof input.incarnation !== 'string' || input.incarnation.length > 128)) ||
    (input.navigation !== undefined &&
      (!Number.isSafeInteger(input.navigation) || Number(input.navigation) < 0)) ||
    ![input.x, input.y].every(
      (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 32768,
    ) ||
    !Array.isArray(input.items) ||
    input.items.length > 8 ||
    !input.items.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        Object.keys(item).length === 2 &&
        isNativeBrowserMenuAction(item.action) &&
        typeof item.enabled === 'boolean',
    ) ||
    new Set(input.items.map((item) => item.action)).size !== input.items.length ||
    !Array.isArray(input.details) ||
    input.details.length > 12 ||
    !input.details.every((v) => typeof v === 'string' && v.length <= 16384) ||
    input.details.join('').length > 32768
  )
    throw Error('invalid_browser_request');
  return input as unknown as NativeBrowserMenuRequest;
}

export interface NativeBrowserBridge {
  browserRequest(request: NativeBrowserRequest): Promise<NativeBrowserState | null>;
  browserResult?(
    key: string,
    source?: { pageToken: string; sequence: number },
  ): Promise<BrowserResult | null>;
  browserTaskFrame?(request: NativeBrowserTaskFrameRequest): Promise<NativeBrowserTaskFrame | null>;
  browserHistory?(): Promise<readonly string[]>;
  browserSuggestions?(
    request: NativeBrowserSuggestionsRequest,
  ): Promise<NativeBrowserSuggestionsReply>;
  /** Immediate withdrawal, before a DOM overlay paints above the page's area. */
  presentBrowserLayout?(
    request: Extract<NativeBrowserRequest, { action: 'present' }>,
  ): NativeBrowserState | null;
  /** Ordered actual DOM geometry; no UI drawing handshake or control authority. */
  presentBrowserLayoutAsync?(
    request: Extract<NativeBrowserRequest, { action: 'present' }>,
  ): Promise<NativeBrowserState | null>;
  watchBrowserPresentation?(listener: () => void): () => void;
  showBrowserMenu?(request: NativeBrowserMenuRequest): Promise<NativeBrowserMenuAction | null>;
  cancelBrowserMenu?(requestId: string): void;
  restoreBrowser(scope: NativeBrowserRestoreScope): Promise<NativeBrowserRestoreResult>;
  restoreBrowserDraft?(draft: string): Promise<NativeBrowserDraftRestoreResult>;
  watchBrowser(listener: (state: NativeBrowserState) => void): () => void;
}
export type NativeBrowserReply =
  | {
      readonly ok: true;
      readonly value:
        | NativeBrowserState
        | NativeBrowserRestoreResult
        | NativeBrowserDraftRestoreResult
        | null;
    }
  | { readonly ok: false; readonly code: string };

export function browserAddress(input: string): string {
  if (input.length > 2048) throw Error('invalid_browser_address');
  const value = input.trim();
  if (
    !value ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw Error('invalid_browser_address');
  let address = value;
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i.test(value);
  if (local) address = `http://${value}`;
  else if (!/\s/.test(value) && /^(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d{1,5})?(?:[/?#]|$)/i.test(value))
    address = `https://${value}`;
  else if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    if (!/^https?:\/\//i.test(value)) throw Error('unsupported_browser_protocol');
  } else address = `https://www.bing.com/search?q=${encodeURIComponent(value)}`;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw Error('invalid_browser_address');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname)
    throw Error('unsupported_browser_protocol');
  return url.href;
}

export function isNativeBrowserHistory(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= nativeBrowserHistoryLimit &&
    new Set(value).size === value.length &&
    value.every(
      (entry) =>
        typeof entry === 'string' && !!entry && entry === entry.trim() && entry.length <= 2048,
    )
  );
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('invalid_browser_request');
  return value as Record<string, unknown>;
}
export function isNativeBrowserRestoreScope(value: unknown): value is NativeBrowserRestoreScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const scope = value as Record<string, unknown>;
  return (
    Object.keys(scope).length === 4 &&
    typeof scope.storeId === 'string' &&
    !!scope.storeId &&
    scope.storeId.length <= 128 &&
    typeof scope.sessionId === 'string' &&
    !!scope.sessionId &&
    scope.sessionId.length <= 128 &&
    Number.isSafeInteger(scope.generation) &&
    Number(scope.generation) >= 1 &&
    Number.isSafeInteger(scope.viewSelection) &&
    Number(scope.viewSelection) >= 0
  );
}
export function isNativeBrowserDraft(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}
function isNativeBrowserPresentationOwner(value: Record<string, unknown>): boolean {
  return (
    (value.draft === undefined && isNativeBrowserRestoreScope(value.scope)) ||
    (value.scope === undefined && isNativeBrowserDraft(value.draft))
  );
}
export function isNativeBrowserDraftRestoreResult(
  value: unknown,
): value is NativeBrowserDraftRestoreResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return (
    Object.keys(result).every((key) => ['pages', 'activeId'].includes(key)) &&
    Object.hasOwn(result, 'pages') &&
    Array.isArray(result.pages) &&
    result.pages.every((page) => isNativeBrowserState(page) && page.control === undefined) &&
    new Set(result.pages.map((page) => page.id)).size === result.pages.length &&
    (result.activeId === undefined ||
      (typeof result.activeId === 'string' &&
        result.pages.some((page) => page.id === result.activeId)))
  );
}
export function isNativeBrowserRestoreResult(value: unknown): value is NativeBrowserRestoreResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return (
    Object.keys(result).every((key) =>
      ['scope', 'page', 'pages', 'activeId', 'reveal'].includes(key),
    ) &&
    isNativeBrowserRestoreScope(result.scope) &&
    (result.page === null || isNativeBrowserState(result.page)) &&
    (result.pages === undefined ||
      (Array.isArray(result.pages) &&
        result.pages.every(isNativeBrowserState) &&
        new Set(result.pages.map((page) => page.id)).size === result.pages.length &&
        (result.page === null
          ? result.pages.length === 0
          : result.pages.some((page) => page.id === (result.page as NativeBrowserState).id)))) &&
    (result.reveal === undefined ||
      (result.reveal === true && typeof result.activeId === 'string')) &&
    (result.activeId === undefined ||
      (result.page !== null &&
        (Array.isArray(result.pages)
          ? result.pages.some((page) => page.id === result.activeId)
          : result.activeId === (result.page as NativeBrowserState).id)))
  );
}
export function parseNativeBrowserRequest(
  value: unknown,
):
  | NativeBrowserRequest
  | { readonly action: 'restoreDraft'; readonly draft: string }
  | { readonly action: 'restore'; readonly scope: NativeBrowserRestoreScope } {
  const input = record(value);
  if (input.action === 'restoreDraft') {
    if (Object.keys(input).length !== 2 || !isNativeBrowserDraft(input.draft))
      throw Error('invalid_browser_request');
    return { action: 'restoreDraft', draft: input.draft };
  }
  if (input.action === 'restore') {
    if (Object.keys(input).length !== 2 || !isNativeBrowserRestoreScope(input.scope))
      throw Error('invalid_browser_request');
    return { action: 'restore', scope: { ...input.scope } };
  }
  if (typeof input.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(input.id))
    throw Error('invalid_browser_request');
  const fields =
    input.action === 'navigate'
      ? ['action', 'id', 'input', 'draft']
      : input.action === 'present'
        ? [
            'action',
            'id',
            'bounds',
            'layout',
            'scope',
            'draft',
            'presentationRevision',
            'pageToken',
          ]
        : input.action === 'grant'
          ? ['action', 'id']
          : input.action === 'close'
            ? ['action', 'id', 'draft', 'pageToken']
            : ['action', 'id', 'draft'];
  if (Object.keys(input).some((key) => !fields.includes(key)))
    throw Error('invalid_browser_request');
  if (input.action === 'close' && typeof input.pageToken !== 'string')
    throw Error('invalid_browser_request');
  if (
    input.pageToken !== undefined &&
    (typeof input.pageToken !== 'string' ||
      input.pageToken.length === 0 ||
      input.pageToken.length > 1024)
  )
    throw Error('invalid_browser_request');
  if (
    input.draft !== undefined &&
    (!isNativeBrowserDraft(input.draft) || input.scope !== undefined)
  )
    throw Error('invalid_browser_request');
  if (input.action === 'navigate') {
    if (typeof input.input !== 'string') throw Error('invalid_browser_request');
    browserAddress(input.input);
  } else if (input.action === 'present') {
    if (
      !isNativeBrowserPresentationOwner(input) ||
      typeof input.pageToken !== 'string' ||
      !input.presentationRevision
    )
      throw Error('invalid_browser_request');
    if (
      input.pageToken !== undefined &&
      (typeof input.pageToken !== 'string' ||
        input.pageToken.length === 0 ||
        input.pageToken.length > 1024)
    )
      throw Error('invalid_browser_request');
    if (
      input.presentationRevision !== undefined &&
      (!Number.isSafeInteger(input.presentationRevision) || Number(input.presentationRevision) < 1)
    )
      throw Error('invalid_browser_request');
    if (input.scope !== undefined && !isNativeBrowserRestoreScope(input.scope))
      throw Error('invalid_browser_request');
    if (
      input.layout !== undefined &&
      (input.bounds === null || !isNativeBrowserLayout(input.layout))
    )
      throw Error('invalid_browser_request');
    if (input.bounds !== null) {
      const bounds = record(input.bounds);
      if (
        Object.keys(bounds).length !== 5 ||
        !['x', 'y', 'width', 'height', 'radius'].every(
          (key) =>
            typeof bounds[key] === 'number' &&
            Number.isFinite(bounds[key]) &&
            Number(bounds[key]) >= 0 &&
            Number(bounds[key]) <= (key === 'radius' ? 64 : 32768),
        )
      )
        throw Error('invalid_browser_request');
    }
  } else if (
    !['state', 'back', 'forward', 'reload', 'stop', 'close', 'grant'].includes(String(input.action))
  )
    throw Error('invalid_browser_request');
  return structuredClone(input) as NativeBrowserRequest;
}

export interface NativeBrowserTaskFrameRequest {
  readonly id: string;
  readonly scope: NativeBrowserRestoreScope;
  readonly pageToken: string;
  readonly sequence: number;
}

/** Display only. The pointer is a fraction of this preview, never an input reference. */
export interface NativeBrowserTaskFrame {
  readonly jpeg: string;
  readonly cursor?: {
    readonly x: number;
    readonly y: number;
    readonly phase: 'move' | 'press' | 'type';
  };
}
export const browserTaskFrameLimit = 96 * 1024;

export function isNativeBrowserTaskFrameRequest(
  value: unknown,
): value is NativeBrowserTaskFrameRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const request = value as Record<string, unknown>;
  return (
    Object.keys(request).length === 4 &&
    typeof request.id === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/.test(request.id) &&
    isNativeBrowserRestoreScope(request.scope) &&
    typeof request.pageToken === 'string' &&
    request.pageToken.length > 0 &&
    request.pageToken.length <= 1024 &&
    Number.isSafeInteger(request.sequence) &&
    Number(request.sequence) > 0
  );
}

export function isNativeBrowserTaskFrame(value: unknown): value is NativeBrowserTaskFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const frame = value as Record<string, unknown>;
  const cursor = frame.cursor as Record<string, unknown> | undefined;
  return (
    Object.keys(frame).every((key) => key === 'jpeg' || key === 'cursor') &&
    typeof frame.jpeg === 'string' &&
    frame.jpeg.length <= browserTaskFrameLimit &&
    frame.jpeg.length % 4 === 0 &&
    /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(frame.jpeg) &&
    (cursor === undefined ||
      (!!cursor &&
        typeof cursor === 'object' &&
        !Array.isArray(cursor) &&
        Object.keys(cursor).length === 3 &&
        typeof cursor.phase === 'string' &&
        ['move', 'press', 'type'].includes(cursor.phase) &&
        [cursor.x, cursor.y].every((n) => typeof n === 'number' && n >= 0 && n <= 1)))
  );
}

export function isNativeBrowserState(value: unknown): value is NativeBrowserState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  return (
    Object.keys(state).every((key) =>
      [
        'id',
        'url',
        'title',
        'loading',
        'canGoBack',
        'canGoForward',
        'error',
        'failure',
        'control',
        'display',
        'pageToken',
        'siteIconPixels',
        'popup',
        'retired',
      ].includes(key),
    ) &&
    (state.retired === undefined || (state.retired === true && !!state.control)) &&
    (state.failure === undefined ||
      (state.error === 'load_failed' && isNativeBrowserLoadFailure(state.failure))) &&
    (state.control === undefined || isBrowserControl(state.control)) &&
    (state.siteIconPixels === undefined ||
      (typeof state.siteIconPixels === 'string' &&
        state.siteIconPixels.length === 1368 &&
        /^[A-Za-z0-9+/]{1366}==$/.test(state.siteIconPixels))) &&
    (state.popup === undefined ||
      state.popup === 'blocked' ||
      state.popup === 'choice' ||
      state.popup === 'allowed' ||
      state.popup === 'open') &&
    (state.pageToken === undefined ||
      (typeof state.pageToken === 'string' &&
        state.pageToken.length > 0 &&
        state.pageToken.length <= 1024)) &&
    (state.display === undefined ||
      ['loading', 'ready', 'stopped', 'failed'].includes(String(state.display))) &&
    typeof state.id === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/.test(state.id) &&
    typeof state.url === 'string' &&
    state.url.length <= 8192 &&
    typeof state.title === 'string' &&
    state.title.length <= 128 &&
    ['loading', 'canGoBack', 'canGoForward'].every((key) => typeof state[key] === 'boolean') &&
    (state.error === undefined ||
      ['load_failed', 'unsupported_navigation', 'download_unsupported', 'process_gone'].includes(
        String(state.error),
      ))
  );
}

function isNativeBrowserLoadFailure(value: unknown): value is NativeBrowserLoadFailure {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const failure = value as Record<string, unknown>;
  return (
    Object.keys(failure).every((key) => ['kind', 'code'].includes(key)) &&
    Object.hasOwn(failure, 'kind') &&
    typeof failure.kind === 'string' &&
    [
      'dns',
      'connection',
      'timeout',
      'offline',
      'certificate',
      'secure_connection',
      'other',
    ].includes(String(failure.kind)) &&
    (failure.code === undefined ||
      (typeof failure.code === 'string' && /^ERR_[A-Z0-9_]{1,60}$/.test(failure.code)))
  );
}

function isBrowserControl(value: unknown): value is NonNullable<NativeBrowserState['control']> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  const task = c.task as Record<string, unknown> | undefined;
  return (
    Object.keys(c).every((key) =>
      [
        'phase',
        'incarnation',
        'navigation',
        'browserId',
        'sessionId',
        'task',
        'waitingForText',
      ].includes(key),
    ) &&
    (c.waitingForText === undefined || (c.waitingForText === true && c.phase === 'agent')) &&
    (task === undefined ||
      (!!task &&
        typeof task === 'object' &&
        !Array.isArray(task) &&
        Object.keys(task).length === 2 &&
        typeof task.runId === 'string' &&
        task.runId.length > 0 &&
        task.runId.length <= 128 &&
        Number.isSafeInteger(task.sequence) &&
        Number(task.sequence) > 0)) &&
    ['human', 'armed', 'acquiring', 'agent', 'revoking', 'unknown'].includes(String(c.phase)) &&
    typeof c.incarnation === 'string' &&
    c.incarnation.length <= 128 &&
    Number.isSafeInteger(c.navigation) &&
    Number(c.navigation) >= 0 &&
    typeof c.sessionId === 'string' &&
    c.sessionId.length <= 128 &&
    (c.browserId === undefined || (typeof c.browserId === 'string' && c.browserId.length <= 128))
  );
}
