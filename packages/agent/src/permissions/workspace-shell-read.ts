import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { inspectWorktreeSource } from '../tools/git-worktree/execution-root';
import { gitQuery } from './git-read';
import type { createShellCommandPolicy, LiteralRead } from './shell-command-policy';
import {
  quote,
  readOnlyRipgrepPaths,
  readOnlySearchLeaf,
  textOptions,
  windowsBashRead,
} from './shell-search';

interface ReadContext {
  root: string;
  cwd: string;
  shell: string;
  git?: string;
  rgPath?: string;
  common?: string;
  protectedPaths: readonly string[];
}

function within(root: string, path: string) {
  const delta = relative(root, path);
  return !isAbsolute(delta) && delta !== '..' && !delta.startsWith('..' + sep);
}

const sensitive =
  /(?:^|[\\/])(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|ed25519|ecdsa)|[^/\\]+\.(?:pem|key|p12|pfx)|\.git[\\/](?:config|credentials))(?:[\\/]|$)/i;

// Unmatched or inaccessible operands keep ordinary Shell semantics through review.
function local(ctx: ReadContext, arg: string, fileOnly = false, allowMissing = false): boolean {
  if (!arg || arg.includes('\0') || arg.split(/[\\/]/).includes('..') || sensitive.test(arg))
    return false;
  const path = resolve(ctx.cwd, arg);
  if (!within(ctx.root, path)) return false;
  // Only an absent final component under a verified directory is safe to
  // probe. A dangling symlink exists to lstat and fails realpath below.
  if (allowMissing && !lstatSync(path, { throwIfNoEntry: false })) {
    const parent = dirname(path);
    const target = join(realpathSync.native(parent), basename(path));
    return (
      local(ctx, parent) &&
      lstatSync(parent).isDirectory() &&
      !sensitive.test(relative(ctx.root, target)) &&
      !ctx.protectedPaths.some((root) => within(root, target))
    );
  }
  const physical = realpathSync.native(path);
  const stat = lstatSync(physical);
  return (
    (stat.isFile() || (!fileOnly && stat.isDirectory())) &&
    within(ctx.root, physical) &&
    !sensitive.test(relative(ctx.root, physical)) &&
    !ctx.protectedPaths.some((root) => within(root, physical))
  );
}

