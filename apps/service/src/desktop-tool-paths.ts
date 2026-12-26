import { constants } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { staticShellStatements } from '@kite-ai/agent/permissions/shell';
import { hostToolLocations, isToolLocationKey } from '@kite-ai/agent/platform-runtime';

// Treat startup files as private data. Never start a shell, follow source
// statements, or evaluate words. Ignore unreadable or non-regular files.
async function readSettings(path: string) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  ).catch(() => null);
  if (!file) return '';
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
  const alias = (await readSettings(join(root, 'alias/default'))).trim();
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
): Promise<Record<string, string>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    return await Promise.race([
      discover(home, shell, inherited, controller.signal, environment),
      new Promise<Record<string, string>>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve({}), { once: true }),
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function discover(
  home: string,
  shell: string,
  inherited: string,
  signal: AbortSignal,
  environment: Readonly<Record<string, string>>,
): Promise<Record<string, string>> {
  const names =
    basename(shell) === 'zsh'
      ? ['.zshenv', '.zprofile', '.zshrc', '.zlogin']
      : basename(shell) === 'bash'
        ? ['.bash_profile', '.bash_login', '.profile']
        : [];
  if (!names.length) return {};
  const files = await Promise.all(names.map((name) => readSettings(join(home, name))));
  const sources = files.filter(Boolean);
  if (!sources.length) return {};
  signal.throwIfAborted();
  const statements = await staticShellStatements(
    basename(shell) === 'bash' ? sources.slice(0, 1) : sources,
  );
  const vars = new Map([
    ['HOME', home],
    ['PATH', inherited],
  ]);
  const inheritedKeys = new Set(Object.keys(environment));
  for (const [name, path] of Object.entries(environment)) {
    if (
      isToolLocationKey(name) &&
      isAbsolute(path) &&
      !path.startsWith('//') &&
      !path.includes(':')
    )
      vars.set(name, path);
  }
  for (const line of statements) {
    signal.throwIfAborted();
    const assignment =
      /^(?:export\s+)?(PATH|[A-Z][A-Z0-9_]*_(?:HOME|ROOT|PREFIX|DIR|ENV|SDK))=(.+)$/.exec(line);
    if (assignment) {
      const key = assignment[1]!;
      const value = literal(assignment[2]!, vars);
      if (!value || value.length > 16384) continue;
      if (key === 'PATH') {
        vars.set(key, value);
        continue;
      }
      if (!isToolLocationKey(key) || !isAbsolute(value) || value.includes(':')) continue;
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
      (await directory(bin))
    ) {
      vars.set('VIRTUAL_ENV', dirname(bin));
      vars.set('PATH', bin + ':' + vars.get('PATH'));
    }
  }
  // Keep explicit host selections ahead of static defaults. A Finder launch
  // normally contains only the four system entries.
  const system = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin']);
  const dirs = new Set(inherited.split(':').filter((p) => isAbsolute(p) && !system.has(p)));
  for (const entry of new Set(vars.get('PATH')!.split(':'))) {
    signal.throwIfAborted();
    if (!isAbsolute(entry) || entry === home || entry === '/' || entry.includes('\n')) continue;
    if (await directory(entry)) dirs.add(resolve(entry));
  }
  for (const entry of inherited.split(':')) if (isAbsolute(entry)) dirs.add(entry);
  const PATH = [...dirs].join(':');
  if (!PATH || PATH.length > 16384) return {};
  for (const key of inheritedKeys) vars.delete(key);
  return { ...hostToolLocations({ ...Object.fromEntries(vars), PATH }), PATH };
}
