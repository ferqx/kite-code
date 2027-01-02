import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import {
  createCredentialVault,
  createTemporaryCredentialBackend,
  mcpCanonical,
  readConfigurationFile,
  readMcpSources,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { createMcpAdapter, createMcpLifecycle } from '@kite-ai/agent/mcp';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { userSettings } from '../../src/configuration-document';
import type {
  UserMcpOperationResult,
  UserMcpSettingsOperation,
} from '../../src/http/schema/user-mcp';
import { McpConnectionManager } from '../../src/mcp-connection-manager';
import {
  createMcpHttpTransportPort,
  createUserMcpHttpTransportPort,
  createWorkspaceMcpHttpTransportPort,
} from '../../src/mcp-http-port';
import { createMcpSourceConfiguration } from '../../src/mcp-source-configuration';
import { userMcpOAuthScope } from '../../src/user-mcp-credentials';
import { createUserMcpManagement } from '../../src/user-mcp-management';

const digest = (value: unknown) => createHash('sha256').update(mcpCanonical(value)).digest('hex');
async function until<T>(read: () => Promise<T | null>): Promise<T> {
  const end = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() >= end) throw Error('global_mcp_test_deadline');
    await Bun.sleep(2);
  }
}
async function fixture(
  auth: 'none' | 'oauth' | 'static-oauth' | 'credential' = 'none',
  actualRuntimeMcp = false,
  environment: Record<string, string> = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-user-mcp-owner-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'global' });
  privateDirectory(profile.profilePath);
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  let runtime!: ReturnType<typeof createRuntime>;
  const expectedStoreId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId, subjectId: 'owner' };
  const vault = createCredentialVault({ backend: createTemporaryCredentialBackend() });
  const credential = await vault.put('synthetic-manual-bearer');
  const staticSecret =
    auth === 'static-oauth' ? await vault.put('synthetic-static-client-secret') : undefined;
  let hold: { entered: boolean; wait: Promise<void>; release(): void } | undefined;
  let descriptors = Array.from({ length: 35 }, (_, i) => ({
    name: `tool-${i}`,
    description: `${i} original`,
    inputSchema: { type: 'object' as const, properties: { value: { type: 'string' } } },
  }));
  let now = Date.now();
  let browserCalls = 0,
    challenge: string | undefined;
  let holdBrowser = false;
  let httpFailureStatus: number | undefined;
  const environmentReads: string[] = [];
  const wire: {
      method: string;
      authorization: string | null;
      client: string | null;
      key: string | null;
    }[] = [],
    oauthWire: string[] = [];
  const peer: Bun.Server<undefined> = Bun.serve<undefined>({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url),
        base = peer.url.origin;
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        oauthWire.push(url.pathname);
        return Response.json({
          resource: `${base}/mcp`,
          authorization_servers: [base],
          scopes_supported: ['tools'],
        });
      }
      if (url.pathname.startsWith('/.well-known/')) {
        oauthWire.push(url.pathname);
        return Response.json({
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          revocation_endpoint: `${base}/revoke`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: [staticSecret ? 'client_secret_post' : 'none'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (url.pathname === '/register') {
        oauthWire.push('register');
        return Response.json({
          ...((await request.json()) as object),
          client_id: 'synthetic-client',
        });
      }
      if (url.pathname === '/token') {
        oauthWire.push('token');
        const body = new URLSearchParams(await request.text());
        if (staticSecret) {
          expect(body.get('client_id')).toBe('synthetic-static-client');
          expect(body.get('client_secret')).toBe('synthetic-static-client-secret');
        }
        if (body.get('grant_type') === 'authorization_code')
          expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(
            challenge!,
          );
        return Response.json({
          access_token: 'synthetic-oauth-access',
          refresh_token: 'synthetic-oauth-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
        });
      }
      if (url.pathname === '/revoke') {
        oauthWire.push('revoke');
        return new Response(null, { status: 200 });
      }
      if (httpFailureStatus !== undefined && ['/mcp', '/mcp-next'].includes(url.pathname))
        return new Response('synthetic-private-response-must-not-leak', {
          status: httpFailureStatus,
        });
      if (!['/mcp', '/mcp-next'].includes(url.pathname) || request.method !== 'POST')
        return new Response(null, { status: 405 });
      const rpc = (await request.json()) as { id?: number | string; method: string };
      wire.push({
        method: rpc.method,
        authorization: request.headers.get('authorization'),
        client: request.headers.get('x-client'),
        key: request.headers.get('x-api-key'),
      });
      if (rpc.method === 'tools/list' && hold && url.pathname === '/mcp') {
        hold.entered = true;
        await hold.wait;
      }
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      const result =
        rpc.method === 'server/discover'
          ? {
              resultType: 'complete',
              ttlMs: 0,
              cacheScope: 'private',
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: {} },
            }
          : rpc.method === 'tools/list'
            ? { tools: descriptors }
            : {};
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result },
      });
    },
  });
  const path = join(profile.profilePath, 'mcp.json'),
    userConfigurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    path,
    JSON.stringify({
      mcpServers: {
        global: {
          type: 'http',
          url: new URL('/mcp', peer.url).href,
          ...(auth === 'none'
            ? { auth: { type: 'none' } }
            : auth === 'oauth' || staticSecret
              ? {
                  auth: {
                    type: 'oauth',
                    scopes: ['tools'],
                    ...(staticSecret
                      ? { clientId: 'synthetic-static-client', clientSecretRef: staticSecret.id }
                      : {}),
                  },
                }
              : { auth: { type: 'credential', credentialRef: credential.id } }),
        },
      },
    }),
    { mode: 0o600 },
  );
  writeFileSync(userConfigurationPath, '{\n// user selection\n"ui":{"theme":"dark"}\n}\n', {
    mode: 0o600,
  });
  let agentAllowed = false;
  const permissionCalls: string[] = [];
  const sourceSelection = () => {
    const user = readConfigurationFile({ path: userConfigurationPath }).value;
    return {
      present: false,
      configurations: [],
      userSelection: userSettings(user).agent?.mcp,
    };
  };
  const sources = actualRuntimeMcp
    ? createMcpSourceConfiguration({
        profile,
        userRoot: profile.profilePath,
        runtime: () => runtime,
        credentialVault: vault,
        selection: sourceSelection,
        http: { allowLoopbackForTests: true },
      })
    : undefined;
  const lifecycle = sources
    ? createMcpLifecycle({ servers: [], scopedSources: sources.sourcePort })
    : undefined;
  const model = createFixedModel([]);
  runtime = createRuntime({
    store,
    permissions: {
      async authorize(request) {
        permissionCalls.push(request.definitionId);
        return {
          allowed: agentAllowed,
          revision: agentAllowed ? 'explicit-real-run' : 'no-agent-tools',
        };
      },
    },
    ...(sources && lifecycle
      ? {
          artifacts: createArtifactStore({ profile, store }),
          extensions: [sources.extension, lifecycle.extension],
          model,
          modelId: 'fixed',
          resolveRunConfiguration: async (input) => {
            const capture = await sources.capture(input),
              selection = sources.select(capture, sourceSelection());
            return {
              model,
              modelId: 'fixed',
              snapshot: { mcp: { sources: selection.snapshot } } as unknown as Json,
              toolIds: ['mcp.connect', 'mcp.sources.list'],
              sources: selection.sources,
            };
          },
        }
      : {}),
  });
  let sourceReads = 0;
  const create = (pool = new McpConnectionManager()) =>
    createUserMcpManagement({
      manager: pool,
      variables() {
        sourceReads++;
        return {};
      },
      profile,
      runtime: () => runtime,
      credentialVault: vault,
      userConfigurationPath,
      subjectId: 'owner',
      environment(name) {
        environmentReads.push(name);
        return environment[name];
      },
      http: { allowLoopbackForTests: true },
      oauth: {
        now: () => now,
        network: { allowLoopbackForTests: true },
        // Windows loopback discovery/registration needs more than the old 1s happy-path fixture.
        callbackTimeoutMs: process.platform === 'win32' ? 5000 : 1000,
        async openBrowser(url, signal) {
          browserCalls++;
          challenge = url.searchParams.get('code_challenge')!;
          if (staticSecret) {
            expect(url.searchParams.get('client_id')).toBe('synthetic-static-client');
            expect(url.searchParams.get('scope')).toBe('tools');
            expect(url.searchParams.get('client_secret')).toBeNull();
          }
          if (holdBrowser) {
            await new Promise<void>((_resolve, reject) => {
              const cancel = () => reject(Error('cancelled'));
              signal.addEventListener('abort', cancel, { once: true });
              if (signal.aborted) cancel();
            });
            return;
          }
          const callback = new URL(url.searchParams.get('redirect_uri')!);
          callback.searchParams.set('state', url.searchParams.get('state')!);
          callback.searchParams.set('code', 'synthetic-code');
          expect((await fetch(callback)).status).toBe(200);
        },
      },
    });
  const pool = new McpConnectionManager();
  let manager = create(pool);
  async function final(commandId: string): Promise<UserMcpOperationResult> {
    return until(async () => {
      const result = await manager.lookup({ ...identity, commandId });
      return result.state === 'pending' ? null : result;
    });
  }
  async function mutate(commandId: string, operation: UserMcpSettingsOperation) {
    const view = await manager.read(identity);
    const result = await manager.mutate({
      ...identity,
      commandId,
      expectedReadSet: view.readSet!,
      operation,
    });
    return result.state === 'pending' ? final(commandId) : result;
  }
  return {
    root,
    profile,
    path,
    userConfigurationPath,
    store,
    runtime,
    expectedStoreId,
    identity,
    vault,
    credential,
    wire,
    environmentReads,
    pool,
    sourceReads: () => sourceReads,
    oauthWire,
    create,
    manager: () => manager,
    final,
    mutate,
    permissionCalls,
    sources,
    sourceSelection,
    allowAgent(value: boolean) {
      agentAllowed = value;
    },
    changeSource() {
      const source = JSON.parse(readFileSync(path, 'utf8'));
      source.mcpServers.global.url = new URL('/mcp-next', peer.url).href;
      writeFileSync(path, JSON.stringify(source));
    },
    advanceOAuthClock() {
      now += 3_600_000;
    },
    browserCalls: () => browserCalls,
    failHttp(status: number) {
      httpFailureStatus = status;
    },
    holdBrowser: () => {
      holdBrowser = true;
    },
    descriptors(value: typeof descriptors) {
      descriptors = value;
    },
    hold() {
      let release!: () => void;
      hold = {
        entered: false,
        wait: new Promise<void>((resolve) => {
          release = resolve;
        }),
        release: () => release(),
      };
      return hold;
    },
    async reopen() {
      await manager.close();
      manager = create();
    },
    async close() {
      hold?.release();
      await manager.close();
      await runtime.close();
      await lifecycle?.close();
      peer.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('one synchronous publication selection observes settings once, and a changed environment needs a new grant identity', async () => {
  const env = { MCP_BEARER_TOKEN: 'synthetic-first' };
  const f = await fixture('none', false, env);
  try {
    const url = (await f.manager().read(f.identity)).sources[0]!.address!;
    for (const name of ['one', 'two']) {
      const saved = await f.mutate('save-' + name, {
        kind: 'add',
        name,
        entry: { type: 'http', url, bearerTokenEnv: 'MCP_BEARER_TOKEN' },
      });
      expect(saved.state).toBe('applied');
    }
    await until(async () =>
      [...f.pool.users.values()].filter((x) => x.state === 'ready').length === 2 ? true : null,
    );
    const selection = new Map(
      [...f.pool.users].map(([id, live]) => [
        id,
        {
          rawEntryDigest: live.entry.server.rawEntryDigest,
          configDigest: live.active.adapter.getCatalogue().configDigest,
        },
      ]),
    );
    const before = f.sourceReads();
    const selected = f.manager().selected!(
      f.expectedStoreId,
      [...selection.keys()],
      'owner',
      selection,
    );
    expect(selected).toHaveLength(2);
    expect(f.sourceReads() - before).toBe(1);
    const { serverId, authorizationId } = selected[0]!;
    expect(authorizationId).toBeTruthy();
    expect((await f.mutate('same', { kind: 'reconnect', serverId })).state).toBe('applied');
    expect(f.pool.users.get(serverId)!.active.authorizationId).toBe(authorizationId);
    env.MCP_BEARER_TOKEN = 'synthetic-second';
    const sent = f.wire.length;
    expect((await f.mutate('stale', { kind: 'refresh', serverId })).state).toBe('failed');
    expect(f.wire).toHaveLength(sent);
    expect((await f.mutate('changed', { kind: 'reconnect', serverId })).state).toBe('applied');
    expect(f.pool.users.get(serverId)!.active.authorizationId).not.toBe(authorizationId);
  } finally {
    await f.close();
  }
});

test('custom HTTP headers and Bearer environment names reach the wire without persisting values', async () => {
  const f = await fixture('none', false, {
    MCP_BEARER_TOKEN: 'synthetic-env-bearer',
    SERVICE_KEY: 'synthetic-env-key',
  });
  try {
    const initial = await f.manager().read(f.identity);
    const entry = {
      type: 'http' as const,
      url: initial.sources[0]!.address!,
      bearerTokenEnv: 'MCP_BEARER_TOKEN',
      headers: { 'X-Client': 'kite' },
    };
    const saved = await f.mutate('custom-http-save', { kind: 'add', name: 'custom-http', entry });
    expect(saved.state).toBe('applied');
    const source = (await f.manager().read(f.identity)).sources.find(
      (row) => row.name === 'custom-http',
    )!;
    expect(source.authentication).toEqual({
      policy: 'environment',
      status: 'unknown',
      loginAllowed: false,
    });
    await until(async () => (f.wire.some((item) => item.method === 'tools/list') ? true : null));
    expect(f.environmentReads).toContain('MCP_BEARER_TOKEN');
    const connected = await f.mutate('custom-http-connect', {
      kind: 'connect',
      serverId: source.id,
    });
    expect(connected.state).toBe('applied');
    expect(f.wire.filter((row) => row.method === 'server/discover')).toEqual([
      {
        method: 'server/discover',
        authorization: 'Bearer synthetic-env-bearer',
        client: 'kite',
        key: null,
      },
    ]);
    const original = await f.runtime.getHostMutation({
      ...f.identity,
      commandId: 'custom-http-save',
    });
    const publicAndSaved = JSON.stringify([
      saved,
      connected,
      original,
      await f.manager().read(f.identity),
      JSON.parse(readFileSync(f.path, 'utf8')),
    ]);
    expect(publicAndSaved).not.toContain('synthetic-env-bearer');
    expect(publicAndSaved).not.toContain('synthetic-env-key');
    expect(f.oauthWire).toEqual([]);
  } finally {
    await f.close();
  }
});

test('missing HTTP environment values fail locally, recover on retry and never grant browser login', async () => {
  const env: Record<string, string> = {};
  const f = await fixture('none', false, env);
  try {
    const initial = await f.manager().read(f.identity);
    await f.mutate('env-save', {
      kind: 'add',
      name: 'env-http',
      entry: { type: 'http', url: initial.sources[0]!.address!, bearerTokenEnv: 'MCP_TOKEN' },
    });
    const source = (await f.manager().read(f.identity)).sources.find(
      (row) => row.name === 'env-http',
    )!;
    const failed = await f.mutate('env-missing', { kind: 'connect', serverId: source.id });
    expect(failed.receipt.code).toBe('mcp_environment_variable_missing');
    expect(f.wire).toEqual([]);
    env.MCP_TOKEN = 'synthetic-recovered-token';
    expect((await f.mutate('env-retry', { kind: 'connect', serverId: source.id })).state).toBe(
      'applied',
    );
    await f.mutate('env-stop', { kind: 'disconnect', serverId: source.id });
    f.failHttp(401);
    expect(
      (await f.mutate('env-unauthorized', { kind: 'connect', serverId: source.id })).state,
    ).toBe('failed');
    expect(
      (await f.manager().read(f.identity)).sources.find((row) => row.id === source.id)!
        .authentication.loginAllowed,
    ).toBe(false);
    expect(f.browserCalls()).toBe(0);
  } finally {
    await f.close();
  }
});

test.each([
  [404, 'mcp_http_not_found'],
  [405, 'mcp_http_endpoint_unsupported'],
  [403, 'mcp_http_forbidden'],
  [408, 'mcp_http_timeout'],
  [429, 'mcp_http_rate_limited'],
  [504, 'mcp_http_timeout'],
  [503, 'mcp_http_server_error'],
] as const)('HTTP %s produces a safe specific failure and releases the failed connection', async (status, code) => {
  const f = await fixture();
  try {
    const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
    f.failHttp(status);
    const result = await f.mutate(`http-${status}`, { kind: 'connect', serverId });
    expect(result.state).toBe('failed');
    expect(result.receipt.code).toBe(code);
    expect(JSON.stringify(result)).not.toContain('synthetic-private-response-must-not-leak');
    expect((await f.manager().read(f.identity)).sources[0]!.connection).toEqual({
      state: 'failed',
      generation: null,
      toolCount: null,
    });
    // A stopped failed attempt does not leave an owner that prevents a later retry.
    const retry = await f.mutate(`http-${status}-retry`, { kind: 'connect', serverId });
    expect(retry.receipt.code).toBe(code);
    expect(retry.receipt.code).not.toBe('mcp_connection_exists');
  } finally {
    await f.close();
  }
});

test('a pending application source is private until publication and failed publication releases the transport', async () => {
  const f = await fixture();
  try {
    const original = readFileSync(f.path, 'utf8');
    const raw = JSON.parse(original).mcpServers.global;
    const draft = { name: 'pending-app', raw };
    const manager = f.manager();
    const run = async (publish: boolean) => {
      const entered = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      const work = manager.withPendingSource!(f.identity, draft, async (serverId) => {
        const result = await f.mutate(publish ? 'second' : 'first', { kind: 'connect', serverId });
        expect(result.state).toBe('applied');
        expect(
          (await manager.read(f.identity)).sources.find((row) => row.id === serverId)?.connection
            .toolCount,
        ).toBe(35);
        entered.resolve();
        await resume.promise;
        if (!publish) throw Error('publication conflict');
        writeFileSync(f.path, JSON.stringify({ mcpServers: { global: raw, [draft.name]: raw } }));
      });
      await Promise.race([entered.promise, work]);
      try {
        expect(readFileSync(f.path, 'utf8')).toBe(original);
        expect((await manager.read(f.identity)).sources.map((row) => row.name)).toEqual(['global']);
      } finally {
        resume.resolve();
      }
      await work;
    };
    expect(await run(false).catch((error) => error.message)).toBe('publication conflict');
    expect((await manager.read(f.identity)).sources).toHaveLength(1);
    await run(true);
    const published = (await manager.read(f.identity)).sources.find(
      (row) => row.name === draft.name,
    )!;
    expect(published.connection).toMatchObject({ state: 'ready', toolCount: 35 });
  } finally {
    await f.close();
  }
});
test('user owner initializes and reads full live metadata without any Session, Workspace or tools/call authority', async () => {
  const f = await fixture();
  try {
    const view = await f.manager().read(f.identity),
      serverId = view.sources[0]!.id;
    expect(view.sources[0]!.connection.state).toBe('disconnected');
    expect(f.wire).toEqual([]);
    expect(await f.store.listWorkspaces()).toEqual([]);
    expect(await f.store.listSessions()).toEqual([]);
    expect((await f.mutate('connect', { kind: 'connect', serverId })).state).toBe('applied');
    const connected = await f.manager().read(f.identity),
      generation = connected.sources[0]!.connection.generation!;
    expect(connected.sources[0]!.connection).toEqual({ state: 'ready', generation, toolCount: 35 });
    const first = await f.manager().tools({ ...f.identity, serverId, generation });
    expect(first.entries).toHaveLength(32);
    expect(first.complete).toBe(false);
    expect(first.nextAfterIndex).toBe(31);
    const next = await f
      .manager()
      .tools({ ...f.identity, serverId, generation, afterIndex: first.nextAfterIndex! });
    expect(next.entries.map((row) => row.index)).toEqual([32, 33, 34]);
    expect(next.complete).toBe(true);
    expect(next.entries[0]!.descriptor).toMatchObject({
      name: 'tool-32',
      description: '32 original',
    });
    f.descriptors([
      {
        name: 'updated',
        description: 'full new schema',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      },
    ]);
    expect((await f.mutate('refresh', { kind: 'refresh', serverId })).state).toBe('applied');
    expect((await f.manager().read(f.identity)).sources[0]!.connection.toolCount).toBe(1);
    expect(
      await f
        .manager()
        .tools({ ...f.identity, serverId, generation })
        .catch((error: unknown) => error),
    ).toMatchObject({ code: 'mcp_tools_snapshot_stale' });
    expect(f.wire.map((row) => row.method)).toEqual([
      'server/discover',
      'tools/list',
      'tools/list',
      'tools/list',
    ]);
    expect((await f.mutate('disconnect', { kind: 'disconnect', serverId })).state).toBe('applied');
    expect((await f.manager().read(f.identity)).sources[0]!.connection.state).toBe('disconnected');
    await f.reopen();
    expect((await f.manager().lookup({ ...f.identity, commandId: 'connect' })).state).toBe(
      'applied',
    );
    expect((await f.manager().read(f.identity)).sources[0]!.connection.state).toBe('disconnected');
    expect(await f.store.listSessions()).toEqual([]);
  } finally {
    await f.close();
  }
});

test('global HostMutation writes and credential binding do not require sessions', async () => {
  const f = await fixture('credential');
  try {
    const before = await f.manager().read(f.identity);
    const serverId = before.sources[0]!.id;
    expect((await f.manager().read(f.identity)).readSet).toBe(before.readSet);
    const added = await f.manager().mutate({
      ...f.identity,
      commandId: 'global-add-without-session',
      expectedReadSet: before.readSet!,
      operation: {
        kind: 'add',
        name: 'new-user-source',
        entry: { type: 'http', url: 'https://new-user.example.test/mcp' },
      },
    });
    expect(added.state).toBe('applied');
    expect(added.receipt.configuration).toBe('published');
    const current = await f.manager().read(f.identity);
    const addedId = current.sources.find((row) => row.name === 'new-user-source')!.id;
    expect(
      (
        await f.mutate('global-remove-without-session', {
          kind: 'remove',
          serverId: addedId,
        })
      ).state,
    ).toBe('applied');
    expect(
      (
        await f.mutate('global-bind-without-session', {
          kind: 'bind',
          serverId,
          expiresAt: Date.now() + 60000,
        })
      ).state,
    ).toBe('applied');
    expect((await f.manager().read(f.identity)).sources[0]!.authentication.status).toBe('present');
    const record = await f.runtime.getHostMutation({
      ...f.identity,
      commandId: 'global-add-without-session',
    });
    expect(record).toMatchObject({ kind: 'config.user.write', scope: 'user', state: 'applied' });
    expect(await f.store.listWorkspaces()).toEqual([]);
    expect(await f.store.listSessions()).toEqual([]);
    expect(f.wire).toEqual([]);
  } finally {
    await f.close();
  }
});

test('cancel settles the original connection and repeated IDs never reissue; cold pending remains unknown', async () => {
  const f = await fixture();
  try {
    const hold = f.hold(),
      view = await f.manager().read(f.identity),
      serverId = view.sources[0]!.id;
    const input = {
      ...f.identity,
      commandId: 'cancel-original',
      expectedReadSet: view.readSet!,
      operation: { kind: 'connect' as const, serverId },
    };
    expect((await f.manager().mutate(input)).state).toBe('pending');
    await until(async () => (hold.entered ? true : null));
    const cancelled = await f.manager().cancel({ ...f.identity, commandId: input.commandId });
    expect(cancelled.state).toBe('failed');
    expect(cancelled.receipt.cancelled).toBe(true);
    hold.release();
    const count = f.wire.length;
    expect(await f.manager().mutate(input)).toEqual(cancelled);
    expect(f.wire).toHaveLength(count);
    expect((await f.manager().read(f.identity)).sources[0]!.connection.state).toBe('failed');
    const operation = { kind: 'connect' as const, serverId },
      requestDigest = 'c'.repeat(64);
    await f.runtime.beginHostMutation({
      ...f.identity,
      commandId: 'orphan',
      kind: 'config.user.write',
      scope: 'user',
      requestDigest,
      safeRequest: {
        scope: 'user',
        ifMatch: view.readSet!,
        operationCount: 1,
        mcpSettings: { expectedReadSet: view.readSet!, operation },
      },
    });
    const unknown = await f.manager().lookup({ ...f.identity, commandId: 'orphan' });
    expect(unknown.state).toBe('outcome_unknown');
    expect(unknown.receipt.code).toBe('mcp_operation_owner_unavailable');
    expect(f.wire).toHaveLength(count);
  } finally {
    await f.close();
  }
});

test('GET invalidates metadata for changed same-name source and only explicit reconnect replaces the live transport', async () => {
  const f = await fixture();
  try {
    const first = await f.manager().read(f.identity),
      serverId = first.sources[0]!.id;
    expect((await f.mutate('connect', { kind: 'connect', serverId })).state).toBe('applied');
    const generation = (await f.manager().read(f.identity)).sources[0]!.connection.generation!;
    f.changeSource();
    const calls = f.wire.length;
    const changed = await f.manager().read(f.identity);
    expect(changed.sources[0]!.address).toEndWith('/mcp-next');
    expect(changed.sources[0]!.connection).toEqual({
      state: 'failed',
      generation: null,
      toolCount: null,
    });
    expect(changed.sources[0]!.diagnostics).toContain('mcp_source_conflict');
    expect(f.wire).toHaveLength(calls);
    expect(
      await f
        .manager()
        .tools({ ...f.identity, serverId, generation })
        .catch((error: unknown) => error),
    ).toMatchObject({ code: 'mcp_source_conflict' });
    const retained = await f.mutate('still-owned', { kind: 'connect', serverId });
    expect(retained.state).toBe('failed');
    expect(retained.receipt.code).toBe('mcp_connection_exists');
    expect(f.wire).toHaveLength(calls);
    expect((await f.mutate('replace', { kind: 'reconnect', serverId })).state).toBe('applied');
    expect((await f.manager().read(f.identity)).sources[0]!.connection.state).toBe('ready');
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('a source change during the final tools/list response cannot publish ready metadata', async () => {
  const f = await fixture();
  try {
    const view = await f.manager().read(f.identity),
      serverId = view.sources[0]!.id,
      hold = f.hold();
    expect(
      (
        await f.manager().mutate({
          ...f.identity,
          commandId: 'inflight',
          expectedReadSet: view.readSet!,
          operation: { kind: 'connect', serverId },
        })
      ).state,
    ).toBe('pending');
    await until(async () => (hold.entered ? true : null));
    f.changeSource();
    hold.release();
    const result = await f.final('inflight');
    expect(result.state).toBe('failed');
    expect(result.receipt.code).toBe('mcp_source_conflict');
    const current = await f.manager().read(f.identity);
    expect(current.sources[0]!.connection).toEqual({
      state: 'failed',
      generation: null,
      toolCount: null,
    });
    expect(current.sources[0]!.address).toEndWith('/mcp-next');
  } finally {
    await f.close();
  }
});

for (const damage of ['missing-source', 'invalid-mcp', 'invalid-user'] as const)
  test(`a held global connection remains visible and independently stoppable after ${damage}`, async () => {
    const f = await fixture();
    try {
      const original = await f.manager().read(f.identity),
        serverId = original.sources[0]!.id;
      expect((await f.mutate('connect', { kind: 'connect', serverId })).state).toBe('applied');
      if (damage === 'missing-source') unlinkSync(f.path);
      else
        writeFileSync(
          damage === 'invalid-mcp' ? f.path : f.userConfigurationPath,
          '{ invalid JSON',
        );
      const wireCount = f.wire.length,
        damaged = await f.manager().read(f.identity);
      expect(damaged.readSet).toMatch(/^[a-f0-9]{64}$/);
      expect(damaged.sources).toHaveLength(1);
      expect(damaged.sources[0]).toMatchObject({
        id: serverId,
        configured: false,
        enabled: false,
        diagnostics: ['mcp_source_entry_missing'],
        authentication: { status: 'unknown', loginAllowed: false },
        connection: { state: 'failed', generation: null, toolCount: null },
      });
      if (damage !== 'missing-source') expect(damaged.errors.length).toBeGreaterThan(0);
      expect((await f.manager().read(f.identity)).sources).toEqual(damaged.sources);
      expect(f.wire).toHaveLength(wireCount);
      const foreign = await f.mutate('foreign', {
        kind: 'disconnect',
        serverId: `mcp-${'0'.repeat(64)}`,
      });
      expect(foreign.state).toBe('failed');
      expect(foreign.receipt.code).toBe('mcp_connection_unavailable');
      expect((await f.manager().read(f.identity)).sources).toHaveLength(1);
      const stop = {
        ...f.identity,
        commandId: 'stop-held',
        expectedReadSet: original.readSet!,
        operation: { kind: 'disconnect' as const, serverId },
      };
      await f.manager().mutate(stop);
      const result = await f.final(stop.commandId);
      expect(result.state).toBe('applied');
      expect(result.receipt.connection).toEqual({
        state: 'disconnected',
        generation: null,
        toolCount: null,
      });
      expect((await f.manager().read(f.identity)).sources).toEqual([]);
      expect(await f.manager().mutate(stop)).toEqual(result);
      expect(f.wire).toHaveLength(wireCount);
    } finally {
      await f.close();
    }
  });

test('disconnect withdraws the live publication before waiting for an earlier settings receipt', async () => {
  const f = await fixture();
  const finish = f.runtime.finishHostMutation.bind(f.runtime);
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    const view = await f.manager().read(f.identity);
    const serverId = view.sources[0]!.id;
    expect((await f.mutate('start', { kind: 'connect', serverId })).state).toBe('applied');
    const live = f.pool.users.get(serverId)!;
    f.runtime.finishHostMutation = async (request) => {
      if (request.commandId === 'held-status') {
        waiting.resolve();
        await release.promise;
      }
      return finish(request);
    };
    const status = f.mutate('held-status', { kind: 'authStatus', serverId });
    await waiting.promise;
    const result = await f.manager().mutate({
      ...f.identity,
      commandId: 'stop',
      expectedReadSet: view.readSet!,
      operation: { kind: 'disconnect', serverId },
    });
    expect(result.state).toBe('pending');
    expect(live.active.assertFresh).toThrow();
    release.resolve();
    await status;
    expect((await f.final('stop')).state).toBe('applied');
    expect(f.pool.users.size).toBe(0);
  } finally {
    release.resolve();
    f.runtime.finishHostMutation = finish;
    await f.close();
  }
});

test('a held discovery cannot exclude an unrelated settings add and startup', async () => {
  const f = await fixture();
  const hold = f.hold();
  try {
    const view = await f.manager().read(f.identity);
    const first = view.sources[0]!;
    await f.manager().mutate({
      ...f.identity,
      commandId: 'opening',
      expectedReadSet: view.readSet!,
      operation: { kind: 'connect', serverId: first.id },
    });
    await until(async () => (hold.entered ? true : null));
    const added = await f.mutate('independent-add', {
      kind: 'add',
      name: 'another',
      entry: {
        type: 'http',
        url: new URL('/mcp-next', first.address!).href,
        auth: { type: 'none' },
      },
    });
    expect(added.state).toBe('applied');
    await until(
      async () =>
        (await f.manager().read(f.identity)).sources.find(
          (s) => s.name === 'another' && s.connection.state === 'ready',
        ) ?? null,
    );
    expect((await f.manager().lookup({ ...f.identity, commandId: 'opening' })).state).toBe(
      'pending',
    );
    hold.release();
    expect((await f.final('opening')).state).toBe('applied');
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('independent disconnect cancels and joins only the original held connection operation while its source is unavailable', async () => {
  const f = await fixture();
  try {
    const original = await f.manager().read(f.identity),
      serverId = original.sources[0]!.id,
      hold = f.hold();
    await f.manager().mutate({
      ...f.identity,
      commandId: 'opening',
      expectedReadSet: original.readSet!,
      operation: { kind: 'connect', serverId },
    });
    await until(async () => (hold.entered ? true : null));
    writeFileSync(f.userConfigurationPath, '{ broken');
    const damaged = await f.manager().read(f.identity);
    expect(damaged.sources[0]).toMatchObject({ id: serverId, configured: false });
    await f.manager().mutate({
      ...f.identity,
      commandId: 'independent-stop',
      expectedReadSet: damaged.readSet!,
      operation: { kind: 'disconnect', serverId },
    });
    const stop = await f.final('independent-stop'),
      originalResult = await f.final('opening');
    expect(stop.state).toBe('applied');
    expect(stop.receipt.connection?.state).toBe('disconnected');
    expect(originalResult.state).toBe('failed');
    expect(originalResult.receipt.cancelled).toBe(true);
    expect((await f.manager().read(f.identity)).sources).toEqual([]);
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(1);
    hold.release();
  } finally {
    await f.close();
  }
});

test('global bind publishes an original HostMutation grant shared by real user source reads across Workspaces; toggling preserves it', async () => {
  const f = await fixture('credential');
  try {
    const before = await f.manager().read(f.identity),
      serverId = before.sources[0]!.id;
    expect(before.sources[0]!.authentication.status).toBe('missing');
    const originalSource = readFileSync(f.path, 'utf8');
    expect(
      (await f.mutate('bind', { kind: 'bind', serverId, expiresAt: Date.now() + 60000 })).state,
    ).toBe('applied');
    expect((await f.manager().read(f.identity)).sources[0]!.authentication.status).toBe('present');
    const binding = readMcpSources({
      profilePath: f.profile.profilePath,
      userRoot: f.profile.profilePath,
      scope: {
        mode: 'user',
        profileId: f.profile.profileAccessKey,
        storeId: f.expectedStoreId,
        sessionId: null,
        workspaceId: null,
      },
    }).entries[0]!.userCredentialBinding!;
    const record = await f.runtime.getHostMutation({ ...f.identity, commandId: 'bind' });
    expect((record!.receipt as { credentialBindingDigest: string }).credentialBindingDigest).toBe(
      digest(binding),
    );
    for (const id of ['one', 'two']) {
      const workspace = join(f.root, id);
      privateDirectory(workspace);
      await f.runtime.createWorkspace({
        expectedStoreId: f.expectedStoreId,
        id,
        name: id,
        rootUri: pathToFileURL(workspace).href,
      });
      await f.runtime.createSession({
        expectedStoreId: f.expectedStoreId,
        subjectId: 'owner',
        commandId: `session-${id}`,
        sessionId: id,
        workspaceId: id,
        title: id,
      });
      const source = readMcpSources({
        profilePath: f.profile.profilePath,
        userRoot: f.profile.profilePath,
        workspacePath: workspace,
        scope: {
          profileId: f.profile.profileAccessKey,
          storeId: f.expectedStoreId,
          sessionId: id,
          workspaceId: id,
        },
      });
      expect(source.entries[0]!.userCredentialBinding).toEqual(binding);
      expect(source.entries[0]!.credentialBinding).toBeNull();
      expect(source.entries[0]!.server.admitted).toBe(true);
    }
    expect((await f.mutate('disable', { kind: 'enabled', serverId, enabled: false })).state).toBe(
      'applied',
    );
    expect((await f.manager().read(f.identity)).sources[0]!.enabled).toBe(false);
    expect(readFileSync(f.path, 'utf8')).toBe(originalSource);
    expect((await f.mutate('enable', { kind: 'enabled', serverId, enabled: true })).state).toBe(
      'applied',
    );
    expect((await f.manager().read(f.identity)).sources[0]!.authentication.status).toBe('present');
    expect((await f.mutate('connect', { kind: 'connect', serverId })).state).toBe('applied');
    expect(f.wire.filter((row) => row.method === 'server/discover')[0]!.authorization).toBe(
      'Bearer synthetic-manual-bearer',
    );
    expect(
      JSON.stringify(await f.manager().lookup({ ...f.identity, commandId: 'bind' })),
    ).not.toContain(f.credential.id);
    expect(JSON.stringify(await f.manager().read(f.identity))).not.toContain(
      'synthetic-manual-bearer',
    );
  } finally {
    await f.close();
  }
});

test('a static OAuth client uses the vault and never attempts dynamic registration', async () => {
  const f = await fixture('static-oauth');
  try {
    const initial = await f.manager().read(f.identity);
    const serverId = initial.sources[0]!.id;
    expect(initial.sources[0]!.authentication.loginAllowed).toBe(true);
    expect(f.oauthWire).toEqual([]);
    const login = await f.mutate('static-login', { kind: 'login', serverId });
    expect(login.state).toBe('applied');
    expect(login.receipt.code).toBeNull();
    expect(f.oauthWire).not.toContain('register');
    expect(f.oauthWire).toContain('token');
    expect((await f.mutate('static-connect', { kind: 'connect', serverId })).state).toBe('applied');
    expect(f.wire[0]!.authorization).toBe('Bearer synthetic-oauth-access');
    expect(JSON.stringify([login, await f.manager().read(f.identity)])).not.toContain(
      'synthetic-static-client-secret',
    );
  } finally {
    await f.close();
  }
});

test('global OAuth login is explicit, read stays cold, and original refresh/clear/revoke operate without a Session', async () => {
  const f = await fixture('oauth');
  try {
    const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
    expect(f.browserCalls()).toBe(0);
    expect(f.oauthWire).toEqual([]);
    expect(f.wire).toEqual([]);
    const login = await f.mutate('login', { kind: 'login', serverId });
    expect(login.receipt.code).toBeNull();
    expect(login.state).toBe('applied');
    expect(f.browserCalls()).toBe(1);
    const readCount = f.oauthWire.length,
      current = await f.manager().read(f.identity);
    expect(current.sources[0]!.authentication).toEqual({
      policy: 'oauth',
      status: 'present',
      loginAllowed: true,
    });
    expect(f.oauthWire).toHaveLength(readCount);
    expect((await f.mutate('connect', { kind: 'connect', serverId })).state).toBe('applied');
    expect(f.wire[0]!.authorization).toBe('Bearer synthetic-oauth-access');
    const previous = (await f.manager().read(f.identity)).sources[0]!.connection.generation!;
    const authority = f.pool.users.get(serverId)!.active.authorizationId;
    expect(authority).toBeTruthy();
    expect((await f.mutate('refresh-auth', { kind: 'authRefresh', serverId })).state).toBe(
      'applied',
    );
    await until(async () => {
      const next = (await f.manager().read(f.identity)).sources[0]!.connection;
      return next.state === 'ready' && next.generation !== previous ? true : null;
    });
    expect(f.wire.map((item) => item.method)).toEqual([
      'server/discover',
      'tools/list',
      'server/discover',
      'tools/list',
    ]);
    expect(
      await f
        .manager()
        .tools({ ...f.identity, serverId, generation: previous })
        .catch((error) => error),
    ).toMatchObject({ code: 'mcp_tools_snapshot_stale' });
    expect(f.browserCalls()).toBe(1);
    expect(f.pool.users.get(serverId)!.active.authorizationId).toBe(authority);
    expect((await f.mutate('revoke', { kind: 'revoke', serverId })).receipt.revocation).toBe(
      'completed',
    );
    expect((await f.manager().read(f.identity)).sources[0]!.authentication.status).toBe('missing');
    expect(f.oauthWire).toContain('revoke');
    expect((await f.mutate('new-login', { kind: 'login', serverId })).state).toBe('applied');
    await until(async () => (f.pool.users.get(serverId)?.published ? true : null));
    expect(f.pool.users.get(serverId)!.active.authorizationId).not.toBe(authority);
    expect(await f.store.listSessions()).toEqual([]);
    expect(await f.store.listWorkspaces()).toEqual([]);
    expect(
      JSON.stringify(await f.manager().lookup({ ...f.identity, commandId: 'login' })),
    ).not.toContain('synthetic-oauth');
  } finally {
    await f.close();
  }
});

test('global OAuth cancellation closes the original callback and never launches a replacement', async () => {
  const f = await fixture('oauth');
  try {
    f.holdBrowser();
    const view = await f.manager().read(f.identity),
      serverId = view.sources[0]!.id;
    const input = {
      ...f.identity,
      commandId: 'login-cancel',
      expectedReadSet: view.readSet!,
      operation: { kind: 'login' as const, serverId },
    };
    expect((await f.manager().mutate(input)).state).toBe('pending');
    await until(async () => (f.browserCalls() ? true : null));
    const result = await f.manager().cancel({ ...f.identity, commandId: input.commandId });
    expect(result.state).toBe('failed');
    expect(result.receipt.cancelled).toBe(true);
    const calls = f.oauthWire.length;
    expect(await f.manager().mutate(input)).toEqual(result);
    expect(f.browserCalls()).toBe(1);
    expect(f.oauthWire).toHaveLength(calls);
  } finally {
    await f.close();
  }
});

test('a lost final publication preserves unknown original state and never publishes a duplicate source', async () => {
  const f = await fixture();
  const finish = f.runtime.finishHostMutation.bind(f.runtime);
  try {
    const view = await f.manager().read(f.identity);
    const input = {
      ...f.identity,
      commandId: 'publication-lost',
      expectedReadSet: view.readSet!,
      operation: {
        kind: 'add' as const,
        name: 'one-time',
        entry: { type: 'http' as const, url: 'https://controlled.invalid/mcp' },
      },
    };
    f.runtime.finishHostMutation = async (request) => {
      if (request.commandId === input.commandId) throw Error('synthetic durable reply unavailable');
      return finish(request);
    };
    const unknown = await f.manager().mutate(input);
    expect(unknown.state).toBe('outcome_unknown');
    expect(unknown.receipt.configuration).toBe('outcome_unknown');
    expect((await f.manager().read(f.identity)).sources.map((row) => row.name).sort()).toEqual([
      'global',
      'one-time',
    ]);
    const published = readFileSync(f.path, 'utf8');
    expect(await f.manager().mutate(input)).toEqual(unknown);
    expect(readFileSync(f.path, 'utf8')).toBe(published);
    await f.reopen();
    expect(await f.manager().lookup({ ...f.identity, commandId: input.commandId })).toEqual(
      unknown,
    );
    expect(f.wire).toEqual([]);
  } finally {
    f.runtime.finishHostMutation = finish;
    await f.close();
  }
});

test('global HTTP transport rejects execution methods and mixed Session bindings before any RPC', async () => {
  const f = await fixture();
  try {
    const view = await f.manager().read(f.identity),
      server = view.sources[0]!,
      configuration = {
        type: 'http' as const,
        url: server.address!.replace('127.0.0.1', 'controlled.fixture.invalid'),
      };
    const binding = {
      owner: 'user' as const,
      originalStoreId: f.expectedStoreId,
      subjectId: 'owner',
      commandId: 'wire-policy',
      requestDigest: 'a'.repeat(64),
      serverId: server.id,
      scopeId: JSON.stringify(['user', f.expectedStoreId, 'owner', server.id]),
      configDigest: createMcpAdapter({ id: server.id, transport: configuration }).getCatalogue()
        .configDigest,
      configuration,
    };
    let admissions = 0,
      dns = 0;
    const transportOptions = {
      servers: [{ id: server.id, url: configuration.url }],
      allowLoopbackForTests: true,
      async admit() {
        admissions++;
      },
      async resolveAddresses() {
        dns++;
        return [{ address: '127.0.0.1', family: 4 as const }];
      },
    };
    const port = createUserMcpHttpTransportPort(transportOptions);
    const workspace = createWorkspaceMcpHttpTransportPort(transportOptions);
    const project = {
      owner: 'workspace' as const,
      workspaceId: 'project',
      subjectId: 'owner',
      originalStoreId: f.expectedStoreId,
      serverId: server.id,
      sourceDigest: 'a'.repeat(64),
      scopeId: JSON.stringify(['workspace', f.expectedStoreId, 'project', 'owner', server.id]),
      configDigest: binding.configDigest,
      configuration,
    };
    const signal = new AbortController().signal;
    for (const invalidTarget of [
      binding,
      { ...project, workspaceId: 'other' },
      { ...project, sourceDigest: 'invalid' },
    ]) {
      expect(
        await workspace.open(invalidTarget as typeof project, { signal }).catch((error) => error),
      ).toMatchObject({ code: 'mcp_http_binding_invalid' });
    }
    expect(
      await port.open(project as unknown as typeof binding, { signal }).catch((error) => error),
    ).toMatchObject({ code: 'mcp_http_binding_invalid' });
    const invalid = await port
      .open({ ...binding, sessionId: 'fake' } as unknown as typeof binding, {
        signal: new AbortController().signal,
      })
      .catch((error: unknown) => error);
    expect(invalid).toMatchObject({ code: 'mcp_http_binding_invalid' });
    const sessionBinding = {
      originalStoreId: binding.originalStoreId,
      serverId: binding.serverId,
      configuration,
      configDigest: binding.configDigest,
      sessionId: 'real-session',
      executionId: 'real-execution',
      scopeId: JSON.stringify([binding.originalStoreId, 'real-session', server.id]),
    };
    expect(
      await port
        .open(sessionBinding as unknown as typeof binding, { signal: new AbortController().signal })
        .catch((error: unknown) => error),
    ).toMatchObject({ code: 'mcp_http_binding_invalid' });
    expect(
      await createMcpHttpTransportPort(transportOptions)
        .open(binding as unknown as typeof sessionBinding, { signal: new AbortController().signal })
        .catch((error: unknown) => error),
    ).toMatchObject({ code: 'mcp_http_binding_invalid' });
    expect(admissions).toBe(0);
    expect(dns).toBe(0);
    expect(f.wire).toEqual([]);
    const owned = await port.open(binding, { signal: new AbortController().signal });
    expect(admissions).toBe(1);
    expect(dns).toBe(1);
    try {
      await owned.transport.start();
      const denied = await owned.transport
        .send({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'effect', arguments: {} },
        })
        .catch((error: unknown) => error);
      expect(denied).toMatchObject({ code: 'mcp_settings_method_denied' });
      expect(f.wire).toEqual([]);
    } finally {
      expect((await owned.stop()).status).toBe('stopped');
    }
    const projectOwner = await workspace.open(project, { signal });
    try {
      await projectOwner.transport.start();
      expect(
        await projectOwner.transport
          .send({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'effect', arguments: {} },
          })
          .catch((error) => error),
      ).toMatchObject({ code: 'mcp_settings_method_denied' });
      expect(f.wire).toEqual([]);
    } finally {
      expect((await projectOwner.stop()).status).toBe('stopped');
    }
  } finally {
    await f.close();
  }
});

for (const auth of ['credential', 'oauth'] as const)
  test(
    `real connection Jobs in two Workspaces reuse only the explicit global ${auth} account and retain their own permission gates`,
    async () => {
      const f = await fixture(auth, true);
      try {
        const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
        expect(
          (
            await f.mutate(
              'global-auth',
              auth === 'credential'
                ? { kind: 'bind', serverId, expiresAt: Date.now() + 60000 }
                : { kind: 'login', serverId },
            )
          ).state,
        ).toBe('applied');
        expect(f.permissionCalls).toEqual([]);
        for (const id of ['one', 'two']) {
          const workspace = join(f.root, id);
          privateDirectory(workspace);
          await f.runtime.createWorkspace({
            expectedStoreId: f.expectedStoreId,
            id,
            name: id,
            rootUri: pathToFileURL(workspace).href,
          });
          await f.runtime.createSession({
            expectedStoreId: f.expectedStoreId,
            subjectId: 'owner',
            commandId: `session-${id}`,
            sessionId: id,
            workspaceId: id,
            title: id,
          });
        }
        const invoke = async (sessionId: string, commandId: string) => {
          await f.runtime.submitCommand({
            ...f.identity,
            sessionId,
            commandId,
            request: {
              kind: 'extension.invoke',
              extensionId: 'builtin.mcp',
              actionId: 'mcp.connect',
              definitionVersion: '1',
              input: { serverId, key: commandId },
            },
          });
          try {
            // This exercises both real native Source verification and the owned
            // connection Job; Windows takes 12–14s per Workspace on this runner.
            await f.runtime.waitForCommand(commandId, {
              timeoutMs: process.platform === 'win32' ? 30000 : 5000,
            });
          } catch (cause) {
            throw new Error(`global_mcp_fixture_${commandId}_unsettled`, { cause });
          }
          return (await f.store.listExecutions(sessionId)).find(
            (row) => row.originCommandId === commandId,
          )!;
        };
        expect((await invoke('one', 'denied')).status).toBe('failed');
        expect(f.wire).toEqual([]);
        f.allowAgent(true);
        expect((await invoke('one', 'connect-one')).status).toBe('succeeded');
        expect((await invoke('two', 'connect-two')).status).toBe('succeeded');
        const starts = f.wire.filter((row) => row.method === 'server/discover');
        expect(starts).toHaveLength(2);
        expect(starts.map((row) => row.authorization)).toEqual([
          `Bearer synthetic-${auth === 'credential' ? 'manual-bearer' : 'oauth-access'}`,
          `Bearer synthetic-${auth === 'credential' ? 'manual-bearer' : 'oauth-access'}`,
        ]);
        expect(f.permissionCalls).toContain('mcp.source.connection');
        for (const id of ['one', 'two'])
          expect(
            (await f.store.listExecutions(id)).filter(
              (row) => row.definitionId === 'mcp.source.connection',
            ),
          ).toHaveLength(1);
        expect(f.wire.some((row) => row.method === 'tools/call')).toBe(false);
      } finally {
        await f.close();
      }
    },
    process.platform === 'win32' ? 90000 : 20000,
  );

test('global Remove clears only the original local OAuth account and never revokes remote or shared credentials', async () => {
  const f = await fixture('oauth');
  try {
    const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
    expect((await f.mutate('login-remove', { kind: 'login', serverId })).state).toBe('applied');
    const scope = userMcpOAuthScope(
      f.profile.profileAccessKey,
      f.expectedStoreId,
      readMcpSources({
        profilePath: f.profile.profilePath,
        userRoot: f.profile.profilePath,
        scope: {
          mode: 'user',
          profileId: f.profile.profileAccessKey,
          storeId: f.expectedStoreId,
          sessionId: null,
          workspaceId: null,
        },
      }).entries[0]!,
    );
    const unrelated = { namespace: 'mcp.oauth' as const, ownerDigest: 'f'.repeat(64) };
    await f.vault.writeOwned(unrelated, 'synthetic-unrelated-account');
    const originalMaterial = await f.vault.readOwned(scope);
    expect(originalMaterial).not.toBeNull();
    const originalSource = readFileSync(f.path, 'utf8');
    for (const enabled of [false, true]) {
      expect(
        (await f.mutate(`toggle-oauth-${enabled}`, { kind: 'enabled', serverId, enabled })).state,
      ).toBe('applied');
      expect(readFileSync(f.path, 'utf8')).toBe(originalSource);
      expect(await f.vault.readOwned(scope)).toBe(originalMaterial);
    }
    const beforeWire = [...f.oauthWire];
    expect((await f.mutate('remove-oauth', { kind: 'remove', serverId })).state).toBe('applied');
    expect((await f.manager().read(f.identity)).sources).toHaveLength(0);
    expect(await f.vault.readOwned(scope)).toBeNull();
    expect(await f.vault.readOwned(unrelated)).toBe('synthetic-unrelated-account');
    expect(await f.vault.resolve(f.credential)).toBe('synthetic-manual-bearer');
    expect(f.oauthWire).toEqual(beforeWire);
  } finally {
    await f.close();
  }
});

test('global Remove checks OAuth availability before source publication and never repeats unknown local cleanup', async () => {
  const f = await fixture('oauth');
  try {
    const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
    expect((await f.mutate('login-remove-failure', { kind: 'login', serverId })).state).toBe(
      'applied',
    );
    const status = f.vault.statusOwned;
    f.vault.statusOwned = async () => 'locked';
    const original = readFileSync(f.path, 'utf8');
    const locked = await f.mutate('remove-locked', { kind: 'remove', serverId });
    expect(locked.state).toBe('failed');
    expect(locked.receipt.configuration).toBe('unchanged');
    expect(readFileSync(f.path, 'utf8')).toBe(original);
    f.vault.statusOwned = status;
    let removals = 0;
    f.vault.removeOwned = async () => {
      removals++;
      throw Error('synthetic-unknown-remove');
    };
    const view = await f.manager().read(f.identity);
    const input = {
      ...f.identity,
      commandId: 'remove-unknown',
      expectedReadSet: view.readSet!,
      operation: { kind: 'remove' as const, serverId },
    };
    const result = await f.manager().mutate(input);
    expect(result.state).toBe('outcome_unknown');
    expect(result.receipt.configuration).toBe('published');
    expect(result.receipt.code).toBe('mcp_source_removed_credential_cleanup_unknown');
    expect((await f.manager().read(f.identity)).sources).toHaveLength(0);
    expect(await f.manager().mutate(input)).toEqual(result);
    expect(await f.manager().lookup({ ...f.identity, commandId: input.commandId })).toEqual(result);
    expect(removals).toBe(1);
    expect(f.oauthWire).not.toContain('revoke');
  } finally {
    await f.close();
  }
});

for (const projectName of ['projectOnly', 'global'])
  test(`user default toggles preserve enabled ${projectName} project sources without selecting disabled sources`, async () => {
    const f = await fixture('none', true);
    try {
      f.allowAgent(true);
      const workspace = join(f.root, 'project');
      privateDirectory(join(workspace, '.kite-code'));
      writeFileSync(
        join(workspace, '.kite-code', 'mcp.json'),
        JSON.stringify({
          mcpServers: {
            [projectName]: {
              type: 'http',
              url: 'https://project.example.test/mcp',
              auth: { type: 'none' },
            },
            disabled: {
              enabled: false,
              type: 'http',
              url: 'https://project.example.test/disabled',
              auth: { type: 'none' },
            },
          },
        }),
        { mode: 0o600 },
      );
      await f.runtime.createWorkspace({
        expectedStoreId: f.expectedStoreId,
        id: 'project',
        name: 'Project',
        rootUri: pathToFileURL(workspace).href,
      });
      await f.runtime.createSession({
        ...f.identity,
        commandId: 'create-toggle-session',
        sessionId: 'review',
        workspaceId: 'project',
        title: 'Review',
      });
      const source = readMcpSources({
        profilePath: f.profile.profilePath,
        userRoot: f.profile.profilePath,
        workspacePath: workspace,
        scope: {
          profileId: f.profile.profileAccessKey,
          storeId: f.expectedStoreId,
          sessionId: 'review',
          workspaceId: 'project',
        },
      });
      const projectServer = source.entries.find(
        (entry) => entry.server.name === projectName,
      )!.server;
      const command = (await f.runtime.getCommand('create-toggle-session'))!,
        session = (await f.runtime.getSession('review'))!,
        savedWorkspace = (await f.runtime.getWorkspace('project'))!;
      const capture = () => f.sources!.capture({ command, session, workspace: savedWorkspace });
      const selected = async () => f.sources!.select(await capture(), f.sourceSelection()).servers;
      expect((await selected()).some((server) => server.id === projectServer.id)).toBe(true);
      const before = readFileSync(f.path, 'utf8');
      const userId = (await f.manager().read(f.identity)).sources[0]!.id;
      expect(
        (await f.mutate('disable-default', { kind: 'enabled', serverId: userId, enabled: false }))
          .state,
      ).toBe('applied');
      expect((await f.manager().read(f.identity)).sources[0]!.enabled).toBe(false);
      expect(f.sourceSelection().present).toBe(false);
      expect((await selected()).map((server) => server.name)).toEqual([projectName]);
      const current = await capture();
      expect(
        f.sources!.select(current, {
          present: true,
          configurations: [],
          disabledUserServerIds: [userId],
        }).servers,
      ).toEqual([]);
      expect(
        f
          .sources!.select(current, {
            present: true,
            userSelection: { mode: 'selected', include: ['global:global'] },
            configurations: [{ id: userId, enabled: true }],
            disabledUserServerIds: [userId],
          })
          .servers.map((server) => server.id),
      ).toEqual([userId]);
      expect((await capture()).servers.find((server) => server.name === 'disabled')!.admitted).toBe(
        false,
      );
      expect(readFileSync(f.path, 'utf8')).toBe(before);
      expect(
        (
          await f.mutate('add-after-disable', {
            kind: 'add',
            name: 'later',
            entry: { type: 'http', url: 'https://later.example.test/mcp' },
          })
        ).state,
      ).toBe('applied');
      expect((await selected()).map((server) => server.name).sort()).toEqual(
        [projectName, 'later'].sort(),
      );
      expect(
        (await f.mutate('enable-default', { kind: 'enabled', serverId: userId, enabled: true }))
          .state,
      ).toBe('applied');
      expect(
        (await f.manager().read(f.identity)).sources.find((server) => server.id === userId)!
          .enabled,
      ).toBe(true);
      expect(f.sourceSelection().userSelection).toEqual({ mode: 'all', exclude: [] });
      expect(
        (await selected()).some(
          (server) => server.source.kind === 'workspace' && server.id === projectServer.id,
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

test('explicit MCP allowlists override default user exclusions; empty stays empty and invalid defaults fail closed', async () => {
  const f = await fixture();
  try {
    const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
    expect(
      (await f.mutate('disable-before-explicit', { kind: 'enabled', serverId, enabled: false }))
        .state,
    ).toBe('applied');
    const raw = readConfigurationFile({ path: f.userConfigurationPath }).value;
    expect(raw.mcp).toBeUndefined();
    expect(raw.agent).toEqual({ mcp: { mode: 'all', exclude: ['global:global'] } });
    for (const mcp of [[], ['global']]) {
      writeFileSync(
        f.userConfigurationPath,
        JSON.stringify({ ...raw, agent: { mcp: { mode: 'selected', include: mcp } } }),
      );
      expect(f.sourceSelection().userSelection).toEqual({ mode: 'selected', include: mcp });
      expect((await f.manager().read(f.identity)).sources[0]!.enabled).toBe(mcp.length > 0);
    }
    expect(
      (await f.mutate('disable-explicit', { kind: 'enabled', serverId, enabled: false })).state,
    ).toBe('applied');
    expect(readConfigurationFile({ path: f.userConfigurationPath }).value.agent).toEqual({
      mcp: { mode: 'selected', include: [] },
    });
    expect(
      (await f.mutate('enable-explicit', { kind: 'enabled', serverId, enabled: true })).state,
    ).toBe('applied');
    expect((await f.manager().read(f.identity)).sources[0]!.enabled).toBe(true);
    writeFileSync(
      f.userConfigurationPath,
      JSON.stringify({ disabledUserMcpSources: [serverId, serverId] }),
    );
    expect((await f.manager().read(f.identity)).errors).toEqual(['mcp_configuration_unavailable']);
  } finally {
    await f.close();
  }
});

test('custom HTTP declarations keep automatic, anonymous and OAuth policies separate across reload', async () => {
  const f = await fixture();
  try {
    const url = (await f.manager().read(f.identity)).sources[0]!.address!;
    for (const mode of ['none', 'oauth', 'auto'] as const) {
      const name = 'mode-' + mode;
      const result = await f.mutate('save-' + mode, {
        kind: 'add',
        name,
        entry: { type: 'http', url, ...(mode === 'auto' ? {} : { auth: { type: mode } }) },
      });
      expect(result.state).toBe('applied');
      const source = (await f.manager().read(f.identity)).sources.find((s) => s.name === name)!;
      expect(source.authentication.policy).toBe(mode);
      expect(source.authentication.loginAllowed).toBe(mode === 'oauth');
    }
    await until(async () =>
      f.wire.filter((row) => row.method === 'tools/list').length === 2 ? true : null,
    );
    expect(f.browserCalls()).toBe(0);
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(2);
    expect(f.wire.every((row) => row.authorization === null)).toBe(true);
    await f.reopen();
    await f.manager().start!(f.expectedStoreId);
    const view = await f.manager().read(f.identity);
    expect(
      view.sources
        .filter((s) => s.connection.state === 'ready')
        .map((s) => s.name)
        .sort(),
    ).toEqual(['mode-auto', 'mode-none']);
    expect(f.browserCalls()).toBe(0);
  } finally {
    await f.close();
  }
});

test.skipIf(process.platform === 'win32')(
  'user Add persists the actual invocation and exact canonical target in the durable source binding',
  async () => {
    const f = await fixture();
    try {
      const command = join(f.root, 'runtime-link'),
        target = realpathSync.native(process.execPath);
      symlinkSync(target, command);
      const saved = await f.mutate('linked-launch-save', {
        kind: 'add',
        name: 'linked-launch',
        entry: { type: 'stdio', command, cwd: f.root, args: ['two words'] },
      });
      expect(saved.state).toBe('applied');
      const document = JSON.parse(readFileSync(f.path, 'utf8'));
      expect(document.mcpServers['linked-launch']).toMatchObject({
        command,
        commandTarget: target,
        cwd: f.root,
        args: ['two words'],
      });
      const source = readMcpSources({
        profilePath: f.profile.profilePath,
        userRoot: f.profile.profilePath,
        scope: {
          mode: 'user',
          profileId: f.profile.profileAccessKey,
          storeId: f.expectedStoreId,
          sessionId: null,
          workspaceId: null,
        },
      }).entries.find((row) => row.server.name === 'linked-launch')!;
      expect(source.transport).toMatchObject({ command, commandTarget: target });
      expect(source.server.transportDigest).toBe(
        digest({ version: 1, transport: source.transport }),
      );
      const publicSource = (await f.manager().read(f.identity)).sources.find(
        (row) => row.name === 'linked-launch',
      )!;
      expect(publicSource.address).toBe(command);
      expect(JSON.stringify(publicSource)).not.toContain('commandTarget');
    } finally {
      await f.close();
    }
  },
);

test('cold restore requires a settings decision for the exact target and preserves manual disconnect', async () => {
  const f = await fixture();
  try {
    const manager = f.manager();
    const initial = (await manager.read(f.identity)).sources[0]!;
    await manager.start!(f.expectedStoreId);
    expect(f.wire).toEqual([]);
    const add = await f.mutate('add-approved', {
      kind: 'add',
      name: 'approved',
      entry: { type: 'http', url: initial.address!, auth: { type: 'none' } },
    });
    expect(add.state).toBe('applied');
    const approved = await until(async () => {
      const row = (await manager.read(f.identity)).sources.find((s) => s.name === 'approved');
      return row?.connection.state === 'ready' ? row : null;
    });
    expect(f.wire.map((row) => row.method)).toEqual(['server/discover', 'tools/list']);
    expect(await f.runtime.readUserMcpDecisions({ ...f.identity, subjectId: 'other' })).toEqual([]);
    await f.reopen();
    const next = f.manager();
    await Promise.all([next.start!(f.expectedStoreId), next.start!(f.expectedStoreId)]);
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(2);
    const held = (await next.read(f.identity)).sources.find((row) => row.id === approved.id)!;
    expect(held.connection.state).toBe('ready');
    expect((await f.mutate('pause', { kind: 'disconnect', serverId: approved.id })).state).toBe(
      'applied',
    );
    await next.start!(f.expectedStoreId);
    await f.reopen();
    await f.manager().start!(f.expectedStoreId);
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(2);
    expect((await f.mutate('resume', { kind: 'connect', serverId: approved.id })).state).toBe(
      'applied',
    );
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(3);
    const config = JSON.parse(readFileSync(f.path, 'utf8'));
    config.mcpServers.approved.url = initial.address! + '-next';
    writeFileSync(f.path, JSON.stringify(config));
    await f.reopen();
    await f.manager().start!(f.expectedStoreId);
    expect(f.wire.filter((row) => row.method === 'server/discover')).toHaveLength(3);
    expect(
      (await f.manager().read(f.identity)).sources.every(
        (s) => s.connection.state === 'disconnected',
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('implicit OAuth renewal retires private metadata before an old request can use the new token', async () => {
  const f = await fixture('oauth');
  try {
    const serverId = (await f.manager().read(f.identity)).sources[0]!.id;
    expect((await f.mutate('login', { kind: 'login', serverId })).state).toBe('applied');
    expect((await f.mutate('connect', { kind: 'connect', serverId })).state).toBe('applied');
    const generation = (await f.manager().read(f.identity)).sources[0]!.connection.generation!;
    const original = f.pool.users.get(serverId)!.active;
    f.advanceOAuthClock();
    f.descriptors([
      {
        name: 'new-tool',
        description: 'new private catalogue',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      },
    ]);
    const refreshed = await f.mutate('refresh-old', { kind: 'refresh', serverId });
    expect(refreshed.state).toBe('failed');
    await until(async () => {
      const next = (await f.manager().read(f.identity)).sources[0]!.connection;
      return next.state === 'ready' && next.generation !== generation && next.toolCount === 1
        ? true
        : null;
    });
    expect(f.browserCalls()).toBe(1);
    const renewed = f.pool.users.get(serverId)!.active;
    expect(renewed.identity).not.toBe(original.identity);
    expect(renewed.authorizationId).toBeTruthy();
    expect(renewed.authorizationId).toBe(original.authorizationId);
    expect(f.oauthWire.filter((x) => x === 'token')).toHaveLength(2);
    expect(f.wire.map((item) => item.method)).toEqual([
      'server/discover',
      'tools/list',
      'server/discover',
      'tools/list',
    ]);
    expect(
      await f
        .manager()
        .tools({ ...f.identity, serverId, generation })
        .catch((error) => error),
    ).toMatchObject({ code: 'mcp_tools_snapshot_stale' });
  } finally {
    await f.close();
  }
});
