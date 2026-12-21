import { Button, Switch } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NativeProviderOperation } from './native-bridge';
import { NativeContextWindowSelect } from './native-model-selectors';
import {
  defaultModelWindow,
  modelIdError,
  NativeProviderModelAddRow,
  useModelAddBatch,
} from './native-provider-model-add';
import { NativeProviderModelList } from './native-provider-model-list';

type DraftModel = NonNullable<NativeProviderOperation['initialModelSettings']>[number];

export function useProviderModelDraft() {
  const settingsCopy = useTranslation('settings');

  const [rows, setRows] = useState<DraftModel[]>([]);
  const [adding, setAdding] = useState(false);
  const [manualRevision, setManualRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [edited, setEdited] = useState(false);
  const addForm = useModelAddBatch();
  useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(''), 3500);
    return () => clearTimeout(timeout);
  }, [message]);
  const [idEdits, setIdEdits] = useState(new Map<string, string>());
  const projected = rows.map((row) => ({ ...row, name: idEdits.get(row.name) ?? row.name }));
  const names = projected.map((row) => row.name);
  const errors = new Map<string, string>();
  for (const [original, value] of idEdits) {
    const error = modelIdError(
      value,
      rows.some((row) => row.name === value) || names.indexOf(value) !== names.lastIndexOf(value),
    );
    if (error) errors.set(original, error);
  }
  const overrides = projected
    .filter((row) => !!row.alias || row.enabled || row.contextWindowTokens !== undefined)
    .map((row) =>
      row.contextWindowTokens === undefined
        ? { name: row.name, enabled: row.enabled, ...(row.alias ? { alias: row.alias } : {}) }
        : row,
    );
  function reset() {
    setRows([]);
    setIdEdits(new Map());
    setEdited(false);
    setAdding(false);
    setMessage('');
    setManualRevision(0);
    addForm.reset();
  }
  function beginAdding(initialError = '') {
    addForm.reset(initialError);
    setAdding(true);
  }
  function cancelAdding() {
    addForm.reset();
    setAdding(false);
  }
  function confirmAdding(): { invalidKey?: number } | undefined {
    const result = addForm.validate(new Set([...names, ...rows.map((row) => row.name)]));
    if (!result.settings) return { invalidKey: result.invalidKey };
    setRows((previous) => [...previous, ...result.settings!]);
    setEdited(true);
    setManualRevision((value) => value + 1);
    setMessage('');
    addForm.reset();
    setAdding(false);
    return undefined;
  }
  function include(ids: readonly string[], manual = false) {
    const known = new Set([...names, ...rows.map((row) => row.name)]);
    const fresh = [...new Set(ids)].filter((name) => !known.has(name));
    if (fresh.length) {
      setRows((previous) => [...previous, ...fresh.map((name) => ({ name, enabled: false }))]);
      setEdited(true);
    }
    if (manual) setManualRevision((value) => value + 1);
    else
      setMessage(
        fresh.length
          ? settingsCopy('add0Models', { 0: String(fresh.length) })
          : settingsCopy('upToDate'),
      );
  }
  const change = useCallback((name: string, patch: Partial<Omit<DraftModel, 'name'>>) => {
    setMessage('');
    setRows((previous) => previous.map((row) => (row.name === name ? { ...row, ...patch } : row)));
  }, []);
  function remove(name: string) {
    setRows((previous) => previous.filter((row) => row.name !== name));
    setIdEdits((prev) => {
      const next = new Map(prev);
      next.delete(name);
      return next;
    });
    setMessage('');
  }
  return {
    rows,
    names,
    invalidIds: errors.size > 0,
    idField(original: string) {
      return {
        value: idEdits.get(original) ?? original,
        error: errors.get(original),
        change(value: string) {
          setIdEdits((prev) => {
            const next = new Map(prev);
            if (value === original) next.delete(original);
            else next.set(original, value);
            return next;
          });
        },
      };
    },
    adding,
    manualRevision,
    message,
    setMessage,
    edited,
    addForm,
    addRow: addForm.addRow,
    pendingDirty: addForm.dirty,
    include,
    change,
    remove,
    reset,
    beginAdding,
    cancelAdding,
    confirmAdding,
    settings: overrides.length ? { initialModelSettings: overrides } : {},
  };
}

type DraftField = {
  row: DraftModel;
  writing: boolean;
  change: ReturnType<typeof useProviderModelDraft>['change'];
};

