import { constants } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path/posix';
import { staticShellStatements } from '@kite-ai/agent/permissions/shell';
import {
  hostToolLocations,
  isSafeToolPathVariable,
  isToolLocationKey,
} from '@kite-ai/agent/platform-runtime';
import { type MacToolDiscovery, macInstallationPaths } from './macos-tool-directories';

// Treat startup files as private data. Never start a shell, follow source
// statements, or evaluate words. Ignore unreadable or non-regular files.
async function readSettings(path: string) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  ).catch(() => null);
  if (!file) return;
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o022 ||
      info.size > 128 * 1024
    )
      return '';
    const buf = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(buf);
    return bytesRead === info.size ? buf.toString('utf8') : '';
  } finally {
    await file.close();
  }
}

async function directory(path: string) {
  return (
    isAbsolute(path) &&
    !path.startsWith('//') &&
    (await stat(path).then(
      (s) => s.isDirectory(),
      () => false,
    ))
  );
}

// NVM's default major/minor alias is data. Do not infer a version from
// directory timestamps or run the version manager.
async function defaultNode(root: string) {
  const alias = (await readSettings(join(root, 'alias/default')))?.trim() ?? '';
  if (!/^v?\d+(?:\.\d+){0,2}$/.test(alias)) return;
  const versions = join(root, 'versions/node');
  const prefix = alias.replace(/^v/, '').split('.');
  const selected = (await readdir(versions).catch(() => [] as string[]))
    .filter(
      (v) =>
        /^v\d+\.\d+\.\d+$/.test(v) &&
        prefix.every((part, index) => v.slice(1).split('.')[index] === part),
    )
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const v of selected) {
    const bin = join(versions, v, 'bin');
    if (
      await stat(join(bin, 'node')).then(
        (s) => s.isFile() && !!(s.mode & 0o111),
        () => false,
      )
    )
      return bin;
  }
  return undefined;
}

