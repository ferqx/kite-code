import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type GoogleWorkspacePort,
  googleDesktopCredential,
} from '../../service/src/google-workspace-contract';
import type {
  NativeGoogleWorkspaceRequest,
  NativeGoogleWorkspaceResult,
} from '../src/google-workspace-bridge';

export async function readGoogleDesktopCredential(
  path: string,
  privateFile = false,
): Promise<string> {
  try {
    const original = await lstat(path);
    if (!original.isFile() || original.size > 8192) throw Error('invalid_file');
    const file = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    const bytes = Buffer.alloc(8193);
    try {
      const verified = await file.stat();
      if (
        !verified.isFile() ||
        verified.dev !== original.dev ||
        verified.ino !== original.ino ||
        verified.size > 8192 ||
        (privateFile &&
          process.platform !== 'win32' &&
          ((verified.mode & 0o077) !== 0 || verified.uid !== process.getuid?.()))
      )
        throw Error('invalid_file');
      let total = 0;
      while (total < bytes.length) {
        const { bytesRead } = await file.read(bytes, total, bytes.length - total, total);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (!total || total > 8192) throw Error('invalid_file');
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, total));
    } finally {
      bytes.fill(0);
      await file.close();
    }
  } catch {
    throw Error('google_workspace_invalid_credential_file');
  }
}

/** A development profile may opt in with a private file outside the repo.
 * Renderer inputs and formal builds cannot select this path. */
export async function readDevelopmentGoogleDesktopClient(dataRoot: string) {
  const path = join(dataRoot, 'development-google-desktop-oauth.json');
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
    throw Error('google_workspace_invalid_credential_file');
  }
  try {
    const raw = await readGoogleDesktopCredential(path, true);
    return JSON.stringify(googleDesktopCredential.parse(JSON.parse(raw)));
  } catch {
    throw Error('google_workspace_invalid_credential_file');
  }
}

export function createNativeGoogleWorkspacePort(options: {
  operate: GoogleWorkspacePort;
  assertAttached(): void;
  chooseCredentialFile(assertCurrent: () => void): Promise<string | undefined>;
  allowDevelopmentProfile?: boolean;
  loadDevelopmentClient?: () => Promise<string | undefined>;
  allowPersonalImport: boolean;
  kiteClient?: string;
}) {
  let developmentClient: Promise<string | undefined> | undefined;
  let provisioned: { storeId: string; ready: Promise<unknown> } | undefined;
  return async (
    request: NativeGoogleWorkspaceRequest,
    scope: { storeId: string },
    assertCurrent: () => void,
  ): Promise<NativeGoogleWorkspaceResult> => {
    const expectedStoreId = scope.storeId;
    const signal = new AbortController().signal;
    const check = () => {
      assertCurrent();
      options.assertAttached();
    };
    check();
    let kiteClient = options.kiteClient;
    if (!kiteClient && options.allowDevelopmentProfile && options.loadDevelopmentClient) {
      developmentClient ??= options.loadDevelopmentClient();
      const reading = developmentClient;
      try {
        kiteClient = await reading;
      } finally {
        if (!kiteClient && developmentClient === reading) developmentClient = undefined;
      }
    }
    check();
    const mode = kiteClient
      ? 'kite'
      : options.allowDevelopmentProfile || options.allowPersonalImport
        ? 'personal'
        : 'unavailable';
    const disconnected = (clientMode: 'unavailable' | 'conflict'): NativeGoogleWorkspaceResult => ({
      kind: 'settings.googleWorkspace',
      clientMode,
      configured: false,
      services: [],
    });
    if (
      request.method === 'settings.googleWorkspace.import' &&
      (mode !== 'personal' || !options.allowPersonalImport)
    )
      throw Error('google_workspace_manual_import_unavailable');
    if (mode === 'unavailable') {
      if (request.method === 'settings.googleWorkspace.read') return disconnected(mode);
      throw Error('google_workspace_kite_client_unavailable');
    }
    if (kiteClient) {
      if (provisioned?.storeId !== expectedStoreId) {
        const ready = options.operate(
          {
            expectedStoreId,
            action: 'import',
            desktopCredential: kiteClient,
          },
          signal,
        );
        provisioned = { storeId: expectedStoreId, ready };
      }
      const provisioning = provisioned;
      try {
        await provisioning.ready;
      } catch (error) {
        if (provisioned === provisioning) provisioned = undefined;
        check();
        if (
          request.method === 'settings.googleWorkspace.read' &&
          error instanceof Error &&
          ('code' in error ? error.code : error.message) ===
            'google_workspace_client_already_configured'
        )
          return disconnected('conflict');
        throw error;
      }
      check();
    }
    const result = async (
      input: Parameters<GoogleWorkspacePort>[0],
    ): Promise<NativeGoogleWorkspaceResult> => ({
      ...(await options.operate(input, signal)),
      clientMode: mode,
      ...(mode === 'personal' && options.allowPersonalImport && { canImportClient: true }),
    });
    switch (request.method) {
      case 'settings.googleWorkspace.import': {
        const path = await options.chooseCredentialFile(check);
        check();
        if (!path) return result({ expectedStoreId, action: 'read' });
        const desktopCredential = await readGoogleDesktopCredential(path);
        check();
        return result({ expectedStoreId, action: 'import', desktopCredential });
      }
      case 'settings.googleWorkspace.connect':
      case 'settings.googleWorkspace.disconnect':
        return result({
          expectedStoreId,
          action: request.method === 'settings.googleWorkspace.connect' ? 'connect' : 'disconnect',
          service: request.service,
        });
      default:
        return result({ expectedStoreId, action: 'read' });
    }
  };
}
