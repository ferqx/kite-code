import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createConnection, type Socket } from 'node:net';
import {
  type CredentialBackend,
  createCredentialVault,
  createTemporaryCredentialBackend,
} from '@kite-ai/agent/config';
import { createMcpOAuthBrowser } from '../../src/mcp-oauth-browser';
import { decodeMcpOAuthLauncherObservation } from '../../src/mcp-oauth-launcher-evidence';
import { createMcpOAuthSession, type McpOAuthSessionOptions } from '../../src/mcp-oauth-session';

test('explicit OAuth uses only the OS external URL handler and reports launch failure without a fallback', async () => {
  const url = new URL(
    'https://login.example.test/authorize?state=opaque-test-state&scope=read%20write',
  );
  const signal = new AbortController().signal;
  const argv =
    process.platform === 'darwin'
      ? ['/usr/bin/open', url.href]
      : ['rundll32.exe', 'url.dll,FileProtocolHandler', url.href];
  const launches: string[][] = [];
  for (const exit of [0, 1]) {
    const launch = createMcpOAuthBrowser((args, options) => {
      launches.push(args);
      expect(options).toEqual({ stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
      return Bun.spawn([process.execPath, '-e', `process.exit(${exit})`], options);
    });
    if (exit) await expect(launch(url, signal)).rejects.toThrow('mcp_oauth_browser_unavailable');
    else await launch(url, signal);
    expect(launches).toEqual(exit ? [argv, argv] : [argv]);
  }
  const missing = createMcpOAuthBrowser((args) => {
    launches.push(args);
    throw Error('fixture: no external handler');
  });
  await expect(missing(url, signal)).rejects.toThrow('mcp_oauth_browser_unavailable');
  for (const input of [
    'http://example.test',
    'file:///authorize',
    'https://unsafe:credentials@example.test/',
    'https://example.test/#bad',
  ]) {
    await expect(missing(new URL(input), signal)).rejects.toThrow(
      'mcp_oauth_authorization_url_invalid',
    );
  }
  await expect(missing(url, AbortSignal.abort())).rejects.toThrow();
  expect(launches).toEqual([argv, argv, argv]);
});

const scope = { namespace: 'mcp.oauth' as const, ownerDigest: 'c'.repeat(64) };
async function asFixture(
  ownedLauncher = false,
  metadata?: {
    issuer?: string;
    authorization_response_iss_parameter_supported?: unknown;
    client_id_metadata_document_supported?: boolean;
  } | null,
  stallExchange?: () => void,
) {
  const sockets = new Set<Socket>();
  const requests: { path: string; method: string; body: URLSearchParams }[] = [];
  const revokedTokens: string[] = [];
  let invalidRefresh = false,
    authority: string | undefined,
    supportsRevoke = true,
    revokeStatus = 200,
    challenge: string | undefined,
    revokeBarrier: { entered(): void; released: Promise<void> } | undefined;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = new URLSearchParams(Buffer.concat(chunks).toString());
    requests.push({ path: request.url!, method: request.method!, body });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    if (request.url?.startsWith('/.well-known/oauth-protected-resource')) {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          resource: `${base}/mcp`,
          authorization_servers: [authority ?? base],
          scopes_supported: ['tools'],
        }),
      );
    } else if (request.url?.startsWith('/.well-known/')) {
      if (metadata === null) return response.writeHead(404).end();
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          issuer: base,
          ...metadata,
          authorization_endpoint: `${ownedLauncher ? base.replace('http:', 'https:') : base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          ...(supportsRevoke ? { revocation_endpoint: `${base}/revoke` } : {}),
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
        }),
      );
    } else if (request.url === '/register') {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          client_id: 'owned-client',
          ...JSON.parse(Buffer.concat(chunks).toString()),
        }),
      );
    } else if (request.url === '/token') {
      if (stallExchange) return stallExchange();
      if (
        body.get('grant_type') === 'authorization_code' &&
        (!challenge ||
          createHash('sha256')
            .update(body.get('code_verifier') ?? '')
            .digest('base64url') !== challenge ||
          body.get('code') !== 'owned-code')
      ) {
        response
          .writeHead(400, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      if (body.get('grant_type') === 'refresh_token' && invalidRefresh) {
        response
          .writeHead(400, { 'content-type': 'application/json' })
          .end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          access_token: 'owned-access',
          refresh_token: 'owned-refresh',
          token_type: 'Bearer',
          expires_in: 60,
        }),
      );
    } else if (request.url === '/revoke') {
      if (revokeBarrier) {
        revokeBarrier.entered();
        await revokeBarrier.released;
      }
      revokedTokens.push(body.get('token') ?? '');
      response.writeHead(revokeStatus).end('');
    } else response.writeHead(404).end();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
    requests,
    sockets,
    revokedTokens,
    challenge(value: string) {
      challenge = value;
    },
    changeAuthority(url: string) {
      authority = new URL(url).origin;
    },
    invalidRefresh() {
      invalidRefresh = true;
    },
    noRevoke() {
      supportsRevoke = false;
    },
    failAfterRevoke() {
      revokeStatus = 500;
    },
    holdRevoke(value: { entered(): void; released: Promise<void> }) {
      revokeBarrier = value;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      expect(sockets.size).toBe(0);
    },
  };
}
function sessionOptions(
  f: Awaited<ReturnType<typeof asFixture>>,
  backend: CredentialBackend = createTemporaryCredentialBackend(),
  ownedLauncher = false,
) {
  const controller = new AbortController(),
    vault = createCredentialVault({ backend });
  let opened = 0,
    clock = 1000,
    callback: URL | undefined;
  const options: { -readonly [K in keyof McpOAuthSessionOptions]: McpOAuthSessionOptions[K] } = {
    vault,
    scope,
    serverUrl: f.url,
    signal: controller.signal,
    assertFresh() {},
    callbackTimeoutMs: 1000,
    now: () => clock,
    network: { allowLoopbackForTests: true },
    async openBrowser(url, signal, observe) {
      opened++;
      callback = new URL(url.searchParams.get('redirect_uri')!);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      f.challenge(url.searchParams.get('code_challenge')!);
      callback.searchParams.set('state', url.searchParams.get('state')!);
      callback.searchParams.set('code', 'owned-code');
      if (ownedLauncher) {
        const browser = createMcpOAuthBrowser((_argv, spawnOptions) =>
          Bun.spawn(
            [
              process.execPath,
              '-e',
              'const response=await fetch(process.argv[1]);if(response.status!==200)process.exit(2);',
              new URL('/.well-known/oauth-protected-resource', f.url).href,
            ],
            spawnOptions,
          ),
        );
        await browser(url, signal, observe);
        // The owned launcher exits before the external browser submits the actual callback.
        expect((await fetch(callback)).status).toBe(200);
      } else expect((await fetch(callback)).status).toBe(200);
    },
  };
  return {
    options,
    vault,
    controller,
    backend,
    opened: () => opened,
    callback: () => callback,
    advance(value = 57000) {
      clock = value;
    },
  };
}
async function callbackClosed(url: URL) {
  const result = await new Promise<string>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port: Number(url.port) });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve('unconfirmed');
    }, 1000);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve('still_open');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(error.code ?? 'unavailable');
    });
  });
  expect(result).toBe('ECONNREFUSED');
}

test('actual SDK DCR/PKCE accepts only exact callback; cold vault resumes and proactive refresh never opens browser or registers', async () => {
  const f = await asFixture(true),
    v = sessionOptions(f, createTemporaryCredentialBackend(), true);
  let callback: URL | undefined;
  const original = v.options.openBrowser;
  v.options.openBrowser = async (url, signal, observe) => {
    callback = new URL(url.searchParams.get('redirect_uri')!);
    const invalid = new URL(callback);
    invalid.searchParams.set('code', 'owned-code');
    invalid.searchParams.set('state', 'wrong');
    expect((await fetch(invalid)).status).toBe(400);
    invalid.searchParams.set('state', url.searchParams.get('state')!);
    const wrongPath = new URL(invalid);
    wrongPath.pathname = '/wrong';
    expect((await fetch(wrongPath)).status).toBe(400);
    expect((await fetch(invalid, { method: 'POST' })).status).toBe(400);
    const duplicate = new URL(invalid);
    duplicate.searchParams.append('code', 'owned-code');
    expect((await fetch(duplicate)).status).toBe(400);
    expect(f.requests.filter((x) => x.path === '/token')).toHaveLength(0);
    await original(url, signal, observe);
    expect((await fetch(invalid)).status).toBe(400);
  };
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    await callbackClosed(callback!);
    const launcher = session.readLauncherEvidence()!;
    expect(launcher).toMatchObject({
      version: 1,
      coverage: 'oauth-launcher-only',
      browserOwnership: 'external',
      ownerPid: process.pid,
      launcher: { exit: { code: 0, signal: null, reaped: true }, kernelState: 'absent' },
    });
    if (process.platform === 'darwin') {
      expect(launcher.launcher.parentPid).toBe(process.pid);
      expect(launcher.launcher.birth).not.toBeNull();
      expect(launcher.launcher.unavailable).toEqual([]);
    } else expect(launcher.launcher.birth).toBeNull();
    expect(Object.isFrozen(launcher.launcher)).toBe(true);
    expect(decodeMcpOAuthLauncherObservation({ ...launcher, url: 'private' })).toBeUndefined();
    expect(
      decodeMcpOAuthLauncherObservation({
        ...launcher,
        launcher: { ...launcher.launcher, exit: { code: 0, signal: 15, reaped: true } },
      }),
    ).toBeUndefined();
    expect(
      decodeMcpOAuthLauncherObservation({
        ...launcher,
        launcher: { ...launcher.launcher, kernelState: 'alive' },
      }),
    ).toBeUndefined();
    expect(JSON.stringify(launcher)).not.toContain('owned-code');
    expect(JSON.stringify(launcher)).not.toContain('owned-access');
    const material = JSON.parse((await v.vault.readOwned(scope))!);
    expect(material.version).toBe(1);
    expect(material.clientInformation.application_type).toBe('native');
    expect(material.tokens.access_token).toBe('owned-access');
    expect(material.codeVerifier).toBeUndefined();
    expect(material.state).toBeUndefined();
    const first = await session.credential();
    expect(first?.tokenRevision).toMatch(/^[a-f0-9-]{36}$/);
    expect(Object.keys(first!).sort()).toEqual(['expiresAt', 'grantId', 'tokenRevision']);
    const registrations = f.requests.filter((x) => x.path === '/register').length;
    const cold = createMcpOAuthSession({
      ...v.options,
      vault: createCredentialVault({ backend: v.backend }),
      openBrowser: async () => {
        throw Error('unexpected_browser');
      },
    });
    expect(await cold.credential()).toEqual(first);
    v.advance();
    const refreshed = await cold.credential();
    expect(refreshed?.tokenRevision).not.toBe(first?.tokenRevision);
    expect(refreshed?.grantId).toBe(first?.grantId);
    expect(refreshed?.expiresAt).toBe(117000);
    expect(v.opened()).toBe(1);
    expect(f.requests.filter((x) => x.path === '/register')).toHaveLength(registrations);
    const grants = f.requests.filter((x) => x.path === '/token');
    expect(grants).toHaveLength(2);
    expect(grants.map((x) => x.body.get('grant_type'))).toEqual([
      'authorization_code',
      'refresh_token',
    ]);
    expect(grants.every((x) => x.method === 'POST' && !x.path.includes('owned-'))).toBe(true);
    expect(grants[0]!.body.get('code')).toBe('owned-code');
    expect(grants[1]!.body.get('refresh_token')).toBe('owned-refresh');
    f.invalidRefresh();
    await expect(cold.refresh()).rejects.toThrow('mcp_oauth_reauth_required');
    v.advance(113000);
    await expect(cold.credential()).rejects.toThrow('mcp_oauth_reauth_required');
    expect(f.requests.filter((x) => x.path === '/register')).toHaveLength(registrations);
    expect(v.opened()).toBe(1);
    // A real launcher remains alive after the callback publishes tokens. A failed
    // cleanup signal must not be swallowed as an ordinary browser error.
    const cleanup = sessionOptions(f);
    let ownedChild: ReturnType<typeof Bun.spawn> | undefined;
    cleanup.options.openBrowser = async (url, signal, observe) => {
      const redirect = new URL(url.searchParams.get('redirect_uri')!);
      f.challenge(url.searchParams.get('code_challenge')!);
      redirect.searchParams.set('state', url.searchParams.get('state')!);
      redirect.searchParams.set('code', 'owned-code');
      const browser = createMcpOAuthBrowser((_argv, options) => {
        const child = Bun.spawn(
          [
            process.execPath,
            '-e',
            'const response=await fetch(process.argv[1]);if(response.status!==200)process.exit(2);setInterval(()=>{},1000);await new Promise(()=>{});',
            redirect.href,
          ],
          options,
        );
        ownedChild = child;
        return new Proxy(child, {
          get(target, key) {
            if (key === 'kill')
              return () => {
                throw new Error('injected_launcher_signal_failure');
              };
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      });
      await browser(url, signal, observe);
    };
    try {
      const session = createMcpOAuthSession(cleanup.options);
      await expect(session.login()).rejects.toThrow('mcp_oauth_cleanup_unknown');
      expect(JSON.parse((await cleanup.vault.readOwned(scope))!).tokens.access_token).toBe(
        'owned-access',
      );
      expect(session.readLauncherEvidence()?.launcher.exit).toBeNull();
    } finally {
      cleanup.controller.abort();
      if (ownedChild) {
        ownedChild.kill('SIGKILL');
        await ownedChild.exited;
      }
    }
  } finally {
    v.controller.abort();
    await f.close();
  }
}, 10000);

test('cold SDK v1 grants survive rejected reauthorization and rotate once without registration', async () => {
  const f = await asFixture();
  const backing = createTemporaryCredentialBackend();
  const issuer = new URL(f.url).origin;
  const tokenRevision = crypto.randomUUID();
  // Existing private v1 records have no SDK v2 issuer stamps or application_type.
  const legacy = JSON.stringify({
    version: 1,
    kind: 'mcp.oauth',
    ownerDigest: scope.ownerDigest,
    clientInformation: {
      client_id: 'legacy-client',
      redirect_uris: ['http://127.0.0.1:54321/oauth/callback'],
      token_endpoint_auth_method: 'none',
    },
    tokens: {
      token_type: 'Bearer',
      access_token: 'legacy-user:legacy-grant:opaque',
      refresh_token: 'legacy-refresh',
      expires_in: 60,
    },
    issuedAt: 1000,
    expiresAt: 61000,
    tokenRevision,
    discoveryState: {
      authorizationServerUrl: `${issuer}/`,
      resourceMetadata: { resource: f.url, authorization_servers: [issuer] },
      authorizationServerMetadata: {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        response_types_supported: ['code'],
      },
    },
  });
  await createCredentialVault({ backend: backing }).writeOwned(scope, legacy);
  let writes = 0;
  const v = sessionOptions(f, {
    ...backing,
    async put(key, value) {
      writes++;
      return backing.put(key, value);
    },
  });
  const session = createMcpOAuthSession(v.options);
  try {
    expect(await session.credential()).toEqual({
      expiresAt: 61000,
      tokenRevision,
      grantId: tokenRevision,
    });
    expect(f.requests).toHaveLength(0);
    const reauth = createMcpOAuthSession({
      ...v.options,
      desktopLogin: { async verify() {}, progress() {} },
      async openBrowser(url) {
        f.challenge(url.searchParams.get('code_challenge')!);
        const callback = new URL(url.searchParams.get('redirect_uri')!);
        callback.searchParams.set('state', url.searchParams.get('state')!);
        callback.searchParams.set('code', 'expired-code');
        await fetch(callback);
      },
    });
    await expect(reauth.login()).rejects.toThrow('mcp_oauth_token_exchange_failed');
    expect(await v.vault.readOwned(scope)).toBe(legacy);
    expect(writes).toBe(0);
    v.advance();
    expect((await session.credential())?.tokenRevision).not.toBe(tokenRevision);
    expect(writes).toBe(1);
    const rotated = await v.vault.readOwned(scope);
    f.invalidRefresh();
    await expect(session.refresh()).rejects.toThrow('mcp_oauth_reauth_required');
    expect(await v.vault.readOwned(scope)).toBe(rotated);
    expect(writes).toBe(1);
    expect(v.opened()).toBe(0);
    const posts = f.requests.filter((r) => r.method === 'POST');
    expect(posts.map((r) => r.body.get('grant_type'))).toEqual([
      'authorization_code',
      'refresh_token',
      'refresh_token',
    ]);
    expect(posts[1]!.body.get('refresh_token')).toBe('legacy-refresh');
    expect(posts.every((r) => r.body.get('client_id') === 'legacy-client')).toBeTrue();
  } finally {
    v.controller.abort();
    await f.close();
  }
});

test('a configured client metadata URL skips registration and remains the client ID on refresh', async () => {
  const f = await asFixture(false, { client_id_metadata_document_supported: true });
  const v = sessionOptions(f);
  const clientId = 'https://client.example.test/metadata.json';
  v.options.clientId = clientId;
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    await session.refresh();
    expect(v.opened()).toBe(1);
    const posts = f.requests.filter((r) => r.method === 'POST');
    expect(posts.map((r) => r.path)).toEqual(['/token', '/token']);
    expect(posts.every((r) => r.body.get('client_id') === clientId)).toBeTrue();
  } finally {
    v.controller.abort();
    await f.close();
  }
});

test('a server without authorization metadata can reuse registration but cannot supply an unverified issuer', async () => {
  const f = await asFixture(false, null);
  const v = sessionOptions(f);
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    await session.refresh();
    const before = await v.vault.readOwned(scope);
    const next = createMcpOAuthSession({
      ...v.options,
      async openBrowser(url) {
        const callback = new URL(url.searchParams.get('redirect_uri')!);
        callback.searchParams.set('state', url.searchParams.get('state')!);
        callback.searchParams.set('code', 'owned-code');
        callback.searchParams.set('iss', new URL(f.url).origin);
        await fetch(callback);
      },
    });
    await expect(next.login()).rejects.toThrow('mcp_oauth_issuer_mismatch');
    expect(f.requests.filter((r) => r.path === '/register')).toHaveLength(1);
    expect(f.requests.filter((r) => r.path === '/token')).toHaveLength(2);
    expect(await v.vault.readOwned(scope)).toBe(before);
  } finally {
    v.controller.abort();
    await f.close();
  }
});

test('a changed authorization server never receives existing grants and only explicit login can register again', async () => {
  const original = await asFixture();
  const next = await asFixture();
  const v = sessionOptions(original);
  try {
    await createMcpOAuthSession(v.options).login();
    const before = await v.vault.readOwned(scope);
    original.changeAuthority(next.url);
    const session = createMcpOAuthSession(v.options);
    await expect(session.refresh()).rejects.toThrow('mcp_oauth_reauth_required');
    await expect(session.revoke()).rejects.toThrow('mcp_oauth_reauth_required');
    expect(next.requests.every((request) => request.method === 'GET')).toBeTrue();
    expect(await v.vault.readOwned(scope)).toBe(before);
    expect(v.opened()).toBe(1);

    const reauth = createMcpOAuthSession({
      ...v.options,
      openBrowser: sessionOptions(next).options.openBrowser,
    });
    await reauth.login();
    expect(next.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([
      '/register',
      '/token',
    ]);
    expect(next.requests.find((r) => r.path === '/token')?.body.get('grant_type')).toBe(
      'authorization_code',
    );
    expect(await v.vault.readOwned(scope)).not.toBe(before);
  } finally {
    v.controller.abort();
    await original.close();
    await next.close();
  }
});

test('actual remote revoke effect followed by HTTP 500 remains unknown and retains the original local tokens', async () => {
  const f = await asFixture(),
    underlying = createTemporaryCredentialBackend();
  let removals = 0;
  const v = sessionOptions(f, {
    ...underlying,
    async remove(id) {
      removals++;
      await underlying.remove(id);
    },
  });
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    const before = JSON.parse((await v.vault.readOwned(scope))!);
    f.failAfterRevoke();
    const error = await session.revoke().catch((error: unknown) => error);
    expect(f.revokedTokens).toEqual(['owned-refresh']);
    expect(f.requests.filter((request) => request.path === '/revoke')).toHaveLength(1);
    expect(error).toMatchObject({ code: 'mcp_oauth_revocation_unknown' });
    expect(String(error)).not.toContain('owned-refresh');
    expect(removals).toBe(0);
    const after = JSON.parse((await v.vault.readOwned(scope))!);
    expect(after.tokens).toEqual(before.tokens);
    expect(after.tokenRevision).toBe(before.tokenRevision);
    expect(v.opened()).toBe(1);
    await callbackClosed(v.callback()!);
  } finally {
    v.controller.abort();
    await f.close();
  }
}, 10000);

test('cancel after actual remote revoke POST reaches the peer preserves unknown and does not remove local material', async () => {
  const f = await asFixture(),
    underlying = createTemporaryCredentialBackend();
  let removals = 0,
    entered!: () => void,
    release!: () => void;
  const reached = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    released = new Promise<void>((resolve) => {
      release = resolve;
    });
  const backend: CredentialBackend = {
    ...underlying,
    async remove(id) {
      removals++;
      await underlying.remove(id);
    },
  };
  const v = sessionOptions(f, backend);
  let pending: Promise<unknown> | undefined;
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    const original = JSON.parse((await v.vault.readOwned(scope))!);
    f.holdRevoke({ entered, released });
    pending = session.revoke().catch((error: unknown) => error);
    await reached;
    expect(f.requests.filter((request) => request.path === '/revoke')).toHaveLength(1);
    const before = await v.vault.readOwned(scope);
    expect(JSON.parse(before!).tokens).toEqual(original.tokens);
    expect(JSON.parse(before!).tokenRevision).toBe(original.tokenRevision);
    v.controller.abort();
    release();
    const error = await pending;
    expect(removals).toBe(0);
    expect(await createCredentialVault({ backend: underlying }).readOwned(scope)).toBe(before);
    expect(error).toMatchObject({ code: 'mcp_oauth_revocation_unknown' });
  } finally {
    release();
    v.controller.abort();
    await pending;
    await f.close();
  }
}, 10000);

test('cancel after remote revoke success and actual native removal starts preserves publication unknown and the real deletion', async () => {
  const f = await asFixture(),
    underlying = createTemporaryCredentialBackend();
  let removals = 0,
    entered!: () => void,
    release!: () => void;
  const reached = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    released = new Promise<void>((resolve) => {
      release = resolve;
    });
  const backend: CredentialBackend = {
    ...underlying,
    kind: 'os',
    async remove(id) {
      removals++;
      entered();
      await released;
      await underlying.remove(id);
    },
  };
  const v = sessionOptions(f, backend);
  let pending: Promise<unknown> | undefined;
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    pending = session.revoke().catch((error: unknown) => error);
    await reached;
    expect(f.requests.filter((request) => request.path === '/revoke')).toHaveLength(1);
    expect(removals).toBe(1);
    v.controller.abort();
    release();
    const error = await pending;
    expect(await createCredentialVault({ backend: underlying }).readOwned(scope)).toBeNull();
    expect(error).toMatchObject({ code: 'mcp_oauth_publication_unknown' });
  } finally {
    release();
    v.controller.abort();
    await pending;
    await f.close();
  }
}, 10000);

test('vault status precedes listener/network/browser; callback timeout and cancel close listener without publishing tokens', async () => {
  const f = await asFixture();
  try {
    for (const status of ['locked', 'unavailable'] as const) {
      const backend = { ...createTemporaryCredentialBackend(), status: async () => status };
      const v = sessionOptions(f, backend);
      await expect(createMcpOAuthSession(v.options).login()).rejects.toThrow(
        status === 'locked' ? 'mcp_credential_store_locked' : 'mcp_credential_store_unavailable',
      );
      expect(v.opened()).toBe(0);
      expect(f.requests).toHaveLength(0);
    }
    for (const kind of ['timeout', 'cancel'] as const) {
      const v = sessionOptions(f);
      let callback: URL | undefined;
      v.options.callbackTimeoutMs = 100;
      v.options.openBrowser = async (url) => {
        callback = new URL(url.searchParams.get('redirect_uri')!);
        if (kind === 'cancel') v.controller.abort();
      };
      await expect(createMcpOAuthSession(v.options).login()).rejects.toThrow(
        kind === 'cancel' ? 'mcp_oauth_cancelled' : 'mcp_oauth_timeout',
      );
      await callbackClosed(callback!);
      expect(await v.vault.readOwned(scope)).toBeNull();
    }
  } finally {
    await f.close();
  }
}, 10000);

test('supported remote revoke sends token only in POST body then removes owned material; unsupported retains it until explicit clear', async () => {
  const f = await asFixture(),
    v = sessionOptions(f);
  try {
    const session = createMcpOAuthSession(v.options);
    await session.login();
    expect(await session.revoke()).toBe('completed');
    expect(await v.vault.readOwned(scope)).toBeNull();
    const revoke = f.requests.filter((x) => x.path === '/revoke');
    expect(revoke).toHaveLength(1);
    expect(revoke[0]!.method).toBe('POST');
    expect(revoke[0]!.body.get('token')).toBe('owned-refresh');
    expect(revoke[0]!.body.get('token_type_hint')).toBe('refresh_token');
    await session.login();
    f.noRevoke();
    const before = JSON.parse((await v.vault.readOwned(scope))!);
    expect(await session.revoke()).toBe('not_supported');
    const after = JSON.parse((await v.vault.readOwned(scope))!);
    expect(after.tokens).toEqual(before.tokens);
    expect(after.tokenRevision).toBe(before.tokenRevision);
    expect(after.clientInformation).toEqual(before.clientInformation);
    expect(f.requests.filter((x) => x.path === '/revoke')).toHaveLength(1);
    await session.clear();
    expect(await session.credential()).toBeNull();
  } finally {
    v.controller.abort();
    await f.close();
  }
}, 10000);

function desktopCallback(
  f: Awaited<ReturnType<typeof asFixture>>,
  v: ReturnType<typeof sessionOptions>,
) {
  let page: Response | undefined;
  const stages: string[] = [];
  v.options.desktopLogin = { async verify() {}, progress: (stage) => stages.push(stage) };
  v.options.openBrowser = async (url) => {
    f.challenge(url.searchParams.get('code_challenge')!);
    const callback = new URL(url.searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', url.searchParams.get('state')!);
    callback.searchParams.set('code', 'owned-code');
    page = await fetch(callback);
  };
  return { stages, response: () => page };
}

for (const end of ['cancel', 'timeout'] as const) {
  test(`desktop callback settles on ${end} while exchanging the code`, async () => {
    const f = await asFixture(false, undefined, () => {
      if (end === 'cancel') v.controller.abort();
    });
    const v = sessionOptions(f);
    const callback = desktopCallback(f, v);
    try {
      await expect(createMcpOAuthSession(v.options).login()).rejects.toThrow(
        end === 'cancel' ? 'mcp_oauth_cancelled' : 'mcp_oauth_timeout',
      );
      expect(callback.stages).toEqual(['browser', 'callback']);
      expect(f.requests.filter((r) => r.path === '/token')).toHaveLength(1);
      const page = callback.response()!;
      expect(page.status).toBe(end === 'cancel' ? 200 : 504);
      expect(await page.text()).toContain(end === 'cancel' ? '已取消授权' : '授权超时');
      expect(await v.vault.readOwned(scope)).toBeNull();
    } finally {
      v.controller.abort();
      await f.close();
    }
  });
}

for (const publish of [true, false]) {
  test(`desktop callback waits for the vault and reports ${publish ? 'saved' : 'unknown'} without exposing secrets`, async () => {
    const f = await asFixture();
    const backing = createTemporaryCredentialBackend();
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const v = sessionOptions(f, {
      ...backing,
      kind: 'os',
      async put(id, value) {
        writing.resolve();
        await release.promise;
        if (!publish) throw Error('private-backend-failure');
        await backing.put(id, value);
      },
    });
    v.options.callbackTimeoutMs = 4000;
    const callback = desktopCallback(f, v);
    try {
      const attempt = createMcpOAuthSession(v.options).login();
      await Promise.race([writing.promise, attempt]);
      await Bun.sleep(30);
      expect(callback.stages).toEqual(['browser', 'callback']);
      expect(callback.response()).toBeUndefined();
      release.resolve();
      if (publish) await attempt;
      else await expect(attempt).rejects.toThrow('mcp_oauth_publication_unknown');
      const page = callback.response()!;
      expect(page.status).toBe(publish ? 200 : 503);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      const text = await page.text();
      expect(text).toContain(publish ? '授权已保存' : '授权结果待确认');
      expect(text).not.toMatch(/owned-code|owned-refresh|owned-access|private-backend-failure/);
      expect(!!(await v.vault.readOwned(scope))).toBe(publish);
    } finally {
      release.resolve();
      v.controller.abort();
      await f.close();
    }
  }, 10000);
}

test('cancel during injected owned native-backend put reports publication unknown while actual published token remains inspectable', async () => {
  const f = await asFixture(),
    underlying = createTemporaryCredentialBackend();
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
  const backend: CredentialBackend = {
    ...underlying,
    kind: 'os',
    async put(id, value) {
      if (JSON.parse(value).tokens) {
        entered();
        await blocked;
      }
      await underlying.put(id, value);
    },
  };
  const v = sessionOptions(f, backend);
  try {
    const pending = createMcpOAuthSession(v.options)
      .login()
      .catch((error) => error);
    await ready;
    v.controller.abort();
    release();
    const error = await pending;
    expect(error.code).toBe('mcp_oauth_publication_unknown');
    expect(String(error)).not.toContain('owned-access');
    const material = JSON.parse(
      (await createCredentialVault({ backend: underlying }).readOwned(scope))!,
    );
    expect(material.tokens.access_token).toBe('owned-access');
    await callbackClosed(v.callback()!);
  } finally {
    release?.();
    v.controller.abort();
    await f.close();
  }
}, 10000);

test('owned backend token put failure remains finite publication unknown and never fabricates a usable credential', async () => {
  const f = await asFixture(),
    underlying = createTemporaryCredentialBackend();
  const backend: CredentialBackend = {
    ...underlying,
    kind: 'os',
    async put(id, value) {
      if (JSON.parse(value).tokens) throw Error('owned-private-backend-detail');
      await underlying.put(id, value);
    },
  };
  const v = sessionOptions(f, backend);
  try {
    const error = await createMcpOAuthSession(v.options)
      .login()
      .catch((error) => error);
    expect(error.code).toBe('mcp_oauth_publication_unknown');
    expect(String(error)).not.toContain('owned-private-backend-detail');
    expect(await createCredentialVault({ backend: underlying }).readOwned(scope)).toBeNull();
    await callbackClosed(v.callback()!);
  } finally {
    v.controller.abort();
    await f.close();
  }
}, 10000);

test('actual OAuth callback after Source freshness drift rejects immediately and closes its listener without exchanging or publishing tokens', async () => {
  const f = await asFixture(),
    underlying = createTemporaryCredentialBackend();
  let tokenWrites = 0;
  const backend: CredentialBackend = {
    ...underlying,
    async put(id, value) {
      if (JSON.parse(value).tokens) tokenWrites++;
      await underlying.put(id, value);
    },
  };
  const v = sessionOptions(f, backend);
  let fresh = true,
    callback: URL | undefined,
    callbackResponse: Promise<Response> | undefined,
    submittedAt = 0;
  v.options.assertFresh = () => {
    if (!fresh) throw Error('owned-source-freshness-changed');
  };
  v.options.openBrowser = async (url) => {
    callback = new URL(url.searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', url.searchParams.get('state')!);
    callback.searchParams.set('code', 'owned-code');
    f.challenge(url.searchParams.get('code_challenge')!);
    fresh = false;
    submittedAt = performance.now();
    callbackResponse = fetch(callback);
    await callbackResponse;
  };
  try {
    const error = await createMcpOAuthSession(v.options)
      .login()
      .catch((error: unknown) => error);
    const elapsed = performance.now() - submittedAt;
    expect((await callbackResponse!).status).toBe(409);
    expect(error).toMatchObject({ code: 'mcp_oauth_scope_changed' });
    expect(elapsed).toBeLessThan(500);
    expect(f.requests.filter((request) => request.path === '/token')).toHaveLength(0);
    expect(tokenWrites).toBe(0);
    expect(await v.vault.readOwned(scope)).toBeNull();
    await callbackClosed(callback!);
  } finally {
    v.controller.abort();
    await f.close();
  }
}, 10000);

test('an exact response issuer works without prior advertisement and unrelated probes cannot claim the login', async () => {
  const f = await asFixture();
  const v = sessionOptions(f);
  const issuer = new URL(f.url).origin;
  v.options.openBrowser = async (url) => {
    f.challenge(url.searchParams.get('code_challenge')!);
    const reply = new URL(url.searchParams.get('redirect_uri')!);
    reply.searchParams.set('code', 'owned-code');
    reply.searchParams.set('state', url.searchParams.get('state')!);
    reply.searchParams.set('iss', issuer);
    for (const [key, value] of [
      ['iss', issuer],
      ['state', 'unknown'],
      ['error', 'access_denied'],
      ['extra', 'ignored'],
    ] as const) {
      const invalid = new URL(reply);
      invalid.searchParams.append(key, value);
      expect((await fetch(invalid)).status).toBe(400);
    }
    const unrelated = new URL(reply);
    unrelated.searchParams.set('state', 'unrelated');
    unrelated.searchParams.set('iss', 'https://unrelated.invalid');
    expect((await fetch(unrelated)).status).toBe(400);
    expect(f.requests.some((r) => r.path === '/token')).toBeFalse();
    expect((await fetch(reply)).status).toBe(200);
  };
  try {
    await createMcpOAuthSession(v.options).login();
    expect(f.requests.filter((r) => r.path === '/token')).toHaveLength(1);
  } finally {
    v.controller.abort();
    await f.close();
  }
});

for (const [label, advertised, iss, denied] of [
  ['required but missing', true, undefined, false],
  ['empty', true, '', false],
  ['unadvertised mismatch', false, 'https://other.invalid', false],
  ['denial from a different issuer', true, 'https://other.invalid', true],
  ['denial without required issuer', true, undefined, true],
  ['verified denial', true, 'matching', true],
] as const) {
  test(`OAuth response issuer: ${label} settles without token exchange or publication`, async () => {
    const f = await asFixture(false, {
      authorization_response_iss_parameter_supported: advertised,
    });
    const v = sessionOptions(f);
    let callback: URL | undefined;
    let response: Promise<Response> | undefined;
    v.options.openBrowser = async (url) => {
      callback = new URL(url.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', url.searchParams.get('state')!);
      if (iss !== undefined)
        callback.searchParams.set('iss', iss === 'matching' ? new URL(f.url).origin : iss);
      if (denied) {
        callback.searchParams.set('error', 'access_denied');
        callback.searchParams.set('error_description', 'private provider detail');
      } else callback.searchParams.set('code', 'owned-code');
      response = fetch(callback);
      await response;
    };
    try {
      const verified = iss === 'matching';
      await expect(createMcpOAuthSession(v.options).login()).rejects.toThrow(
        verified ? 'mcp_oauth_cancelled' : 'mcp_oauth_issuer_mismatch',
      );
      const page = await response!;
      expect(page.status).toBe(verified ? 200 : 400);
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      expect(await page.text()).not.toMatch(/private provider detail|owned-code|other\.invalid/);
      expect(f.requests.filter((r) => r.path === '/token')).toHaveLength(0);
      expect(await v.vault.readOwned(scope)).toBeNull();
      await callbackClosed(callback!);
    } finally {
      v.controller.abort();
      await f.close();
    }
  });
}

test('invalid issuer metadata stops before registration, opening the browser or exchanging a code', async () => {
  for (const metadata of [
    { issuer: 'https://other.invalid' },
    { issuer: 'not a URL' },
    { authorization_response_iss_parameter_supported: 'true' },
  ]) {
    const f = await asFixture(false, metadata);
    const v = sessionOptions(f);
    try {
      await expect(createMcpOAuthSession(v.options).login()).rejects.toThrow(
        'mcp_oauth_discovery_failed',
      );
      expect(v.opened()).toBe(0);
      expect(f.requests.every((r) => r.method === 'GET')).toBeTrue();
      expect(await v.vault.readOwned(scope)).toBeNull();
    } finally {
      v.controller.abort();
      await f.close();
    }
  }
});

test('browser access_denied settles only the original login, closes its listener and never publishes', async () => {
  const f = await asFixture();
  const v = sessionOptions(f);
  let callback: URL | undefined;
  let response: Promise<Response> | undefined;
  v.options.callbackTimeoutMs = 4000;
  v.options.openBrowser = async (url) => {
    callback = new URL(url.searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', url.searchParams.get('state')!);
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('error_description', 'private provider copy');
    response = fetch(callback);
    await response;
  };
  try {
    const start = performance.now();
    await expect(createMcpOAuthSession(v.options).login()).rejects.toThrow('mcp_oauth_cancelled');
    expect(performance.now() - start).toBeLessThan(2000);
    const page = await response!;
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('Authorization cancelled. You may close this page.');
    expect(f.requests.filter((request) => request.path === '/token')).toHaveLength(0);
    expect(await v.vault.readOwned(scope)).toBeNull();
    await callbackClosed(callback!);
  } finally {
    v.controller.abort();
    await f.close();
  }
}, 10000);
