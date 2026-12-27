import {
  Button,
  ButtonSpinner,
  Input,
  SettingsActionIcon as ProviderIcon,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  NativeProvider,
  NativeProviderOperation,
  NativeProviderSettingsFacts,
  NativeProviderSubmission,
  NativeSettingsCommit,
  NativeSettingsEditorControl,
  NativeSettingsRequestPort,
  NativeSettingsSelection,
} from './native-bridge';
import { useConnectionDraft } from './native-connection-draft';
import type { ConnectionAction } from './native-connection-models';
import { NativeToast } from './native-message';
import type { NativeModelSettingsState } from './native-model-settings';
import {
  type Connection,
  connectionLabel,
  type ImportedConnection,
  NativeProviderDirectory,
  type Provider,
  presetLabel,
  providerPresetOptions,
} from './native-provider-directory';
import { NativeProviderImportPanel, type ProviderDirectoryState } from './native-provider-import';
import { providerKeyHelp } from './native-provider-key-help';
import { providerDisplayLabel } from './native-provider-labels';
import { ProviderMark } from './native-provider-mark';
import {
  modelIdError,
  NativeProviderModelAddRow,
  useModelAddBatch,
} from './native-provider-model-add';
import { NativeProviderModelDraft, useProviderModelDraft } from './native-provider-model-draft';
import {
  type CompatibleProviderPreset,
  compatibleProviderPresets,
} from './native-provider-presets';
import {
  connectionFingerprint,
  directoryError,
  matchesProviderChange,
  modelIds,
  rejectedBeforeProviderDispatch,
  removalBlockedMessage,
  type SentProviderChange,
  safeError,
  sentProviderChanges,
  validEndpoint,
} from './native-provider-settings-support';
import { useNativeSettingsFeedback } from './native-settings-feedback';
import {
  focusSettingsOrigin,
  NativeSettingsDetail,
  NativeSettingsHeading,
} from './native-settings-heading';
import { NativeSettingsSelect } from './native-settings-select';

export type NativeProviderSettingsActivity = {
  busy: boolean;
  writing: boolean;
  pending: boolean;
  storeId?: string;
};

type Protocol = NonNullable<NativeProviderOperation['protocol']>;
function editableProtocol(provider: NativeProvider) {
  return provider !== 'openai' && provider !== 'codex';
}
type PanelMode = 'add' | 'edit' | 'remove';

