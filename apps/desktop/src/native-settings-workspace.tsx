import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  ErrorFeedbackContext,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopEditor } from './file-changes-bridge';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
import { useNativeErrorFeedback } from './native-error-feedback';
import { NativeGeneralSettings } from './native-general-settings';
import { NativeToast } from './native-message';
import { NativeModelRoleSettingsPage } from './native-model-role-settings';
import { NativeNetworkSettings } from './native-network-settings';
import { NativePluginConnectionDialog } from './native-plugin-connections';
import { NativeProviderModelSettings } from './native-provider-model-settings';
import {
  isNativePluginDialog,
  type NativeSettingsPluginSession,
  type NativeSettingsState,
} from './native-settings-bridge';
import { NativeSettingsDiscard, NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsLayout, type NativeSettingsPage } from './native-settings-layout';
import { NativeSkillsSettings } from './native-skills-settings';
import type { ThemePreference } from './native-theme';
import { NativeBoundWebSearchSettings } from './native-web-search-settings';

import './native-settings-workspace.css';

function ThemePreview({ theme }: { theme: ThemePreference }) {
  return (
    <span className="theme-preview">
      {(['light', 'dark'] as const).map(
        (mode) =>
          (theme === 'system' || theme === mode) && (
            <svg
              key={mode}
              aria-hidden="true"
              data-theme={mode}
              viewBox="0 0 160 96"
              fill="var(--muted-foreground)"
            >
              <path fill="var(--sidebar)" d="M0 0h46v96H0z" />
              <circle cx="11" cy="12" r="4" fill="var(--primary)" />
              <rect x="6" y="24" width="34" height="9" rx="3" fill="var(--control-selected)" />
              <path
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity=".45"
                d="M11 28h19m-19 12h21m-21 10h14M59 12h30"
              />
              <rect x="98" y="25" width="49" height="13" rx="6" fill="var(--message-tint)" />
              <rect x="58" y="44" width="65" height="4" rx="2" />
              <rect x="58" y="53" width="42" height="4" rx="2" opacity=".55" />
              <rect x="58" y="68" width="89" height="19" rx="6" fill="var(--field-background)" />
              <circle cx="137" cy="77.5" r="5" fill="var(--primary)" />
            </svg>
          ),
      )}
    </span>
  );
}

type SettingsProps = {
  bridge: NativeSettingsRequestPort;
  state: NativeSettingsState;
  onClose(): void;
  onReturnToSession(scope: NativeSettingsPluginSession): void;
  onEditorChange(editor: DesktopEditor): void;
  onThemeChange(theme: ThemePreference): void;
  onSaved(): void;
  retentionKey?: object;
  onUsePlugin?(scope: NativeSettingsPluginSession): void;
};

export function NativeSettingsWorkspace(props: SettingsProps) {
  const { state } = props;
  const route = state.pluginRoute;
  const original = useRef(route?.target).current;
  const dismissed =
    isNativePluginDialog(original) &&
    (route?.target.kind !== original.kind || route.target.id !== original.id);
  const close = props.onClose;
  useLayoutEffect(() => {
    if (dismissed) close();
  }, [dismissed, close]);
  if (dismissed) return null;
  if (route && isNativePluginDialog(route.target)) {
    return (
      <NativePluginConnectionDialog
        key={route.target.id}
        target={route.target}
        bridge={props.bridge}
        scope={state}
        onClose={props.onClose}
        onUse={props.onUsePlugin}
        onReturnToSession={props.onReturnToSession}
      />
    );
  }
  return <SettingsWorkspace {...props} />;
}

function SettingsWorkspace({
  bridge,
  state,
  onClose,
  onEditorChange,
  onThemeChange,
  onSaved,
  retentionKey,
}: SettingsProps) {
  const settingsCopy = useTranslation('settings');

  const copy = useTranslation('common');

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
  const guard = (proceed: () => void) => {
    const editor = editorControl.current;
    const act = () => {
      if (
        scopeOwner.current !== scope ||
        editorControl.current !== editor ||
        editor?.blocksNavigation?.()
      )
        return;
      if (editor?.hasUnsavedChanges?.()) {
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
  const changePage = (value: NativeSettingsPage) =>
    guard(() => {
      editorControl.current?.close();
      setPage(value);
    });
  return (
    <ErrorFeedbackContext.Provider value={feedback.report}>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !discard) closeSettings();
        }}
      >
        <div className="native-settings-backdrop" aria-hidden="true" />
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
            if (
              event.target instanceof Element &&
              event.target.hasAttribute('data-model-window-input')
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
            onClose={closeSettings}
            onEditorBack={closeEditor}
            setEditorHost={setEditorHost}
          >
            {page === 'general' ? (
              <NativeGeneralSettings
                bridge={bridge}
                generation={generation}
                storeId={storeId}
                editor={state.editor}
                onEditorChange={onEditorChange}
                windowsShell={state.windowsShell}
                canConfigureWorktrees={state.canConfigureWorktrees}
              />
            ) : page === 'network' ? (
              <NativeNetworkSettings bridge={bridge} generation={generation} storeId={storeId} />
            ) : page === 'appearance' ? (
              <section className="general-settings" aria-label={copy('appearanceSettings')}>
                <NativeSettingsHeading title={copy('appearance')} />
                <fieldset className="theme-options">
                  <legend>{copy('theme')}</legend>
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
                      {label}
                    </label>
                  ))}
                </fieldset>
              </section>
            ) : page === 'computer' || page === 'browser' ? (
              <section className="general-settings">
                <NativeSettingsHeading
                  title={page === 'computer' ? copy('computerControl') : copy('browserControl')}
                />
                <NativeSkillsSettings
                  bridge={bridge}
                  generation={generation}
                  storeId={storeId}
                  panelHost={null}
                  surface={page === 'computer' ? 'computer-use' : 'browser-use'}
                />
              </section>
            ) : page === 'webSearch' ? (
              state.canReadWebSearch && storeId ? (
                <NativeBoundWebSearchSettings
                  onWritingChange={onModelWritingChange}
                  bridge={bridge}
                  generation={generation}
                  storeId={storeId}
                  sessionId={state.webSearchSessionId}
                />
              ) : (
                <section
                  className="general-settings"
                  aria-label={settingsCopy('webSearchSettings')}
                >
                  <NativeSettingsHeading title={copy('searchWeb')} />
                  <p role="status">{settingsCopy('webSearchSettingsUnsupportedForThis')}</p>
                </section>
              )
            ) : page === 'modelRoles' ? (
              <NativeModelRoleSettingsPage
                key={JSON.stringify([generation, storeId, selection?.session.id])}
                bridge={bridge}
                generation={generation}
                selection={selection}
                storeId={storeId}
                modelSubmissions={state.modelSubmissions ?? []}
                providerSubmissions={state.providerSubmissions ?? []}
                onSaved={onSaved}
                onModelWritingChange={onModelWritingChange}
              />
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
