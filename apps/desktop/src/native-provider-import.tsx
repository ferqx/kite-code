import {
  Button,
  ButtonSpinner,
  Input,
  SettingsActionIcon as ProviderIcon,
  Textarea,
} from '@kite-ai/ui/desktop';
import { type RefObject, useRef, useState } from 'react';

/** Discovery is additive. A checkbox only changes the unsaved IDs, never an existing route. */
function NativeProviderImport({
  names,
  existing,
  selected,
  onChange,
  disabled,
  listRef,
}: {
  names: readonly string[];
  existing: readonly string[];
  selected: ReadonlySet<string>;
  onChange: (ids: string[]) => void;
  disabled: boolean;
  listRef: RefObject<HTMLUListElement | null>;
}) {
  const [filter, setFilter] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const prior = new Set(existing);
  const needle = filter.trim().toLocaleLowerCase();
  const matches = names.filter((name) => name.toLocaleLowerCase().includes(needle));
  const candidates = matches.filter((name) => !prior.has(name));
  const allSelected = candidates.length > 0 && candidates.every((name) => selected.has(name));
  const apply = (items: readonly string[], checked: boolean) => {
    const next = new Set(selected);
    for (const name of items) {
      if (prior.has(name)) continue;
      if (checked) next.add(name);
      else next.delete(name);
    }
    onChange([...next]);
  };
  return (
    <div className="provider-import">
      <div className="provider-import-toolbar">
        <span role="status">获取到 {names.length} 个模型</span>
        <Input
          ref={search}
          type="search"
          aria-label="筛选服务商模型目录"
          placeholder="筛选模型 ID"
          value={filter}
          onInput={(event) => {
            setFilter(event.currentTarget.value);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
          }}
        />
        <Button
          className="provider-button"
          type="button"
          variant="ghost"
          disabled={disabled || !candidates.length}
          onClick={() => apply(candidates, !allSelected)}
        >
          {allSelected ? '取消全选' : needle ? '全选匹配项' : '全选'}
        </Button>
      </div>
      <ul ref={listRef} className="provider-model-directory" aria-label="服务商模型目录">
        {matches.map((model) => (
          <li key={model}>
            <label className="provider-model-directory-row">
              <input
                type="checkbox"
                checked={prior.has(model) || selected.has(model)}
                disabled={disabled || prior.has(model)}
                onChange={(event) => apply([model], event.currentTarget.checked)}
              />
              <span>{model}</span>
              {prior.has(model) && <small>已添加</small>}
            </label>
          </li>
        ))}
        {!matches.length && (
          <li className="provider-no-results">
            没有匹配的模型
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setFilter('');
                search.current?.focus();
              }}
            >
              清空筛选
            </Button>
          </li>
        )}
      </ul>
    </div>
  );
}

export type ProviderDirectoryState = { names?: string[]; error?: string; loading?: boolean };

export function NativeProviderImportPanel({
  fieldId,
  directory,
  directoryButton,
  directoryList,
  modelsField,
  modelNames,
  error,
  addingModels,
  manualModel,
  existing,
  writable,
  writing,
  discover,
  onChange,
  selectedModels,
}: {
  fieldId: string;
  directory: ProviderDirectoryState;
  directoryButton: RefObject<HTMLButtonElement | null>;
  directoryList: RefObject<HTMLUListElement | null>;
  modelsField: RefObject<HTMLTextAreaElement | null>;
  modelNames: string;
  error?: string;
  addingModels: boolean;
  manualModel?: boolean;
  existing: readonly string[];
  writable: boolean;
  writing: boolean;
  discover: () => void;
  onChange: (names: string) => void;
  selectedModels: ReadonlySet<string>;
}) {
  return (
    <section
      className="provider-form-section provider-model-import"
      aria-labelledby={`${fieldId}-models-heading`}
    >
      <h4 id={`${fieldId}-models-heading`}>
        <ProviderIcon name="models" />
        模型 ID
      </h4>
      <div className="provider-field">
        <div className="provider-model-directory-header">
          <label className="provider-model-directory-label" htmlFor={`${fieldId}-field-7`}>
            手动填写{' '}
            {!addingModels && !manualModel && !directory.names && (
              <span className="provider-field-optional">可选</span>
            )}
          </label>
          <Button
            className="provider-button"
            type="button"
            ref={directoryButton}
            disabled={!writable}
            aria-describedby={directory.error ? `${fieldId}-directory-error` : undefined}
            aria-disabled={directory.loading || undefined}
            aria-busy={directory.loading || undefined}
            onClick={() => void discover()}
          >
            {directory.loading ? <ButtonSpinner active /> : <ProviderIcon name="discover" />}
            获取模型目录
          </Button>
        </div>
        {directory.error && (
          <p className="provider-field-error" id={`${fieldId}-directory-error`} role="alert">
            {directory.error}
          </p>
        )}
        <Textarea
          id={`${fieldId}-field-7`}
          ref={modelsField}
          aria-label="模型名称"
          aria-describedby={error ? `${fieldId}-models-error` : `${fieldId}-models-help`}
          aria-invalid={!!error}
          rows={3}
          spellCheck={false}
          placeholder="每行一个模型 ID"
          value={modelNames}
          disabled={writing}
          onInput={(event) => onChange(event.currentTarget.value)}
        />
      </div>
      {error ? (
        <p className="provider-field-error" id={`${fieldId}-models-error`} role="alert">
          {error}
        </p>
      ) : (
        <p className="provider-field-help" id={`${fieldId}-models-help`}>
          {addingModels
            ? '填写模型 ID，每行一个。也可以从目录勾选，已有模型会保留。'
            : existing.length
              ? selectedModels.size
                ? '已有模型会保留。可手动追加 ID，或从目录勾选新模型。'
                : '保存时会请求目录，已有模型会保留。'
              : directory.names
                ? '勾选要导入的模型，也可以手动填写，每行一个。'
                : manualModel
                  ? '获取目录后勾选模型，或手动填写模型 ID，每行一个。'
                  : '留空时保存会查询此连接的模型目录。'}
        </p>
      )}
      {directory.names && (
        <NativeProviderImport
          names={directory.names}
          existing={existing}
          selected={selectedModels}
          disabled={writing}
          listRef={directoryList}
          onChange={(ids) => onChange(ids.join('\n'))}
        />
      )}
    </section>
  );
}