export function NativeProviderSettings({
  bridge,
  retentionKey = bridge,
  generation,
  selection,
  submissions,
  onSaved,
  onRecovered,
  panelHost,
  toastHost,
  onError,
  editorControl,
  onRequestEditorClose,
  refreshControl,
  models,
  revision = 0,
  onActivityChange,
  acquireWrite,
}: {
  bridge: NativeSettingsRequestPort;
  /** Retains only non-secret correlation across presentation instances. */
  retentionKey?: object;
  generation: number;
  selection?: NativeSettingsSelection;
  submissions: readonly NativeProviderSubmission[];
  onSaved?: (commit: NativeSettingsCommit) => void | Promise<void>;
  onRecovered?: () => void;
  panelHost: HTMLElement | null;
  toastHost?: HTMLElement | null;
  onError?: (message: string) => void;
  editorControl?: RefObject<NativeSettingsEditorControl | null>;
  onRequestEditorClose?: () => void;
  refreshControl?: RefObject<(() => Promise<boolean>) | null>;
  models?: NativeModelSettingsState;
  revision?: number;
  onActivityChange?: (activity: NativeProviderSettingsActivity) => void;
  acquireWrite?: () => (() => void) | undefined;
}) {
  const settingsCopy = useTranslation('settings');

  const fieldId = useId();
  const [facts, setFacts] = useState<NativeProviderSettingsFacts>();
  const presetOptions = providerPresetOptions(facts?.providers ?? []);
  const [imported, setImported] = useState<ImportedConnection>();
  const [providerId, setProviderId] = useState<NativeProvider>();
  const [compatiblePreset, setCompatiblePreset] = useState<CompatibleProviderPreset>();
  const [panelMode, setPanelMode] = useState<PanelMode>();
  const confirmingRemoval = useRef(false);
  const [name, setName] = useState('');
  const [draftBasis, setDraftBasis] = useState<{
    storeId: string;
    observationId: number;
    fingerprint: string;
  }>();
  const editorVersion = useRef(0);
  const panelCurrent = useRef(providerId);
  panelCurrent.current = providerId;
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [protocol, setProtocol] = useState<Protocol>('chat-completions');
  const [baseURL, setBaseURL] = useState(''),
    [modelNames, setModelNames] = useState(''),
    [secret, setSecret] = useState('');
  const [credential, setCredential] = useState<NativeProviderOperation['credential']>('replace');
  const initialForm = useRef<
    | {
        name: string;
        protocol: Protocol;
        baseURL: string;
        modelNames: string;
        credential: NativeProviderOperation['credential'];
      }
    | undefined
  >(undefined);
  const [directoryState, setDirectory] = useState<ProviderDirectoryState>({});
  const directory = directoryState.error
    ? { ...directoryState, error: directoryError(directoryState.error) }
    : directoryState;
  const draft = useProviderModelDraft();
  const pendingModel = useModelAddBatch(true);
  const edits = useConnectionDraft();
  const creating = panelMode === 'add';
  const needsModel = !!compatiblePreset?.manualModel || draft.edited;
  const directoryRead = useRef<string | undefined>(undefined);
  const [fieldError, setFieldError] = useState<{
    field: 'name' | 'url' | 'key' | 'models';
    message: Parameters<typeof settingsCopy>[0];
  }>();
  type Failure =
    | ''
    | {
        key: Parameters<typeof settingsCopy>[0];
        action?: Parameters<typeof settingsCopy>[0];
        blocked?: string;
        models?: boolean;
      };
  const [error, setErrorState] = useState<Failure>(''),
    [reading, setReading] = useState(false),
    [writingOperation, setWritingOperation] = useState<'save' | 'remove' | 'lookup'>();
  const writing = writingOperation !== undefined;
  const [dismissedError, setDismissedError] = useState<Failure>();
  useEffect(() => {
    if (!error) setDismissedError(undefined);
  }, [error]);
  const [local, setLocal] = useState<NativeProviderSubmission[]>([]);
  const [lookupCompletion, setLookupCompletion] = useState(0);
  const identity = `${generation}/${selection?.storeId}/${selection?.session.id}/${selection?.viewSelection}`;
  const feedback = useNativeSettingsFeedback(identity, onError);
  function describeError(failure: Failure) {
    if (!failure) return '';
    return (
      (failure.blocked && removalBlockedMessage(failure.blocked, failure.models)) ||
      settingsCopy(failure.key, failure.action ? { 0: settingsCopy(failure.action) } : undefined)
    );
  }
  function setError(message: Failure) {
    setErrorState(message);
    if (message) feedback.report('operation', describeError(message));
  }
  const awaitingOriginal = useRef<SentProviderChange | undefined>(
    sentProviderChanges.get(retentionKey)?.get(identity),
  );
  const [awaitingOriginalRecord, setAwaitingOriginalRecord] = useState(!!awaitingOriginal.current);
  const mounted = useRef(true);
  const current = useRef(identity);
  current.current = identity;
  const sequence = useRef(0),
    flight = useRef(false);
  const readFlight = useRef<{ request: number; promise: Promise<boolean> } | undefined>(undefined);
  const recovery = useRef({
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    attempt: 0,
    needsRead: false,
    notify: false,
    cause: '',
    running: false,
    pendingSaved: undefined as NativeProviderSubmission | undefined,
  });
  const notified = useRef(new Map<string, Promise<void>>());
  const pendingWatchers = useRef(new Map<string, NativeProviderSubmission>());
  const handledTerminals = useRef(new Set<string>());
  const recoveryAction = useRef<() => Promise<void>>(async () => {});
  const recoveryContext = useRef<{ originals: NativeProviderSubmission[]; storeId?: string }>({
    originals: [],
  });
  const recoveredCallback = useRef(onRecovered);
  recoveredCallback.current = onRecovered;

  const nameField = useRef<HTMLInputElement>(null),
    presetField = useRef<HTMLButtonElement>(null),
    addButton = useRef<HTMLButtonElement>(null),
    urlField = useRef<HTMLInputElement>(null),
    keyField = useRef<HTMLInputElement>(null),
    modelsField = useRef<HTMLTextAreaElement>(null),
    directoryButton = useRef<HTMLButtonElement>(null),
    directoryList = useRef<HTMLUListElement>(null);
  const directoryVisible = !!directory.names;
  useLayoutEffect(() => {
    if (directoryVisible && directoryButton.current === document.activeElement)
      directoryList.current?.scrollIntoView?.({ block: 'nearest' });
  }, [directoryVisible]);
  const origin = useRef<HTMLButtonElement | null>(null);
  const detailAction = useRef<ConnectionAction | undefined>(undefined);
  const restoreFocus = useRef(false);
  const all = new Map(submissions.map((submission) => [submission.commandId, submission]));
  for (const submission of local) {
    const observed = all.get(submission.commandId);
    if (
      observed &&
      ['applied', 'failed'].includes(observed.phase) &&
      submission.phase === 'unknown'
    )
      continue;
    all.set(submission.commandId, submission);
  }
  const originals = [...all.values()];
  recoveryContext.current = {
    originals,
    storeId: facts?.storeId ?? selection?.storeId ?? models?.facts?.storeId,
  };
  const recoveryKey = JSON.stringify(
    originals.map((entry) => [entry.commandId, entry.storeId, entry.phase]),
  );
  const pending =
    awaitingOriginalRecord ||
    (facts &&
      originals.some(
        (submission) =>
          submission.storeId === facts.storeId &&
          ['submitting', 'unknown'].includes(submission.phase),
      ));
  const provider = facts?.providers.find((entry) => entry.id === providerId);
  const requiresCredential = compatiblePreset
    ? !compatiblePreset.optionalCredential
    : provider?.requiresCredential;
  const selectedModels = new Set(modelIds(modelNames));
  const connection = provider?.connections.find((entry) => entry.id === connectionId);
  const showCredentialChoice = !!connection?.hasCredential || !requiresCredential;
  const draftStale =
    !!draftBasis &&
    (!facts ||
      !provider ||
      draftBasis.storeId !== facts.storeId ||
      (connectionId !== null && draftBasis.observationId !== facts.observationId) ||
      draftBasis.fingerprint !== connectionFingerprint(provider, connection));
  const writable =
    facts?.canWrite &&
    provider?.id !== 'codex' &&
    (panelMode === 'add' || !!connection) &&
    (!connection || connection.canWrite) &&
    !pending &&
    !draftStale &&
    !reading &&
    !writing &&
    !models?.reading &&
    !models?.writing &&
    !models?.pending;
  const previousRevision = useRef(revision);
  const activityStoreId = facts?.storeId ?? awaitingOriginal.current?.storeId;
  useEffect(() => {
    onActivityChange?.({
      busy: reading || writing,
      writing,
      pending: !!pending,
      storeId: activityStoreId,
    });
  }, [reading, writing, pending, activityStoreId, onActivityChange]);
  const savedNames = new Set(creating ? draft.names : connection?.modelNames);
  const editedIds = new Map<string, { value: string; error: string }>();
  for (const patch of edits.changes) {
    if (patch.newName === undefined) continue;
    const value = patch.newName;
    const error = modelIdError(
      value,
      savedNames.has(value) ||
        edits.changes.some((other) => other !== patch && other.newName === value),
    );
    editedIds.set(patch.modelId, { value, error });
  }
  const invalidIds = creating
    ? draft.invalidIds
    : [...editedIds.values()].some((entry) => entry.error);
  const additions = [...selectedModels].filter((model) => !savedNames.has(model)).length;
  const inline = panelMode === 'edit' && !!models && !!connection;
  const addingModels = inline && edits.adding;
  const panelTitle =
    panelMode === 'edit' ? settingsCopy('editProvider') : settingsCopy('addProvider');
  const editingLabel =
    provider && connection
      ? connectionLabel(provider, connection)
      : provider
        ? compatiblePreset
          ? providerDisplayLabel(compatiblePreset.label)
          : presetLabel(provider)
        : settingsCopy('choosePreset');
  function remember(submission: NativeProviderSubmission) {
    settleSent(submission);
    if (
      current.current === identity &&
      submission.storeId === recoveryContext.current.storeId &&
      ['applied', 'failed'].includes(submission.phase)
    )
      handledTerminals.current.add(JSON.stringify([submission.storeId, submission.commandId]));
    setLocal((values) => [
      ...values.filter((entry) => entry.commandId !== submission.commandId),
      submission,
    ]);
  }
  function settleSent(submission: NativeProviderSubmission) {
    const retained = sentProviderChanges.get(retentionKey)?.get(identity);
    if (
      retained &&
      ['applied', 'failed'].includes(submission.phase) &&
      matchesProviderChange(retained, submission)
    )
      sentProviderChanges.get(retentionKey)?.delete(identity);
  }
  function cancelRecovery() {
    clearTimeout(recovery.current.timer);
    recovery.current.timer = undefined;
  }
  function persistentFailure(code: string) {
    return [
      'native_generation_changed',
      'native_selection_changed',
      'store_identity_mismatch',
      'store_mismatch',
      'configuration_scope_mismatch',
      'host_mutation_scope_mismatch',
      'capability_unavailable',
      'required_capability_missing',
      'permission_denied',
      'authorization_denied',
      'connection_not_admitted',
      'connection_identity_mismatch',
      'connection_superseded',
      'configuration_storage_unavailable',
      'configuration_intent_missing',
    ].includes(code);
  }
  function pendingOriginal() {
    const context = recoveryContext.current;
    return context.originals.find(
      (entry) =>
        entry.storeId === context.storeId && ['submitting', 'unknown'].includes(entry.phase),
    );
  }
  function scheduleRecovery() {
    const state = recovery.current;
    if (
      !mounted.current ||
      current.current !== identity ||
      state.running ||
      flight.current ||
      readFlight.current
    )
      return;
    if (!awaitingOriginal.current && !pendingOriginal() && !state.needsRead) {
      cancelRecovery();
      state.attempt = 0;
      return;
    }
    if (state.timer !== undefined || persistentFailure(state.cause)) return;
    const original = identity;
    const delays = [250, 1000, 3000, 10000];
    state.timer = setTimeout(
      () => {
        state.timer = undefined;
        if (
          !mounted.current ||
          current.current !== original ||
          flight.current ||
          readFlight.current
        )
          return;
        state.running = true;
        state.attempt++;
        void recoveryAction.current().finally(() => {
          state.running = false;
          scheduleRecovery();
        });
      },
      delays[Math.min(state.attempt, delays.length - 1)],
    );
  }
  function requireRecovery(cause = '', notify = true) {
    recovery.current.needsRead = true;
    recovery.current.notify ||= notify;
    recovery.current.cause = cause;
  }
  function notifyApplied(submission: NativeProviderSubmission) {
    const key = JSON.stringify([submission.storeId, submission.commandId]);
    if (submission.phase !== 'applied') return;
    const existing = notified.current.get(key);
    if (existing) return existing;
    if (submission.operation.kind === 'remove')
      feedback.report(key, displayText('activity', 'providerDeleted'));
    else if (submission.operation.removeModelNames?.length)
      feedback.report(key, displayText('activity', 'modelRemoved'));
    const synced = Promise.resolve(
      onSaved?.({ generation, storeId: submission.storeId, commandIds: [submission.commandId] }),
    );
    notified.current.set(key, synced);
    // A failing UI refresh never reverses a confirmed provider mutation.
    void synced.catch(() => {});
    return synced;
  }
  function invalidateDirectory() {
    const readId = directoryRead.current;
    directoryRead.current = undefined;
    setDirectory({});
    if (readId)
      void bridge
        .request({ method: 'settings.providers.discover.cancel', generation, readId })
        .catch(() => {});
  }
  async function read(afterSave?: 'upsert' | 'remove', force = false) {
    if (!force && readFlight.current?.request === sequence.current)
      return readFlight.current.promise;
    cancelRecovery();
    invalidateDirectory();
    const editing = editorVersion.current;
    const original = identity,
      request = ++sequence.current;
    setReading(true);
    // A recovery observes new facts; it never rebinds the editor's original draft basis.
    setFacts((previous) => (previous ? { ...previous, canWrite: false } : undefined));
    if (!recovery.current.running && !awaitingOriginal.current) setError('');
    const promise = (async () => {
      await Promise.resolve();
      try {
        const response = await bridge.request({ method: 'settings.providers.read', generation });
        if (!mounted.current || current.current !== original || sequence.current !== request)
          return false;
        if (
          !response ||
          !('providers' in response) ||
          !('kind' in response) ||
          response.kind !== 'settings.providers'
        )
          throw Error('configuration_unavailable');
        if (selection && response.storeId !== selection.storeId)
          throw Error('store_identity_mismatch');
        setFacts(response);
        const valid = !response.errors.length;
        if (valid && !awaitingOriginal.current) {
          const state = recovery.current;
          state.needsRead = false;
          state.cause = '';
          state.attempt = 0;
          const applied = state.pendingSaved;
          state.pendingSaved = undefined;
          if (applied) notifyApplied(applied);
          else if (state.notify) recoveredCallback.current?.();
          state.notify = false;
          setError('');
          feedback.reset('read');
        } else if (!valid) {
          requireRecovery(response.errors[0] ?? 'configuration_unavailable');
          if (onError)
            feedback.report(
              'read',
              settingsCopy('providerSettingsUnavailableCheckConfigurationAnd'),
            );
        }
        return valid;
      } catch (cause) {
        if (mounted.current && current.current === original && sequence.current === request) {
          requireRecovery(safeError(cause));
          setFacts((previous) => (previous ? { ...previous, canWrite: false } : undefined));
          if (!afterSave || editing === editorVersion.current) {
            const failure: Failure = afterSave
              ? {
                  key: 'item0ButRefreshFailedCheckCurrent',
                  action: afterSave === 'remove' ? 'deleted' : 'saved',
                }
              : { key: 'cannotLoadProvidersReopenSettingsLater' };
            setErrorState(failure);
            if (onError || afterSave) feedback.report('read', describeError(failure));
          }
        }
        return false;
      } finally {
        if (readFlight.current?.request === request) readFlight.current = undefined;
        if (mounted.current && current.current === original && sequence.current === request) {
          setReading(false);
          scheduleRecovery();
        }
      }
    })();
    readFlight.current = { request, promise };
    return promise;
  }
  const readCurrent = useRef(read);
  readCurrent.current = read;
  useLayoutEffect(() => {
    if (refreshControl) refreshControl.current = () => readCurrent.current(undefined, true);
    return () => {
      if (refreshControl) refreshControl.current = null;
    };
  }, [refreshControl]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The host selection seals the read identity.
  useEffect(() => {
    mounted.current = true;
    cancelRecovery();
    readFlight.current = undefined;
    recovery.current = {
      timer: undefined,
      attempt: 0,
      needsRead: false,
      notify: false,
      cause: '',
      running: false,
      pendingSaved: undefined,
    };
    awaitingOriginal.current = sentProviderChanges.get(retentionKey)?.get(identity);
    pendingWatchers.current.clear();
    handledTerminals.current.clear();
    setAwaitingOriginalRecord(!!awaitingOriginal.current);
    if (awaitingOriginal.current) requireRecovery('network_outcome_unknown');
    previousRevision.current = revision;
    sequence.current++;
    setFacts(undefined);
    setImported(undefined);
    draft.reset();
    pendingModel.reset();
    edits.reset();
    setProviderId(undefined);
    setCompatiblePreset(undefined);
    setPanelMode(undefined);
    setDraftBasis(undefined);
    setName('');
    setSecret('');
    setBaseURL('');
    setModelNames('');
    setError('');
    setWritingOperation(undefined);
    flight.current = false;
    void read();
    return () => {
      mounted.current = false;
      directoryRead.current = undefined;
      cancelRecovery();
      readFlight.current = undefined;
      sequence.current++;
      void bridge.request({ method: 'settings.providers.close', generation }).catch(() => {});
    };
  }, [identity, bridge, retentionKey]);
  // Only a confirmed model mutation invalidates the connection observation.
  // Preserve the editor's original basis; read() never reauthorizes its draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the explicit sibling invalidation signal.
  useEffect(() => {
    if (previousRevision.current === revision) return;
    previousRevision.current = revision;
    void read();
  }, [revision]);
  // A lookup owned by a closed view can settle through Main's watcher after reopening.
  // Reconcile only an exact original observed pending in this view; never replay it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Watcher identity/phase and flight completion drive reconciliation, not refreshed facts or callbacks.
  useEffect(() => {
    const storeId = recoveryContext.current.storeId;
    if (!mounted.current || current.current !== identity || !storeId) return;
    const visible = new Set<string>();
    let settled = false;
    for (const entry of originals) {
      if (entry.storeId !== storeId) continue;
      const key = JSON.stringify([entry.storeId, entry.commandId]);
      visible.add(key);
      if (['submitting', 'unknown'].includes(entry.phase)) {
        pendingWatchers.current.set(key, entry);
        continue;
      }
      const pending = pendingWatchers.current.get(key);
      if (
        !pending ||
        !['applied', 'failed'].includes(entry.phase) ||
        !matchesProviderChange(pending, entry)
      )
        continue;
      // The active request owns its reply. If that reply is lost, reconsider the
      // watcher after its flight ends; a handled reply must not trigger a second GET.
      if (flight.current) continue;
      pendingWatchers.current.delete(key);
      if (handledTerminals.current.has(key)) continue;
      handledTerminals.current.add(key);
      settleSent(entry);
      if (awaitingOriginal.current && matchesProviderChange(awaitingOriginal.current, entry)) {
        awaitingOriginal.current = undefined;
        setAwaitingOriginalRecord(false);
      }
      if (entry.phase === 'applied') {
        notifyApplied(entry);
        recovery.current.pendingSaved = entry;
      } else
        feedback.report(
          `terminal/${entry.commandId}`,
          displayText('settings', 'providerChangeFailedCheckCurrentSettings'),
        );
      requireRecovery();
      settled = true;
    }
    for (const key of pendingWatchers.current.keys())
      if (!visible.has(key)) pendingWatchers.current.delete(key);
    if (settled) {
      setFacts((previous) => (previous ? { ...previous, canWrite: false } : undefined));
      // Do not borrow a GET that began before this terminal receipt.
      void read(undefined, true);
    }
  }, [
    identity,
    recoveryKey,
    writing,
    lookupCompletion,
    facts?.storeId,
    selection?.storeId,
    models?.facts?.storeId,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A single timer reads the latest current-scope originals, never frozen watcher props.
  useEffect(() => {
    scheduleRecovery();
  }, [identity, recoveryKey, reading, writing, facts?.observationId]);
  function choose(
    entry: Provider,
    existing?: Connection,
    mode: PanelMode = 'add',
    button?: HTMLButtonElement,
    preset?: CompatibleProviderPreset,
    action?: ConnectionAction,
  ) {
    detailAction.current = action;
    draft.reset();
    pendingModel.reset();
    edits.reset();
    invalidateDirectory();
    editorVersion.current++;
    if (button) origin.current = button;
    setPanelMode(mode);
    setProviderId(entry.id);
    setCompatiblePreset(preset);
    setConnectionId(existing?.id ?? null);
    setDraftBasis(
      facts
        ? {
            storeId: facts.storeId,
            observationId: facts.observationId,
            fingerprint: connectionFingerprint(entry, existing),
          }
        : undefined,
    );
    initialForm.current = {
      name: existing ? connectionLabel(entry, existing) : (preset?.label ?? presetLabel(entry)),
      protocol: existing
        ? (existing.protocol ?? 'chat-completions')
        : entry.id === 'openai'
          ? 'responses'
          : (preset?.protocol ?? 'chat-completions'),
      baseURL: existing?.baseURL ?? preset?.baseURL ?? entry.defaultBaseURL,
      modelNames: existing?.modelNames.join('\n') ?? '',
      credential: existing?.hasCredential
        ? 'keep'
        : (preset ? !preset.optionalCredential : entry.requiresCredential)
          ? 'replace'
          : 'none',
    };
    setName(initialForm.current.name);
    setProtocol(initialForm.current.protocol);
    setBaseURL(initialForm.current.baseURL);
    setModelNames(initialForm.current.modelNames);
    setSecret('');
    setCredential(initialForm.current.credential);
    setFieldError(undefined);
    setError('');
  }
  function add(button: HTMLButtonElement, selected?: Provider, variant?: CompatibleProviderPreset) {
    if (panelMode === 'add') return;
    const preset = selected ?? facts?.providers.find((entry) => entry.id !== 'codex');
    if (preset) choose(preset, undefined, 'add', button, variant);
  }
  async function remove(entry: Provider, item: Connection, button: HTMLButtonElement) {
    if (
      !facts?.canWrite ||
      !item.canWrite ||
      confirmingRemoval.current ||
      pending ||
      reading ||
      writing ||
      flight.current ||
      models?.reading ||
      models?.writing ||
      models?.pending
    )
      return;
    feedback.reset('operation');
    choose(entry, item, 'remove', button);
    const editing = editorVersion.current;
    const original = sequence.current;
    const isCurrent = () =>
      mounted.current && current.current === identity && editorVersion.current === editing;
    confirmingRemoval.current = true;
    try {
      const answer = await bridge.request({
        method: 'settings.providers.remove.confirm',
        generation,
        observationId: facts.observationId,
        provider: entry.id,
        connectionId: item.id,
      });
      if (!isCurrent()) return;
      if (!answer || !('kind' in answer) || answer.kind !== 'settings.providers.remove.confirmed') {
        close();
        return;
      }
      if (sequence.current !== original) throw Error('configuration_observation_changed');
    } catch (cause) {
      if (isCurrent()) {
        close();
        setError({ blocked: safeError(cause), key: 'cannotOpenDeletionConfirmationRetry' });
      }
      return;
    } finally {
      confirmingRemoval.current = false;
    }
    await submit({
      kind: 'remove',
      provider: entry.id,
      connectionId: item.id,
      baseURL: item.baseURL,
      protocol: item.protocol ?? 'chat-completions',
      modelNames: [],
      credential: 'none',
    });
  }
  function close() {
    draft.reset();
    pendingModel.reset();
    edits.reset();
    invalidateDirectory();
    restoreFocus.current = true;
    editorVersion.current++;
    // Closing clean, always-visible fields must never cancel a peer model save's read.
    if (!inline) {
      if (readFlight.current) {
        readFlight.current = undefined;
        requireRecovery();
      }
      sequence.current++;
      setReading(false);
      void bridge.request({ method: 'settings.providers.close', generation }).catch(() => {});
    }
    setProviderId(undefined);
    setCompatiblePreset(undefined);
    setPanelMode(undefined);
    setDraftBasis(undefined);
    setName('');
    setSecret('');
    setBaseURL('');
    setModelNames('');
    setFieldError(undefined);
  }
  function requestEditorClose() {
    if (onRequestEditorClose) onRequestEditorClose();
    else close();
  }
  const dirty = useRef(false);
  const initial = initialForm.current;
  dirty.current =
    (panelMode === 'add' || panelMode === 'edit') &&
    !!initial &&
    (draft.rows.length > 0 ||
      draft.pendingDirty ||
      edits.dirty ||
      (addingModels && pendingModel.rows.some((row) => row.value.name.trim())) ||
      name !== initial.name ||
      protocol !== initial.protocol ||
      baseURL !== initial.baseURL ||
      modelNames !== initial.modelNames ||
      credential !== initial.credential ||
      secret !== '');
  function resetConnection() {
    if (!inline || !provider || !connection) return;
    choose(provider, connection, 'edit', undefined, undefined, 'edit');
    nameField.current?.focus({ preventScroll: true });
  }
  // A clean form follows the latest verified snapshot. Unsaved fields, including
  // credentials, stay bound to the exact observation on which the user edited them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only a new clean observation may replace the form, not arbitrary rerenders.
  useLayoutEffect(() => {
    if (
      inline &&
      draftStale &&
      !dirty.current &&
      !addingModels &&
      !writing &&
      !reading &&
      provider &&
      connection &&
      facts?.canWrite
    )
      choose(provider, connection, 'edit', undefined, undefined, 'edit');
  }, [inline, draftStale, addingModels, writing, reading, provider, connection, facts?.canWrite]);
  const closeCurrent = useRef(close);
  closeCurrent.current = close;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Switching between instances of one preset must reset field focus.
  useLayoutEffect(() => {
    const control = { close: () => closeCurrent.current(), hasUnsavedChanges: () => dirty.current };
    if (editorControl && !inline && (panelMode === 'add' || panelMode === 'edit'))
      editorControl.current = control;
    if (!panelMode && restoreFocus.current) {
      restoreFocus.current = false;
      if (!detailAction.current)
        focusSettingsOrigin(origin.current?.isConnected ? origin.current : addButton.current);
    }
    if (panelMode && panelHost) {
      if (panelMode === 'add') presetField.current?.focus();
      else if (
        panelMode === 'edit' &&
        (!inline || origin.current?.classList.contains('provider-more'))
      )
        nameField.current?.focus({ preventScroll: true });
    }
    return () => {
      if (editorControl?.current === control) editorControl.current = null;
    };
  }, [providerId, compatiblePreset, connectionId, panelMode, panelHost, editorControl, inline]);
  function validConnectionDraft() {
    if (!validEndpoint(baseURL.trim())) {
      setFieldError({ field: 'url', message: 'enterAValidHTTPOrHTTPS' });
      urlField.current?.focus();
      return false;
    }
    if (
      (credential === 'replace' && !secret.trim()) ||
      (requiresCredential && credential === 'none') ||
      (credential === 'keep' && !connection?.hasCredential)
    ) {
      setFieldError({ field: 'key', message: 'enterAnAPIKey' });
      keyField.current?.focus();
      return false;
    }
    return true;
  }
  async function discover() {
    if (!facts || !provider || !writable || directoryRead.current || flight.current) return;
    if (!validConnectionDraft()) return;
    const populate = creating && !draft.adding;
    if (populate) draft.setMessage('');
    const readId = crypto.randomUUID();
    const original = identity;
    const currentRead = () =>
      mounted.current && current.current === original && directoryRead.current === readId;
    directoryRead.current = readId;
    setFieldError(undefined);
    setDirectory((previous) => ({ names: previous.names, loading: true }));
    try {
      const response = await bridge.request({
        method: 'settings.providers.discover',
        generation,
        observationId: facts.observationId,
        readId,
        operation: {
          provider: provider.id,
          connectionId,
          baseURL: baseURL.trim(),
          credential,
        },
        ...(credential === 'replace' ? { secret } : {}),
      });
      if (!currentRead()) return;
      if (
        !response ||
        !('modelNames' in response) ||
        response.kind !== 'settings.providers.directory'
      )
        throw Error('provider_discovery_invalid');
      if (!response.modelNames.length) throw Error('provider_discovery_empty');
      if (populate) {
        draft.include(response.modelNames);
        setDirectory({});
      } else setDirectory({ names: response.modelNames });
    } catch (cause) {
      if (currentRead()) {
        const message = safeError(cause);
        setDirectory((previous) => ({ names: previous.names, error: message }));
      }
    } finally {
      if (currentRead()) directoryRead.current = undefined;
    }
  }
  function beginAddModel(initialError = '') {
    invalidateDirectory();
    setModelNames('');
    setFieldError(undefined);
    draft.setMessage('');
    draft.beginAdding(initialError);
  }
  function cancelAddModel() {
    invalidateDirectory();
    setModelNames('');
    setFieldError(undefined);
    draft.setMessage('');
    draft.cancelAdding();
  }
  function validNames() {
    if (
      [...selectedModels].some(
        (value) => value.length > 256 || /\r/.test(value) || value.includes(String.fromCharCode(0)),
      )
    ) {
      setFieldError({ field: 'models', message: 'useOneModelIDPerLine' });
      modelsField.current?.focus();
      return false;
    }
    return true;
  }
  async function save() {
    if (invalidIds || (creating && draft.adding)) return;
    if (inline && !dirty.current) return;
    if (!facts || !provider || !writable || directoryRead.current || flight.current) return;
    let pendingRows: ReturnType<typeof pendingModel.validate>['settings'];
    if (addingModels) {
      const result = pendingModel.validate(
        new Set([...savedNames, ...Array.from(editedIds.values(), (entry) => entry.value)]),
        true,
      );
      if (!result.settings) {
        const selector =
          result.invalidKey === undefined
            ? '.provider-model-add-row input[data-model-name]'
            : `.provider-model-add-row[data-added-key="${result.invalidKey}"] input[data-model-name]`;
        (panelHost ?? document).querySelector<HTMLInputElement>(selector)?.focus();
        return;
      }
      pendingRows = result.settings;
    }
    if (!name.trim()) {
      setFieldError({ field: 'name', message: 'enterAProviderName' });
      nameField.current?.focus();
      return;
    }
    if (!validConnectionDraft()) return;
    if (creating && !draft.rows.length && needsModel) {
      setFieldError(undefined);
      beginAddModel(settingsCopy('enterAtLeastOneModelID'));
      return;
    }
    if (!creating && directory.names && !selectedModels.size) {
      setFieldError({ field: 'models', message: 'enterAtLeastOneModelID' });
      modelsField.current?.focus();
      return;
    }
    if (!validNames()) return;
    const initialSettings = pendingRows?.filter(
      (row) => !!row.alias || row.enabled || row.contextWindowTokens !== undefined,
    );
    const operation: NativeProviderOperation = {
      kind: 'upsert',
      name: name.trim(),
      provider: provider.id,
      connectionId,
      baseURL: baseURL.trim(),
      protocol,
      modelNames: creating
        ? draft.names
        : inline
          ? [
              ...(pendingRows?.map((row) => row.name) ?? []),
              ...(!pendingRows?.length && !edits.removed.length ? [...selectedModels] : []),
            ]
          : [...selectedModels],
      ...(inline ? edits.patch : {}),
      ...(creating
        ? draft.settings
        : initialSettings?.length
          ? { initialModelSettings: initialSettings }
          : {}),
      credential,
    };
    await submit(operation, credential === 'replace' ? secret : undefined);
  }
  function removeModel(_entry: Provider, item: Connection, modelName: string) {
    if (!inline || !writable || item.id !== connectionId) return;
    const model = models?.facts?.models.find(
      (row) => item.modelIds?.includes(row.id) && (row.model ?? row.id) === modelName,
    );
    if (model) edits.remove(modelName, model.id);
  }
  async function updateCatalog(entry: Provider, item: Connection, signal: AbortSignal) {
    if (
      !facts ||
      (panelMode && (!inline || dirty.current || addingModels || connectionId !== item.id)) ||
      pending ||
      reading ||
      writing ||
      flight.current ||
      directoryRead.current ||
      models?.reading ||
      models?.writing ||
      models?.pending
    )
      return;
    if (entry.id === 'codex') {
      if ((await read()) && !signal.aborted) await models?.refresh();
      return;
    }
    if (!facts.canWrite || !item.canWrite) return;
    const readId = crypto.randomUUID();
    const original = identity;
    const version = editorVersion.current;
    const sequenceAtStart = sequence.current;
    const currentRead = () =>
      !signal.aborted &&
      mounted.current &&
      current.current === original &&
      directoryRead.current === readId &&
      editorVersion.current === version &&
      sequence.current === sequenceAtStart;
    const cancel = () => {
      if (directoryRead.current === readId) invalidateDirectory();
    };
    const target = {
      provider: entry.id,
      connectionId: item.id,
      baseURL: item.baseURL,
      credential: item.hasCredential ? ('keep' as const) : ('none' as const),
    };
    directoryRead.current = readId;
    signal.addEventListener('abort', cancel, { once: true });
    let names: string[];
    try {
      const response = await bridge.request({
        method: 'settings.providers.discover',
        generation,
        observationId: facts.observationId,
        readId,
        operation: target,
      });
      if (!currentRead()) return;
      if (
        !response ||
        !('modelNames' in response) ||
        response.kind !== 'settings.providers.directory'
      )
        throw Error('provider_discovery_invalid');
      if (!response.modelNames.length) throw Error('provider_discovery_empty');
      const known = new Set(item.modelNames);
      names = [...new Set(response.modelNames)].filter((name) => !known.has(name));
    } catch (cause) {
      if (currentRead()) {
        return { error: directoryError(safeError(cause)) };
      }
      return;
    } finally {
      signal.removeEventListener('abort', cancel);
      if (directoryRead.current === readId) directoryRead.current = undefined;
    }
    if (!names.length) return settingsCopy('upToDate');
    pendingModel.importNames(names);
    edits.setAdding(true);
    return settingsCopy('add0Models', { 0: String(names.length) });
  }
  async function submit(
    operation: NativeProviderOperation,
    key?: string,
  ): Promise<boolean | undefined> {
    if (!facts || flight.current || models?.reading || models?.writing || models?.pending) return;
    const release = acquireWrite?.();
    if (acquireWrite && !release) return;
    const original = identity,
      request = ++sequence.current,
      editing = editorVersion.current;
    feedback.reset('operation');
    const removesModels = !!operation.removeModelNames?.length;
    const removes = operation.kind === 'remove' || removesModels;
    const changesIdentity =
      removesModels || !!operation.modelChanges?.some((row) => row.newName !== undefined);
    const action = removes ? 'delete' : 'save';
    const sent: SentProviderChange = {
      storeId: facts.storeId,
      observationId: facts.observationId,
      operation: structuredClone(operation),
    };
    let retained = sentProviderChanges.get(retentionKey);
    if (!retained) {
      retained = new Map();
      sentProviderChanges.set(retentionKey, retained);
    }
    retained.set(original, sent);
    setSecret('');
    setFieldError(undefined);
    setError('');
    setWritingOperation(operation.kind === 'remove' ? 'remove' : 'save');
    flight.current = true;
    try {
      const response = await bridge.request({
        method: 'settings.providers.save',
        generation,
        observationId: facts.observationId,
        operation,
        ...(key === undefined ? {} : { secret: key }),
      });
      if (
        !response ||
        !('phase' in response) ||
        !('kind' in response) ||
        response.kind !== 'settings.providers.submission'
      )
        throw Error('configuration_unavailable');
      settleSent(response);
      if (!mounted.current) return;
      remember(response);
      const synced =
        current.current === original && response.phase === 'applied'
          ? notifyApplied(response)
          : undefined;
      if (
        current.current !== original ||
        sequence.current !== request ||
        editorVersion.current !== editing
      )
        return;
      if (response.phase === 'applied') {
        if (editorVersion.current !== editing || panelCurrent.current !== operation.provider)
          return;
        await refreshApplied(operation, editing, true, synced);
      } else if (response.phase === 'unknown') {
        setError({ key: 'item0UnconfirmedCheckTheOriginalResult', action });
      } else {
        requireRecovery(response.error ?? 'configuration_unavailable');
        setFacts((previous) => (previous ? { ...previous, canWrite: false } : undefined));
        setError({
          key: 'item0FailedCheckCurrentSettingsAnd',
          action,
          blocked: changesIdentity || operation.kind === 'remove' ? response.error : undefined,
          models: changesIdentity,
        });
      }
    } catch (cause) {
      const code = safeError(cause);
      const rejected = rejectedBeforeProviderDispatch(code);
      if (rejected && retained.get(original) === sent) retained.delete(original);
      if (mounted.current && current.current === original) {
        // IPC failure does not prove the Main intent was never created. Keep the
        // exact non-secret request locked until an authoritative original is found.
        if (!rejected) {
          awaitingOriginal.current = sent;
          setAwaitingOriginalRecord(true);
        }
        requireRecovery(code);
        if (editorVersion.current === editing)
          setError({
            key: rejected
              ? 'item0FailedCheckCurrentSettingsAnd'
              : 'item0UnconfirmedCheckTheOriginalResult',
            action,
            blocked:
              rejected && (changesIdentity || operation.kind === 'remove') ? code : undefined,
            models: changesIdentity,
          });
      }
    } finally {
      release?.();
      if (mounted.current && current.current === original) {
        flight.current = false;
        setWritingOperation(undefined);
        scheduleRecovery();
      }
    }
    return;
  }
  async function refreshApplied(
    operation: NativeProviderOperation,
    editing: number,
    closeEditor = true,
    synced?: Promise<void>,
  ) {
    const [readOK] = await Promise.all([read(operation.kind ?? 'upsert'), synced]);
    if (readOK && editorVersion.current === editing && closeEditor) {
      const navigatesToModels =
        models &&
        operation.kind !== 'remove' &&
        (operation.connectionId === null ||
          operation.modelNames.some((name) => !connection?.modelNames.includes(name)));
      close();
      if (navigatesToModels) {
        restoreFocus.current = false;
        setImported({
          revision: editing,
          provider: operation.provider,
          connectionId: operation.connectionId,
          previousIds: provider?.connections.map((entry) => entry.id) ?? [],
        });
      }
    }
  }
  async function lookup(submission: NativeProviderSubmission) {
    if (flight.current) return;
    feedback.reset('operation');
    const original = identity,
      editing = editorVersion.current;
    flight.current = true;
    setWritingOperation('lookup');
    try {
      const response = await bridge.request({
        method: 'settings.providers.lookup',
        generation,
        commandId: submission.commandId,
      });
      if (
        !response ||
        !('phase' in response) ||
        !('kind' in response) ||
        response.kind !== 'settings.providers.submission'
      )
        throw Error('configuration_unavailable');
      if (!mounted.current) return;
      remember(response);
      const synced =
        response.phase === 'applied' && current.current === original
          ? notifyApplied(response)
          : undefined;
      if (current.current === original && editing === editorVersion.current) {
        setError(
          response.phase === 'failed' ? { key: 'providerChangeFailedCheckSettingsAnd' } : '',
        );
        if (response.phase === 'failed') {
          requireRecovery(response.error ?? 'configuration_unavailable');
          setFacts((previous) => (previous ? { ...previous, canWrite: false } : undefined));
        }
        if (response.phase === 'applied')
          await refreshApplied(
            response.operation,
            editing,
            panelCurrent.current === response.operation.provider &&
              connectionId === response.operation.connectionId &&
              (panelMode === 'remove') === (response.operation.kind === 'remove'),
            synced,
          );
      }
    } catch {
      if (mounted.current && current.current === original && editing === editorVersion.current) {
        recovery.current.cause = 'network_outcome_unknown';
        setError({ key: 'resultUnavailableKeepTheOriginalOperation' });
      }
    } finally {
      if (mounted.current && current.current === original) {
        flight.current = false;
        setWritingOperation(undefined);
        scheduleRecovery();
      }
    }
  }
  recoveryAction.current = async () => {
    const original = identity;
    let submission = pendingOriginal();
    const sent = awaitingOriginal.current;
    if (sent) {
      try {
        let candidates = recoveryContext.current.originals.filter((entry) =>
          matchesProviderChange(sent, entry),
        );
        if (candidates.length !== 1) {
          const state = await bridge.request({ method: 'state', generation });
          if (!mounted.current || current.current !== original) return;
          if (!state || !('creationSubmissions' in state)) throw Error('configuration_unavailable');
          if (state.generation !== generation) throw Error('native_generation_changed');
          const store = state.selection?.storeId ?? state.directory?.storeId;
          if (!store) return;
          if (
            (store && store !== sent.storeId) ||
            (state.directory && state.directory.storeId !== sent.storeId)
          )
            throw Error('store_identity_mismatch');
          const entries = state.providerSettingsSubmissions ?? [];
          for (const entry of entries)
            if (entry.storeId === sent.storeId && ['submitting', 'unknown'].includes(entry.phase))
              remember(entry);
          candidates = entries.filter((entry) => matchesProviderChange(sent, entry));
        }
        if (candidates.length !== 1) return;
        submission = candidates[0]!;
        if (submission.phase === 'applied') notifyApplied(submission);
        awaitingOriginal.current = undefined;
        setAwaitingOriginalRecord(false);
        remember(submission);
        if (['applied', 'failed'].includes(submission.phase)) {
          if (submission.phase === 'applied') recovery.current.pendingSaved = submission;
          else
            feedback.report(
              `terminal/${submission.commandId}`,
              settingsCopy('providerChangeFailedCheckCurrentSettings'),
            );
          requireRecovery();
          await read();
          return;
        }
      } catch (cause) {
        if (mounted.current && current.current === original) {
          recovery.current.cause = safeError(cause);
          setError({ key: 'providerChangeUnconfirmedKeepTheOperation' });
        }
        return;
      }
    }
    if (submission) {
      flight.current = true;
      try {
        const response = await bridge.request({
          method: 'settings.providers.lookup',
          generation,
          commandId: submission.commandId,
        });
        if (!mounted.current || current.current !== original) return;
        if (
          !response ||
          !('kind' in response) ||
          response.kind !== 'settings.providers.submission' ||
          !('phase' in response) ||
          response.commandId !== submission.commandId ||
          response.storeId !== submission.storeId
        )
          throw Error('configuration_scope_mismatch');
        if (['applied', 'failed'].includes(response.phase)) {
          // Publish a confirmed mutation before clearing its pending lock. Peer
          // model observations must expire even if this directory GET then fails.
          if (response.phase === 'applied') notifyApplied(response);
          setFacts((previous) => (previous ? { ...previous, canWrite: false } : undefined));
          requireRecovery();
          if (response.phase === 'applied') recovery.current.pendingSaved = response;
          else
            feedback.report(
              `terminal/${response.commandId}`,
              settingsCopy('providerChangeFailedCheckCurrentSettings'),
            );
        }
        remember(response);
        recovery.current.cause = '';
        if (['applied', 'failed'].includes(response.phase)) await read();
      } catch (cause) {
        if (mounted.current && current.current === original) {
          recovery.current.cause = safeError(cause);
          setError({ key: 'providerChangeUnconfirmedKeepTheOperation' });
        }
      } finally {
        if (mounted.current && current.current === original) {
          flight.current = false;
          // Background lookups do not set writing. Revisit a watcher that arrived
          // during their flight even when the lookup's own reply was lost.
          setLookupCompletion((value) => value + 1);
        }
      }
    } else if (recovery.current.needsRead) await read();
  };
  const unresolvedSubmissions = originals.filter((submission) => submission.phase === 'unknown');
  const readFailure = error && error.key === 'cannotLoadProvidersReopenSettingsLater';
  const visibleError = !readFailure && error !== dismissedError ? describeError(error) : '';
  const configurationReadOnly = facts && !facts.canWrite && !pending && !reading;
  const toast =
    !feedback.handled && visibleError
      ? { id: 0, role: 'alert' as const, text: visibleError }
      : undefined;
  const notices = (
    <>
      {!onError && (readFailure || !!facts?.errors.length) && (
        <p className="provider-notice provider-notice-error" role="alert">
          {settingsCopy(
            readFailure
              ? 'cannotLoadProvidersReopenSettingsLater'
              : 'providerSettingsUnavailableCheckConfigurationAnd',
          )}
        </p>
      )}
      {!!unresolvedSubmissions.length && (
        <section aria-label={settingsCopy('pendingProviderChanges')}>
          {unresolvedSubmissions.map((submission) => (
            <div key={submission.commandId}>
              <span>
                {submission.operation.name ||
                  facts?.providers.find((entry) => entry.id === submission.operation.provider)
                    ?.label ||
                  submission.operation.provider}
                ：
                {submission.operation.kind === 'remove'
                  ? settingsCopy('delete')
                  : settingsCopy('save')}
                {settingsCopy('resultPending')}
              </span>
              {facts && submission.storeId !== facts.storeId && (
                <span>{settingsCopy('changeFromAPreviousDataSource')}</span>
              )}
              <Button
                type="button"
                disabled={reading || writing}
                onClick={() => void lookup(submission)}
              >
                {settingsCopy('viewResult')}
              </Button>
            </div>
          ))}
        </section>
      )}
      {panelMode && configurationReadOnly && !error && (
        <p role="status">{settingsCopy('readonlySettings')}</p>
      )}
    </>
  );
  const modelImport = (
    <NativeProviderImportPanel
      fieldId={fieldId}
      directory={directory}
      directoryButton={directoryButton}
      directoryList={directoryList}
      modelsField={modelsField}
      modelNames={modelNames}
      error={fieldError?.field === 'models' ? settingsCopy(fieldError.message) : undefined}
      addingModels={addingModels || creating}
      manualModel={compatiblePreset?.manualModel}
      existing={creating ? draft.names : (connection?.modelNames ?? [])}
      writable={!!writable}
      writing={writing}
      discover={discover}
      selectedModels={selectedModels}
      onChange={(names) => {
        setModelNames(names);
        if (fieldError?.field === 'models') setFieldError(undefined);
      }}
    />
  );
  const actions = (
    <>
      {!inline && !creating && additions > 0 && (
        <span className="provider-additions">
          {settingsCopy('providerSettingsAdd')}
          {additions} {settingsCopy('modelsAvailableAfterSaving')}
        </span>
      )}
      <Button
        className="provider-button"
        type="button"
        disabled={inline && (writing || (!dirty.current && !addingModels))}
        onClick={inline ? resetConnection : requestEditorClose}
      >
        {settingsCopy('cancel')}
      </Button>
      <Button
        className="provider-button provider-save"
        type="submit"
        form={`${fieldId}-connection-form`}
        aria-label={settingsCopy('saveProviderSettings')}
        disabled={
          invalidIds ||
          !writable ||
          (inline && !dirty.current) ||
          directory.loading ||
          (creating && draft.adding)
        }
        aria-busy={writingOperation === 'save' || undefined}
      >
        <ButtonSpinner active={writingOperation === 'save'} />
        {inline ? settingsCopy('save') : settingsCopy('saveProviderSettings')}
      </Button>
    </>
  );
  const addRow = addingModels
    ? pendingModel.rows.map((row, index) => (
        <NativeProviderModelAddRow
          key={row.key}
          form={pendingModel}
          onRemoveLast={() => {
            pendingModel.reset();
            edits.setAdding(false);
            panelHost?.querySelector<HTMLButtonElement>('.connection-models-add')?.focus();
          }}
          rowKey={row.key}
          index={index}
          disabled={writing}
        />
      ))
    : undefined;
  const form =
    panelMode && panelMode !== 'remove' ? (
      <div
        className={`provider-settings provider-panel-content${inline ? ' provider-inline-editor' : ''}`}
        data-adding-models={addingModels || undefined}
      >
        {!provider ? (
          <p className="provider-notice" role="status">
            {settingsCopy('loadingProviderSettingsInBackground')}
          </p>
        ) : panelMode !== 'add' && !connection ? (
          <div className="provider-editor right-sidebar-editor">
            <div className="provider-editor-body right-sidebar-editor-body">
              <p className="provider-notice" role="status">
                {settingsCopy('providerNoLongerConfiguredReturnTo')}
              </p>
            </div>
            <footer className="provider-editor-footer right-sidebar-editor-footer">
              <Button className="provider-button" type="button" onClick={requestEditorClose}>
                {settingsCopy('backToList')}
              </Button>
            </footer>
          </div>
        ) : (
          <div className="provider-editor right-sidebar-editor">
            <div
              className={`provider-editor-body right-sidebar-editor-body${creating ? ' connection-models-page settings-models provider-create-body' : ''}`}
            >
              {!!models && !inline && notices}
              {draftStale && (
                <p className="provider-notice provider-notice-error" role="alert">
                  {settingsCopy('settingsReloadedDraftKeptReopenProvider')}
                </p>
              )}
              <form
                id={`${fieldId}-connection-form`}
                className={creating ? 'provider-create-fields' : 'provider-saved-fields'}
                aria-label={settingsCopy('item0Settings', { 0: String(editingLabel) })}
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  const scope =
                    event.currentTarget.closest<HTMLElement>('.native-settings-detail') ??
                    event.currentTarget.parentElement;
                  const invalid = scope?.querySelector<HTMLInputElement>(
                    '[data-model-window-input][aria-invalid="true"]',
                  );
                  if (invalid) {
                    invalid.focus();
                    return;
                  }
                  void save();
                }}
              >
                <section
                  className="provider-form-section provider-connection"
                  aria-label={settingsCopy('providerConnection')}
                >
                  <div className="provider-form-grid provider-basics">
                    {panelMode === 'add' && (
                      <label className="provider-field" htmlFor={`${fieldId}-field-1`}>
                        <span>{settingsCopy('providerPreset')}</span>
                        <NativeSettingsSelect
                          id={`${fieldId}-field-1`}
                          ref={presetField}
                          aria-label={settingsCopy('providerPreset')}
                          value={compatiblePreset?.id ?? provider.id}
                          disabled={writing}
                          onValueChange={(value) => {
                            const preset = compatibleProviderPresets.find(
                              (entry) => entry.id === value,
                            );
                            const family = facts?.providers.find(
                              (entry) =>
                                entry.id !== 'codex' &&
                                entry.id === (preset ? 'compatible' : value),
                            );
                            if (family) choose(family, undefined, 'add', undefined, preset);
                          }}
                          options={presetOptions}
                        />
                      </label>
                    )}
                    <label className="provider-field" htmlFor={`${fieldId}-field-2`}>
                      <span>{settingsCopy('providerName')}</span>
                      <Input
                        id={`${fieldId}-field-2`}
                        ref={nameField}
                        aria-label={settingsCopy('providerName')}
                        aria-describedby={
                          fieldError?.field === 'name' ? `${fieldId}-name-error` : undefined
                        }
                        maxLength={80}
                        value={name}
                        disabled={writing}
                        aria-invalid={fieldError?.field === 'name'}
                        onInput={(event) => {
                          setName(event.currentTarget.value);
                          setFieldError(undefined);
                        }}
                      />
                    </label>
                    {fieldError?.field === 'name' && (
                      <p className="provider-field-error" id={`${fieldId}-name-error`} role="alert">
                        {settingsCopy(fieldError.message)}
                      </p>
                    )}
                    {editableProtocol(provider.id) ? (
                      <label className="provider-field" htmlFor={`${fieldId}-field-3`}>
                        <span>{settingsCopy('apiProtocol')}</span>
                        <NativeSettingsSelect
                          id={`${fieldId}-field-3`}
                          aria-label={settingsCopy('apiProtocol')}
                          aria-describedby={`${fieldId}-protocol-help`}
                          value={protocol}
                          disabled={writing}
                          onValueChange={(value) => {
                            setProtocol(value as Protocol);
                          }}
                          options={[
                            { value: 'chat-completions', label: 'Chat Completions' },
                            { value: 'responses', label: 'Responses' },
                          ]}
                        />
                      </label>
                    ) : (
                      <div className="provider-field">
                        <span>{settingsCopy('apiProtocol')}</span>
                        <output
                          className="provider-fixed-protocol"
                          aria-label={settingsCopy('apiProtocol')}
                          title={settingsCopy('fixedProtocol')}
                        >
                          {protocol === 'responses' ? 'Responses' : 'Chat Completions'}
                          <ProviderIcon name="locked" />
                        </output>
                      </div>
                    )}
                  </div>
                  {editableProtocol(provider.id) && (
                    <p className="sr-only" id={`${fieldId}-protocol-help`}>
                      {settingsCopy('existingChatsMustKeepUsingTheir')}
                    </p>
                  )}
                  <label className="provider-field" htmlFor={`${fieldId}-field-4`}>
                    <span>{settingsCopy('serviceURL')}</span>
                    <Input
                      id={`${fieldId}-field-4`}
                      ref={urlField}
                      aria-label={settingsCopy('serviceURL')}
                      aria-describedby={
                        fieldError?.field === 'url' ? `${fieldId}-url-error` : `${fieldId}-url-help`
                      }
                      type="text"
                      spellCheck={false}
                      placeholder={compatiblePreset?.addressExample ?? 'https://api.example.com/v1'}
                      value={baseURL}
                      disabled={writing}
                      aria-invalid={fieldError?.field === 'url'}
                      onInput={(event) => {
                        invalidateDirectory();
                        setBaseURL(event.currentTarget.value);
                        setFieldError(undefined);
                      }}
                    />
                  </label>
                  {fieldError?.field === 'url' ? (
                    <p className="provider-field-error" id={`${fieldId}-url-error`} role="alert">
                      {settingsCopy(fieldError.message)}
                    </p>
                  ) : (
                    <p
                      className={inline ? 'sr-only' : 'provider-field-help'}
                      id={`${fieldId}-url-help`}
                    >
                      {settingsCopy('enterTheAPIBaseURLWithout')}
                    </p>
                  )}
                </section>
                <section
                  className="provider-form-section"
                  aria-labelledby={`${fieldId}-credential-heading`}
                >
                  <h4 id={`${fieldId}-credential-heading`}>
                    <ProviderIcon name="shield" />
                    {showCredentialChoice ? settingsCopy('accessCredentials') : 'API key'}
                  </h4>
                  {connection?.credentialReadiness === 'unavailable' && credential === 'keep' && (
                    <p className="provider-field-error" role="status">
                      {settingsCopy('savedCredentialUnavailableReconnect')}
                    </p>
                  )}
                  <div className="provider-form-grid provider-credentials">
                    {showCredentialChoice && (
                      <label className="provider-field" htmlFor={`${fieldId}-field-5`}>
                        <span>{settingsCopy('credentials')}</span>
                        <NativeSettingsSelect
                          id={`${fieldId}-field-5`}
                          aria-label={settingsCopy('credentialHandling')}
                          value={credential}
                          disabled={writing}
                          onValueChange={(value) => {
                            invalidateDirectory();
                            setCredential(value as NativeProviderOperation['credential']);
                            setSecret('');
                            setFieldError(undefined);
                          }}
                          options={[
                            ...(connection?.hasCredential
                              ? [{ value: 'keep', label: settingsCopy('keepSavedCredentials') }]
                              : []),
                            { value: 'replace', label: settingsCopy('saveNewAPIKey') },
                            ...(!requiresCredential
                              ? [{ value: 'none', label: settingsCopy('noCredentials') }]
                              : []),
                          ]}
                        />
                      </label>
                    )}
                    {credential === 'replace' && (
                      <label className="provider-field" htmlFor={`${fieldId}-field-6`}>
                        {(creating || inline || showCredentialChoice) && (
                          <span>{settingsCopy('apiKeyLabel')}</span>
                        )}
                        <Input
                          id={`${fieldId}-field-6`}
                          ref={keyField}
                          aria-label={settingsCopy('apiKeyLabel')}
                          aria-describedby={
                            fieldError?.field === 'key'
                              ? `${fieldId}-key-error`
                              : `${fieldId}-key-help`
                          }
                          autoComplete="off"
                          spellCheck={false}
                          type="password"
                          placeholder={settingsCopy('enterAPIKey')}
                          value={secret}
                          disabled={writing}
                          aria-invalid={fieldError?.field === 'key'}
                          onInput={(event) => {
                            invalidateDirectory();
                            setSecret(event.currentTarget.value);
                            setFieldError(undefined);
                          }}
                        />
                      </label>
                    )}
                  </div>
                  {fieldError?.field === 'key' ? (
                    <p className="provider-field-error" id={`${fieldId}-key-error`} role="alert">
                      {settingsCopy(fieldError.message)}
                    </p>
                  ) : (
                    <p
                      className={
                        inline &&
                        (credential === 'none' ||
                          (credential === 'keep' &&
                            baseURL.trim().replace(/\/$/, '') ===
                              connection?.baseURL.replace(/\/$/, '')))
                          ? 'sr-only'
                          : 'provider-field-help'
                      }
                      id={`${fieldId}-key-help`}
                    >
                      {credential === 'keep'
                        ? baseURL.trim().replace(/\/$/, '') !==
                          connection?.baseURL.replace(/\/$/, '')
                          ? settingsCopy('urlChangedSavingSendsExistingCredentials')
                          : settingsCopy('savedCredentialsWillBeReused')
                        : credential === 'none'
                          ? settingsCopy('noAPIKeySentWithThis')
                          : compatiblePreset
                            ? providerKeyHelp(compatiblePreset.id, compatiblePreset.keyHelp)
                            : settingsCopy('inputClearsOnSubmitTheKey')}
                    </p>
                  )}
                </section>
                {!creating && !inline && modelImport}
              </form>
              {creating && (
                <NativeProviderModelDraft
                  key={compatiblePreset?.id ?? provider.id}
                  draft={draft}
                  needsModel={needsModel}
                  label={editingLabel}
                  blocked={!writable}
                  loading={!!directory.loading}
                  writing={writing}
                  error={directory.error}
                  onQuery={discover}
                  onBegin={() => beginAddModel()}
                  onCancel={cancelAddModel}
                />
              )}
            </div>
            {!inline && (
              <footer className="provider-editor-footer right-sidebar-editor-footer">
                {actions}
              </footer>
            )}
          </div>
        )}
      </div>
    ) : null;
  const addProviderButton = (
    <Button
      ref={addButton}
      aria-expanded={panelMode === 'add'}
      aria-controls={panelMode === 'add' ? `${fieldId}-editor` : undefined}
      className="provider-button provider-save"
      type="button"
      disabled={!facts}
      onClick={(event) => add(event.currentTarget)}
    >
      <ProviderIcon name="plus" />
      {settingsCopy('addProvider')}
    </Button>
  );
  return (
    <section
      aria-label={
        models ? settingsCopy('providerAndModelSettings') : settingsCopy('providerSettings')
      }
      className={`provider-settings${models ? ' provider-model-settings' : ''}`}
      aria-busy={reading || models?.reading || undefined}
    >
      <NativeSettingsHeading
        title={models ? settingsCopy('providersModels') : settingsCopy('provider')}
        actions={
          !models && (
            <div className="provider-page-actions">
              <Button
                className="provider-button provider-refresh"
                type="button"
                aria-label={settingsCopy('refreshProviders')}
                disabled={reading || writing}
                onClick={() => {
                  feedback.reset('read');
                  void read();
                }}
              >
                <ProviderIcon name="refresh" />
                <span>{settingsCopy('refreshSettings')}</span>
              </Button>
              {addProviderButton}
            </div>
          )
        }
      />
      {!feedback.handled && (
        <NativeToast
          key={visibleError}
          container={toastHost ?? undefined}
          message={toast}
          onDismiss={() => setDismissedError(error)}
        />
      )}
      <div className="provider-workspace">
        <NativeProviderDirectory
          key={identity}
          addProviderButton={addProviderButton}
          facts={facts}
          models={models}
          imported={imported}
          notices={!models || inline || !panelMode || panelMode === 'remove' ? notices : undefined}
          editor={
            inline
              ? {
                  epoch: edits.epoch,
                  pendingCounts: {
                    total: pendingModel.rows.filter((row) => row.value.name.trim()).length,
                    enabled: pendingModel.rows.filter(
                      (row) => row.value.name.trim() && row.value.enabled,
                    ).length,
                  },
                  disabled: !writable,
                  removed: edits.removed,
                  idField: (id, original) => ({
                    value: editedIds.get(id)?.value ?? original,
                    error: editedIds.get(id)?.error,
                    change: (value) => {
                      if (writable && connection.modelIds?.includes(id))
                        edits.changeId(id, value, original);
                    },
                  }),
                  rename: (id, alias) => {
                    if (!writable || !connection.modelIds?.includes(id)) return;
                    edits.rename(id, alias, models.facts?.models.find((m) => m.id === id)?.alias);
                  },
                  state: edits.project(models, connection.id, !!writable),
                  add: () => {
                    if (!writable) return;
                    if (!addingModels) edits.setAdding(true);
                    else {
                      const empty = pendingModel.rows.find((row) => !row.value.name.trim());
                      if (!empty) pendingModel.addRow();
                      else
                        panelHost
                          ?.querySelector<HTMLInputElement>(
                            `[data-added-key="${empty.key}"] input[data-model-name]`,
                          )
                          ?.focus();
                    }
                  },
                  content: form,
                  addRow,
                  actions,
                  dirty: dirty.current,
                  close,
                }
              : undefined
          }
          editing={panelMode === 'edit' ? `${providerId}/${connectionId}` : undefined}
          deleting={writingOperation === 'remove' ? `${providerId}/${connectionId}` : undefined}
          removeBlocked={
            !!(
              !facts?.canWrite ||
              pending ||
              reading ||
              writing ||
              models?.reading ||
              models?.writing ||
              models?.pending
            )
          }
          editorId={`${fieldId}-editor`}
          onAdd={add}
          updateCatalog={updateCatalog}
          onEdit={(entry, item, button, action) =>
            choose(entry, item, 'edit', button, undefined, action)
          }
          onRemoveModel={removeModel}
          onRemove={remove}
          panelHost={panelHost}
          editorControl={editorControl}
        />
        {form &&
          !inline &&
          panelHost &&
          createPortal(
            <NativeSettingsDetail
              id={`${fieldId}-editor`}
              label={
                provider
                  ? settingsCopy('item0Settings', { 0: String(editingLabel) })
                  : settingsCopy('addProvider')
              }
              title={panelTitle}
              mark={
                provider && (
                  <ProviderMark
                    provider={provider.id}
                    baseURL={baseURL}
                    presetId={compatiblePreset?.id}
                  />
                )
              }
              onClose={requestEditorClose}
            >
              {form}
            </NativeSettingsDetail>,
            panelHost,
          )}
      </div>
    </section>
  );
}
