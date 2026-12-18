import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  createCredentialVault,
  createTemporaryCredentialBackend,
  type OwnedCredentialScope,
} from '@kite-ai/agent/config';
import {
  createRegistryMcpCredentials,
  type RegistryMcpCredentialTarget,
  registryMcpCredentialRequestSchema,
} from '../../src/registry-mcp-credentials';

const identity = {
  storeId: 'store',
  pluginId: `plugin-${'a'.repeat(64)}`,
  serverId: `mcp-${'b'.repeat(64)}`,
};
const request = {
  ...identity,
  expectedStoreId: identity.storeId,
  sessionId: 'session',
  workspaceId: 'workspace',
};
const { storeId: _storeId, ...targetRequest } = request;
const target: RegistryMcpCredentialTarget = {
  endpoint: 'https://fixture.example/mcp',
  header: 'authorization',
  installInstance: '7df63730-f1b7-4092-9c13-e3fc40bc87af',
  revision: 'current-source-activation',
};
const context = {
  workspaceIdentity: 'workspace-identity',
  async confirmSession() {},
  assertCurrent() {},
  signal: new AbortController().signal,
};

test('Registry credentials pin install, endpoint and header, then fence rotation, clearing and stale observations', async () => {
  const backend = createTemporaryCredentialBackend();
  const vault = createCredentialVault({ backend });
  const credentials = createRegistryMcpCredentials('profile', vault);
  const first = 'fixture-marker-original';
  const second = 'fixture-marker-rotated';
  const status = await credentials.manage(
    { ...targetRequest, operation: 'status' },
    target,
    context,
  );
  expect(status.credentialPresent).toBe(false);
  await expect(credentials.pin(identity, target, context.assertCurrent)).rejects.toThrow(
    'mcp_registry_credential_required',
  );
  const saved = await credentials.manage(
    {
      ...targetRequest,
      operation: 'save',
      observation: status.observation,
      secret: first,
    },
    target,
    context,
  );
  expect(saved.credentialPresent).toBe(true);
  expect(JSON.stringify(saved)).not.toContain(first);
  const connection = await credentials.pin(identity, target, context.assertCurrent);
  expect(await connection.use((header) => header)).toEqual({ authorization: `Bearer ${first}` });
  const sameOwnerUpdate = { ...target, revision: 'updated-source-activation' };
  const updated = await credentials.manage(
    { ...targetRequest, operation: 'status' },
    sameOwnerUpdate,
    context,
  );
  expect(updated.credentialPresent).toBe(true);
  await expect(
    credentials.manage(
      { ...targetRequest, operation: 'save', observation: updated.observation, secret: second },
      sameOwnerUpdate,
      {
        ...context,
        async confirmSession() {
          throw Error('original_session_deleted');
        },
      },
    ),
  ).rejects.toThrow('original_session_deleted');
  expect(await connection.use((header) => header)).toEqual({ authorization: `Bearer ${first}` });
  await expect(
    credentials.manage(
      {
        ...targetRequest,
        operation: 'save',
        observation: saved.observation,
        secret: second,
      },
      sameOwnerUpdate,
      context,
    ),
  ).rejects.toThrow('mcp_registry_credential_observation_changed');
  for (const otherTarget of [
    { ...target, endpoint: 'https://fixture.example/elsewhere' },
    { ...target, endpoint: 'https://other.example/mcp' },
    { ...target, header: 'x-api-key' as const },
    { ...target, installInstance: 'b08758e5-24bb-41c7-aee9-db406a2de16b' },
  ]) {
    expect(
      (await credentials.manage({ ...targetRequest, operation: 'status' }, otherTarget, context))
        .credentialPresent,
    ).toBe(false);
  }
  await expect(
    credentials.manage(
      {
        ...targetRequest,
        sessionId: 'other',
        operation: 'clear',
        observation: updated.observation,
      },
      sameOwnerUpdate,
      context,
    ),
  ).rejects.toThrow('mcp_registry_credential_observation_changed');
  const rotated = await credentials.manage(
    {
      ...targetRequest,
      operation: 'save',
      observation: updated.observation,
      secret: second,
    },
    sameOwnerUpdate,
    context,
  );
  await expect(connection.use((header) => header)).rejects.toThrow(
    'mcp_registry_credential_changed',
  );
  const next = await credentials.pin(identity, sameOwnerUpdate, context.assertCurrent);
  expect(await next.use((header) => header)).toEqual({ authorization: `Bearer ${second}` });
  const cleared = await credentials.manage(
    {
      ...targetRequest,
      operation: 'clear',
      observation: rotated.observation,
    },
    sameOwnerUpdate,
    context,
  );
  expect(cleared.credentialPresent).toBe(false);
  expect(cleared.observation).not.toBe(status.observation);
  await expect(next.use((header) => header)).rejects.toThrow('mcp_registry_credential_changed');
  const reopened = createRegistryMcpCredentials('profile', createCredentialVault({ backend }));
  expect(
    (await reopened.manage({ ...targetRequest, operation: 'status' }, sameOwnerUpdate, context))
      .credentialPresent,
  ).toBe(false);
  const apiKeyTarget = { ...target, header: 'x-api-key' as const };
  const apiKeyAbsent = await credentials.manage(
    { ...targetRequest, operation: 'status' },
    apiKeyTarget,
    context,
  );
  await credentials.manage(
    { ...targetRequest, operation: 'save', observation: apiKeyAbsent.observation, secret: second },
    apiKeyTarget,
    context,
  );
  const apiKey = await credentials.pin(identity, apiKeyTarget, context.assertCurrent);
  expect(await apiKey.use((header) => header)).toEqual({ 'x-api-key': second });
  expect(
    registryMcpCredentialRequestSchema.safeParse({
      ...targetRequest,
      operation: 'save',
      observation: cleared.observation,
      secret: 'bad\r\nvalue',
    }).success,
  ).toBe(false);
  expect(
    registryMcpCredentialRequestSchema.safeParse({
      ...targetRequest,
      operation: 'status',
      endpoint: target.endpoint,
    }).success,
  ).toBe(false);
});

