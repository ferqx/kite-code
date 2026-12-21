import { expect, test } from 'bun:test';
import {
  type AgentClient,
  ClientError,
  type HostMutation,
  type ProviderDiscoveryRequest,
  type ProviderSettingsRequest,
  type ProviderSettingsView,
} from '@kite-ai/client';
import { NativeConfiguration } from '../electron/configuration';
import { decodeNativeRequest } from '../electron/native-ipc';
import { NativeProviderSettings } from '../electron/provider-settings';
import { ScheduledTaskRunner } from '../electron/scheduled-task-runner';
import { memoryPrivateData } from './private-data.fixture';
import { fakeClient, fixture as scheduledFixture } from './scheduled-task-runner/fixture';

const view: ProviderSettingsView = {
  storeId: 'store',
  readSet: {
    userEtag: 'a'.repeat(64),
    workspaceEtag: null,
    explicitDigest: 'b'.repeat(64),
    effectiveDigest: 'c'.repeat(64),
  },
  errors: [],
  providers: [
    {
      id: 'openai',
      label: 'OpenAI',
      defaultBaseURL: 'https://api.openai.com/v1',
      requiresCredential: true,
      connections: [],
    },
    {
      id: 'deepseek',
      label: 'DeepSeek',
      defaultBaseURL: 'https://api.deepseek.com',
      requiresCredential: true,
      connections: [],
    },
    {
      id: 'compatible',
      label: 'OpenAI-compatible',
      defaultBaseURL: '',
      requiresCredential: false,
      connections: [],
    },
    {
      id: 'ollama',
      label: 'Ollama',
      defaultBaseURL: 'http://localhost:11434/v1',
      requiresCredential: false,
      connections: [],
    },
    {
      id: 'codex',
      label: 'ChatGPT / Codex',
      defaultBaseURL: 'https://chatgpt.com/backend-api/codex',
      requiresCredential: false,
      connections: [],
    },
  ],
};
const operation: ProviderSettingsRequest['operation'] = {
  provider: 'openai',
  protocol: 'responses',
  connectionId: null,
  baseURL: 'https://api.openai.com/v1',
  modelNames: ['actual-雪🙂'],
  credential: 'replace',
};
function receipt(input: ProviderSettingsRequest): HostMutation {
  return {
    commandId: input.commandId,
    originStoreId: input.expectedStoreId,
    scope: 'user',
    ifMatch: input.expectedReadSet.userEtag,
    kind: 'provider_settings.update',
    providerSettings: { expectedReadSet: input.expectedReadSet, operation: input.operation },
    state: 'applied',
    receipt: {
      status: 'applied',
      etag: 'd'.repeat(64),
      credentialState: 'stored',
      configurationState: 'published',
      opaqueRef: 'credential:00000000-0000-0000-0000-000000000001',
    },
  };
}
async function rejection(work: Promise<unknown>, code: string) {
  let error: unknown;
  try {
    await work;
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code });
}

test('Native directory discovery uses the observed Store and cancels only the matching read', async () => {
  const reads: { input: ProviderDiscoveryRequest; signal: AbortSignal; finish: () => void }[] = [];
  const data = memoryPrivateData();
  const reader = new NativeProviderSettings(
    {
      getProviderSettings: async () => view,
      discoverProviderSettings: (
        input: ProviderDiscoveryRequest,
        { signal }: { signal: AbortSignal },
      ) =>
        new Promise((resolve) => {
          reads.push({
            input,
            signal,
            finish: () => resolve({ modelNames: ['remote-model'], secret: 'private' }),
          });
        }),
    } as unknown as AgentClient,
    () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
    () => {},
    data,
  );
  const facts = await reader.read();
  const request = {
    method: 'settings.providers.discover' as const,
    generation: 1,
    observationId: facts.observationId,
    readId: 'first',
    operation: {
      provider: 'openai' as const,
      baseURL: 'https://api.openai.com/v1',
      connectionId: null,
      credential: 'replace' as const,
    },
    secret: 'fixture-key',
  };
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(() =>
    decodeNativeRequest({ ...request, operation: { ...request.operation, modelNames: [] } }),
  ).toThrow('invalid_native_request');
  expect(() => decodeNativeRequest({ ...request, expectedStoreId: 'foreign' })).toThrow(
    'invalid_native_request',
  );
  await rejection(
    reader.discover(0, 'stale', request.operation, request.secret),
    'configuration_observation_changed',
  );
  const first = reader.discover(facts.observationId, 'first', request.operation, request.secret);
  const second = reader.discover(facts.observationId, 'second', request.operation, request.secret);
  expect(reads[0]!.signal.aborted).toBe(true);
  reader.cancelDiscovery('first');
  expect(reads[1]!.signal.aborted).toBe(false);
  expect(reads[1]!.input).toEqual({
    expectedStoreId: view.storeId,
    expectedReadSet: view.readSet!,
    operation: request.operation,
    secret: request.secret,
  });
  reads[0]!.finish();
  reads[1]!.finish();
  await rejection(first, 'provider_discovery_cancelled');
  expect(await second).toEqual({
    kind: 'settings.providers.directory',
    modelNames: ['remote-model'],
  });
  expect(data.configurations()).toEqual([]);
  expect(reader.submissions).toEqual([]);
});

