import { lstat, opendir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path/posix';
import {
  installationChild,
  installationSelector,
  unambiguousToolDirectories,
} from './tool-directory-selection';

type Listing = { commands: Set<string>; folders: string[] };
type Candidate = { dir: string; commands: Set<string>; key: string; root: string };
export type MacToolDiscovery = {
  aliases: Map<string, string>;
  conflicts: Candidate[];
};

export function macWorkspaceTools(
  env: Readonly<Record<string, string>>,
  discovery: MacToolDiscovery | undefined,
  foreign: (path: string) => boolean,
) {
  if (!discovery?.conflicts.length) return env;
  const eligible = discovery.conflicts.filter(({ dir }) => !foreign(dir));
  const dirs = unambiguousToolDirectories(eligible);
  if (!dirs.length) return env;
  const selected = new Set(dirs);
  const locations = Object.fromEntries(
    eligible.filter(({ dir }) => selected.has(dir)).map(({ key, root }) => [key, root]),
  );
  return { ...locations, ...env, PATH: [env.PATH, ...dirs].filter(Boolean).join(':') };
}

// Only a declared installation and its direct children. Nothing from a
// directory listing is executed, and symlinks found in the listing are skipped.
async function list(
  dir: string,
  children: boolean,
  signal: AbortSignal,
): Promise<Listing | undefined> {
  const commands = new Set<string>();
  const folders: string[] = [];
  const info = await lstat(dir);
  if (!info.isDirectory() || info.mode & 0o002) return;
  for await (const entry of await opendir(dir)) {
    signal.throwIfAborted();
    if (entry.name === '.git') return;
    if (entry.isSymbolicLink() || entry.name.startsWith('.') || /[:\r\n]/.test(entry.name))
      continue;
    if (entry.isFile()) {
      const file = await lstat(join(dir, entry.name)).catch(() => undefined);
      if (file?.isFile() && file.mode & 0o111 && !(file.mode & 0o002))
        commands.add(entry.name.toUpperCase());
    } else if (children && entry.isDirectory() && installationChild(entry.name)) {
      folders.push(entry.name);
    }
  }
  return { commands, folders };
}

export async function macInstallationPaths(
  home: string,
  variables: ReadonlyMap<string, string>,
  explicit: ReadonlySet<string>,
  signal: AbortSignal,
  filesystem = { realpath: (path: string) => realpath(path), list },
  discovery?: MacToolDiscovery,
) {
  const candidates = new Map<string, Candidate>();
  const seen = new Set<string>();
  const allowed = (dir: string) =>
    isAbsolute(dir) &&
    !dir.startsWith('//') &&
    !/[:\r\n\0]/.test(dir) &&
    dirname(dir) !== '/' &&
    dir !== home &&
    !home.startsWith(dir + '/');
  for (const [key, value] of variables) {
    signal.throwIfAborted();
    if (!installationSelector(key) || !allowed(value)) continue;
    const root = normalize(value).replace(/\/$/, '');
    if (!allowed(root)) continue;
    const canonical = await filesystem.realpath(root).catch(() => undefined);
    if (!canonical || !allowed(canonical)) continue;
    if (root !== canonical) discovery?.aliases.set(root, canonical);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const inspect = async (child: string) => {
      signal.throwIfAborted();
      const dir = join(root, child);
      const actual = join(canonical, child);
      const entry = await filesystem.list(actual, !child, signal).catch(() => undefined);
      if (entry?.commands.size && !explicit.has(dir) && !explicit.has(actual))
        candidates.set(actual, { dir, commands: entry.commands, key, root });
      return entry;
    };
    const main = await inspect('');
    if (!main) continue;
    for (const child of main.folders.sort()) await inspect(child);
  }
  signal.throwIfAborted();
  const found = [...candidates.values()];
  const selected = unambiguousToolDirectories(found);
  if (discovery) {
    const resolved = new Set(selected);
    discovery.conflicts = found.filter(({ dir }) => !resolved.has(dir));
  }
  return selected;
}
