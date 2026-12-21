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
    const receipt = await f.client.updateProviderSettings(await f.input('existing-add', operation));
    expect(receipt).toMatchObject({ state: 'applied', providerSettings: { operation } });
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
  const secret = 'hot-discovery-key';
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      requests++;
      expect(request.headers.get('authorization')).toBe(`Bearer ${secret}`);
      return Response.json({ data: [{ id: 'alpha' }, { id: 'beta' }] });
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
      operation: { ...operation, modelNames: result.modelNames },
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
  } finally {
    provider.stop(true);
    await f.close();
  }
});
