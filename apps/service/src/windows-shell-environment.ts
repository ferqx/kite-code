import { win32 } from 'node:path';
import { isWindowsToolLocationKey, windowsSearchDirectory } from '@kite-ai/agent/platform-runtime';
import { unambiguousWindowsTools, type WindowsToolDirectory } from './windows-tool-directories';

type Env = Readonly<Record<string, string>>;

export function appendWindowsPath(base: string, entries: readonly string[]) {
  const seen = new Set(base.split(';').map((p) => windowsSearchDirectory(p)?.toLowerCase()));
  const result = base ? [base] : [];
  for (const p of entries) {
    const dir = windowsSearchDirectory(p);
    if (!dir || seen.has(dir.toLowerCase())) continue;
    result.push(dir);
    seen.add(dir.toLowerCase());
  }
  return result.join(';');
}

// Matching environment strings grants no filesystem access. Avoid resolving
// every inherited search entry synchronously during Windows desktop startup.
function windowsToolLocations(env: Readonly<Record<string, string>>, path: string) {
  const roots = new Set<string>();
  for (const entry of path.split(';')) {
    const dir = windowsSearchDirectory(entry)?.toUpperCase();
    if (!dir) continue;
    roots.add(dir);
    roots.add(win32.dirname(dir));
  }
  return Object.fromEntries(
    Object.entries(env).filter(([key, value]) => {
      if (!isWindowsToolLocationKey(key)) return false;
      const root = windowsSearchDirectory(value);
      return !!root && win32.dirname(root) !== root && roots.has(root.toUpperCase());
    }),
  );
}

// Keep discovery facts private to the cached desktop environment. They are
// never copied into the Job, its authorization material or the model context.
type Discovery = {
  inherited: Env;
  selectors: Env;
  tools: readonly WindowsToolDirectory[];
  aliases: ReadonlyMap<string, string>;
};
const discoveries = new WeakMap<Env, Discovery>();

function select({ inherited, selectors, tools }: Discovery): Record<string, string> {
  const PATH = appendWindowsPath(inherited.PATH ?? '', unambiguousWindowsTools(tools));
  const keys = new Set(Object.keys(inherited).map((key) => key.toUpperCase()));
  const locations = windowsToolLocations(selectors, PATH);
  for (const key of Object.keys(locations)) if (keys.has(key.toUpperCase())) delete locations[key];
  return { ...inherited, ...locations, PATH };
}

export function desktopToolEnvironment(discovery: Discovery) {
  const env = select(discovery);
  if (discovery.tools.length || discovery.aliases.size) discoveries.set(env, discovery);
  return env;
}

export function windowsToolAliases(env: Env) {
  return discoveries.get(env)?.aliases;
}

export function workspaceToolEnvironment(env: Env, foreign: (path: string) => boolean) {
  const discovery = discoveries.get(env);
  if (!discovery) return env;
  const tools = discovery.tools.filter((entry) => !foreign(entry.dir) && !foreign(entry.canonical));
  // Two installations can conflict at startup but be unambiguous once the
  // active checkout is known. Reuse the scan, never rescan on each command.
  return tools.length === discovery.tools.length ? env : select({ ...discovery, tools });
}
