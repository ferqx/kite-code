import { posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentRuntime } from '@kite-ai/agent';
import {
  isToolLocationKey,
  isWindowsToolLocationKey,
  windowsSearchDirectory,
} from '@kite-ai/agent/platform-runtime';
import { type MacToolDiscovery, macWorkspaceTools } from './macos-tool-directories';
import { windowsToolAliases, workspaceToolEnvironment } from './windows-shell-environment';

// A client process may have been started by a package script, Git hook or
// activated environment in an entirely different checkout. These variables
// belong to that invocation, even when the user later switches worktrees.
const gitContext =
  /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|IMPLICIT_WORK_TREE|PREFIX|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH|GRAFT_FILE|SHALLOW_FILE|NO_REPLACE_OBJECTS|REPLACE_REF_BASE|CONFIG(?:_PARAMETERS|_COUNT|_(?:KEY|VALUE)_\d+)?)$/;
const packageContext =
  /^(?:INIT_CWD|PROJECT_CWD|PWD|OLDPWD|NPM_(?:PACKAGE_.*|LIFECYCLE_.*|COMMAND|CONFIG_LOCAL_PREFIX))$/;
const virtualEnvironment = /^(?:VIRTUAL_ENV|CONDA_PREFIX(?:_\d+)?)$/;

type Platform = 'win32' | 'darwin';

type RootReader = Pick<AgentRuntime, 'getSessionExecutionRoot'>;
type CheckoutHistory = { next: bigint; firstSeen: Map<string, bigint> };
const histories = new WeakMap<RootReader, Map<string, CheckoutHistory>>();

// A previous checkout may be nested in the project without being a registered
// workspace. Epoch records are immutable. Cache the first occurrence of each
// root so reopening only reads new records and recovery ignores later roots.
export async function rememberShellCheckout(
  roots: Set<string>,
  platform: Platform,
  runtime: RootReader,
  binding: { sessionId: string; epoch: string },
  root: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const epoch = BigInt(binding.epoch);
  if (epoch > 0n) {
    let sessions = histories.get(runtime);
    if (!sessions) {
      sessions = new Map();
      histories.set(runtime, sessions);
    }
    let history = sessions.get(binding.sessionId);
    if (!history) {
      history = { next: 0n, firstSeen: new Map() };
      sessions.set(binding.sessionId, history);
    }
    while (history.next < epoch) {
      const index = history.next;
      const previous = await runtime.getSessionExecutionRoot({
        sessionId: binding.sessionId,
        epoch: String(index),
      });
      signal?.throwIfAborted();
      if (history.next !== index) continue;
      const path = directory(
        platform,
        fileURLToPath(previous.effectiveRootUri, { windows: platform === 'win32' }),
      );
      if (path && !history.firstSeen.has(path)) history.firstSeen.set(path, index);
      history.next++;
    }
    for (const [path, first] of history.firstSeen) if (first < epoch) roots.add(path);
  }
  const active = directory(platform, root);
  if (active) roots.add(active);
}

