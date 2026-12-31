import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  ErrorFeedbackContext,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopEditor } from './file-changes-bridge';
import { NativeArchiveSettings } from './native-archive-settings';
import type {
  NativeSettingsCommit,
  NativeSettingsEditorControl,
  NativeSettingsRequestPort,
} from './native-bridge';
import { useNativeErrorFeedback } from './native-error-feedback';
import { NativeEnvironmentSettings, NativeGeneralSettings } from './native-general-settings';
import { NativeToast } from './native-message';
import { NativeNetworkSettings } from './native-network-settings';
import { NativeProviderModelSettings } from './native-provider-model-settings';
import type { NativeSettingsState } from './native-settings-bridge';
import { NativeSettingsDiscard, NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsLayout, type NativeSettingsPage } from './native-settings-layout';
import { NativeSkillsSettings } from './native-skills-settings';
import { StorageTrees } from './native-storage-management';
import { NativeStorageSettings } from './native-storage-settings';
import type { ThemePreference } from './native-theme';
import { NativeBoundWebSearchSettings } from './native-web-search-settings';
import { NativeWorktreeSettings } from './native-worktree-settings';
import type { StorageUsage } from './storage-usage';

import './native-settings-workspace.css';

function ThemeScene({ mode }: { mode: 'light' | 'dark' }) {
  const sky = useId();
  const day = mode === 'light';
  return (
    <svg aria-hidden="true" data-theme={mode} viewBox="0 0 240 132">
      <defs>
        <linearGradient id={sky} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={day ? '#a9c8f0' : '#141c41'} />
          <stop offset=".62" stopColor={day ? '#f7e2dc' : '#575990'} />
          <stop offset="1" stopColor={day ? '#ffcca6' : '#ad81a3'} />
        </linearGradient>
      </defs>
      <path fill={`url(#${sky})`} d="M0 0h240v132H0z" />
      {day ? (
        <g fill="#fff7da">
          <circle cx="46" cy="31" r="18" opacity=".2" />
          <circle cx="46" cy="31" r="12" />
        </g>
      ) : (
        <g fill="#fff6db">
          <path d="M196 19a12 12 0 1 0 10 18 13 13 0 0 1-10-18Z" />
          <path d="m157 23 1 3 3 1-3 1-1 3-1-3-3-1 3-1zM51 16l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" />
          <path
            d="M22 39h.1M85 28h.1M125 13h.1M177 12h.1M222 43h.1M136 36h.1M70 10h.1"
            stroke="#fff"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </g>
      )}
      <path fill={day ? '#c1bddb' : '#494d83'} d="M0 74 37 55 83 77 144 58 193 74 240 48V132H0Z" />
      <path fill={day ? '#929eca' : '#333967'} d="M0 62 45 83 97 71 155 95 217 68 240 76V132H0Z" />
      <path fill={day ? '#6c81ab' : '#242746'} d="M0 96Q64 70 121 106Q188 109 240 85V132H0Z" />
      <g transform="translate(34 44)">
        <rect x="-2" y="1" width="176" height="97" rx="10" fill="#11152a" opacity=".12" />
        <rect width="172" height="96" rx="8" fill="var(--background)" />
        <path d="M8 0H49V96H0V8Q0 0 8 0Z" fill="var(--sidebar)" />
        <path d="M9 9h4l-4 6zm7 0h3l-4 6h-3zm-7 6h3l-3 4zm4 0h3l3 4h-3z" fill="var(--primary)" />
        <rect x="6" y="26" width="37" height="11" rx="3" fill="var(--control-selected)" />
        <g stroke="var(--foreground)" strokeLinecap="round">
          <path d="M11 31.5h21M11 44h24M11 56h16" opacity=".45" strokeWidth="2.5" />
          <path d="M61 13h31" strokeWidth="3" opacity=".65" />
          <path d="M61 48h71M61 56h46" strokeWidth="3" opacity=".38" />
        </g>
        <rect x="107" y="24" width="53" height="14" rx="7" fill="var(--message-tint)" />
        <rect x="60" y="69" width="100" height="23" rx="7" fill="var(--field-background)" />
        <circle cx="149" cy="80" r="6" fill="var(--primary)" />
        <path
          stroke="var(--background)"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          d="M149 83v-6m-2 2 2-2 2 2"
        />
      </g>
    </svg>
  );
}

function ThemePreview({ theme }: { theme: ThemePreference }) {
  return (
    <span className="theme-preview" aria-hidden="true">
      {theme !== 'dark' && <ThemeScene mode="light" />}
      {theme !== 'light' && <ThemeScene mode="dark" />}
    </span>
  );
}

