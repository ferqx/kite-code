import {
  Button,
  ButtonGroup,
  Input,
  ScrollArea,
  SettingsActionIcon,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { NativeModelAlias } from './native-model-alias';
import { NativeModelRemoveButton } from './native-model-remove-button';
import { type ListScope, NativeModelSearch } from './native-model-search';

export type CatalogUpdateResult = string | { error: string } | undefined;
export type ModelIdField = { value: string; error?: string; change: (value: string) => void };
type Row = {
  idField?: ModelIdField;
  id: string;
  name: string;
  filterName?: string;
  alias?: string;
  rename?: (value: string | undefined) => void;
  enabled: boolean;
  details?: ReactNode;
  context: ReactNode;
  toggle: ReactNode;
};
type Props = {
  savedConnection?: boolean;
  label: string;
  models: readonly Row[];
  busy?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  refresh?: { run: () => void; disabled: boolean; pending: boolean; result: CatalogUpdateResult };
  onAdd?: (origin: HTMLButtonElement) => void;
  adding?: { actions: ReactNode; row?: ReactNode };
  onRemove?: (id: string) => void;
  initialQuery?: string;
  pendingRows?: ReactNode;
  pendingCounts?: { total: number; enabled: number };
  importedRevision?: number;
  emptyText?: string;
  summaryText?: string;
};

/** Identical list and keyboard behaviour for unsaved drafts and existing connections. */
export function NativeProviderModelList({
  label,
  savedConnection = false,
  models,
  busy = false,
  disabled = false,
  disabledReason,
  refresh,
  onAdd,
  adding,
  onRemove,
  initialQuery = '',
  pendingRows,
  pendingCounts,
  importedRevision,
  emptyText,
  summaryText,
}: Props) {
  const settingsCopy = useTranslation('settings');

  const [scope, setScope] = useState<ListScope>('all');
  const [query, setQuery] = useState(initialQuery);
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<HTMLElement | null>(null);
  const updateErrorId = useId();
  const updating = !!refresh?.pending;
  const updateResult = refresh?.result;
  const enabled = models.filter((model) => model.enabled).length;
  const needle = query.trim().toLocaleLowerCase();
  const [editingRow, setEditingRow] = useState<string>();
  const visible = models.filter(
    (model) =>
      (scope === 'all' || model.enabled === (scope === 'enabled')) &&
      (model.id === editingRow ||
        [model.filterName ?? model.name, model.idField?.value, model.alias].some((text) =>
          text?.toLocaleLowerCase().includes(needle),
        )),
  );
  function resetScroll() {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }
  const addingActive = !!adding;
  const filterLabel = [
    needle ? query.trim() : '',
    scope === 'enabled'
      ? settingsCopy('filterEnabled')
      : scope === 'disabled'
        ? settingsCopy('filterDisabled')
        : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const lastImport = useRef(importedRevision);
  useLayoutEffect(() => {
    if (importedRevision !== lastImport.current && importedRevision !== undefined) {
      setQuery('');
      setScope('all');
      if (viewportRef.current) viewportRef.current.scrollTop = 0;
    }
    lastImport.current = importedRevision;
  }, [importedRevision]);
  useLayoutEffect(() => {
    if (!addingActive) return;
    setScope('all');
    focusedRow.current = null;
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [addingActive]);
  // After a protected result, keep the keyboard anchor in the same list.
  useLayoutEffect(() => {
    const previous = focusedRow.current;
    if (!previous || (previous.isConnected && !previous.hasAttribute('disabled'))) return;
    focusedRow.current = null;
    const active = previous.ownerDocument.activeElement;
    if (!active || active === previous.ownerDocument.body || active === previous)
      viewportRef.current?.focus({ preventScroll: true });
  });
  const toolbar = (
    <ButtonGroup className="connection-models-toolbar" aria-label={settingsCopy('model')}>
      <NativeModelSearch
        label={settingsCopy('search0Models', { 0: String(label) })}
        placeholder={settingsCopy('searchModelNames')}
        clearLabel={settingsCopy('clearModelSearch')}
        query={query}
        onQuery={(value) => {
          setQuery(value);
          resetScroll();
        }}
        scope={scope}
        onScope={(value) => {
          setScope(value);
          resetScroll();
        }}
      />
      {refresh && !addingActive && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="connection-models-update"
          aria-label={settingsCopy('refreshModelList')}
          title={settingsCopy('refreshModelList')}
          disabled={!updating && refresh.disabled}
          aria-disabled={updating || undefined}
          aria-busy={updating || undefined}
          aria-describedby={typeof updateResult === 'object' ? updateErrorId : undefined}
          onClick={refresh.run}
        >
          {updating ? (
            <Spinner aria-label={settingsCopy('refreshModelList')} />
          ) : (
            <SettingsActionIcon name="refresh" />
          )}
        </Button>
      )}
      {!adding && onAdd && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="connection-models-add"
          aria-label={settingsCopy('addModel')}
          title={settingsCopy('addModel')}
          disabled={disabled || updating}
          onClick={(event) => onAdd(event.currentTarget)}
        >
          <SettingsActionIcon name="plus" />
        </Button>
      )}
    </ButtonGroup>
  );
  return (
    <>
      {adding && (
        <div className="provider-settings provider-inline-actions model-add-actions">
          {adding.actions}
        </div>
      )}
      {typeof updateResult === 'object' && (
        <p id={updateErrorId} role="alert" className="model-catalog-error">
          {updateResult.error}
        </p>
      )}
      <div className="connection-models-columns">
        <h3>
          {settingsCopy('model')}
          {typeof updateResult === 'string' ? (
            <span role="status">{updateResult}</span>
          ) : summaryText ? (
            <span>{summaryText}</span>
          ) : (
            <Button
              type="button"
              variant="ghost"
              className="models-count"
              data-filtered={filterLabel ? true : undefined}
              aria-label={
                filterLabel ? settingsCopy('clearListFilter') : settingsCopy('filterEnabled')
              }
              title={filterLabel || settingsCopy('filterEnabled')}
              onClick={() => {
                setQuery('');
                setScope(filterLabel ? 'all' : 'enabled');
                resetScroll();
              }}
            >
              {filterLabel ? (
                <>
                  <span>{filterLabel}</span>
                  {visible.length}
                  <SettingsActionIcon name="clear" />
                </>
              ) : (
                settingsCopy('item01Enabled', {
                  0: String(enabled + (pendingCounts?.enabled ?? 0)),
                  1: String(models.length + (pendingCounts?.total ?? 0)),
                })
              )}
            </Button>
          )}
        </h3>
        {toolbar}
      </div>
      {(models.length > 0 || pendingRows || adding) && (
        <div className="model-list-header" aria-hidden="true">
          <span>{settingsCopy('modelID')}</span>
          <span>{settingsCopy('modelAlias')}</span>
          <span>{settingsCopy('contextLength')}</span>
          <span>{settingsCopy('modelEnabledColumn')}</span>
        </div>
      )}
      <ScrollArea
        nativeScrollbars
        className="connection-models-scroll"
        fade="y"
        viewportClassName="connection-models-viewport"
        viewportRef={viewportRef}
        viewportProps={{
          role: 'region',
          'aria-label': settingsCopy('item0Models', { 0: String(label) }),
          tabIndex: 0,
        }}
      >
        <div
          className="settings-model-options"
          aria-busy={busy || updating}
          onFocusCapture={(event) => {
            focusedRow.current = event.target;
          }}
        >
          {pendingRows}
          {adding?.row}
          {visible.map((model) => (
            <fieldset
              key={model.id}
              className="settings-model-option"
              aria-label={model.name}
              data-enabled={model.enabled}
              disabled={disabled || updating || addingActive}
              title={disabledReason}
            >
              <div className="connection-model-name">
                {model.idField ? (
                  <div className="provider-model-add-name">
                    <Input
                      aria-label={settingsCopy('editModelId0', { 0: model.name })}
                      title={model.idField.value}
                      aria-invalid={!!model.idField.error}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={settingsCopy('enterModelID')}
                      value={model.idField.value}
                      onFocus={() => setEditingRow(model.id)}
                      onBlur={() => setEditingRow(undefined)}
                      onInput={(event) => model.idField?.change(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          event.currentTarget.blur();
                        }
                      }}
                    />
                    {model.idField.error && (
                      <small role="alert" className="model-setting-error">
                        {model.idField.error}
                      </small>
                    )}
                  </div>
                ) : (
                  <strong>{model.name}</strong>
                )}
                {model.details}
              </div>
              {model.rename ? (
                <NativeModelAlias
                  name={model.name}
                  alias={model.alias}
                  onChange={model.rename}
                  onEditing={(active) => setEditingRow(active ? model.id : undefined)}
                />
              ) : (
                <div className="model-alias-static">{model.alias ?? '—'}</div>
              )}
              <div className="model-context">{model.context}</div>
              {model.toggle}
              {onRemove && (
                <NativeModelRemoveButton
                  label={settingsCopy('removeModel0', { 0: model.name })}
                  confirm={savedConnection}
                  onRemove={() => onRemove(model.id)}
                />
              )}
            </fieldset>
          ))}
        </div>
        {!visible.length && !pendingRows && (!addingActive || models.length > 0) && (
          <div className="connection-models-empty" role="status">
            {models.length
              ? settingsCopy('noMatchingModels')
              : (emptyText ?? settingsCopy('noModels'))}
          </div>
        )}
      </ScrollArea>
    </>
  );
}
