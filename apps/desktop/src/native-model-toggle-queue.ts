import { canonicalModelBody } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';
import type {
  NativeModelSettingsFacts,
  NativeModelSettingsSubmission,
  NativeRequest,
  NativeSettingsCommit,
  NativeSettingsRequestPort,
} from './native-bridge';

type Mutation = Extract<
  NativeRequest,
  {
    method:
      | 'settings.models.enabled'
      | 'settings.models.default'
      | 'settings.models.contextWindow'
      | 'settings.models.providerEfforts'
      | 'settings.models.role';
  }
>;
type RowEdit = Exclude<Mutation, { method: 'settings.models.default' }>;

function matchesModelOperation(
  input: Mutation,
  operation: NativeModelSettingsSubmission['operation'],
) {
  switch (input.method) {
    case 'settings.models.providerEfforts':
      return (
        operation.kind === 'providerEfforts' &&
        operation.connectionId === input.connectionId &&
        canonicalModelBody(input.choices) === canonicalModelBody(operation.choices)
      );
    case 'settings.models.role':
      return (
        operation.kind === 'modelRole' &&
        operation.role === input.role &&
        canonicalModelBody(input.value) === canonicalModelBody(operation.value)
      );
    case 'settings.models.contextWindow':
      return (
        operation.kind === 'contextWindow' &&
        input.modelId === operation.modelId &&
        input.contextWindowTokens === operation.contextWindowTokens
      );
    case 'settings.models.enabled':
      return (
        operation.kind === 'enabled' &&
        input.modelId === operation.modelId &&
        input.enabled === operation.enabled
      );
    case 'settings.models.default':
      return operation.kind === 'default' && input.modelId === operation.modelId;
  }
}

// Show accepted changes immediately, including newer edits waiting for the verified successor.
function project(
  facts: NativeModelSettingsFacts,
  head: Mutation | undefined,
  pending: Iterable<RowEdit> = [],
): NativeModelSettingsFacts {
  const enabled = new Map<string, boolean>();
  const contexts = new Map<string, number | null>();
  const providers = new Map<
    string,
    Extract<RowEdit, { method: 'settings.models.providerEfforts' }>['choices']
  >();
  let role: Extract<RowEdit, { method: 'settings.models.role' }>['value'] | undefined;
  let roleChanged = false;
  function add(edit: RowEdit) {
    switch (edit.method) {
      case 'settings.models.enabled':
        enabled.set(edit.modelId, edit.enabled);
        break;
      case 'settings.models.contextWindow':
        contexts.set(edit.modelId, edit.contextWindowTokens);
        break;
      case 'settings.models.providerEfforts':
        providers.set(edit.connectionId, edit.choices);
        break;
      case 'settings.models.role':
        role = edit.value;
        roleChanged = true;
        break;
    }
  }
  if (head && head.method !== 'settings.models.default') add(head);
  for (const edit of pending) add(edit);
  return {
    ...facts,
    ...(head?.method === 'settings.models.default' ? { defaultModelId: head.modelId } : {}),
    ...(roleChanged ? { modelRoles: role ? { fast: role } : {} } : {}),
    ...(providers.size
      ? {
          providerEfforts: facts.providerEfforts?.map((item) =>
            providers.has(item.connectionId)
              ? { ...item, choices: providers.get(item.connectionId)! }
              : item,
          ),
        }
      : {}),
    models:
      enabled.size || contexts.size
        ? facts.models.map((model) => {
            if (!enabled.has(model.id) && !contexts.has(model.id)) return model;
            return {
              ...model,
              enabled: enabled.get(model.id) ?? model.enabled,
              ...(contexts.has(model.id)
                ? {
                    contextWindowTokens: contexts.get(model.id) ?? model.contextWindowDefaultTokens,
                  }
                : {}),
            };
          })
        : facts.models,
  };
}
function hasChange(facts: NativeModelSettingsFacts, edit: RowEdit) {
  if (edit.method === 'settings.models.role')
    return canonicalModelBody(facts.modelRoles?.fast ?? null) !== canonicalModelBody(edit.value);
  if (edit.method === 'settings.models.providerEfforts') {
    const current = facts.providerEfforts?.find((item) => item.connectionId === edit.connectionId);
    return current && current.choices?.join() !== edit.choices?.join();
  }
  const model = facts.models.find((item) => item.id === edit.modelId);
  if (!model) return;
  if (edit.method === 'settings.models.enabled') return model.enabled !== edit.enabled;
  if (!model.configured || !model.contextWindowEditable) return;
  return (
    (model.contextWindowTokens ?? model.contextWindowDefaultTokens) !==
    (edit.contextWindowTokens ?? model.contextWindowDefaultTokens)
  );
}

