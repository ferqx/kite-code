import type { AppCategoryFilter } from '@kite-ai/plugins';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
import { NativePluginDirectory } from './native-plugins-settings';
import type { NativeSettingsPluginSession, NativeSettingsState } from './native-settings-bridge';
import { NativeSettingsDetailNavigation, NativeSettingsDiscard } from './native-settings-heading';

import '../../../packages/plugins/assets/styles/native-plugin-marketplace.css';

export type PluginCategory = 'marketplace' | 'skills' | 'mcp';
export type NativeMarketplaceBrowseState = {
  identity: string;
  tab: PluginCategory;
  searches: Partial<Record<PluginCategory, string>>;
  scroll: Record<PluginCategory, number>;
  installedOnly?: boolean;
  appCategory?: AppCategoryFilter;
};
export type PluginBackLink = { label: string; disabled: boolean };
export type PluginPageNavigation = {
  guard(proceed: () => void): void;
  back(): void;
};

type PageState = Pick<
  NativeSettingsState,
  'generation' | 'storeId' | 'workspaceId' | 'pluginMcpSessionId' | 'userMcpSubmissions'
>;
export type PluginPageOptions = {
  browse?: RefObject<NativeMarketplaceBrowseState | undefined>;
  viewport: RefObject<HTMLDivElement | null>;
  controls: RefObject<HTMLDivElement | null>;
  paused: boolean;
  settingsOpen: boolean;
  selecting: boolean;
  registrationRevision?: number;
  onTryExample?(draft: string): void;
};

export function NativePluginsPage({
  bridge,
  state,
  settingsOpen,
  selectingSession = false,
  registrationRevision,
  onTryExample,
  marketplaceBrowse,
  onReturnToSession,
  navigation,
  onDetailChange,
}: {
  bridge: NativeSettingsRequestPort;
  state: PageState;
  settingsOpen: boolean;
  selectingSession?: boolean;
  registrationRevision?: number;
  onTryExample?(draft: string): void;
  marketplaceBrowse?: RefObject<NativeMarketplaceBrowseState | undefined>;
  onReturnToSession?(scope: NativeSettingsPluginSession): void;
  navigation?: RefObject<PluginPageNavigation | null>;
  onDetailChange?(link: PluginBackLink | undefined): void;
}) {
  const settingsCopy = useTranslation('settings');

  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const editor = useRef<NativeSettingsEditorControl | null>(null);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const [writing, setWriting] = useState(false);
  const { generation, storeId, workspaceId, pluginMcpSessionId: sessionId } = state;
  const scope = JSON.stringify([generation, storeId, workspaceId, sessionId]);
  const current = useRef(scope);
  useLayoutEffect(() => {
    current.current = scope;
    setDiscard(null);
  }, [scope]);
  function guard(proceed: () => void) {
    const control = editor.current;
    if (discard || writing || control?.blocksNavigation?.()) return;
    if (!control?.hasUnsavedChanges?.()) return proceed();
    setDiscard(() => () => {
      if (current.current === scope && control === editor.current && !control.blocksNavigation?.())
        proceed();
    });
  }
  const back = () => guard(() => editor.current?.close());
  useLayoutEffect(() => {
    if (!navigation) return;
    navigation.current = { guard, back };
    return () => {
      navigation.current = null;
    };
  });
  // The current editor is a regular child of the utility page. Its controls
  // and scroll area stay separate from the preserved catalogue.
  useLayoutEffect(() => {
    if (!panelHost || !onDetailChange) return;
    const observe = () =>
      onDetailChange(
        panelHost.firstElementChild
          ? {
              label:
                marketplaceBrowse?.current?.tab === 'skills'
                  ? settingsCopy('backToSkills')
                  : marketplaceBrowse?.current?.tab === 'mcp'
                    ? settingsCopy('backToMCP')
                    : settingsCopy('backToPlugins'),
              disabled: writing,
            }
          : undefined,
      );
    const observer = new MutationObserver(observe);
    observer.observe(panelHost, { childList: true });
    observe();
    return () => {
      observer.disconnect();
      onDetailChange(undefined);
    };
  }, [panelHost, onDetailChange, marketplaceBrowse, writing, settingsCopy]);
  useLayoutEffect(() => {
    const list = viewport.current,
      header = controls.current;
    if (!list || !header) return;
    const update = () => {
      // A detail hides the catalogue. Keep the last inset until it is laid out again.
      // Rounding the sticky inset shifts the rail when a short list limits its travel.
      const height = Number.parseFloat(getComputedStyle(header).height) || header.offsetHeight;
      if (height) {
        list.style.scrollPaddingBlockStart = `${height + 4}px`;
        list.style.setProperty('--plugin-controls-height', `${height}px`);
      }
      if (list.clientHeight) {
        list.style.setProperty('--plugin-list-height', `${list.clientHeight}px`);
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(header);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (settingsOpen || discard) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !editor.current)
        return;
      if (
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]',
        )
      )
        return;
      event.preventDefault();
      back();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  });
  return (
    <NativeSettingsDetailNavigation.Provider value>
      <div className="kite-plugin-page">
        <NativePluginDirectory
          bridge={bridge}
          generation={generation}
          storeId={storeId}
          workspaceId={workspaceId}
          pluginMcpSessionId={sessionId}
          submissions={state.userMcpSubmissions ?? []}
          panelHost={panelHost}
          editorControl={editor}
          onRequestEditorClose={back}
          onReturnToSession={() => {
            if (storeId && workspaceId && sessionId && current.current === scope)
              guard(() =>
                onReturnToSession?.({
                  generation,
                  expectedStoreId: storeId,
                  workspaceId,
                  sessionId,
                }),
              );
          }}
          onNavigate={guard}
          onWritingChange={setWriting}
          page={{
            viewport,
            controls,
            paused: settingsOpen || selectingSession,
            settingsOpen,
            selecting: selectingSession,
            registrationRevision,
            browse: marketplaceBrowse,
            onTryExample,
          }}
        />
        <div className="plugin-page-detail">
          <div ref={setPanelHost} className="plugin-page-editor" />
        </div>
        <NativeSettingsDiscard discard={discard} onClose={() => setDiscard(null)} />
      </div>
    </NativeSettingsDetailNavigation.Provider>
  );
}