test('Registry owns each complete group as one scoped value and preserves the legacy single owner', async () => {
  const vault = createCredentialVault({ backend: createTemporaryCredentialBackend() });
  const writes: OwnedCredentialScope[] = [];
  const credentials = createRegistryMcpCredentials('profile', {
    ...vault,
    writeOwned(scope, value) {
      writes.push(scope);
      return vault.writeOwned(scope, value);
    },
  });
  const group = {
    ...target,
    header: ['authorization', 'x-fixture-api-key'] as const,
  };
  const first = { authorization: 'first-bearer', 'x-fixture-api-key': 'first-custom' };
  const second = { authorization: 'second-bearer', 'x-fixture-api-key': 'second-custom' };
  const status = (selected: RegistryMcpCredentialTarget) =>
    credentials.manage({ ...targetRequest, operation: 'status' }, selected, context);
  const absent = await status(group);
  expect(absent.credentialPresent).toBe(false);
  expect(await credentials.readRevision(identity, group)).toBeUndefined();

  const save = { ...targetRequest, operation: 'save', observation: absent.observation } as const;
  for (const invalid of [
    { ...save, secret: first.authorization },
    { ...save, secrets: { authorization: first.authorization, 'x-other-key': 'other' } },
    { ...save, secrets: { ...first, 'x-other-key': 'extra' } },
  ]) {
    await expect(credentials.manage(invalid, group, context)).rejects.toThrow(
      'mcp_registry_credential_scope_changed',
    );
  }
  expect(
    registryMcpCredentialRequestSchema.safeParse({ ...save, secret: 'one', secrets: first })
      .success,
  ).toBe(false);
  expect(
    registryMcpCredentialRequestSchema.safeParse({
      ...save,
      secrets: { authorization: '\\"'.repeat(2048), 'x-fixture-api-key': '\\"'.repeat(2048) },
    }).success,
  ).toBe(false);
  expect(await status(group)).toEqual(absent);
  expect(writes).toHaveLength(0);

  expect(
    (await credentials.manage({ ...save, secrets: first }, group, context)).credentialPresent,
  ).toBe(true);
  expect(writes).toHaveLength(1);
  const groupScope = writes[0]!;
  expect(JSON.parse((await vault.readOwned(groupScope))!)).toMatchObject({ secrets: first });
  const pinned = await credentials.pin(identity, group, context.assertCurrent);
  expect(await pinned.use((headers) => headers)).toEqual({
    authorization: 'Bearer first-bearer',
    'x-fixture-api-key': 'first-custom',
  });
  expect(
    (await status({ ...group, header: ['authorization', 'x-other-key'] })).credentialPresent,
  ).toBe(false);
  expect(
    (await status({ ...group, endpoint: 'https://fixture.example/other' })).credentialPresent,
  ).toBe(false);
  expect((await status(target)).credentialPresent).toBe(false);
  const singleAbsent = await status(target);
  await credentials.manage(
    { ...save, observation: singleAbsent.observation, secret: 'legacy-value' },
    target,
    context,
  );
  const legacyScope = {
    namespace: 'mcp.registry',
    ownerDigest: createHash('sha256')
      .update(
        JSON.stringify([
          'kite-registry-mcp-credential-v1',
          'profile',
          identity.storeId,
          identity.pluginId,
          identity.serverId,
          target.installInstance,
          target.endpoint,
          'authorization',
        ]),
      )
      .digest('hex'),
  } as const;
  expect(writes[1]).toEqual(legacyScope);
  expect(Object.keys(JSON.parse((await vault.readOwned(legacyScope))!))).toEqual([
    'revision',
    'secret',
  ]);
  const custom = { ...target, header: 'x-fixture-api-key' } as const;
  const customAbsent = await status(custom);
  await credentials.manage(
    { ...save, observation: customAbsent.observation, secret: 'custom-value' },
    custom,
    context,
  );
  expect(
    await (await credentials.pin(identity, custom, context.assertCurrent)).use(
      (headers) => headers,
    ),
  ).toEqual({
    'x-fixture-api-key': 'custom-value',
  });

  const present = await status(group);
  const rotated = await credentials.manage(
    { ...save, observation: present.observation, secrets: second },
    group,
    context,
  );
  expect(writes[3]).toEqual(groupScope);
  expect(rotated.credentialPresent).toBe(true);
  await expect(pinned.use((headers) => headers)).rejects.toThrow('mcp_registry_credential_changed');
  const current = await credentials.pin(identity, group, context.assertCurrent);
  expect(await current.use((headers) => headers)).toEqual({
    authorization: 'Bearer second-bearer',
    'x-fixture-api-key': 'second-custom',
  });
  await vault.writeOwned(
    groupScope,
    JSON.stringify({
      revision: current.revision,
      secrets: { authorization: second.authorization, 'x-other-key': 'other' },
    }),
  );
  await expect(status(group)).rejects.toThrow('mcp_credential_store_unavailable');
  await expect(credentials.readRevision(identity, group)).rejects.toThrow(
    'mcp_credential_store_unavailable',
  );
});