test('provider saves can carry preferences for exact, distinct added model names', () => {
  const row = { name: operation.modelNames[0]!, enabled: true, contextWindowTokens: 204800 };
  const save = {
    method: 'settings.providers.save' as const,
    generation: 1,
    observationId: 1,
    secret: 'test-only',
    operation: { ...operation, initialModelSettings: [row] },
  };
  expect(decodeNativeRequest(save)).toEqual(save);
  const existing = {
    ...save,
    operation: { ...save.operation, connectionId: 'c'.repeat(64) },
  };
  expect(decodeNativeRequest(existing)).toEqual(existing);
  const change = { modelId: 'model-active', enabled: false, contextWindowTokens: null };
  const mixed = {
    ...existing,
    operation: {
      ...existing.operation,
      kind: 'upsert' as const,
      modelChanges: [change],
      effortChoices: ['high' as const],
    },
  };
  expect(decodeNativeRequest(mixed)).toEqual(mixed);
  for (const invalid of [
    { modelChanges: [change, change] },
    { modelChanges: [{ modelId: 'only' }] },
    { effortChoices: ['low', 'low'] },
    { connectionId: null },
    { modelChanges: [{ ...change, secret: 'extra' }] },
  ]) {
    expect(() =>
      decodeNativeRequest({ ...mixed, operation: { ...mixed.operation, ...invalid } }),
    ).toThrow('invalid_native_request');
  }
  for (const op of [
    [],
    [row, row],
    [{ ...row, name: 'absent' }],
    [{ ...row, enabled: 1 }],
    [{ ...row, contextWindowTokens: -1 }],
    [{ ...row, reasoningEffort: 'high' }],
    [{ ...row, opaqueRef: 'private' }],
  ].map((initialModelSettings) => ({ ...operation, initialModelSettings })))
    expect(() => decodeNativeRequest({ ...save, operation: op })).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({
      ...save,
      method: 'settings.providers.discover',
      readId: crypto.randomUUID(),
    }),
  ).toThrow('invalid_native_request');
});

test('provider saves can remove exact existing model names without re-adding them', () => {
  const remove: ProviderSettingsRequest['operation'] = {
    ...operation,
    connectionId: 'c'.repeat(64),
    modelNames: [],
    removeModelNames: [operation.modelNames[0]!],
    credential: 'none',
  };
  const save = {
    method: 'settings.providers.save' as const,
    generation: 1,
    observationId: 1,
    operation: remove,
  };
  expect(decodeNativeRequest(save)).toEqual(save);
  for (const invalid of [
    { ...remove, kind: 'remove' as const },
    { ...remove, connectionId: null },
    { ...remove, removeModelNames: [] },
    { ...remove, removeModelNames: [remove.modelNames[0]!, remove.modelNames[0]!] },
    { ...remove, modelNames: [remove.modelNames[0]!] },
    { ...remove, removeModelNames: ['  padded  '] },
    { ...remove, removeModelNames: ['line\nbreak'] },
    { ...remove, removeModelNames: [1] },
  ] as unknown as ProviderSettingsRequest['operation'][])
    expect(() => decodeNativeRequest({ ...save, operation: invalid })).toThrow(
      'invalid_native_request',
    );
  expect(() =>
    decodeNativeRequest({
      ...save,
      method: 'settings.providers.discover',
      readId: crypto.randomUUID(),
    }),
  ).toThrow('invalid_native_request');
});