function gitRead(ctx: ReadContext, args: string[]) {
  if (!ctx.git) return;
  const query = gitQuery(args, false);
  if (!query) return;
  const verb = args[0] === '--no-pager' ? args[1] : args[0];
  const anchor = inspectWorktreeSource(ctx.cwd, ctx.root);
  if (
    anchor.kind === 'bare' ||
    (!within(ctx.root, anchor.commonDir) && anchor.commonDir !== ctx.common)
  )
    return;
  for (const arg of args) {
    if (
      sensitive.test(arg.replaceAll(':', '/')) ||
      arg.split(/[\\/]/).includes('..') ||
      arg.startsWith('/') ||
      arg.includes(':/') ||
      arg.startsWith(':(')
    )
      return;
  }
  // Windows already confines Git to the read token and two processes.
  if (process.platform === 'win32')
    return windowsBashRead({ argv: ['git', ...args] }, ctx.shell, ctx.git)?.command;
  // Git can launch configured filters even during status. Defer configurations
  // that require includes, remote objects, or custom conversion to normal review.
  for (const config of new Set([
    join(anchor.commonDir, 'config'),
    join(anchor.gitDir, 'config.worktree'),
  ])) {
    const stat = lstatSync(config, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.size > 262144) return;
    const text = readFileSync(config, 'utf8');
    if (
      /\[\s*(?:include|filter|submodule|extensions\s*\.|diff\s+[".]|core\s*\.)|promisor|partialclone|attributesfile|worktree\s*=|\\\r?\n/i.test(
        text,
      )
    )
      return;
  }
  // A submodule query can start another Git process with different configuration.
  if (
    (verb === 'status' || verb === 'diff') &&
    lstatSync(join(anchor.root, '.gitmodules'), { throwIfNoEntry: false })
  )
    return;
  return [
    '/usr/bin/env',
    '-i',
    'PATH=/usr/bin:/bin',
    'GIT_CONFIG_NOSYSTEM=1',
    'GIT_CONFIG_GLOBAL=/dev/null',
    'GIT_ALLOW_PROTOCOL=',
    'GIT_TERMINAL_PROMPT=0',
    'GIT_NO_LAZY_FETCH=1',
    'GIT_CEILING_DIRECTORIES=' + dirname(ctx.root),
    ctx.git,
    ...query,
  ]
    .map(quote)
    .join(' ');
}

function findOperands(args: string[]) {
  let i = 0;
  while (i < args.length && !args[i]!.startsWith('-')) i++;
  const paths = args.slice(0, i);
  while (i < args.length) {
    const op = args[i++]!;
    if (['-print', '-print0', '-empty', '-a', '-o'].includes(op)) continue;
    if (
      !['-name', '-iname', '-path', '-type', '-maxdepth', '-mindepth'].includes(op) ||
      args[i++] === undefined
    )
      return;
  }
  return paths;
}

function operands(name: string, args: string[]): string[] | undefined {
  if (name === 'pwd' || name === 'date') return [];
  if (name === 'rg') {
    if (
      args.some(
        (x) =>
          ['--follow', '--hidden', '--unrestricted'].includes(x) ||
          /^-[^-]*u/.test(x) ||
          sensitive.test(x) ||
          /^-[^-]*L/.test(x) ||
          x === '--ignore-file' ||
          x.startsWith('--ignore-file='),
      )
    )
      return;
    return readOnlyRipgrepPaths(args);
  }
  if (name === 'find') return findOperands(args);
  if (name === 'sed') {
    if (args[0] !== '-n' || !/^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(args[1] ?? '')) return;
    const files = args.slice(2);
    return files.every((a) => !a.startsWith('-')) ? files : undefined;
  }
  const paths: string[] = [];
  let end = false,
    explicitPattern = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    // BSD and GNU tools can interpret options after an operand differently.
    if (!end && paths.length > 0 && a.startsWith('-') && a !== '-') return;
    if (!end && a === '--') {
      end = true;
      continue;
    }
    if (!end && a.startsWith('-') && a !== '-') {
      if ((name === 'tail' || name === 'head') && /^-(?:[nc])?\d+$/.test(a)) continue;
      if (
        ((name === 'head' || name === 'tail') && ['-c', '-n', '--bytes', '--lines'].includes(a)) ||
        (name === 'tree' && a === '-L')
      ) {
        if (!/^\d+$/.test(args[++i] ?? '')) return;
        continue;
      }
      if (name === 'grep' && a === '-e') {
        if (args[++i] === undefined) return;
        explicitPattern = true;
        continue;
      }
      if (name === 'grep' && ['-f', '-R'].includes(a)) return;
      if (name === 'cut' && ['-d', '-f', '-c', '-b'].includes(a)) {
        if (args[++i] === undefined) return;
        continue;
      }
      if (
        (name === 'ls' && /^-[alhAtrSd1Fi]+$/.test(a)) ||
        (name === 'grep' && /^-[nivFEwxlLrcqHh]+$/.test(a)) ||
        (name === 'wc' && /^-[lwmc]+$/.test(a)) ||
        (name === 'tree' && /^-[adf]+$/.test(a)) ||
        (name === 'sort' && /^-[rnuf]+$/.test(a)) ||
        (name === 'uniq' && /^-[cdu]+$/.test(a)) ||
        (name === 'diff' && /^-[uqi]+$/.test(a)) ||
        (name === 'file' && /^-[bi]+$/.test(a)) ||
        (name === 'cut' && /^-[fcb][\d,-]+$/.test(a)) ||
        (Object.hasOwn(textOptions, name) && textOptions[name]!.has(a))
      )
        continue;
      return;
    }
    paths.push(a);
  }
  // With -e every positional argument is a filename.
  if (name === 'grep' && !explicitPattern) return paths.slice(1);
  if (name === 'uniq' && paths.length > 1) return;
  return paths;
}

const programs = new Set([
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'stat',
  'file',
  'tree',
  'find',
  'sed',
  'sort',
  'uniq',
  'cut',
  'diff',
]);
// Info-ZIP interprets archive wildcards itself, even when the Shell quoted
// the argument. Keep only a literal archive in listing mode. Hashing accepts
// no stdin, checksum manifests or algorithm beyond SHA-256.
function archiveOrChecksumRead(ctx: ReadContext, name: string, args: string[]) {
  if (process.platform === 'win32' && !/(?:^|[\\/])bash\.exe$/iu.test(ctx.shell)) return;
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) return;
  let paths: string[];
  if (name === 'shasum') {
    if (args[0] !== '-a' || args[1] !== '256') return;
    paths = args.slice(args[2] === '--' ? 3 : 2);
  } else {
    if (
      args.length !== 2 ||
      args[0] !== '-l' ||
      !/\.zip$/i.test(args[1]!) ||
      /[*?[\]]/.test(args[1]!)
    )
      return;
    paths = [args[1]!];
  }
  if (
    paths.length === 0 ||
    paths.some((path) => {
      if (
        path.startsWith('-') ||
        /[\p{Cc}\p{Cf}]/u.test(path) ||
        path.split(/[\\/]/u).includes('.git') ||
        !local(ctx, path, true)
      )
        return true;
      const candidate = resolve(ctx.cwd, path);
      const canonical = realpathSync.native(candidate);
      const same =
        process.platform === 'win32'
          ? canonical.toLowerCase() === candidate.toLowerCase()
          : canonical === candidate;
      return !same || lstatSync(candidate).nlink !== 1;
    })
  )
    return;
  if (process.platform === 'win32') {
    const runtimeBin = dirname(ctx.shell);
    const pin = (executable: string) => {
      const file = join(runtimeBin, executable);
      if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
      const canonical = realpathSync.native(file);
      return canonical.toLowerCase() === file.toLowerCase()
        ? canonical.replaceAll('\\', '/')
        : undefined;
    };
    if (name === 'shasum') {
      // Git Bash stages coreutils binaries, not necessarily the Perl shasum script.
      const binary = pin('sha256sum.exe');
      return binary ? [binary, '-b', '--', ...paths].map(quote).join(' ') : undefined;
    }
    const binary = pin('unzip.exe');
    const env = pin('env.exe');
    return binary && env
      ? [env, '-u', 'UNZIP', '-u', 'UNZIPOPT', '-u', 'ZIPINFO', '-u', 'ZIPINFOOPT', binary, ...args]
          .map(quote)
          .join(' ')
      : undefined;
  }
  const command = systemCommand(name, args);
  // Ignore inherited Perl and Info-ZIP configuration, including UNZIPOPT.
  return command ? `/usr/bin/env -i PATH=/usr/bin:/bin ${command}` : undefined;
}