type Lookup = Extract<NativeRequest, { method: 'settings.models.lookup' }>;
type Options = {
  blocked: boolean;
  pending: boolean;
  unknown: boolean;
  foreignPending: boolean;
  hardBlocked: boolean;
  acquireWrite?: () => (() => void) | undefined;
  onSaved?: (commit: NativeSettingsCommit) => void | Promise<void>;
  onRecovered?: () => void;
  onError?: (message: string) => void;
  onReadError?: (message: string) => void;
};
type Snapshot = {
  facts?: NativeModelSettingsFacts;
  reading: boolean;
  writing: boolean;
  healthy: boolean;
  error: string;
  readFailed?: boolean;
  windowError?: { modelId: string; value: number | null };
  local: NativeModelSettingsSubmission[];
};

// A detached worker still owns its original observation until its drain finishes.
// Do not let an older settings view close a newer view's observations in this generation.
const owners = new WeakMap<NativeSettingsRequestPort, Map<number, Set<NativeModelToggleQueue>>>();
const retained = new WeakMap<NativeSettingsRequestPort, Map<string, NativeModelToggleQueue>>();

export function nativeModelToggleQueue(
  bridge: NativeSettingsRequestPort,
  generation: number,
  identity: string,
  storeId?: string,
) {
  let queues = retained.get(bridge);
  if (!queues) {
    queues = new Map();
    retained.set(bridge, queues);
  }
  let queue = queues.get(identity);
  if (!queue) {
    queue = new NativeModelToggleQueue(bridge, generation, identity, storeId);
    queues.set(identity, queue);
  }
  return queue;
}

export class NativeModelToggleQueue {
  private snapshot: Snapshot = {
    reading: false,
    writing: false,
    healthy: false,
    error: '',
    local: [],
  };
  private confirmed?: NativeModelSettingsFacts;
  private listeners = new Set<() => void>();
  private queued = new Map<string, RowEdit>();
  private head?: Mutation;
  private unconfirmed?: { commandId: string; input: Mutation };
  private options: Options = {
    blocked: false,
    pending: false,
    unknown: false,
    foreignPending: false,
    hardBlocked: false,
  };
  private release?: () => void;
  private failureReported = false;
  private reportedFailures = new Set<string>();
  private started = false;
  private detached = false;
  private invalid = false;
  private readSequence = 0;
  private savedCommands = new Set<string>();
  private get needsSaved() {
    return this.savedCommands.size > 0;
  }
  private busy = false;
  private draining = false;
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private recoveryAttempt = 0;
  private recoveryRunning = false;
  private recoveryStopped = false;
  private continuationWake?: () => void;
  private needsReadRecovery = false;
  private unknowns = new Map<string, NativeModelSettingsSubmission>();
  private hotCommands = new Set<string>();
  private sent?: Mutation;
  private lookupHot = false;
  private awaitingUnknown?: Mutation;
  private bridge: NativeSettingsRequestPort;
  private generation: number;
  private identity: string;
  private storeId?: string;

  constructor(
    bridge: NativeSettingsRequestPort,
    generation: number,
    identity: string,
    storeId?: string,
  ) {
    this.bridge = bridge;
    this.generation = generation;
    this.identity = identity;
    this.storeId = storeId;
  }