test('Native Provider exposes only safe facts and its closed IPC cannot inject vault, file or Store authority', async () => {
  const reader = new NativeProviderSettings(
    {
      getProviderSettings: async () => ({
        ...view,
        secret: 'never-render',
        providers: view.providers.map((provider) => ({
          ...provider,
          credentialRef: 'never-render',
        })),
      }),
    } as unknown as AgentClient,
    () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
    () => {},
  );
  const facts = await reader.read();
  expect(facts.providers).toHaveLength(5);
  expect(
    decodeNativeRequest({
      method: 'settings.providers.save',
      generation: 1,
      observationId: 1,
      operation,
      secret: 'hot-key',
    }),
  ).toMatchObject({ operation: { protocol: 'responses' } });
  for (const protocol of ['automatic', null, ['responses']])
    expect(() =>
      decodeNativeRequest({
        method: 'settings.providers.save',
        generation: 1,
        observationId: 1,
        operation: { ...operation, protocol },
        secret: 'hot-key',
      }),
    ).toThrow('invalid_native_request');
  for (const provider of ['deepseek', 'ollama'])
    expect(
      decodeNativeRequest({
        method: 'settings.providers.save',
        generation: 1,
        observationId: 1,
        operation: { ...operation, provider },
        secret: 'hot-key',
      }),
    ).toMatchObject({ operation: { provider, protocol: 'responses' } });
  expect(JSON.stringify(facts)).not.toContain('never-render');
  expect(JSON.stringify(facts)).not.toContain('explicitDigest');
  reader.cancelRead();
  for (const extra of [
    { expectedStoreId: 'foreign' },
    { credentialRef: 'credential:00000000-0000-0000-0000-000000000001' },
    { path: '/private/config' },
  ]) {
    expect(() =>
      decodeNativeRequest({
        method: 'settings.providers.save',
        generation: 1,
        observationId: 1,
        operation,
        secret: 'hot-key',
        ...extra,
      }),
    ).toThrow('invalid_native_request');
  }
  expect(() =>
    decodeNativeRequest({
      method: 'settings.providers.save',
      generation: 1,
      observationId: 1,
      operation: { ...operation, hidden: true },
      secret: 'hot-key',
    }),
  ).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({
      method: 'settings.providers.save',
      generation: 1,
      observationId: 1,
      operation: { ...operation, credential: 'none' },
      secret: 'hot-key',
    }),
  ).toThrow('invalid_native_request');
  expect(() =>
    reader.submit(
      facts.observationId,
      { ...operation, baseURL: 'https://provider.invalid/v1?key=hidden' },
      'hot-key',
    ),
  ).toThrow('invalid_provider_endpoint');
});

test('Native local Codex facts stay read-only and cannot submit a manual credential or endpoint', async () => {
  const source = structuredClone(view);
  source.providers.find((provider) => provider.id === 'codex')!.connections = [
    {
      id: 'e'.repeat(64),
      name: 'ChatGPT / Codex（本机）',
      baseURL: 'https://chatgpt.com/backend-api/codex',
      protocol: 'responses',
      hasCredential: true,
      modelNames: ['fixture-codex-model'],
      modelIds: ['local-codex-model'],
      defaultModelIds: [],
      // Main enforces source ownership even if malformed facts claim the source is writable.
      canWrite: true,
    },
  ];
  let writes = 0;
  const reader = new NativeProviderSettings(
    {
      getProviderSettings: async () => structuredClone(source),
      updateProviderSettings: async () => {
        writes++;
        throw Error('unexpected_codex_write');
      },
    } as unknown as AgentClient,
    () => ({ generation: 1, selection: 1, storeId: 'store', sessionId: 's' }),
    () => {},
  );
  const facts = await reader.read();
  const codex = facts.providers.find((provider) => provider.id === 'codex')!;
  expect(codex.connections[0]).toMatchObject({
    protocol: 'responses',
    canWrite: false,
    modelNames: ['fixture-codex-model'],
  });
  const intent: ProviderSettingsRequest['operation'] = {
    provider: 'codex',
    protocol: 'responses',
    connectionId: codex.connections[0]!.id,
    baseURL: 'https://chatgpt.com/backend-api/codex',
    modelNames: ['fixture-codex-model'],
    credential: 'none',
  };
  expect(
    decodeNativeRequest({
      method: 'settings.providers.save',
      generation: 1,
      observationId: facts.observationId,
      operation: intent,
    }),
  ).toMatchObject({ operation: { provider: 'codex', protocol: 'responses' } });
  for (const protocol of [undefined, 'chat-completions'])
    expect(() =>
      decodeNativeRequest({
        method: 'settings.providers.save',
        generation: 1,
        observationId: facts.observationId,
        operation: { ...intent, protocol },
      }),
    ).toThrow('invalid_native_request');
  for (const edit of [
    intent,
    { ...intent, baseURL: 'https://other.invalid/v1' },
    { ...intent, kind: 'remove' as const, modelNames: [] },
  ])
    expect(() => reader.submit(facts.observationId, edit)).toThrow('provider_settings_override');
  expect(() =>
    reader.submit(facts.observationId, { ...intent, credential: 'replace' }, 'fixture-private'),
  ).toThrow('provider_settings_override');
  expect(writes).toBe(0);
});

