import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadGoogleOAuthForDesktopPackage,
  verifyPackagedGoogleOAuth,
} from '../../scripts/google-oauth-package';

const testId = 'fixture-testing.apps.googleusercontent.com';
const credential = {
  installed: {
    client_id: testId,
    client_secret: 'fake-testing-only',
    project_id: 'fixture-testing',
    auth_uri: 'https://accounts.google.com/o/oauth2/v2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
    auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    redirect_uris: ['http://localhost'],
  },
};

describe('desktop Google OAuth package boundary', () => {
  test('public/development builds default to no embedded client and reject inherited inputs', async () => {
    expect(await loadGoogleOAuthForDesktopPackage({}, false)).toBeNull();
    expect(await loadGoogleOAuthForDesktopPackage({}, true)).toBeNull();
    await expect(
      loadGoogleOAuthForDesktopPackage(
        { KITE_GOOGLE_DESKTOP_OAUTH_FILE: '/tmp/unused.json' },
        true,
      ),
    ).rejects.toThrow('native_google_oauth_packaging_policy_invalid');
    await expect(
      loadGoogleOAuthForDesktopPackage({ KITE_GOOGLE_DESKTOP_OAUTH_CHANNEL: 'production' }, true),
    ).rejects.toThrow('native_google_oauth_packaging_policy_invalid');
  });

  test('native bundle admits only the pinned internal client, and public packagers reject its bytes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kite-google-oauth-test-'));
    try {
      const file = join(dir, 'fixture.json');
      await writeFile(file, JSON.stringify(credential), { mode: 0o600 });
      const env = {
        KITE_GOOGLE_DESKTOP_OAUTH_FILE: file,
        KITE_GOOGLE_DESKTOP_OAUTH_CHANNEL: 'internal',
        KITE_GOOGLE_DESKTOP_OAUTH_EXPECTED_CLIENT_ID: testId,
      };
      await expect(loadGoogleOAuthForDesktopPackage(env, false)).rejects.toThrow(
        'native_google_oauth_not_an_internal_candidate',
      );
      await expect(
        loadGoogleOAuthForDesktopPackage(
          {
            ...env,
            KITE_GOOGLE_DESKTOP_OAUTH_EXPECTED_CLIENT_ID: 'wrong.apps.googleusercontent.com',
          },
          true,
        ),
      ).rejects.toThrow('native_google_oauth_config_invalid');
      const entry = join(dir, 'entry.ts');
      await writeFile(entry, 'console.log(__KITE_GOOGLE_DESKTOP_OAUTH__);\n');
      async function compile(config: string | null) {
        const result = await Bun.build({
          entrypoints: [entry],
          define: { __KITE_GOOGLE_DESKTOP_OAUTH__: JSON.stringify(config) },
          format: 'cjs',
          target: 'node',
        });
        expect(result.success).toBe(true);
        await writeFile(join(dir, 'main.cjs'), await result.outputs[0]!.text());
      }
      await compile(await loadGoogleOAuthForDesktopPackage(env, true));
      await verifyPackagedGoogleOAuth(dir, env);
      await expect(verifyPackagedGoogleOAuth(dir, {})).rejects.toThrow(
        'native_google_oauth_package_mismatch',
      );
      await compile(null);
      await verifyPackagedGoogleOAuth(dir, {});
      await expect(verifyPackagedGoogleOAuth(dir, env)).rejects.toThrow(
        'native_google_oauth_package_mismatch',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
