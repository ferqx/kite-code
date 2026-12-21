import {
  Button,
  ButtonSpinner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type {
  NativeModelSettingsFacts,
  NativeProvider,
  NativeProviderSettingsFacts,
  NativeSettingsEditorControl,
} from './native-bridge';
import {
  type CatalogUpdateResult,
  type ConnectionAction,
  type ConnectionEditor,
  type ConnectionStatus,
  NativeConnectionModels,
} from './native-connection-models';
import { type ListScope, NativeModelSearch } from './native-model-search';
import {
  NativeModelSettingsFeedback,
  type NativeModelSettingsState,
} from './native-model-settings';
import { providerDisplayLabel } from './native-provider-labels';
import {
  compatibleProviderBrands as brands,
  type CompatibleProviderPreset,
  compatibleProviderPresets,
} from './native-provider-presets';

export type Provider = NativeProviderSettingsFacts['providers'][number];
export type Connection = Provider['connections'][number];
type Model = NativeModelSettingsFacts['models'][number];
export type ImportedConnection = {
  revision: number;
  provider: NativeProvider;
  connectionId: string | null;
  previousIds: string[];
};

export function connectionLabel(provider: Provider, connection: Connection) {
  if (provider.id === 'codex') return displayText('settings', 'chatgptCodexLocal');
  return (
    connection.name?.trim() || `${provider.label} ${provider.connections.indexOf(connection) + 1}`
  );
}

export function presetLabel(provider: Provider) {
  return provider.id === 'compatible' ? displayText('settings', 'customProvider') : provider.label;
}

export function providerPresetOptions(providers: Provider[]) {
  return providers.flatMap((entry) => {
    if (entry.id === 'codex') return [];
    const option = { value: entry.id, label: presetLabel(entry) };
    return entry.id === 'compatible'
      ? [
          ...compatibleProviderPresets.map(({ id, label }) => ({
            value: id,
            label: providerDisplayLabel(label),
          })),
          option,
        ]
      : [option];
  });
}

function protocolLabel(protocol?: Connection['protocol']) {
  return protocol === 'responses' ? 'Responses' : 'Chat Completions';
}

type Brand = NativeProvider | (typeof brands)[number][0];

function markName(provider: NativeProvider, baseURL?: string, presetId?: string): Brand {
  if (provider !== 'compatible') return provider;
  const base = baseURL?.replace(/\/+$/, '');
  if (base && /^https:\/\/[\w-]+\.openai\.azure\.com\/openai\/v1$/.test(base)) return 'azure';
  if (base && /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[\w-]+\/ai\/v1$/.test(base))
    return 'cloudflare';
  if (base && /^https:\/\/bedrock-runtime\.[\w-]+\.amazonaws\.com\/openai\/v1$/.test(base))
    return 'bedrock';
  const id =
    presetId ?? (base && compatibleProviderPresets.find((item) => item.baseURL === base)?.id);
  return brands.find(([brand]) => id?.startsWith(`${brand}-`))?.[0] ?? provider;
}

// Brand presentation is derived locally. It never identifies a route or changes credentials.
export function ProviderMark({
  provider,
  baseURL,
  presetId,
}: {
  provider?: NativeProvider;
  baseURL?: string;
  presetId?: string;
}) {
  const name = provider ? markName(provider, baseURL, presetId) : 'models';
  return (
    <span className={`provider-symbol provider-symbol-${name}`} aria-hidden="true">
      {name === 'codex' ? (
        <SettingsActionIcon name="codex" />
      ) : name === 'compatible' || name === 'models' ? (
        <SettingsActionIcon name={name} />
      ) : name === 'llamacpp' || name === 'sglang' ? (
        <SettingsActionIcon name="compatible" />
      ) : null}
    </span>
  );
}

// A stable accent follows a connection from the directory into its editor.
function ConnectionMark({ provider, item }: { provider: Provider; item: Connection }) {
  let tone = 0;
  for (const char of item.id) tone = (tone * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span className="connection-mark" data-tone={tone % 5} aria-hidden="true">
      <ProviderMark provider={provider.id} baseURL={item.baseURL} />
    </span>
  );
}

function match(query: string, ...parts: (string | undefined)[]) {
  return !query || parts.some((value) => value?.toLocaleLowerCase().includes(query));
}

function suggestions(providers: Provider[], assigned: Set<Brand>, query: string) {
  const results: { label: string; provider: Provider; preset?: CompatibleProviderPreset }[] = [];
  for (const kind of ['openai', 'deepseek', 'ollama', 'compatible'] as const) {
    const provider = providers.find((entry) => entry.id === kind);
    if (!provider) continue;
    if (kind === 'compatible') {
      for (const [brand, label] of brands) {
        if (assigned.has(brand)) continue;
        const variants = compatibleProviderPresets.filter((item) =>
          item.id.startsWith(`${brand}-`),
        );
        const preset = match(query, label, brand, providerDisplayLabel(label))
          ? variants[0]
          : variants.find((item) =>
              match(query, item.label, providerDisplayLabel(item.label), item.baseURL),
            );
        if (preset) results.push({ provider, label: providerDisplayLabel(label), preset });
      }
    }
    if (kind !== 'compatible' && assigned.has(kind)) continue;
    if (match(query, presetLabel(provider), provider.label, provider.defaultBaseURL))
      results.push({ provider, label: presetLabel(provider) });
  }
  return results;
}

function connectionStatus(provider: Provider, item: Connection): ConnectionStatus {
  if (provider.id === 'codex')
    return item.credentialReadiness === 'available'
      ? 'automaticSetup'
      : item.credentialReadiness === 'unavailable'
        ? 'credentialUnavailable'
        : 'credentialUnverified';
  if (!item.canWrite) return 'readOnly';
  if (!item.baseURL) return 'notConfigured';
  if (
    provider.requiresCredential &&
    !item.hasCredential &&
    item.credentialReadiness !== 'not_required'
  )
    return 'notConfigured';
  if (item.credentialReadiness === 'unavailable') return 'credentialUnavailable';
  if (item.hasCredential)
    return item.credentialReadiness === 'available'
      ? 'credentialAvailable'
      : 'credentialUnverified';
  return 'configured';
}

function catalog(providers: Provider[], models: Model[]) {
  const used = new Set<string>();
  const configured = new Set<Brand>();
  const byId = new Map(models.map((model) => [model.id, model]));
  const entries = providers.flatMap((provider) =>
    provider.connections.map((item) => {
      // Two connections can have identical names and endpoints. Only IDs establish ownership.
      const ids = (item.modelIds ?? []).filter((id) => {
        if (used.has(id)) return false;
        used.add(id);
        return true;
      });
      const brand = markName(provider.id, item.baseURL);
      let status = connectionStatus(provider, item);
      if (
        ['configured', 'credentialAvailable', 'credentialUnverified'].includes(status) &&
        ids.some((id) => byId.get(id)?.configured === false)
      )
        status = 'notConfigured';
      // A missing saved key does not erase the existing configured connection or
      // prevent its editor/catalog from being reached to repair it.
      const ready = ['configured', 'credentialAvailable', 'automaticSetup'].includes(status);
      const editableConnection = !['readOnly', 'notConfigured'].includes(status);
      if (editableConnection) configured.add(brand);
      return {
        key: `${provider.id}/${item.id}`,
        provider,
        item,
        label: connectionLabel(provider, item),
        ids,
        aliases: ids.map((id) => byId.get(id)?.alias),
        ready,
        editableConnection,
        status,
      };
    }),
  );
  entries.sort(
    (a, b) =>
      Number(b.ready) - Number(a.ready) ||
      Number(b.editableConnection) - Number(a.editableConnection),
  );
  return { entries, configured, others: models.filter((model) => !used.has(model.id)) };
}

type Entry = ReturnType<typeof catalog>['entries'][number];
type Action = (provider: Provider, item: Connection, button: HTMLButtonElement) => void;
type Edit = (
  provider: Provider,
  item: Connection,
  button: HTMLButtonElement,
  action?: ConnectionAction,
) => void;

function ConnectionActions({
  entry,
  deleting,
  blocked,
  onEdit,
  onRemove,
}: {
  entry: Entry;
  deleting: boolean;
  blocked: boolean;
  onEdit: Edit;
  onRemove: Action;
}) {
  const settingsCopy = useTranslation('settings');

  const { provider, item, label } = entry;
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const editing = useRef(false);
  if (provider.id === 'codex') return null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          className="provider-more"
          variant="ghost"
          size="icon-sm"
          aria-label={settingsCopy('moreActionsFor0', { 0: String(label) })}
          title={settingsCopy('moreActions')}
          aria-busy={deleting || undefined}
        >
          {deleting ? <ButtonSpinner active /> : <SettingsActionIcon name="more" />}
        </Button>
      </DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent
          className="provider-action-menu"
          align="end"
          container={
            trigger.current?.closest<HTMLElement>('.desktop-settings') ??
            trigger.current?.parentElement
          }
          onCloseAutoFocus={(event) => {
            if (editing.current) event.preventDefault();
            editing.current = false;
          }}
        >
          <DropdownMenuItem
            aria-label={settingsCopy('edit0', { 0: String(label) })}
            onSelect={() => {
              editing.current = true;
              if (trigger.current) onEdit(provider, item, trigger.current);
            }}
          >
            <SettingsActionIcon name="edit" />
            {item.canWrite ? settingsCopy('editProvider') : settingsCopy('viewConnection')}
          </DropdownMenuItem>
          {item.canWrite && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                aria-label={settingsCopy('delete0', { 0: String(label) })}
                className="provider-remove-item"
                disabled={blocked}
                onSelect={() => {
                  if (!blocked && trigger.current) onRemove(provider, item, trigger.current);
                }}
              >
                <SettingsActionIcon name="remove" />
                {settingsCopy('deleteProvider')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

function connectionSummary(entry: Entry) {
  const { provider, item } = entry;
  return [
    provider.id === 'codex' ? displayText('settings', 'managedByLocalCodexSignin') : item.baseURL,
    protocolLabel(item.protocol),
    displayText('settings', entry.status),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function NativeProviderDirectory({
  addProviderButton,
  facts,
  models,
  editing,
  deleting,
  removeBlocked,
  editorId,
  onAdd,
  onEdit,
  onRemoveModel,
  onRemove,
  imported,
  panelHost,
  editorControl,
  editor,
  notices,
  updateCatalog,
}: {
  addProviderButton: ReactNode;
  facts?: NativeProviderSettingsFacts;
  models?: NativeModelSettingsState;
  editing?: string;
  deleting?: string;
  removeBlocked: boolean;
  editorId: string;
  onAdd: (
    button: HTMLButtonElement,
    provider?: Provider,
    preset?: CompatibleProviderPreset,
  ) => void;
  onEdit: Edit;
  onRemoveModel?: (provider: Provider, connection: Connection, modelName: string) => void;
  onRemove: Action;
  imported?: ImportedConnection;
  panelHost: HTMLElement | null;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  editor?: ConnectionEditor;
  notices?: ReactNode;
  updateCatalog: (
    provider: Provider,
    connection: Connection,
    signal: AbortSignal,
  ) => Promise<CatalogUpdateResult>;
}) {
  const settingsCopy = useTranslation('settings');

  const [scope, setScope] = useState<ListScope>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const needle = query.trim().toLocaleLowerCase();
  const { entries, configured, others } = catalog(
    facts?.providers ?? [],
    models?.facts?.models ?? [],
  );
  const visible =
    scope === 'available'
      ? []
      : entries.filter(
          ({ provider, item, label, key, aliases }) =>
            expanded === key ||
            match(needle, label, provider.label, item.baseURL, protocolLabel(item.protocol)) ||
            aliases.some((alias) => match(needle, alias)) ||
            item.modelNames.some((name) => match(needle, name)),
        );
  const available =
    scope === 'connected' ? [] : suggestions(facts?.providers ?? [], configured, needle);
  const showOther =
    scope !== 'available' &&
    !!facts &&
    !!others.length &&
    (match(needle, settingsCopy('otherModels')) || others.some((m) => match(needle, m.model)));
  // Match only the connection introduced by this confirmed save. Never guess by name.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each explicit import changes the view once, subsequent observations keep the user's position.
  useLayoutEffect(() => {
    if (!imported || !models) return;
    const targets = entries.filter(
      ({ provider, item }) =>
        provider.id === imported.provider &&
        (imported.connectionId !== null
          ? item.id === imported.connectionId
          : !imported.previousIds.includes(item.id)),
    );
    setQuery('');
    setScope('all');
    if (targets.length === 1) setExpanded(targets[0]!.key);
  }, [imported]);
  const missing =
    expanded &&
    (expanded === 'other' ? !showOther : !visible.some((entry) => entry.key === expanded));
  useLayoutEffect(() => {
    if (missing && !models?.reading && !editing) setExpanded(undefined);
  }, [missing, models?.reading, editing]);
  function management(key: string, entry?: Entry) {
    return {
      open: expanded === key,
      onOpenChange: (open: boolean) => {
        setExpanded(open ? key : undefined);
      },
      panelHost,
      editorControl,

      editor: editing === key ? editor : undefined,
      notices,
      importedRevision:
        imported?.provider === entry?.provider.id && imported?.connectionId === entry?.item.id
          ? imported?.revision
          : undefined,
      mark: entry ? (
        <ConnectionMark provider={entry.provider} item={entry.item} />
      ) : (
        <ProviderMark />
      ),
      connectionId: entry?.item.id,
      canImport: entry?.editableConnection && entry.item.canWrite && entry.provider.id !== 'codex',
      onRemoveModel:
        entry?.item.canWrite && entry.provider.id !== 'codex' && onRemoveModel
          ? (modelName: string) => onRemoveModel(entry.provider, entry.item, modelName)
          : undefined,
      refreshBlocked: removeBlocked && entry?.provider.id !== 'codex',
      updateCatalog:
        entry?.editableConnection && (entry.item.canWrite || entry.provider.id === 'codex')
          ? (signal: AbortSignal) => updateCatalog(entry.provider, entry.item, signal)
          : undefined,
      editConnection:
        entry?.item.canWrite && entry.provider.id !== 'codex'
          ? (button: HTMLButtonElement, action: ConnectionAction) => {
              setExpanded(key);
              onEdit(entry.provider, entry.item, button, action);
            }
          : undefined,
    };
  }
  return (
    <div className="provider-directory">
      {!expanded && notices}
      {models && !expanded && (
        <div className="settings-models provider-model-feedback">
          <NativeModelSettingsFeedback state={models} />
        </div>
      )}
      {models && (
        <div className="provider-directory-tools">
          <NativeModelSearch
            directory
            label={settingsCopy('searchProvidersOrModels')}
            placeholder={settingsCopy('searchProvidersOrModels')}
            clearLabel={settingsCopy('providerDirectoryClearSearch')}
            query={query}
            onQuery={(value) => {
              setExpanded(undefined);
              setQuery(value);
            }}
            scope={scope}
            onScope={setScope}
          />
          {addProviderButton}
        </div>
      )}
      {models && !!visible.length && (
        <h3 className="provider-section-heading">{settingsCopy('providerDirectoryConnected')}</h3>
      )}
      <ul aria-label={settingsCopy('providers')} className="provider-instance-list">
        {visible.map((entry) => {
          const { provider, item, label, key, ids, status } = entry;
          const summary = connectionSummary(entry);
          const local = provider.id === 'codex';
          const active = editing === key;
          const busy = deleting === key;
          const title = models && local ? provider.label : label;
          const identity = (
            <>
              {models ? (
                <ConnectionMark provider={provider} item={item} />
              ) : (
                <ProviderMark provider={provider.id} baseURL={item.baseURL} />
              )}
              <strong className="provider-card-name" title={label}>
                {title}
              </strong>
            </>
          );
          return (
            <li className="provider-instance" key={key} data-selected={active || undefined}>
              {models ? (
                <>
                  <NativeConnectionModels
                    state={models}
                    label={label}
                    modelIds={ids}
                    management={management(key, entry)}
                    initialQuery={
                      entry.aliases.some((alias) => match(needle, alias)) ||
                      item.modelNames.some((name) => match(needle, name))
                        ? query
                        : ''
                    }
                    summary={summary}
                    status={status}
                    identity={identity}
                  />
                  <ConnectionActions
                    entry={entry}
                    deleting={busy}
                    blocked={removeBlocked}
                    onEdit={(provider, item, button) => {
                      setExpanded(key);
                      onEdit(provider, item, button, 'edit');
                    }}
                    onRemove={onRemove}
                  />
                </>
              ) : (
                <>
                  {identity}
                  <span>
                    {summary} · {settingsCopy('modelCount', { count: item.modelNames.length })}
                  </span>
                  {!local && (
                    <div className="provider-instance-actions">
                      <Button
                        className="provider-button"
                        type="button"
                        aria-label={settingsCopy('edit0', { 0: String(label) })}
                        aria-expanded={active}
                        aria-controls={active ? editorId : undefined}
                        onClick={(event) => onEdit(provider, item, event.currentTarget)}
                      >
                        {settingsCopy('edit')}
                      </Button>
                      <Button
                        className="provider-button provider-delete-link"
                        type="button"
                        aria-label={settingsCopy('delete0', { 0: String(label) })}
                        aria-haspopup="dialog"
                        aria-disabled={removeBlocked || !item.canWrite || undefined}
                        aria-busy={busy || undefined}
                        onClick={(event) => onRemove(provider, item, event.currentTarget)}
                      >
                        <ButtonSpinner active={busy} />
                        {settingsCopy('delete')}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {models && showOther && (
        <section
          className="provider-other-models settings-models"
          aria-label={settingsCopy('otherModels')}
        >
          <NativeConnectionModels
            state={models}
            label={settingsCopy('otherModels')}
            modelIds={others.map((m) => m.id)}
            management={management('other')}
            initialQuery={match(needle, settingsCopy('otherModels')) ? '' : query}
            identity={
              <>
                <ProviderMark />
                <strong className="provider-card-name">{settingsCopy('otherModels')}</strong>
              </>
            }
          />
        </section>
      )}
      {models && facts && !!available.length && (
        <section aria-label={settingsCopy('providerPresets')}>
          <h3 className="provider-section-heading">
            {entries.length ? settingsCopy('moreProviders') : settingsCopy('chooseProvider')}
          </h3>
          <ul className="provider-available-list">
            {available.map(({ provider, label, preset }) => (
              <li key={label}>
                <Button
                  type="button"
                  variant="ghost"
                  className="provider-suggestion"
                  aria-label={settingsCopy('providerDirectoryAdd0', { 0: String(label) })}
                  onClick={(event) => onAdd(event.currentTarget, provider, preset)}
                >
                  <ProviderMark provider={provider.id} presetId={preset?.id} />
                  <span>{label}</span>
                  <SettingsActionIcon name="plus" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {facts &&
        !visible.length &&
        !showOther &&
        (!models || !available.length) &&
        (needle || scope !== 'all' ? (
          <p className="provider-no-results" role="status">
            {settingsCopy('noMatchingProvidersOrModels')}
          </p>
        ) : (
          <div className="provider-empty">
            <SettingsActionIcon name="connection" />
            <h3>{settingsCopy('noProvidersYet')}</h3>
            <p>{settingsCopy('chooseAPresetOrEnterA')}</p>
            <Button
              className="provider-button"
              type="button"
              onClick={(event) => onAdd(event.currentTarget)}
            >
              {settingsCopy('addFirstProvider')}
            </Button>
          </div>
        ))}
    </div>
  );
}