type SettingsProps = {
  bridge: NativeSettingsRequestPort;
  state: NativeSettingsState;
  onClose(): void;
  onEditorChange(editor: DesktopEditor): void;
  onThemeChange(theme: ThemePreference): void;
  onSaved(commit?: NativeSettingsCommit): void;
  retentionKey?: object;
  watchClose?: import('./native-settings-bridge').NativeSettingsOverlayBridge['watchClose'];
};

export function NativeSettingsWorkspace({
  bridge,
  state,
  onClose,
  onEditorChange,
  onThemeChange,
  onSaved,
  retentionKey,
  watchClose,
}: SettingsProps) {
  const settingsCopy = useTranslation('settings');

  const copy = useTranslation('common');

  const themeHint = useId();
  const themes = [
    ['system', copy('system')],
    ['light', copy('light')],
    ['dark', copy('dark')],
  ] as const;

  const [page, setPage] = useState<NativeSettingsPage>('general');
  const [editorHost, setEditorHost] = useState<HTMLDivElement | null>(null);
  const [toastHost, setToastHost] = useState<HTMLDivElement | null>(null);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const editorControl = useRef<NativeSettingsEditorControl | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const { generation, storeId, selection } = state;
  const storageScope = JSON.stringify([state.instanceId, generation, storeId]);
  const [storage, setStorage] = useState<{ scope: string; usage: StorageUsage }>();
  const rememberStorage = useCallback(
    (usage: StorageUsage) => {
      setStorage({ scope: storageScope, usage });
    },
    [storageScope],
  );
  const feedback = useNativeErrorFeedback(
    JSON.stringify([state.instanceId, generation, storeId, page]),
  );
  const scope = JSON.stringify([state.instanceId, generation, storeId, page]);
  const modelWriting = useRef(false);
  const deferredNavigation = useRef<(() => void) | null>(null);
  const onModelWritingChange = useCallback((writing: boolean) => {
    modelWriting.current = writing;
    if (!writing && deferredNavigation.current) {
      const navigate = deferredNavigation.current;
      deferredNavigation.current = null;
      queueMicrotask(navigate);
    }
  }, []);
  const scopeOwner = useRef(scope);
  useLayoutEffect(() => {
    scopeOwner.current = scope;
    return () => {
      scopeOwner.current = '';
    };
  }, [scope]);
  const guard = (proceed: () => void, confirmDraft = true) => {
    const editor = editorControl.current;
    const act = () => {
      if (
        scopeOwner.current !== scope ||
        editorControl.current !== editor ||
        editor?.blocksNavigation?.()
      )
        return;
      if (confirmDraft && editor?.hasUnsavedChanges?.()) {
        setDiscard(() => () => {
          if (scopeOwner.current === scope && editorControl.current === editor) proceed();
        });
      } else proceed();
    };
    // Model toggles and search bindings share this instance-owned write boundary.
    // Keep the instance-owned request port until its active writes have drained.
    if (modelWriting.current) deferredNavigation.current = act;
    else act();
  };
  const closeEditor = () => guard(() => editorControl.current?.close());
  const closeSettings = () => guard(onClose);
  const requestClose = useEffectEvent(() => {
    if (!discard) closeSettings();
  });
  useLayoutEffect(
    () => watchClose?.(state.instanceId, () => requestClose()),
    [watchClose, state.instanceId],
  );
  const changePage = (value: NativeSettingsPage) =>
    guard(() => {
      editorControl.current?.close();
      setPage(value);
    });
  return (
    <ErrorFeedbackContext.Provider value={feedback.report}>
      <Dialog
        modal={false}
        open
        onOpenChange={(open) => {
          if (!open && !discard) closeSettings();
        }}
      >
        <DialogContent
          className="kite-client desktop-settings-dialog native-settings-floating"
          ref={setToastHost}
          showOverlay={false}
          showCloseButton={false}
          onOpenAutoFocus={() => {
            const active = document.activeElement;
            returnFocus.current = active instanceof HTMLElement ? active : null;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocus.current;
            if (
              document.activeElement === document.body &&
              target?.isConnected &&
              target !== document.body &&
              !target.closest('[inert]')
            )
              target.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            if (document.activeElement?.closest('.client-panels')) {
              event.preventDefault();
              return;
            }
            if (
              event.target instanceof Element &&
              (event.target.hasAttribute('data-model-window-input') ||
                event.target.hasAttribute('data-settings-search-clear') ||
                (event.target instanceof HTMLInputElement &&
                  event.target.hasAttribute('data-settings-search') &&
                  event.target.value))
            ) {
              event.preventDefault();
              return;
            }
            if (discard) {
              event.preventDefault();
              return;
            }
            if (editorControl.current) {
              event.preventDefault();
              closeEditor();
            }
          }}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogTitle className="sr-only">{copy('settings')}</DialogTitle>
          <DialogDescription className="sr-only">{copy('configure')}</DialogDescription>
          <NativeSettingsLayout
            page={page}
            onPageChange={changePage}
            canReadWebSearch={state.canReadWebSearch}
            onClose={() => guard(onClose, page !== 'providers')}
            onEditorBack={closeEditor}
            setEditorHost={setEditorHost}
          >
            {page === 'general' ? (
              <NativeGeneralSettings
                retentionKey={retentionKey}
                bridge={bridge}
                generation={generation}
                editor={state.editor}
                onEditorChange={onEditorChange}
              />
            ) : page === 'environment' ? (
              <NativeEnvironmentSettings
                bridge={bridge}
                generation={generation}
                storeId={storeId}
                windowsShell={state.windowsShell}
                canConfigureWorktrees={state.canConfigureWorktrees}
              />
            ) : page === 'network' ? (
              <NativeNetworkSettings bridge={bridge} generation={generation} storeId={storeId} />
            ) : page === 'worktrees' ? (
              <section
                key={scope}
                className="general-settings worktree-settings"
                aria-label={copy('worktree')}
              >
                <NativeSettingsHeading title={copy('worktree')} />
                {state.canConfigureWorktrees && storeId && (
                  <NativeWorktreeSettings
                    bridge={bridge}
                    generation={generation}
                    storeId={storeId}
                  />
                )}
                <StorageTrees bridge={bridge} generation={generation} storeId={storeId} />
              </section>
            ) : page === 'storage' ? (
              <NativeStorageSettings
                usage={storage?.scope === storageScope ? storage.usage : undefined}
                onUsage={rememberStorage}
                onArchive={() => changePage('archive')}
                onWorktrees={() => changePage('worktrees')}
                key={scope}
                bridge={bridge}
                generation={generation}
                storeId={storeId}
              />
            ) : page === 'archive' ? (
              <NativeArchiveSettings
                key={scope}
                bridge={bridge}
                generation={generation}
                storeId={storeId}
                revision={state.archiveRevision}
              />
            ) : page === 'appearance' ? (
              <section className="general-settings" aria-label={copy('appearanceSettings')}>
                <NativeSettingsHeading title={copy('appearance')} />
                <div className="settings-row">
                  <span>
                    <strong>{copy('theme')}</strong>
                    <small id={themeHint}>{copy('themeHint')}</small>
                  </span>
                  <fieldset
                    className="theme-options"
                    aria-label={copy('theme')}
                    aria-describedby={themeHint}
                  >
                    {themes.map(([value, label]) => (
                      <label className="theme-option" key={value}>
                        <ThemePreview theme={value} />
                        <input
                          type="radio"
                          name="theme"
                          value={value}
                          checked={state.appearance === value}
                          onChange={() => onThemeChange(value)}
                        />
                        <span className="theme-option-label">{label}</span>
                        <span className="theme-option-check" aria-hidden="true">
                          <SettingsActionIcon name="confirm" />
                        </span>
                      </label>
                    ))}
                  </fieldset>
                </div>
              </section>
            ) : page === 'tools' ? (
              <section className="general-settings" aria-label={copy('settingsTools')}>
                <NativeSettingsHeading title={copy('settingsTools')} />
                <div>
                  {state.canReadWebSearch &&
                    (storeId ? (
                      <NativeBoundWebSearchSettings
                        onWritingChange={onModelWritingChange}
                        bridge={bridge}
                        generation={generation}
                        storeId={storeId}
                        sessionId={state.webSearchSessionId}
                      />
                    ) : (
                      <p role="status">{settingsCopy('webSearchSettingsUnsupportedForThis')}</p>
                    ))}
                  <NativeSkillsSettings
                    bridge={bridge}
                    generation={generation}
                    storeId={storeId}
                    panelHost={null}
                    surface="controls"
                  />
                </div>
              </section>
            ) : (
              <NativeProviderModelSettings
                key={JSON.stringify([
                  generation,
                  storeId,
                  selection?.session.id,
                  selection?.viewSelection,
                ])}
                panelHost={editorHost}
                toastHost={toastHost}
                editorControl={editorControl}
                onRequestEditorClose={closeEditor}
                bridge={bridge}
                generation={generation}
                selection={selection}
                storeId={storeId}
                providerSubmissions={state.providerSubmissions ?? []}
                modelSubmissions={state.modelSubmissions ?? []}
                onSaved={onSaved}
                retentionKey={retentionKey}
                onModelWritingChange={onModelWritingChange}
              />
            )}
          </NativeSettingsLayout>
          <NativeToast
            container={toastHost ?? undefined}
            message={feedback.message}
            onDismiss={feedback.dismiss}
          />
          <NativeSettingsDiscard discard={discard} onClose={() => setDiscard(null)} />
        </DialogContent>
      </Dialog>
    </ErrorFeedbackContext.Provider>
  );
}