test('registry Authorization consistently uses Bearer regardless of endpoint', async () => {
  const credentials = createRegistryMcpCredentials(
    'profile',
    createCredentialVault({ backend: createTemporaryCredentialBackend() }),
  );
  const selected = {
    ...target,
    endpoint: 'https://docs.qq.com/openapi/mcp',
  };
  const { observation } = await credentials.manage(
    { ...targetRequest, operation: 'status' },
    selected,
    context,
  );
  await credentials.manage(
    { ...targetRequest, operation: 'save', observation, secret: 'fixture-raw-token' },
    selected,
    context,
  );
  const pin = await credentials.pin(identity, selected, context.assertCurrent);
  expect(await pin.use((headers) => headers)).toEqual({
    authorization: 'Bearer fixture-raw-token',
  });
  for (const endpoint of ['https://docs.qq.com/openapi/mcp/', 'https://fixture.example/mcp']) {
    await expect(
      credentials.pin(identity, { ...selected, endpoint }, context.assertCurrent),
    ).rejects.toThrow('mcp_registry_credential_required');
  }
});

test('app credentials bind the user URL and key together and never expose their stored envelope on the wire', async () => {
  const credentials = createRegistryMcpCredentials(
    'profile',
    createCredentialVault({ backend: createTemporaryCredentialBackend() }),
  );
  for (const [appMode, headers] of [
    ['none', {}],
    ['bearer', { authorization: 'Bearer fixture' }],
    ['apiKey', { 'x-api-key': 'fixture' }],
    ['custom', { authorization: 'fixture' }],
  ] as const) {
    const config = { ...target, appMode };
    const input = {
      expectedStoreId: identity.storeId,
      serverId: identity.serverId,
      pluginId: identity.pluginId,
    };
    const { observation } = await credentials.manage(
      { ...input, operation: 'status' },
      config,
      context,
    );
    for (const secret of [
      'fixture',
      'http://remote.example/mcp|fixture',
      'https://user@example.org/mcp|fixture',
      'https://example.org/mcp?secret=x|fixture',
    ])
      await expect(
        credentials.manage({ ...input, operation: 'save', observation, secret }, config, context),
      ).rejects.toThrow();
    const key = appMode === 'none' ? '' : 'fixture';
    const saved = await credentials.manage(
      { ...input, operation: 'save', observation, secret: 'https://localhost:27124/mcp/|' + key },
      config,
      context,
    );
    const pin = await credentials.pin(identity, config, context.assertCurrent);
    expect(pin.endpoint).toBe('https://127.0.0.1:27124/mcp/');
    expect(await pin.use((value) => value)).toEqual(headers);
    await credentials.manage(
      {
        ...input,
        operation: 'save',
        observation: saved.observation,
        secret: 'https://another.example/mcp|' + key,
      },
      config,
      context,
    );
    await expect(pin.use((value) => value)).rejects.toThrow('mcp_registry_credential_changed');
    await expect(credentials.pin(identity, target, context.assertCurrent)).rejects.toThrow(
      'mcp_registry_credential_required',
    );
  }
});

