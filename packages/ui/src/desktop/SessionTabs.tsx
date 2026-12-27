import {
  Add01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  ComputerIcon,
  File01Icon,
  FileDiffIcon,
  Globe02Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  RefreshIcon,
  Search01Icon,
  TerminalIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChildAgentIcon } from './ApprovalHeader';
import { browserControlIcon } from './browser-control-icon';
import { ConversationCache, type ConversationCacheScope } from './ConversationCache';
import { ButtonLabel } from './components/ui/button-label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { displayText, useTranslation } from './i18n';
import { RightSidebarCloseButton } from './RightSidebar';
import { SiteMark } from './SiteMark';
import { trajectoryIcon } from './trajectory-icon';
import { Button } from './ui';
import { type AddressPopup, useBrowserAddressPopup } from './use-browser-address-popup';

export interface SessionBrowserPreview {
  readonly jpeg: string;
  readonly cursor?: {
    readonly x: number;
    readonly y: number;
    readonly phase: 'move' | 'press' | 'type';
  };
}

export interface SessionBrowserTabInfo {
  readonly controlled: boolean;
  readonly siteIconPixels?: string;
  readonly task?: {
    readonly waitingForText?: true;
    readonly turnId: string;
    readonly sequence: number;
    /** Stable across selection changes, invalidated by a replacement or navigation. */
    readonly pageToken?: string;
    /** Main-issued tab incarnation, stable across same-tab redirects. */
    readonly pageIdentity?: string;
    readonly control: 'active' | 'paused' | 'released' | 'unknown';
    readonly readFrame?: () => Promise<SessionBrowserPreview | null>;
  };
}

function sameBrowserInfo(a?: SessionBrowserTabInfo, b?: SessionBrowserTabInfo) {
  return (
    a === b ||
    (a?.controlled === b?.controlled &&
      a?.siteIconPixels === b?.siteIconPixels &&
      a?.task?.turnId === b?.task?.turnId &&
      a?.task?.sequence === b?.task?.sequence &&
      a?.task?.waitingForText === b?.task?.waitingForText &&
      a?.task?.pageToken === b?.task?.pageToken &&
      a?.task?.pageIdentity === b?.task?.pageIdentity &&
      a?.task?.control === b?.task?.control &&
      a?.task?.readFrame === b?.task?.readFrame)
  );
}

export interface SessionBrowserPageProps {
  readonly newTabTools?: ReactNode;
  readonly id: string;
  readonly visible: boolean;
  readonly onTitleChange: (title: string, info?: SessionBrowserTabInfo) => void;
}

export interface SessionBrowserRestorePage {
  readonly id: string;
  readonly title: string;
  readonly pages?: readonly { id: string; title: string }[];
  readonly activeId?: string;
  /** Host-confirmed page that was visible before this Renderer was replaced. */
  readonly reveal?: true;
}

export interface SessionChildTarget {
  readonly sessionId: string;
  readonly executionId?: string;
}

export interface SessionChildTabRequest extends SessionChildTarget {
  /** Increases for each explicit navigation within the mounted page's lifetime. */
  readonly requestId: number;
  readonly title: string;
  readonly childAgentIdentity?: string;
}

export interface SessionChildPageProps extends SessionChildTarget {
  readonly onTitleChange: (title: string) => void;
}

export interface SessionShellTabRequest {
  readonly requestId: number;
  readonly executionId: string;
  readonly title: string;
}

export interface SessionOutputFileTarget {
  readonly storeId: string;
  readonly sessionId: string;
  readonly fileId: string;
  readonly locator:
    | { kind: 'delivery'; key: string }
    | { kind: 'legacy-operation'; executionId: string }
    | { kind: 'legacy-inherited'; key: string };
}
export type LocalPreviewSource = {
  readonly identity: string;
  readonly lease: {
    readonly generation: number;
    readonly viewSelection: number;
    readonly historyEpoch: number;
  };
} & (
  | { readonly kind: 'message'; readonly messageId: string; readonly path: string }
  | { readonly kind: 'upload'; readonly messageId: string; readonly referenceId: string }
  | { readonly kind: 'attachment'; readonly messageId: string; readonly fileIndex: number }
);
export type SessionFileTarget =
  | SessionOutputFileTarget
  | {
      readonly kind: 'local-preview';
      readonly storeId: string;
      readonly sessionId: string;
      readonly handleId: string;
      readonly name: string;
      readonly mediaType: string;
      readonly uploaded?: true;
      readonly source?: LocalPreviewSource;
    }
  | {
      readonly kind: 'plan-file-preview';
      readonly storeId: string;
      readonly sessionId: string;
      readonly messageId: string;
      readonly name: string;
      readonly writeExecution?: { id: string; resultRevision: string };
    };
export interface SessionFilePageProps {
  readonly target: SessionFileTarget;
  readonly visible: boolean;
}
export interface SessionFileTabRequest {
  readonly target: SessionFileTarget;
  readonly title: string;
  readonly requestId: number;
}

export interface SessionTrajectoryPageProps {
  readonly visible: boolean;
  readonly closeButton: ReactNode;
}

export interface SessionTabsProps {
  readonly model: SessionTabsModel;
  readonly visible: boolean;
  readonly present?: boolean;
  /** An open dock can be temporarily unallocated while the window resizes. */
  readonly retainSelectedFile?: boolean;
  readonly renderTool?: (
    kind: 'computer' | 'changes' | 'trajectory',
    visible: boolean,
  ) => ReactNode;
  readonly renderBrowser?: (props: SessionBrowserPageProps) => ReactNode;
  readonly renderChildSession?: (props: SessionChildPageProps) => ReactNode;
  readonly childConversationCache?: Omit<ConversationCacheScope, 'readActive'> & {
    readonly parent: string;
    readonly readActive: (child: SessionChildTarget) => boolean | undefined;
  };
  readonly renderShell?: (executionId: string, onTitleChange: (title: string) => void) => ReactNode;
  readonly renderFile?: (props: SessionFilePageProps) => ReactNode;
  readonly onChildSessionChange?: (target: SessionChildTarget | undefined) => void;
  readonly workspace?: {
    readonly render: (visible: boolean) => ReactNode;
    readonly onClose: () => void;
  };
  readonly onClose: (reason?: 'last-tab') => void;
}

