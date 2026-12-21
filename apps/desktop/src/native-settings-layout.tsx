import {
  Button,
  Input,
  SettingsNavigationIcon,
  SidebarNavigationAction,
  SidebarNavigationHeading,
  SidebarNavigationList,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { NativeSettingsDetailNavigation } from './native-settings-heading';
import './native-settings-layout.css';

export type NativeSettingsPage =
  | 'general'
  | 'appearance'
  | 'network'
  | 'providers'
  | 'modelRoles'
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
    general: { label: copy('general'), icon: 'general' },
    network: { label: copy('network'), icon: 'network' },
    appearance: { label: copy('appearance'), icon: 'appearance' },
    providers: { label: copy('providers'), icon: 'providers' },
    modelRoles: { label: copy('roles'), icon: 'roles' },
    tools: { label: copy('settingsTools'), icon: 'tools' },
    environment: { label: copy('executionEnvironment'), icon: 'environment' },
  } as const;

  const groups = [
    { label: copy('app'), pages: ['general', 'appearance'] },
    { label: copy('settingsAgent'), pages: ['modelRoles', 'tools'] },
    { label: copy('settingsWorkspace'), pages: ['environment'] },
    { label: copy('settingsConnections'), pages: ['providers', 'network'] },
  ] as const;
  const [search, setSearch] = useState('');
  const settings = useTranslation('settings');
  const language = useTranslation('language');
  const keywords = {
    general: [language('language')],
    appearance: [copy('theme')],
    environment: [copy('openWith'), copy('shell'), copy('defaultTree')],
    tools: [
      copy('computerControl'),
      copy('browserControl'),
      settings('allowBrowserControl'),
      settings('allowComputerControl'),
      ...(canReadWebSearch ? [copy('searchWeb'), settings('searchProvider')] : []),
    ],
    modelRoles: [
      settings('fastModel'),
      settings('chatTitles'),
      settings('automaticApproval'),
      settings('reasoningEffort'),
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
          <CloseIcon />
        </Button>
      </header>
      <aside className="native-settings-rail">
        <Input
          data-settings-search=""
          type="search"
          aria-label={copy('searchSettings')}
          placeholder={copy('searchSettings')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && search) {
              event.preventDefault();
              event.stopPropagation();
              setSearch('');
            }
          }}
        />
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
                    icon={
                      icon === 'appearance' ? (
                        <AppearanceIcon />
                      ) : (
                        <SettingsNavigationIcon name={icon} />
                      )
                    }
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

function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
    >
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  );
}

function AppearanceIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" />
    </svg>
  );
}
