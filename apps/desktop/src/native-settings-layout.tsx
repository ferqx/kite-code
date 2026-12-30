import {
  Button,
  Input,
  NAVIGATION_MIN_WIDTH,
  SettingsActionIcon,
  SettingsNavigationIcon,
  SidebarNavigationAction,
  SidebarNavigationHeading,
  SidebarNavigationList,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { NativeSettingsDetailNavigation } from './native-settings-heading';
import './native-settings-layout.css';

export type NativeSettingsPage =
  | 'general'
  | 'appearance'
  | 'storage'
  | 'worktrees'
  | 'archive'
  | 'network'
  | 'providers'
  | 'tools'
  | 'environment';

export function NativeSettingsLayout({
  page,
  onPageChange,
  canReadWebSearch,
  navigationDisabled,
  onClose,
  onEditorBack,
  setEditorHost,
  children,
}: {
  readonly page: NativeSettingsPage;
  readonly onPageChange: (page: NativeSettingsPage) => void;
  readonly canReadWebSearch?: boolean;
  readonly navigationDisabled?: boolean;
  readonly onClose: () => void;
  readonly onEditorBack?: () => void;
  readonly setEditorHost: (host: HTMLDivElement | null) => void;
  readonly children: ReactNode;
}) {
  const copy = useTranslation('common');

  const [showCategories, setShowCategories] = useState(false);
  const categories = {
    general: { label: copy('general'), icon: 'preferences' },
    network: { label: copy('network'), icon: 'network' },
    appearance: { label: copy('appearance'), icon: 'appearance' },
    storage: { label: copy('storage'), icon: 'storage' },
    worktrees: { label: copy('worktree'), icon: 'worktrees' },
    archive: { label: copy('archiveChat'), icon: 'archive' },
    providers: { label: copy('providers'), icon: 'providers' },
    tools: { label: copy('settingsTools'), icon: 'tools' },
    environment: { label: copy('executionEnvironment'), icon: 'environment' },
  } as const;

  const groups = [
    { label: copy('app'), pages: ['general', 'appearance', 'archive', 'storage'] },
    { label: copy('settingsAgent'), pages: ['tools', 'environment', 'worktrees'] },
    { label: copy('settingsConnections'), pages: ['providers', 'network'] },
  ] as const;
  const [search, setSearch] = useState('');
  useLayoutEffect(() => {
    if (page === 'worktrees' || page === 'archive') setSearch('');
  }, [page]);
  const searchInput = useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    setSearch('');
    searchInput.current?.focus({ preventScroll: true });
  };
  const handleSearchKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !search) return;
    event.preventDefault();
    event.stopPropagation();
    clearSearch();
  };
  const settings = useTranslation('settings');
  const language = useTranslation('language');
  const keywords = {
    general: [language('language'), copy('openWith')],
    appearance: [copy('theme')],
    storage: [
      copy('storageSessions'),
      copy('storageLibrary'),
      copy('storageWorktrees'),
      copy('storageOther'),
    ],
    archive: [copy('searchArchive'), copy('archivedChats'), copy('findChat')],
    worktrees: [copy('defaultTree'), copy('storageTrees')],
    environment: [copy('shell'), copy('defaultTree')],
    tools: [
      copy('computerControl'),
      copy('browserControl'),
      settings('allowBrowserControl'),
      settings('allowComputerControl'),
      ...(canReadWebSearch ? [copy('searchWeb'), settings('searchProvider')] : []),
    ],
    providers: ['API', 'HTTP'],
    network: ['MCP', settings('skipMcpTls')],
  };
  const query = search.trim().toLowerCase();
  const visibleGroups = groups
    .map(({ label, pages }) => ({
      label,
      pages: pages.filter((key) =>
        [label, categories[key].label, ...keywords[key]].some((value) =>
          value.toLowerCase().includes(query),
        ),
      ),
    }))
    .filter((group) => group.pages.length);

  const listNames: Partial<Record<NativeSettingsPage, string>> = {
    providers: copy('providers'),
  };

  const categoriesNav = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const [hasEditor, setHasEditor] = useState(false);
  useLayoutEffect(() => {
    const host = editorHost.current;
    if (!host) return;
    const readEditor = () =>
      Array.from(host.children).some((child) => child.classList.contains('right-sidebar'));
    let previous = readEditor();
    setHasEditor(previous);
    // Forms own their portals. Only observing the host's direct children keeps
    // portal edits out of navigation and lets its one button track the view before paint.
    const observer = new MutationObserver(() => {
      const next = readEditor();
      if (next === previous) return;
      previous = next;
      flushSync(() => setHasEditor(next));
    });
    observer.observe(host, { childList: true });
    return () => observer.disconnect();
  }, []);
  const editorBack = hasEditor && onEditorBack;
  const registerEditorHost = useCallback(
    (host: HTMLDivElement | null) => {
      editorHost.current = host;
      setEditorHost(host);
    },
    [setEditorHost],
  );
  const moveFocus = useRef(false);
  const goToCategories = () => {
    moveFocus.current = true;
    setSearch('');
    setShowCategories(true);
  };
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    const target = showCategories
      ? categoriesNav.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      : backButton.current;
    if (target?.getClientRects().length) target.focus();
  }, [showCategories]);
  return (
    <div
      className="settings desktop-settings native-settings-layout"
      style={{ '--settings-rail-width': `${NAVIGATION_MIN_WIDTH}px` } as CSSProperties}
      data-narrow-screen={showCategories ? 'categories' : 'page'}
    >
      <header className="native-settings-titlebar">
        <span className="native-settings-title">{copy('settings')}</span>
        <div className="native-settings-titlebar-start">
          {!editorBack && <h2 className="native-settings-page-title">{categories[page].label}</h2>}
          <div className="native-settings-topbar">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="native-settings-back"
              data-back-to={editorBack ? 'list' : 'categories'}
              disabled={navigationDisabled}
              ref={backButton}
              onClick={editorBack || goToCategories}
            >
              <SettingsNavigationIcon name="back" />
              {editorBack ? (listNames[page] ?? categories[page].label) : copy('settings')}
            </Button>
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="native-settings-close"
          aria-label={copy('closeSettings')}
          disabled={navigationDisabled}
          onClick={onClose}
        >
          <SettingsActionIcon name="clear" />
        </Button>
      </header>
      <aside className="native-settings-rail">
        <div className="relative mb-[16px] flex items-center">
          <Input
            ref={searchInput}
            variant="outline"
            className="rounded-full pe-8 [&::-webkit-search-cancel-button]:hidden"
            data-settings-search=""
            type="search"
            aria-label={copy('searchSettings')}
            placeholder={copy('searchSettings')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={handleSearchKey}
          />
          {search && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="absolute end-1 rounded-full text-muted-foreground"
              data-settings-search-clear=""
              aria-label={settings('clearSearch')}
              onClick={clearSearch}
              onKeyDown={handleSearchKey}
            >
              <SettingsActionIcon name="clear" />
            </Button>
          )}
        </div>
        {!visibleGroups.length && <p role="status">{copy('noSettingsFound')}</p>}
        <SidebarNavigationList aria-label={copy('categories')} ref={categoriesNav}>
          {visibleGroups.map((group) => (
            <SidebarNavigationList as="section" key={group.label} aria-label={group.label}>
              <SidebarNavigationHeading label={group.label} />
              {group.pages.map((key) => {
                const { label, icon } = categories[key];

                return (
                  <SidebarNavigationAction
                    key={key}
                    icon={<SettingsNavigationIcon name={icon} />}
                    aria-pressed={page === key}
                    disabled={navigationDisabled}
                    onClick={() => {
                      setSearch('');
                      if (page !== key) onPageChange(key);
                      if (showCategories) moveFocus.current = true;
                      setShowCategories(false);
                    }}
                  >
                    {label}
                  </SidebarNavigationAction>
                );
              })}
            </SidebarNavigationList>
          ))}
        </SidebarNavigationList>
      </aside>
      <div className="native-settings-page">
        <div className="native-settings-workspace">
          <div className="settings-content">
            <NativeSettingsDetailNavigation.Provider value={Boolean(onEditorBack)}>
              {children}
            </NativeSettingsDetailNavigation.Provider>
          </div>
          <div className="settings-editor-panel" ref={registerEditorHost} />
        </div>
      </div>
    </div>
  );
}
