import { win32 } from 'node:path';
import { hostToolLocations, isToolLocationKey } from '@kite-ai/agent/platform-runtime';

const systemKeys = new Set([
  'home',
  'lang',
  'lc_all',
  'lc_ctype',
  'systemroot',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'ssl_cert_file',
  'ssl_cert_dir',
  'node_extra_ca_certs',
  'requests_ca_bundle',
  'curl_ca_bundle',
  'kite_documents_bun',
  'kite_documents_helper',
  'kite_documents_node',
  'kite_office_skills_dir',
  'kite_office_cli',
  'windir',
  'comspec',
  'path',
  'pathext',
  'temp',
  'tmp',
  'userprofile',
  'programfiles',
  'programfiles(x86)',
  'programdata',
  'localappdata',
  'appdata',
  'systemdrive',
  'psmodulepath',
  'java_home',
  'android_home',
  'android_sdk_root',
  'gopath',
  'goroot',
  'rustup_home',
  'cargo_home',
  'virtual_env',
  'conda_prefix',
  'processor_architecture',
  'number_of_processors',
]);

// Matching environment strings grants no filesystem access. Avoid resolving
// every inherited search entry synchronously during Windows desktop startup.
export function windowsToolLocations(env: Readonly<Record<string, string>>, path: string) {
  const roots = new Set(
    path
      .split(';')
      .filter((p) => /^[a-z]:[\\/]/i.test(p))
      .map((p) => win32.dirname(win32.normalize(p)).toUpperCase()),
  );
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        isToolLocationKey(key) &&
        /^[a-z]:[\\/]/i.test(value) &&
        !value.includes(';') &&
        win32.dirname(value) !== value &&
        roots.has(win32.normalize(value).toUpperCase()),
    ),
  );
}

// Only the default host may reduce an oversized inherited environment.
// Preserve each selected value verbatim. The normal Shell validator still
// checks the resulting environment before binding an execution identity.
export function minimalWindowsEnvironment(env: Record<string, string>) {
  const locations =
    process.platform === 'win32'
      ? windowsToolLocations(
          env,
          Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '',
        )
      : hostToolLocations(env);
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => systemKeys.has(key.toLowerCase()) || Object.hasOwn(locations, key),
    ),
  );
}
export function boundWindowsEnvironment(env: Record<string, string>) {
  return Object.keys(env).length > 128 ||
    Buffer.byteLength(JSON.stringify(env)) > 65536 ||
    Object.values(env).some((value) => value.length > 16384)
    ? minimalWindowsEnvironment(env)
    : env;
}