function leaf(ctx: ReadContext, argv: readonly string[]) {
  const [raw, ...args] = argv;
  const name = process.platform === 'win32' ? raw?.replace(/^(git|rg)\.exe$/, '$1') : raw;
  if (!name) return;
  if (name === 'git') return gitRead(ctx, args);
  if (name === 'shasum' || name === 'unzip') return archiveOrChecksumRead(ctx, name, args);
  if (process.platform !== 'win32' && ['echo', 'printf', 'test'].includes(name)) {
    if (name === 'test') {
      if (
        args.length !== 2 ||
        !['-e', '-f', '-d'].includes(args[0]!) ||
        !local(ctx, args[1]!, false, true)
      )
        return;
    } else if (name === 'echo') {
      // Builtin and external echo differ on options and escape expansion.
      if (args[0]?.startsWith('-') || args.some((a) => a.includes('\\'))) return;
    } else {
      const [format, ...values] = args;
      if (
        !format ||
        format.startsWith('-') ||
        /[%\\]/u.test(format.replace(/%%|%s|\\[nt]/gu, '')) ||
        (format.match(/%%|%s/gu)?.filter((v) => v === '%s').length ?? 0) !== values.length
      )
        return;
    }
    return systemCommand(name, args);
  }
  if (!programs.has(name) && !['pwd', 'ls', 'date', 'rg'].includes(name)) return;
  const paths = operands(name, args);
  // diff can derive another filename from a directory and the other operand.
  if (!paths?.every((path) => path === '-' || local(ctx, path, name === 'diff'))) return;
  if (process.platform === 'win32')
    return windowsBashRead({ argv }, ctx.shell, ctx.git, ctx.rgPath)?.command;
  if (!programs.has(name))
    return readOnlySearchLeaf(argv, ctx.shell, false, ctx.rgPath ? () => ctx.rgPath! : undefined);
  return systemCommand(name, args);
}

function systemCommand(name: string, args: string[]) {
  const exe = realpathSync.native(
    (lstatSync('/usr/bin/' + name, { throwIfNoEntry: false }) ? '/usr/bin/' : '/bin/') + name,
  );
  if (!['/usr/bin', '/bin'].includes(dirname(exe))) return;
  return [exe, ...args].map(quote).join(' ');
}