function literal(word: string, vars: Map<string, string>) {
  const quoted = word[0] === '"' || word[0] === "'";
  if (quoted && word.at(-1) !== word[0]) return;
  if (!quoted && /\s/.test(word)) return;
  const value = quoted ? word.slice(1, -1) : word;
  if (/["'`\\;|&<>*?()[\]{}]/.test(value.replace(/\${\w+}/g, ''))) return;
  if (word[0] === "'") return value;
  const expanded = value
    .replace(/^~(?=\/)/, () => vars.get('HOME')!)
    .replace(/\$(?:\{(\w+)\}|(\w+))/g, (_, a, b) => vars.get(a ?? b) ?? '$');
  return expanded.includes('$') ? undefined : expanded;
}

export async function desktopToolPaths(
  home: string,
  shell: string,
  inherited: string,
  environment: Readonly<Record<string, string>> = {},
  discovery?: MacToolDiscovery,
): Promise<Record<string, string>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const observed: MacToolDiscovery = { aliases: new Map(), conflicts: [] };
    const result = await Promise.race([
      discoverMacToolPaths(
        home,
        shell,
        inherited,
        controller.signal,
        environment,
        readSettings,
        directory,
        (user, vars, explicit, signal) =>
          macInstallationPaths(user, vars, explicit, signal, undefined, observed),
      ),
      new Promise<Record<string, string>>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve({}), { once: true }),
      ),
    ]);
    if (discovery && !controller.signal.aborted) Object.assign(discovery, observed);
    return result;
  } finally {
    clearTimeout(timer);
  }
}
export async function discoverMacToolPaths(
  home: string,
  shell: string,
  inherited: string,
  signal: AbortSignal,
  environment: Readonly<Record<string, string>>,
  read = readSettings,
  isDirectory = directory,
  installations = macInstallationPaths,
): Promise<Record<string, string>> {
  const names =
    basename(shell) === 'zsh'
      ? ['.zshenv', '.zprofile', '.zshrc', '.zlogin']
      : basename(shell) === 'bash'
        ? ['.bash_profile', '.bash_login', '.profile']
        : [];
  const sources: string[] = [];
  for (const name of names) {
    signal.throwIfAborted();
    const source = await read(join(home, name));
    if (source === undefined) continue;
    if (source) sources.push(source);
    if (basename(shell) === 'bash') break;
  }
  signal.throwIfAborted();
  const statements = sources.length ? await staticShellStatements(sources) : [];
  const vars = new Map([
    ['HOME', home],
    ['PATH', inherited],
  ]);
  const inheritedKeys = new Set(Object.keys(environment));
  const mentioned = new Set<string>();
  for (const [name, path] of Object.entries(environment)) {
    if (
      !vars.has(name) &&
      isSafeToolPathVariable(name) &&
      isAbsolute(path) &&
      !path.startsWith('//') &&
      !path.includes(':')
    )
      vars.set(name, path);
  }
  for (const line of statements) {
    signal.throwIfAborted();
    const assignment = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(line);
    if (assignment) {
      const key = assignment[1]!;
      if (key === 'HOME' || (key !== 'PATH' && !isSafeToolPathVariable(key))) continue;
      // A static directory can reference a base directory. Do not multiply
      // previous expansions in a recursive assignment such as SDK="$SDK$SDK".
      const pathReferences = assignment[2]!.match(/\$(?:PATH\b|\{PATH\})/g)?.length ?? 0;
      if (pathReferences > (key === 'PATH' ? 1 : 0)) continue;
      if (key !== 'PATH' && (assignment[2]!.match(/\$(?:\{\w+\}|\w+)/g)?.length ?? 0) > 1) continue;
      const value = literal(assignment[2]!, vars);
      if (!value) continue;
      if (key === 'PATH') {
        for (const entry of value.split(':')) if (isAbsolute(entry)) mentioned.add(resolve(entry));
        vars.set(key, value);
        continue;
      }
      if (!isAbsolute(value) || value.startsWith('//') || value.includes(':')) continue;
      vars.set(key, value);
      if (key === 'NVM_DIR') {
        const bin = await defaultNode(value);
        if (bin) vars.set('PATH', bin + ':' + vars.get('PATH'));
      }
      continue;
    }
    const activation = /^(?:source|\.)\s+(.+)$/.exec(line);
    const script = activation && literal(activation[1]!, vars);
    if (!script || !isAbsolute(script) || !script.endsWith('/bin/activate')) continue;
    const bin = dirname(script);
    if (
      (await stat(script).then(
        (s) => s.isFile(),
        () => false,
      )) &&
      (await isDirectory(bin))
    ) {
      vars.set('VIRTUAL_ENV', dirname(bin));
      vars.set('PATH', bin + ':' + vars.get('PATH'));
    }
  }
  // Keep explicit host selections ahead of static defaults. A Finder launch
  // normally contains only the four system entries.
  const system = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin']);
  const host = inherited.split(':').filter(isAbsolute);
  const dirs = new Set(host.some((p) => !system.has(p)) ? host : []);
  for (const entry of new Set(vars.get('PATH')!.split(':'))) {
    signal.throwIfAborted();
    if (!isAbsolute(entry) || entry === home || entry === '/' || entry.includes('\n')) continue;
    if (!dirs.has(entry) && (await isDirectory(entry))) dirs.add(resolve(entry));
  }
  for (const entry of host) dirs.add(entry);
  // An installation may declare its root but never export PATH. Keep explicit
  // search selections first, and never infer a previously removed directory.
  const roots = new Map([...vars].filter(([key]) => isToolLocationKey(key)));
  for (const key of roots.keys()) if (inheritedKeys.has(key)) roots.set(key, environment[key]!);
  const additions = await installations(home, roots, new Set([...dirs, ...mentioned]), signal);
  if (!statements.length && !additions.length) return {};
  for (const dir of additions) dirs.add(dir);
  const PATH = [...dirs].join(':');
  if (!PATH) return {};
  // A variable used only for interpolation is not an exported installation selector.
  const selectors = [...vars].filter(([key]) => !inheritedKeys.has(key) && isToolLocationKey(key));
  if (!selectors.length) return { PATH };
  return { ...hostToolLocations({ ...Object.fromEntries(selectors), PATH }), PATH };
}
