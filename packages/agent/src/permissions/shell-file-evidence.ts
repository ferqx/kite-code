import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { basename, delimiter, extname, resolve } from 'node:path';
import {
  windowsEnvironmentPath,
  windowsExecutableExtensions,
  windowsSearchDirectories,
} from '../platform/runtime';

// These are investigation hints from a single literal invocation. No program
// semantics, sensitive-data verdict, or permission is inferred from its spelling.
export function reviewFileCandidates(argv: readonly string[]) {
  if (!argv[0]) return;
  const program = basename(argv[0])
    .toLowerCase()
    .replace(/\.exe$/, '');
  const paths = new Set<string>();
  const upload = argv[1] === 'upload';
  const remove = ['rm', 'unlink', 'remove-item'].includes(program);
  const curl = program === 'curl';
  if (!upload && !remove && !curl) return;
  let truncated = false;
  for (let index = upload ? 2 : 1; index < argv.length; index++) {
    const word = argv[index]!;
    let path: string | undefined;
    if (curl) {
      if (word === '-T' || word === '--upload-file') path = argv[++index];
      else if (word.startsWith('--upload-file=')) path = word.slice('--upload-file='.length);
    } else if (upload && word.startsWith('--file=')) path = word.slice('--file='.length);
    else if (!word.startsWith('-')) path = word;
    else if (
      word !== '--' &&
      !(upload && word === '--file') &&
      !(
        remove &&
        /^(?:-[firv]+|--(?:force|recursive)|-(?:literalpath|path|force|recurse))$/i.test(word)
      )
    ) {
      // Unknown option arity. Do not probe its value as a local filename.
      truncated = true;
      break;
    }
    if (!path || path === '-') continue;
    if (paths.size >= (upload ? 192 : 4) || path.length > 4096) {
      truncated = true;
      break;
    }
    paths.add(path);
  }
  if (paths.size || truncated) return { paths: [...paths], truncated };
  return undefined;
}

/** Only one literal CLI invocation, with every word corroborated by the host parser. */
export function literalPrefixArgv(command: string, parsed: readonly string[] | undefined) {
  if (
    !parsed ||
    parsed.length < 2 ||
    parsed.length > 256 ||
    command.length > 8192 ||
    /[\r\n]/u.test(command)
  )
    return;
  const [program, action] = parsed;
  if (
    !program ||
    !action ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,47}(?:\.exe)?$/iu.test(program) ||
    !/^[a-z][a-z0-9-]{0,31}$/u.test(action)
  )
    return;
  if (
    /^(?:sh|bash|dash|zsh|csh|ksh|fish|cmd|powershell|pwsh|wsl|env|sudo|doas|xargs|exec|eval|command|start|call|source|invoke-expression|iex|python[0-9]*|py|node|ruby|perl|php|bun|deno|npx|tsx|uvx|java|ssh|make|just)$/iu.test(
      program.replace(/\.exe$/iu, ''),
    ) ||
    /^(?:run|exec|eval|shell|invoke|execute|call|start|script|x|repl)$/iu.test(action)
  )
    return;
  // Only accept whole quoted arguments that match the parser's actual tokens.
  let rest = command.trim();
  for (const [index, word] of parsed.entries()) {
    if (!/^[\p{L}\p{N}_+.,:@=/\\ -]+$/u.test(word)) return;
    const quote = index >= 2 && (rest[0] === '"' || rest[0] === "'") ? rest[0] : '';
    if (!quote && word.includes(' ')) return;
    const spelling = quote + word + quote;
    if (!rest.startsWith(spelling)) return;
    rest = rest.slice(spelling.length);
    if (rest && !/^[ \t]/u.test(rest)) return;
    rest = rest.trimStart();
  }
  return rest ? undefined : [...parsed];
}

/** Invalidate a rule when a local PATH candidate is replaced. This cannot
 * establish the identity of aliases or commands supplied by a startup script. */
export async function prefixProgramIdentity(
  name: string,
  cwd: string,
  env: Readonly<Record<string, string>>,
  signal: AbortSignal,
  powerShell = false,
) {
  const windows = process.platform === 'win32';
  const dirs = windows
    ? windowsSearchDirectories(windowsEnvironmentPath(env) ?? '')
    : (env.PATH?.split(delimiter) ?? []);
  let extensions = [''];
  if (windows && powerShell) {
    const pathExt = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1];
    // PowerShell resolves script files before the native extension list.
    const suffixes = new Set(['.ps1', ...windowsExecutableExtensions(pathExt)]);
    if (!suffixes.has(extname(name).toLowerCase())) extensions = [...suffixes];
  } else if (windows && !name.toLowerCase().endsWith('.exe')) {
    // Git Bash prefers a shell shim to a neighbouring Win32 executable.
    extensions.push('.exe');
  }
  for (const dir of new Set(dirs)) {
    if (/^[\\/]{2}/u.test(dir)) continue;
    for (const extension of extensions) {
      signal.throwIfAborted();
      try {
        const file = await realpath(resolve(cwd, dir, name + extension));
        if (!windows) await access(file, constants.X_OK);
        const info = await stat(file, { bigint: true });
        signal.throwIfAborted();
        if (info.isFile())
          return [
            file,
            String(info.dev),
            String(info.ino),
            String(info.size),
            String(info.mtimeNs),
            String(info.ctimeNs),
          ];
      } catch {
        signal.throwIfAborted();
      }
    }
  }
  return null;
}