  getSnapshot = () => this.snapshot;
  get awaitingOriginal() {
    return !!this.awaitingUnknown;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  update(options: Options) {
    this.options = options;
  }
  private validSubmission(entry: unknown): entry is NativeModelSettingsSubmission {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const value = entry as NativeModelSettingsSubmission;
    return (
      value.kind === 'settings.models.submission' &&
      typeof value.commandId === 'string' &&
      /^[a-zA-Z0-9_.-]{1,128}$/.test(value.commandId) &&
      ['submitting', 'unknown', 'applied', 'failed'].includes(value.phase) &&
      !!value.operation &&
      typeof value.operation === 'object' &&
      (value.operation.kind === 'providerEfforts'
        ? typeof value.operation.connectionId === 'string' &&
          (value.operation.choices === null || Array.isArray(value.operation.choices))
        : value.operation.kind === 'modelRole'
          ? value.operation.role === 'fast' &&
            (value.operation.value === null ||
              (typeof value.operation.value === 'object' && value.operation.value !== null))
          : typeof value.operation.modelId === 'string' &&
            value.operation.modelId.length > 0 &&
            (value.operation.kind === 'default' ||
              (value.operation.kind === 'contextWindow' &&
                (value.operation.contextWindowTokens === null ||
                  Number.isSafeInteger(value.operation.contextWindowTokens))) ||
              (value.operation.kind === 'enabled' && typeof value.operation.enabled === 'boolean')))
    );
  }
  private matches(input: Mutation | undefined, entry: NativeModelSettingsSubmission) {
    return (
      !!input &&
      this.validSubmission(entry) &&
      entry.storeId === this.storeId &&
      entry.scope === 'user' &&
      entry.workspaceId === undefined &&
      entry.observationId === input.observationId &&
      matchesModelOperation(input, entry.operation)
    );
  }
  private hotUnknown() {
    return (
      !this.invalid &&
      !this.recoveryStopped &&
      (!!this.awaitingUnknown || [...this.unknowns.keys()].some((id) => this.hotCommands.has(id)))
    );
  }
  private cancelRecovery() {
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = undefined;
    this.continuationWake?.();
    this.continuationWake = undefined;
  }
  private recoveryError(cause: unknown) {
    const code = this.code(cause);
    if (
      [
        'native_generation_changed',
        'native_selection_changed',
        'configuration_scope_mismatch',
        'store_identity_mismatch',
        'configuration_storage_unavailable',
        'capability_unavailable',
        'permission_denied',
        'authorization_denied',
        'invalid_native_request',
        'connection_identity_mismatch',
        'connection_superseded',
        'connection_not_admitted',
      ].includes(code)
    ) {
      this.recoveryStopped = true;
      this.cancelRecovery();
    }
    return code;
  }
  private scheduleRecovery() {
    if (
      !this.started ||
      this.invalid ||
      this.recoveryStopped ||
      this.recoveryTimer ||
      this.recoveryRunning ||
      this.busy ||
      this.snapshot.reading
    )
      return;
    const unknown = [...this.unknowns.values()].find(
      (entry) => !this.detached || this.hotCommands.has(entry.commandId),
    );
    if (!unknown && !this.awaitingUnknown && (!this.needsReadRecovery || this.detached)) return;
    const delay = [250, 1000, 3000, 10000][Math.min(this.recoveryAttempt, 3)]!;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined;
      if (this.invalid || this.recoveryStopped || this.busy || this.snapshot.reading) return;
      this.recoveryRunning = true;
      this.recoveryAttempt++;
      const onError = this.options.onError;
      void (async () => {
        try {
          if (this.awaitingUnknown) await this.discoverOriginal(onError);
          if (this.detached && this.needsSaved) await this.saved();
          const target = [...this.unknowns.values()].find(
            (entry) => !this.detached || this.hotCommands.has(entry.commandId),
          );
          if (target)
            await this.lookup(
              {
                method: 'settings.models.lookup',
                generation: this.generation,
                commandId: target.commandId,
              },
              true,
            );
          else if (!this.detached && !this.awaitingUnknown) await this.refresh(true);
        } catch (cause) {
          this.publish({ error: this.recoveryError(cause) }, onError);
        } finally {
          this.recoveryRunning = false;
          this.scheduleRecovery();
          this.closeWhenIdle();
        }
      })();
    }, delay);
  }
  private async discoverOriginal(onError: Options['onError']) {
    const input = this.awaitingUnknown;
    if (!input || this.invalid) return;
    const state = await this.bridge.request({ method: 'state', generation: this.generation });
    if (this.invalid || !state || !('creationSubmissions' in state)) return;
    if (state.generation !== this.generation) throw Error('native_generation_changed');
    const store = state.selection?.storeId ?? state.directory?.storeId;
    if (!store) return;
    if (store !== this.storeId || (state.directory && state.directory.storeId !== store))
      throw Error('store_identity_mismatch');
    const candidates = (state.modelSettingsSubmissions ?? []).filter((entry) =>
      this.matches(input, entry),
    );
    if (candidates.length !== 1) return;
    const original = candidates[0]!;
    this.hotCommands.add(original.commandId);
    this.remember(original);
    if (original.phase === 'unknown') {
      this.unconfirmed = { commandId: original.commandId, input };
      this.awaitingUnknown = undefined;
    } else if (['applied', 'failed'].includes(original.phase)) {
      if (original.phase === 'applied') {
        this.apply(input);
        this.savedCommands.add(original.commandId);
      } else this.notifyTerminalFailure(original, onError);
      this.awaitingUnknown = undefined;
      this.unconfirmed = undefined;
      this.needsReadRecovery = true;
    }
  }
  foreignPending(entry: NativeModelSettingsSubmission) {
    if (!this.validSubmission(entry)) return false;
    const head = this.head;
    return (
      entry.storeId === this.storeId &&
      entry.scope === 'user' &&
      entry.workspaceId === undefined &&
      entry.phase === 'submitting' &&
      !this.matches(head, entry)
    );
  }
  suspend() {
    if (!this.busy || !this.snapshot.healthy) return;
    this.queued.clear();
    this.publish({ healthy: false });
  }
  reconcile(submissions: readonly NativeModelSettingsSubmission[]) {
    for (const entry of submissions) {
      if (!this.validSubmission(entry)) continue;
      if (
        entry.storeId !== this.storeId ||
        entry.scope !== 'user' ||
        entry.workspaceId !== undefined
      )
        continue;
      if (entry.phase === 'unknown') {
        this.unknowns.set(entry.commandId, entry);
        if (this.matches(this.sent, entry)) {
          this.hotCommands.add(entry.commandId);
          if (this.awaitingUnknown) {
            this.unconfirmed = { commandId: entry.commandId, input: this.awaitingUnknown };
            this.awaitingUnknown = undefined;
          }
        }
      } else if (
        ['applied', 'failed'].includes(entry.phase) &&
        (this.unknowns.delete(entry.commandId) || this.matches(this.awaitingUnknown, entry))
      ) {
        this.needsReadRecovery = true;
        if (this.confirmed) this.confirmed = { ...this.confirmed, canWrite: false };
        if (entry.phase === 'applied') this.savedCommands.add(entry.commandId);
        else this.notifyTerminalFailure(entry, this.options.onError);
        if (this.matches(this.awaitingUnknown, entry)) this.awaitingUnknown = undefined;
        this.publish();
      }
    }
    if (
      this.busy &&
      this.snapshot.healthy &&
      submissions.some(
        (entry) =>
          entry.storeId === this.storeId &&
          entry.scope === 'user' &&
          entry.workspaceId === undefined &&
          (entry.phase === 'unknown' || this.foreignPending(entry)),
      )
    ) {
      this.suspend();
    }
    const confirmed = submissions.find(
      (entry) =>
        entry.commandId === this.unconfirmed?.commandId &&
        ['applied', 'failed'].includes(entry.phase),
    );
    if (confirmed) {
      if (confirmed.phase === 'applied' && this.unconfirmed) this.apply(this.unconfirmed.input);
      this.unconfirmed = undefined;
      this.publish();
    }
    this.scheduleRecovery();
  }
  start() {
    this.detached = false;
    if (this.started) return;
    this.started = true;
    let generations = owners.get(this.bridge);
    if (!generations) {
      generations = new Map();
      owners.set(this.bridge, generations);
    }
    let generation = generations.get(this.generation);
    if (!generation) {
      generation = new Set();
      generations.set(this.generation, generation);
    }
    generation.add(this);
    void this.refresh();
  }
  detach(invalidate = false) {
    this.detached = true;
    this.listeners.clear();
    if (!this.draining && !this.busy && this.needsSaved) void this.saved().catch(() => {});
    if (invalidate || (!this.draining && !this.hotUnknown() && !this.lookupHot)) {
      this.invalid = true;
      this.queued.clear();
      this.readSequence++;
      this.cancelRecovery();
      this.snapshot = { ...this.snapshot, reading: false };
      const queues = retained.get(this.bridge);
      if (queues?.get(this.identity) === this) queues.delete(this.identity);
    }
    this.closeWhenIdle();
  }
  private closeWhenIdle() {
    if (
      !this.detached ||
      (this.busy && (!this.invalid || this.draining || this.lookupHot)) ||
      this.hotUnknown()
    )
      return;
    const generations = owners.get(this.bridge);
    const generation = generations?.get(this.generation);
    generation?.delete(this);
    const queues = retained.get(this.bridge);
    if (queues?.get(this.identity) === this) queues.delete(this.identity);
    this.cancelRecovery();
    if (generation?.size !== 0) return;
    generations?.delete(this.generation);
    void this.bridge
      .request({ method: 'settings.models.close', generation: this.generation })
      .catch(() => {});
  }
  private notifyFailure(
    message = displayText('settings', 'cannotReadOrUpdateModelSettings'),
    onError: Options['onError'],
  ) {
    if (this.invalid || this.detached || this.failureReported || !onError) return;
    this.failureReported = true;
    onError(message);
  }
  private notifyTerminalFailure(entry: NativeModelSettingsSubmission, onError: Options['onError']) {
    if (this.invalid || this.detached || !onError || this.reportedFailures.has(entry.commandId))
      return;
    this.reportedFailures.add(entry.commandId);
    if (entry.operation.kind === 'contextWindow' && entry.error === 'model_input_budget_empty')
      return;
    this.failureReported = true;
    onError(displayText('settings', 'modelChangeFailedCheckCurrentSettings'));
  }
  private publish(
    change: Partial<Snapshot> = {},
    onError?: Options['onError'],
    failure?: 'saved-refresh',
  ) {
    if (change.error && change.error !== 'model_input_budget_empty')
      this.notifyFailure(
        failure === 'saved-refresh'
          ? displayText('settings', 'settingsSavedButRefreshFailedDo')
          : this.awaitingUnknown || this.unknowns.size
            ? displayText('settings', 'modelChangeUnconfirmedCheckTheOriginal')
            : undefined,
        onError,
      );
    const facts =
      this.confirmed &&
      project(this.confirmed, this.head ?? this.unconfirmed?.input, this.queued.values());
    this.snapshot = { ...this.snapshot, ...change, facts };
    for (const listener of this.listeners) listener();
  }
  private code(cause: unknown) {
    const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
    return /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code! : 'configuration_unavailable';
  }
  private async read(afterCommandId?: string) {
    const value = await this.bridge.request({
      method: 'settings.models.read',
      generation: this.generation,
      scope: 'user',
      ...(afterCommandId ? { afterCommandId } : {}),
    });
    if (!value || !('models' in value) || !('kind' in value) || value.kind !== 'settings.models')
      throw Error('configuration_unavailable');
    if (
      value.scope !== 'user' ||
      value.workspaceId !== undefined ||
      (this.storeId !== undefined && value.storeId !== this.storeId)
    )
      throw Error('configuration_scope_mismatch');
    this.storeId ??= value.storeId;
    return value;
  }
  private async readContinuation(commandId: string, onError: Options['onError']) {
    let attempt = 0;
    while (!this.invalid) {
      try {
        const value = await this.read(commandId);
        if (!value.canWrite || value.errors.length)
          throw Error('configuration_continuation_changed');
        this.publish({ error: '' });
        return value;
      } catch (cause) {
        const code = this.recoveryError(cause);
        if (
          this.invalid ||
          this.recoveryStopped ||
          ![
            'network_outcome_unknown',
            'network_unavailable',
            'service_unavailable',
            'request_timeout',
            'connection_failed',
            'fetch_failed',
          ].includes(code)
        )
          throw cause;
        this.publish({ error: code }, onError);
        const delay = [250, 1000, 3000, 10000][Math.min(attempt++, 3)]!;
        await new Promise<void>((resolve) => {
          this.continuationWake = resolve;
          this.recoveryTimer = setTimeout(() => {
            this.recoveryTimer = undefined;
            this.continuationWake = undefined;
            resolve();
          }, delay);
        });
      }
    }
    throw Error('native_selection_changed');
  }
  async refresh(automatic = false) {
    if (this.busy) return;
    if (!automatic) this.failureReported = false;
    const onError = this.options.onReadError;
    if (this.unknowns.size) {
      this.scheduleRecovery();
      return;
    }
    this.cancelRecovery();
    const wasRecovering = this.needsReadRecovery;
    const sequence = ++this.readSequence;
    this.publish({ reading: true, ...(!automatic ? { error: '' } : {}) });
    try {
      const facts = await this.read();
      if (this.invalid || sequence !== this.readSequence) return;
      this.confirmed = facts;
      this.needsReadRecovery = facts.errors.length > 0 || !!this.awaitingUnknown;
      if (this.awaitingUnknown) this.confirmed = { ...facts, canWrite: false };
      if (!this.needsReadRecovery) {
        this.failureReported = false;
        this.recoveryAttempt = 0;
        this.cancelRecovery();
      }
      if (facts.errors.length)
        this.notifyFailure(
          displayText('settings', 'modelSettingsUnavailableCheckThemAnd'),
          onError,
        );
      this.publish({ readFailed: false, ...(!this.awaitingUnknown ? { error: '' } : {}) });
      const saved = this.needsSaved;
      if (saved) await this.saved();
      if (
        !this.invalid &&
        !this.detached &&
        sequence === this.readSequence &&
        wasRecovering &&
        !this.needsReadRecovery &&
        facts.canWrite &&
        !saved
      )
        this.options.onRecovered?.();
    } catch (cause) {
      if (!this.invalid && sequence === this.readSequence) {
        if (this.confirmed) this.confirmed = { ...this.confirmed, canWrite: false };
        this.needsReadRecovery = true;
        this.publish({ error: this.recoveryError(cause), readFailed: true }, onError);
      }
    } finally {
      if (sequence === this.readSequence) this.publish({ reading: false });
      this.scheduleRecovery();
      this.closeWhenIdle();
    }
  }
  private remember(result: NativeModelSettingsSubmission) {
    if (
      result.storeId === this.storeId &&
      result.scope === 'user' &&
      result.workspaceId === undefined
    ) {
      this.unknowns.delete(result.commandId);
      if (result.phase === 'unknown') this.unknowns.set(result.commandId, result);
    }
    this.publish({
      local: [
        ...this.snapshot.local.filter((entry) => entry.commandId !== result.commandId),
        result,
      ],
    });
  }
  private async submit(input: Mutation | Lookup) {
    const result = await this.bridge.request(input);
    if (!this.validSubmission(result) || result.phase === 'submitting')
      throw Error(
        input.method === 'settings.models.lookup'
          ? 'configuration_unavailable'
          : 'network_outcome_unknown',
      );
    if (input.method === 'settings.models.lookup') {
      const original = this.unknowns.get(input.commandId);
      if (
        result.commandId !== input.commandId ||
        (original &&
          (original.observationId !== result.observationId ||
            canonicalModelBody(original.operation) !== canonicalModelBody(result.operation)))
      )
        throw Error('configuration_scope_mismatch');
    } else if (!this.matches(input, result)) throw Error('network_outcome_unknown');
    if (input.method !== 'settings.models.lookup') this.hotCommands.add(result.commandId);
    this.remember(result);
    return result;
  }
  toggle(input: Extract<Mutation, { method: 'settings.models.enabled' }>) {
    return this.enqueue(input);
  }
  private enqueue(input: RowEdit) {
    const facts = this.confirmed;
    if (
      this.invalid ||
      !facts?.canWrite ||
      input.generation !== this.generation ||
      input.observationId !== facts.observationId ||
      hasChange(facts, input) === undefined
    )
      return false;
    if (this.busy) {
      if (
        !this.snapshot.healthy ||
        this.options.unknown ||
        this.options.foreignPending ||
        this.options.hardBlocked
      )
        return false;
    } else if (!this.begin()) return false;
    const target =
      input.method === 'settings.models.providerEfforts'
        ? input.connectionId
        : input.method === 'settings.models.role'
          ? input.role
          : input.modelId;
    this.queued.set(`${input.method}:${target}`, input);
    this.publish(
      input.method === 'settings.models.contextWindow' &&
        this.snapshot.windowError?.modelId === input.modelId
        ? { windowError: undefined }
        : {},
    );
    if (!this.draining) void this.drain();
    return true;
  }
  private begin() {
    if (
      this.busy ||
      this.snapshot.reading ||
      this.options.blocked ||
      this.options.pending ||
      this.options.hardBlocked ||
      !this.confirmed?.canWrite
    )
      return false;
    const release = this.options.acquireWrite?.();
    if (this.options.acquireWrite && !release) return false;
    this.release = release;
    this.cancelRecovery();
    this.busy = true;
    this.failureReported = false;
    this.publish({ writing: true, healthy: true, error: '' });
    return true;
  }
  private apply(input: Mutation) {
    if (this.confirmed) this.confirmed = project(this.confirmed, input);
  }
  private stop(
    error: string,
    readonly = true,
    onError?: Options['onError'],
    failure?: 'saved-refresh',
  ) {
    const failedWindow =
      this.head?.method === 'settings.models.contextWindow' &&
      this.head.contextWindowTokens !== undefined &&
      error === 'model_input_budget_empty'
        ? { modelId: this.head.modelId, value: this.head.contextWindowTokens }
        : undefined;
    this.queued.clear();
    this.head = undefined;
    if (readonly && this.confirmed) this.confirmed = { ...this.confirmed, canWrite: false };
    this.needsReadRecovery = readonly;
    this.publish(
      { healthy: false, error, ...(failedWindow ? { windowError: failedWindow } : {}) },
      onError,
      failure,
    );
  }
  private async saved() {
    if (!this.needsSaved || !this.storeId) return;
    const commandIds = [...this.savedCommands];
    this.savedCommands.clear();
    await this.options.onSaved?.({
      generation: this.generation,
      storeId: this.storeId,
      commandIds,
    });
  }
  private async drain(first?: Mutation) {
    // Only the original head starts a worker; later toggles update the pending Map.
    if (this.draining) return;
    this.draining = true;
    const onError = this.options.onError;
    let next = first;
    try {
      while (true) {
        if (this.invalid) this.queued.clear();
        if (
          this.queued.size &&
          (this.options.unknown || this.options.foreignPending || this.options.hardBlocked)
        ) {
          this.queued.clear();
          this.publish({ healthy: false });
        }
        if (!next && this.queued.size) {
          const [key, edit] = this.queued.entries().next().value!;
          this.queued.delete(key);
          const facts = this.confirmed!;
          const changed = hasChange(facts, edit);
          if (!facts.canWrite || changed === undefined)
            throw Error('configuration_continuation_changed');
          if (!changed) continue;
          // Only readContinuation can advance the observation during this queue's write lease.
          next = { ...edit, observationId: facts.observationId };
        }
        if (!next) {
          await this.saved();
          if (this.queued.size) continue;
          break;
        }
        this.head = next;
        this.sent = next;
        this.publish({ healthy: next.method !== 'settings.models.default' });
        const result = await this.submit(next);
        if (result.phase !== 'applied') {
          // Unknown retains the immutable original head's visible intent, never its tail.
          if (result.phase === 'unknown')
            this.unconfirmed = { commandId: result.commandId, input: next };
          else this.notifyTerminalFailure(result, onError);
          this.stop(
            result.error ?? '',
            result.phase !== 'unknown' && result.error !== 'model_input_budget_empty',
            onError,
          );
          break;
        }
        this.apply(next);
        this.savedCommands.add(result.commandId);
        if (this.invalid) {
          this.queued.clear();
          this.head = undefined;
          next = undefined;
          continue;
        }
        this.publish({ reading: true });
        try {
          const continued = await this.readContinuation(result.commandId, onError);
          if (!this.invalid) this.confirmed = continued;
        } catch (cause) {
          this.stop(
            displayText('settings', 'modelToggleQueueSettingsSavedButRefreshFailedDo', {
              0: String(this.recoveryError(cause)),
            }),
            true,
            onError,
            'saved-refresh',
          );
          break;
        } finally {
          this.publish({ reading: false });
        }
        this.head = undefined;
        next = undefined;
        this.publish();
      }
    } catch (cause) {
      const code = this.recoveryError(cause);
      if (this.head && /unknown|network|connection|timeout/.test(code))
        this.awaitingUnknown = this.head;
      // A rejected capacity leaves the observed document intact. Let the same editor correct it.
      const canCorrect =
        this.head?.method === 'settings.models.contextWindow' &&
        code === 'model_input_budget_empty';
      this.stop(code, !canCorrect, onError);
    } finally {
      if (this.needsSaved)
        try {
          await this.saved();
        } catch (cause) {
          this.stop(
            displayText('settings', 'modelToggleQueueSettingsSavedButRefreshFailedDo', {
              0: String(this.recoveryError(cause)),
            }),
            true,
            onError,
            'saved-refresh',
          );
        }
      this.head = undefined;
      this.draining = false;
      this.busy = false;
      this.release?.();
      this.release = undefined;
      this.publish({ writing: false, healthy: false });
      this.scheduleRecovery();
      // A peer notification cannot replace the proof-bound observation while draining.
      // The final continuation already read current facts; only explicit recovery rereads on failure.
      this.closeWhenIdle();
    }
  }
  write(input: NativeRequest) {
    if (input.method === 'settings.models.enabled') return this.toggle(input);
    if (
      input.method === 'settings.models.contextWindow' ||
      input.method === 'settings.models.providerEfforts' ||
      input.method === 'settings.models.role'
    )
      return this.enqueue(input);
    if (input.method === 'settings.models.default') {
      const model = this.confirmed?.models.find((entry) => entry.id === input.modelId);
      if (this.invalid || !model?.enabled || !model.configured || !this.begin()) return;
      void this.drain(input);
    } else if (input.method === 'settings.models.lookup') void this.lookup(input);
    return;
  }
  private async lookup(input: Lookup, automatic = false) {
    if (this.busy || this.invalid) return;
    const onError = this.options.onError;
    if (!automatic) this.failureReported = false;
    this.cancelRecovery();
    this.busy = true;
    this.lookupHot = this.hotCommands.has(input.commandId);
    // Looking up a prior outcome is read-only. Keep mutations blocked but let the
    // user leave the page while the retained worker verifies its original command.
    this.publish({ reading: true, ...(!automatic ? { error: '' } : {}) });
    let applied = false;
    try {
      const result = await this.submit(input);
      if (
        result.storeId !== this.storeId ||
        result.scope !== 'user' ||
        result.workspaceId !== undefined
      )
        return;
      if (result.phase === 'applied' || result.phase === 'failed') {
        if (result.phase === 'failed') this.notifyTerminalFailure(result, onError);
        if (this.confirmed) this.confirmed = { ...this.confirmed, canWrite: false };
        if (result.phase === 'applied') {
          if (this.unconfirmed?.commandId === result.commandId) this.apply(this.unconfirmed.input);
          this.savedCommands.add(result.commandId);
          applied = true;
        }
        this.unconfirmed = undefined;
        this.awaitingUnknown = undefined;
        this.needsReadRecovery = true;
        if (this.invalid || this.detached || this.unknowns.size) return;
        this.publish({ reading: true });
        // The original result settled. This is a new observation, never a replay of its tail.
        this.confirmed = await this.read();
        this.needsReadRecovery = this.confirmed.errors.length > 0;
        if (!this.needsReadRecovery) this.recoveryAttempt = 0;
        this.publish({ error: '' });
        if (
          !applied &&
          !this.invalid &&
          !this.detached &&
          !this.needsReadRecovery &&
          this.confirmed.canWrite
        )
          this.options.onRecovered?.();
      } else if (result.error) this.publish({ error: result.error }, onError);
    } catch (cause) {
      const code = this.recoveryError(cause);
      if (applied)
        this.stop(
          displayText('settings', 'modelToggleQueueSettingsSavedButRefreshFailedDo', {
            0: String(code),
          }),
          true,
          onError,
          'saved-refresh',
        );
      else this.publish({ error: code }, onError);
    } finally {
      try {
        await this.saved();
      } catch (cause) {
        this.stop(this.recoveryError(cause), true, onError);
      }
      this.busy = false;
      this.lookupHot = false;
      this.publish({ writing: false, reading: false });
      this.scheduleRecovery();
      this.closeWhenIdle();
    }
  }
}
