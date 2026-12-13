import { Button, Input, ScrollArea, SettingsActionIcon, Spinner } from '@kite-ai/ui/desktop';
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NativeSettingsEditorControl } from './native-bridge';
import { NativeModelContextSelect, NativeProviderEffortSelect } from './native-model-selectors';
import {
  NativeModelSettingsFeedback,
  type NativeModelSettingsState,
  NativeModelSwitch,
} from './native-model-settings';
import { focusSettingsOrigin, NativeSettingsDetail } from './native-settings-heading';

export type CatalogUpdateResult = string | { error: string } | undefined;
export type ConnectionAction = 'edit' | 'add-models';

export type ConnectionEditor = {
  action: ConnectionAction;
  content: ReactNode;
  modelImport?: ReactNode;
  actions: ReactNode;
  dirty: boolean;
  close: () => void;
};

interface ConnectionNavigation {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  panelHost: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  editor?: ConnectionEditor;
  updateCatalog?: (signal: AbortSignal) => Promise<CatalogUpdateResult>;
  refreshBlocked?: boolean;
  notices?: ReactNode;
  importedRevision?: number;
  mark: ReactNode;
  connectionId?: string;
  canImport?: boolean;
  editConnection?: (button: HTMLButtonElement, action: ConnectionAction) => void;
}

