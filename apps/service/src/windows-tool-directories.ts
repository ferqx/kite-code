import { lstat, opendir, readlink, realpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import {
  windowsExecutableExtensions,
  windowsSearchDirectories,
  windowsSearchDirectory,
} from '@kite-ai/agent/platform-runtime';
import { installationChild, installationSelector } from './tool-directory-selection';
import { fixedDrivePaths } from './windows-account-paths';

// Discovery runs inside the desktop startup deadline. Never search a drive,
// a user profile or a shared system directory as an installation.
const broadRoot =
  /^(?:HOME|USERPROFILE|TEMP|TMP|SYSTEMROOT|WINDIR|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|APPDATA|LOCALAPPDATA)$/i;
const probeConcurrency = 32;

function installationRoots(env: Readonly<Record<string, string>>) {
  const blocked = new Set<string>();
  const roots = new Map<string, string[]>();
  for (const [key, value] of Object.entries(env)) {
    if (broadRoot.test(key)) {
      const dir = windowsSearchDirectory(value);
      if (!dir) continue;
      for (let parent = dir; parent.length > 3; parent = win32.dirname(parent))
        blocked.add(parent.toUpperCase());
    } else if (installationSelector(key)) {
      // Only a search list may describe more than one installation.
      const dirs = /PATH$/i.test(key)
        ? windowsSearchDirectories(value)
        : [windowsSearchDirectory(value)];
      roots.set(
        key.toUpperCase(),
        dirs.filter((dir): dir is string => !!dir && dir.length > 3),
      );
    }
  }
  const unique = new Map<string, string>();
  for (const directories of roots.values()) {
    for (const dir of directories)
      if (!blocked.has(dir.toUpperCase())) unique.set(dir.toUpperCase(), dir);
  }
  return { roots: fixedDrivePaths([...unique.values()]), blocked };
}

// A version manager may explicitly select a directory link. Verify its local
// target before listing it. Never follow a link found while scanning children.
async function localRoot(
  root: string,
  blocked: Set<string>,
  signal: AbortSignal,
  allowLink = true,
): Promise<string | undefined> {
  let current = root.slice(0, 3);
  for (const part of root.slice(3).split('\\')) {
    if (signal.aborted) return;
    current = win32.join(current, part);
    const info = await lstat(current);
    if (info.isSymbolicLink() && allowLink && current === root) {
      const target = windowsSearchDirectory(await readlink(current));
      if (
        !target ||
        target.length <= 3 ||
        blocked.has(target.toUpperCase()) ||
        !fixedDrivePaths([target]).length
      )
        return;
      return localRoot(target, blocked, signal, false);
    }
    if (!info.isDirectory() || info.isSymbolicLink()) return;
  }
  const canonical = windowsSearchDirectory(await realpath(root));
  if (
    !canonical ||
    canonical.length <= 3 ||
    blocked.has(canonical.toUpperCase()) ||
    !fixedDrivePaths([canonical]).length
  )
    return;
  return canonical;
}

async function inspectDirectory(
  dir: string,
  extensions: Set<string>,
  children: boolean,
  signal: AbortSignal,
) {
  const commands = new Set<string>();
  const folders: string[] = [];
  if (signal.aborted) return;
  let count = 0;
  for await (const entry of await opendir(dir)) {
    // Buffered directory reads may keep resolving before the deadline timer runs.
    if (++count % 1024 === 0) await setImmediate();
    if (signal.aborted) return;
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (entry.isFile()) {
      const { name, ext } = win32.parse(entry.name);
      if (name && extensions.has(ext.toUpperCase())) commands.add(name.toUpperCase());
    } else if (children && entry.isDirectory() && installationChild(entry.name)) {
      folders.push(entry.name);
    }
  }
  return { dir, commands, folders };
}

async function installationDirectories(
  root: string,
  canonical: string,
  blocked: Set<string>,
  extensions: Set<string>,
  signal: AbortSignal,
  replaced: ReadonlySet<string>,
  childConcurrency: number,
) {
  const main = await inspectDirectory(canonical, extensions, true, signal);
  if (!main) return [];
  const result = [];
  if (
    main.commands.size &&
    !replaced.has(root.toUpperCase()) &&
    !replaced.has(canonical.toUpperCase())
  )
    result.push({ dir: root, commands: main.commands, canonical });
  async function inspectChild(name: string) {
    const dir = win32.join(root, name);
    const actual = win32.join(canonical, name);
    if (
      blocked.has(actual.toUpperCase()) ||
      !windowsSearchDirectory(dir) ||
      replaced.has(dir.toUpperCase()) ||
      replaced.has(actual.toUpperCase())
    )
      return;
    const entry = await inspectDirectory(actual, extensions, false, signal).catch(() => undefined);
    return entry?.commands.size ? { dir, commands: entry.commands, canonical: actual } : undefined;
  }
  const folders = main.folders.sort();
  for (let i = 0; i < folders.length; i += childConcurrency) {
    if (signal.aborted) return [];
    const batch = await Promise.all(folders.slice(i, i + childConcurrency).map(inspectChild));
    for (const entry of batch) if (entry) result.push(entry);
  }
  return result;
}

export async function discoverWindowsToolDirectories(
  env: Readonly<Record<string, string>>,
  powerShell: boolean,
  signal: AbortSignal,
  replaced: ReadonlySet<string> = new Set(),
  aliases?: Map<string, string>,
) {
  if (signal.aborted) return [];
  const { roots, blocked } = installationRoots(env);
  const pathExt = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1];
  const extensions = new Set(windowsExecutableExtensions(pathExt).map((ext) => ext.toUpperCase()));
  if (powerShell) extensions.add('.PS1');
  else extensions.add('.EXE');
  // Limit concurrent I/O, not the number of declared installations.
  const selected = new Map<string, { root: string; canonical: string }>();
  const excluded = new Set(replaced);
  for (let i = 0; i < roots.length; i += probeConcurrency) {
    if (signal.aborted) return [];
    const batch = roots.slice(i, i + probeConcurrency);
    const found = await Promise.all(
      batch.map((dir) => localRoot(dir, blocked, signal).catch(() => undefined)),
    );
    for (const [index, canonical] of found.entries()) {
      if (!canonical) continue;
      const root = batch[index]!;
      const alias = root.toUpperCase();
      const key = canonical.toUpperCase();
      // A replaced PATH may name the link while an inherited selector
      // names the very same directory by its physical path.
      if (alias !== key) {
        aliases?.set(alias, key);
        for (const dir of replaced) {
          if (dir === alias || dir.startsWith(alias + '\\'))
            excluded.add(key + dir.slice(alias.length));
        }
      }
      if (!selected.has(key)) selected.set(key, { root, canonical });
    }
  }
  const installs = [...selected.values()];
  const result = new Map<string, WindowsToolDirectory>();
  for (let i = 0; i < installs.length; i += probeConcurrency) {
    if (signal.aborted) return [];
    const group = installs.slice(i, i + probeConcurrency);
    // Share the probe budget across installations, including their children.
    const childConcurrency = Math.floor(probeConcurrency / group.length);
    const batch = await Promise.all(
      group.map(({ root, canonical }) =>
        installationDirectories(
          root,
          canonical,
          blocked,
          extensions,
          signal,
          excluded,
          childConcurrency,
        ).catch(() => []),
      ),
    );
    for (const entry of batch.flat()) result.set(entry.canonical.toUpperCase(), entry);
  }
  if (signal.aborted) return [];
  // Account, process and profile variables may describe the same directory.
  // Never use enumeration order to choose between competing installations.
  return [...result.values()];
}

export type WindowsToolDirectory = Awaited<ReturnType<typeof installationDirectories>>[number];

export { unambiguousToolDirectories as unambiguousWindowsTools } from './tool-directory-selection';
