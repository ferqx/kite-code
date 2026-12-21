import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { createClient } from '@kite-ai/client';
import { createConfigurationManagement } from '../../src/configuration-management';
import { startService } from '../../src/index';
import { createUserConfiguration } from '../../src/user-configuration';

test('generic credential CRUD routes exclusively to its declared owner and preserves legacy replay', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-credential-owners-http-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const file = join(profile.profilePath, 'config.jsonc');
  writeFileSync(file, '{"providers":{}}', { mode: 0o600 });
  const runtime = createRuntime({
    store: await openSqliteStore(profile),
    permissions: { authorize: async () => ({ allowed: false, revision: 'ownership-fixture' }) },
  });
  const modelVault = createCredentialVault({ backend: createTemporaryCredentialBackend() });
  const profileVault = createCredentialVault({ backend: createTemporaryCredentialBackend() });
  const manager = createConfigurationManagement({
    profile,
    userConfiguration: createUserConfiguration(file),
    runtime,
    modelVault,
    profileVault,
    persistence: 'temporary',
    explicit: () => ({}),
  });
  const service = await startService({
    runtime,
    configurationManagement: manager,
    buildId: 'credential-owner-test',
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
  });
  try {
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      expected: {
        profile: service.bootstrap.profile,
        apiMajor: 1,
        requiredCapabilities: ['configuration_management'],
      },
    });
    await client.connect();
    const storeId = (await runtime.getMetadata()).storeId;
    const legacy = {
      expectedStoreId: storeId,
      commandId: 'legacy-profile',
      secret: 'synthetic-profile',
    };
    const profileResult = await client.putCredential(legacy);
    const profileRef = (profileResult.receipt as { opaqueRef: string }).opaqueRef;
    expect(profileResult.credentialOwner).toBeUndefined();
    expect(await profileVault.resolve(profileRef)).toBe('synthetic-profile');
    await expect(modelVault.resolve(profileRef)).rejects.toThrow('credential_unavailable');
    expect(await client.putCredential({ ...legacy, credentialOwner: 'profile' })).toEqual(
      profileResult,
    );
    await expect(
      client.putCredential({ ...legacy, credentialOwner: 'models' }),
    ).rejects.toMatchObject({ code: 'host_mutation_conflict' });
    const modelRequest = {
      expectedStoreId: storeId,
      commandId: 'model-create',
      secret: 'synthetic-model',
      credentialOwner: 'models' as const,
    };
    const modelResult = await client.putCredential(modelRequest);
    const modelRef = (modelResult.receipt as { opaqueRef: string }).opaqueRef;
    expect(modelResult.credentialOwner).toBe('models');
    expect(await client.putCredential(modelRequest)).toEqual(modelResult);
    expect(await client.getHostMutation(modelRequest.commandId, { storeId })).toEqual(modelResult);
    expect(await modelVault.resolve(modelRef)).toBe('synthetic-model');
    await expect(profileVault.resolve(modelRef)).rejects.toThrow('credential_unavailable');
    const wrong = { expectedStoreId: storeId, commandId: 'wrong-owner' };
    expect((await client.revokeCredential(modelRef, wrong)).state).toBe('applied');
    expect(await modelVault.resolve(modelRef)).toBe('synthetic-model');
    await expect(
      client.revokeCredential(modelRef, { ...wrong, credentialOwner: 'models' }),
    ).rejects.toMatchObject({ code: 'host_mutation_conflict' });
    const revoke = {
      expectedStoreId: storeId,
      commandId: 'model-revoke',
      credentialOwner: 'models' as const,
    };
    const revoked = await client.revokeCredential(modelRef, revoke);
    expect(revoked.credentialOwner).toBe('models');
    expect(await client.getHostMutation(revoke.commandId, { storeId })).toEqual(revoked);
    await expect(modelVault.resolve(modelRef)).rejects.toThrow('credential_revoked');
    expect(await profileVault.resolve(profileRef)).toBe('synthetic-profile');
    expect(JSON.stringify([profileResult, modelResult, revoked])).not.toContain('synthetic-');
  } finally {
    await service.close();
    rmSync(root, { recursive: true, force: true });
  }
});
