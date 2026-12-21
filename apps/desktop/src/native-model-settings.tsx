import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  Input,
  ScrollArea,
  Switch,
  useErrorFeedback,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type {
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeRequest,
  NativeSettingsCommit,
  NativeSettingsRequestPort,
  NativeSettingsSelection,
} from './native-bridge';
import { nativeModelToggleQueue } from './native-model-toggle-queue';

export type NativeModelSettingsProps = {
  bridge: NativeSettingsRequestPort;
  generation: number;
  selection?: NativeSettingsSelection;
  submissions: readonly NativeModelSettingsSubmission[];
  onSaved?: (commit: NativeSettingsCommit) => void | Promise<void>;
  onRecovered?: () => void;
  onError?: (message: string) => void;
  revision?: number;
  blocked?: boolean;
  hardBlocked?: boolean;
  acquireWrite?: () => (() => void) | undefined;
};
export type NativeModelSettingsState = ReturnType<typeof useNativeModelSettings>;

export function useNativeModelSettings({
  bridge,
  generation,
  selection,
  submissions,
  onSaved,
  onRecovered,
  onError,
  revision = 0,
  blocked = false,
  hardBlocked = false,
  acquireWrite,
}: NativeModelSettingsProps) {
  const settingsCopy = useTranslation('settings');

  const errorFeedback = useErrorFeedback(onError);
  const identity = `${generation}/${selection?.storeId}/${selection?.session.id}/${selection?.viewSelection}`;
  const current = useRef(identity);
  current.current = identity;
  const queue = useMemo(
    () => nativeModelToggleQueue(bridge, generation, identity, selection?.storeId),
    [bridge, generation, identity, selection?.storeId],
  );
  const { facts, reading, writing, healthy, error, readFailed, windowError, local } =
    useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const observedRevision = useRef(revision);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revision refresh has its own effect; mounting a retained worker never reads over its continuation.
  useEffect(() => {
    observedRevision.current = revision;
    queue.start();
    return () => queue.detach(current.current !== identity);
  }, [queue, identity]);
  useEffect(() => {
    if (observedRevision.current === revision) return;
    observedRevision.current = revision;
    void queue.refresh();
  }, [queue, revision]);
  const refresh = () => queue.refresh();
  const write = (input: NativeRequest, _observed?: NativeModelSettingsFacts) => queue.write(input);
  const originals = useMemo(() => {
    const all = new Map(submissions.map((entry) => [entry.commandId, entry]));
    for (const entry of local) {
      const host = all.get(entry.commandId);
      // A settled watcher receipt supersedes an older local unknown.
      if (!host || !['applied', 'failed'].includes(host.phase)) all.set(entry.commandId, entry);
    }
    return [...all.values()];
  }, [submissions, local]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Initial model facts bind the Store before same-Store cold originals can be scheduled.
  useEffect(() => {
    queue.reconcile(originals);
    if (hardBlocked) queue.suspend();
  }, [queue, originals, hardBlocked, facts?.storeId]);
  const pending =
    queue.awaitingOriginal ||
    (!!facts &&
      originals.some(
        (submission) =>
          submission.storeId === facts.storeId &&
          submission.scope === facts.scope &&
          submission.workspaceId === facts.workspaceId &&
          ['submitting', 'unknown'].includes(submission.phase),
      ));
  const unresolvedSubmissions = originals.filter((submission) => submission.phase === 'unknown');
  const unknown = unresolvedSubmissions.some(
    (submission) =>
      submission.storeId === facts?.storeId &&
      submission.scope === facts?.scope &&
      submission.workspaceId === facts?.workspaceId,
  );
  const foreignPending = originals.some((submission) => queue.foreignPending(submission));
  const groups = new Map<string, NativeModelSettingsFacts['models']>();
  const names = new Map<string, number>();
  for (const model of facts?.models ?? []) {
    const provider = model.provider ?? settingsCopy('other');
    const group = groups.get(provider);
    if (group) group.push(model);
    else groups.set(provider, [model]);
    const name = JSON.stringify([provider, model.alias ?? model.model ?? model.id]);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  queue.update({
    blocked,
    hardBlocked,
    pending,
    unknown,
    foreignPending,
    acquireWrite,
    onSaved,
    onRecovered,
    onReadError: onError,
    onError:
      errorFeedback &&
      ((message) => {
        if (current.current === identity) errorFeedback(message);
      }),
  });
  const canWrite =
    !!facts?.canWrite && !pending && !reading && !writing && !blocked && !hardBlocked;
  const canToggle =
    !!facts?.canWrite &&
    !unknown &&
    !foreignPending &&
    !hardBlocked &&
    (healthy || (!pending && !reading && !writing && !blocked));
  const selectableModels = facts?.models.filter((model) => model.enabled && model.configured) ?? [];
  const selectedModel = selectableModels.find((model) => model.id === facts?.defaultModelId);
  function modelName(model: NativeModelSettingsFacts['models'][number]) {
    const name = model.alias ?? model.model ?? model.id;
    return names.get(JSON.stringify([model.provider ?? settingsCopy('other'), name]))! > 1
      ? `${name} · ${model.id}`
      : name;
  }
  return {
    generation,
    facts,
    reading,
    writing,
    pending,
    errorFeedback,
    inlineReadError:
      !onError &&
      (readFailed
        ? ('cannotReadOrUpdateModelSettings' as const)
        : facts?.errors.length
          ? ('modelSettingsUnavailableCheckThemAnd' as const)
          : undefined),
    error,
    canWrite,
    canToggle,
    refresh,
    write,
    groups,
    selectableModels,
    selectedModel,
    modelName,
    windowError,
    unresolvedSubmissions,
  };
}

export function NativeDefaultModelSettings({ state }: { state: NativeModelSettingsState }) {
  const settingsCopy = useTranslation('settings');

  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    // Radix mounts its focus scope after opening; hand the settled scope to the search field.
    const timer = setTimeout(() => searchRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [menuOpen]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only a new query resets browsing, never facts refresh or tool outcomes.
  useEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [query]);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const {
    generation,
    facts,
    reading,
    canWrite,
    groups,
    selectableModels,
    selectedModel,
    modelName,
    write,
  } = state;
  return (
    <>
      <div className="settings-card settings-model-current">
        <div className="settings-row">
          <span>
            <strong>{settingsCopy('defaultModel')}</strong>
            <small>{settingsCopy('appliesToFutureTasksRunningTasks')}</small>
          </span>
          <DropdownMenu
            open={menuOpen}
            onOpenChange={(open) => {
              setQuery('');
              setMenuOpen(open);
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                className="settings-model-trigger"
                aria-label={settingsCopy('defaultModel')}
                disabled={!canWrite || !selectableModels.length}
              >
                <span>
                  {selectedModel
                    ? `${selectedModel.provider ?? settingsCopy('other')} · ${modelName(selectedModel)}`
                    : reading
                      ? settingsCopy('defaultModel')
                      : facts?.defaultModelId
                        ? settingsCopy('modelSettings0Unavailable', {
                            0: String(facts.defaultModelId),
                          })
                        : selectableModels.length
                          ? settingsCopy('selectModel')
                          : settingsCopy('noModelsAvailable')}
                </span>
                <svg aria-hidden="true" data-icon="inline-end" viewBox="0 0 24 24" fill="none">
                  <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="model-menu settings-model-menu"
              portalled={false}
              align="end"
              sideOffset={6}
              aria-label={settingsCopy('selectDefaultModel')}
              ref={menuRef}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' || event.target === searchRef.current) return;
                const first = menuRef.current?.querySelector(
                  '[role="menuitemradio"]:not([data-disabled])',
                );
                if (event.target === first) {
                  event.preventDefault();
                  event.stopPropagation();
                  searchRef.current?.focus();
                }
              }}
            >
              <div className="settings-model-search-toolbar">
                <Input
                  ref={searchRef}
                  type="search"
                  className="settings-model-search"
                  aria-label={settingsCopy('searchDefaultModels')}
                  placeholder={settingsCopy('searchModelsProvidersOrIDs')}
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') return;
                    event.stopPropagation();
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      const items = menuRef.current?.querySelectorAll<HTMLElement>(
                        '[role="menuitemradio"]:not([data-disabled])',
                      );
                      const item =
                        event.key === 'ArrowDown' ? items?.[0] : items?.[items.length - 1];
                      item?.focus();
                    }
                  }}
                />
              </div>
              <ScrollArea
                className="settings-model-menu-scroll"
                fade="y"
                viewportClassName="settings-model-menu-viewport"
                viewportRef={viewportRef}
                viewportProps={{ tabIndex: -1 }}
              >
                <DropdownMenuRadioGroup value={selectedModel?.id ?? ''}>
                  {[...groups].map(([provider, models]) => {
                    const needle = query.trim().toLocaleLowerCase();
                    const selectable = models.filter(
                      (model) =>
                        model.enabled &&
                        model.configured &&
                        (!needle ||
                          [
                            model.id,
                            model.alias ?? '',
                            model.model ?? '',
                            model.provider ?? '',
                          ].some((value) => value.toLocaleLowerCase().includes(needle))),
                    );
                    return selectable.length ? (
                      <DropdownMenuGroup key={provider}>
                        <DropdownMenuLabel>{provider}</DropdownMenuLabel>
                        {selectable.map((model) => (
                          <DropdownMenuRadioItem
                            key={model.id}
                            value={model.id}
                            indicatorPosition="end"
                            aria-label={settingsCopy('set0AsDefault', { 0: String(model.id) })}
                            disabled={!canWrite || model.id === selectedModel?.id}
                            onSelect={() => {
                              if (canWrite && model.id !== selectedModel?.id)
                                void write(
                                  {
                                    method: 'settings.models.default',
                                    generation,
                                    observationId: facts!.observationId,
                                    modelId: model.id,
                                  },
                                  facts,
                                );
                            }}
                          >
                            {modelName(model)}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuGroup>
                    ) : null;
                  })}
                </DropdownMenuRadioGroup>
                {!selectableModels.some((model) =>
                  [model.id, model.alias ?? '', model.model ?? '', model.provider ?? ''].some(
                    (value) => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
                  ),
                ) && (
                  <p className="settings-model-search-empty">
                    {settingsCopy('noMatchingModelsAvailable')}
                  </p>
                )}
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <NativeModelSettingsFeedback state={state} />
    </>
  );
}

export function NativeModelSettingsFeedback({ state }: { state: NativeModelSettingsState }) {
  const settingsCopy = useTranslation('settings');

  const { generation, facts, reading, writing, error, write, unresolvedSubmissions } = state;
  return (
    <>
      {state.inlineReadError && <p role="alert">{settingsCopy(state.inlineReadError)}</p>}
      {!state.inlineReadError &&
        !state.errorFeedback &&
        error &&
        error !== 'model_input_budget_empty' && (
          <p role="alert">
            {settingsCopy('modelSettingsUnavailable')}
            {error}
          </p>
        )}

      {facts &&
        !facts.canWrite &&
        !state.pending &&
        !reading &&
        !writing &&
        !error &&
        !facts.errors.length && <p role="status">{settingsCopy('cannotEditCurrentSettings')}</p>}
      {!!unresolvedSubmissions.length && (
        <section aria-label={settingsCopy('pendingModelChanges')}>
          {unresolvedSubmissions.map((submission) => (
            <article key={submission.commandId}>
              <p role="status">
                {submission.operation.kind === 'default'
                  ? settingsCopy('defaultModel')
                  : submission.operation.kind === 'contextWindow'
                    ? settingsCopy('contextLength')
                    : submission.operation.kind === 'providerEfforts'
                      ? settingsCopy('providerReasoningEffort')
                      : submission.operation.kind === 'modelRole'
                        ? settingsCopy('modelRoles')
                        : submission.operation.enabled
                          ? settingsCopy('modelEnabled')
                          : settingsCopy('modelDisabled')}
                {settingsCopy('changePendingConfirmation')}
              </p>
              <Button
                type="button"
                disabled={writing || reading}
                onClick={() =>
                  void write({
                    method: 'settings.models.lookup',
                    generation,
                    commandId: submission.commandId,
                  })
                }
              >
                {settingsCopy('viewResult')}
              </Button>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

export function NativeModelSwitch({
  state,
  model,
  id,
}: {
  state: NativeModelSettingsState;
  model: NativeModelSettingsFacts['models'][number];
  id?: string;
}) {
  const settingsCopy = useTranslation('settings');

  const { generation, facts, canToggle, write } = state;
  // The Service cannot enable an unconfigured route. Existing enabled rows
  // remain disableable so invalid legacy preferences can always be corrected.
  const enableBlocked = !model.enabled && !model.configured;
  return (
    <Switch
      id={id}
      aria-label={settingsCopy('enableModel0', { 0: String(model.id) })}
      checked={model.enabled}
      aria-checked={model.enabled}
      disabled={!canToggle || enableBlocked}
      title={enableBlocked ? settingsCopy('incompleteConfiguration') : undefined}
      onCheckedChange={(enabled) => {
        if (canToggle && (!enabled || model.configured))
          void write(
            {
              method: 'settings.models.enabled',
              generation,
              observationId: facts!.observationId,
              modelId: model.id,
              enabled,
            },
            facts,
          );
      }}
    />
  );
}

export function NativeModelSettingsRows({
  state,
  modelIds,
}: {
  state: NativeModelSettingsState;
  modelIds?: readonly string[];
}) {
  const settingsCopy = useTranslation('settings');

  const rowId = useId();
  const { facts, reading, writing, groups, modelName } = state;
  const renderRows = (models: NativeModelSettingsFacts['models']) =>
    models.map((model) => (
      <label
        className="settings-model-option"
        key={model.id}
        data-enabled={model.enabled}
        htmlFor={`${rowId}-${model.id}`}
      >
        <span>
          <strong>{modelName(model)}</strong>
          {model.diagnostics.map((code) => (
            <small key={code}>{code}</small>
          ))}
        </span>
        <NativeModelSwitch state={state} model={model} id={`${rowId}-${model.id}`} />
      </label>
    ));
  if (modelIds !== undefined) {
    const ids = new Set(modelIds);
    return (
      <div className="settings-model-options" aria-busy={reading || writing}>
        {renderRows(facts?.models.filter((model) => ids.has(model.id)) ?? [])}
      </div>
    );
  }
  return (
    <div className="model-list" aria-busy={reading || writing}>
      {[...groups].map(([provider, models]) => {
        const configured = models.filter((model) => model.configured).length;
        const readiness = !configured
          ? 'not_configured'
          : configured === models.length
            ? 'ready'
            : 'degraded';
        return (
          <section
            aria-label={settingsCopy('modelProvider0', { 0: String(provider) })}
            className="settings-model-provider"
            key={provider}
          >
            <div className="settings-model-provider-heading">
              <div className="settings-model-provider-identity">
                <strong>{provider}</strong>
                <span>{settingsCopy('modelCount', { count: models.length })}</span>
              </div>
              <span className="settings-model-status" data-readiness={readiness}>
                {readiness === 'ready'
                  ? settingsCopy('configurationAvailable')
                  : readiness === 'degraded'
                    ? settingsCopy('partiallyAvailable')
                    : settingsCopy('incompleteConfiguration')}
              </span>
            </div>
            <div className="settings-model-options">{renderRows(models)}</div>
          </section>
        );
      })}
      {facts && !facts.errors.length && !facts.models.length && (
        <p className="settings-model-empty">{settingsCopy('noModelsConfiguredConnectAProvider')}</p>
      )}
    </div>
  );
}

export function NativeModelSettings(props: NativeModelSettingsProps) {
  const settingsCopy = useTranslation('settings');

  const state = useNativeModelSettings(props);
  return (
    <section
      aria-label={settingsCopy('modelSettings')}
      className="settings-models"
      aria-busy={state.reading || undefined}
    >
      <div className="settings-models-title">
        <div>
          <h2>{settingsCopy('model')}</h2>
          <p className="settings-models-description">
            {settingsCopy('selectADefaultModelAndManage')}
          </p>
        </div>
        <Button
          type="button"
          disabled={state.reading || state.writing}
          onClick={() => void state.refresh()}
        >
          {settingsCopy('refreshSettings')}
        </Button>
      </div>
      <NativeDefaultModelSettings state={state} />
      <div className="settings-model-section-heading">
        <h3>{settingsCopy('modelList')}</h3>
        <span>{settingsCopy('enableToShowInTheTask')}</span>
      </div>
      <NativeModelSettingsRows state={state} />
    </section>
  );
}
