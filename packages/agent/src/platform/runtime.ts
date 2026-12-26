import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

declare const __KITE_DEVELOPMENT_WORKSPACE_LOADER__: string;

export const developmentWorkspaceLoader =
  typeof __KITE_DEVELOPMENT_WORKSPACE_LOADER__ === 'undefined'
    ? undefined
    : __KITE_DEVELOPMENT_WORKSPACE_LOADER__;

/** Launch the original Electron binary as Node only for Kite's fixed helper programs. */
export function runtimeEnvironment(
  executable: string,
  environment: Readonly<Record<string, string>>,
): Record<string, string> {
  const env = { ...environment };
  for (const key of Object.keys(env)) {
    if ((process.platform === 'win32' ? key.toUpperCase() : key) === 'ELECTRON_RUN_AS_NODE')
      delete env[key];
  }
  if (
    process.versions.electron &&
    realpathSync.native(executable) === realpathSync.native(process.execPath)
  )
    env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

export const isolatedNodeRuntimeArgument = '--no-global-search-paths';

/** Only the Frameworks of the running macOS Electron may be mapped by isolated helpers. */
export function electronFrameworks(executable: string): string | undefined {
  if (process.platform !== 'darwin' || !runtimeEnvironment(executable, {}).ELECTRON_RUN_AS_NODE)
    return;
  return realpathSync.native(resolve(dirname(executable), '../Frameworks'));
}

// Windows worker_threads receive a case-sensitive copy of the parent's environment.
function processEnvironmentValue(name: string): string | undefined {
  if (Object.hasOwn(process.env, name)) return process.env[name];
  if (process.platform !== 'win32') return undefined;
  const key = Object.keys(process.env).find((key) => key.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : process.env[key];
}

export function findExecutable(name: string, searchPath?: string): string | undefined {
  const windows = process.platform === 'win32';
  const extensions =
    windows && !extname(name)
      ? (processEnvironmentValue('PATHEXT') ?? '.EXE;.CMD;.BAT;.COM').split(';')
      : [''];
  const candidates = isAbsolute(name)
    ? [name]
    : (searchPath ?? processEnvironmentValue('PATH') ?? '')
        .split(delimiter)
        .filter(Boolean)
        .map((entry) => join(entry, name));
  for (const candidate of candidates) {
    for (const extension of extensions) {
      const file = candidate + extension;
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // A missing or inaccessible entry cannot be launched.
      }
    }
  }
  return undefined;
}

export function isRuntimeEntrypoint(url: string): boolean {
  return !!process.argv[1] && pathToFileURL(process.argv[1]).href === url;
}

export function isToolLocationKey(key: string) {
  return (
    /^[a-z][a-z0-9_]*(?:_HOME|_ROOT|_PREFIX|_DIR|_SDK|_ENV|ROOT|PATH)$/i.test(key) &&
    !/^(KITE_|CODEX_|ELECTRON_|NODE_|LD_|DYLD_|BASH_|XDG_|PYTHONPATH$|ZDOTDIR$)|token|secret|password|credential|private|key|auth|cookie|proxy/i.test(
      key,
    )
  );
}

// Match an installation selector to the parent of an actual host search
// directory. A name or an absolute value alone never adds filesystem rights.
export function hostToolLocations(env: Readonly<Record<string, string | undefined>>) {
  const path =
    env.PATH ??
    (process.platform === 'win32'
      ? Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1]
      : undefined);
  const roots = new Set<string>();
  for (const entry of new Set(path?.split(delimiter))) {
    if (!isAbsolute(entry)) continue;
    try {
      const bin = realpathSync.native(entry);
      if (statSync(bin).isDirectory() && dirname(bin) !== dirname(dirname(bin)))
        roots.add(dirname(bin));
    } catch {
      /* Ignore stale or unavailable search directories. */
    }
  }
  const locations: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!value || !isAbsolute(value) || !isToolLocationKey(key)) continue;
    try {
      const canonical = realpathSync.native(value);
      if (roots.has(canonical)) locations[key] = value;
    } catch {
      /* A selector cannot materialize a missing toolchain. */
    }
  }
  return locations;
}