type SessionTab =
  | {
      readonly id: string;
      readonly kind: 'file';
      readonly title: string;
      readonly target: SessionFileTarget;
    }
  | {
      readonly id: string;
      readonly kind: 'computer' | 'browser' | 'workspace' | 'changes' | 'trajectory';
      readonly browser?: SessionBrowserTabInfo;
      readonly background?: boolean;
      readonly title: string;
    }
  | {
      readonly id: string;
      readonly kind: 'child';
      readonly title: string;
      readonly sessionId: string;
      readonly executionId?: string;
      readonly childAgentIdentity?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'shell';
      readonly title: string;
      readonly executionId: string;
    };
type SessionTabsAction =
  | { readonly type: 'select' | 'close'; readonly id: string }
  | { readonly type: 'add' };

const tabIcons = {
  computer: ComputerIcon,
  changes: FileDiffIcon,
  trajectory: trajectoryIcon,
  file: File01Icon,
  shell: TerminalIcon,
  workspace: Globe02Icon,
};

interface SessionTabsHeaderPresentation {
  readonly data: Pick<SessionTabsModel, 'tabs' | 'active' | 'restoring' | 'restoreIssue'>;
  readonly dispatch: (action: SessionTabsAction) => void;
}
type SessionDockLayer = 'tabs' | 'changes' | 'trajectory';

export interface SessionTabsModel {
  readonly open?: boolean;
  readonly dockLayers: readonly SessionDockLayer[];
  readonly setDockLayer: (layer: SessionDockLayer, open: boolean | undefined) => void;
  readonly restoredBrowserId?: string;
  readonly revealBrowserId?: string;
  readonly restoring?: boolean;
  readonly restoreIssue?: boolean;
  readonly closeReveal?: number;
  readonly tabs: readonly SessionTab[];
  /** Includes task pages whose tab was dismissed. Keep their readers mounted. */
  readonly mountedTabs?: readonly SessionTab[];
  readonly revealTask?: (
    id: string,
    turnId: string,
    sequence: number,
    relatedPages?: readonly string[],
  ) => boolean;
  readonly active: string;
  readonly select: (id: string) => void;
  readonly title: (id: string, title: string, info?: SessionBrowserTabInfo) => void;
  readonly addBrowser: () => string | undefined;
  readonly openMessageBrowser: () => string | undefined;
  readonly openChild: (
    target: SessionChildTarget,
    title: string,
    childAgentIdentity?: string,
  ) => boolean;
  readonly openFile: (target: SessionFileTarget, title: string) => boolean;
  readonly openShell: (executionId: string, title: string) => boolean;
  readonly openTool: (kind: 'changes' | 'trajectory') => boolean;
  readonly openComputer: (title: string) => boolean;
  readonly openWorkspace: (title: string) => boolean;
  readonly closeTab: (id: string, committed?: () => void) => void;
}
let nextTab = 0;
const messageBrowserTabPrefix = 'browser-message-';
function newBrowserTab(forMessageLinks: boolean): SessionTab {
  return {
    id: `${forMessageLinks ? messageBrowserTabPrefix : 'browser-'}${Date.now().toString(36)}-${++nextTab}`,
    kind: 'browser',
    title: displayText('activity', 'newTab'),
  };
}

export interface SessionBrowserToolbarProps {
  readonly tools?: ReactNode;
  readonly newTab?: boolean;
  readonly address: string;
  readonly addressIssue?: string;
  readonly addressHistory?: readonly string[];
  readonly addressPopup?: AddressPopup;
  readonly loading: boolean;
  readonly hasPage: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly canNavigate?: boolean;
  readonly onAddressChange: (value: string) => void;
  readonly onAddressFocus: (focused: boolean) => void;
  readonly onNavigate: (value?: string) => void;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onReload: () => void;
}
export function BrowserAnnotationIcon({ returnToPage = false }: { returnToPage?: boolean }) {
  return <HugeiconsIcon icon={returnToPage ? Globe02Icon : PencilEdit02Icon} />;
}
export function BrowserOptionsIcon() {
  return <HugeiconsIcon icon={MoreHorizontalIcon} />;
}
// Chromium filters the native popup using the value at showPicker(). On first
// focus the URL is selected for replacement, so show recent entries unfiltered
// and restore the selected text synchronously, before the next paint.
function showRecentAddresses(input: HTMLInputElement) {
  if (!input.showPicker || !input.ownerDocument.defaultView?.navigator.userActivation?.isActive)
    return;
  const address = input.value;
  try {
    if (address) input.value = '';
    input.showPicker();
  } catch {
    // A late history read may outlive the gesture. Keep the field editable.
  } finally {
    if (address) {
      input.value = address;
      input.select();
    }
  }
}

