import { join } from 'node:path';

// Select job-local writable locations before dispatch. A permission failure
// after the process starts is never a reason to replay the command.
export function usePrivateCaches(env: Record<string, string>, temp: string) {
  const paths: Record<string, string> = {
    XDG_CACHE_HOME: join(temp, 'cache'),
    PIP_CACHE_DIR: join(temp, 'pip-cache'),
    NPM_CONFIG_CACHE: join(temp, 'npm-cache'),
    BUN_INSTALL_CACHE_DIR: join(temp, 'bun-cache'),
    PYTHONPYCACHEPREFIX: join(temp, 'pycache'),
  };
  for (const key of Object.keys(env)) if (Object.hasOwn(paths, key.toUpperCase())) delete env[key];
  Object.assign(env, paths);
}
