import {
  Button,
  ButtonSpinner,
  Input,
  SettingsActionIcon as ProviderIcon,
  Textarea,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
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
  const settingsCopy = useTranslation('settings');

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
        <span role="status">
          {settingsCopy('found')}
          {names.length} {settingsCopy('models')}
        </span>
        <Input
          ref={search}
          type="search"
          aria-label={settingsCopy('filterProviderModels')}
          placeholder={settingsCopy('filterModelIDs')}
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
          {allSelected
            ? settingsCopy('deselectAll')
            : needle
              ? settingsCopy('selectAllMatches')
              : settingsCopy('selectAll')}
        </Button>
      </div>
      <ul
        ref={listRef}
        className="provider-model-directory"
        aria-label={settingsCopy('providerModels')}
      >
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
              {prior.has(model) && <small>{settingsCopy('added')}</small>}
            </label>
          </li>
        ))}
        {!matches.length && (
          <li className="provider-no-results">
            {settingsCopy('noMatchingModels')}
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setFilter('');
                search.current?.focus();
              }}
            >
              {settingsCopy('clearFilters')}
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
  const settingsCopy = useTranslation('settings');

  return (
    <section
      className="provider-form-section provider-model-import"
      aria-labelledby={`${fieldId}-models-heading`}
    >
      <h4 id={`${fieldId}-models-heading`}>
        <ProviderIcon name="models" />
        {settingsCopy('modelID')}
      </h4>
      <div className="provider-field">
        <div className="provider-model-directory-header">
          <label className="provider-model-directory-label" htmlFor={`${fieldId}-field-7`}>
            {settingsCopy('enterManually')}{' '}
            {!addingModels && !manualModel && !directory.names && (
              <span className="provider-field-optional">{settingsCopy('optional')}</span>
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
            {settingsCopy('fetchModels')}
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
          aria-label={settingsCopy('modelName')}
          aria-describedby={error ? `${fieldId}-models-error` : `${fieldId}-models-help`}
          aria-invalid={!!error}
          rows={3}
          spellCheck={false}
          placeholder={settingsCopy('oneModelIDPerLine')}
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
            ? settingsCopy('enterOneIDPerLineOr')
            : existing.length
              ? selectedModels.size
                ? settingsCopy('existingModelsStayAddIDsManually')
                : settingsCopy('savingFetchesModelsAndRetainsExisting')
              : directory.names
                ? settingsCopy('selectModelsOrEnterOneID')
                : manualModel
                  ? settingsCopy('fetchAndSelectModelsOrEnter')
                  : settingsCopy('leaveBlankToFetchModelsOn')}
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