export function SessionBrowserToolbar(props: SessionBrowserToolbarProps) {
  const uiText = useTranslation('activity');

  const composing = useRef(false);
  const issueId = useId();
  const historyId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [history, setHistory] = useState<{
    query: string;
    highlight?: string;
    dismissed?: boolean;
  }>();
  const historyQuery = history?.query;
  const setHistoryQuery = (query?: string) =>
    setHistory(query === undefined ? undefined : { query });
  const hasHistory = props.addressHistory !== undefined && props.canNavigate !== false;
  const matches = useMemo(() => {
    if (!hasHistory) return;
    const query = historyQuery?.trim().toLowerCase() ?? '';
    return props.addressHistory?.filter((entry) => entry.toLowerCase().includes(query)).slice(0, 6);
  }, [hasHistory, historyQuery, props.addressHistory]);
  const active = history?.highlight && matches ? matches.indexOf(history.highlight) : -1;
  const choose = (entry?: string) => {
    setHistoryQuery();
    if (entry && !composing.current && props.canNavigate !== false) props.onNavigate(entry);
  };
  const popup = useBrowserAddressPopup(
    input,
    historyId,
    props.addressPopup,
    history && !history.dismissed ? matches : undefined,
    active,
    choose,
  );
  const datalist = hasHistory && !popup.native;
  const showRecent = datalist && historyQuery === '' && !!matches?.length;
  useLayoutEffect(() => {
    const field = input.current;
    if (showRecent && field && field.ownerDocument.activeElement === field && !composing.current)
      showRecentAddresses(field);
  }, [showRecent]);
  return (
    <form
      className="native-browser-toolbar"
      aria-label={props.newTab ? uiText('newTabAddressBar') : uiText('browserToolbar')}
      onSubmit={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (
          !composing.current &&
          props.canNavigate !== false &&
          event.currentTarget.ownerDocument.activeElement === input.current
        ) {
          setHistoryQuery(undefined);
          props.onNavigate();
        }
      }}
    >
      {props.newTab ? (
        <HugeiconsIcon
          icon={Search01Icon}
          className="native-browser-new-tab-search-icon"
          aria-hidden="true"
        />
      ) : (
        <>
          <Button
            type="button"
            className="ghost native-browser-nav-history"
            size="icon-sm"
            aria-label={uiText('back')}
            title={uiText('back')}
            disabled={!props.canGoBack || props.canNavigate === false}
            onClick={props.onBack}
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} />
          </Button>
          <Button
            type="button"
            className="ghost native-browser-nav-history"
            size="icon-sm"
            aria-label={uiText('forward')}
            title={uiText('forward')}
            disabled={!props.canGoForward || props.canNavigate === false}
            onClick={props.onForward}
          >
            <HugeiconsIcon icon={ArrowRight01Icon} />
          </Button>
          <Button
            type="button"
            className="ghost native-browser-nav-reload"
            size="icon-sm"
            aria-label={props.loading ? uiText('stopLoading') : uiText('reloadPage')}
            title={props.loading ? uiText('stopLoading') : uiText('reloadPage')}
            disabled={!props.hasPage || props.canNavigate === false}
            onClick={props.onReload}
          >
            <HugeiconsIcon icon={props.loading ? Cancel01Icon : RefreshIcon} />
          </Button>
        </>
      )}
      <input
        className="native-browser-address"
        aria-label={uiText('searchOrEnterUrl')}
        ref={input}
        list={datalist ? historyId : undefined}
        role={popup.native ? 'combobox' : undefined}
        aria-autocomplete={popup.native ? 'list' : undefined}
        aria-expanded={popup.native ? popup.open : undefined}
        aria-controls={popup.open ? historyId : undefined}
        aria-activedescendant={popup.open && active >= 0 ? `${historyId}-${active}` : undefined}
        aria-invalid={props.addressIssue ? true : undefined}
        aria-describedby={props.addressIssue ? issueId : undefined}
        placeholder={uiText('searchOrEnterUrl')}
        value={props.address}
        readOnly={props.canNavigate === false}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        maxLength={2048}
        onChange={(event) => {
          const { currentTarget: field, nativeEvent } = event;
          if (field.ownerDocument.activeElement !== field || props.canNavigate === false) return;
          // Electron commits a datalist choice with a trusted plain input event.
          // Typing, pasting and IME edits use InputEvent, even for exact matches.
          if (
            datalist &&
            !composing.current &&
            nativeEvent.isTrusted &&
            nativeEvent.type === 'input' &&
            !('inputType' in nativeEvent) &&
            matches?.includes(field.value)
          ) {
            setHistoryQuery(undefined);
            props.onNavigate(field.value);
            return;
          }
          props.onAddressChange(field.value);
          if (!composing.current) setHistoryQuery(field.value);
        }}
        onCompositionStart={() => {
          composing.current = true;
          if (popup.native) setHistoryQuery();
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          if (
            popup.native &&
            event.currentTarget.ownerDocument.activeElement === event.currentTarget
          )
            setHistoryQuery(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || composing.current) {
            if (event.key === 'Enter') event.preventDefault();
            if (event.key === 'Escape') event.stopPropagation();
            return;
          }
          if (!popup.native || !matches?.length) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            const next =
              event.key === 'ArrowDown'
                ? (active + 1) % matches.length
                : active <= 0
                  ? matches.length - 1
                  : active - 1;
            setHistory({ query: historyQuery ?? '', highlight: matches[next] });
          } else if (popup.open && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setHistory({ query: historyQuery ?? '', dismissed: true });
          } else if (popup.open && event.key === 'Enter' && active >= 0) {
            event.preventDefault();
            event.stopPropagation();
            choose(matches[active]);
          }
        }}
        onFocus={(event) => {
          props.onAddressFocus(true);
          // Pointer focus precedes click. Opening here would let the same
          // click dismiss the picker before the user can make a choice.
          if (hasHistory && !event.currentTarget.matches(':active')) setHistoryQuery('');
          event.currentTarget.select();
        }}
        onClick={() => {
          if (hasHistory && (!history || history.dismissed)) setHistoryQuery(historyQuery ?? '');
        }}
        onBlur={() => {
          composing.current = false;
          setHistoryQuery(undefined);
          popup.reset();
          props.onAddressFocus(false);
        }}
      />
      {!props.newTab && <div className="native-browser-tools">{props.tools}</div>}
      {popup.open && (
        <div
          id={historyId}
          role="listbox"
          aria-label={uiText('addressSuggestions')}
          className="sr-only"
        >
          {matches?.map((entry, index) => (
            <div
              key={entry}
              id={`${historyId}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
            >
              {entry}
            </div>
          ))}
        </div>
      )}
      {datalist && (
        <datalist id={historyId}>
          {matches?.map((entry) => (
            <option key={entry} value={entry} />
          ))}
        </datalist>
      )}
      {props.addressIssue && (
        <p id={issueId} className="native-browser-address-error" role="alert">
          {props.addressIssue}
        </p>
      )}
    </form>
  );
}

const RETAINED_TAB_SCOPES = 8;

function inTabStrip(tab: SessionTab) {
  return tab.kind !== 'browser' || !tab.background;
}

function canRunInBackground(tab: SessionTab) {
  return tab.kind === 'browser' && !!tab.browser?.task && tab.browser.task.control !== 'released';
}

// The window may replace its renderer while the original native pages are
// still running. Remember only strip visibility, never a page or authority.
function backgroundTab(scope: string | undefined, id: string, hidden?: boolean) {
  if (!scope || typeof window === 'undefined') return false;
  const key = `kite.browserHidden:${JSON.stringify([scope, id])}`;
  try {
    if (hidden === undefined) return window.sessionStorage.getItem(key) === '1';
    if (hidden) window.sessionStorage.setItem(key, '1');
    else window.sessionStorage.removeItem(key);
  } catch {
    // The mounted tab model still owns this window's current presentation.
  }
  return hidden;
}

interface TabPresentation {
  tabs: SessionTab[];
  selected: string;
  open?: boolean;
  dockLayers: readonly SessionDockLayer[];
}

function initialTabs(scope: string | undefined, restoring = false, presentation?: TabPresentation) {
  return {
    scope,
    tabs: presentation?.tabs ?? ([] as SessionTab[]),
    selected: presentation?.selected ?? '',
    open: presentation?.open,
    dockLayers: presentation?.dockLayers ?? [],
    restoring,
    restoreIssue: false,
    closeReveal: 0,
    closingMessageBrowser: undefined as string | undefined,
    restoredBrowserId: undefined as string | undefined,
    revealBrowserId: undefined as string | undefined,
  };
}
/** Lives above the responsive panel Group so resizing cannot discard tabs or browsing history. */
export function useSessionTabs(
  scope: string | undefined,
  closeBrowser?: ((id: string) => void) | ((id: string) => Promise<void>),
  restoreBrowser?: () => Promise<SessionBrowserRestorePage | null>,
  restoreKey?: string,
  browserPending = false,
  closeFile?: (target: SessionFileTarget) => void,
  beforeFileLeave?: () => boolean,
): SessionTabsModel {
  const uiText = useTranslation('activity');

  const presentations = useRef(new Map<string, TabPresentation>());
  const [state, setState] = useState(() => initialTabs(scope, !!restoreBrowser));
  const pending = useRef(browserPending);
  const restoreEnabled = !!restoreBrowser;
  const restoreAdmission = useRef('');
  restoreAdmission.current = JSON.stringify([scope, restoreKey, restoreEnabled]);
  const settledRestore = useRef('');
  if (!restoreEnabled) settledRestore.current = '';
  const restorePending = restoreEnabled && settledRestore.current !== restoreAdmission.current;
  pending.current = browserPending || restorePending;
  let current = state;
  if (current.scope !== scope) {
    current = initialTabs(
      scope,
      !!restoreBrowser,
      scope === undefined ? undefined : presentations.current.get(scope),
    );
    setState(current);
  }
  const latest = useRef(current);
  latest.current = current;
  const { tabs, selected, open, dockLayers } = current;
  const strip = useMemo(() => (tabs.every(inTabStrip) ? tabs : tabs.filter(inTabStrip)), [tabs]);
  useLayoutEffect(() => {
    if (scope === undefined) return;
    const retained = presentations.current;
    retained.delete(scope);
    if (tabs.length || open !== undefined || dockLayers.length)
      retained.set(scope, { tabs, selected, open, dockLayers });
    if (retained.size > RETAINED_TAB_SCOPES) retained.delete(retained.keys().next().value!);
  }, [scope, tabs, selected, open, dockLayers]);
  const setDockLayer = useCallback(
    (layer: SessionDockLayer, visible: boolean | undefined) => {
      const value = latest.current;
      if (value.scope !== scope) return;
      if (layer === 'tabs' && visible === undefined && value.open !== true) return;
      const open = layer === 'tabs' ? visible : value.open;
      const current = value.dockLayers;
      if (value.open === open && (visible ? current.includes(layer) : !current.includes(layer)))
        return;
      const dockLayers = current.filter((item) => item !== layer);
      if (visible) dockLayers.push(layer);
      const next = { ...value, open, dockLayers };
      latest.current = next;
      setState(next);
    },
    [scope],
  );
  const fileClose = useRef(closeFile);
  fileClose.current = closeFile;
  const close = useRef(closeBrowser);
  close.current = closeBrowser;
  const intent = useRef(0);
  const restore = useRef(restoreBrowser);
  restore.current = restoreBrowser;
  useEffect(() => {
    let cancelled = false;
    if (!restore.current) return;
    const readScope = scope;
    const admission = JSON.stringify([scope, restoreKey, restoreEnabled]);
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    const isCurrent = () =>
      !cancelled && latest.current.scope === readScope && restoreAdmission.current === admission;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    function attempt() {
      const read = restore.current;
      if (!read || !isCurrent()) return;
      const result = Promise.race([
        Promise.resolve().then(() => (cancelled ? null : read())),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(Error('browser_restore_timeout')), 3000);
        }),
      ]);
      void result
        .then((page) => {
          if (!isCurrent()) return;
          const value = latest.current;
          const pages = page?.pages ?? (page ? [page] : []);
          const existingIds = new Set(value.tabs.map((tab) => tab.id));
          const pagesById = new Map(pages.map((page) => [page.id, page]));
          const additions = pages.filter((page) => !existingIds.has(page.id));
          const activeId = page?.activeId ?? page?.id;
          settledRestore.current = admission;
          const next = {
            ...value,
            restoring: false,
            restoreIssue: false,
            restoredBrowserId: page?.id,
            revealBrowserId:
              page?.reveal && pages.some((page) => page.id === activeId) ? activeId : undefined,
            ...(page
              ? {
                  tabs: [
                    ...value.tabs.map((tab) => {
                      const restored = pagesById.get(tab.id);
                      return restored ? { ...tab, title: restored.title } : tab;
                    }),
                    ...additions.map((page) => ({
                      ...page,
                      kind: 'browser' as const,
                      ...(backgroundTab(readScope, page.id) ? { background: true } : {}),
                    })),
                  ],
                  selected: existingIds.has(value.selected) ? value.selected : (activeId ?? ''),
                }
              : {}),
          };
          latest.current = next;
          setState(next);
        })
        .catch(() => {
          if (!isCurrent()) return;
          settledRestore.current = admission;
          retry = setTimeout(attempt, delay);
          delay = Math.min(delay * 2, 30_000);
          if (latest.current.restoreIssue) return;
          const next = { ...latest.current, restoring: false, restoreIssue: true };
          latest.current = next;
          setState(next);
        })
        .finally(() => clearTimeout(timeout));
    }
    attempt();
    return () => {
      cancelled = true;
      clearTimeout(retry);
      clearTimeout(timeout);
    };
  }, [scope, restoreKey, restoreEnabled]);
  const active = strip.some((tab) => tab.id === selected) ? selected : (strip[0]?.id ?? '');
  // Apply each mutation immediately so requests in the same commit share the latest tabs.
  const update = (
    change: (value: ReturnType<typeof initialTabs>) => ReturnType<typeof initialTabs>,
  ) => {
    if (latest.current.scope !== scope) return;
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setState(next);
  };
  const admission = JSON.stringify([scope, restoreKey]);
  const currentAdmission = useRef(admission);
  currentAdmission.current = admission;
  const owner = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    const currentOwner = { admission };
    owner.current = currentOwner;
    return () => {
      if (owner.current !== currentOwner) return;
      owner.current = undefined;
      intent.current++;
    };
  }, [admission]);
  const title = (id: string, value: string, info?: SessionBrowserTabInfo) => {
    const name = value.trim().slice(0, 80) || uiText('newTab');
    update((value) => {
      const tab = value.tabs.find((tab) => tab.id === id);
      if (
        !tab ||
        // A remount can report a blank page before its new selection has been admitted.
        (pending.current && tab.kind === 'browser' && tab.browser?.task && !info?.task) ||
        (tab.title === name && (tab.kind !== 'browser' || sameBrowserInfo(tab.browser, info)))
      )
        return value;
      const updated =
        tab.kind === 'browser' ? { ...tab, title: name, browser: info } : { ...tab, title: name };
      return { ...value, tabs: value.tabs.map((item) => (item === tab ? updated : item)) };
    });
  };
  const canSelect = (id?: string) => {
    const { selected, tabs } = latest.current;
    return (
      selected === id ||
      !tabs.some((tab) => tab.id === selected && tab.kind === 'file') ||
      beforeFileLeave?.() !== false
    );
  };
  const select = (id: string) => {
    if (!latest.current.tabs.some((tab) => tab.id === id && inTabStrip(tab))) return;
    if (!canSelect(id)) return;
    intent.current++;
    update((value) => ({ ...value, selected: id }));
  };
  const revealTask = (
    id: string,
    turnId: string,
    sequence: number,
    relatedPages?: readonly string[],
  ) => {
    const current = latest.current;
    if (current.scope !== scope || pending.current || current.restoring || current.restoreIssue)
      return false;
    const target = current.tabs.find((tab) => tab.id === id);
    if (
      target?.kind !== 'browser' ||
      target.browser?.task?.turnId !== turnId ||
      target.browser.task.sequence !== sequence
    )
      return false;
    // Restore dismissed siblings too, so they remain accessible after a task
    // moves to a second page. Only the exact card target becomes selected.
    if (!canSelect(id)) return false;
    const restored = current.tabs.map((tab) => {
      if (tab.kind !== 'browser' || !tab.background || tab.browser?.task?.turnId !== turnId)
        return tab;
      // Independent script tasks can share a turn. Do not restore hidden
      // tabs belonging to another task when revealing a completed record.
      if (
        tab.id !== id &&
        relatedPages &&
        (!tab.browser.task.pageIdentity || !relatedPages.includes(tab.browser.task.pageIdentity))
      )
        return tab;
      backgroundTab(scope, tab.id, false);
      return { ...tab, background: false };
    });
    intent.current++;
    update((value) => ({ ...value, tabs: restored, selected: id }));
    return true;
  };
  const addBrowser = (forMessageLinks: boolean) => {
    if (
      latest.current.scope !== scope ||
      pending.current ||
      latest.current.restoring ||
      latest.current.restoreIssue
    )
      return;
    intent.current++;
    if (!canSelect()) return;
    const tab = newBrowserTab(forMessageLinks);
    update((value) => ({ ...value, tabs: [...value.tabs, tab], selected: tab.id }));
    return tab.id;
  };
  const openMessageBrowser = () => {
    if (latest.current.closingMessageBrowser) return;
    const tab = latest.current.tabs.find(
      (tab) =>
        tab.kind === 'browser' && !tab.background && tab.id.startsWith(messageBrowserTabPrefix),
    );
    if (!tab) return addBrowser(true);
    if (!canSelect(tab.id)) return;
    intent.current++;
    update((value) => ({ ...value, selected: tab.id }));
    return tab.id;
  };
  const openChild = (target: SessionChildTarget, title: string, childAgentIdentity?: string) => {
    if (
      latest.current.scope !== scope ||
      (!target.executionId &&
        (pending.current || latest.current.restoring || latest.current.restoreIssue))
    )
      return false;
    if (!canSelect()) return false;
    const tabs = latest.current.tabs;
    const id = `child-${JSON.stringify([target.sessionId, target.executionId ?? null])}`;
    const existing = tabs.find((tab) => tab.id === id);
    intent.current++;
    const tab: SessionTab = {
      ...target,
      id,
      kind: 'child',
      title: title.trim().slice(0, 80) || uiText('subagent'),
      childAgentIdentity:
        childAgentIdentity ??
        (existing?.kind === 'child' ? existing.childAgentIdentity : undefined),
    };
    update((value) => ({
      ...value,
      tabs: value.tabs.some((entry) => entry.id === id)
        ? value.tabs.map((entry) => (entry.id === id ? tab : entry))
        : [...value.tabs, tab],
      selected: id,
    }));
    return true;
  };
  const openFile = (target: SessionFileTarget, title: string) => {
    if (pending.current || latest.current.restoring || latest.current.restoreIssue) return false;
    const fileKey =
      'handleId' in target
        ? target.source?.kind === 'upload'
          ? ['uploaded-source', target.source.identity]
          : target.source
            ? [
                'local-source',
                target.source.kind,
                target.source.messageId,
                target.source.identity,
                target.source.kind === 'message' ? target.source.path : target.source.fileIndex,
              ]
            : ['local', target.handleId]
        : 'messageId' in target
          ? ['plan-read', target.messageId]
          : target.fileId;
    const id = `file-${JSON.stringify([target.storeId, target.sessionId, fileKey])}`;
    const existing = latest.current.tabs.find((tab) => tab.id === id);
    const replacing =
      existing?.kind === 'file' &&
      'handleId' in existing.target &&
      'handleId' in target &&
      existing.target.handleId !== target.handleId;
    if (!canSelect(replacing ? undefined : id)) return false;
    intent.current++;
    const tab: SessionTab = {
      id,
      kind: 'file',
      target,
      title: title.trim().slice(0, 80) || uiText('files'),
    };
    if (replacing) closeFile?.(existing.target);
    update((value) => ({
      ...value,
      tabs: existing
        ? 'handleId' in target && target.source
          ? value.tabs.map((entry) => (entry.id === id ? tab : entry))
          : value.tabs
        : [...value.tabs, tab],
      selected: id,
    }));
    return true;
  };
  const openShell = (executionId: string, title: string) => {
    if (pending.current || latest.current.restoring || latest.current.restoreIssue) return false;
    if (!canSelect()) return false;
    const id = `shell-${executionId}`;
    const tab: SessionTab = {
      id,
      kind: 'shell',
      executionId,
      title: title.trim().slice(0, 80) || 'Shell',
    };
    intent.current++;
    update((value) => ({
      ...value,
      tabs: value.tabs.some((entry) => entry.id === id) ? value.tabs : [...value.tabs, tab],
      selected: id,
    }));
    return true;
  };
  const openSingleton = (
    kind: 'computer' | 'workspace' | 'changes' | 'trajectory',
    title: string,
  ) => {
    if (pending.current || latest.current.restoring || latest.current.restoreIssue) return false;
    if (!canSelect()) return false;
    intent.current++;
    update((value) => ({
      ...value,
      tabs: value.tabs.some((tab) => tab.kind === kind)
        ? kind === 'computer'
          ? value.tabs.map((tab) => (tab.kind === kind ? { ...tab, title } : tab))
          : value.tabs
        : [...value.tabs, { id: kind, kind, title }],
      selected: kind,
    }));
    return true;
  };
  const closeTab = (id: string, committed?: () => void) => {
    const before = latest.current;
    if (before.scope !== scope) return;
    const { tabs, selected } = before;
    const strip = tabs.filter(inTabStrip);
    const active = strip.some((tab) => tab.id === selected) ? selected : (strip[0]?.id ?? '');
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0 || !inTabStrip(tabs[index]!)) return;
    if (active === id && !canSelect()) return;
    const remaining = tabs.filter((tab) => tab.id !== id);
    const visible = remaining.filter(inTabStrip);
    const successor =
      active === id
        ? visible[
            Math.min(
              strip.findIndex((tab) => tab.id === id),
              visible.length - 1,
            )
          ]
        : undefined;
    const closeIntent = ++intent.current;
    const closeOwner = owner.current;
    const closedTab = tabs[index]!;
    if (canRunInBackground(closedTab)) {
      backgroundTab(scope, id, true);
      update((value) => ({
        ...value,
        tabs: tabs.map((tab) => (tab === closedTab ? { ...tab, background: true } : tab)),
        selected: active === id ? (successor?.id ?? '') : value.selected,
      }));
      committed?.();
      return;
    }
    const failed = () => {
      if (!closeOwner || owner.current !== closeOwner || currentAdmission.current !== admission)
        return;
      const value = latest.current;
      const unchangedIntent = intent.current === closeIntent;
      const restored = [...value.tabs];
      if (!restored.some((tab) => tab.id === id))
        restored.splice(Math.min(index, restored.length), 0, closedTab);
      const next = {
        ...value,
        tabs: restored,
        selected: unchangedIntent ? before.selected : value.selected,
        closingMessageBrowser:
          value.closingMessageBrowser === id ? undefined : value.closingMessageBrowser,
        closeReveal: value.closeReveal + (unchangedIntent && visible.length === 0 ? 1 : 0),
      };
      latest.current = next;
      setState(next);
    };
    let result: void | Promise<void>;
    try {
      // Capture and dispatch the exact Main page identity in the user's click
      // stack. No later DOM callback may look up a same-ID successor instead.
      result = closedTab.kind === 'browser' ? close.current?.(id) : undefined;
    } catch {
      failed();
      return;
    }
    update((value) => ({
      ...value,
      tabs: remaining,
      selected: active === id ? (successor?.id ?? '') : value.selected,
      closingMessageBrowser:
        result && id.startsWith(messageBrowserTabPrefix) ? id : value.closingMessageBrowser,
    }));
    if (closedTab.kind === 'file') fileClose.current?.(closedTab.target);
    committed?.();
    if (result)
      void Promise.resolve(result).then(() => {
        update((value) =>
          value.closingMessageBrowser === id
            ? { ...value, closingMessageBrowser: undefined }
            : value,
        );
      }, failed);
  };
  return {
    open,
    dockLayers,
    setDockLayer,
    restoredBrowserId: current.restoredBrowserId,
    revealBrowserId: current.revealBrowserId,
    restoring: current.restoring || browserPending || restorePending,
    restoreIssue: current.restoreIssue,
    closeReveal: current.closeReveal,
    tabs: strip,
    mountedTabs: tabs,
    revealTask,
    active,
    title,
    addBrowser: () => addBrowser(false),
    openMessageBrowser,
    openChild,
    openComputer: (title) => openSingleton('computer', title),
    openWorkspace: (title) => openSingleton('workspace', title),
    openTool: (kind) =>
      openSingleton(kind, uiText(kind === 'changes' ? 'changes' : 'executionTrace')),
    openFile,
    openShell,
    closeTab,
    select,
  };
}

function SessionTabsHeader({
  data,
  dispatch,
  onClose,
  visible,
  childPanelId,
}: SessionTabsHeaderPresentation & {
  visible: boolean;
  onClose: () => void;
  childPanelId?: string;
}) {
  const uiText = useTranslation('activity');

  const activeTab = useRef<HTMLDivElement>(null);
  const keyboardClose = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const closed = keyboardClose.current;
    if (!closed) return;
    keyboardClose.current = null;
    if (!visible || closed.isConnected) return;
    // The focused close button was removed. Leave newer focus and pointer actions alone.
    if (closed.ownerDocument.activeElement === closed.ownerDocument.body)
      activeTab.current
        ?.querySelector<HTMLButtonElement>('[role="tab"]')
        ?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    const tab = activeTab.current;
    const strip = tab?.parentElement;
    const selected = data.tabs.find(({ id }) => id === data.active);
    if (!visible || !selected || !tab || !strip) return;
    // A single chip is capped at the strip's width in CSS. It cannot need
    // horizontal scrolling; no geometry reads or observer on the new tab.
    if (data.tabs.length === 1) {
      strip.removeAttribute('data-overflowing');
      return;
    }
    // Opening a file can select a tab without moving keyboard focus. Reveal the
    // whole chip, including its close button, without scrolling its ancestors.
    const reveal = () => {
      const overflowing = strip.scrollWidth > strip.clientWidth;
      strip.toggleAttribute('data-overflowing', overflowing);
      if (!overflowing) return;
      const viewport = strip.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.left < viewport.left) strip.scrollLeft += item.left - viewport.left;
      else if (item.right > viewport.right) strip.scrollLeft += item.right - viewport.right;
    };
    // Managed child content may change a large part of the pane in this
    // commit. Read both chip bounds in the first ResizeObserver delivery.
    if (!childPanelId || selected.kind !== 'child' || typeof ResizeObserver === 'undefined')
      reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [childPanelId, visible, data.active, data.tabs]);
  return (
    <header className="right-sidebar-heading session-dock-heading session-tabs-heading">
      <TabsList aria-label={uiText('browserTabs')} className="session-tabs-list scroll-fade-x">
        {data.tabs.map((tab) => (
          <div
            className="session-tab"
            data-active={tab.id === data.active}
            key={tab.id}
            ref={tab.id === data.active ? activeTab : undefined}
          >
            <TabsTrigger
              value={tab.id}
              title={
                tab.kind === 'browser' && tab.browser?.controlled
                  ? uiText('sessionTabsAgentInControl', [tab.title])
                  : tab.title
              }
              aria-description={
                tab.kind === 'browser' && tab.browser?.controlled
                  ? uiText('agentInControl')
                  : undefined
              }
              {...(tab.kind === 'child' && childPanelId
                ? {
                    id: `${childPanelId}-tab-${tab.id}`,
                    'aria-controls': `${childPanelId}-${tab.id}`,
                  }
                : {})}
            >
              {tab.kind === 'child' ? (
                <ChildAgentIcon identity={tab.childAgentIdentity} />
              ) : tab.kind === 'browser' ? (
                tab.browser?.controlled ? (
                  <HugeiconsIcon
                    icon={browserControlIcon}
                    className="session-tab-control-icon"
                    aria-hidden="true"
                  />
                ) : (
                  <SiteMark
                    pixels={tab.browser?.siteIconPixels}
                    className="session-tab-site-icon"
                  />
                )
              ) : (
                <HugeiconsIcon icon={tabIcons[tab.kind]} aria-hidden="true" />
              )}
              <ButtonLabel className="session-tab-label">{tab.title}</ButtonLabel>
            </TabsTrigger>
            <Button
              className="ghost session-tab-close"
              size="icon-xs"
              aria-label={
                canRunInBackground(tab)
                  ? uiText('moveToBackground', [tab.title])
                  : uiText('closeTab', [tab.title])
              }
              title={
                canRunInBackground(tab)
                  ? uiText('keepAgentRunningInBackgroundClickThe')
                  : uiText('closeTab', [tab.title])
              }
              onClick={(event) => {
                keyboardClose.current =
                  event.detail === 0 &&
                  event.currentTarget.ownerDocument.activeElement === event.currentTarget
                    ? event.currentTarget
                    : null;
                dispatch({ type: 'close', id: tab.id });
              }}
            >
              <HugeiconsIcon icon={Cancel01Icon} />
            </Button>
          </div>
        ))}
      </TabsList>
      <Button
        className="ghost session-tab-add"
        size="icon-sm"
        aria-label={uiText('openNewTab')}
        title={uiText('openNewTab')}
        disabled={data.restoring || data.restoreIssue}
        onClick={() => dispatch({ type: 'add' })}
      >
        <HugeiconsIcon icon={Add01Icon} />
      </Button>
      <span className="session-dock-action-divider" aria-hidden="true" />
      <RightSidebarCloseButton label={uiText('closeBrowser')} onClose={onClose} />
    </header>
  );
}

function SessionTabsRestoreStatus({ data }: SessionTabsHeaderPresentation) {
  const uiText = useTranslation('activity');
  return data.restoring && data.tabs.length === 0 ? (
    <p role="status">{uiText('checkingRetainedPages')}</p>
  ) : null;
}

function dispatchTabsAction(
  owner: Pick<SessionTabsProps, 'model' | 'onClose' | 'workspace'>,
  action: Parameters<SessionTabsHeaderPresentation['dispatch']>[0],
) {
  switch (action.type) {
    case 'select':
      if (owner.model.tabs.some((tab) => tab.id === action.id)) owner.model.select(action.id);
      break;
    case 'close': {
      const tab = owner.model.tabs.find((tab) => tab.id === action.id);
      if (!tab) return;
      owner.model.closeTab(tab.id, () => {
        if (tab.kind === 'workspace') owner.workspace?.onClose();
        if (owner.model.tabs.length === 1) owner.onClose('last-tab');
      });
      break;
    }
    case 'add':
      owner.model.addBrowser();
      break;
  }
}

/** File and child readers belong only to the active, visible tab. Browser lifetime belongs to the model. */
export function SessionTabs({
  model,
  visible,
  present = true,
  retainSelectedFile = false,
  renderBrowser,
  renderTool,
  renderChildSession,
  childConversationCache,
  renderShell,
  renderFile,
  onChildSessionChange,
  workspace,
  onClose,
}: SessionTabsProps) {
  const uiText = useTranslation('activity');

  const { tabs, active, title } = model;
  const selected = tabs.find((tab) => tab.id === active);
  const selectedFile = selected?.kind === 'file' ? selected : undefined;
  // Do not open a new file in the background or retain an inactive file. Keep
  // only the already-presented owner until its still-open dock can draw again.
  const lastFile = useRef<SessionFileTarget | undefined>(undefined);
  const showFile = visible || (retainSelectedFile && selectedFile?.target === lastFile.current);
  useLayoutEffect(() => {
    lastFile.current = showFile ? selectedFile?.target : undefined;
  }, [showFile, selectedFile]);
  const localChrome: SessionTabsHeaderPresentation = {
    data: model,
    dispatch: (action) => dispatchTabsAction({ model, onClose, workspace }, action),
  };
  const child = visible && selected?.kind === 'child' ? selected : undefined;
  const childSessionId = child?.sessionId;
  const childExecutionId = child?.executionId;
  const childReadActive = child && childConversationCache?.readActive(child);
  const retainedChild = childReadActive !== undefined ? child : undefined;
  const childPanelId = useId();
  const managedChild = selected?.kind === 'child' && childConversationCache ? selected : undefined;
  const renderChild = (tab: Extract<SessionTab, { kind: 'child' }>) =>
    renderChildSession?.({
      sessionId: tab.sessionId,
      executionId: tab.executionId,
      onTitleChange: (value) => title(tab.id, value),
    });
  const childChange = useRef(onChildSessionChange);
  childChange.current = onChildSessionChange;
  useEffect(() => {
    childChange.current?.(
      childSessionId ? { sessionId: childSessionId, executionId: childExecutionId } : undefined,
    );
  }, [childSessionId, childExecutionId]);
  useEffect(() => () => childChange.current?.(undefined), []);
  return (
    <aside
      className={`session-tabs${present ? ' right-sidebar' : ''}`}
      id="session-tabs"
      aria-label={uiText('browser')}
      hidden={!present}
      aria-hidden={!visible}
      inert={!visible}
    >
      <Tabs className="session-tabs-root" value={active} onValueChange={model.select}>
        <SessionTabsHeader
          {...localChrome}
          visible={present && visible}
          onClose={() => onClose()}
          childPanelId={childConversationCache ? childPanelId : undefined}
        />
        <SessionTabsRestoreStatus {...localChrome} />
        {childConversationCache && (
          <div
            className="session-tab-content"
            id={managedChild && `${childPanelId}-${managedChild.id}`}
            role="tabpanel"
            aria-labelledby={managedChild && `${childPanelId}-tab-${managedChild.id}`}
            data-state={managedChild ? 'active' : 'inactive'}
            hidden={!managedChild}
            tabIndex={managedChild ? 0 : undefined}
          >
            <div className={child ? 'session-tab-child' : undefined}>
              <ConversationCache
                identity={JSON.stringify([childConversationCache.parent, retainedChild?.id])}
                loading={false}
                visible={!!retainedChild}
                cache={{
                  ...childConversationCache,
                  warmViewport: childConversationCache.restoreInteractive === undefined,
                  readActive: childReadActive === true,
                }}
                deferRestore={childConversationCache.restoreInteractive === undefined}
              >
                <>{retainedChild && renderChild(retainedChild)}</>
              </ConversationCache>
              {child && !retainedChild && renderChild(child)}
            </div>
          </div>
        )}
        {(model.mountedTabs ?? tabs)
          .filter((tab) => tab !== managedChild)
          .map((tab) =>
            childConversationCache && tab.kind === 'child' ? (
              <div
                key={tab.id}
                id={`${childPanelId}-${tab.id}`}
                role="tabpanel"
                hidden
                aria-labelledby={`${childPanelId}-tab-${tab.id}`}
              />
            ) : (
              <TabsContent className="session-tab-content" value={tab.id} key={tab.id} forceMount>
                {tab.kind === 'file' ? (
                  showFile && active === tab.id ? (
                    renderFile?.({ target: tab.target, visible })
                  ) : null
                ) : tab.kind === 'workspace' ? (
                  <div className="session-tab-workspace">
                    {workspace?.render(visible && active === tab.id)}
                  </div>
                ) : tab.kind === 'child' ? (
                  visible && active === tab.id ? (
                    <div className="session-tab-child">{renderChild(tab)}</div>
                  ) : null
                ) : tab.kind === 'shell' ? (
                  visible && active === tab.id ? (
                    renderShell?.(tab.executionId, (value) => title(tab.id, value))
                  ) : null
                ) : tab.kind === 'computer' ||
                  tab.kind === 'changes' ||
                  tab.kind === 'trajectory' ? (
                  renderTool?.(tab.kind, visible && active === tab.id)
                ) : renderBrowser ? (
                  renderBrowser({
                    id: tab.id,
                    visible: visible && active === tab.id,
                    onTitleChange: (value, info) => title(tab.id, value, info),
                  })
                ) : null}
              </TabsContent>
            ),
          )}
      </Tabs>
    </aside>
  );
}
