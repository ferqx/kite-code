import { lstat, readFile, stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { readPowerShellPathAssignments } from '@kite-ai/agent/jobs/shell';
import {
  type ShellConfigurationOptions,
  staticShellStatements,
} from '@kite-ai/agent/permissions/shell';
import { isToolLocationKey } from '@kite-ai/agent/platform-runtime';
import { fixedDrivePaths, windowsAccountPaths } from './windows-account-paths';
import { boundWindowsEnvironment, windowsToolLocations } from './windows-shell-environment';

type Env = Record<string, string>;
const local = /^[a-z]:[\\/]/i;

function append(base: string, entries: string[]) {
  const seen = new Set(base.split(';').map((p) => win32.normalize(p).toLowerCase()));
  const result = base ? [base] : [];
  for (const p of entries) {
    if (!local.test(p) || /[;"\p{Cc}]/u.test(p)) continue;
    const dir = win32.normalize(p);
    if (seen.has(dir.toLowerCase()) || result.join(';').length + dir.length + 1 > 16384) continue;
    result.push(dir);
    seen.add(dir.toLowerCase());
  }
  return result.join(';');
}

export function accountPaths() {
  try {
    return windowsAccountPaths();
  } catch {
    return {};
  }
}

export function desktopAccountEnvironment(base: Env, account = accountPaths()) {
  const env: Env = {};
  for (const [k, v] of Object.entries(base)) {
    const name = k.toUpperCase();
    env[['PATH', 'PATHEXT', 'HOME', 'USERPROFILE'].includes(name) ? name : k] = v;
  }
  const keys = new Set(Object.keys(env).map((k) => k.toUpperCase()));
  env.PATH = append(env.PATH ?? '', account.PATH?.split(';') ?? []);
  if (!env.PATHEXT && account.PATHEXT) env.PATHEXT = account.PATHEXT;
  for (const [key, value] of Object.entries(windowsToolLocations(account, env.PATH)))
    if (!keys.has(key)) env[key] = value;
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

// Interpret only literal path words. PATH denotes the inherited search list,
// which always remains first. No expansion of arbitrary process variables.
export function profileLocations(
  lines: string[],
  home: string,
  ps: boolean,
  environment: Readonly<Env> = {},
) {
  const vars: Env = { HOME: home, USERPROFILE: home, PATH: '' };
  const selectors: Env = {};
  for (const [name, path] of Object.entries(environment)) {
    if (isToolLocationKey(name) && local.test(path) && !path.includes(';'))
      vars[name.toUpperCase()] = path;
  }
  for (const line of lines) {
    const match = ps
      ? /^\$env:(\w+)\s*(\+?=)\s*(.+)$/i.exec(line)
      : /^(?:export\s+)?(\w+)(\+?=)(.+)$/.exec(line);
    if (!match) continue;
    const key = ps ? match[1]!.toUpperCase() : match[1]!;
    if (!/^(PATH|[A-Z_][A-Z0-9_]*_(HOME|ROOT|DIR|SDK|PREFIX|ENV))$/.test(key)) continue;
    if (key !== 'PATH' && !isToolLocationKey(key)) continue;
    const raw = match[3]!.trim();
    const quoted = /^(["'])([^"'\x60]*)\1$/.exec(raw);
    if (!quoted && (ps || /[\s"'\x60]/.test(raw))) continue;
    let value = quoted?.[2] ?? raw;
    if (quoted?.[1] !== "'") {
      const pattern = ps ? /\$env:(\w+)|\$\{env:(\w+)\}|\$(HOME)\b/gi : /\$\{(\w+)\}|\$(\w+)/g;
      let remaining = 16384;
      value = value.replace(pattern, (_, a, b, c) => {
        const replacement = vars[ps ? (a ?? b ?? c).toUpperCase() : (a ?? b)];
        if (replacement === undefined || replacement.length > remaining) return '$';
        remaining -= replacement.length;
        return replacement;
      });
    }
    if (/[$\x60*?<>|]/.test(value)) continue;
    if (match[2] === '+=') value = (vars[key] ?? '') + value;
    if (value.length > 16384) continue;
    if (key === 'PATH') {
      vars.PATH = value;
    } else {
      const path = ps ? value : bashPath(value, home);
      if (local.test(path) && !path.includes(';')) {
        const normalized = win32.normalize(path);
        selectors[key] = normalized;
        vars[key] = normalized;
      }
    }
  }
  const path = vars.PATH ?? '';
  const additions = (
    ps
      ? path.split(';')
      : path
          .replace(/(^|:)([A-Za-z]):(?=[\\/])/g, '$1/$2')
          .split(':')
          .map((p) => bashPath(p, home))
  ).filter((p) => local.test(p));
  return { additions, selectors };
}

function bashPath(value: string, home: string) {
  return value
    .replaceAll('\\', '/')
    .replace(/^~(?=\/)/, () => home)
    .replace(/^\/([a-z])\//i, '$1:/');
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

export async function desktopGitDirectory(path: string, signal: AbortSignal) {
  return optionalDiscovery(
    signal,
    async () => {
      for (const dir of fixedDrivePaths(append('', path.split(';')).split(';'))) {
        if (signal.aborted || !dir) break;
        if (
          await stat(win32.join(dir, 'git.exe')).then(
            (s) => s.isFile(),
            () => false,
          )
        )
          return dir;
      }
      return '';
    },
    '',
  );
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
  // Apply the same dispatch limit on success, empty profiles and timeout.
  const finish = (result = env) => ({ ...base, env: boundWindowsEnvironment(result) });
  if (signal.aborted) return finish();
  const ps = backend.kind === 'powershell';
  const home = (ps ? env.USERPROFILE : (env.HOME ?? env.USERPROFILE)) ?? '';
  const lines = ps
    ? await readPowerShellPathAssignments(backend.powerShell, documents, signal)
    : await optionalDiscovery(signal, () => bashSettings(home).catch(() => []), []);
  if (!lines.length || signal.aborted) return finish();
  const { additions, selectors } = profileLocations(lines, home, ps, { ...account, ...env });
  const dirs = fixedDrivePaths(append('', additions).split(';').filter(Boolean));
  const existing = await optionalDiscovery(
    signal,
    () =>
      Promise.all(
        dirs.map((dir) =>
          stat(dir).then(
            (s) => s.isDirectory(),
            () => false,
          ),
        ),
      ),
    [],
  );
  if (signal.aborted) return finish();
  const PATH = append(
    env.PATH ?? '',
    dirs.filter((_, i) => existing[i]),
  );
  const keys = new Set(Object.keys(env).map((k) => k.toUpperCase()));
  const locations = windowsToolLocations({ ...account, ...selectors }, PATH);
  for (const key of Object.keys(locations)) if (keys.has(key.toUpperCase())) delete locations[key];
  return finish({ ...env, ...locations, PATH });
}
