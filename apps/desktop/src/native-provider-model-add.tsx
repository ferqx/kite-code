import { Input, Switch } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeProviderOperation } from './native-bridge';
import { NativeModelAlias } from './native-model-alias';
import { NativeModelRemoveButton } from './native-model-remove-button';
import { NativeContextWindowSelect } from './native-model-selectors';

export type NewModelSetting = NonNullable<NativeProviderOperation['initialModelSettings']>[number];
export const defaultModelWindow = 256 * 1024;

type AddRowState = {
  key: number;
  value: NewModelSetting;
  error: string;
};

const blankValue = (enabled = false): NewModelSetting => ({ name: '', enabled });

export function modelIdError(name: string, duplicate: boolean) {
  if (!name.trim()) return displayText('settings', 'enterAModelName');
  if (
    name.trim() !== name ||
    name.length > 256 ||
    /[\r\n]/.test(name) ||
    name.includes(String.fromCharCode(0))
  )
    return displayText('settings', 'checkModelIDUpTo256');
  return duplicate ? displayText('settings', 'modelAlreadyExists') : '';
}

/** Validates and stages one or more manually entered model rows before a connection save. */
export function useModelAddBatch(inline = false) {
  const sequence = useRef(1);
  const [rows, setRows] = useState<AddRowState[]>(() => [
    { key: 0, value: blankValue(inline), error: '' },
  ]);
  const reset = useCallback(
    (initialError = '') => {
      setRows([
        {
          key: sequence.current++,
          value: blankValue(inline),
          error: initialError,
        },
      ]);
    },
    [inline],
  );
  const addRow = useCallback(() => {
    setRows((previous) => [
      ...previous,
      { key: sequence.current++, value: blankValue(inline), error: '' },
    ]);
  }, [inline]);
  const removeRow = useCallback(
    (key: number) => {
      setRows((previous) =>
        previous.length > 1
          ? previous.filter((row) => row.key !== key)
          : previous.map((row) =>
              row.key === key ? { ...row, value: blankValue(inline), error: '' } : row,
            ),
      );
    },
    [inline],
  );
  const change = useCallback((key: number, patch: Partial<NewModelSetting>) => {
    setRows((previous) =>
      previous.map((row) =>
        row.key === key ? { ...row, error: '', value: { ...row.value, ...patch } } : row,
      ),
    );
  }, []);
  const validate = useCallback(
    (
      existing: ReadonlySet<string>,
      skipEmpty = false,
    ): { settings: NewModelSetting[] | undefined; invalidKey?: number } => {
      const seen = new Set(existing);
      let invalidKey: number | undefined;
      const settings: NewModelSetting[] = [];
      const next = rows.map((row) => {
        const name = row.value.name.trim();
        if (!name && skipEmpty) return row;
        const error = modelIdError(name, seen.has(name));
        if (error) {
          invalidKey ??= row.key;
          return row.error === error ? row : { ...row, error };
        }
        seen.add(name);
        settings.push({
          name,
          enabled: row.value.enabled,
          ...(row.value.alias ? { alias: row.value.alias } : {}),
          ...(row.value.contextWindowTokens === undefined
            ? {}
            : { contextWindowTokens: row.value.contextWindowTokens }),
        });
        return row.error ? { ...row, error: '' } : row;
      });
      setRows(next);
      return invalidKey === undefined ? { settings } : { settings: undefined, invalidKey };
    },
    [rows],
  );
  const dirty = rows.some(
    (row) =>
      row.value.name.trim() !== '' ||
      row.value.enabled ||
      row.value.contextWindowTokens !== undefined,
  );
  return {
    rows,
    importNames(names: string[]) {
      setRows(
        names.map((name) => ({
          key: sequence.current++,
          value: { name, enabled: false },
          error: '',
        })),
      );
    },
    error: rows.find((row) => row.error)?.error ?? '',
    reset,
    addRow,
    removeRow,
    change,
    validate,
    dirty,
    inline,
  };
}

export type ModelAddBatch = ReturnType<typeof useModelAddBatch>;

export function NativeProviderModelAddRow({
  form,
  rowKey,
  index = 0,
  inputRef: externalInput,
  disabled = false,
  onSubmit,
  onRemoveLast,
}: {
  form: ModelAddBatch;
  rowKey: number;
  index?: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
  onSubmit?: () => void;
  onRemoveLast: () => void;
}) {
  const settingsCopy = useTranslation('settings');

  const localInput = useRef<HTMLInputElement>(null);
  const inputRef = externalInput ?? localInput;
  const errorId = useId();
  const row = form.rows.find((entry) => entry.key === rowKey) ?? form.rows[0]!;
  const label =
    index === 0 ? settingsCopy('newModel') : settingsCopy('newModel0', { 0: String(index + 1) });
  const nameLabel =
    index === 0 ? settingsCopy('modelName') : settingsCopy('modelName0', { 0: String(index + 1) });
  const switchLabel =
    index === 0
      ? settingsCopy('enableNewModel')
      : settingsCopy('enableNewModel0', { 0: String(index + 1) });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Focus only when a new row mounts.
  useLayoutEffect(() => {
    if (!form.inline || !row.value.name) {
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, []);
  return (
    <fieldset
      className="settings-model-option provider-model-add-row"
      aria-label={label}
      data-added-key={row.key}
      disabled={disabled}
      data-enabled={row.value.enabled}
    >
      <div className="provider-model-add-name">
        <Input
          data-model-name=""
          ref={inputRef}
          aria-label={nameLabel}
          aria-invalid={row.error ? true : undefined}
          aria-describedby={row.error ? errorId : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={settingsCopy('enterModelID')}
          value={row.value.name}
          disabled={disabled}
          onInput={(event) => form.change(row.key, { name: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSubmit?.();
            }
          }}
        />
        {row.error && (
          <small className="model-setting-error" id={errorId} role="alert">
            {row.error}
          </small>
        )}
      </div>
      <NativeModelAlias
        name={row.value.name.trim() || label}
        alias={row.value.alias}
        onChange={(alias) => form.change(row.key, { alias })}
      />
      <div className="model-context">
        <NativeContextWindowSelect
          name={label}
          amount={row.value.contextWindowTokens ?? defaultModelWindow}
          inherited={defaultModelWindow}
          editable
          disabled={disabled}
          onSave={(value) => {
            if (disabled) return false;
            form.change(row.key, { contextWindowTokens: value ?? undefined });
            return true;
          }}
        />
      </div>
      <Switch
        aria-label={switchLabel}
        checked={row.value.enabled}
        aria-checked={row.value.enabled}
        disabled={disabled}
        onCheckedChange={(enabled) => form.change(row.key, { enabled })}
      />
      <NativeModelRemoveButton
        label={settingsCopy('removeNewRow0', { 0: String(index + 1) })}
        disabled={disabled}
        onRemove={() => (form.rows.length === 1 ? onRemoveLast() : form.removeRow(row.key))}
      />
    </fieldset>
  );
}