// Only emit a complete expression. Quotes bind every verified literal to one
// argument and absolute executables keep project PATH entries out of the proof.
export function workspaceShellRead(ctx: ReadContext, expression?: LiteralRead): string | undefined {
  function render(node: LiteralRead): string | undefined {
    if ('argv' in node) return leaf(ctx, node.argv);
    const left = render(node.left);
    if (!left) return;
    const right = render(node.right);
    return right ? left + ' ' + node.operator + ' ' + right : undefined;
  }
  try {
    if (!expression || !local(ctx, '.')) return;
    return render(expression);
  } catch {
    // Not provable. Use the original request and ordinary approval policy.
    return;
  }
}

export function readUsesRipgrep(node: LiteralRead): boolean {
  if ('argv' in node) return /^(?:.*[\\/])?rg(?:\.exe)?$/i.test(node.argv[0] ?? '');
  return readUsesRipgrep(node.left) || readUsesRipgrep(node.right);
}

function containsGit(node: LiteralRead): boolean {
  if ('argv' in node) return node.argv[0] === 'git' || node.argv[0] === 'git.exe';
  return containsGit(node.left) || containsGit(node.right);
}

type GitAsset = { path: string; digest: string };
export type ReadLaunch = {
  pair?: { status: string; search: string; operator: ';' | '&&' };
  continuation?: boolean;
  command: string;
  pinRipgrep?: 'command' | 'script';
  usesRipgrep?: boolean;
  git?: GitAsset & { argv?: readonly string[] };
};
type Classification = Awaited<
  ReturnType<Awaited<ReturnType<typeof createShellCommandPolicy>>['classify']>
>;

export function defaultShellScope(scope: unknown) {
  return (
    !!scope &&
    typeof scope === 'object' &&
    'filesystem' in scope &&
    scope.filesystem === 'workspace_write' &&
    'network' in scope &&
    scope.network === 'none'
  );
}

/** The proof, permission digest and launch all consume this same plan. */
export function createReadPlanner(base: Omit<ReadContext, 'cwd'>, windowsGit?: GitAsset) {
  return (
    source: string,
    classified: Classification,
    path: string,
    scope: unknown,
    shell = base.shell,
    git = windowsGit,
  ): ReadLaunch | undefined => {
    if (classified.hardDenied || !defaultShellScope(scope)) return;
    const ctx = { ...base, cwd: path, shell, git: git?.path ?? base.git };
    const ps = classified.powerShell;
    if (ps) {
      if (!ps.readOnly) return;
      if (ps.gitQuery) {
        if (!git || !ps.literalArgv || !workspaceShellRead(ctx, { argv: ps.literalArgv })) return;
        return { command: source, usesRipgrep: false, git: { ...git, argv: ps.gitQuery } };
      }
      return {
        command: source,
        usesRipgrep: !!(ps.usesRipgrep || ps.pinRipgrep),
        ...(ps.pinRipgrep ? { pinRipgrep: ps.pinRipgrep } : {}),
      };
    }

    if (classified.discardedSearch) {
      const search = workspaceShellRead(ctx, { argv: classified.discardedSearch });
      return search ? { command: search + ' >/dev/null', usesRipgrep: true } : undefined;
    }
    const expression = classified.readExpression;
    if (!expression) return;
    const usesGit = git && containsGit(expression);
    // MSYS needs a fork child as well as Bash and native Git when Bash must
    // resume a list. Only a standalone query fits the two-process read Job.
    if (usesGit && !('argv' in expression)) {
      const { left, right, operator } = expression;
      if (
        process.platform !== 'win32' ||
        !git ||
        !ctx.rgPath ||
        (operator !== ';' && operator !== '&&') ||
        !('argv' in left) ||
        !('argv' in right) ||
        !/^(git|git\.exe)$/.test(left.argv[0] ?? '') ||
        left.argv[1] !== 'status' ||
        !/^(rg|rg\.exe)$/.test(right.argv[0] ?? '')
      )
        return;
      const status = workspaceShellRead(ctx, left),
        search = workspaceShellRead(ctx, right);
      if (!status || !search) return;
      return {
        command: status + ' ' + operator + ' ' + search,
        git,
        usesRipgrep: true,
        pair: { status, search, operator },
      };
    }
    const command = workspaceShellRead(ctx, expression);
    if (!command) return;
    return {
      command,
      ...(process.platform === 'win32' ? { usesRipgrep: readUsesRipgrep(expression) } : {}),
      ...(usesGit && git ? { git } : {}),
    };
  };
}
