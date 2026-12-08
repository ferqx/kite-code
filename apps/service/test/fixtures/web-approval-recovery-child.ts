import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';

const [dataRoot, recover, mode, searchEndpoint] = process.argv.slice(2);
if (!dataRoot) throw Error('test_profile_required');
const profile = selectProfile({ dataRoot, profile: 'owned' });
const store = await openSqliteStore(profile);
const credentialBackend = createTemporaryCredentialBackend();
await credentialBackend.put(
  'credential:12345678-1234-1234-1234-123456789abc',
  'fixture-search-key',
);
const host = createDefaultProcessConfiguration({
  profile,
  userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
  ordinaryHostTools: true,
  localCodex: false,
  credentialBackend,
  ...(mode === 'auto'
    ? {
        authorizationCheck: {
          id: 'fixture-reviewer',
          version: '1',
          modelId: 'fixture-reviewer',
          model: createFixedModel([
            [
              {
                type: 'text_delta',
                text: '{"decision":"ask_user","reason":"Approve the original query"}',
              },
              { type: 'finish', reason: 'stop', usage: { inputTokens: null, outputTokens: null } },
            ],
          ]),
        },
      }
    : {}),
  ...(searchEndpoint
    ? {
        webSearchFetch: (async (request, init) => {
          if (
            String(request) !== 'https://api.deepseek.com/v1/tools/search' ||
            new Headers(init?.headers).get('authorization') !== 'Bearer fixture-search-key'
          )
            throw Error('unexpected_search_route');
          return fetch(searchEndpoint, init);
        }) as typeof fetch,
      }
    : {}),
  webFetch: {
    network: {
      policy: { mode: 'allowlist', hosts: ['fixture.test'] },
      allowLoopbackForTests: true,
      resolveAddresses: async () => [{ address: '127.0.0.1', family: 4 }],
      admitHop: async () => ({ allowed: true, revision: 'local-recovery-fixture' }),
    },
  },
});
const runtime = createRuntime({
  ...host,
  store,
  permissions: host.permissions!,
  artifacts: createArtifactStore({ store, profile }),
});
const permissionManagement = host.permissionManagement?.(runtime);
const service = await startService({
  runtime,
  desktopPaired: true,
  permissionManagement,
  profile: {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  },
  subjectId: 'owner',
  buildId: 'web-approval-recovery',
});
if (recover === 'desktop') runtime.startDesktopRecovery('owner');
console.log(JSON.stringify({ endpoint: service.endpoint, bootstrap: service.bootstrap }));
await service.closedPromise;