test('Native one hot Provider POST persists non-secret original intent first; cold recovery only GETs it and blocks competing model saves', async () => {
  const data = memoryPrivateData();
  let scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' };
  const writes: ProviderSettingsRequest[] = [],
    gets: unknown[] = [];
  let reject!: (error: Error) => void;
  const transport = new Promise<HostMutation>((_, no) => {
    reject = no;
  });
  let foreignReceipt = true;
  const client = {
    serverInfo: { capabilities: ['configuration_management'] },
    getProviderSettings: async () => structuredClone(view),
    getModelSettings: async () => ({
      storeId: 'store',
      scope: 'user',
      readSet: view.readSet,
      defaultModelId: 'a',
      models: [
        { id: 'a', enabled: true, configured: true, diagnostics: [] },
        { id: 'b', enabled: true, configured: true, diagnostics: [] },
      ],
      errors: [],
    }),
    updateProviderSettings: (input: ProviderSettingsRequest) => {
      expect(data.configurations()[0]?.input.commandId).toBe(input.commandId);
      expect(data.configurations()[0]?.state.phase).toBe('submitting');
      expect(JSON.stringify(data.configurations())).not.toContain('hot-key');
      expect(JSON.stringify(data.configurations())).not.toContain('"secret"');
      writes.push(structuredClone(input));
      return transport;
    },
    getHostMutation: async (commandId: string, options: unknown) => {
      gets.push({ commandId, options });
      return { ...receipt(writes[0]!), ...(foreignReceipt ? { originStoreId: 'foreign' } : {}) };
    },
  } as unknown as AgentClient;
  const reader = new NativeProviderSettings(
    client,
    () => scope,
    () => {},
    data,
  );
  const facts = await reader.read();
  reader.cancelRead(); // Closing/reopening the form keeps the same still-valid observation.
  const mutableOperation = structuredClone(operation);
  const first = reader.submit(facts.observationId, mutableOperation, 'hot-key');
  expect(reader.submit(facts.observationId, mutableOperation, 'hot-key')).toBe(first);
  mutableOperation.modelNames[0] = 'later-edit';
  expect(writes[0]?.operation.modelNames).toEqual(operation.modelNames);
  expect(writes).toHaveLength(1);
  const models = new NativeConfiguration(
    client,
    () => scope,
    () => {},
    data,
  );
  const modelFacts = await models.read();
  expect(() => models.submit(modelFacts.observationId, { kind: 'default', modelId: 'b' })).toThrow(
    'configuration_mutation_pending',
  );
  reject(new ClientError('network_outcome_unknown'));
  await rejection(first, 'network_outcome_unknown');
  expect(data.configurations()[0]?.state.phase).toBe('unknown');
  scope = { ...scope, generation: 2, selection: 2, storeId: 'other-store', sessionId: 'other' };
  reader.release();
  const cold = new NativeProviderSettings(
    client,
    () => scope,
    () => {},
    data,
  );
  expect(cold.submissions[0]?.phase).toBe('unknown');
  expect(gets).toHaveLength(0);
  const commandId = writes[0]!.commandId;
  await rejection(cold.lookup(commandId), 'network_outcome_unknown');
  expect(data.configurations()).toHaveLength(1);
  foreignReceipt = false;
  expect(await cold.lookup(commandId)).toMatchObject({
    phase: 'applied',
    storeId: 'store',
    credentialState: 'stored',
    configurationState: 'published',
  });
  expect(data.configurations()).toHaveLength(0);
  expect(gets).toEqual(
    Array.from({ length: 2 }, () => ({ commandId, options: { storeId: 'store' } })),
  );
  expect(writes).toHaveLength(1);
  expect(JSON.stringify(cold.submissions)).not.toContain('credential:');
  expect(JSON.stringify(cold.submissions)).not.toContain('hot-key');
});

test('Native Provider retains separate known credential/config outcomes and refuses to POST when private intent persistence fails', async () => {
  const scope = { generation: 1, selection: 1, storeId: 'store', sessionId: 's' };
  let writes = 0;
  const client = {
    getProviderSettings: async () => structuredClone(view),
    updateProviderSettings: async (input: ProviderSettingsRequest) => {
      writes++;
      return {
        ...receipt(input),
        state: 'failed',
        receipt: {
          status: 'failed',
          code: 'configuration_read_set_conflict',
          credentialState: 'stored',
          configurationState: 'not_attempted',
          opaqueRef: 'credential:00000000-0000-0000-0000-000000000001',
        },
      };
    },
  } as unknown as AgentClient;
  const data = memoryPrivateData(),
    reader = new NativeProviderSettings(
      client,
      () => scope,
      () => {},
      data,
    );
  const facts = await reader.read();
  expect(await reader.submit(facts.observationId, operation, 'hot-key')).toMatchObject({
    phase: 'failed',
    credentialState: 'stored',
    configurationState: 'not_attempted',
    error: 'configuration_read_set_conflict',
  });
  expect(data.configurations()).toHaveLength(0);
  expect(JSON.stringify(reader.submissions)).not.toContain('credential:');
  const broken = new NativeProviderSettings(
    client,
    () => scope,
    () => {},
    {
      ...memoryPrivateData(),
      saveConfiguration() {
        throw new ClientError('configuration_storage_unavailable');
      },
    },
  );
  const observed = await broken.read();
  expect(() => broken.submit(observed.observationId, operation, 'hot-key')).toThrow(
    'configuration_storage_unavailable',
  );
  expect(writes).toBe(1);
});