function directory(platform: Platform, value: string) {
  if (platform === 'win32') return windowsSearchDirectory(value)?.toUpperCase();
  if (!posix.isAbsolute(value)) return;
  const path = posix.normalize(value);
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

// Use the current profile's registrations as ownership evidence, never as a
// source of new search paths. No project files are opened during binding.
export async function workspaceShellRoots(
  platform: Platform,
  runtime: Pick<AgentRuntime, 'listWorkspaces'>,
  signal?: AbortSignal,
) {
  const roots = new Set<string>();
  let afterId = '';
  for (;;) {
    signal?.throwIfAborted();
    const page = await runtime.listWorkspaces({ afterId, limit: 200 });
    signal?.throwIfAborted();
    for (const { rootUri } of page) {
      try {
        const path = directory(platform, fileURLToPath(rootUri, { windows: platform === 'win32' }));
        if (path) roots.add(path);
      } catch {
        // An unrelated stale registration cannot select this Job's tools.
      }
    }
    if (page.length < 200) return roots;
    afterId = page.at(-1)!.id;
  }
}

/** Derive a fresh environment before Shell authorization. Never change the
 * cached interpreter, activate a project, or execute a project-provided file. */
export function workspaceShellEnvironment(
  platform: Platform,
  env: Readonly<Record<string, string>>,
  workspace: string,
  registered: ReadonlySet<string> = new Set(),
  projectRoot?: string,
  macosTools?: MacToolDiscovery,
  bundledToolDirectory?: string,
) {
  const windows = platform === 'win32';
  const aliases = windows ? windowsToolAliases(env) : macosTools?.aliases;
  const paths = windows ? win32 : posix;
  const contains = (root: string, path: string) =>
    path === root || path.startsWith(root + paths.sep);
  const keyName = (key: string) => (windows || key.startsWith('npm_') ? key.toUpperCase() : key);
  const current = directory(platform, workspace);
  const project = projectRoot && directory(platform, projectRoot);
  const values = new Map(Object.entries(env).map(([key, value]) => [keyName(key), value]));
  const location = (name: string) => directory(platform, values.get(name) ?? '');
  const home = new Set([location('HOME'), location('USERPROFILE')]);
  const otherRoots = new Set<string>();
  function remember(dir: string | undefined) {
    if (
      !dir ||
      !current ||
      paths.dirname(dir) === dir ||
      home.has(dir) ||
      contains(dir, current) ||
      contains(current, dir)
    )
      return;
    otherRoots.add(dir);
  }
  remember(location('GIT_WORK_TREE'));
  const git = location('GIT_DIR');
  if (git && paths.basename(git).toLowerCase() === '.git') remember(paths.dirname(git));
  remember(location('NPM_CONFIG_LOCAL_PREFIX'));
  remember(location('PROJECT_CWD'));
  remember(location('INIT_CWD'));
  const manifest = location('NPM_PACKAGE_JSON');
  if (manifest && paths.basename(manifest).toLowerCase() === 'package.json')
    remember(paths.dirname(manifest));

  function foreign(value: string) {
    const path = directory(platform, value);
    if (!path || !current) return false;
    if (aliases?.size) {
      for (let dir = path; paths.dirname(dir) !== dir; dir = paths.dirname(dir)) {
        const target = aliases.get(dir);
        if (target && outsideWorkspace(target + path.slice(dir.length), current)) return true;
      }
    }
    return outsideWorkspace(path, current);
  }
  function outsideWorkspace(path: string, current: string) {
    if (
      project &&
      !home.has(project) &&
      current !== project &&
      contains(project, path) &&
      !contains(current, path)
    )
      return true;
    for (let dir = path; paths.dirname(dir) !== dir; dir = paths.dirname(dir)) {
      if (dir === current) return false;
      if (otherRoots.has(dir)) return true;
      if (registered.has(dir) && !home.has(dir) && !contains(dir, current)) return true;
    }
    // An inherited dependency launcher can outlive the script that set it.
    const suffix = windows ? '\\NODE_MODULES\\.BIN' : '/node_modules/.bin';
    return path.endsWith(suffix) && !contains(path.slice(0, -suffix.length), current);
  }

  const inactive = new Set<string>();
  for (const [key, value] of values) {
    if (!virtualEnvironment.test(key)) continue;
    if (foreign(value)) inactive.add(key);
  }

  const scoped: Record<string, string> = Object.create(null);
  const selected = windows
    ? workspaceToolEnvironment(env, foreign)
    : macWorkspaceTools(env, macosTools, foreign);
  const toolLocation = windows ? isWindowsToolLocationKey : isToolLocationKey;
  for (const [key, value] of Object.entries(selected)) {
    const name = keyName(key);
    if (gitContext.test(name) || packageContext.test(name) || inactive.has(name)) continue;
    if (name === 'VIRTUAL_ENV_PROMPT' && inactive.has('VIRTUAL_ENV')) continue;
    if (/^CONDA_(?:DEFAULT_ENV|PROMPT_MODIFIER|SHLVL)$/.test(name) && inactive.has('CONDA_PREFIX'))
      continue;
    if (name === 'PYTHONHOME') {
      // prefix and exec_prefix are positional. Never promote the second one.
      if (!value.split(paths.delimiter).some(foreign)) scoped[key] = value;
    } else if (/^(?:.*PATH|INCLUDE|LIB|KITE_SHELL_TOOL_DIRS)$/.test(name)) {
      // Only the exact host-supplied PATH entry has package provenance. Its
      // checkout, sibling tools and other search variables remain scoped.
      const entries = value
        .split(paths.delimiter)
        .filter((dir) => (name === 'PATH' && dir === bundledToolDirectory) || !foreign(dir));
      if (entries.length || name === 'PATH') scoped[key] = entries.join(paths.delimiter);
    } else if (!toolLocation(key) || !foreign(value)) {
      scoped[key] = value;
    }
  }
  return scoped;
}
