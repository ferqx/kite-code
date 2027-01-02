import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend, managedPluginMcpServerId } from '@kite-ai/agent/config';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { createMcpLifecycle } from '@kite-ai/agent/mcp';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';

const dir = process.argv[2]!;
assert.ok(dir);
const tls = {
  key: readFileSync(join(dir, 'mcp-key.pem'), 'utf8'),
  cert: readFileSync(join(dir, 'mcp-cert.pem'), 'utf8'),
};
let holdGitHub = false;
const gitHubOpening = Promise.withResolvers<void>();
const releaseGitHub = Promise.withResolvers<void>();
const calls: string[] = [];
const wire: string[] = [];
let catalogue:
  | 'session'
  | 'paged'
  | 'empty'
  | 'repeat'
  | 'failure'
  | 'held'
  | 'unauthorized'
  | 'modern'
  | 'skillsOnly' = 'session';
const requested = Promise.withResolvers<void>();
const reply = Promise.withResolvers<void>();
const launches: URL[] = [];
const authorizationCode = 'fixture:opaque+value:with/slash=';
const accessToken = 'fixture-user:fixture-grant:fixture-credential';
let tokenMode: 'normal' | 'rejected' | 'invalid' = 'normal';
let clock = Date.now();
let allowRefresh = false;
let learnMode: 'public' | 'failure' | 'oauth' = 'public';
let issuer = '';
const remote = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  tls,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    calls.push(path);
    if (path.startsWith('/failure/'))
      return new Response('fixture-private-remote-body', { status: Number(path.slice(9)) });
    if (path.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json({
        resource: learnMode === 'oauth' ? `${issuer}/learn` : `${issuer}/mcp`,
        authorization_servers: [`${issuer}/mcp`],
        scopes_supported: ['docs.read'],
      });
    if (path.startsWith('/.well-known/oauth-authorization-server'))
      return Response.json({
        issuer: `${issuer}/mcp`,
        authorization_response_iss_parameter_supported: true,
        authorization_endpoint: `${issuer}/oauth/v2/mcp/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/dcr`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
      });
    if (path === '/learn' || path === '/mcp' || path === '/github' || path === '/notes/mcp') {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      if (path === '/learn' && learnMode === 'failure') return new Response(null, { status: 503 });
      if (path === '/learn' && learnMode === 'public')
        assert.equal(request.headers.has('authorization'), false);
      const accepted =
        (path === '/learn' && learnMode === 'public') ||
        request.headers.get('authorization') ===
          (path === '/notes/mcp'
            ? 'Bearer fixture-memos'
            : path === '/github'
              ? 'Bearer fixture-github'
              : `Bearer ${accessToken}`);
      if (!accepted) {
        assert.equal(request.headers.has('authorization'), false);
        assert.equal(request.headers.has('cookie'), false);
        if (catalogue !== 'modern') return new Response(null, { status: 401 });
      }
      const { id, method, params } = (await request.json()) as {
        id?: number;
        method: string;
        params?: { cursor?: string };
      };
      if (path === '/github' && holdGitHub) {
        gitHubOpening.resolve();
        await releaseGitHub.promise;
      }
      wire.push(method);
      if (method === 'tools/call')
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            content: [{ type: 'text', text: 'profile-tool-result' }],
          },
        });
      if (catalogue === 'modern' || catalogue === 'skillsOnly') {
        assert.equal(request.headers.get('mcp-protocol-version'), '2026-07-28');
        assert.equal(request.headers.get('mcp-method'), method);
        const result = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
        if (method === 'server/discover') {
          return Response.json({
            jsonrpc: '2.0',
            id,
            result: {
              ...result,
              supportedVersions: ['2026-07-28'],
              capabilities: {
                ...(catalogue === 'modern' && { tools: {} }),
                resources: {},
                extensions: { 'io.modelcontextprotocol/skills': {} },
              },
            },
          });
        }
        assert.equal(method, 'tools/list');
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            ...result,
            tools: [{ name: 'remote_summary', inputSchema: { type: 'object' } }],
          },
        });
      }
      if (method === 'tools/list' && catalogue !== 'session') {
        if (catalogue === 'failure') return new Response('fixture-private', { status: 503 });
        if (catalogue === 'unauthorized') return new Response(null, { status: 401 });
        if (catalogue === 'held') {
          requested.resolve();
          await reply.promise;
        }
        const next = params?.cursor;
        return Response.json({
          jsonrpc: '2.0',
          id,
          result: {
            resultType: 'complete',
            ttlMs: 0,
            cacheScope: 'private',
            tools:
              catalogue === 'empty'
                ? []
                : [
                    {
                      name: next ? 'remote_update' : 'remote_search',
                      description: next ? 'Update an item' : 'Read an item',
                      inputSchema: {
                        type: 'object',
                        properties: { private: { type: 'string', description: 'fixture-private' } },
                      },
                      annotations: { readOnlyHint: !next },
                    },
                  ],
            ...(((catalogue === 'paged' && !next) || catalogue === 'repeat') && {
              nextCursor: 'second',
            }),
          },
        });
      }
      if (id === undefined) return new Response(null, { status: 202 });
      const result =
        method === 'server/discover'
          ? {
              resultType: 'complete',
              ttlMs: 0,
              cacheScope: 'private',
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: {} },
            }
          : method === 'tools/list'
            ? {
                ttlMs: 60_000,
                tools: [
                  { name: 'global_fixture', inputSchema: { type: 'object', properties: {} } },
                ],
              }
            : {};
      return Response.json({
        jsonrpc: '2.0',
        id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result },
      });
    }
    if (path === '/dcr') {
      const data = (await request.json()) as Record<string, unknown>;
      assert.equal(data.token_endpoint_auth_method, 'none');
      assert.equal(data.application_type, 'native');
      assert.equal(data.scope, 'docs.read');
      return Response.json({ ...data, client_id: 'installed-desktop-fixture' });
    }
    if (path === '/token') {
      const form = new URLSearchParams(await request.text());
      if (form.get('grant_type') === 'refresh_token') {
        assert.equal(form.get('refresh_token'), 'fixture-user:fixture-grant:fixture-refresh');
        if (allowRefresh)
          return Response.json({
            token_type: 'bearer',
            access_token: accessToken,
            refresh_token: 'fixture-user:fixture-grant:fixture-refresh',
            scope: 'docs.read',
            expires_in: 3600,
          });
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      const launch = launches.at(-1)!;
      assert.equal(form.get('code'), authorizationCode);
      assert.equal(form.has('iss'), false);
      assert.equal(form.get('redirect_uri'), launch.searchParams.get('redirect_uri'));
      assert.equal(
        createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),
        launch.searchParams.get('code_challenge'),
      );
      if (tokenMode === 'rejected')
        return Response.json(
          { error: 'invalid_grant', error_description: 'fixture-private-denial' },
          { status: 400 },
        );
      return Response.json({
        token_type: 'bearer',
        access_token: tokenMode === 'invalid' ? 'fixture-invalid credential' : accessToken,
        refresh_token: 'fixture-user:fixture-grant:fixture-refresh',
        scope: 'docs.read',
        expires_in: 3600,
      });
    }
    return new Response(null, { status: 404 });
  },
});
issuer = `https://owned.fixture.invalid:${remote.port}`;
const releases = { ...(await import('@kite-ai/plugins/releases')) };
// Replace only endpoint data. Both public discovery and installed bindings
// must resolve the same fixture release without granting any new adapter.
const fixtureApps: typeof releases.pluginApps = [
  { id: 'microsoft-learn', releases: [{ version: '0.1.0', endpoint: issuer + '/learn' }] },
  ...releases.pluginApps.filter((app) => app.id === 'memos'),
  { id: 'feishu', releases: [{ version: '0.1.0', endpoint: `${issuer}/mcp` }] },
  { id: 'github', releases: [{ version: '0.1.0', endpoint: `${issuer}/github`, bearer: true }] },
];
const fixtureBindings = new Map(
  fixtureApps.map((app) => {
    const id = 'kite-apps:' + app.id;
    const config = releases.appConnectionConfig(id)!;
    return [
      id,
      {
        ...releases.appBinding(id, config.endpoint),
        connectionConfig: { ...config, endpoint: app.releases[0].endpoint },
      },
    ] as const;
  }),
);
function fixtureConfig(id?: string, endpoint?: string) {
  const config = fixtureBindings.get(id ?? '')?.connectionConfig;
  return endpoint === undefined || endpoint === config?.endpoint ? config : undefined;
}
mock.module('@kite-ai/plugins/releases', () => ({
  ...releases,
  pluginApps: fixtureApps,
  appConnectionConfig: fixtureConfig,
  appBinding(id: string | undefined, endpoint: string) {
    return fixtureConfig(id, endpoint) ? fixtureBindings.get(id ?? '') : {};
  },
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
  const plugin = plugins.install({
    source: context.registryUrl,
    revision,
    files: new Map(),
    marketplace: { entryId, registry: context },
  });
  const serverId = managedPluginMcpServerId(plugin.id, name);
  const installation = plugins.pluginAccountBinding(plugin.id, serverId)!.installation;
  return { pluginId: plugin.id, revision, serverId, installation };
}
const feishu = install('feishu');
const github = install('github');
const configPath = join(profile.profilePath, 'config.jsonc');
writeFileSync(
  configPath,
  JSON.stringify({
    providers: {
      local: {
        type: 'openai-compatible',
        baseURL: 'http://127.0.0.1:9/v1',
        credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
        models: { local: {} },
      },
    },
  }),
);
const backend = createTemporaryCredentialBackend();
let uncertainRemoval = false;
let blockReadback = false;
let uncertainGrant = false;
const accountOptions = {
  profile,
  userConfigurationPath: configPath,
  observerSubjectId: 'user',
  credentialBackend: {
    ...backend,
    async resolve(id: string) {
      if (blockReadback) throw Error('backend offline');
      return backend.resolve(id);
    },
    async remove(id: string) {
      await backend.remove(id);
      if (uncertainRemoval) {
        blockReadback = true;
        throw Error('lost deletion acknowledgement');
      }
    },
    async put(id: string, value: string) {
      await backend.put(id, value);
      if (uncertainGrant && value.includes('"tokenRevision"'))
        throw Error('lost grant acknowledgement');
    },
  },
};
const http = {
  allowLoopbackForTests: true,
  trustedTestCertificate: tls.cert,
  resolveAddresses: async (hostname: string) => {
    assert.equal(hostname, 'owned.fixture.invalid');
    return [{ address: '127.0.0.1', family: 4 as const }];
  },
};
const host = createDefaultProcessConfiguration({
  ...accountOptions,
  mcpSources: {
    http,
    oauth: {
      now: () => clock,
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
  initializeRunRequirements: host.initializeRunRequirements,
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
      ...(operation === 'publicTools' ? {} : feishu),
      operation,
      ...data,
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.doesNotMatch(
    text,
    /fixture-credential|fixture-refresh|fixture-invalid|fixture-private|fixture-github|fixture:opaque|test-grant|code_challenge|https?:\/\//,
  );
  return status === 200 ? pluginAuthorizationResult.parse(JSON.parse(text)) : null;
};
const client = createClient({
  endpoint: service.endpoint,
  token: service.bootstrap.token,
  bootstrap: service.bootstrap,
  expected: {
    profile: service.bootstrap.profile,
    apiMajor: 1,
    requiredCapabilities: ['commands', 'extension_queries', 'extensions_actions'],
  },
});
type Scope = typeof feishu;
async function status(scope = feishu) {
  const result = await request('status', scope);
  assert.ok(result?.kind === 'status');
  return result;
}
async function operation(action: 'login' | 'revoke' | 'clear', scope = feishu) {
  const { observation } = await status(scope);
  const result = await request(action, { ...scope, observation });
  assert.ok(result?.kind === 'submission');
  return result.submission;
}
async function wait(commandId: string, phase: string, scope = feishu) {
  const deadline = Date.now() + 6000;
  for (;;) {
    const result = await request('lookup', { ...scope, commandId });
    assert.ok(result?.kind === 'submission');
    const active = result.submission;
    if (active.phase === phase && (phase !== 'pending' || active.browserOpened)) return active;
    if (active.phase !== 'pending' || Date.now() >= deadline)
      throw Error(`unexpected OAuth state ${JSON.stringify(active)}`);
    await Bun.sleep(20);
  }
}
function callback(responseIssuer = `${issuer}/mcp`) {
  const launch = launches.at(-1)!;
  const url = new URL(launch.searchParams.get('redirect_uri')!);
  assert.equal(url.hostname, '127.0.0.1');
  url.searchParams.set('code', authorizationCode);
  url.searchParams.set('state', launch.searchParams.get('state')!);
  url.searchParams.set('iss', responseIssuer);
  return fetch(url);
}
async function createProject(id: string, trusted: boolean) {
  const root = join(workspace, id);
  mkdirSync(root);
  await runtime.createWorkspace({
    expectedStoreId,
    id,
    name: id,
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    expectedStoreId,
    commandId: `create-${id}`,
    sessionId: id,
    workspaceId: id,
    title: id,
    subjectId: 'user',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    expectedStoreId,
    subjectId: 'user',
    sessionId: id,
    workspaceId: id,
    mode: trusted ? 'full' : 'accept_edits',
    trusted,
  });
}
const connections = host.pluginAuthorization!.connections;
async function connected(app: Scope) {
  const deadline = Date.now() + 5000;
  while (!connections.ready(expectedStoreId, app.pluginId, app.serverId)) {
    if (Date.now() > deadline) throw Error('profile_app_not_ready:' + app.serverId);
    await Bun.sleep(10);
  }
}
async function ready(workspaceId: string, app: Scope) {
  const workspace = await store.getWorkspace(workspaceId);
  assert.ok(workspace);
  const entries = await host.readyPluginMcp!(expectedStoreId, workspace, AbortSignal.timeout(3000));
  return entries.includes(app.serverId);
}
try {
  // No Workspace, Session, directory permission or model invocation exists at installation.
  await client.connect();
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), false);
  assert.equal(plugins.appInstallationConnected(feishu.pluginId, feishu.serverId), false);
  const initial = await status();
  assert.equal(initial.credentialPresent, false);
  assert.equal(initial.requiresLogin, true);
  await request(
    'login',
    { observation: initial.observation, workspaceId: 'w', sessionId: 's' },
    400,
  );
  await request('login', { observation: initial.observation, url: 'https://example.org' }, 400);
  await request('status', { expectedStoreId: 'other' }, 409);
  await request('status', { revision: 'e'.repeat(40) }, 409);
  await request('status', {}, 403, 'https://example.org');
  const token = await status(github);
  await request('login', { ...github, observation: token.observation }, 409);
  await request('save', { secret: 'fixture-credential', observation: initial.observation }, 409);
  await request('tools', {}, 409);
  await request('tools', github, 409);
  await request('tools', { workspaceId: 'w', sessionId: 's' }, 400);
  await request('tools', { url: 'https://example.org' }, 400);
  await request('tools', { method: 'tools/call', arguments: {} }, 400);
  await request('tools', { installation: 'a'.repeat(64) }, 409);
  await request('tools', {}, 403, 'https://example.org');
  assert.equal(calls.length, 0);
  const publicApp = { entryId: 'kite-apps:feishu' };
  await request('publicTools', { ...publicApp, url: 'https://example.org' }, 400);
  await request('publicTools', { ...publicApp, secret: 'secret' }, 400);
  await request('publicTools', { entryId: 'kite-apps:unknown' }, 409);
  assert.equal(calls.length, 0);
  assert.deepEqual(await request('publicTools', publicApp), { kind: 'authorizationRequired' });
  catalogue = 'modern';
  const publicResult = await request('publicTools', publicApp);
  assert.ok(publicResult?.kind === 'tools');
  assert.deepEqual(
    publicResult.tools.map((tool) => tool.name),
    ['remote_summary'],
  );
  assert.deepEqual(wire, ['server/discover', 'tools/list']);
  const afterPublicRead = calls.length;
  assert.equal(launches.length, 0);
  assert.equal((await status()).credentialPresent, false);
  catalogue = 'session';
  const first = await operation('login');
  await wait(first.commandId, 'pending');
  await request('login', { observation: initial.observation }, 409);
  assert.equal((await status()).submission?.commandId, first.commandId);
  const cancelled = await request('cancel', { commandId: first.commandId });
  assert.ok(cancelled?.kind === 'submission');
  assert.equal(cancelled.submission.phase, 'cancelled');
  const mismatched = await operation('login');
  await wait(mismatched.commandId, 'pending');
  const invalid = await callback(`${issuer}/mcp/`);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('cache-control'), 'no-store');
  assert.ok(!(await invalid.text()).includes(authorizationCode));
  const failed = await wait(mismatched.commandId, 'failed');
  assert.equal(failed.error, 'mcp_oauth_issuer_mismatch');
  assert.equal((await status()).credentialPresent, false);
  assert.ok(!calls.includes('/token'));
  for (const [mode, code] of [
    ['rejected', 'mcp_oauth_token_exchange_failed'],
    ['invalid', 'mcp_oauth_material_invalid'],
  ] as const) {
    tokenMode = mode;
    const attempt = await operation('login');
    await wait(attempt.commandId, 'pending');
    const response = await callback();
    assert.equal(response.status, 502);
    const body = await response.text();
    assert.match(body, /授权未完成/);
    assert.doesNotMatch(body, /授权已保存|fixture-|fixture:|invalid_grant/);
    assert.equal((await wait(attempt.commandId, 'failed')).error, code);
    assert.equal((await status()).credentialPresent, false);
  }
  assert.equal(calls.filter((path) => path === '/token').length, 2);
  tokenMode = 'normal';
  const second = await operation('login');
  await wait(second.commandId, 'pending');
  await createProject('untrusted', false);
  assert.equal((await status()).submission?.commandId, second.commandId);
  const confirmed = await callback();
  assert.equal(confirmed.status, 200);
  assert.match(confirmed.headers.get('content-type')!, /^text\/html/);
  assert.match(confirmed.headers.get('content-security-policy')!, /default-src 'none'/);
  const page = await confirmed.text();
  assert.match(page, /授权已保存/);
  assert.doesNotMatch(page, /fixture-|fixture:|owned\.fixture|code_challenge/);
  assert.ok(!page.includes(launches.at(-1)!.searchParams.get('state')!));
  await wait(second.commandId, 'completed');
  assert.equal((await status()).credentialPresent, true);
  holdGitHub = true;
  const attemptId = crypto.randomUUID();
  const saving = request('save', {
    ...github,
    attemptId,
    observation: token.observation,
    secret: 'fixture-github',
  });

  await Promise.race([
    gitHubOpening.promise,
    Bun.sleep(3500).then(() => {
      throw Error('GitHub connection did not start');
    }),
  ]);
  await request('cancelConnection', { ...github, attemptId });
  holdGitHub = false;
  releaseGitHub.resolve();
  const cancelledSave = await saving;
  assert.ok(cancelledSave?.kind === 'status' && cancelledSave.credentialPresent);
  await Bun.sleep(100);
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), false);
  assert.equal((await status(github)).credentialPresent, true);
  const saved = await request('save', {
    ...github,
    attemptId: crypto.randomUUID(),
    observation: (await status(github)).observation,
    secret: 'fixture-github',
  });
  assert.ok(saved?.kind === 'status' && saved.credentialPresent);
  await request('cancelConnection', { ...github, attemptId });
  await Promise.all([connected(feishu), connected(github)]);
  assert.equal(plugins.appInstallationConnected(feishu.pluginId, feishu.serverId), true);
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), true);
  // Mimic a previously active app whose old installation has no matching receipt.
  const slot = createHash('sha256')
    .update(JSON.stringify(['app-installation-completion', github.serverId]))
    .digest('hex');
  plugins.recordConnectionCheck(github.pluginId, slot, '0'.repeat(64), 'blocked');
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), false);
  const beforeReceiptRepair = wire.length;
  assert.equal(connections.ready(expectedStoreId, github.pluginId, github.serverId), true);
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), true);
  assert.equal(wire.length, beforeReceiptRepair, 'receipt repair does not open another transport');
  await request('clear', { ...github, observation: token.observation }, 409);
  assert.equal((await store.listExecutions('untrusted')).length, 0);
  assert.ok(calls.slice(afterPublicRead).includes('/mcp'));
  // Explicit preview can read the signed-in account in an untrusted workspace without publishing a connection.
  const handshake = ['server/discover', 'tools/list'];
  catalogue = 'paged';
  for (const app of [feishu, github]) {
    const start = wire.length;
    const result = await request('tools', app);
    assert.ok(result?.kind === 'tools');
    assert.equal(result.protocol, '2026-07-28');
    assert.deepEqual(result.tools, [
      { name: 'remote_search', description: 'Read an item', access: 'read' },
      { name: 'remote_update', description: 'Update an item', access: 'write' },
    ]);
    assert.deepEqual(wire.slice(start), [...handshake, 'tools/list']);
  }
  // Account preview respects modern capabilities and never fetches Skills or resources.
  for (const mode of ['modern', 'skillsOnly'] as const) {
    catalogue = mode;
    const start = wire.length;
    const result = await request('tools');
    assert.ok(result?.kind === 'tools');
    assert.equal(result.protocol, '2026-07-28');
    assert.deepEqual(
      result.tools,
      mode === 'modern' ? [{ name: 'remote_summary', access: 'unknown' }] : [],
    );
    assert.deepEqual(
      wire.slice(start),
      mode === 'modern' ? ['server/discover', 'tools/list'] : ['server/discover'],
    );
  }
  catalogue = 'repeat';
  await request('tools', {}, 409);
  catalogue = 'failure';
  await request('tools', {}, 409);
  catalogue = 'empty';
  const empty = await request('tools');
  assert.ok(empty?.kind === 'tools');
  assert.deepEqual(empty.tools, []);
  assert.equal((await store.listExecutions('untrusted')).length, 0);
  assert.equal(wire.includes('tools/call'), false);
  assert.equal(launches.length, 5);
  catalogue = 'session';
  // A fresh owner can resolve both credentials without any original session or account cache.
  const cold = createDefaultProcessConfiguration({ ...accountOptions, mcpSources: { http } })
    .pluginAuthorization!;
  try {
    for (const app of [feishu, github]) {
      for (const id of [expectedStoreId, 'different-store']) {
        const value = await cold.handle(
          { ...app, expectedStoreId: id, operation: 'status' },
          async () => {},
          AbortSignal.timeout(3000),
        );
        assert.equal(value.kind, 'status');
        if (value.kind === 'status') assert.equal(value.credentialPresent, id === expectedStoreId);
      }
    }
    catalogue = 'unauthorized';
    const beforeDenied = wire.length;
    const coldTools = () =>
      cold.handle(
        { ...feishu, expectedStoreId, operation: 'tools' },
        async () => {},
        AbortSignal.timeout(3000),
      );
    await assert.rejects(coldTools(), { code: 'mcp_plugin_catalogue_unavailable' });
    const denied = await cold.handle(
      { ...feishu, expectedStoreId, operation: 'status' },
      async () => {},
      AbortSignal.timeout(3000),
    );
    assert.ok(denied.kind === 'status' && denied.credentialPresent && denied.requiresLogin);
    await assert.rejects(coldTools(), { code: 'mcp_plugin_catalogue_unavailable' });
    assert.deepEqual(wire.slice(beforeDenied), handshake);
    catalogue = 'session';
  } finally {
    await cold.close();
  }
  const stored = await operation('login');
  await wait(stored.commandId, 'completed');
  await connected(feishu);
  assert.equal(launches.length, 5);
  assert.equal(calls.filter((path) => path === '/token').length, 3);
  for (const id of ['alpha', 'beta']) {
    await createProject(id, true);
    for (const app of [feishu, github]) {
      const sent = calls.slice();
      assert.equal(await ready(id, app), true, id + app.serverId);
      const page = await host.pluginCatalogue!(
        {
          expectedStoreId,
          workspaceId: id,
          sessionId: id,
          serverId: app.serverId,
          pluginId: app.pluginId,
          query: { operation: 'tools' },
        },
        AbortSignal.timeout(3000),
      );
      assert.ok(page.kind === 'tools' && page.snapshot);
      assert.equal((await store.listExecutions(id)).length, 0);
      assert.deepEqual(calls, sent);
    }
  }
  // Removing the first consumer's root cannot withdraw another workspace's tools.
  const alphaRoot = join(workspace, 'alpha');
  renameSync(alphaRoot, alphaRoot + '-offline');
  const beforeShared = calls.length;
  const lifecycle = createMcpLifecycle({ servers: [] });
  try {
    assert.equal(await ready('beta', feishu), true);
    const apps = await connections.selected(expectedStoreId, [feishu.serverId]);
    const app = apps[0];
    assert.ok(app);
    const frozen = await connections.displayNames(
      expectedStoreId,
      [feishu.serverId],
      new Map([[feishu.serverId, feishu.installation]]),
    );
    assert.deepEqual(frozen, [
      {
        appId: 'kite-apps:feishu',
        serverId: feishu.serverId,
        configDigest: app.adapter.getCatalogue().configDigest,
        tools: [{ name: 'global_fixture', version: app.scope.getCachedTools()[0]!.version }],
      },
    ]);
    assert.deepEqual(
      await connections.displayNames(expectedStoreId, [feishu.serverId], new Map()),
      [],
    );
    const input = {
      command: { originStoreId: expectedStoreId },
      session: { id: 'beta', workspaceId: 'beta' },
      run: { id: 'beta-run' },
      selectedServerIds: [feishu.serverId],
      profileApps: apps,
      selectedSources: new Map([
        [
          feishu.serverId,
          {
            rawEntryDigest: 'a'.repeat(64),
            configDigest: app.adapter.getCatalogue().configDigest,
          },
        ],
      ]),
    };
    const step = await lifecycle.readStepCapabilities(input);
    assert.equal(
      (await lifecycle.readStepCapabilities({ ...input, selectedServerIds: [] })).toolIds.length,
      0,
    );
    assert.equal(
      (await lifecycle.readStepCapabilities({ ...input, selectedSources: new Map() })).toolIds
        .length,
      0,
    );
    const tool = step.extensions.find((e) => e.id === 'builtin.mcp.remote.' + feishu.serverId)
      ?.tools?.[0];
    assert.ok(tool);
    assert.equal(calls.length, beforeShared);
    const result = await tool.execute({}, { signal: AbortSignal.timeout(3000) } as ToolContext);
    assert.equal(result.outcome, 'succeeded', JSON.stringify(result));
    assert.match(result.content, /profile-tool-result/);
    assert.equal(wire.filter((m) => m === 'tools/call').length, 1);
    assert.equal(calls.length, beforeShared + 1);
    await connections.invalidate(feishu.serverId);
    assert.equal(await ready('beta', feishu), false);
    assert.equal(await ready('beta', github), true);
    const baseline = wire.filter((m) => m === 'server/discover').length;
    const [a, b] = await Promise.all([
      connections.selected(expectedStoreId, [feishu.serverId]),
      connections.selected(expectedStoreId, [feishu.serverId]),
    ]);
    assert.ok(a[0] && a[0] === b[0]);
    assert.equal(wire.filter((m) => m === 'server/discover').length, baseline + 1);
    await connections.invalidate(feishu.serverId);
  } finally {
    await lifecycle.close();
    renameSync(alphaRoot + '-offline', alphaRoot);
  }
  // Expired refresh grants do not cause a browser to open or a second token POST.
  // Keep the original credential until the user explicitly authorizes a replacement.
  clock += 3_600_000;
  await createProject('expired', true);
  const beforeRefresh = calls.length;
  assert.deepEqual(await connections.selected(expectedStoreId, [feishu.serverId]), []);
  const rejected = await status();
  assert.equal(rejected.credentialPresent, true);
  assert.equal(rejected.requiresLogin, true);
  assert.equal(await ready('alpha', feishu), false);
  assert.equal(launches.length, 5);
  assert.deepEqual(
    calls.slice(beforeRefresh).filter((p) => !p.startsWith('/.well-known/')),
    ['/token'],
  );
  const reauth = await operation('login');
  await wait(reauth.commandId, 'pending');
  assert.equal((await callback()).status, 200);
  await wait(reauth.commandId, 'completed');
  assert.equal(launches.length, 6);
  assert.equal((await status()).requiresLogin, false);
  await connected(feishu);
  assert.equal(await ready('expired', feishu), true);
  // Preview can refresh silently. A future account action must re-observe
  // the grant, even when the visible label still reads authorized.
  assert.equal(calls.filter((path) => path === '/token').length, 5);
  const [original] = await connections.selected(expectedStoreId, [feishu.serverId]);
  assert.ok(original);
  clock += 3_600_000;
  allowRefresh = true;
  await assert.rejects(original.scope.snapshotTools());
  await connected(feishu);
  const [replacement] = await connections.selected(expectedStoreId, [feishu.serverId]);
  assert.ok(replacement && replacement.identity !== original.identity);
  assert.ok(original.authorizationId);
  assert.equal(replacement.authorizationId, original.authorizationId);
  assert.throws(original.assertFresh);
  assert.equal(calls.filter((path) => path === '/token').length, 6);
  assert.equal(wire.filter((m) => m === 'tools/call').length, 1);
  const beforeRenew = await status();
  clock += 3_600_000;
  catalogue = 'paged';
  const renewed = await request('tools');
  assert.ok(renewed?.kind === 'tools' && renewed.credentialRefreshed);
  assert.notEqual((await status()).observation, beforeRenew.observation);
  const fresh = await request('tools');
  assert.ok(fresh?.kind === 'tools' && !fresh.credentialRefreshed);
  assert.equal(launches.length, 6);
  allowRefresh = false;
  assert.equal((await status()).credentialPresent, true);
  // Revoking a credential while discovery waits must cancel the original read.
  catalogue = 'held';
  const pendingTools = request('tools', {}, 409);
  try {
    await Promise.race([
      requested.promise,
      pendingTools.then(() => assert.fail('missing tools/list')),
    ]);
    const revoke = await operation('revoke');
    assert.equal((await wait(revoke.commandId, 'completed')).revocationUnsupported, true);
    assert.equal((await status()).credentialPresent, false);
    await pendingTools;
  } finally {
    reply.resolve();
  }
  const beforeRead = calls.length;
  await request('tools', {}, 409);
  assert.equal(calls.length, beforeRead);
  catalogue = 'session';
  assert.equal((await status()).credentialPresent, false);
  await request('clear', { ...github, observation: saved.observation });
  for (const id of ['alpha', 'beta'])
    for (const app of [feishu, github]) assert.equal(await ready(id, app), false);
  // A completed installation survives credential changes and disable; a reinstall starts fresh.
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), true);
  plugins.setEnabled(github.pluginId, false);
  assert.equal(plugins.appInstallationConnected(github.pluginId, github.serverId), true);
  assert.equal(plugins.pluginAccountBinding(github.pluginId, github.serverId), undefined);
  await request('status', github, 409);
  plugins.remove(github.pluginId);
  const reinstalledGithub = install('github');
  assert.equal(
    plugins.appInstallationConnected(reinstalledGithub.pluginId, reinstalledGithub.serverId),
    false,
  );
  plugins.recordAppInstallationConnected(github.pluginId, github.serverId, github.installation);
  assert.equal(
    plugins.appInstallationConnected(reinstalledGithub.pluginId, reinstalledGithub.serverId),
    false,
  );
  for (const action of ['disable', 'reinstall']) {
    plugins.remove(feishu.pluginId);
    const active = install('feishu');
    assert.equal(active.revision, feishu.revision);
    assert.notEqual(active.installation, feishu.installation);
    assert.equal((await status(active)).credentialPresent, false);
    const grant = await operation('login', active);
    await wait(grant.commandId, 'pending', active);
    if (action === 'disable') plugins.setEnabled(active.pluginId, false);
    else {
      plugins.remove(active.pluginId);
      const replacement = install('feishu');
      assert.equal((await status(replacement)).submission, undefined);
      await request('cancel', { ...replacement, commandId: grant.commandId }, 409);
    }
    assert.equal((await callback()).status, 409);
    await request('lookup', { ...active, commandId: grant.commandId }, 409);
  }
  assert.equal(calls.filter((path) => path === '/token').length, 7);
  const memos = install('memos');
  const emptyMemos = await status(memos);
  assert.equal(emptyMemos.credentialPresent, false);
  for (const [http, code] of [
    [404, 'mcp_http_not_found'],
    [401, 'mcp_registry_credential_rejected'],
    [403, 'mcp_http_forbidden'],
    [429, 'mcp_http_rate_limited'],
    [503, 'mcp_http_server_error'],
  ] as const) {
    const failure = await request('save', {
      ...memos,
      attemptId: crypto.randomUUID(),
      observation: (await status(memos)).observation,
      secret: `${issuer}/failure/${http}|fixture-memos`,
    });
    assert.ok(failure?.kind === 'status' && failure.credentialPresent);
    assert.equal(failure.connectionError, code);
    assert.equal((await status(memos)).connectionError, undefined);
    assert.equal(plugins.appInstallationConnected(memos.pluginId, memos.serverId), false);
  }
  const savedMemos = await request('save', {
    attemptId: crypto.randomUUID(),
    ...memos,
    observation: (await status(memos)).observation,
    secret: `${issuer}/notes/mcp|fixture-memos`,
  });
  assert.ok(savedMemos?.kind === 'status' && savedMemos.credentialPresent);
  assert.equal(savedMemos.connectionError, undefined);
  await connected(memos);
  assert.ok(calls.includes('/notes/mcp'));
  assert.equal(plugins.appInstallationConnected(memos.pluginId, memos.serverId), true);
  await request('clear', { ...memos, observation: savedMemos.observation });
  assert.equal((await status(memos)).credentialPresent, false);
  assert.equal(connections.ready(expectedStoreId, memos.pluginId, memos.serverId), false);
  const learn = install('microsoft-learn');
  const browsers = launches.length;
  const before = calls.length;
  const initialLearn = await status(learn);
  assert.equal(initialLearn.credentialPresent, false);
  assert.equal(calls.length, before);
  const start = await operation('login', learn);
  await wait(start.commandId, 'completed', learn);
  assert.equal(launches.length, browsers);
  assert.equal(connections.ready(expectedStoreId, learn.pluginId, learn.serverId), true);
  const live = await status(learn);
  assert.equal(live.anonymousReady, true);
  assert.equal(live.requiresLogin, false);
  assert.equal(live.credentialPresent, false);
  assert.equal(plugins.appInstallationConnected(learn.pluginId, learn.serverId), true);
  assert.equal((await request('tools', learn))?.kind, 'tools');
  await connections.invalidate(learn.serverId);
  learnMode = 'failure';
  const failedLearn = await operation('login', learn);
  await wait(failedLearn.commandId, 'failed', learn);
  assert.equal(launches.length, browsers);
  learnMode = 'oauth';
  const learnAuth = await operation('login', learn);
  await wait(learnAuth.commandId, 'pending', learn);
  assert.equal(launches.length, browsers + 1);
  assert.equal((await callback()).status, 200);
  await wait(learnAuth.commandId, 'completed', learn);
  assert.equal((await status(learn)).credentialPresent, true);
  assert.equal(connections.ready(expectedStoreId, learn.pluginId, learn.serverId), true);
  uncertainRemoval = true;
  const clearing = await operation('clear', learn);
  await wait(clearing.commandId, 'outcome_unknown', learn);
  blockReadback = false;
  assert.equal((await status(learn)).submission?.phase, 'outcome_unknown');
  await wait(clearing.commandId, 'completed', learn);
  uncertainRemoval = false;
  assert.equal((await status(learn)).credentialPresent, false);
  uncertainGrant = true;
  const again = await operation('login', learn);
  await wait(again.commandId, 'pending', learn);
  await callback();
  await wait(again.commandId, 'completed', learn);
  uncertainGrant = false;
  assert.equal((await status(learn)).requiresLogin, false);
  assert.equal(launches.length, browsers + 2);
  console.log('verified global plugin account');
} finally {
  releaseGitHub.resolve();
  client.disposeNetwork();
  await service.close();
  await runtime.close();
  await locks.close();
  await store.close();
  remote.stop(true);
}