test.each([
  ['joplinToken', 'http://localhost:41184/mcp', { 'x-kite-joplin-token': 'fixture' }],
  ['siyuanToken', 'https://notes.example/mcp', { authorization: 'Token fixture' }],
] as const)('app-specific %s is stored separately from the old API key mode', async (appMode, address, wire) => {
  const credentials = createRegistryMcpCredentials(
    'profile',
    createCredentialVault({ backend: createTemporaryCredentialBackend() }),
  );
  const config = { ...target, appMode };
  const previous = { ...target, appMode: 'apiKey' as const };
  const oldStatus = await credentials.manage(
    { ...targetRequest, operation: 'status' },
    previous,
    context,
  );
  await credentials.manage(
    {
      ...targetRequest,
      operation: 'save',
      observation: oldStatus.observation,
      secret: `${address}|obsolete-fixture`,
    },
    previous,
    context,
  );
  await expect(credentials.pin(identity, config, context.assertCurrent)).rejects.toThrow(
    'mcp_registry_credential_required',
  );
  const { observation } = await credentials.manage(
    { ...targetRequest, operation: 'status' },
    config,
    context,
  );
  if (appMode === 'joplinToken') {
    for (const invalid of [
      'https://notes.example/mcp|fixture',
      'http://127.0.0.1:41184/mcp?token=fixture|fixture',
      'http://127.0.0.1:41184/other|fixture',
    ])
      await expect(
        credentials.manage(
          { ...targetRequest, operation: 'save', observation, secret: invalid },
          config,
          context,
        ),
      ).rejects.toThrow();
  }
  const saved = await credentials.manage(
    { ...targetRequest, operation: 'save', observation, secret: `${address}|fixture` },
    config,
    context,
  );
  expect(JSON.stringify(saved)).not.toContain('fixture');
  const pin = await credentials.pin(identity, config, context.assertCurrent);
  expect(pin.endpoint).toBe(address.replace('localhost', '127.0.0.1'));
  expect(await pin.use((value) => value)).toEqual(wire);
});
