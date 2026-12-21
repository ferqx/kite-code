import { Button, DialogFooter, Spinner } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NativeSettingsEditorControl } from './native-bridge';
import { NativeModelContextSelect, NativeProviderEffortSelect } from './native-model-selectors';
import {
  NativeModelSettingsFeedback,
  type NativeModelSettingsState,
  NativeModelSwitch,
} from './native-model-settings';
import { type CatalogUpdateResult, NativeProviderModelList } from './native-provider-model-list';
import { focusSettingsOrigin, NativeSettingsDetail } from './native-settings-heading';

export type { CatalogUpdateResult } from './native-provider-model-list';
export type ConnectionAction = 'edit' | 'add-models';

export type ConnectionEditor = {
  epoch: number;
  disabled: boolean;
  removed: string[];
  idField: (id: string, original: string) => import('./native-provider-model-list').ModelIdField;
  rename: (id: string, alias: string | undefined) => void;
  state: NativeModelSettingsState;
  add: () => void;
  content: ReactNode;
  addRow?: ReactNode;
  pendingCounts: { total: number; enabled: number };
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
  onRemoveModel?: (modelName: string) => void;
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
export type ConnectionStatus =
  | 'automaticSetup'
  | 'readOnly'
  | 'notConfigured'
  | 'configured'
  | 'credentialAvailable'
  | 'credentialUnavailable'
  | 'credentialUnverified';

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
  status?: ConnectionStatus;
  initialQuery?: string;
  management?: ConnectionNavigation;
}) {
  const uiText = useTranslation('activity');
  const settingsCopy = useTranslation('settings');

  const [localOpen, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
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
  const preview = editor?.state ?? state;
  const editing = !!editor?.dirty || !!editor?.addRow;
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
  const dirty = useRef(false);
  dirty.current = !!editor?.dirty;
  const host = management
    ? management.panelHost
    : (triggerRef.current?.closest<HTMLElement>('.desktop-settings') ??
      triggerRef.current?.parentElement);
  const ids = new Set(modelIds);
  const models = state.facts?.models.filter((model) => ids.has(model.id)) ?? [];
  const enabled = models.filter((model) => model.enabled).length;
  // Provider and model observations are independent. A newly committed catalogue
  // can arrive before its model rows: do not claim that the connection is empty.
  const incomplete = ids.size !== models.length;
  const modelListStatus = incomplete
    ? uiText(state.reading ? 'loadingModels' : 'modelsUnavailable')
    : undefined;
  const editorControl = management?.editorControl;

  const close = () => {
    restoreFocus.current = true;
    editor?.close();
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
    host.querySelector<HTMLButtonElement>('.model-filter-trigger')?.focus({ preventScroll: true });
    const control = { close: () => closeRef.current(), hasUnsavedChanges: () => dirty.current };
    if (editorControl) editorControl.current = control;
    return () => {
      if (editorControl?.current === control) editorControl.current = null;
    };
  }, [open, host, editorControl]);
  const onEditConnection = management?.editConnection;
  // A saved connection and its fields share one page, including the page reached
  // after importing a new connection. Read-only and locally managed entries have no form.
  useLayoutEffect(() => {
    if (open && !editor && triggerRef.current) onEditConnection?.(triggerRef.current, 'edit');
  }, [open, editor, onEditConnection]);
  const shown =
    preview.facts?.models.filter(
      (model) => ids.has(model.id) && !editor?.removed.includes(model.model ?? model.id),
    ) ?? [];
  return (
    <div className="connection-models">
      <Button
        ref={triggerRef}
        type="button"
        className="connection-models-trigger"
        aria-label={uiText('manageModelsFor', [label])}
        aria-current={open ? 'page' : undefined}
        aria-controls={open ? detailId : undefined}
        title={summary ? `${label} · ${summary}` : undefined}
        aria-busy={state.reading || undefined}
        disabled={!state.facts}
        onClick={() => {
          if (open) return close();
          if (management) management.onOpenChange(true);
          else setOpen(true);
        }}
      >
        {identity}
        <span className="connection-models-count" data-status={status}>
          {status && <span className="provider-status-dot" aria-hidden="true" />}
          {state.facts ? (
            <>
              {status === 'readOnly' ||
              status === 'notConfigured' ||
              status === 'credentialUnavailable' ||
              status === 'credentialUnverified'
                ? `${settingsCopy(status)} · `
                : ''}
              {modelListStatus ??
                (models.length
                  ? uiText('modelsEnabled', [enabled, models.length])
                  : uiText('noModels'))}
            </>
          ) : state.reading ? (
            <Spinner aria-label={uiText('loadingModels')} />
          ) : (
            uiText('modelsUnavailable')
          )}
        </span>
      </Button>
      {open &&
        host &&
        createPortal(
          <NativeSettingsDetail
            id={detailId}
            label={uiText('modelsFor', [label])}
            title={label}
            description={
              onEditConnection ? undefined : summary && <span title={summary}>{summary}</span>
            }
            mark={management?.mark}
            onClose={close}
            extra={
              management?.connectionId && (
                <NativeProviderEffortSelect
                  state={preview}
                  name={label}
                  connectionId={management.connectionId}
                  disabled={updating}
                />
              )
            }
          >
            <section
              className="connection-models-page settings-models"
              aria-label={uiText('providerDetails', [label])}
            >
              {management && <NativeModelSettingsFeedback state={state} />}
              {management?.notices}
              {editor && (
                <fieldset className="provider-connection-fields" disabled={updating}>
                  {editor.content}
                </fieldset>
              )}
              <NativeProviderModelList
                savedConnection
                label={label}
                models={shown.map((model) => {
                  const name = management?.connectionId
                    ? (model.model ?? model.id)
                    : state.modelName(model);
                  return {
                    id: model.id,
                    name,
                    idField: editor?.idField(model.id, name),
                    alias: model.alias,
                    rename: editor
                      ? (alias: string | undefined) => editor.rename(model.id, alias)
                      : undefined,
                    filterName: model.model ?? model.id,
                    enabled: model.enabled,
                    details: (
                      <>
                        {!model.configured && <small>{uiText('incompleteConfiguration')}</small>}
                        {model.diagnostics.map((code) => (
                          <small key={code}>{code}</small>
                        ))}
                      </>
                    ),
                    context: (
                      <NativeModelContextSelect
                        key={editor?.epoch}
                        state={preview}
                        model={model}
                        name={name}
                      />
                    ),
                    toggle: <NativeModelSwitch state={preview} model={model} />,
                  };
                })}
                initialQuery={initialQuery}
                importedRevision={management?.importedRevision}
                disabled={editor?.disabled}
                pendingRows={editor?.addRow}
                pendingCounts={editor?.pendingCounts}
                busy={state.reading || state.writing}
                emptyText={modelListStatus}
                summaryText={modelListStatus}
                refresh={
                  management?.updateCatalog
                    ? {
                        run: updateCatalog,
                        disabled: refreshBlocked,
                        pending: updating,
                        result: updateResult,
                      }
                    : undefined
                }
                onAdd={
                  management?.canImport && editor
                    ? () => {
                        setUpdateResult(undefined);
                        editor.add();
                      }
                    : undefined
                }
                onRemove={
                  management?.onRemoveModel
                    ? (id) => {
                        const model = models.find((entry) => entry.id === id);
                        if (model) management.onRemoveModel!(model.model ?? model.id);
                      }
                    : undefined
                }
              />
              {editor && (
                <DialogFooter className="provider-settings provider-inline-actions connection-save">
                  {editor.actions}
                </DialogFooter>
              )}
            </section>
          </NativeSettingsDetail>,
          host,
        )}
    </div>
  );
}
