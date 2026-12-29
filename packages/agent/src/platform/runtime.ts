import { accessSync, constants, openSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';

declare const __KITE_DEVELOPMENT_WORKSPACE_LOADER__: string;

export const developmentWorkspaceLoader =
  typeof __KITE_DEVELOPMENT_WORKSPACE_LOADER__ === 'undefined'
    ? undefined
    : __KITE_DEVELOPMENT_WORKSPACE_LOADER__;

/** Shared flock needs no write access. Only namespace owners may initialize a missing lock. */
export function openMacosSharedLock(path: string, policy: 'existing' | 'create'): number {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  try {
    return openSync(path, flags);
  } catch (error) {
    if (policy === 'existing' || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return openSync(path, flags | constants.O_CREAT, 0o600);
  }
}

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

/** Only absolute drive paths can select a Windows runtime. Never search the working directory. */
export function windowsSearchDirectory(entry: string) {
  if (/\p{Cc}/u.test(entry)) return;
  const path = entry.trim().replace(/^"([^"]+)"$/u, '$1');
  if (!/^[a-z]:[\\/]/iu.test(path) || /[;:"*?<>|]/u.test(path.slice(2))) return;
  const dir = win32.normalize(path);
  return dir.length > 3 && dir.endsWith('\\') ? dir.slice(0, -1) : dir;
}

export function windowsEnvironmentPath(env: Readonly<Record<string, string | undefined>>) {
  const path = env.PATH ?? Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1];
  if (!path?.includes('"')) return path;
  return path
    .split(';')
    .map((entry) => (entry.includes('"') ? (windowsSearchDirectory(entry) ?? entry) : entry))
    .join(';');
}

export function windowsSearchDirectories(searchPath?: string) {
  return (searchPath ?? processEnvironmentValue('PATH') ?? '')
    .split(';')
    .map(windowsSearchDirectory)
    .filter((entry): entry is string => !!entry);
}

export const defaultWindowsPathExt = '.COM;.EXE;.BAT;.CMD';

export function windowsExecutableExtensions(value: string | undefined) {
  return [
    ...new Set(
      (value || defaultWindowsPathExt)
        .split(';')
        .map((part) => part.trim().toLowerCase())
        .filter((ext) => /^\.[a-z0-9_]+$/.test(ext)),
    ),
  ];
}

export function* executablePaths(name: string, searchPath?: string) {
  const windows = process.platform === 'win32';
  const extensions =
    windows && !extname(name)
      ? windowsExecutableExtensions(processEnvironmentValue('PATHEXT'))
      : [''];
  const candidates = isAbsolute(name)
    ? [name]
    : (windows
        ? windowsSearchDirectories(searchPath)
        : (searchPath ?? process.env.PATH ?? '').split(delimiter).filter(Boolean)
      ).map((entry) => join(entry, name));
  for (const candidate of candidates) {
    for (const extension of extensions) {
      const file = candidate + extension;
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) yield file;
      } catch {
        // A missing or inaccessible entry cannot be launched.
      }
    }
  }
}

export function findExecutable(name: string, searchPath?: string): string | undefined {
  const first = executablePaths(name, searchPath).next();
  return first.done ? undefined : first.value;
}

export function isRuntimeEntrypoint(url: string): boolean {
  return !!process.argv[1] && pathToFileURL(process.argv[1]).href === url;
}

const excludedToolKey =
  /^(?:KITE_|CODEX_|ELECTRON_|LD_|DYLD_|BASH_|XDG_|NPM_(?:PACKAGE|LIFECYCLE)_|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS)$|BUN_OPTIONS$|PYTHON(?:PATH|HOME)$|ZDOTDIR$|ENV$|PWD$|OLDPWD$|NPM_CONFIG_LOCAL_PREFIX$|GIT_(?:DIR|COMMON_DIR|PREFIX|EXEC_PATH|TEMPLATE_DIR|CEILING_DIRECTORIES)$)|token|secret|password|credential|private|key|auth|cookie|proxy/i;
const toolLocation =
  /^[a-z][a-z0-9_]*(?:_HOME|_PREFIX|_DIR|_SDK|_ENV|ROOT|PATH|_INSTALL|_INSTALLATION|_SYMLINK|_BIN|_TOOLS|_TOOLCHAIN)$/i;

// A variable used in an explicit static PATH expression need not be named
// like an SDK. This does not by itself make it a tool root or export it.
export function isSafeToolPathVariable(key: string) {
  return /^[a-z_][a-z0-9_]*$/i.test(key) && !excludedToolKey.test(key);
}

export function isToolLocationKey(key: string) {
  return (
    toolLocation.test(key) &&
    isSafeToolPathVariable(key) &&
    !/^(?:SYSTEMROOT|HOMEPATH|PSMODULEPATH|CDPATH)$/i.test(key)
  );
}

export const isWindowsToolLocationKey = isToolLocationKey;

// Shared with the fixed PowerShell AST filter, including braced env names.
export const windowsToolLocationPattern = /^[\p{L}_][\p{L}\p{N}_.() -]*$/u;
export function isSafeWindowsPathVariable(key: string) {
  return windowsToolLocationPattern.test(key) && !excludedToolKey.test(key);
}

// Match an installation selector to the parent of an actual host search
// directory. A name or an absolute value alone never adds filesystem rights.
export function hostToolLocations(env: Readonly<Record<string, string | undefined>>) {
  const path = process.platform === 'win32' ? windowsEnvironmentPath(env) : env.PATH;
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