test('Native Provider model deletion unbinds only affected tasks and rejects unknown names before removing one route', async () => {
  const data = memoryPrivateData();
  const currentView = structuredClone(view);
  const connection = {
    id: 'e'.repeat(64),
    name: 'Local daily models',
    baseURL: 'http://localhost:11434/v1',
    protocol: 'chat-completions' as const,
    hasCredential: false,
    modelNames: ['local', 'other'],
    modelIds: ['local-model', 'other-model'],
    defaultModelIds: [] as string[],
    roleModelIds: [] as string[],
    canWrite: true,
  };
  currentView.providers.find((p) => p.id === 'ollama')!.connections.push(connection);
  const writes: ProviderSettingsRequest[] = [];
  const manager = new NativeProviderSettings(
    {
      getProviderSettings: async () => structuredClone(currentView),
      updateProviderSettings: async (input: ProviderSettingsRequest) => {
        writes.push(input);
        return {
          ...receipt(input),
          receipt: {
            status: 'applied',
            credentialState: 'unchanged',
            configurationState: 'published',
          },
        };
      },
    } as unknown as AgentClient,
    () => ({ generation: 1, selection: 1, storeId: 'store' }),
    () => {},
    data,
  );
  const remove: ProviderSettingsRequest['operation'] = {
    kind: 'upsert',
    provider: 'ollama',
    connectionId: connection.id,
    baseURL: connection.baseURL,
    protocol: 'chat-completions',
    modelNames: [],
    removeModelNames: ['local'],
    credential: 'none',
  };
  let facts = await manager.read();
  expect(() =>
    manager.submit(facts.observationId, { ...remove, removeModelNames: ['missing'] }),
  ).toThrow('provider_settings_override');
  for (const invalid of [
    { ...remove, kind: 'remove' as const },
    { ...remove, modelNames: ['local'] },
    { ...remove, removeModelNames: ['local', 'local'] },
    { ...remove, removeModelNames: [' local '] },
  ])
    expect(() => manager.submit(facts.observationId, invalid)).toThrow('invalid_request');
  connection.defaultModelIds = ['local-model'];
  const roleTask = data.saveScheduledTask({
    name: 'Morning report',
    storeId: 'store',
    workspaceId: 'work',
    modelId: 'local-model',
    prompt: 'test-only',
    enabled: false,
    schedule: { frequency: 'daily', time: '09:00', timeZone: 'UTC' },
  });
  connection.roleModelIds = ['local-model'];
  facts = await manager.read();
  const rename = {
    ...remove,
    removeModelNames: undefined,
    modelChanges: [{ modelId: 'local-model', newName: 'local-next' }],
  };
  expect(() => manager.submit(facts.observationId, rename)).toThrow(
    'provider_scheduled_model_in_use',
  );
  const removeOther = { ...remove, removeModelNames: ['other'] };
  expect(await manager.submit(facts.observationId, removeOther)).toMatchObject({
    phase: 'applied',
    credentialState: 'unchanged',
    configurationState: 'published',
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toHaveProperty('secret');
  expect(writes[0]?.operation).toEqual(removeOther);
  expect(data.scheduledTasks()).toEqual([roleTask]);
  facts = await manager.read();
  expect(await manager.submit(facts.observationId, remove)).toMatchObject({ phase: 'applied' });
  expect(data.scheduledTasks()[0]).toMatchObject({
    id: roleTask.id,
    modelId: '',
    enabled: false,
    nextRunAt: null,
  });
});

test('provider deletion preserves rebound tasks and unfinished run snapshots without sending secrets', async () => {
  const data = memoryPrivateData();
  const currentView = structuredClone(view);
  const connection = {
    id: 'e'.repeat(64),
    name: 'Local daily models',
    baseURL: 'http://localhost:11434/v1',
    protocol: 'chat-completions' as const,
    hasCredential: false,
    modelNames: ['local'],
    modelIds: ['local-model'],
    defaultModelIds: [] as string[],
    canWrite: true,
  };
  currentView.providers.find((p) => p.id === 'ollama')!.connections.push(connection);
  const writes: ProviderSettingsRequest[] = [];
  const manager = new NativeProviderSettings(
    {
      getProviderSettings: async () => structuredClone(currentView),
      updateProviderSettings: async (input: ProviderSettingsRequest) => {
        writes.push(input);
        return {
          ...receipt(input),
          receipt: {
            status: 'applied',
            credentialState: 'unchanged',
            configurationState: 'published',
          },
        };
      },
    } as unknown as AgentClient,
    () => ({ generation: 1, selection: 1, storeId: 'store' }),
    () => {},
    data,
  );
  const remove: ProviderSettingsRequest['operation'] = {
    kind: 'remove',
    provider: 'ollama',
    connectionId: connection.id,
    baseURL: connection.baseURL,
    modelNames: [],
    credential: 'none',
  };
  let facts = await manager.read();
  expect(facts.providers[3]!.connections[0]).toMatchObject({
    name: connection.name,
    scheduledTaskNames: [],
  });
  const confirmation = {
    method: 'settings.providers.remove.confirm',
    generation: 1,
    observationId: facts.observationId,
    provider: 'ollama',
    connectionId: connection.id,
  } as const;
  expect(decodeNativeRequest(confirmation)).toEqual(confirmation);
  expect(() => decodeNativeRequest({ ...confirmation, modelCount: 99 })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...confirmation, provider: 'codex' })).toThrow(
    'invalid_native_request',
  );
  expect(manager.removalSummary(facts.observationId, 'ollama', connection.id)).toEqual({
    label: connection.name,
    modelCount: 1,
  });
  const task = data.saveScheduledTask({
    name: 'Morning report',
    storeId: 'store',
    workspaceId: 'work',
    modelId: 'local-model',
    prompt: 'test-only',
    enabled: false,
    schedule: { frequency: 'daily', time: '09:00', timeZone: 'UTC' },
  });
  expect(
    manager.removalSummary(facts.observationId, 'ollama', connection.id, true).modelCount,
  ).toBe(1);
  facts = await manager.read();
  expect(() =>
    manager.removalSummary(confirmation.observationId, 'ollama', connection.id, true),
  ).toThrow('configuration_observation_changed');
  expect(facts.providers[3]!.connections[0]?.scheduledTaskNames).toEqual(['Morning report']);
  const run = data.claimScheduledTask(task.id, Date.now(), { manual: true, storeId: 'store' })!;
  data.saveScheduledTask({
    id: task.id,
    name: task.name,
    storeId: task.storeId,
    workspaceId: task.workspaceId,
    modelId: 'other-model',
    prompt: task.prompt,
    enabled: false,
    schedule: task.schedule,
  });
  connection.defaultModelIds = ['local-model'];
  facts = await manager.read();
  expect(
    manager.removalSummary(facts.observationId, 'ollama', connection.id, true).modelCount,
  ).toBe(1);
  expect(() => manager.submit(facts.observationId, remove, 'must-never-transmit')).toThrow(
    'invalid_request',
  );
  expect(await manager.submit(facts.observationId, remove)).toMatchObject({
    phase: 'applied',
    credentialState: 'unchanged',
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).not.toHaveProperty('secret');
  expect(writes[0]?.operation).toEqual(remove);
  expect(data.scheduledTasks()[0]?.modelId).toBe('other-model');
  expect(data.scheduledTaskRuns()[0]).toEqual(run);
});

test('Native Provider delete persists its original identity, locks scheduling on unknown and cold lookup sends no second mutation', async () => {
  const data = memoryPrivateData();
  const currentView = structuredClone(view);
  currentView.providers[3]!.connections.push({
    id: 'e'.repeat(64),
    name: 'Local',
    baseURL: 'http://localhost:11434/v1',
    protocol: 'chat-completions',
    hasCredential: false,
    modelNames: ['local'],
    modelIds: ['local-model'],
    defaultModelIds: [],
    canWrite: true,
  });
  const writes: ProviderSettingsRequest[] = [];
  const gets: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = {
    getProviderSettings: async () => structuredClone(currentView),
    updateProviderSettings: async (input: ProviderSettingsRequest) => {
      writes.push(structuredClone(input));
      await gate;
      throw new ClientError('network_outcome_unknown');
    },
    getHostMutation: async (id: string) => {
      gets.push(id);
      return {
        ...receipt(writes[0]!),
        receipt: {
          status: 'applied',
          credentialState: 'unchanged',
          configurationState: 'published',
        },
      };
    },
  } as unknown as AgentClient;
  const scope = () => ({ generation: 1, selection: 1, storeId: 'store' });
  const manager = new NativeProviderSettings(client, scope, () => {}, data);
  const facts = await manager.read();
  const remove: ProviderSettingsRequest['operation'] = {
    kind: 'remove',
    name: 'Local',
    provider: 'ollama',
    connectionId: 'e'.repeat(64),
    baseURL: 'http://localhost:11434/v1',
    modelNames: [],
    credential: 'none',
  };
  expect(
    decodeNativeRequest({
      method: 'settings.providers.save',
      generation: 1,
      observationId: 1,
      operation: remove,
    }),
  ).toMatchObject({ operation: remove });
  for (const operation of [
    { ...remove, connectionId: null },
    { ...remove, credential: 'keep' },
    { ...remove, kind: 'purge' },
    { ...remove, name: 'bad\nname' },
  ])
    expect(() =>
      decodeNativeRequest({
        method: 'settings.providers.save',
        generation: 1,
        observationId: 1,
        operation,
      }),
    ).toThrow('invalid_native_request');
  const bound = data.saveScheduledTask({
    name: 'pending',
    storeId: 'store',
    workspaceId: 'work',
    modelId: 'local-model',
    prompt: 'keep',
    enabled: true,
    reasoningEffort: 'high',
    schedule: { frequency: 'daily', time: '09:00', timeZone: 'UTC' },
  });
  const foreign = data.saveScheduledTask({
    name: 'foreign',
    storeId: 'other',
    workspaceId: 'work',
    modelId: 'local-model',
    prompt: 'foreign',
    enabled: true,
    schedule: bound.schedule,
  });
  const first = manager.submit(facts.observationId, remove);
  expect(manager.submit(facts.observationId, remove)).toBe(first);
  expect(() => manager.assertSchedulingAllowed()).toThrow('configuration_mutation_pending');
  release();
  await rejection(first, 'network_outcome_unknown');
  expect(data.scheduledTasks().find((t) => t.id === bound.id)).toEqual(bound);
  expect(data.configurations()[0]).toMatchObject({ detachModelIds: ['local-model'] });
  const interrupted = new NativeProviderSettings(client, scope, () => {}, {
    ...data,
    detachScheduledModels() {
      throw Error('fixture_write_interrupted');
    },
  });
  await expect(interrupted.lookup(writes[0]!.commandId)).rejects.toThrow(
    'fixture_write_interrupted',
  );
  expect(data.configurations()).toHaveLength(1);
  expect(data.scheduledTasks().find((t) => t.id === bound.id)).toEqual(bound);
  const cold = new NativeProviderSettings(client, scope, () => {}, data);
  expect(() => cold.assertSchedulingAllowed()).toThrow('configuration_mutation_pending');
  expect(gets).toHaveLength(1);
  expect(await cold.lookup(writes[0]!.commandId)).toMatchObject({ phase: 'applied' });
  expect(() => cold.assertSchedulingAllowed()).not.toThrow();
  expect(await cold.lookup(writes[0]!.commandId)).toMatchObject({ phase: 'applied' });
  const detached = data.scheduledTasks().find((t) => t.id === bound.id)!;
  expect(detached).toMatchObject({ modelId: '', enabled: false, nextRunAt: null, prompt: 'keep' });
  expect(detached.reasoningEffort).toBeUndefined();
  expect(data.scheduledTasks().find((t) => t.id === foreign.id)).toEqual(foreign);
  expect(gets).toEqual([writes[0]!.commandId, writes[0]!.commandId]);
  expect(writes).toHaveLength(1);
});

test('known unattempted provider publication releases gate without replaying an uncertain key write', async () => {
  const data = memoryPrivateData();
  const scope = () => ({ generation: 1, selection: 1, storeId: 'store' });
  const writes: ProviderSettingsRequest[] = [];
  const client = {
    getProviderSettings: async () => structuredClone(view),
    updateProviderSettings: async (input: ProviderSettingsRequest) => {
      writes.push(structuredClone(input));
      return writes.length === 1
        ? {
            ...receipt(input),
            state: 'outcome_unknown',
            receipt: {
              status: 'outcome_unknown',
              code: 'credential_unavailable',
              credentialState: 'outcome_unknown',
              configurationState: 'not_attempted',
            },
          }
        : receipt(input);
    },
  } as unknown as AgentClient;
  const reader = new NativeProviderSettings(client, scope, () => {}, data);
  const original = await reader.read();
  expect(await reader.submit(original.observationId, operation, 'synthetic-first')).toMatchObject({
    phase: 'failed',
    error: 'credential_unavailable',
    credentialState: 'outcome_unknown',
    configurationState: 'not_attempted',
  });
  expect(data.configurations()).toHaveLength(0);
  expect(() => reader.submit(original.observationId, operation, 'synthetic-first')).toThrow(
    'configuration_intent_consumed',
  );
  const next = await reader.read();
  expect(await reader.submit(next.observationId, operation, 'synthetic-replacement')).toMatchObject(
    {
      phase: 'applied',
      configurationState: 'published',
    },
  );
  expect(writes).toHaveLength(2);
  expect(writes[0]!.commandId).not.toBe(writes[1]!.commandId);
  expect(JSON.stringify(reader.submissions)).not.toContain('synthetic-');
});

test('provider removal pauses future occurrences while the current run completes on its frozen binding', async () => {
  const f = scheduledFixture();
  const c = fakeClient(f);
  const current = structuredClone(view);
  const connection = {
    id: 'd'.repeat(64),
    baseURL: 'http://localhost:11434/v1',
    hasCredential: false,
    protocol: 'chat-completions' as const,
    modelNames: ['daily'],
    modelIds: ['fixed'],
    canWrite: true,
  };
  current.providers.find((row) => row.id === 'ollama')!.connections.push(connection);
  const writes: ProviderSettingsRequest[] = [];
  const client = Object.assign(c.client, {
    getProviderSettings: async () => structuredClone(current),
    listAllWorkspaces: async () => [{ id: f.task.workspaceId }],
    getModelSettings: async () => ({
      models: [{ id: 'replacement', enabled: true, configured: true }],
    }),
    updateProviderSettings: async (input: ProviderSettingsRequest) => {
      writes.push(input);
      return {
        ...receipt(input),
        receipt: {
          status: 'applied',
          credentialState: 'unchanged',
          configurationState: 'published',
        },
      };
    },
  });
  const runner = new ScheduledTaskRunner(client, f.data, { clock: f.clock, timeZone: () => 'UTC' });
  const manager = new NativeProviderSettings(
    client,
    () => ({ generation: 1, selection: 1, storeId: 'store' }),
    () => {},
    { ...memoryPrivateData(), ...f.data },
  );
  const remove: ProviderSettingsRequest['operation'] = {
    kind: 'remove',
    provider: 'ollama',
    connectionId: connection.id,
    baseURL: connection.baseURL,
    modelNames: [],
    credential: 'none',
  };
  try {
    const facts = await manager.read();
    const attempt = () => manager.submit(facts.observationId, remove);
    runner.start();
    f.advance(60000);
    await runner.tick();
    const run = runner.list().runs[0]!;
    expect(run.status).toBe('waiting');
    const { nextRunAt: _next, createdAt: _created, updatedAt: _updated, ...input } = f.task;
    expect(await attempt()).toMatchObject({ phase: 'applied' });
    expect(runner.list().tasks[0]).toMatchObject({ modelId: '', enabled: false, nextRunAt: null });
    expect(f.data.scheduledTaskRuns()[0]?.task.modelId).toBe('fixed');
    expect(runner.list().runs[0]?.status).toBe('waiting');
    Object.assign(c.runs.get(run.serviceRunId!)!, { status: 'completed', isActive: false });
    await runner.tick();
    expect(runner.list().runs[0]?.status).toBe('completed');
    f.advance(86400000);
    await runner.tick();
    await expect(runner.runNow('task')).rejects.toThrow('scheduled_model_unavailable');
    await expect(runner.toggle('task', true)).rejects.toThrow('scheduled_model_unavailable');
    await runner.save({ ...input, enabled: false, modelId: 'replacement' }, 'update');
    expect(runner.list().tasks[0]).toMatchObject({ modelId: 'replacement', enabled: false });
    await runner.toggle('task', true);
    expect(runner.list().tasks[0]?.enabled).toBe(true);
    expect(writes).toHaveLength(1);
    expect(c.posts).toEqual(['create', 'start']);
  } finally {
    await runner.stop();
    f.db.close();
  }
});

test('failed deletion leaves schedules untouched and uncertain deletion only holds claims on its routes', async () => {
  const f = scheduledFixture();
  const data = { ...memoryPrivateData(), ...f.data };
  const c = fakeClient(f);
  const current = structuredClone(view);
  const connection = {
    id: 'd'.repeat(64),
    baseURL: 'http://localhost:11434/v1',
    protocol: 'chat-completions' as const,
    hasCredential: false,
    modelNames: ['daily'],
    modelIds: ['fixed'],
    canWrite: true,
  };
  current.providers.find((row) => row.id === 'ollama')!.connections.push(connection);
  const gate = Promise.withResolvers<void>();
  const client = Object.assign(c.client, {
    getProviderSettings: async () => structuredClone(current),
    updateProviderSettings: async (input: ProviderSettingsRequest) => {
      await gate.promise;
      return {
        ...receipt(input),
        state: 'failed',
        receipt: {
          status: 'failed',
          code: 'configuration_conflict',
          configurationState: 'not_attempted',
          credentialState: 'unchanged',
        },
      };
    },
  });
  const runner = new ScheduledTaskRunner(client, data, { clock: f.clock, timeZone: () => 'UTC' });
  const manager = new NativeProviderSettings(
    client,
    () => ({ generation: 1, selection: 1, storeId: 'store' }),
    () => {},
    data,
  );
  try {
    const facts = await manager.read();
    const deleting = manager.submit(facts.observationId, {
      kind: 'remove',
      provider: 'ollama',
      connectionId: connection.id,
      baseURL: connection.baseURL,
      modelNames: [],
      credential: 'none',
    });
    runner.start();
    f.advance(60000);
    await runner.tick();
    expect(c.posts).toEqual([]);
    await expect(runner.runNow('task')).rejects.toThrow('configuration_mutation_pending');
    gate.resolve();
    expect(await deleting).toMatchObject({ phase: 'failed' });
    expect(data.scheduledTasks()[0]).toEqual(f.task);
    await runner.tick();
    expect(c.posts).toEqual(['create', 'start']);
  } finally {
    gate.resolve();
    await runner.stop();
    f.db.close();
  }
});