/** All models are edited in place on their provider page, even for a one-model connection. */
export function NativeConnectionModels({
  state,
  modelIds,
  label,
  identity,
  status,
  management,
  summary,
  initialQuery = '',
}: {
  state: NativeModelSettingsState;
  modelIds: readonly string[];
  label: string;
  identity?: ReactNode;
  summary?: string;
  status?: string;
  initialQuery?: string;
  management?: ConnectionNavigation;
}) {
  const [localOpen, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const detailId = useId();
  const open = management?.open ?? localOpen;
  const editor = management?.editor;
  const [updating, setUpdating] = useState(false);
  const [updateResult, setUpdateResult] = useState<CatalogUpdateResult>();
  const updateRequest = useRef<AbortController | null>(null);
  const resultTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    setUpdateResult(undefined);
    setUpdating(false);
    return () => {
      clearTimeout(resultTimer.current);
      updateRequest.current?.abort();
      updateRequest.current = null;
    };
  }, [open]);
  const adding = editor?.action === 'add-models';
  const editing = !!editor?.dirty || adding;
  const refreshBlocked =
    management?.refreshBlocked || editing || state.reading || state.writing || state.pending;
  async function updateCatalog() {
    if (!management?.updateCatalog || refreshBlocked || updateRequest.current) return;
    const controller = new AbortController();
    updateRequest.current = controller;
    clearTimeout(resultTimer.current);
    setUpdateResult(undefined);
    setUpdating(true);
    try {
      const result = await management.updateCatalog(controller.signal);
      if (result && !controller.signal.aborted) {
        setUpdateResult(result);
        if (typeof result === 'string')
          resultTimer.current = setTimeout(() => setUpdateResult(undefined), 3500);
      }
    } finally {
      if (controller === updateRequest.current) {
        updateRequest.current = null;
        setUpdating(false);
      }
    }
  }
  const lastAction = useRef<ConnectionAction | undefined>(undefined);
  const dirty = useRef(false);
  dirty.current = !!editor?.dirty;
  const host = management
    ? management.panelHost
    : (triggerRef.current?.closest<HTMLElement>('.desktop-settings') ??
      triggerRef.current?.parentElement);
  const ids = new Set(modelIds);
  const models = state.facts?.models.filter((model) => ids.has(model.id)) ?? [];
  const enabled = models.filter((model) => model.enabled).length;
  const needle = query.trim().toLocaleLowerCase();
  const visible = needle
    ? models.filter((model) => (model.model ?? model.id).toLocaleLowerCase().includes(needle))
    : models;
  const editorControl = management?.editorControl;

  const close = () => {
    restoreFocus.current = true;
    focusedRow.current = null;
    editor?.close();
    setQuery('');
    if (management) management.onOpenChange(false);
    else setOpen(false);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useLayoutEffect(() => {
    if (!open) {
      if (restoreFocus.current) {
        restoreFocus.current = false;
        focusSettingsOrigin(triggerRef.current);
        triggerRef.current?.scrollIntoView?.({ block: 'nearest' });
      }
      return;
    }
    if (!host) return;
    searchRef.current?.focus({ preventScroll: true });
    const control = { close: () => closeRef.current(), hasUnsavedChanges: () => dirty.current };
    if (editorControl) editorControl.current = control;
    return () => {
      if (editorControl?.current === control) editorControl.current = null;
    };
  }, [open, host, editorControl]);
  const action = editor?.action;
  useLayoutEffect(() => {
    const prior = lastAction.current;
    lastAction.current = action;
    if (open && prior === 'add-models' && action !== 'add-models')
      focusSettingsOrigin(
        host?.querySelector<HTMLButtonElement>('.connection-models-add') ?? searchRef.current,
      );
  }, [action, open, host]);
  const importedRevision = management?.importedRevision;
  useLayoutEffect(() => {
    if (importedRevision !== undefined) setQuery('');
  }, [importedRevision]);

  // If a protected outcome disables the focused switch, retain the list's keyboard anchor.
  useLayoutEffect(() => {
    const previous = focusedRow.current;
    if (!open || !previous || (previous.isConnected && !previous.hasAttribute('disabled'))) return;
    focusedRow.current = null;
    const active = previous.ownerDocument.activeElement;
    if (!active || active === previous.ownerDocument.body || active === previous)
      viewportRef.current?.focus({ preventScroll: true });
  });

  const onEditConnection = management?.editConnection;
  // A saved connection and its fields share one page, including the page reached
  // after importing a new connection. Read-only and locally managed entries have no form.
  useLayoutEffect(() => {
    if (open && !editor && triggerRef.current) onEditConnection?.(triggerRef.current, 'edit');
  }, [open, editor, onEditConnection]);
  const addModels = (origin: HTMLButtonElement) => {
    if (editing || updating) return;
    setUpdateResult(undefined);
    focusedRow.current = null;
    onEditConnection?.(origin, 'add-models');
  };
  return (
    <div className="connection-models">
      <Button
        ref={triggerRef}
        type="button"
        className="connection-models-trigger"
        aria-label={`管理 ${label} 的模型`}
        aria-current={open ? 'page' : undefined}
        aria-controls={open ? detailId : undefined}
        title={summary ? `${label} · ${summary}` : undefined}
        aria-busy={state.reading || undefined}
        disabled={!state.facts}
        onClick={() => {
          if (open) return close();
          setQuery(initialQuery);
          if (management) management.onOpenChange(true);
          else setOpen(true);
        }}
      >
        {identity}
        <span className="connection-models-count" data-status={status}>
          {status && <span className="provider-status-dot" aria-hidden="true" />}
          {state.facts ? (
            <>
              {status && status !== '已配置' && status !== '自动接入' ? `${status} · ` : ''}
              {models.length ? `${enabled} / ${models.length} 个模型已启用` : '暂无模型'}
            </>
          ) : state.reading ? (
            <Spinner aria-label="正在读取模型" />
          ) : (
            '模型暂不可用'
          )}
        </span>
      </Button>
      {open &&
        host &&
        createPortal(
          <NativeSettingsDetail
            id={detailId}
            label={`${label} 的模型管理`}
            title={label}
            description={
              onEditConnection ? undefined : summary && <span title={summary}>{summary}</span>
            }
            mark={management?.mark}
            onClose={close}
            extra={
              <>
                {management?.connectionId && (
                  <NativeProviderEffortSelect
                    state={state}
                    name={label}
                    connectionId={management.connectionId}
                    disabled={editing || updating}
                  />
                )}
                {editor?.action === 'edit' && editor.dirty && (
                  <div className="provider-settings provider-inline-actions">{editor.actions}</div>
                )}
              </>
            }
          >
            <section
              className="connection-models-page settings-models"
              aria-label={`${label} 提供商详情`}
            >
              {management && <NativeModelSettingsFeedback state={state} />}
              {management?.notices}
              {editor && (
                <fieldset className="provider-connection-fields" disabled={updating || adding}>
                  {editor.content}
                </fieldset>
              )}
              <div className="connection-models-toolbar">
                <h3>
                  模型{' '}
                  <span aria-live="polite">
                    {typeof updateResult === 'string'
                      ? updateResult
                      : `${enabled} / ${models.length} 已启用`}
                  </span>
                </h3>
                {management?.updateCatalog && action !== 'add-models' && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="connection-models-update"
                    aria-label="更新模型列表"
                    title="更新模型列表"
                    disabled={!updating && refreshBlocked}
                    aria-disabled={updating || undefined}
                    aria-busy={updating || undefined}
                    onClick={() => void updateCatalog()}
                  >
                    {updating ? (
                      <Spinner aria-label="更新模型列表" />
                    ) : (
                      <SettingsActionIcon name="refresh" />
                    )}
                    <span>更新模型列表</span>
                  </Button>
                )}
                {adding ? (
                  <div className="provider-settings provider-inline-actions">{editor.actions}</div>
                ) : (
                  management?.canImport && (
                    <Button
                      type="button"
                      className="connection-models-add"
                      disabled={editing || updating}
                      onClick={(event) => addModels(event.currentTarget)}
                    >
                      <SettingsActionIcon name="plus" />
                      添加模型
                    </Button>
                  )
                )}
              </div>
              {typeof updateResult === 'object' && (
                <p role="alert" className="model-catalog-error">
                  {updateResult.error}
                </p>
              )}
              {editor?.modelImport}
              <div className="connection-models-columns">
                <div className="provider-search">
                  <SettingsActionIcon name="search" />
                  <Input
                    ref={searchRef}
                    className="connection-models-search"
                    type="search"
                    aria-label={`搜索 ${label} 的模型`}
                    placeholder="搜索模型名称"
                    value={query}
                    onInput={(event) => {
                      setQuery(event.currentTarget.value);
                      if (viewportRef.current) viewportRef.current.scrollTop = 0;
                    }}
                  />
                  {query && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="清空模型搜索"
                      onClick={() => {
                        setQuery('');
                        searchRef.current?.focus();
                        if (viewportRef.current) viewportRef.current.scrollTop = 0;
                      }}
                    >
                      <SettingsActionIcon name="clear" />
                    </Button>
                  )}
                </div>
                {!!models.length && (
                  <>
                    <span aria-hidden="true">上下文长度</span>
                    <span aria-hidden="true">启用</span>
                  </>
                )}
              </div>
              <ScrollArea
                nativeScrollbars
                className="connection-models-scroll"
                fade="y"
                viewportClassName="connection-models-viewport"
                viewportRef={viewportRef}
                viewportProps={{
                  role: 'region',
                  'aria-label': `${label} 的模型列表`,
                  tabIndex: 0,
                }}
              >
                <div
                  className="settings-model-options"
                  aria-busy={state.reading || state.writing}
                  onFocusCapture={(event) => {
                    focusedRow.current = event.target;
                  }}
                >
                  {visible.map((model) => {
                    const name = management?.connectionId
                      ? (model.model ?? model.id)
                      : state.modelName(model);
                    return (
                      <fieldset
                        key={model.id}
                        className="settings-model-option"
                        aria-label={name}
                        data-enabled={model.enabled}
                        disabled={editing || updating}
                        title={editor?.dirty ? '请先保存或取消上方的更改' : undefined}
                      >
                        <div className="connection-model-name">
                          <strong>{name}</strong>
                          {!model.configured && <small>配置不完整</small>}
                          {model.diagnostics.map((code) => (
                            <small key={code}>{code}</small>
                          ))}
                        </div>
                        <div className="model-context">
                          <NativeModelContextSelect state={state} model={model} name={name} />
                        </div>
                        <NativeModelSwitch state={state} model={model} />
                      </fieldset>
                    );
                  })}
                </div>
                {!visible.length && (
                  <div className="connection-models-empty" role="status">
                    {models.length ? '没有匹配的模型' : '暂无模型'}
                  </div>
                )}
              </ScrollArea>
            </section>
          </NativeSettingsDetail>,
          host,
        )}
    </div>
  );
}
