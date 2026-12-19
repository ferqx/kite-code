import { Button, Input, SettingsActionIcon, Switch } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeProviderOperation } from './native-bridge';
import { NativeContextWindowSelect } from './native-model-selectors';

export type NewModelSetting = NonNullable<NativeProviderOperation['initialModelSettings']>[number];
export const defaultModelWindow = 256 * 1024;

type AddRowState = {
  key: number;
  value: NewModelSetting;
  error: string;
};

const blankValue = (): NewModelSetting => ({ name: '', enabled: false });

/** Validates and stages one or more manually entered model rows before a connection save. */
export function useModelAddBatch() {
  const sequence = useRef(1);
  const [rows, setRows] = useState<AddRowState[]>(() => [
    { key: 0, value: blankValue(), error: '' },
  ]);
  const reset = useCallback((initialError = '') => {
    setRows([
      {
        key: sequence.current++,
        value: blankValue(),
        error: initialError,
      },
    ]);
  }, []);
  const addRow = useCallback(() => {
    setRows((previous) => [
      ...previous,
      { key: sequence.current++, value: blankValue(), error: '' },
    ]);
  }, []);
  const removeRow = useCallback((key: number) => {
    setRows((previous) =>
      previous.length > 1
        ? previous.filter((row) => row.key !== key)
        : previous.map((row) =>
            row.key === key ? { ...row, value: blankValue(), error: '' } : row,
          ),
    );
  }, []);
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
    ): { settings: NewModelSetting[] | undefined; invalidKey?: number } => {
      const seen = new Set(existing);
      let invalidKey: number | undefined;
      const settings: NewModelSetting[] = [];
      const next = rows.map((row) => {
        const name = row.value.name.trim();
        let error = '';
        if (!name) error = displayText('settings', 'enterAModelName');
        else if (
          name.length > 256 ||
          name.includes('\r') ||
          name.includes('\n') ||
          name.includes(String.fromCharCode(0))
        )
          error = displayText('settings', 'checkModelIDUpTo256');
        else if (seen.has(name)) error = displayText('settings', 'modelAlreadyExists');
        if (error) {
          invalidKey ??= row.key;
          return row.error === error ? row : { ...row, error };
        }
        seen.add(name);
        settings.push({
          name,
          enabled: row.value.enabled,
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
    error: rows.find((row) => row.error)?.error ?? '',
    reset,
    addRow,
    removeRow,
    change,
    validate,
    dirty,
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
}: {
  form: ModelAddBatch;
  rowKey: number;
  index?: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
  onSubmit?: () => void;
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
    inputRef.current?.focus({ preventScroll: true });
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
        {form.rows.length > 1 && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="provider-model-add-remove"
            aria-label={settingsCopy('removeNewRow0', { 0: String(index + 1) })}
            title={settingsCopy('removeNewRow')}
            disabled={disabled}
            onClick={() => form.removeRow(row.key)}
          >
            <SettingsActionIcon name="clear" />
          </Button>
        )}
        {row.error && (
          <small className="model-setting-error" id={errorId} role="alert">
            {row.error}
          </small>
        )}
      </div>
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
    </fieldset>
  );
}
