import { Button, Switch } from '@kite-ai/ui/desktop';
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { NativeProviderOperation } from './native-bridge';
import { NativeContextWindowSelect } from './native-model-selectors';
import { NativeProviderModelList } from './native-provider-model-list';

type DraftModel = NonNullable<NativeProviderOperation['initialModelSettings']>[number];
// Discovery currently returns names only. The service applies this same fallback
// when there is no override, so selecting it must not freeze a catalogue value.
const defaultWindow = 256 * 1024;

export function useProviderModelDraft() {
  const [rows, setRows] = useState<DraftModel[]>([]);
  const [adding, setAdding] = useState(false);
  const [manualRevision, setManualRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(''), 3500);
    return () => clearTimeout(timeout);
  }, [message]);
  const names = rows.map((row) => row.name);
  const overrides = rows
    .filter((row) => row.enabled || row.contextWindowTokens !== undefined)
    .map((row) =>
      row.contextWindowTokens === undefined ? { name: row.name, enabled: row.enabled } : row,
    );
  function reset() {
    setRows([]);
    setEdited(false);
    setAdding(false);
    setMessage('');
    setManualRevision(0);
  }
  function include(ids: readonly string[], manual = false) {
    const known = new Set(names);
    const fresh = [...new Set(ids)].filter((name) => !known.has(name));
    if (fresh.length) {
      setRows((previous) => [...previous, ...fresh.map((name) => ({ name, enabled: false }))]);
      setEdited(true);
    }
    if (manual) setManualRevision((value) => value + 1);
    else setMessage(fresh.length ? `新增 ${fresh.length} 个模型` : '已是最新');
  }
  const change = useCallback((name: string, patch: Partial<Omit<DraftModel, 'name'>>) => {
    setMessage('');
    setRows((previous) => previous.map((row) => (row.name === name ? { ...row, ...patch } : row)));
  }, []);
  function remove(name: string) {
    setRows((previous) => previous.filter((row) => row.name !== name));
    setMessage('');
  }
  return {
    rows,
    names,
    adding,
    setAdding,
    manualRevision,
    message,
    setMessage,
    edited,
    include,
    change,
    remove,
    reset,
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
      amount={row.contextWindowTokens ?? defaultWindow}
      inherited={defaultWindow}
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
  return (
    <Switch
      aria-label={`启用模型 ${row.name}`}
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
  importPanel,
  onBegin,
  onCancel,
  onConfirm,
}: {
  draft: ReturnType<typeof useProviderModelDraft>;
  needsModel: boolean;
  label: string;
  blocked: boolean;
  loading: boolean;
  writing: boolean;
  error?: string;
  onQuery: () => void;
  importPanel: ReactNode;
  onBegin: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { rows, adding, manualRevision, message, change } = draft;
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
  return (
    <NativeProviderModelList
      label={label}
      models={rows.map((row) => ({
        id: row.name,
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
          ? '更新模型列表或手动添加模型'
          : '可更新列表或手动添加，留空时保存会查询模型目录。'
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
                    aria-label="取消添加模型"
                    onClick={onCancel}
                  >
                    取消添加
                  </Button>
                  <Button
                    type="button"
                    className="provider-button provider-save"
                    disabled={loading || writing}
                    onClick={onConfirm}
                  >
                    添加模型
                  </Button>
                </>
              ),
              content: importPanel,
            }
          : undefined
      }
    />
  );
}
