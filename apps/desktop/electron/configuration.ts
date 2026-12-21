import {
  type AgentClient,
  ClientError,
  canonicalModelBody,
  type HostMutation,
  type ModelSettingsRequest,
  type ModelSettingsView,
  validateRequest,
} from '@kite-ai/client';
import type { NativeModelSettingsFacts, NativeModelSettingsSubmission } from '../src/native-bridge';
import type { NativeConfigurationData } from './configuration-journal';

type Scope = { generation: number; selection: number; storeId: string; sessionId?: string };
type Entry = {
  state: NativeModelSettingsSubmission;
  input: ModelSettingsRequest;
  promise?: Promise<NativeModelSettingsSubmission>;
  scope?: Scope;
  postReadSet?: NonNullable<ModelSettingsView['readSet']>;
};
const code = (error: unknown) => {
  const value = (error as { code?: string })?.code;
  return value && /^[a-z][a-z0-9_]{0,80}$/.test(value) ? value : 'network_outcome_unknown';
};
/** Main owns frozen observations and original intents; closing a view only cancels its GET. */
export class NativeConfiguration {
  private reading?: AbortController;
  private sequence = 0;
  private observed?: {
    scope: Scope;
    configuration: ModelSettingsView;
    facts: NativeModelSettingsFacts;
  };
  private readonly entries = new Map<string, Entry>();
  private readonly client: AgentClient;
  private readonly current: () => Scope | undefined;
  private readonly notify: () => void;
  private readonly data?: NativeConfigurationData;
  private unavailable = false;
  constructor(
    client: AgentClient,
    current: () => Scope | undefined,
    notify: () => void = () => {},
    data?: NativeConfigurationData,
  ) {
    this.client = client;
    this.current = current;
    this.notify = notify;
    this.data = data;
    try {
      for (const row of data?.configurations() ?? []) {
        if (row.kind !== 'model') continue;
        this.entries.set(`cold:${row.input.commandId}`, {
          input: row.input,
          state: { ...row.state, phase: 'unknown' },
        });
      }
    } catch {
      this.unavailable = true;
    }
  }
  get observation() {
    return this.observed && this.same(this.observed.scope)
      ? structuredClone(this.observed.facts)
      : undefined;
  }
  get submissions() {
    return [...this.entries.values()].map(({ state }) => structuredClone(state));
  }
  release() {
    this.reading?.abort();
    this.reading = undefined;
    this.observed = undefined;
  }
  private same(scope: Scope) {
    const now = this.current();
    return (
      !!now &&
      scope.generation === now.generation &&
      scope.selection === now.selection &&
      scope.storeId === now.storeId &&
      scope.sessionId === now.sessionId
    );
  }
  async read(afterCommandId?: string): Promise<NativeModelSettingsFacts> {
    if (this.unavailable) throw new ClientError('configuration_storage_unavailable');
    let continuation: NonNullable<ModelSettingsView['readSet']> | undefined;
    if (afterCommandId !== undefined) {
      const entry = [...this.entries.values()].find(
        ({ state }) => state.commandId === afterCommandId,
      );
      // Reject before releasing a newer observation or aborting its active reader.
      if (
        entry?.state.phase !== 'applied' ||
        entry.promise ||
        !entry.scope ||
        !this.same(entry.scope) ||
        !entry.postReadSet
      )
        throw new ClientError('configuration_continuation_changed');
      continuation = structuredClone(entry.postReadSet);
    }
    this.release();
    const current = this.current();
    if (!current) throw new ClientError('native_generation_changed');
    const scope = { ...current };
    if (!this.client.serverInfo?.capabilities.includes('configuration_management'))
      throw new ClientError('capability_unavailable');
    const reading = new AbortController();
    this.reading = reading;
    try {
      const query = { storeId: scope.storeId, signal: reading.signal };
      const configuration = await this.client
        .getModelSettings('user', {
          ...query,
          includeModelBinding: 'true',
        })
        .catch((error: unknown) => {
          if (!(error instanceof ClientError) || error.code !== 'invalid_request') throw error;
          return this.client.getModelSettings('user', query);
        });
      reading.signal.throwIfAborted();
      if (!this.same(scope) || this.reading !== reading)
        throw new ClientError('native_selection_changed');
      if (
        configuration.storeId !== scope.storeId ||
        configuration.scope !== 'user' ||
        configuration.workspaceId !== undefined
      )
        throw new ClientError('configuration_scope_mismatch');
      if (
        continuation &&
        (!configuration.readSet ||
          configuration.errors.length ||
          Object.keys(configuration.readSet).length !== 4 ||
          Object.keys(continuation).some(
            (key) =>
              configuration.readSet![key as keyof typeof continuation] !==
              continuation[key as keyof typeof continuation],
          ))
      )
        throw new ClientError('configuration_continuation_changed');
      const facts: NativeModelSettingsFacts = {
        kind: 'settings.models',
        observationId: ++this.sequence,
        storeId: scope.storeId,
        scope: 'user',
        canWrite: configuration.readSet !== null && configuration.errors.length === 0,
        errors: [...configuration.errors],
        defaultModelId: configuration.defaultModelId,
        ...(configuration.providerEfforts
          ? { providerEfforts: structuredClone(configuration.providerEfforts) }
          : {}),
        ...(configuration.modelRoles
          ? { modelRoles: structuredClone(configuration.modelRoles) }
          : {}),
        models: configuration.models.map((model) => ({
          id: model.id,
          enabled: model.enabled,
          configured: model.configured,
          ...(model.provider === undefined ? {} : { provider: model.provider }),
          ...(model.protocol === undefined ? {} : { protocol: model.protocol }),
          ...(model.model === undefined ? {} : { model: model.model }),
          ...(model.alias ? { alias: model.alias } : {}),
          ...(model.modelBindingDigest === undefined
            ? {}
            : { modelBindingDigest: model.modelBindingDigest }),
          ...(model.contextWindowTokens === undefined
            ? {}
            : { contextWindowTokens: model.contextWindowTokens }),
          ...(model.connectionId ? { connectionId: model.connectionId } : {}),
          ...(model.contextWindowDefaultTokens !== undefined
            ? { contextWindowDefaultTokens: model.contextWindowDefaultTokens }
            : {}),
          ...(model.contextWindowEditable !== undefined
            ? { contextWindowEditable: model.contextWindowEditable }
            : {}),
          ...(model.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: model.reasoningEffort }),
          ...(model.reasoningEffortChoices === undefined
            ? {}
            : { reasoningEffortChoices: [...model.reasoningEffortChoices] }),
          diagnostics: [...model.diagnostics],
        })),
      };
      this.observed = {
        scope,
        configuration: structuredClone(configuration),
        facts: structuredClone(facts),
      };
      return facts;
    } finally {
      if (this.reading === reading) this.reading = undefined;
    }
  }
  submit(observationId: number, operation: NativeModelSettingsSubmission['operation']) {
    if (this.unavailable) throw new ClientError('configuration_storage_unavailable');
    const observed = this.observed;
    if (!observed || observed.facts.observationId !== observationId || !this.same(observed.scope))
      throw new ClientError('configuration_observation_changed');
    if (!observed.facts.canWrite || !observed.configuration.readSet)
      throw new ClientError('configuration_unavailable');
    if (operation.kind === 'providerEfforts') {
      validateRequest('ModelSettingsOperation', operation);
      if (
        !observed.facts.providerEfforts?.some(
          (entry) => entry.connectionId === operation.connectionId,
        )
      )
        throw new ClientError('provider_settings_override');
    } else if (operation.kind === 'modelRole') {
      validateRequest('ModelSettingsOperation', operation);
      if (operation.value) {
        const targets = [
          operation.value,
          ...(operation.value.purposes?.sessionTitle
            ? [operation.value.purposes.sessionTitle]
            : []),
          ...(operation.value.purposes?.autoApproval
            ? [operation.value.purposes.autoApproval]
            : []),
        ];
        for (const target of targets) {
          const model = observed.facts.models.find((model) => model.id === target.model);
          if (!model) throw new ClientError('model_settings_model_missing');
          if (!model.enabled) throw new ClientError('model_settings_model_disabled');
          if (!model.configured) throw new ClientError('model_settings_model_unconfigured');
        }
      }
    } else {
      const model = observed.facts.models.find((model) => model.id === operation.modelId);
      if (!model) throw new ClientError('model_settings_model_missing');
      if (operation.kind === 'default' && (!model.enabled || !model.configured))
        throw new ClientError('model_settings_model_unconfigured');
      if (operation.kind === 'contextWindow') {
        validateRequest('ModelSettingsOperation', operation);
        if (!model.configured || !model.contextWindowEditable)
          throw new ClientError('model_settings_override');
      }
    }
    const key = `${observationId}:${canonicalModelBody(operation)}`;
    const prior = this.entries.get(key);
    if (prior?.promise) return prior.promise;
    if (prior) throw new ClientError('configuration_intent_consumed');
    if (
      (this.data?.configurations().some((row) => row.state.storeId === observed.scope.storeId) ??
        false) ||
      [...this.entries.values()].some(
        ({ state }) =>
          state.storeId === observed.scope.storeId &&
          state.scope === observed.facts.scope &&
          state.workspaceId === observed.facts.workspaceId &&
          ['submitting', 'unknown'].includes(state.phase),
      )
    )
      throw new ClientError('configuration_mutation_pending');
    if (this.entries.size >= 128) {
      const terminal = [...this.entries].find(
        ([, entry]) =>
          ['applied', 'failed'].includes(entry.state.phase) &&
          entry.state.observationId !== observationId,
      );
      if (!terminal) throw new ClientError('configuration_intent_limit');
      this.entries.delete(terminal[0]);
    }
    const input: ModelSettingsRequest = {
      commandId: crypto.randomUUID(),
      expectedStoreId: observed.scope.storeId,
      ...(observed.facts.workspaceId ? { workspaceId: observed.facts.workspaceId } : {}),
      expectedReadSet: structuredClone(observed.configuration.readSet),
      operation: structuredClone(operation),
    };
    const entry: Entry = {
      input,
      scope: { ...observed.scope },
      state: {
        kind: 'settings.models.submission',
        commandId: input.commandId,
        storeId: input.expectedStoreId,
        scope: observed.facts.scope,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        observationId,
        operation: structuredClone(operation),
        phase: 'submitting',
      },
    };
    this.data?.saveConfiguration({ kind: 'model', input: entry.input, state: entry.state });
    this.entries.set(key, entry);
    this.notify();
    entry.promise = this.client
      .updateModelSettings(entry.state.scope, input)
      .then((receipt) => {
        this.apply(entry, receipt);
        this.data?.saveConfiguration({ kind: 'model', input: entry.input, state: entry.state });
        return structuredClone(entry.state);
      })
      .catch((error: unknown) => {
        const status = (error as { status?: number })?.status;
        entry.state.phase =
          status !== undefined && status >= 400 && status < 500 ? 'failed' : 'unknown';
        entry.state.error = code(error);
        this.data?.saveConfiguration({ kind: 'model', input: entry.input, state: entry.state });
        throw error;
      })
      .finally(() => {
        entry.promise = undefined;
        this.notify();
      });
    return entry.promise;
  }
  private apply(entry: Entry, receipt: HostMutation) {
    const { input, state } = entry,
      marker = receipt.modelSettings;
    if (
      receipt.commandId !== input.commandId ||
      receipt.originStoreId !== input.expectedStoreId ||
      receipt.kind !== 'model_settings.update' ||
      receipt.scope !== state.scope ||
      receipt.workspaceId !== input.workspaceId ||
      !marker ||
      receipt.ifMatch !==
        (state.scope === 'user'
          ? input.expectedReadSet.userEtag
          : input.expectedReadSet.workspaceEtag) ||
      Object.keys(input.expectedReadSet).some(
        (key) =>
          marker.expectedReadSet[key as keyof typeof input.expectedReadSet] !==
          input.expectedReadSet[key as keyof typeof input.expectedReadSet],
      ) ||
      canonicalModelBody(marker.operation) !== canonicalModelBody(input.operation)
    )
      throw new ClientError('network_outcome_unknown');
    const status = receipt.receipt as Record<string, unknown>;
    const proof = status.postReadSet;
    if (proof !== undefined) {
      if (
        receipt.state !== 'applied' ||
        status.status !== 'applied' ||
        !proof ||
        typeof proof !== 'object' ||
        Array.isArray(proof)
      )
        throw new ClientError('network_outcome_unknown');
      const fields = proof as Record<string, unknown>;
      if (
        Object.keys(fields).sort().join(',') !==
          'effectiveDigest,explicitDigest,userEtag,workspaceEtag' ||
        ['effectiveDigest', 'explicitDigest', 'userEtag'].some(
          (key) => typeof fields[key] !== 'string' || !/^[a-f0-9]{64}$/.test(fields[key] as string),
        ) ||
        fields.userEtag !== status.etag ||
        fields.explicitDigest !== input.expectedReadSet.explicitDigest ||
        (state.scope === 'user'
          ? fields.workspaceEtag !== null
          : typeof fields.workspaceEtag !== 'string' ||
            !/^[a-f0-9]{64}$/.test(fields.workspaceEtag))
      )
        throw new ClientError('network_outcome_unknown');
      entry.postReadSet = structuredClone(fields) as NonNullable<ModelSettingsView['readSet']>;
    } else entry.postReadSet = undefined;
    state.phase =
      receipt.state === 'applied' ? 'applied' : receipt.state === 'failed' ? 'failed' : 'unknown';
    state.error = receipt.state === 'failed' ? code(receipt.receipt) : undefined;
  }
  lookup(commandId: string) {
    const entry = [...this.entries.values()].find(({ state }) => state.commandId === commandId);
    if (!entry) throw new ClientError('configuration_intent_missing');
    if (entry.promise) return entry.promise;
    // Once the original terminal receipt has been verified and the durable
    // pending row removed, a duplicate lookup is a local read, not a second
    // persistence transaction. Otherwise it can reopen a settled settings gate.
    if (entry.state.phase === 'applied' || entry.state.phase === 'failed')
      return Promise.resolve(structuredClone(entry.state));
    entry.promise = this.client
      .getHostMutation(commandId, { storeId: entry.input.expectedStoreId })
      .then((receipt) => {
        this.apply(entry, receipt);
        this.data?.saveConfiguration({ kind: 'model', input: entry.input, state: entry.state });
        return structuredClone(entry.state);
      })
      .catch((error: unknown) => {
        entry.state.phase = 'unknown';
        entry.state.error = code(error);
        throw error;
      })
      .finally(() => {
        entry.promise = undefined;
        this.notify();
      });
    return entry.promise;
  }
}
