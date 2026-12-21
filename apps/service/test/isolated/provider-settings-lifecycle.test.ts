import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  providerSettingsFixture as fixture,
  manualProviderOperation as manual,
} from '../fixtures/provider-settings-fixture';

test('an existing connection save applies draft preferences only to newly added model names', async () => {
  const f = await fixture();
  try {
    const endpoint = 'https://local.invalid/v1';
    const conn = manual('compatible', endpoint);
    const create = await f.input('existing-create', {
      ...conn,
      kind: 'upsert',
      name: 'Existing',
      modelNames: ['prior'],
    });
    expect((await f.client.updateProviderSettings(create)).state).toBe('applied');
    const read = () => f.client.getModelSettings('user', { storeId: f.storeId });
    const before = await read();
    const prior = before.models.find((model) => model.model === 'prior')!;
    const operation = {
      ...conn,
      kind: 'upsert' as const,
      connectionId: prior.connectionId!,
      name: 'Existing',
      modelNames: ['prior', 'added'],
      initialModelSettings: [{ name: 'added', enabled: true, contextWindowTokens: 131072 }],
    };
    const original = readFileSync(f.file, 'utf8');
    await expect(
      f.client.updateProviderSettings(
        await f.input('existing-prior-preference', {
          ...operation,
          initialModelSettings: [{ name: 'prior', enabled: false }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(readFileSync(f.file, 'utf8')).toBe(original);
    expect(f.puts).toBe(0);
    const addRequest = await f.input('existing-add', operation);
    const receipt = await f.client.updateProviderSettings(addRequest);
    expect(receipt).toMatchObject({ state: 'applied', providerSettings: { operation } });
    // A lost reply can be replayed with the same command after the draft
    // model becomes an existing row. A different command is stale instead.
    expect(await f.client.updateProviderSettings(addRequest)).toEqual(receipt);
    expect(
      await f.client.updateProviderSettings({
        ...addRequest,
        commandId: 'existing-add-stale',
      }),
    ).toMatchObject({
      state: 'failed',
      receipt: { code: 'configuration_read_set_conflict' },
    });
    const after = await read();
    expect(after.models.find((model) => model.model === 'added')).toMatchObject({
      connectionId: prior.connectionId,
      enabled: true,
      contextWindowTokens: 131072,
    });
    expect(after.models.find((model) => model.id === prior.id)).toMatchObject({
      enabled: prior.enabled,
      contextWindowTokens: prior.contextWindowTokens,
    });
    expect(after.defaultModelId).toBe(after.models.find((m) => m.model === 'added')!.id);
    expect(f.puts).toBe(0);
  } finally {
    await f.close();
  }
}, 25000);

test('public discovery reads the actual provider once, writes no credential/configuration/mutation, then publishes exact discovered names without another RPC', async () => {
  const f = await fixture();
  let requests = 0;
  let catalogue = ['alpha', 'beta'];
  const secret = 'hot-discovery-key';
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      requests++;
      expect(request.headers.get('authorization')).toBe(`Bearer ${secret}`);
      return Response.json({ data: catalogue.map((id) => ({ id })) });
    },
  });
  try {
    const beforeFile = readFileSync(f.file, 'utf8');
    const beforeCursor = (await f.runtime.getMetadata()).lastChangeCursor;
    const expectedReadSet = (await f.client.getProviderSettings({ storeId: f.storeId })).readSet!;
    const operation = {
      provider: 'compatible' as const,
      connectionId: null,
      baseURL: `${provider.url.origin}/v1`,
      credential: 'replace' as const,
    };
    const result = await f.client.discoverProviderSettings({
      expectedStoreId: f.storeId,
      expectedReadSet,
      operation,
      secret,
    });
    expect(result.modelNames).toEqual(['alpha', 'beta']);
    expect(result.storeId).toBe(f.storeId);
    expect(result.readSet).toEqual(expectedReadSet);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(readFileSync(f.file, 'utf8')).toBe(beforeFile);
    expect((await f.runtime.getMetadata()).lastChangeCursor).toBe(beforeCursor);
    expect(f.puts).toBe(0);
    expect(f.keys.size).toBe(0);
    expect(requests).toBe(1);
    const saved = await f.client.updateProviderSettings({
      expectedStoreId: f.storeId,
      expectedReadSet,
      commandId: 'publish-discovered',
      operation: {
        ...operation,
        modelNames: result.modelNames,
        initialModelSettings: [{ name: 'alpha', enabled: true, contextWindowTokens: 131072 }],
      },
      secret,
    });
    expect(saved.state).toBe('applied');
    expect(requests).toBe(1);
    expect(f.puts).toBe(1);
    expect(readFileSync(f.file, 'utf8')).toContain('alpha');
    expect(readFileSync(f.file, 'utf8')).toContain('beta');
    expect(readFileSync(f.file, 'utf8')).not.toContain(secret);
    const current = await f.client.getProviderSettings({ storeId: f.storeId });
    const connection = current.providers.find((entry) => entry.id === 'compatible')!
      .connections[0]!;
    const keep = {
      expectedStoreId: f.storeId,
      expectedReadSet: current.readSet!,
      operation: {
        provider: 'compatible' as const,
        connectionId: connection.id,
        baseURL: connection.baseURL,
        credential: 'keep' as const,
      },
    };
    expect((await f.client.discoverProviderSettings(keep)).modelNames).toEqual(['alpha', 'beta']);
    expect(requests).toBe(2);
    expect(f.puts).toBe(1);
    await expect(
      f.client.discoverProviderSettings({
        ...keep,
        operation: { ...keep.operation, baseURL: `${provider.url.origin}/different-endpoint` },
      }),
    ).rejects.toMatchObject({ code: 'provider_discovery_endpoint_mismatch' });
    expect(requests).toBe(2);
    const read = () => f.client.getModelSettings('user', { storeId: f.storeId });
    const initial = await read();
    const alpha = initial.models.find((row) => row.model === 'alpha')!;
    const beta = initial.models.find((row) => row.model === 'beta')!;
    expect(alpha).toMatchObject({ enabled: true, contextWindowTokens: 131072 });
    expect(beta.enabled).toBe(false);
    await f.client.updateModelSettings('user', {
      commandId: 'preserve-alpha-effort',
      expectedStoreId: f.storeId,
      expectedReadSet: initial.readSet!,
      operation: { kind: 'effort', modelId: alpha.id, reasoningEffort: 'high' },
    });
    // A provider may temporarily omit a known model; refresh only appends
    // candidates. Existing route IDs, options, and explicit switches persist.
    catalogue = ['beta', 'gamma'];
    const fresh = (await f.client.getProviderSettings({ storeId: f.storeId })).readSet!;
    const refreshed = await f.client.discoverProviderSettings({
      ...keep,
      expectedReadSet: fresh,
    });
    expect(refreshed.modelNames).toEqual(['beta', 'gamma']);
    expect(requests).toBe(3);
    const refreshRequest = {
      ...keep,
      expectedReadSet: refreshed.readSet,
      commandId: 'publish-refresh',
      operation: {
        ...keep.operation,
        modelNames: refreshed.modelNames,
        initialModelSettings: [{ name: 'gamma', enabled: true }],
      },
    };
    const refresh = await f.client.updateProviderSettings(refreshRequest);
    expect(refresh.state).toBe('applied');
    expect(await f.client.updateProviderSettings(refreshRequest)).toEqual(refresh);
    expect(requests).toBe(3);
    expect(f.puts).toBe(1);
    const after = await read();
    expect(after.models.map((row) => row.model).sort()).toEqual(['alpha', 'beta', 'gamma']);
    expect(after.models.find((row) => row.id === alpha.id)).toMatchObject({
      enabled: true,
      contextWindowTokens: 131072,
      reasoningEffort: 'high',
    });
    expect(after.models.find((row) => row.id === beta.id)?.enabled).toBe(false);
    expect(after.models.find((row) => row.model === 'gamma')?.enabled).toBe(true);
    expect(after.defaultModelId).toBe(initial.defaultModelId);
    const enable = await f.client.updateModelSettings('user', {
      commandId: 'enable-beta',
      expectedStoreId: f.storeId,
      expectedReadSet: after.readSet!,
      operation: { kind: 'enabled', modelId: beta.id, enabled: true },
    });
    const enabled = await read();
    expect(enable.receipt).toMatchObject({ postReadSet: enabled.readSet });
    expect(
      enabled.models
        .filter((row) => row.enabled)
        .map((row) => row.model)
        .sort(),
    ).toEqual(['alpha', 'beta', 'gamma']);
    expect(f.puts).toBe(1);
    expect(requests).toBe(3);
  } finally {
    provider.stop(true);
    await f.close();
  }
});
