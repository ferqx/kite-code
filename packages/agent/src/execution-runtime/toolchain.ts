import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import type { ShellConfigurationOptions } from '../permissions/shell-options';
import { hostToolLocations } from '../platform/runtime';

function contains(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
}

function directory(path: string) {
  try {
    if (isAbsolute(path) && statSync(path).isDirectory()) return realpathSync.native(path);
  } catch {
    // Stale version aliases and unmounted volumes are not capabilities.
  }
  return undefined;
}

export function toolchainRoots(
  path: string | undefined,
  excluded: readonly string[],
  env: Readonly<Record<string, string>> = {},
  installations?: Map<string, string>,
) {
  const roots = new Set<string>();
  const selectors = new Map(
    Object.entries(hostToolLocations(env)).map(([name, value]) => [directory(value), name]),
  );
  const blocked = (p: string) => excluded.some((root) => contains(root, p) || contains(p, root));
  for (const entry of new Set(path?.split(':'))) {
    const bin = directory(entry);
    if (!bin || blocked(entry) || blocked(bin)) continue;
    const prefix = dirname(bin);
    if (
      [homedir(), '/', '/usr', '/opt/homebrew', '/opt/local', '/System'].includes(prefix) ||
      prefix.startsWith('/System/') ||
      blocked(prefix)
    )
      continue;
    const conventional = ['bin', 'sbin'].includes(basename(bin));
    const parts = ['lib', 'libexec', 'include', 'Frameworks']
      .map((name) => join(prefix, name))
      .filter((p) => directory(p) === p);
    // For a custom launcher directory require both independent installation
    // signals. Never expose a whole parent, config directory or home.
    if (!conventional && !(selectors.has(prefix) && parts.length)) continue;
    if (!conventional && (basename(bin).startsWith('.') || bin === homedir())) continue;
    const selector = selectors.get(prefix);
    if (selector) installations?.set(prefix, selector);
    roots.add(bin);
    for (const part of parts) roots.add(part);
  }
  return [...roots];
}

function isolatedEnvironment(source: Readonly<Record<string, string>>, workspace: string) {
  const env: Record<string, string> = {};
  for (const key of [
    'PATH',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'KITE_OFFICE_CLI',
    'KITE_OFFICE_SKILLS_DIR',
    'OFFICECLI_SKIP_UPDATE',
  ]) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  const entries = (source.PATH ?? '').split(':');
  for (const [key, value] of Object.entries(hostToolLocations(source))) {
    const root = directory(value);
    if (root) env[key] = root;
  }
  if (process.platform !== 'darwin') return env;
  // Use the selected system developer tools ahead of OS dispatch shims.
  // Preserve the user's search order and freeze version aliases for this launch.
  const developer = [
    '/private/var/db/xcode_select_link',
    '/Applications/Xcode.app/Contents/Developer',
    '/Library/Developer/CommandLineTools',
  ]
    .map((path) => directory(join(path, 'usr/bin')))
    .find((path) => path?.startsWith('/Applications/') || path?.startsWith('/Library/Developer/'));
  if (env.PATH)
    env.PATH = [
      ...new Set(
        entries.flatMap((entry) => {
          // Never turn a project-controlled link into a new installation grant.
          const selected = contains(workspace, entry) ? entry : (directory(entry) ?? entry);
          return selected === '/usr/bin' && developer ? [developer, selected] : [selected];
        }),
      ),
    ].join(':');
  return env;
}

// One snapshot per workspace binding. Every launch gets its own copy, including
// background processes and a reviewed recovery of the same operation.
export function bindShellEnvironment(
  options: ShellConfigurationOptions,
  cwd: string,
  hasScratch: boolean,
  bunDigest: string,
) {
  const { windows } = options;
  const baseline = { ...options.env };
  let confined: Record<string, string> | undefined;
  return (omitDesktop: boolean, isolated: boolean, publicationTarget?: string) => {
    const filtered = isolated && !publicationTarget;
    if (filtered) confined ??= isolatedEnvironment(baseline, cwd);
    const env = { ...(filtered ? confined : baseline) };
    if (publicationTarget) {
      for (const key of Object.keys(env))
        if (!['KITE_DOCUMENTS_BUN', 'KITE_DOCUMENTS_HELPER', 'KITE_DOCUMENTS_NODE'].includes(key))
          delete env[key];
      env.PATH = '/usr/bin:/bin';
      env.KITE_WORKSPACE_DIR = cwd;
    } else if (!isolated && hasScratch) env.KITE_WORKSPACE_DIR = cwd;
    if (windows && env.KITE_DOCUMENTS_NODE === options.bunExecutable)
      env.KITE_DOCUMENTS_NODE_SHA256 = bunDigest;
    if (windows || omitDesktop)
      for (const key of Object.keys(env))
        if (key.toUpperCase() === 'KITE_AGENT_DESKTOP') delete env[key];
    return env;
  };
}

// Only a direct, non-linked file beside a verified installation's launcher.
// Never read its contents to decide whether to request permission.
export function installationFile(installations: ReadonlyMap<string, string>, target: string) {
  const root = dirname(target);
  const selector = installations.get(root);
  const name = basename(target);
  if (
    !selector ||
    name.startsWith('.') ||
    Array.from(name).some((char) => char.charCodeAt(0) < 32) ||
    join(root, name) !== target
  )
    return;
  try {
    const stat = lstatSync(target, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || realpathSync.native(target) !== target) return;
    const identity = createHash('sha256')
      .update([target, stat.dev, stat.ino, stat.ctimeNs, stat.size].join('\0'))
      .digest('hex');
    return { selector, name, identity };
  } catch {
    return;
  }
}
