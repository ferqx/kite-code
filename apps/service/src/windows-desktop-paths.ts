import { lstat, readFile, stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { readPowerShellPathAssignments } from '@kite-ai/agent/jobs/shell';
import {
  type ShellConfigurationOptions,
  staticShellStatements,
} from '@kite-ai/agent/permissions/shell';
import {
  isSafeToolPathVariable,
  isSafeWindowsPathVariable,
  isWindowsToolLocationKey,
  windowsEnvironmentPath,
  windowsSearchDirectories,
  windowsSearchDirectory,
} from '@kite-ai/agent/platform-runtime';
import { fixedDrivePaths, windowsAccountPaths } from './windows-account-paths';
import { appendWindowsPath, desktopToolEnvironment } from './windows-shell-environment';
import { discoverWindowsToolDirectories } from './windows-tool-directories';

type Env = Record<string, string>;
const local = /^[a-z]:[\\/]/i;

export function accountPaths() {
  try {
    return windowsAccountPaths();
  } catch {
    return {};
  }
}

export function desktopAccountEnvironment(base: Env, account = accountPaths()) {
  // Environment names are case-insensitive on Windows. Preserve the process's
  // choice (including an empty value) and fill missing names from the account.
  const env = Object.fromEntries(
    Object.entries(priorityEnvironment(base, account)).map(([key, value]) => {
      const upper = key.toUpperCase();
      return [['PATH', 'PATHEXT', 'HOME', 'USERPROFILE'].includes(upper) ? upper : key, value];
    }),
  );
  const registered = fixedDrivePaths(
    windowsSearchDirectories(windowsEnvironmentPath(account) ?? ''),
  );
  env.PATH = appendWindowsPath(windowsEnvironmentPath(base) ?? '', registered);
  return env;
}
async function bashSettings(home: string) {
  if (!local.test(home) || !fixedDrivePaths([home]).length) return [];
  const files: string[] = [];
  for (const name of ['.bash_profile', '.bash_login', '.profile', '.bashrc']) {
    if (files.length && name !== '.bashrc') continue;
    const file = win32.join(home, name);
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > 131072) continue;
    files.push((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  }
  return files.length ? staticShellStatements(files) : [];
}

// Parse one Bash word (including adjacent quoted fragments), or a PowerShell
// sum of literal strings and environment references. Reject the entire RHS
// if any part requires evaluation, even when an earlier part is a valid path.
function profileWord(
  raw: string,
  ps: boolean,
  vars: ReadonlyMap<string, string>,
  includedPath: boolean,
) {
  const fragments = ps
    ? /"[^"\x60]*"|'[^']*'|\$env:\w+|\$\{env:[^{}\r\n]+\}|\$HOME\b/iy
    : /"[^"\x60]*"|'[^']*'|[^\s"'\\\x60;&|()<>*?]+/y;
  const plus = /\s*\+\s*/y;
  const pattern = ps ? /\$env:(\w+)|\$\{env:([^{}\r\n]+)\}|\$(HOME)\b/gi : /\$\{(\w+)\}|\$(\w+)/g;
  let value = '';
  while (fragments.lastIndex < raw.length) {
    const token = fragments.exec(raw)?.[0];
    if (!token) return;
    const quote = token[0];
    let part = quote === "'" || quote === '"' ? token.slice(1, -1) : token;
    // Tilde expansion applies only to unquoted Bash assignment words.
    if (!ps && quote !== '"' && quote !== "'") {
      part = part.replace(/(^|:)~(?=\/)/g, (match, separator) =>
        separator || !value || value.endsWith(':') ? separator + vars.get('HOME')! : match,
      );
    }
    if (quote !== "'") {
      if (!ps && quote === '"' && /\\["$\\]/.test(part)) return;
      part = part.replace(pattern, (_, a, b, c) => {
        const name = ps && c ? '$HOME' : (a ?? b);
        const key = ps ? name.toUpperCase() : name;
        // Repeating the inherited search list cannot add new directories.
        // Expand it once to avoid exponential growth in repeated assignments.
        if (key === 'PATH') {
          if (includedPath) return '';
          includedPath = true;
        }
        return vars.get(key) ?? '$';
      });
    }
    if (/[$\x60*?<>|]/.test(part)) return;
    value += part;
    if (ps && fragments.lastIndex < raw.length) {
      plus.lastIndex = fragments.lastIndex;
      if (!plus.test(raw) || plus.lastIndex === raw.length) return;
      fragments.lastIndex = plus.lastIndex;
    }
  }
  return value;
}

// PATH represents only profile additions. Inherited tools always stay first.
export function profileLocations(
  lines: string[],
  home: string,
  ps: boolean,
  environment: Readonly<Env> = {},
) {
  const vars = new Map([
    [ps ? '$HOME' : 'HOME', home],
    ['USERPROFILE', home],
    ['PATH', ''],
  ]);
  const selectors: Env = {};
  const replaced = new Set<string>();
  const variable = ps ? isSafeWindowsPathVariable : isSafeToolPathVariable;
  for (const [name, path] of Object.entries(environment)) {
    if (name.toUpperCase() === 'PATH' || !variable(name)) continue;
    const dir = windowsSearchDirectory(path);
    if (!dir) continue;
    const unquoted = path.includes('"') ? dir : path;
    vars.set(name.toUpperCase(), unquoted);
    if (!ps) vars.set(name, unquoted);
  }
  for (const line of lines) {
    const match = ps
      ? /^(?:\$env:(\w+)|\$\{env:([^{}\r\n]+)\})\s*(\+?=)\s*(.+)$/i.exec(line)
      : /^(?:export\s+)?(\w+)(\+?=)(.+)$/.exec(line);
    if (!match) continue;
    const key = ps ? (match[1] ?? match[2]!).toUpperCase() : match[1]!;
    if (key !== 'PATH' && !variable(key)) continue;
    const append = match.at(-2) === '+=';
    let value = profileWord(match.at(-1)!.trim(), ps, vars, key === 'PATH' && append);
    if (value === undefined) continue;
    if (append) value = (vars.get(key) ?? '') + value;
    if (key === 'PATH') {
      const previous = vars.get('PATH')!;
      const separator = ps ? ';' : ':';
      if (previous && !(separator + value + separator).includes(separator + previous + separator)) {
        for (const entry of profileDirectories(previous, ps)) {
          const dir = windowsSearchDirectory(entry);
          if (dir) replaced.add(dir.toUpperCase());
        }
      }
      vars.set(key, value);
    } else {
      const normalized = windowsSearchDirectory(ps ? value : bashPath(value));
      if (normalized) {
        if (isWindowsToolLocationKey(key)) selectors[key] = normalized;
        vars.set(key, normalized);
      }
    }
  }
  const additions = profileDirectories(vars.get('PATH')!, ps);
  return { additions, selectors, replaced };
}

function profileDirectories(path: string, ps: boolean) {
  return (
    ps
      ? path.split(';')
      : path
          .replace(/(^|:)([A-Za-z]):(?=[\\/])/g, '$1/$2')
          .split(':')
          .map(bashPath)
  ).filter((p) => local.test(p));
}

function bashPath(value: string) {
  return value.replaceAll('\\', '/').replace(/^\/([a-z])\//i, '$1:/');
}

// Bound optional filesystem reads, never abandon an owned interpreter.
export async function optionalDiscovery<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
  fallback: T,
) {
  if (signal.aborted) return fallback;
  let stop: () => void;
  const timeout = new Promise<T>((resolve) => {
    stop = () => resolve(fallback);
    signal.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    signal.removeEventListener('abort', stop!);
  }
}

export async function desktopGitSearchPath(path: string, signal: AbortSignal) {
  const dirs = fixedDrivePaths(appendWindowsPath('', path.split(';')).split(';').filter(Boolean));
  return (
    await verifiedDirectories(dirs, signal, async (dir) =>
      (await stat(win32.join(dir, 'git.exe'))).isFile(),
    )
  ).join(';');
}

// A slow later entry must not erase an earlier verified result. Stop at
// the first unresolved position so a timeout cannot reorder the search.
async function verifiedDirectories(
  dirs: string[],
  signal: AbortSignal,
  check: (dir: string) => Promise<boolean>,
) {
  const matches: boolean[] = [];
  await optionalDiscovery(
    signal,
    async () => {
      await Promise.all(
        dirs.map(async (dir, index) => {
          const valid = await check(dir).catch(() => false);
          if (!signal.aborted) matches[index] = valid;
        }),
      );
    },
    undefined,
  );
  const verified = [];
  for (const [index, dir] of dirs.entries()) {
    if (matches[index] === undefined) break;
    if (matches[index]) verified.push(dir);
  }
  return verified;
}

// A Windows environment has case-insensitive names even in a Node worker.
// Resolve precedence before deciding whether a value is a usable directory.
function priorityEnvironment(...sources: Readonly<Env>[]) {
  const keys = new Set<string>();
  const result: Env = Object.create(null);
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      const upper = key.toUpperCase();
      if (keys.has(upper)) continue;
      keys.add(upper);
      result[key] = value;
    }
  }
  return result;
}

export async function withWindowsProfile(
  base: ShellConfigurationOptions | undefined,
  documents?: string,
  signal = AbortSignal.timeout(2500),
  account: Env = {},
) {
  const backend = base?.windows;
  if (!backend || !base) return base;
  const env = base.env;
  if (signal.aborted) return base;
  const ps = backend.kind === 'powershell';
  const home = (ps ? env.USERPROFILE : (env.HOME ?? env.USERPROFILE)) ?? '';
  const lines = ps
    ? await readPowerShellPathAssignments(backend.powerShell, documents, signal)
    : await optionalDiscovery(signal, () => bashSettings(home).catch(() => []), []);
  if (signal.aborted) return base;
  const { additions, selectors, replaced } = profileLocations(
    lines,
    home,
    ps,
    priorityEnvironment(env, account),
  );
  const dirs = fixedDrivePaths(appendWindowsPath('', additions).split(';').filter(Boolean));
  const candidates = priorityEnvironment(selectors, account);
  const aliases = new Map<string, string>();
  const [existing, tools] = await Promise.all([
    verifiedDirectories(dirs, signal, async (dir) => (await stat(dir)).isDirectory()),
    optionalDiscovery(
      signal,
      () =>
        discoverWindowsToolDirectories(
          priorityEnvironment(env, candidates),
          ps,
          signal,
          replaced,
          aliases,
        ),
      [],
    ),
  ]);
  return {
    ...base,
    env: desktopToolEnvironment({
      inherited: { ...env, PATH: appendWindowsPath(env.PATH ?? '', existing) },
      selectors: candidates,
      tools,
      aliases: signal.aborted ? new Map() : aliases,
    }),
  };
}
