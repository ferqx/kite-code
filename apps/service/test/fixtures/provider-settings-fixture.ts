import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import type { JsonObject } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { createClient, type ProviderSettingsRequest } from '@kite-ai/client';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { startService } from '../../src/index';

export async function providerSettingsFixture(hostConfiguration?: JsonObject) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-provider-settings-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const file = join(profile.profilePath, 'config.jsonc');
  writeFileSync(file, '// preserve this comment\n{"ui":{"colorPreset":"preserved"}}\n', {
    mode: 0o600,
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const keys = new Map<string, string>();
  const credentialReads: string[] = [];
  let puts = 0;
  let onPut: (() => void) | undefined;
  let onResolve: (() => Promise<void>) | undefined;
  let failPut = false;
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: profile.profilePath + '/config.jsonc',
    ...(hostConfiguration ? { hostConfiguration: { configuration: hostConfiguration } } : {}),
    profile,
    credentialBackend: {
      kind: 'temporary',
      async put(id, secret) {
        puts++;
        keys.set(id, secret);
        onPut?.();
        if (failPut) throw Error('controlled_backend_failure');
      },
      async resolve(id) {
        credentialReads.push(id);
        await onResolve?.();
        return keys.get(id) ?? null;
      },
      async remove(id) {
        keys.delete(id);
      },
    },
  });
  const runtime = createRuntime({
    store,
    permissions: host.permissions!,
    resolveRunConfiguration: host.resolveRunConfiguration,
  });
  const manager = host.configurationManagement!(runtime);
  const service = await startService({
    runtime,
    configurationManagement: manager,
    buildId: 'provider-settings-test',
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
  });
  const storeId = (await runtime.getMetadata()).storeId;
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
  const input = async (
    commandId: string,
    operation: ProviderSettingsRequest['operation'],
    secret?: string,
  ): Promise<ProviderSettingsRequest> => ({
    expectedStoreId: storeId,
    commandId,
    expectedReadSet: (await client.getProviderSettings({ storeId })).readSet!,
    operation,
    ...(secret ? { secret } : {}),
  });
  return {
    root,
    profile,
    file,
    store,
    runtime,
    manager,
    service,
    client,
    storeId,
    keys,
    credentialReads,
    input,
    get puts() {
      return puts;
    },
    onPut(action?: () => void) {
      onPut = action;
    },
    onResolve(action?: () => Promise<void>) {
      onResolve = action;
    },
    failPut() {
      failPut = true;
    },
    async close() {
      await service.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export const manualProviderOperation = (
  provider: ProviderSettingsRequest['operation']['provider'],
  baseURL = 'http://127.0.0.1:1234/v1',
): ProviderSettingsRequest['operation'] => ({
  provider,
  connectionId: null,
  baseURL,
  modelNames: [`actual-${provider}`],
  credential: provider === 'openai' || provider === 'deepseek' ? 'replace' : 'none',
});
