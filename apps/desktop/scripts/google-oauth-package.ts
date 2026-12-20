import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { googleDesktopCredential } from '../../service/src/google-workspace-contract';
import { readGoogleDesktopCredential } from '../electron/google-workspace';

type DesktopGooglePackageEnvironment = Readonly<{
  [key: string]: string | undefined;
  KITE_GOOGLE_DESKTOP_OAUTH_CHANNEL?: string;
  KITE_GOOGLE_DESKTOP_OAUTH_FILE?: string;
  KITE_GOOGLE_DESKTOP_OAUTH_EXPECTED_CLIENT_ID?: string;
}>;

function packageConfiguration(env: DesktopGooglePackageEnvironment) {
  const {
    KITE_GOOGLE_DESKTOP_OAUTH_CHANNEL: channel = 'disabled',
    KITE_GOOGLE_DESKTOP_OAUTH_FILE: file,
    KITE_GOOGLE_DESKTOP_OAUTH_EXPECTED_CLIENT_ID: clientId,
  } = env;
  if (channel === 'disabled' && file === undefined && clientId === undefined) return null;
  if (
    channel !== 'internal' ||
    !file ||
    !isAbsolute(file) ||
    !clientId ||
    clientId.length > 2048 ||
    !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u.test(clientId)
  )
    throw Error('native_google_oauth_packaging_policy_invalid');
  return { file, clientId };
}

export async function loadGoogleOAuthForDesktopPackage(
  env: DesktopGooglePackageEnvironment,
  internalCandidateAllowed: boolean,
): Promise<string | null> {
  const config = packageConfiguration(env);
  if (!config) return null;
  if (!internalCandidateAllowed) throw Error('native_google_oauth_not_an_internal_candidate');
  try {
    const raw = await readGoogleDesktopCredential(config.file, true);
    const credential = googleDesktopCredential.parse(JSON.parse(raw));
    if (credential.installed.client_id !== config.clientId) throw Error();
    return JSON.stringify(credential);
  } catch {
    // Do not print the source path, expected identity, or credential contents in build logs.
    throw Error('native_google_oauth_config_invalid');
  }
}

export async function verifyPackagedGoogleOAuth(
  appRoot: string,
  env: DesktopGooglePackageEnvironment,
): Promise<void> {
  const expected = await loadGoogleOAuthForDesktopPackage(env, true);
  const main = await readFile(join(appRoot, 'main.cjs'), 'utf8');
  // Bun serializes the injected credential as a JS string. Match either escaped or raw
  // values, including bundles from older build scripts passed to the DMG packager.
  const ids = [
    ...main.matchAll(/"client_id\\?":\s*\\?"([A-Za-z0-9_-]+\.apps\.googleusercontent\.com)\\?"/gu),
  ].map(([, id]) => id);
  const expectedId =
    expected && googleDesktopCredential.parse(JSON.parse(expected)).installed.client_id;
  const singleQuoted = expected && `'${expected.replace(/['\\]/gu, (char) => `\\${char}`)}'`;
  if (
    expectedId
      ? ids.length === 0 ||
        ids.some((id) => id !== expectedId) ||
        (!main.includes(JSON.stringify(expected)) && !main.includes(singleQuoted!))
      : ids.length > 0
  )
    throw Error('native_google_oauth_package_mismatch');
}