// Large directories keep one set of controls per row. Editing one draft must
// not rebuild the menus of every other model or move their keyboard focus.
const DraftContext = memo(function DraftContext({ row, writing, change }: DraftField) {
  return (
    <NativeContextWindowSelect
      name={row.name}
      amount={row.contextWindowTokens ?? defaultModelWindow}
      inherited={defaultModelWindow}
      editable
      disabled={writing}
      onSave={(value) => {
        if (writing) return false;
        change(row.name, { contextWindowTokens: value ?? undefined });
        return true;
      }}
    />
  );
});
const DraftSwitch = memo(function DraftSwitch({ row, writing, change }: DraftField) {
  const settingsCopy = useTranslation('settings');

  return (
    <Switch
      aria-label={settingsCopy('enableModel0', { 0: String(row.name) })}
      checked={row.enabled}
      aria-checked={row.enabled}
      disabled={writing}
      onCheckedChange={(enabled) => change(row.name, { enabled })}
    />
  );
});

export function NativeProviderModelDraft({
  draft,
  needsModel,
  label,
  blocked,
  loading,
  writing,
  error,
  onQuery,
  onBegin,
  onCancel,
}: {
  draft: ReturnType<typeof useProviderModelDraft>;
  needsModel: boolean;
  label: string;
  blocked: boolean;
  loading: boolean;
  writing: boolean;
  error?: string;
  onQuery: () => void;
  onBegin: () => void;
  onCancel: () => void;
}) {
  const settingsCopy = useTranslation('settings');

  const { rows, adding, manualRevision, message, change, addForm } = draft;
  const addOrigin = useRef<HTMLElement | null>(null);
  const previouslyAdding = useRef(false);
  useLayoutEffect(() => {
    if (previouslyAdding.current && !adding) {
      const group = addOrigin.current;
      group
        ?.querySelector<HTMLButtonElement>('.connection-models-add')
        ?.focus({ preventScroll: true });
    }
    previouslyAdding.current = adding;
  }, [adding]);
  function confirm() {
    const invalid = document.querySelector<HTMLInputElement>(
      '.connection-models-page .provider-model-add-row [data-model-window-input][aria-invalid="true"]',
    );
    if (invalid) {
      invalid.focus();
      return;
    }
    const result = draft.confirmAdding();
    if (result) {
      const selector =
        result.invalidKey === undefined
          ? '.connection-models-page .provider-model-add-row input[data-model-name]'
          : `.connection-models-page .provider-model-add-row[data-added-key="${result.invalidKey}"] input[data-model-name]`;
      document.querySelector<HTMLInputElement>(selector)?.focus({ preventScroll: true });
    }
  }
  return (
    <NativeProviderModelList
      label={label}
      models={rows.map((row) => ({
        id: row.name,
        idField: draft.idField(row.name),
        alias: row.alias,
        rename: (alias) => change(row.name, { alias }),
        name: row.name,
        enabled: row.enabled,
        context: <DraftContext row={row} writing={writing} change={change} />,
        toggle: <DraftSwitch row={row} writing={writing} change={change} />,
      }))}
      importedRevision={manualRevision}
      disabled={writing}
      busy={writing}
      onRemove={draft.remove}
      refresh={{
        run: onQuery,
        pending: loading && !adding,
        disabled: blocked,
        result: error ? { error } : message || undefined,
      }}
      onAdd={(button) => {
        addOrigin.current = button.closest('.connection-models-toolbar');
        onBegin();
      }}
      emptyText={
        needsModel
          ? settingsCopy('refreshModelsOrAddManually')
          : settingsCopy('refreshOrAddManuallyLeaveBlank')
      }
      adding={
        adding
          ? {
              actions: (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="provider-button"
                    aria-label={settingsCopy('cancelAddingModels')}
                    onClick={onCancel}
                  >
                    {settingsCopy('cancelAdding')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="provider-button"
                    onClick={draft.addRow}
                  >
                    {settingsCopy('addRow')}
                  </Button>
                  <Button
                    type="button"
                    className="provider-button provider-save"
                    disabled={loading || writing}
                    onClick={confirm}
                  >
                    {settingsCopy('addModel')}
                  </Button>
                </>
              ),
              row: (
                <>
                  {addForm.rows.map((row, index) => (
                    <NativeProviderModelAddRow
                      key={row.key}
                      form={addForm}
                      rowKey={row.key}
                      index={index}
                      disabled={writing}
                      onSubmit={confirm}
                      onRemoveLast={onCancel}
                    />
                  ))}
                </>
              ),
            }
          : undefined
      }
    />
  );
}
