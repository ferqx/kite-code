import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend, managedPluginMcpServerId } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';

const dir = process.argv[2]!;
assert.ok(dir);
const tls = {
  key: readFileSync(join(dir, 'mcp-key.pem'), 'utf8'),
  cert: readFileSync(join(dir, 'mcp-cert.pem'), 'utf8'),
};
const calls: string[] = [];
const launches: URL[] = [];
let issuer = '';
const remote = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    calls.push(path);
    if (path.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json({
        resource: `${issuer}/mcp`,
        authorization_servers: [`${issuer}/mcp`],
        scopes_supported: ['docs.read'],
      });
    if (path.startsWith('/.well-known/oauth-authorization-server'))
      return Response.json({
        issuer: `${issuer}/mcp`,
        authorization_endpoint: `${issuer}/oauth/v2/mcp/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/dcr`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
      });
    if (path === '/dcr') {
      const data = (await request.json()) as Record<string, unknown>;
      assert.equal(data.token_endpoint_auth_method, 'none');
      return Response.json({ ...data, client_id: 'installed-desktop-fixture' });
    }
    if (path === '/token') {
      const form = new URLSearchParams(await request.text());
      const launch = launches.at(-1)!;
      assert.equal(form.get('code'), 'test-grant');
      assert.equal(form.get('redirect_uri'), launch.searchParams.get('redirect_uri'));
      assert.equal(
        createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),
        launch.searchParams.get('code_challenge'),
      );
      return Response.json({
        token_type: 'Bearer',
        access_token: 'fixture-credential',
        expires_in: 3600,
      });
    }
    return new Response(null, { status: 404 });
  },
});
issuer = `https://owned.fixture.invalid:${remote.port}`;
mock.module(join(import.meta.dir, '../../src/plugin-app-releases.ts'), () => ({
  pluginApps: [
    { id: 'feishu', releases: [{ version: '0.1.0', endpoint: `${issuer}/mcp` }] },
    { id: 'github', releases: [{ version: '0.1.0', endpoint: `${issuer}/github`, bearer: true }] },
  ],
}));
const { createAgentPluginStore, resolveMarketplaceApp } = await import('../../src/agent-plugins');
const { createDefaultProcessConfiguration } = await import('../../src/configuration');
const { startService } = await import('../../src/index');
const { pluginAuthorizationPath, pluginAuthorizationResult } = await import(
  '../../src/plugin-authorization'
);
const { initializeLivePermissionFixture } = await import('../fixtures/live-permission-fixture');
const workspace = join(dir, 'workspace');
mkdirSync(workspace);
const profile = selectProfile({ dataRoot: join(dir, 'data'), profile: 'owned' });
privateDirectory(profile.profilePath);
const plugins = createAgentPluginStore(profile.profilePath);
function install(name: string) {
  const entryId = `kite-apps:${name}`;
  const { context, revision } = resolveMarketplaceApp(entryId, '0.1.0');
  const plugin = plugins.install(
    {
      source: context.registryUrl,
      revision,
      files: new Map(),
      marketplace: { entryId, registry: context },
    },
    'w',
  );
  const serverId = managedPluginMcpServerId(plugin.id, name);
  const installation =
    plugins.pluginOAuthBinding('w', plugin.id, serverId, revision)?.installation ?? '0'.repeat(64);
  return { pluginId: plugin.id, revision, serverId, installation };
}
const feishu = install('feishu');
const github = install('github');
const configPath = join(profile.profilePath, 'config.jsonc');
writeFileSync(
  configPath,
  JSON.stringify({
    modelId: 'local',
    models: [
      {
        id: 'local',
        provider: 'compatible',
        model: 'local',
        baseURL: 'http://127.0.0.1:9/v1',
        credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
      },
    ],
  }),
);
const host = createDefaultProcessConfiguration({
  profile,
  userConfigurationPath: configPath,
  observerSubjectId: 'user',
  credentialBackend: createTemporaryCredentialBackend(),
  mcpSources: {
    oauth: {
      network: {
        allowLoopbackForTests: true,
        trustedTestCertificate: tls.cert,
        resolveAddresses: async (hostname) => {
          assert.equal(hostname, 'owned.fixture.invalid');
          return [{ address: '127.0.0.1', family: 4 }];
        },
      },
      callbackTimeoutMs: 9000,
      async openBrowser(url) {
        assert.equal(url.origin, issuer);
        assert.equal(url.pathname, '/oauth/v2/mcp/authorize');
        assert.equal(url.searchParams.get('scope'), 'docs.read');
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(url.searchParams.get('client_id'), 'installed-desktop-fixture');
        launches.push(url);
      },
    },
  },
});
const store = await openSqliteStore(profile);
const expectedStoreId = (await store.getMetadata()).storeId;
const locks = createWorkspaceSerialLocks(profile);
host.bindWorkspaceSerialLocks!(locks);
const runtime = createRuntime({
  store,
  artifacts: createArtifactStore({ profile, store }),
  workspaceSerialLocks: locks,
  permissions: host.permissions!,
  extensions: host.extensions,
  conditions: host.conditions,
  supportsExtensionInputs: host.supportsExtensionInputs,
  resolveRunConfiguration: host.resolveRunConfiguration,
  resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
});
const permissionManagement = host.permissionManagement!(runtime);
const service = await startService({
  runtime,
  profile: {
    dataRoot: profile.dataRoot,
    name: profile.profile,
    accessKey: profile.profileAccessKey,
  },
  buildId: 'plugin-auth',
  permissionManagement,
  desktopPaired: true,
  pluginAuthorization: host.pluginAuthorization,
  subjectId: 'user',
});
const request = async (
  operation: string,
  data: Record<string, unknown> = {},
  status = 200,
  origin?: string,
) => {
  const response = await fetch(new URL(pluginAuthorizationPath, service.endpoint), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${service.bootstrap.token}`,
      'content-type': 'application/json',
      ...(origin && { Origin: origin }),
    },
    body: JSON.stringify({
      expectedStoreId,
      sessionId: 's',
      workspaceId: 'w',
      ...feishu,
      operation,
      ...data,
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.doesNotMatch(text, /fixture-credential|test-grant|code_challenge|https?:\/\//);
  return status === 200 ? pluginAuthorizationResult.parse(JSON.parse(text)) : null;
};
async function wait(commandId: string, phase: string, scope: Record<string, unknown> = {}) {
  const deadline = Date.now() + 6000;
  for (;;) {
    const active = await request('lookup', { ...scope, commandId });
    if (active?.phase === phase && (phase !== 'pending' || active.browserOpened)) return active;
    if (active?.phase !== 'pending' || Date.now() >= deadline)
      throw Error(`unexpected OAuth state ${JSON.stringify(active)}`);
    await Bun.sleep(20);
  }
}
try {
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'w',
    rootUri: pathToFileURL(workspace).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: 'create-s',
    sessionId: 's',
    workspaceId: 'w',
    title: 's',
    subjectId: 'user',
  });
  const permissions = {
    runtime,
    profile,
    expectedStoreId,
    subjectId: 'user',
    sessionId: 's',
    workspaceId: 'w',
    mode: 'accept_edits',
  } as const;
  await initializeLivePermissionFixture({ ...permissions, trusted: false });
  await request('login', {}, 409);
  await initializeLivePermissionFixture({ ...permissions, trusted: true });
  assert.equal(await request('status'), null);
  await request('login', { url: 'https://example.org' }, 400);
  await request('login', { sessionId: 'stale' }, 409);
  await request('login', {}, 403, 'https://example.org');
  const wrong = await request('login', { revision: 'e'.repeat(40) });
  assert.ok(wrong);
  const token = await request('login', github);
  assert.ok(token);
  for (const [scope, op] of [
    [{ revision: 'e'.repeat(40) }, wrong],
    [github, token],
  ] as const) {
    const data = await wait(op.commandId, 'failed', scope);
    assert.equal(data.error, 'mcp_oauth_scope_changed');
  }
  assert.equal(calls.length, 0);
  const first = await request('login');
  assert.equal(first?.phase, 'pending');
  await wait(first!.commandId, 'pending');
  await request('login', {}, 409);
  assert.equal((await request('status'))?.commandId, first!.commandId);
  assert.equal(launches.length, 1);
  assert.equal((await request('cancel', { commandId: first!.commandId }))?.phase, 'cancelled');
  const second = await request('login');
  await wait(second!.commandId, 'pending');
  assert.equal(launches.length, 2);
  const url = launches.at(-1)!;
  const callback = new URL(url.searchParams.get('redirect_uri')!);
  assert.equal(callback.hostname, '127.0.0.1');
  callback.searchParams.set('code', 'test-grant');
  callback.searchParams.set('state', url.searchParams.get('state')!);
  const response = await fetch(callback);
  assert.equal(response.status, 200);
  await wait(second!.commandId, 'completed');
  const stored = await request('login');
  await wait(stored!.commandId, 'completed');
  assert.equal(launches.length, 2);
  assert.equal(calls.filter((call) => call === '/token').length, 1);
  // A published authorization cannot transfer to a new activation of the same version.
  for (const action of ['disable', 'reinstall']) {
    plugins.remove(feishu.pluginId);
    const active = install('feishu');
    assert.equal(active.revision, feishu.revision);
    assert.notEqual(active.installation, feishu.installation);
    assert.equal(await request('status', active), null);
    const grant = await request('login', active);
    await wait(grant!.commandId, 'pending', active);
    const current = launches.at(-1)!;
    const late = new URL(current.searchParams.get('redirect_uri')!);
    late.searchParams.set('code', 'test-grant');
    late.searchParams.set('state', current.searchParams.get('state')!);
    if (action === 'disable') plugins.setEnabled(active.pluginId, false);
    else {
      plugins.remove(active.pluginId);
      const replacement = install('feishu');
      assert.equal(await request('status', replacement), null);
      await request('cancel', { ...replacement, commandId: grant!.commandId }, 409);
    }
    assert.equal((await fetch(late)).status, 409);
    assert.equal((await wait(grant!.commandId, 'failed', active)).error, 'mcp_oauth_scope_changed');
  }
  assert.equal(calls.filter((call) => call === '/token').length, 1);
  assert.ok(!calls.includes('/mcp'));
  assert.equal((await store.listExecutions('s')).length, 0);
  console.log('verified browser grant');
} finally {
  await service.close();
  await locks.close();
  remote.stop(true);
}
