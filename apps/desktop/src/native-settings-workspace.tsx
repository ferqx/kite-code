import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  ErrorFeedbackContext,
} from '@kite-ai/ui/desktop';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { DesktopEditor } from './file-changes-bridge';
import type { NativeSettingsEditorControl, NativeSettingsRequestPort } from './native-bridge';
import { useNativeErrorFeedback } from './native-error-feedback';
import { NativeGeneralSettings } from './native-general-settings';
import { NativeToast } from './native-message';
import { NativePluginsSettings } from './native-plugins-settings';
import { NativeProviderModelSettings } from './native-provider-model-settings';
import type { NativeSettingsPluginSession, NativeSettingsState } from './native-settings-bridge';
import { NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsLayout, type NativeSettingsPage } from './native-settings-layout';
import { NativeSettingsSelect } from './native-settings-select';
import type { ThemePreference } from './native-theme';
import { NativeBoundWebSearchSettings } from './native-web-search-settings';
import './native-settings-workspace.css';

export function NativeSettingsWorkspace({
  bridge,
  state,
  onClose,
  onReturnToSession,
  onBrowsePlugins,
  onEditorChange,
  onThemeChange,
  onSaved,
  retentionKey,
}: {
  bridge: NativeSettingsRequestPort;
  state: NativeSettingsState;
  onClose(): void;
  onReturnToSession(scope: NativeSettingsPluginSession): void;
  onBrowsePlugins?(): void;
  onEditorChange(editor: DesktopEditor): void;
  onThemeChange(theme: ThemePreference): void;
  onSaved(): void;
  retentionKey?: object;
}) {
  const [page, setPage] = useState<NativeSettingsPage>(() =>
    state.pluginRoute ? 'plugins' : 'general',
  );
  const route = useRef(state.pluginRoute);
  const appearanceId = useId();
  const [editorHost, setEditorHost] = useState<HTMLDivElement | null>(null);
  const [toastHost, setToastHost] = useState<HTMLDivElement | null>(null);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const editorControl = useRef<NativeSettingsEditorControl | null>(null);
  const discardCancel = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const { generation, storeId, selection } = state;
  useLayoutEffect(() => {
    if (
      route.current &&
      (!state.pluginRoute ||
        route.current.generation !== generation ||
        route.current.storeId !== storeId ||
        route.current.workspaceId !== state.workspaceId)
    )
      route.current = undefined;
  }, [generation, state.pluginRoute, state.workspaceId, storeId]);
  const feedback = useNativeErrorFeedback(
    JSON.stringify([state.instanceId, generation, storeId, page]),
  );
  const scope = JSON.stringify([state.instanceId, generation, storeId, page]);
  const [pluginWriting, setPluginWriting] = useState(false);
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
    // A user can queue several model toggles while the first write is in flight.
    // Keep the instance-owned request port until its active writes have drained.
    if (modelWriting.current) deferredNavigation.current = act;
    else act();
  };
  const closeEditor = () => guard(() => editorControl.current?.close());
  const closeSettings = () => guard(onClose);
  const returnToSession = () => {
    const { workspaceId, pluginMcpSessionId: sessionId } = state;
    if (!storeId || !workspaceId || !sessionId) return;
    guard(() =>
      onReturnToSession({ generation, expectedStoreId: storeId, workspaceId, sessionId }),
    );
  };
  const changePage = (value: NativeSettingsPage) =>
    guard(() => {
      // A route switch unmounts the Plugins draft. Do not issue a late close
      // request that could retire a newer explicit inspection in the same scope.
      if (page !== 'plugins') editorControl.current?.close();
      route.current = undefined;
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
          <DialogTitle className="sr-only">设置</DialogTitle>
          <DialogDescription className="sr-only">配置模型、提供商与扩展能力</DialogDescription>
          <NativeSettingsLayout
            page={page}
            onPageChange={changePage}
            canReadWebSearch={state.canReadWebSearch}
            navigationDisabled={pluginWriting}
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
            ) : page === 'appearance' ? (
              <section className="general-settings" aria-label="外观设置">
                <NativeSettingsHeading title="外观" />
                <div>
                  <label className="settings-row" htmlFor={appearanceId}>
                    <span>
                      <strong>外观</strong>
                    </span>
                    <NativeSettingsSelect
                      aria-label="外观"
                      id={appearanceId}
                      value={state.appearance}
                      onValueChange={(value) => onThemeChange(value as ThemePreference)}
                      options={[
                        { value: 'system', label: '跟随系统' },
                        { value: 'light', label: '浅色' },
                        { value: 'dark', label: '深色' },
                      ]}
                    />
                  </label>
                </div>
              </section>
            ) : page === 'webSearch' ? (
              state.canReadWebSearch && storeId ? (
                <NativeBoundWebSearchSettings
                  onManageProviders={() => changePage('providers')}
                  bridge={bridge}
                  generation={generation}
                  storeId={storeId}
                  sessionId={state.webSearchSessionId}
                />
              ) : (
                <section className="general-settings" aria-label="网页搜索设置">
                  <NativeSettingsHeading title="网页搜索" />
                  <p role="status">当前连接不支持网页搜索设置。</p>
                </section>
              )
            ) : page === 'plugins' ? (
              <NativePluginsSettings
                key={JSON.stringify([generation, storeId])}
                panelHost={editorHost}
                menuHost={toastHost}
                editorControl={editorControl}
                onRequestEditorClose={closeEditor}
                onReturnToSession={returnToSession}
                onBrowsePlugins={onBrowsePlugins}
                onNavigate={guard}
                onWritingChange={setPluginWriting}
                bridge={bridge}
                generation={generation}
                storeId={storeId}
                workspaceId={state.workspaceId}
                pluginMcpSessionId={state.pluginMcpSessionId}
                initialRoute={
                  route.current &&
                  route.current.generation === generation &&
                  route.current.storeId === storeId &&
                  route.current.workspaceId === state.workspaceId
                    ? route.current
                    : undefined
                }
                submissions={state.userMcpSubmissions ?? []}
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
          <Dialog
            open={!!discard}
            onOpenChange={(open) => {
              if (!open) setDiscard(null);
            }}
          >
            <DialogContent
              className="kite-client native-settings-discard"
              showCloseButton={false}
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                discardCancel.current?.focus();
              }}
              onInteractOutside={(event) => event.preventDefault()}
            >
              <DialogTitle>放弃未保存的修改？</DialogTitle>
              <DialogDescription>当前表单的更改还没有保存。</DialogDescription>
              <div className="native-settings-discard-actions">
                <Button ref={discardCancel} variant="outline" onClick={() => setDiscard(null)}>
                  继续编辑
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => {
                    const proceed = discard;
                    setDiscard(null);
                    proceed?.();
                  }}
                >
                  放弃更改
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    </ErrorFeedbackContext.Provider>
  );
}
