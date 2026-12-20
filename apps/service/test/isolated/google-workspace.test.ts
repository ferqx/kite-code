import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import {
  createCredentialVault,
  createTemporaryCredentialBackend,
  readConfigurationFile,
  readMcpSources,
  updateConfigurationFile,
} from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createGoogleWorkspace } from '../../src/google-workspace';
import { googleWorkspacePath, googleWorkspaceResponse } from '../../src/google-workspace-contract';
import { createUserMcpManagement } from '../../src/user-mcp-management';

const credential = {
  installed: {
    client_id: 'synthetic.apps.googleusercontent.com',
    client_secret: 'synthetic-secret',
    project_id: 'test-project',
    auth_uri: 'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
    auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    redirect_uris: ['http://localhost'],
  },
};
async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-google-workspace-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'google' });
  privateDirectory(profile.profilePath);
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const metadata = await store.getMetadata();
  const expectedStoreId = metadata.storeId;
  const runtime = createRuntime({
    store,
    permissions: { authorize: async () => ({ allowed: false, revision: 'test' }) },
  });
  runtime.getMetadata = async () => metadata;
  const backend = createTemporaryCredentialBackend();
  const options = {
    profile,
    runtime: () => runtime,
    credentialVault: createCredentialVault({ backend }),
    subjectId: 'owner',
    userConfigurationPath: join(profile.profilePath, 'kite-code.jsonc'),
    oauth: {
      openBrowser: async () => {
        throw new Error('No real browser in isolated test');
      },
    },
  };
  const owner = createUserMcpManagement(options);
  const manage = createGoogleWorkspace(options, owner);
  const signal = new AbortController().signal;
  const source = {
    profilePath: profile.profilePath,
    userRoot: profile.profilePath,
    scope: {
      mode: 'user' as const,
      profileId: profile.profileAccessKey,
      storeId: expectedStoreId,
      sessionId: null,
      workspaceId: null,
    },
    variables: {},
  };
  return {
    options,
    owner,
    manage,
    expectedStoreId,
    signal,
    source,
    profile,
    async close() {
      await owner.close();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
test('Google Workspace import stays in MCP vault, is idempotent and survives manager recreation', async () => {
  const f = await fixture();
  try {
    expect(
      (await f.manage({ expectedStoreId: f.expectedStoreId, action: 'read' }, f.signal)).configured,
    ).toBe(false);
    const request = {
      expectedStoreId: f.expectedStoreId,
      action: 'import' as const,
      desktopCredential: JSON.stringify(credential),
    };
    const result = await f.manage(request, f.signal);
    expect(result.configured).toBe(true);
    expect(googleWorkspaceResponse.parse(result)).toEqual(result);
    expect(result.services.map((row) => row.service)).toEqual([
      'drive',
      'calendar',
      'docs',
      'sheets',
      'gmail',
    ]);
    expect(result.services.map((row) => row.state)).toEqual(Array(5).fill('not_connected'));
    expect(readMcpSources(f.source).entries).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain('synthetic');
    expect((await f.manage(request, f.signal)).configured).toBe(true);
    const reopened = createGoogleWorkspace(f.options, f.owner);
    expect(
      (await reopened({ expectedStoreId: f.expectedStoreId, action: 'read' }, f.signal)).configured,
    ).toBe(true);
    await expect(
      f.manage(
        {
          ...request,
          desktopCredential: JSON.stringify({
            installed: { ...credential.installed, client_secret: 'different' },
          }),
        },
        f.signal,
      ),
    ).rejects.toMatchObject({ code: 'google_workspace_client_already_configured' });
  } finally {
    await f.close();
  }
});
test('Google Workspace rejects foreign stores, web credentials and hostile OAuth endpoints', async () => {
  const f = await fixture();
  try {
    await expect(
      f.manage({ expectedStoreId: 'other', action: 'read' }, f.signal),
    ).rejects.toMatchObject({ code: 'store_identity_mismatch' });
    for (const value of [
      { web: credential.installed },
      { installed: { ...credential.installed, token_uri: 'https://example.com/token' } },
      { installed: { ...credential.installed, redirect_uris: ['https://example.com/callback'] } },
    ]) {
      await expect(
        f.manage(
          {
            expectedStoreId: f.expectedStoreId,
            action: 'import',
            desktopCredential: JSON.stringify(value),
          },
          f.signal,
        ),
      ).rejects.toMatchObject({ code: 'google_workspace_credential_invalid' });
    }
    expect(
      (await f.manage({ expectedStoreId: f.expectedStoreId, action: 'read' }, f.signal)).configured,
    ).toBe(false);
  } finally {
    await f.close();
  }
});
test('Google Workspace leaves no MCP source on cancelled first authorization', async () => {
  const f = await fixture();
  try {
    await f.manage(
      {
        expectedStoreId: f.expectedStoreId,
        action: 'import',
        desktopCredential: JSON.stringify(credential),
      },
      f.signal,
    );
    // Cancel during the first login before any OAuth network work.
    const controller = new AbortController();
    let operations = 0;
    const fakeOwner = {
      ...f.owner,
      async mutate() {
        operations++;
        controller.abort();
        throw new Error('synthetic stop before network');
      },
    };
    const manage = createGoogleWorkspace(f.options, fakeOwner);
    await expect(
      manage(
        { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'gmail' },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(readMcpSources(f.source).entries).toHaveLength(0);
    expect(
      (await f.owner.read({ expectedStoreId: f.expectedStoreId, subjectId: 'owner' })).sources,
    ).toHaveLength(0);
    expect(operations).toBe(1);
    const state = await manage({ expectedStoreId: f.expectedStoreId, action: 'read' }, f.signal);
    expect(state.services.find((row) => row.service === 'gmail')?.state).toBe('failed');
  } finally {
    await f.close();
  }
});
test('Google Workspace refuses a reserved-name entry with unrelated endpoint without modifying it', async () => {
  const f = await fixture();
  try {
    await f.manage(
      {
        expectedStoreId: f.expectedStoreId,
        action: 'import',
        desktopCredential: JSON.stringify(credential),
      },
      f.signal,
    );
    const path = join(f.profile.profilePath, 'mcp.json');
    const original = readConfigurationFile({ path, windowsPathPolicy: 'private' });
    updateConfigurationFile({
      path,
      windowsPathPolicy: 'private',
      ifMatch: original.etag,
      operations: [
        {
          kind: 'set',
          path: ['mcpServers', 'kite-google-drive'],
          value: { type: 'http', url: 'https://example.com/mcp' },
        },
      ],
    });
    const before = readFileSync(path, 'utf8');
    await expect(
      f.manage(
        { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'drive' },
        f.signal,
      ),
    ).rejects.toMatchObject({ code: 'google_workspace_entry_conflict' });
    expect(readFileSync(path, 'utf8')).toBe(before);
  } finally {
    await f.close();
  }
});

test('Google Workspace sequences login then tools connection, keeps reads live and clears one service', async () => {
  const f = await fixture();
  try {
    await f.manage(
      {
        expectedStoreId: f.expectedStoreId,
        action: 'import',
        desktopCredential: JSON.stringify(credential),
      },
      f.signal,
    );
    const calls: string[] = [];
    const connected = new Set<string>();
    const authenticated = new Set<string>();
    let publicCatalogue = false;
    let loginStoresToken = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const fakeOwner: typeof f.owner = {
      ...f.owner,
      async read(input) {
        const result = await f.owner.read(input);
        return {
          ...result,
          sources: result.sources.map((row) => ({
            ...row,
            authentication: {
              ...row.authentication,
              status: authenticated.has(row.id) ? 'present' : row.authentication.status,
            },
            connection:
              publicCatalogue || connected.has(row.id)
                ? { state: 'ready', generation: 1, toolCount: 8 }
                : row.connection,
          })),
        };
      },
      async mutate(input) {
        calls.push(input.operation.kind);
        if (input.operation.kind === 'login') {
          entered();
          await gate;
        }
        if ('serverId' in input.operation) {
          if (input.operation.kind === 'login' && loginStoresToken)
            authenticated.add(input.operation.serverId);
          if (input.operation.kind === 'connect') connected.add(input.operation.serverId);
          if (input.operation.kind === 'disconnect') connected.delete(input.operation.serverId);
          if (input.operation.kind === 'clear') authenticated.delete(input.operation.serverId);
        }
        return {
          scope: 'user',
          storeId: input.expectedStoreId,
          commandId: input.commandId,
          expectedReadSet: input.expectedReadSet,
          operation: input.operation,
          state: 'applied',
          receipt: {
            code: null,
            cancelled: false,
            configuration: 'unchanged',
            authentication: null,
            connection: null,
            revocation: null,
          },
        };
      },
    };
    const manage = createGoogleWorkspace(f.options, fakeOwner);
    const connecting = manage(
      { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'calendar' },
      f.signal,
    );
    await started;
    expect(readMcpSources(f.source).entries).toHaveLength(0);
    expect(
      (await f.owner.read({ expectedStoreId: f.expectedStoreId, subjectId: 'owner' })).sources,
    ).toHaveLength(0);
    const progress = await manage({ expectedStoreId: f.expectedStoreId, action: 'read' }, f.signal);
    expect(progress.services.find((row) => row.service === 'calendar')?.state).toBe('connecting');
    await expect(
      manage({ expectedStoreId: f.expectedStoreId, action: 'connect', service: 'drive' }, f.signal),
    ).rejects.toMatchObject({ code: 'google_workspace_busy' });
    release();
    const result = await connecting;
    expect(calls).toEqual(['login', 'connect']);
    expect(result.services.find((row) => row.service === 'calendar')).toMatchObject({
      state: 'connected',
      toolCount: 8,
    });
    expect(result.services.find((row) => row.service === 'drive')?.state).toBe('not_connected');
    const beforeGmail = readFileSync(join(f.profile.profilePath, 'mcp.json'), 'utf8');
    const failing = createGoogleWorkspace(f.options, {
      ...fakeOwner,
      async mutate(input) {
        if (input.operation.kind === 'connect') {
          calls.push('connect');
          throw Error('tool discovery failed');
        }
        return fakeOwner.mutate(input);
      },
    });
    await expect(
      failing(
        { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'gmail' },
        f.signal,
      ),
    ).rejects.toThrow();
    expect(readFileSync(join(f.profile.profilePath, 'mcp.json'), 'utf8')).toBe(beforeGmail);

    const gmail = await manage(
      { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'gmail' },
      f.signal,
    );
    expect(gmail.services.find((row) => row.service === 'gmail')?.state).toBe('connected');
    const disconnected = await manage(
      { expectedStoreId: f.expectedStoreId, action: 'disconnect', service: 'calendar' },
      f.signal,
    );
    expect(calls).toEqual([
      'login',
      'connect',
      'login',
      'connect',
      'connect',
      'disconnect',
      'clear',
    ]);
    expect(disconnected.services.find((row) => row.service === 'gmail')?.state).toBe('connected');
    expect(disconnected.configured).toBe(true);
    expect(disconnected.services.find((row) => row.service === 'calendar')?.state).toBe(
      'not_connected',
    );
    const entries = readMcpSources(f.source).entries;
    expect(entries).toHaveLength(2);
    expect(entries.find((item) => item.server.name === 'kite-google-gmail')?.transport?.url).toBe(
      'https://gmailmcp.googleapis.com/mcp/v1self',
    );
    expect(
      entries.find((item) => item.server.name === 'kite-google-gmail')?.transport?.auth,
    ).toMatchObject({
      type: 'oauth',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      clientId: credential.installed.client_id,
    });
    expect(readFileSync(join(f.profile.profilePath, 'mcp.json'), 'utf8')).not.toContain(
      'synthetic-secret',
    );
    publicCatalogue = true;
    loginStoresToken = false;
    authenticated.clear();
    const publicState = await manage(
      { expectedStoreId: f.expectedStoreId, action: 'read' },
      f.signal,
    );
    const publicGmail = publicState.services.find((row) => row.service === 'gmail');
    expect(publicGmail?.state).toBe('not_connected');
    expect(publicGmail).not.toHaveProperty('toolCount');
    const priorCalls = calls.length;
    await expect(
      manage({ expectedStoreId: f.expectedStoreId, action: 'connect', service: 'drive' }, f.signal),
    ).rejects.toMatchObject({ code: 'google_workspace_operation_failed' });
    expect(calls.slice(priorCalls)).toEqual(['login']);
    expect(readMcpSources(f.source).entries).toHaveLength(2);
    expect(
      readMcpSources(f.source).entries.some((row) => row.server.name === 'kite-google-drive'),
    ).toBe(false);
    loginStoresToken = true;
    const recovered = await manage(
      { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'gmail' },
      f.signal,
    );
    expect(calls.slice(priorCalls + 1)).toEqual(['login', 'connect']);
    expect(recovered.services.find((row) => row.service === 'gmail')?.state).toBe('connected');
    publicCatalogue = false;
    const notReady = createGoogleWorkspace(f.options, {
      ...fakeOwner,
      read: (input) => f.owner.read(input),
    });
    await expect(
      notReady(
        { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'drive' },
        f.signal,
      ),
    ).rejects.toMatchObject({ code: 'google_workspace_operation_failed' });
    expect(readMcpSources(f.source).entries).toHaveLength(2);
    const beforeRetry = readFileSync(join(f.profile.profilePath, 'mcp.json'), 'utf8');
    await expect(
      failing(
        { expectedStoreId: f.expectedStoreId, action: 'connect', service: 'calendar' },
        f.signal,
      ),
    ).rejects.toThrow();
    expect(readFileSync(join(f.profile.profilePath, 'mcp.json'), 'utf8')).toBe(beforeRetry);
  } finally {
    await f.close();
  }
});

test('Google Workspace HTTP route is paired-only, authenticated, closed-schema and no-store', async () => {
  const f = await fixture();
  let calls = 0;
  const settings = {
    runtime: f.options.runtime(),
    subjectId: 'owner',
    buildId: 'google-test',
    profile: {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    },
    googleWorkspace: async (...args: Parameters<typeof f.manage>) => {
      calls++;
      return f.manage(...args);
    },
  };
  const service = await startService({ ...settings, desktopPaired: true });
  try {
    const url = new URL(googleWorkspacePath, service.endpoint);
    const send = (body: unknown, extra: Record<string, string> = {}, auth = true) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(auth ? { authorization: `Bearer ${service.bootstrap.token}` } : {}),
          ...extra,
        },
        body: JSON.stringify(body),
      });
    const request = { expectedStoreId: f.expectedStoreId, action: 'read' };
    expect((await send(request, {}, false)).status).toBe(401);
    expect((await send(request, { origin: 'http://localhost' })).status).toBe(403);
    expect((await send({ ...request, desktopCredential: 'unexpected' })).status).toBe(400);
    expect(calls).toBe(0);
    const response = await send(request);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).configured).toBe(false);
    expect(calls).toBe(1);
  } finally {
    await service.close();
    await f.close();
  }
  const second = await fixture();
  const unpaired = await startService({
    ...settings,
    runtime: second.options.runtime(),
    googleWorkspace: second.manage,
    desktopPaired: false,
  });
  try {
    const response = await fetch(new URL(googleWorkspacePath, unpaired.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${unpaired.bootstrap.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ expectedStoreId: second.expectedStoreId, action: 'read' }),
    });
    expect(response.status).toBe(404);
  } finally {
    await unpaired.close();
    await second.close();
  }
});
