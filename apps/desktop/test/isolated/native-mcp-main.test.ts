import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { acquireProfileAccess } from '@kite-ai/agent/profile-access';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type AgentClient, createClient, type Interaction, type Json } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { createAgentPluginStore } from '@kite-ai/service/agent-plugins';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import { initializeDesktopBuildEnvironment } from '../../../../scripts/development/windows-desktop-environment';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createPermissionManagement } from '../../../service/src/permission-management';
import { lookupNativeMcpResult } from '../../electron/mcp-results';
import { NativeMcpSettings } from '../../electron/mcp-settings';
import { verifyNativeMcpSourceAnswer } from '../../electron/mcp-source-answer';
import { buildWindowsAccess } from '../../scripts/build-windows-access';
import type { NativeMcpOperation, NativeMcpSubmission } from '../../src/native-bridge';
import { memoryPrivateData } from '../private-data.fixture';

const fullDescription = 'Full Native immutable descriptor 雪🙂 '.repeat(3000);
async function fixture(withPlugin = false) {
  const root = realpathSync(temporaryDirectory('kite-native-mcp-main-'));
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  privateDirectory(join(workspace, '.kite-code'));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const wire: string[] = [];
  let browserLaunches = 0;
  let credentialReads = 0,
    posts = 0,
    gets = 0,
    queries = 0,
    drop = false;
  const remote = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { origin, pathname } = new URL(request.url);
      if (pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({ resource: `${origin}/oauth-mcp`, authorization_servers: [origin] });
      }
      if (pathname.startsWith('/.well-known/')) {
        return Response.json({
          issuer: origin,
          authorization_endpoint: 'https://login.example.test/authorize',
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (pathname === '/register')
        return Response.json({
          client_id: 'owned-launcher',
          ...((await request.json()) as object),
        });
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const rpc = (await request.json()) as { method: string; id?: number; params?: unknown };
      if (rpc.id === undefined) return new Response(null, { status: 202 });
      wire.push(rpc.method);
      const url = new URL(request.url);
      if (url.pathname === '/missing-mcp') return new Response(null, { status: 404 });
      if (url.pathname === '/oauth-mcp')
        return new Response(null, {
          status: 401,
          headers: {
            'www-authenticate': `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource"`,
          },
        });
      const result =
        rpc.method === 'server/discover'
          ? {
              supportedVersions: ['2026-07-28'],
              serverInfo: { name: 'owned-native', version: '1' },
              capabilities: { tools: {} },
            }
          : rpc.method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'native_echo',
                    description: fullDescription,
                    inputSchema: {
                      type: 'object',
                      properties: { value: { type: 'string' } },
                      required: ['value'],
                      additionalProperties: false,
                    },
                  },
                ],
              }
            : rpc.method === 'tools/call'
              ? { content: [{ type: 'text', text: 'owned-native-effect' }] }
              : {};
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', ...result },
      });
    },
  });
  privateDirectory(join(root, '.kite-code'));
  const user = join(root, '.kite-code', 'mcp.json'),
    project = join(workspace, '.kite-code', 'mcp.json'),
    config = join(root, '.kite-code', 'kite-code.jsonc');
  writeFileSync(
    user,
    `${JSON.stringify({ mcpServers: { original: { type: 'http', url: remote.url.href, auth: { type: 'none' } }, manual: { type: 'http', url: remote.url.href, auth: { type: 'credential', credentialRef: 'credential:00000000-0000-0000-0000-000000000001' } } } })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(
    project,
    JSON.stringify({
      mcpServers: { project: { type: 'http', url: remote.url.href, auth: { type: 'none' } } },
    }),
    { mode: 0o600 },
  );
  writeFileSync(config, '// Native configuration comment\n{}\n', { mode: 0o600 });
  if (withPlugin) {
    const encode = (body: unknown) => new TextEncoder().encode(JSON.stringify(body));
    createAgentPluginStore(profile.profilePath).install(
      {
        source: 'fixture/portable',
        revision: 'a'.repeat(40),
        files: new Map([
          [
            'plugin.json',
            encode({
              $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
              name: 'portable',
            }),
          ],
          [
            'mcp.json',
            encode({
              $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
              mcpServers: {
                'portable-mcp': { type: 'streamable-http', url: 'https://example.test/mcp' },
              },
            }),
          ],
        ]),
      },
      'w',
    );
  }
  const backend = createTemporaryCredentialBackend();
  const authorizations: string[] = [];
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: config,
    profile,
    observerSubjectId: 'owner',
    credentialBackend: {
      ...backend,
      async resolve(id) {
        credentialReads++;
        return backend.resolve(id);
      },
    },
    mcpSources: {
      http: { allowLoopbackForTests: true },
      oauth: {
        network: { allowLoopbackForTests: true },
        async openBrowser(url) {
          browserLaunches++;
          expect(url.origin).toBe('https://login.example.test');
          throw Error('fixture-external-browser-unavailable');
        },
      },
    },
    permissions: {
      async authorize(request) {
        authorizations.push(`${request.kind}:${request.definitionId}`);
        return { allowed: true, revision: 'owned-native-policy' };
      },
    },
  });
  const store = await openSqliteStore(profile),
    storeId = (await store.getMetadata()).storeId;
  const serial = createWorkspaceSerialLocks(profile);
  host.bindWorkspaceSerialLocks!(serial);
  const runtime = createRuntime({
    store,
    workspaceSerialLocks: serial,
    artifacts: createArtifactStore({ profile, store }),
    extensions: host.extensions,
    conditions: host.conditions,
    permissions: host.permissions!,
    initializeRunRequirements: host.initializeRunRequirements,
    resolveRunConfiguration: host.resolveRunConfiguration,
    resolveRecoveryRunConfiguration: host.resolveRecoveryRunConfiguration,
    supportsExtensionInputs: host.supportsExtensionInputs,
  });
  host.permissionManagement?.(runtime);
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'Native',
    rootUri: pathToFileURL(`${workspace}/`).href,
  });
  await runtime.createSession({
    expectedStoreId: storeId,
    subjectId: 'owner',
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    title: 'Native MCP',
  });
  const controls = createPermissionManagement({ runtime, profile });
  const identity = { expectedStoreId: storeId, subjectId: 'owner' };
  const mode = await controls.readMode({ ...identity, sessionId: 's' });
  expect(
    (
      await controls.setMode({
        ...identity,
        sessionId: 's',
        commandId: 'fixture-mode',
        mode: 'full',
        makeDefault: false,
        ifRevision: mode.revision,
        ifDefaultRevision: mode.defaultRevision,
      })
    ).state,
  ).toBe('applied');
  const trust = await controls.readTrust({ ...identity, workspaceId: 'w' });
  expect(
    (
      await controls.setTrust({
        ...identity,
        workspaceId: 'w',
        commandId: 'fixture-trust',
        trusted: true,
        ifRevision: trust.revision,
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
      })
    ).state,
  ).toBe('applied');
  const currentMode = await controls.readMode({ ...identity, sessionId: 's' });
  const currentTrust = await controls.readTrust({ ...identity, workspaceId: 'w' });
  expect(currentMode).toMatchObject({ mode: 'full', scopeSessionId: 's' });
  expect(currentMode.revision).not.toBe(mode.revision);
  expect(currentTrust.trusted).toBe(true);
  expect(currentTrust.revision).not.toBe(trust.revision);
  const service = await startService({
    runtime,
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
    subjectId: 'owner',
    buildId: 'native-mcp-owned',
    configurationManagement: host.configurationManagement!(runtime),
  });
  const connection = {
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    bootstrap: service.bootstrap,
    expected: {
      profile: service.bootstrap.profile,
      apiMajor: 1,
      requiredCapabilities: [
        'commands',
        'extension_queries',
        'extensions_actions',
        'interactions',
        'configuration_management',
      ],
    },
  } satisfies Parameters<typeof createClient>[0];
  const client = createClient(connection);
  try {
    await client.connect();
  } catch (error) {
    client.disposeNetwork();
    await service.close();
    await runtime.close();
    await store.close();
    remote.stop(true);
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const tracked = new Proxy(client, {
    get(target, property) {
      if (property === 'invokeExtension')
        return async (...args: Parameters<AgentClient['invokeExtension']>) => {
          posts++;
          const result = await target.invokeExtension(...args);
          if (drop) {
            drop = false;
            throw Error('fixture_reply_lost');
          }
          return result;
        };
      if (property === 'getCommand')
        return async (...args: Parameters<AgentClient['getCommand']>) => {
          gets++;
          return target.getCommand(...args);
        };
      if (property === 'queryExtension')
        return async (...args: Parameters<AgentClient['queryExtension']>) => {
          queries++;
          return target.queryExtension(...args);
        };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const data = memoryPrivateData(),
    scope = { generation: 1, selection: 1, storeId, sessionId: 's' };
  const manager = new NativeMcpSettings(
    tracked,
    () => scope,
    () => {},
    data,
  );
  return {
    root,
    workspace,
    profile,
    store,
    runtime,
    client,
    connection,
    tracked,
    manager,
    data,
    scope,
    user,
    project,
    config,
    remote,
    wire,
    get browserLaunches() {
      return browserLaunches;
    },
    authorizations,
    get credentialReads() {
      return credentialReads;
    },
    get posts() {
      return posts;
    },
    get gets() {
      return gets;
    },
    get queries() {
      return queries;
    },
    loseReply() {
      drop = true;
    },
    async close() {
      manager.release();
      client.disposeNetwork();
      await service.close();
      await runtime.close();
      await serial.close();
      await store.close();
      remote.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function settle(
  f: Awaited<ReturnType<typeof fixture>>,
  submission: NativeMcpSubmission,
  decision?: 'approved' | 'rejected' | 'bind' | 'revoke',
  review?: (card: Interaction) => void,
): Promise<NativeMcpSubmission> {
  const deadline = Date.now() + 15000;
  for (;;) {
    const page = await f.client.listInteractions(f.scope.sessionId, {
      storeId: f.scope.storeId,
      state: 'pending',
      limit: 20,
    });
    for (const card of page.interactions) {
      if (card.state !== 'pending') continue;
      const request = card.request as Record<string, Json>;
      if (
        card.kind === 'question' &&
        ['mcp_source_approval', 'mcp_credential_binding'].includes(String(request.kind))
      ) {
        expect(decision).toBeDefined();
        review?.(card);
        const answer = { kind: 'question' as const, answers: { decision: decision! } };
        verifyNativeMcpSourceAnswer(card, answer, f.scope.storeId);
        expect(() =>
          verifyNativeMcpSourceAnswer(
            card,
            { kind: 'question', answers: { decision: decision!, secret: 'never-save' } },
            f.scope.storeId,
          ),
        ).toThrow('mcp_source_question_invalid');
        await f.client.answerInteraction(f.scope.sessionId, card.id, {
          expectedStoreId: f.scope.storeId,
          commandId: crypto.randomUUID(),
          expectedRevision: card.revision,
          answer,
        });
      }
    }
    const result = await f.manager.lookup(submission.commandId);
    if (!['submitting', 'pending', 'outcome_unknown'].includes(result.phase)) return result;
    if (Date.now() > deadline) {
      const original = await f.client.getCommand(submission.commandId);
      const receipt = original.receipt as { executionId?: string };
      const execution = receipt.executionId
        ? await f.client.getExecution(receipt.executionId)
        : undefined;
      const fact =
        submission.actionId === 'mcp.source.add' || submission.actionId === 'mcp.source.remove'
          ? await f.client.queryExtension(
              f.scope.sessionId,
              'builtin.mcp.sources',
              'mcp.source.mutation.result',
              { commandId: submission.commandId },
            )
          : undefined;
      console.error(
        'native MCP original diagnostic',
        JSON.stringify({ original, execution, fact }),
      );
      throw Error(`native_mcp_settle_deadline:${JSON.stringify(result)}`);
    }
    await Bun.sleep(10);
  }
}
async function operate(
  f: Awaited<ReturnType<typeof fixture>>,
  operation: NativeMcpOperation,
  decision?: 'approved' | 'bind' | 'revoke',
) {
  const facts = await f.manager.read();
  if (operation.kind === 'remove')
    await f.manager.removePreview(facts.observationId, operation.serverId, operation.scope);
  const submission = await f.manager.submit(facts.observationId, operation);
  return settle(f, submission, decision);
}

test('workspace MCP source review is one-time, exact, and does not connect on either decision', async () => {
  const f = await fixture();
  try {
    const scope = {
      generation: 1,
      expectedStoreId: f.scope.storeId,
      sessionId: 's',
      workspaceId: 'w',
    };
    const read = () =>
      f.manager.workspaceDirectory({ method: 'settings.workspaceMcp.read', ...scope });
    const review = (reviewId: string) =>
      f.manager.workspaceReview({ method: 'settings.workspaceMcp.review', ...scope, reviewId });
    const lookup = async () => {
      const directory = await read();
      expect(directory.sources).toHaveLength(1);
      const source = directory.sources[0]!;
      expect(source).toMatchObject({ name: 'project', state: 'needs_approval' });
      expect(source.reviewId).toBeDefined();
      return source.reviewId!;
    };
    const userConfig = JSON.parse(readFileSync(f.user, 'utf8'));
    userConfig.mcpServers.project = {
      ...userConfig.mcpServers.original,
      url: new URL('/missing-mcp', f.remote.url).href,
    };
    writeFileSync(f.user, JSON.stringify(userConfig));
    const initialBytes = readFileSync(f.project, 'utf8');
    const stale = await lookup();
    writeFileSync(f.project, initialBytes + '\n');
    await expect(review(stale)).rejects.toThrow('mcp_workspace_directory_changed');
    expect(f.posts).toBe(0);
    expect(f.wire).toEqual([]);
    const stable = await lookup();
    expect(await review(stable)).toEqual({ kind: 'settings.workspaceMcp.reviewRequested' });
    await expect(review(stable)).rejects.toThrow('mcp_workspace_directory_changed');
    expect(f.posts).toBe(1);
    const assertTarget = (card: Interaction) => {
      expect(card.request).toMatchObject({
        kind: 'mcp_source_approval',
        server: { name: 'project', source: { kind: 'workspace' } },
      });
    };
    await settle(f, f.manager.submissions.at(-1)!, 'rejected', assertTarget);
    expect((await read()).sources[0]?.state).toBe('needs_approval');
    expect(f.wire).toEqual([]);
    const secondReview = await lookup();
    await review(secondReview);
    expect((await settle(f, f.manager.submissions.at(-1)!, 'approved', assertTarget)).phase).toBe(
      'completed',
    );
    expect((await read()).sources).toEqual([{ name: 'project', state: 'configured' }]);
    expect(f.posts).toBe(2);
    expect(f.wire).toEqual([]);
    expect(f.credentialReads).toBe(0);
    const available = await f.manager.read();
    const server = available.sources.find(
      (item) => item.name === 'project' && item.source.kind === 'workspace',
    )!;
    const connected = await operate(f, { kind: 'connect', serverId: server.id });
    expect(connected.phase).toBe('completed');
    expect(connected.serverId).toBe(server.id);
    expect(f.wire).toEqual(['server/discover', 'tools/list']);
    const catalog = await f.manager.read();
    expect(catalog.snapshots).toHaveLength(1);
    const result = await f.manager.tools(catalog.observationId, catalog.snapshots[0]!.recordKey, 0);
    expect(result.page.entries).toHaveLength(1);
    expect(result.page.entries[0]).toMatchObject({ label: 'native_echo' });
    expect(f.authorizations).toContain('job:mcp.source.connection');
    expect(f.wire).not.toContain('tools/call');
  } finally {
    await f.close();
  }
}, 20000);

test('Native Main preserves verified authentication and runtime connection failures for recovery', async () => {
  const f = await fixture();
  try {
    const added = await operate(f, {
      kind: 'add',
      scope: 'user',
      name: 'browser-login',
      entry: { type: 'http', url: new URL('/oauth-mcp', f.remote.url).href },
    });
    expect(added.phase).toBe('completed');
    const source = (await f.manager.read()).sources.find(({ name }) => name === 'browser-login')!;
    expect(
      (await operate(f, { kind: 'select', serverId: source.id, scope: 'user', enabled: true }))
        .phase,
    ).toBe('completed');
    const connected = await operate(f, { kind: 'connect', serverId: source.id });
    expect(connected).toMatchObject({
      phase: 'failed',
      error: 'mcp_oauth_login_required',
      fact: { phase: 'failed' },
    });
    expect((await f.manager.lookup(connected.commandId)).error).toBe('mcp_oauth_login_required');
    expect(f.wire).toEqual(['server/discover']);
    expect(f.browserLaunches).toBe(0);
    const login = await operate(f, { kind: 'login', serverId: source.id });
    expect(login).toMatchObject({ phase: 'failed', error: 'mcp_oauth_browser_unavailable' });
    expect(f.browserLaunches).toBe(1);
    expect(JSON.stringify(login)).not.toContain('login.example.test');
    expect((await f.manager.lookup(login.commandId)).error).toBe('mcp_oauth_browser_unavailable');
    expect(f.browserLaunches).toBe(1);
    expect(f.wire).toEqual(['server/discover']);

    await operate(f, {
      kind: 'add',
      scope: 'user',
      name: 'missing-connect',
      entry: { type: 'http', url: new URL('/missing-mcp', f.remote.url).href },
    });
    const missing = (await f.manager.read()).sources.find(
      ({ name }) => name === 'missing-connect',
    )!;
    expect(
      (await operate(f, { kind: 'select', serverId: missing.id, scope: 'user', enabled: true }))
        .phase,
    ).toBe('completed');
    const failed = await operate(f, { kind: 'connect', serverId: missing.id });
    expect(failed).toMatchObject({
      phase: 'failed',
      error: 'mcp_connection_failed',
      fact: { phase: 'failed', reason: 'mcp_connection_not_established' },
    });
    expect((await f.manager.lookup(failed.commandId)).error).toBe('mcp_connection_failed');
    expect(f.wire).toEqual(['server/discover', 'server/discover']);

    const blockedUrl = 'https://198.18.42.33/mcp';
    const blocked = await operate(f, {
      kind: 'add',
      scope: 'user',
      name: 'blocked-destination',
      entry: { type: 'http', url: blockedUrl },
    });
    expect(blocked.phase).toBe('completed');
    const deniedSource = (await f.manager.read()).sources.find(
      ({ name }) => name === 'blocked-destination',
    )!;
    expect(
      (
        await operate(f, {
          kind: 'select',
          serverId: deniedSource.id,
          scope: 'user',
          enabled: true,
        })
      ).phase,
    ).toBe('completed');
    const denied = await operate(f, { kind: 'connect', serverId: deniedSource.id });
    expect(denied).toMatchObject({
      phase: 'failed',
      error: 'mcp_http_destination_denied',
      fact: { phase: 'failed', reason: 'mcp_connection_not_established' },
    });
    const reread = await f.manager.lookup(denied.commandId);
    expect(reread.error).toBe('mcp_http_destination_denied');
    expect(JSON.stringify(reread)).not.toContain(blockedUrl);
    expect(f.wire).toEqual(['server/discover', 'server/discover']);
  } finally {
    await f.close();
  }
}, 30000);

test('Native Main actual HTTP preserves source/selection/binding results, independent connections, immutable descriptors and cold GET-only originals', async () => {
  const f = await fixture();
  try {
    const facts = await f.manager.read();
    expect(facts.servers).toHaveLength(3);
    expect(facts.sources).toHaveLength(3);
    expect(facts.canWrite).toBe(true);
    expect(f.wire).toEqual([]);
    expect(f.credentialReads).toBe(0);
    expect(JSON.stringify(facts)).not.toContain(f.remote.url.href);
    expect(JSON.stringify(facts)).not.toContain('credential:');
    expect(JSON.stringify(facts)).not.toContain('expectedReadSet');
    const original = facts.sources.find((item) => item.name === 'original')!,
      project = facts.sources.find((item) => item.name === 'project')!,
      manual = facts.sources.find((item) => item.name === 'manual')!;
    expect(
      (await operate(f, { kind: 'select', serverId: original.id, scope: 'user', enabled: false }))
        .phase,
    ).toBe('completed');
    expect(readFileSync(f.config, 'utf8')).toContain('Native configuration comment');
    expect(
      (await operate(f, { kind: 'select', serverId: original.id, scope: 'user', enabled: true }))
        .phase,
    ).toBe('completed');
    expect((await operate(f, { kind: 'approve', serverId: project.id }, 'approved')).phase).toBe(
      'completed',
    );
    expect(
      (
        await operate(
          f,
          { kind: 'bind', serverId: manual.id, expiresAt: Date.now() + 3600000 },
          'bind',
        )
      ).phase,
    ).toBe('completed');
    expect(f.wire).toEqual([]);
    expect(f.credentialReads).toBe(0);
    expect(
      (
        await operate(f, {
          kind: 'add',
          scope: 'workspace',
          name: 'added',
          entry: { type: 'http', url: f.remote.url.href },
        })
      ).phase,
    ).toBe('completed');
    const afterAdd = await f.manager.read(),
      added = afterAdd.sources.find((item) => item.name === 'added')!;
    expect(added).toBeDefined();
    expect(
      (await operate(f, { kind: 'remove', scope: 'workspace', serverId: added.id })).phase,
    ).toBe('completed');
    expect(JSON.parse(readFileSync(f.user, 'utf8')).mcpServers.original.type).toBe('http');
    expect(JSON.parse(readFileSync(f.user, 'utf8')).mcpServers.manual.auth.type).toBe('credential');
    const connected = await operate(f, { kind: 'connect', serverId: original.id });
    expect(connected.phase).toBe('completed');
    expect(connected.fact && 'ready' in connected.fact && connected.fact.ready?.toolCount).toBe(1);
    expect(f.wire).toEqual(['server/discover', 'tools/list']);
    const catalogue = await f.manager.read();
    expect(catalogue.snapshots).toHaveLength(1);
    const tools = await f.manager.tools(
      catalogue.observationId,
      catalogue.snapshots[0]!.recordKey,
      0,
    );
    expect(tools.page.entries).toHaveLength(1);
    const readId = 'descriptor-reader',
      opened = await f.manager.descriptor(catalogue.observationId, tools.page.recordKey, 0, readId);
    const parts: Buffer[] = [];
    let offset = 0;
    for (;;) {
      const chunk = f.manager.descriptorRead(readId, offset, 65536);
      parts.push(Buffer.from(chunk.data, 'base64'));
      offset = chunk.nextOffset;
      if (chunk.eof) break;
    }
    expect(offset).toBe(opened.bodyBytes);
    expect(JSON.parse(Buffer.concat(parts).toString('utf8')).description).toBe(fullDescription);
    f.manager.descriptorClose(readId);
    expect(f.wire).toEqual(['server/discover', 'tools/list']);
    const first = f.manager.descriptor(
      catalogue.observationId,
      tools.page.recordKey,
      0,
      'first-reader',
    );
    const second = f.manager.descriptor(
      catalogue.observationId,
      tools.page.recordKey,
      0,
      'second-reader',
    );
    await expect(
      f.manager.descriptor(catalogue.observationId, tools.page.recordKey, 0, 'third-reader'),
    ).rejects.toThrow('mcp_descriptor_observation_changed');
    await expect(
      f.manager.descriptor(catalogue.observationId, tools.page.recordKey, 0, 'second-reader'),
    ).rejects.toThrow('mcp_descriptor_observation_changed');
    f.manager.descriptorClose('first-reader');
    const readers = await Promise.allSettled([first, second]);
    expect(readers[0]!.status).toBe('rejected');
    expect(readers[1]!.status).toBe('fulfilled');
    expect(() => f.manager.descriptorRead('first-reader', 0, 65536)).toThrow(
      'mcp_descriptor_cursor_changed',
    );
    expect(f.manager.descriptorRead('second-reader', 0, 65536).offset).toBe(0);
    f.manager.descriptorClose('second-reader');
    const refresh = await operate(f, {
      kind: 'refresh',
      serverId: original.id,
      commandId: connected.commandId,
    });
    expect(refresh.phase).toBe('completed');
    expect(f.wire.filter((method) => method === 'server/discover')).toHaveLength(1);
    expect(f.wire.filter((method) => method === 'tools/list')).toHaveLength(2);
    const reconnected = await operate(f, {
      kind: 'reconnect',
      serverId: original.id,
      commandId: connected.commandId,
    });
    expect(reconnected.phase).toBe('completed');
    expect(
      reconnected.fact && 'oldStop' in reconnected.fact && reconnected.fact.oldStop.confirmed,
    ).toBe(true);
    expect(f.wire.filter((method) => method === 'server/discover')).toHaveLength(2);
    f.loseReply();
    const observed = await f.manager.read();
    const unknown = await f.manager.submit(observed.observationId, {
      kind: 'select',
      serverId: original.id,
      scope: 'workspace',
      enabled: false,
    });
    expect(unknown.phase).toBe('outcome_unknown');
    const postCount = f.posts;
    expect((await settle(f, unknown)).phase).toBe('completed');
    expect(f.posts).toBe(postCount);
    const counts = { posts: f.posts, gets: f.gets, queries: f.queries, wire: f.wire.length };
    const cold = new NativeMcpSettings(
      f.tracked,
      () => f.scope,
      () => {},
      f.data,
    );
    expect(cold.submissions).toHaveLength(f.data.mcps().length);
    expect({ posts: f.posts, gets: f.gets, queries: f.queries, wire: f.wire.length }).toEqual(
      counts,
    );
    expect((await cold.lookup(unknown.commandId)).phase).toBe('completed');
    expect(f.posts).toBe(counts.posts);
    expect(f.wire.length).toBe(counts.wire);
    const foreign = new NativeMcpSettings(
      new Proxy(f.tracked, {
        get(target, key) {
          if (key === 'serverInfo') return { ...target.serverInfo, storeId: 'foreign-store' };
          return Reflect.get(target, key);
        },
      }),
      () => ({ ...f.scope, storeId: 'foreign-store' }),
      () => {},
      f.data,
    );
    const before = f.gets,
      beforeRows = f.data.mcps();
    const rejected = await foreign.lookup(unknown.commandId);
    expect(rejected.association).toBe('unavailable');
    expect(rejected.phase).toBe('outcome_unknown');
    expect(f.gets).toBe(before);
    expect(f.posts).toBe(counts.posts);
    expect(f.data.mcps()).toEqual(beforeRows);
    const flaky = new NativeMcpSettings(
      new Proxy(f.tracked, {
        get(target, key) {
          if (key === 'getCommand')
            return async () => {
              throw Error('owned_transient_read_failure');
            };
          return Reflect.get(target, key);
        },
      }),
      () => f.scope,
      () => {},
      f.data,
    );
    expect((await flaky.lookup(unknown.commandId)).phase).toBe('outcome_unknown');
    expect(f.data.mcps()).toEqual(beforeRows);
    flaky.release();
    expect(f.authorizations).toContain('job:builtin.mcp/mcp.connect');
    expect(f.authorizations).toContain('job:mcp.source.connection');
    cold.release();
    foreign.release();
  } finally {
    await f.close();
  }
}, 90000);

test('actual Host emits a managed source proof, Main validates the answer, and approval does not connect', async () => {
  const f = await fixture(true);
  try {
    const state = await f.manager.read();
    const source = state.sources.find((entry) => entry.name === 'portable-mcp');
    expect(source).toMatchObject({ admitted: true, reason: null });
    const submitted = await f.manager.submit(state.observationId, {
      kind: 'approve',
      serverId: source!.id,
    });
    const result = await settle(f, submitted, 'approved', (card) => {
      const q = card.request as Record<string, Json>;
      const proof = q.managedPlugin as Record<string, Json>;
      expect(proof.pluginId).toMatch(/^plugin-[a-f0-9]{64}$/);
      expect(proof.revision).toMatch(/^[a-f0-9]{40}:[a-f0-9]{64}:[a-f0-9-]{36}$/);
      const answer = { kind: 'question' as const, answers: { decision: 'approved' } };
      const { managedPlugin, ...ordinaryMismatch } = q;
      expect(managedPlugin).toBeDefined();
      for (const request of [
        ordinaryMismatch,
        { ...q, managedPlugin: { ...proof, pluginId: `plugin-${'f'.repeat(64)}` } },
        { ...q, managedPlugin: { ...proof, revision: String(proof.revision).replace(/^a/, 'b') } },
      ])
        expect(() =>
          verifyNativeMcpSourceAnswer({ ...card, request }, answer, f.scope.storeId),
        ).toThrow('mcp_source_question_invalid');
    });
    expect(result.phase).toBe('completed');
    expect(
      (await f.manager.read()).sources.find((entry) => entry.id === source!.id)?.admitted,
    ).toBe(true);
    expect(f.wire).toEqual([]);
  } finally {
    await f.close();
  }
});

test('cold Main resolves the original cancelled managed source question without replay', async () => {
  const f = await fixture(true);
  try {
    const state = await f.manager.read();
    const source = state.sources.find(({ name }) => name === 'portable-mcp')!;
    f.loseReply();
    const submitted = await f.manager.submit(state.observationId, {
      kind: 'approve',
      serverId: source.id,
    });
    expect(submitted.phase).toBe('outcome_unknown');
    const deadline = Date.now() + 5000;
    let question: Interaction | undefined;
    while (!question) {
      question = (
        await f.client.listInteractions(f.scope.sessionId, {
          storeId: f.scope.storeId,
          state: 'pending',
        })
      ).interactions.find(({ kind }) => kind === 'question');
      if (!question && Date.now() >= deadline) throw Error('original_source_question_unavailable');
      if (!question) await Bun.sleep(10);
    }
    await f.client.cancelCommand(f.scope.sessionId, {
      kind: 'command.cancel',
      expectedStoreId: f.scope.storeId,
      commandId: 'cancel-original-source-question',
      targetCommandId: submitted.commandId,
    });
    for (;;) {
      const { receipt } = await f.client.getCommand(submitted.commandId);
      if ((receipt as { status?: string } | null)?.status === 'cancelled') break;
      if (Date.now() >= deadline) throw Error('original_source_cancellation_unconfirmed');
      await Bun.sleep(10);
    }
    const before = f.posts;
    const cold = new NativeMcpSettings(
      f.tracked,
      () => f.scope,
      () => {},
      f.data,
    );
    try {
      expect(cold.submissions).toMatchObject([
        { commandId: submitted.commandId, phase: 'outcome_unknown' },
      ]);
      const recovered = await cold.lookup(submitted.commandId);
      expect(recovered).toMatchObject({
        commandId: submitted.commandId,
        executionId: question.executionId,
        phase: 'cancelled',
        fact: { phase: 'cancelled', decision: null, proof: null, mutation: null },
      });
      expect(f.data.mcps()).toMatchObject([{ phase: 'cancelled' }]);
      expect(f.posts).toBe(before);
      expect(f.wire).toEqual([]);
      expect(f.credentialReads).toBe(0);
    } finally {
      cold.release();
    }
  } finally {
    await f.close();
  }
}, 30000);

test('a finalized connection rechecks its exact command when the first read saw the provisional receipt', async () => {
  const f = await fixture();
  try {
    const source = (await f.manager.read()).sources.find(({ name }) => name === 'original')!;
    expect(
      (await operate(f, { kind: 'select', serverId: source.id, scope: 'user', enabled: true }))
        .phase,
    ).toBe('completed');
    const connected = await operate(f, { kind: 'connect', serverId: source.id });
    expect(connected.phase).toBe('completed');
    const row = f.data.mcps().find(({ request }) => request.commandId === connected.commandId)!;
    const finalized = await f.client.getCommand(connected.commandId);
    const provisional = {
      ...finalized,
      receipt: { executionId: connected.executionId!, preparingNextAttempt: false },
    };
    const posts = f.posts;
    const endpointRequests = [...f.wire];
    for (const final of [finalized, { ...finalized, receipt: { executionId: 'different' } }]) {
      const reads: string[] = [];
      const client = new Proxy(f.tracked, {
        get(target, key) {
          if (key === 'getCommand')
            return async (commandId: string) => {
              reads.push(commandId);
              return reads.length === 1 ? provisional : final;
            };
          return Reflect.get(target, key, target);
        },
      });
      const result = await lookupNativeMcpResult(client, row);
      expect(reads).toEqual([connected.commandId, connected.commandId]);
      if (final === finalized) expect(result).toEqual(connected);
      else expect(result.phase).toBe('outcome_unknown');
    }
    expect(f.posts).toBe(posts);
    expect(f.wire).toEqual(endpointRequests);
  } finally {
    await f.close();
  }
}, 30000);

test('a cold managed MCP action reads a settled connection in another Session without replay', async () => {
  const f = await fixture(true);
  try {
    const original = (await f.manager.read()).sources.find(({ name }) => name === 'original')!;
    const selection = await operate(f, {
      kind: 'select',
      serverId: original.id,
      scope: 'user',
      enabled: true,
    });
    f.manager.clear(selection.commandId);
    const connected = await operate(f, { kind: 'connect', serverId: original.id });
    expect(connected.phase).toBe('completed');
    const fact = connected.fact;
    if (!fact || !('connection' in fact) || !fact.connection) throw Error('expected_connection');
    const executionId = fact.connection.id;
    await f.client.cancelExecution(f.scope.sessionId, {
      expectedStoreId: f.scope.storeId,
      commandId: 'stop-original-carrier',
      kind: 'execution.cancel',
      executionId,
    });
    const deadline = Date.now() + 5000;
    while ((await f.client.getExecution(executionId)).status !== 'cancelled') {
      if (Date.now() > deadline) throw Error('original_connection_stop_unconfirmed');
      await Bun.sleep(10);
    }
    const originalRow = f.data.mcps()[0]!;
    expect(originalRow).toMatchObject({ phase: 'completed', sessionId: f.scope.sessionId });
    const current = { ...f.scope, sessionId: 'cold-current', selection: 2 };
    await f.client.createSession({
      expectedStoreId: current.storeId,
      workspaceId: 'w',
      sessionId: current.sessionId,
      commandId: 'create-cold-current',
      title: 'Current managed operation',
    });
    const permissions = createPermissionManagement({ runtime: f.runtime, profile: f.profile });
    const identity = {
      expectedStoreId: current.storeId,
      sessionId: current.sessionId,
      subjectId: 'owner',
    };
    const mode = await permissions.readMode(identity);
    expect(
      (
        await permissions.setMode({
          ...identity,
          commandId: 'fixture-cold-current-mode',
          mode: 'full',
          makeDefault: false,
          ifRevision: mode.revision,
          ifDefaultRevision: mode.defaultRevision,
        })
      ).state,
    ).toBe('applied');

    const postCount = f.posts;
    const endpointRequests = [...f.wire];
    const readOriginal: string[] = [];
    const client = new Proxy(f.tracked, {
      get(target, key) {
        if (key === 'getCommand')
          return async (...args: Parameters<AgentClient['getCommand']>) => {
            if (args[0] === connected.commandId) {
              readOriginal.push(args[0]);
              if (readOriginal.length === 1) throw Error('fixture_transient_old_receipt');
            }
            return target.getCommand(...args);
          };
        return Reflect.get(target, key, target);
      },
    });
    const cold = new NativeMcpSettings(
      client,
      () => current,
      () => {},
      f.data,
    );
    const state = await cold.read();
    const managed = state.sources.find(({ name }) => name === 'portable-mcp')!;
    const operation = { kind: 'approve', serverId: managed.id } as const;
    expect(readOriginal).toEqual([]);
    expect(cold.submissions).toMatchObject([
      { commandId: connected.commandId, phase: 'outcome_unknown' },
    ]);
    let authorityChecks = 0;
    const confirmAuthority = () => {
      authorityChecks++;
    };
    const first = cold.submit(state.observationId, operation, confirmAuthority);
    expect(cold.submit(state.observationId, operation, confirmAuthority)).toBe(first);
    await expect(first).rejects.toThrow('mcp_operation_pending');
    expect(readOriginal).toEqual([connected.commandId]);
    expect(authorityChecks).toBe(2);
    expect(f.posts).toBe(postCount);
    expect(f.data.mcps()).toEqual([originalRow]);

    const submitted = await cold.submit(state.observationId, operation, confirmAuthority);
    expect(submitted.sessionId).toBe(current.sessionId);
    expect(submitted.commandId).not.toBe(connected.commandId);
    expect(authorityChecks).toBe(5);
    expect(readOriginal).toEqual([connected.commandId, connected.commandId]);
    expect(
      cold.submissions.find(({ commandId }) => commandId === connected.commandId),
    ).toMatchObject({
      phase: 'completed',
      fact: { live: false, connection: { id: executionId, status: 'cancelled' } },
    });
    expect(
      (await settle({ ...f, manager: cold, scope: current }, submitted, 'approved')).phase,
    ).toBe('completed');
    expect(f.posts).toBe(postCount + 1);
    expect(f.wire).toEqual(endpointRequests);
    expect(f.data.mcps().find(({ request }) => request.commandId === connected.commandId)).toEqual(
      originalRow,
    );
    cold.release();
  } finally {
    await f.close();
  }
}, 30000);

test('new managed MCP actions preserve a cross-Session unresolved card even with a terminal disk hint', async () => {
  const f = await fixture(true);
  try {
    const state = await f.manager.read();
    const managed = state.sources.find(({ name }) => name === 'portable-mcp')!;
    const operation = { kind: 'approve', serverId: managed.id } as const;
    const waiting = await f.manager.submit(state.observationId, operation);
    expect(waiting.phase).toBe('pending');
    const prior = f.data.mcps()[0]!;
    const readCards = () =>
      f.client.listInteractions(f.scope.sessionId, { storeId: f.scope.storeId, state: 'pending' });
    const deadline = Date.now() + 5000;
    let card: Interaction | undefined;
    while (!card) {
      card = (await readCards()).interactions.find(({ kind }) => kind === 'question');
      if (card) break;
      if (Date.now() > deadline) throw Error('original_source_question_unavailable');
      await Bun.sleep(10);
    }
    const current = { ...f.scope, sessionId: 'cold-current', selection: 2 };
    await f.client.createSession({
      expectedStoreId: current.storeId,
      workspaceId: 'w',
      sessionId: current.sessionId,
      commandId: 'create-cold-current',
      title: 'Current managed operation',
    });
    let authorityChecks = 0;
    const check = () => {
      authorityChecks++;
    };
    const postCount = f.posts;
    const cold = new NativeMcpSettings(
      f.tracked,
      () => current,
      () => {},
      f.data,
    );
    const next = await cold.read();
    const ordinaryReads = f.gets;
    expect(() => cold.submit(next.observationId, operation, check)).toThrow(
      'mcp_operation_pending',
    );
    expect(f.gets).toBe(ordinaryReads);
    expect(authorityChecks).toBe(0);
    expect(cold.submissions).toMatchObject([
      { commandId: waiting.commandId, phase: 'outcome_unknown' },
    ]);

    const hinted = memoryPrivateData();
    hinted.beginMcp({ ...prior, phase: 'submitting' });
    hinted.finishMcp(waiting.commandId, 'completed');
    const uncertain = new NativeMcpSettings(
      f.tracked,
      () => current,
      () => {},
      hinted,
    );
    const observed = await uncertain.read();
    await expect(uncertain.submit(observed.observationId, operation, check)).rejects.toThrow(
      'mcp_operation_pending',
    );
    expect(f.gets).toBe(ordinaryReads + 1);
    expect(authorityChecks).toBe(2);
    expect(uncertain.submissions).toMatchObject([
      { commandId: waiting.commandId, phase: 'pending', sessionId: f.scope.sessionId },
    ]);
    expect((await readCards()).interactions).toContainEqual(card);
    expect(f.posts).toBe(postCount);
    expect((await settle(f, waiting, 'approved')).phase).toBe('completed');
    cold.release();
    uncertain.release();
  } finally {
    await f.close();
  }
}, 30000);
test('workspace directory verifies a lost connection reply before offering another source review', async () => {
  const f = await fixture();
  try {
    const serverId = (await f.manager.read()).sources.find(({ name }) => name === 'original')!.id;
    const selected = await operate(f, { kind: 'select', serverId, scope: 'user', enabled: true });
    f.manager.clear(selected.commandId);
    const observation = await f.manager.read();
    f.loseReply();
    const original = await f.manager.submit(observation.observationId, {
      kind: 'connect',
      serverId,
    });
    expect(original.phase).toBe('outcome_unknown');
    const deadline = Date.now() + 5000;
    for (;;) {
      const { receipt } = await f.client.getCommand(original.commandId);
      if ((receipt as { status?: string } | null)?.status === 'succeeded') break;
      if (Date.now() >= deadline) throw Error('original_connection_unconfirmed');
      await Bun.sleep(10);
    }
    f.manager.release();
    const reads: string[] = [];
    const client = new Proxy(f.tracked, {
      get(target, key) {
        if (key === 'getCommand')
          return async (...args: Parameters<AgentClient['getCommand']>) => {
            reads.push(args[0]);
            if (reads.length === 1) throw Error('fixture_original_unavailable');
            return target.getCommand(...args);
          };
        return Reflect.get(target, key, target);
      },
    });
    const cold = new NativeMcpSettings(
      client,
      () => f.scope,
      () => {},
      f.data,
    );
    try {
      const scope = {
        generation: f.scope.generation,
        expectedStoreId: f.scope.storeId,
        sessionId: f.scope.sessionId,
        workspaceId: 'w',
      };
      const read = () =>
        cold.workspaceDirectory({ method: 'settings.workspaceMcp.read', ...scope });
      const posts = f.posts;
      expect(reads).toEqual([]);
      const unconfirmed = await read();
      expect(unconfirmed.reviewStatus).toBe('unknown');
      expect(unconfirmed.sources[0]!.reviewId).toBeUndefined();
      expect(f.data.mcps()[0]?.phase).toBe('outcome_unknown');
      expect(f.posts).toBe(posts);
      const ready = await read();
      expect(reads).toEqual([original.commandId, original.commandId]);
      expect(ready.reviewStatus).toBeUndefined();
      expect(ready.sources[0]?.name).toBe('project');
      expect(ready.sources[0]?.reviewId).toBeDefined();
      expect(cold.submissions).toMatchObject([
        { commandId: original.commandId, phase: 'completed' },
      ]);
      await cold.workspaceReview({
        method: 'settings.workspaceMcp.review',
        ...scope,
        reviewId: ready.sources[0]!.reviewId!,
      });
      const question = cold.submissions.at(-1)!;
      expect(question.actionId).toBe('mcp.source.approve');
      expect((await read()).reviewStatus).toBe('pending');
      expect((await settle({ ...f, manager: cold }, question, 'approved')).phase).toBe('completed');
      expect((await read()).sources).toEqual([{ name: 'project', state: 'configured' }]);
      expect(f.posts).toBe(posts + 1);
      expect(f.wire).toEqual(['server/discover', 'tools/list']);
    } finally {
      cold.release();
    }
  } finally {
    await f.close();
  }
}, 30000);

test('workspace directory reconciles original source reviews before offering another review', async () => {
  const f = await fixture();
  try {
    const config = JSON.parse(readFileSync(f.project, 'utf8'));
    config.mcpServers.second = {
      ...config.mcpServers.project,
      url: new URL('/second', f.remote.url).href,
    };
    writeFileSync(f.project, JSON.stringify(config));
    const scope = {
      generation: 1,
      expectedStoreId: f.scope.storeId,
      sessionId: 's',
      workspaceId: 'w',
    };
    let main = f.manager;
    const read = () => main.workspaceDirectory({ method: 'settings.workspaceMcp.read', ...scope });
    const review = (reviewId: string) =>
      main.workspaceReview({ method: 'settings.workspaceMcp.review', ...scope, reviewId });
    const decide = async (name: string, decision: 'approved' | 'rejected' | 'cancel') => {
      const deadline = Date.now() + 5000;
      const commandId = main.submissions.at(-1)!.commandId;
      for (;;) {
        const page = await f.client.listInteractions('s', {
          storeId: f.scope.storeId,
          state: 'pending',
        });
        if (page.interactions.length) {
          expect(page.interactions).toHaveLength(1);
          const card = page.interactions[0]!;
          expect(card.request).toMatchObject({
            kind: 'mcp_source_approval',
            server: { name, source: { kind: 'workspace' } },
          });
          const identity = { expectedStoreId: f.scope.storeId, commandId: crypto.randomUUID() };
          if (decision === 'cancel')
            await f.client.cancelCommand('s', {
              ...identity,
              kind: 'command.cancel',
              targetCommandId: commandId,
            });
          else
            await f.client.answerInteraction('s', card.id, {
              ...identity,
              expectedRevision: card.revision,
              answer: { kind: 'question', answers: { decision } },
            });
          break;
        }
        if (Date.now() >= deadline) throw Error('missing_source_question');
        await Bun.sleep(10);
      }
      // Observe Core only. There is no renderer-side call to Main.lookup after answering.
      for (;;) {
        const { receipt } = await f.client.getCommand(commandId);
        if (
          (receipt as { status?: string })?.status ===
          (decision === 'cancel' ? 'cancelled' : 'succeeded')
        )
          break;
        if (Date.now() >= deadline) throw Error('source_not_settled');
        await Bun.sleep(10);
      }
    };
    const first = (await read()).sources[0]!.reviewId!;
    const submission = review(first);
    await expect(review(first)).rejects.toThrow('mcp_workspace_directory_changed');
    await submission;
    expect(f.posts).toBe(1);
    await decide('project', 'approved');
    expect(f.data.mcps()[0]?.phase).toBe('pending');
    await verifyColdPrivateReview(f);
    // A foreign receipt must not unlock B, even though A is already configured.
    const original = main;
    const conflicting = new Proxy(f.tracked, {
      get(target, key) {
        if (key === 'getCommand')
          return async (...args: Parameters<AgentClient['getCommand']>) => ({
            ...(await target.getCommand(...args)),
            requestDigest: '0'.repeat(64),
          });
        return Reflect.get(target, key);
      },
    });
    main = new NativeMcpSettings(
      conflicting,
      () => f.scope,
      () => {},
      f.data,
    );
    const uncertain = await read();
    expect(uncertain.reviewStatus).toBe('unknown');
    expect(uncertain.sources[1]!.reviewId).toBeUndefined();
    expect(f.data.mcps()[0]?.phase).toBe('outcome_unknown');
    expect(f.posts).toBe(1);
    main.release();
    main = original;
    const next = await read();
    expect(next.sources[0]).toEqual({ name: 'project', state: 'configured' });
    expect(f.data.mcps()[0]?.phase).toBe('completed');
    f.loseReply();
    await expect(review(next.sources[1]!.reviewId!)).rejects.toThrow();
    expect(f.posts).toBe(2);
    expect(f.data.mcps()[1]?.phase).toBe('outcome_unknown');
    main.release();
    main = new NativeMcpSettings(
      f.tracked,
      () => f.scope,
      () => {},
      f.data,
    );
    await f.client.createSession({
      expectedStoreId: f.scope.storeId,
      workspaceId: 'w',
      sessionId: 'other',
      commandId: 'create-other',
      title: 'Other',
    });
    f.scope.sessionId = 'other';
    scope.sessionId = 'other';
    const elsewhere = await read();
    expect(elsewhere.reviewStatus).toBe('other_session');
    expect(elsewhere.sources[1]!.reviewId).toBeUndefined();
    f.scope.sessionId = 's';
    scope.sessionId = 's';
    const waiting = await read();
    expect(waiting.reviewStatus).toBe('pending');
    expect(waiting.sources[1]!.reviewId).toBeUndefined();
    expect(f.posts).toBe(2);
    await decide('second', 'rejected');
    const retry = await read();
    expect(retry.reviewStatus).toBeUndefined();
    expect(f.data.mcps()[1]?.phase).toBe('completed');
    await review(retry.sources[1]!.reviewId!);
    await decide('second', 'cancel');
    main.release();
    main = new NativeMcpSettings(
      f.tracked,
      () => f.scope,
      () => {},
      f.data,
    );
    const again = await read();
    expect(f.data.mcps()[2]?.phase).toBe('cancelled');
    expect(f.posts).toBe(3);
    await review(again.sources[1]!.reviewId!);
    await decide('second', 'approved');
    expect((await read()).sources.map(({ state }) => state)).toEqual(['configured', 'configured']);
    expect(f.data.mcps().map(({ phase }) => phase)).toEqual([
      'completed',
      'completed',
      'cancelled',
      'completed',
    ]);
    expect(f.posts).toBe(4);
    expect(f.wire).toEqual([]);
    expect(f.credentialReads).toBe(0);
    main.release();
  } finally {
    await f.close();
  }
}, 30000);

async function verifyColdPrivateReview(f: Awaited<ReturnType<typeof fixture>>) {
  const profile = { dataRoot: f.profile.dataRoot, profile: f.profile.profile };
  acquireProfileAccess(profile).lock.release();
  let windowsAsset: { path: string; sha256: string } | undefined;
  if (process.platform === 'win32') {
    initializeDesktopBuildEnvironment();
    const asset = await buildWindowsAccess(f.root);
    windowsAsset = { path: join(f.root, asset.relativePath), sha256: asset.sha256 };
  }
  for (const [entry, target, naming] of [
    ['../../electron/profile-access-helper.ts', 'bun', 'access.mjs'],
    ['../native-workspace-mcp-private.fixture.ts', 'node', 'private.mjs'],
  ] as const) {
    const result = await Bun.build({
      entrypoints: [resolve(import.meta.dir, entry)],
      target,
      format: 'esm',
      packages: 'bundle',
      outdir: f.root,
      naming,
    });
    if (!result.success) throw new AggregateError(result.logs);
  }
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const bunExecutable = realpathSync(process.execPath),
    helperPath = join(f.root, 'access.mjs');
  const access = {
    profile,
    bunExecutable,
    bunSha256: hash(bunExecutable),
    helperPath,
    helperSha256: hash(helperPath),
    windowsAsset,
  };
  const child = Bun.spawn([realpathSync(Bun.which('node')!), join(f.root, 'private.mjs')], {
    stdin: Buffer.from(
      JSON.stringify({ access, connection: f.connection, scope: f.scope, row: f.data.mcps()[0] }),
    ),
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const error = new Response(child.stderr).text();
  const timeout = setTimeout(() => child.kill(), 15000);
  try {
    expect(await child.exited, await error).toBe(0);
  } finally {
    clearTimeout(timeout);
  }
}
