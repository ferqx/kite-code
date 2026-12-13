import { Button, Input, ScrollArea, SettingsActionIcon, Spinner } from '@kite-ai/ui/desktop';
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';

export type CatalogUpdateResult = string | { error: string } | undefined;
type Row = {
  id: string;
  name: string;
  filterName?: string;
  enabled: boolean;
  details?: ReactNode;
  context: ReactNode;
  toggle: ReactNode;
};
type Props = {
  label: string;
  models: readonly Row[];
  busy?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  refresh?: { run: () => void; disabled: boolean; pending: boolean; result: CatalogUpdateResult };
  onAdd?: (origin: HTMLButtonElement) => void;
  adding?: { actions: ReactNode; content: ReactNode };
  onRemove?: (id: string) => void;
  initialQuery?: string;
  searchRef?: RefObject<HTMLInputElement | null>;
  importedRevision?: number;
  emptyText?: string;
};

/** Identical list and keyboard behaviour for unsaved drafts and existing connections. */
export function NativeProviderModelList({
  label,
  models,
  busy = false,
  disabled = false,
  disabledReason,
  refresh,
  onAdd,
  adding,
  onRemove,
  initialQuery = '',
  searchRef: externalSearch,
  importedRevision,
  emptyText = '暂无模型',
}: Props) {
  const [query, setQuery] = useState(initialQuery);
  const localSearch = useRef<HTMLInputElement>(null);
  const searchRef = externalSearch ?? localSearch;
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<HTMLElement | null>(null);
  const updateErrorId = useId();
  const updating = !!refresh?.pending;
  const updateResult = refresh?.result;
  const enabled = models.filter((model) => model.enabled).length;
  const needle = query.trim().toLocaleLowerCase();
  const visible = needle
    ? models.filter((model) =>
        (model.filterName ?? model.name).toLocaleLowerCase().includes(needle),
      )
    : models;
  const lastImport = useRef(importedRevision);
  useLayoutEffect(() => {
    if (importedRevision !== lastImport.current && importedRevision !== undefined) setQuery('');
    lastImport.current = importedRevision;
  }, [importedRevision]);
  useLayoutEffect(() => {
    if (adding) focusedRow.current = null;
  }, [adding]);
  // After a protected result, keep the keyboard anchor in the same list.
  useLayoutEffect(() => {
    const previous = focusedRow.current;
    if (!previous || (previous.isConnected && !previous.hasAttribute('disabled'))) return;
    focusedRow.current = null;
    const active = previous.ownerDocument.activeElement;
    if (!active || active === previous.ownerDocument.body || active === previous)
      viewportRef.current?.focus({ preventScroll: true });
  });
  return (
    <>
      <div className="connection-models-toolbar">
        <h3>
          模型{' '}
          <span aria-live="polite">
            {typeof updateResult === 'string'
              ? updateResult
              : `${enabled} / ${models.length} 已启用`}
          </span>
        </h3>
        {refresh && !adding && (
          <Button
            type="button"
            variant="ghost"
            className="connection-models-update"
            aria-label="更新模型列表"
            title="更新模型列表"
            disabled={!updating && refresh.disabled}
            aria-disabled={updating || undefined}
            aria-busy={updating || undefined}
            aria-describedby={typeof updateResult === 'object' ? updateErrorId : undefined}
            onClick={refresh.run}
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
          <div className="provider-settings provider-inline-actions">{adding.actions}</div>
        ) : (
          onAdd && (
            <Button
              type="button"
              className="connection-models-add"
              disabled={disabled || updating}
              onClick={(event) => onAdd(event.currentTarget)}
            >
              <SettingsActionIcon name="plus" />
              添加模型
            </Button>
          )
        )}
      </div>
      {typeof updateResult === 'object' && (
        <p id={updateErrorId} role="alert" className="model-catalog-error">
          {updateResult.error}
        </p>
      )}
      {adding?.content}
      {(!adding || models.length > 0) && (
        <>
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
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                    event.preventDefault();
                }}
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
            <span aria-hidden="true">上下文长度</span>
            <span aria-hidden="true">启用</span>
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
              aria-busy={busy || updating}
              onFocusCapture={(event) => {
                focusedRow.current = event.target;
              }}
            >
              {visible.map((model) => (
                <fieldset
                  key={model.id}
                  className="settings-model-option"
                  aria-label={model.name}
                  data-enabled={model.enabled}
                  disabled={disabled || updating || !!adding}
                  title={disabledReason}
                >
                  <div className="connection-model-name">
                    <strong>{model.name}</strong>
                    {model.details}
                    {onRemove && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="draft-model-remove"
                        aria-label={`移除模型 ${model.name}`}
                        title="从列表移除"
                        onClick={() => onRemove(model.id)}
                      >
                        <SettingsActionIcon name="clear" />
                      </Button>
                    )}
                  </div>
                  <div className="model-context">{model.context}</div>
                  {model.toggle}
                </fieldset>
              ))}
            </div>
            {!visible.length && (
              <div className="connection-models-empty" role="status">
                {models.length ? '没有匹配的模型' : emptyText}
              </div>
            )}
          </ScrollArea>
        </>
      )}
    </>
  );
}
