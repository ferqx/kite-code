import { expect, test } from 'bun:test';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GoogleWorkspaceInput } from '../../../service/src/google-workspace-contract';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import {
  createNativeGoogleWorkspacePort,
  readDevelopmentGoogleDesktopClient,
} from '../../electron/google-workspace';

test('Workspace renderer can only select a known service, and cannot send secrets or endpoints', () => {
  const imp = { method: 'settings.googleWorkspace.import', generation: 3 } as const;
  expect(decodeNativeRequest(imp)).toEqual(imp);
  expect(() => decodeNativeRequest({ ...imp, desktopCredential: '{}' })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...imp, path: '/private/file.json' })).toThrow(
    'invalid_native_request',
  );
  const connect = {
    method: 'settings.googleWorkspace.connect',
    generation: 3,
    service: 'gmail',
  } as const;
  expect(decodeNativeRequest(connect)).toEqual(connect);
  expect(() => decodeNativeRequest({ ...connect, service: 'unknown' })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...connect, url: 'https://elsewhere.invalid/mcp' })).toThrow(
    'invalid_native_request',
  );
});

test('native picker passes the chosen file only to the paired host; cancel and stale scope do not import', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'kite-google-picker-'));
  const file = join(folder, 'synthetic.json');
  const link = join(folder, 'link.json');
  const input = '{"installed":{"client_secret":"not-a-secret-fixture"}}';
  const calls: GoogleWorkspaceInput[] = [];
  let chosen: string | undefined;
  let current = true;
  const expectCurrent = () => {
    if (!current) throw Error('scope_changed');
  };
  const port = createNativeGoogleWorkspacePort({
    allowPersonalImport: true,
    async operate(request) {
      calls.push(request);
      return { kind: 'settings.googleWorkspace', configured: false, services: [] };
    },
    assertAttached: expectCurrent,
    async chooseCredentialFile() {
      return chosen;
    },
  });
  const request = { method: 'settings.googleWorkspace.import', generation: 1 } as const;
  try {
    await writeFile(file, input);
    expect(await port(request, { storeId: 'store' }, expectCurrent)).toEqual({
      kind: 'settings.googleWorkspace',
      configured: false,
      clientMode: 'personal',
      canImportClient: true,
      services: [],
    });
    expect(calls).toEqual([{ action: 'read', expectedStoreId: 'store' }]);
    chosen = file;
    await port(request, { storeId: 'store' }, expectCurrent);
    expect(calls[1]).toEqual({
      action: 'import',
      expectedStoreId: 'store',
      desktopCredential: input,
    });
    await writeFile(file, 'x'.repeat(8193));
    await expect(port(request, { storeId: 'store' }, expectCurrent)).rejects.toThrow(
      'google_workspace_invalid_credential_file',
    );
    if (process.platform !== 'win32') {
      await symlink(file, link);
      chosen = link;
      await expect(port(request, { storeId: 'store' }, expectCurrent)).rejects.toThrow(
        'google_workspace_invalid_credential_file',
      );
    }
    current = false;
    await expect(port(request, { storeId: 'store' }, expectCurrent)).rejects.toThrow(
      'scope_changed',
    );
    expect(calls).toHaveLength(2);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('Kite client is provisioned once by Main and releases never prompt to import personal files', async () => {
  const calls: GoogleWorkspaceInput[] = [];
  const scope = { storeId: 'release-store' };
  const read = { method: 'settings.googleWorkspace.read', generation: 1 } as const;
  const connect = {
    method: 'settings.googleWorkspace.connect',
    generation: 1,
    service: 'gmail',
  } as const;
  const importFile = { method: 'settings.googleWorkspace.import', generation: 1 } as const;
  const noop = () => {};
  const options = {
    async operate(request: GoogleWorkspaceInput) {
      calls.push(request);
      return { kind: 'settings.googleWorkspace' as const, configured: true, services: [] };
    },
    assertAttached: noop,
    allowPersonalImport: false,
    async chooseCredentialFile(): Promise<string> {
      throw Error('picker_must_not_open');
    },
  };
  const unconfigured = createNativeGoogleWorkspacePort(options);
  expect(await unconfigured(read, scope, noop)).toMatchObject({
    clientMode: 'unavailable',
    configured: false,
  });
  await expect(unconfigured(connect, scope, noop)).rejects.toThrow(
    'google_workspace_kite_client_unavailable',
  );
  await expect(unconfigured(importFile, scope, noop)).rejects.toThrow(
    'google_workspace_manual_import_unavailable',
  );
  expect(calls).toEqual([]);

  const managed = createNativeGoogleWorkspacePort({
    ...options,
    kiteClient: 'synthetic-registered-client',
  });
  const status = await managed(read, scope, noop);
  expect(status).toMatchObject({ clientMode: 'kite', configured: true });
  expect(JSON.stringify(status)).not.toContain('synthetic-registered-client');
  await managed(connect, scope, noop);
  await expect(managed(importFile, scope, noop)).rejects.toThrow(
    'google_workspace_manual_import_unavailable',
  );
  expect(calls).toEqual([
    {
      action: 'import',
      desktopCredential: 'synthetic-registered-client',
      expectedStoreId: 'release-store',
    },
    { action: 'read', expectedStoreId: 'release-store' },
    { action: 'connect', service: 'gmail', expectedStoreId: 'release-store' },
  ]);

  const conflicting = createNativeGoogleWorkspacePort({
    ...options,
    kiteClient: 'synthetic-other-client',
    async operate() {
      throw Error('google_workspace_client_already_configured');
    },
  });
  expect(await conflicting(read, scope, noop)).toMatchObject({
    clientMode: 'conflict',
    configured: false,
  });
  await expect(conflicting(connect, scope, noop)).rejects.toThrow(
    'google_workspace_client_already_configured',
  );
});

test('normal development can reuse the saved profile but cannot select a personal credential', async () => {
  let reads = 0;
  const port = createNativeGoogleWorkspacePort({
    allowPersonalImport: false,
    allowDevelopmentProfile: true,
    assertAttached() {},
    async chooseCredentialFile() {
      throw Error('picker_must_not_open');
    },
    async operate(request) {
      expect(request.action).toBe('read');
      reads++;
      return { kind: 'settings.googleWorkspace', configured: true, services: [] };
    },
  });
  const scope = { storeId: 'dev' };
  expect(
    await port({ method: 'settings.googleWorkspace.read', generation: 1 }, scope, () => {}),
  ).toEqual({
    kind: 'settings.googleWorkspace',
    clientMode: 'personal',
    configured: true,
    services: [],
  });
  await expect(
    port({ method: 'settings.googleWorkspace.import', generation: 1 }, scope, () => {}),
  ).rejects.toThrow('google_workspace_manual_import_unavailable');
  expect(reads).toBe(1);
});

test('only dev loads its private Kite test client, and confines the bytes to the host', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'kite-google-dev-client-'));
  const path = join(folder, 'development-google-desktop-oauth.json');
  const raw = JSON.stringify({
    installed: {
      client_id: 'synthetic-fixture.apps.googleusercontent.com',
      client_secret: 'synthetic-client-secret',
      project_id: 'synthetic-project',
      auth_uri: 'https://accounts.google.com/o/oauth2/auth',
      token_uri: 'https://oauth2.googleapis.com/token',
      auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
      redirect_uris: ['http://127.0.0.1'],
    },
  });
  const calls: GoogleWorkspaceInput[] = [];
  let loads = 0;
  const scope = { storeId: 'fixture-store' };
  const request = { method: 'settings.googleWorkspace.read', generation: 1 } as const;
  const options = {
    allowPersonalImport: false,
    async operate(request: GoogleWorkspaceInput) {
      calls.push(request);
      return { kind: 'settings.googleWorkspace' as const, configured: true, services: [] };
    },
    assertAttached() {},
    async chooseCredentialFile() {
      throw Error('unexpected picker');
    },
    async loadDevelopmentClient() {
      loads++;
      return readDevelopmentGoogleDesktopClient(folder);
    },
  };
  try {
    expect(await readDevelopmentGoogleDesktopClient(folder)).toBeUndefined();
    await writeFile(path, raw, { mode: 0o600 });
    const nonDev = createNativeGoogleWorkspacePort(options);
    expect(await nonDev(request, scope, () => {})).toMatchObject({ clientMode: 'unavailable' });
    expect(loads).toBe(0);
    const dev = createNativeGoogleWorkspacePort({ ...options, allowDevelopmentProfile: true });
    const result = await dev(request, scope, () => {});
    expect(result).toMatchObject({ clientMode: 'kite', configured: true });
    expect(JSON.stringify(result)).not.toContain('synthetic-client-secret');
    await dev(request, scope, () => {});
    expect(loads).toBe(1);
    expect(calls.filter(({ action }) => action === 'import')).toEqual([
      { action: 'import', expectedStoreId: scope.storeId, desktopCredential: raw },
    ]);
    if (process.platform !== 'win32') {
      await chmod(path, 0o644);
      await expect(readDevelopmentGoogleDesktopClient(folder)).rejects.toThrow(
        'google_workspace_invalid_credential_file',
      );
      await rm(path);
      const moved = join(folder, 'candidate.json');
      await writeFile(moved, raw, { mode: 0o600 });
      await symlink(moved, path);
      await expect(readDevelopmentGoogleDesktopClient(folder)).rejects.toThrow(
        'google_workspace_invalid_credential_file',
      );
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
