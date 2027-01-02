import { lstatSync, opendirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runtimeEnvironment } from '../platform/runtime';
import { inspectWorktreeSource } from '../tools/git-worktree/execution-root';
import { canonicalDirectory, readOrdinaryFile, utf8 } from '../tools/git-worktree/paths';
import { limits } from '../tools/git-worktree/protocol';
import { readReviewPath as sensitive } from './file-path-hazards';
import { gitQuery, gitVerbOffset } from './git-read';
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
  runtime?: string;
  common?: string;
  onLinkedGitRead?: () => void;
  onWorktreeList?: (common: string) => void;
}

function within(root: string, path: string) {
  const delta = relative(root, path);
  return !isAbsolute(delta) && delta !== '..' && !delta.startsWith('..' + sep);
}

export { sensitive };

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
      !sensitive.test(relative(ctx.root, target))
    );
  }
  const physical = realpathSync.native(path);
  const stat = lstatSync(physical);
  return (
    ((stat.isFile() && stat.nlink === 1) || (!fileOnly && stat.isDirectory())) &&
    within(ctx.root, physical) &&
    !sensitive.test(relative(ctx.root, physical))
  );
}

export function simpleGitConfig(anchor: ReturnType<typeof inspectWorktreeSource>) {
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
  return true;
}

// Git checks the existence of each checkout marker while reporting pruning
// eligibility. Bind metadata for verified backlinks only, never a sibling tree.
function checkoutMarkers(common: string) {
  const registrations = join(common, 'worktrees');
  if (!lstatSync(registrations, { throwIfNoEntry: false })?.isDirectory()) return [];
  const dir = opendirSync(registrations);
  const markers: string[] = [];
  try {
    for (let count = 0; ; count++) {
      const entry = dir.readSync();
      if (!entry) break;
      if (count >= limits.listItems) throw Error('worktree_inventory_limit');
      if (!entry.isDirectory()) continue;
      const admin = join(registrations, entry.name);
      try {
        if (canonicalDirectory(admin) !== admin) continue;
        const raw = utf8(readOrdinaryFile(join(admin, 'gitdir'), limits.pathBytes + 1)).replace(
          /\r?\n$/u,
          '',
        );
        const file = resolve(admin, raw);
        if (basename(file) !== '.git' || /[\p{Cc}\p{Cf}]/u.test(file)) continue;
        const anchor = inspectWorktreeSource(dirname(file));
        if (anchor.kind === 'linked' && anchor.gitDir === admin && anchor.commonDir === common)
          markers.push(file);
      } catch {
        // Missing and invalid links must remain visible to Git as such.
      }
    }
  } finally {
    dir.closeSync();
  }
  return markers.sort();
}

function gitRead(ctx: ReadContext, args: string[]) {
  if (!ctx.git) return;
  const query = gitQuery(args, false);
  if (!query) return;
  const verb = args[gitVerbOffset(args)];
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
  // A status/log probe at a non-repository root must not discover a parent
  // checkout. Pin the exact absent .git and let Git report the real error.
  const missing =
    process.platform === 'darwin' &&
    ctx.root === ctx.cwd &&
    (verb === 'status' || verb === 'log') &&
    !lstatSync(join(ctx.root, '.git'), { throwIfNoEntry: false }) &&
    !lstatSync(join(ctx.root, 'HEAD'), { throwIfNoEntry: false });
  if (!missing) {
    const anchor = inspectWorktreeSource(ctx.cwd, ctx.root);
    if (
      anchor.kind === 'bare' ||
      (!within(ctx.root, anchor.commonDir) && anchor.commonDir !== ctx.common)
    )
      return;
    // Windows already confines Git to the read token and two processes.
    if (process.platform === 'win32')
      return windowsBashRead({ argv: ['git', ...args] }, ctx.shell, ctx.git)?.command;
    if (!simpleGitConfig(anchor)) return;
    // A submodule query can start another Git process with different configuration.
    if (
      (verb === 'status' || verb === 'diff') &&
      lstatSync(join(anchor.root, '.gitmodules'), { throwIfNoEntry: false })
    )
      return;
    if (anchor.kind === 'linked' && anchor.commonDir === ctx.common) ctx.onLinkedGitRead?.();
    if (verb === 'worktree') ctx.onWorktreeList?.(anchor.commonDir);
  }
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
    ...(missing ? ['--git-dir=.git'] : []),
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
    if (['-print', '-print0', '-empty', '-a', '-o', '(', ')'].includes(op)) continue;
    if (
      !['-name', '-iname', '-path', '-type', '-maxdepth', '-mindepth'].includes(op) ||
      args[i++] === undefined
    )
      return;
  }
  return paths;
}

// Only recognize literal output and a bounded line-counting pattern. A file
// argument cannot be an option or an awk variable assignment.
function readOnlyAwk(program: string) {
  if (
    /^(?:(?:NR *(?:==|>=|<=|>|<) *[0-9]+(?: *&& *NR *(?:<=|<) *[0-9]+)? *)?\{ *print(?: +(?:\$[0-9]+|NR))? *\}|END *\{ *print +NR *\})$/.test(
      program,
    )
  )
    return true;
  return /^BEGIN\s*\{\s*([a-z]+)\s*=\s*0\s*\}\s*!?\/[^/\\\n]+\/\s*\{\s*printf\s+"[^%"\\]*%d[^%"\\]*%s\\n",\s*NR,\s*\$0;\s*\1\+\+\s*\}\s*END\s*\{\s*printf\s+"[^%"\\]*%d[^%"\\]*%d\\n",\s*\1,\s*NR\s*\}$/.test(
    program,
  );
}

function operands(name: string, args: string[]): string[] | undefined {
  if (name === 'pwd' || name === 'date') return [];
  if (name === 'rg') {
    if (
      args.some(
        (x) =>
          x === '--follow' ||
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
  if (name === 'awk') {
    const [program, ...files] = args;
    if (!program || !readOnlyAwk(program)) return;
    return files.length && files.every((file) => !file.startsWith('-') && !file.includes('='))
      ? files
      : undefined;
  }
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
      if (name === 'grep' && (a === '-f' || /^-[^-]*[rR]/u.test(a))) return;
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
  'awk',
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
  if (!['darwin', 'win32'].includes(process.platform)) return;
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
      if (path.startsWith('-') || /[\p{Cc}\p{Cf}]/u.test(path) || !local(ctx, path, true))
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

// Compile data selection, never the supplied JavaScript. Read at execution
// time through a no-follow descriptor. Do not load project modules or startup files.
const selectFields = `
const fs = require('node:fs');
const [file,columns,indent,device,inode]=process.argv.slice(-5);
const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
const stat=fs.fstatSync(fd,{bigint:true});
if(!stat.isFile()||stat.nlink!==1n||stat.size>8388608n||String(stat.dev)!==device||String(stat.ino)!==inode)throw Error('json_input_changed');
const buffer=Buffer.alloc(Number(stat.size)+1);
let count=0;
while(count<buffer.length){
 const n=fs.readSync(fd,buffer,count,buffer.length-count,null);
 if(!n)break;
 count+=n;
}
if(count!==Number(stat.size))throw Error('json_input_changed');
const data=JSON.parse(buffer.toString('utf8',0,count).replace(/^\\uFEFF/,''));
const result=columns?Object.fromEntries(JSON.parse(columns).map(([key,field])=>[key,data[field]])):data;
console.log(JSON.stringify(result,null,Number(indent)));`;

export type JsonSelection = {
  path: string;
  file: string;
  fields: string[][];
  indent: string;
  device: string;
  inode: string;
};
function jsonSelection(ctx: ReadContext, args: readonly string[]): JsonSelection | undefined {
  if (args.length !== 2 || args[0] !== '-e') return;
  const code = args[1]!.trim();
  if (code.length > 4096) return;
  const query =
    /^(?:const|let|var)\s+([a-zA-Z_]\w*)\s*=\s*require\(\s*(['"])(\.\/[\w./-]+\.json)\2\s*\)\s*;\s*console\.log\(\s*JSON\.stringify\(\s*(\{[^{}]+\}|\w+)\s*(?:,\s*null\s*,\s*(\d))?\s*\)\s*\)\s*;?$/u.exec(
      code,
    );
  if (!query) return;
  const [, id, , path, selection, indent] = query;
  if (
    !path ||
    !selection ||
    !local(ctx, path, true) ||
    path
      .split('/')
      .slice(1)
      .some((p) => !p || p.startsWith('.'))
  )
    return;
  const file = resolve(ctx.cwd, path);
  if (realpathSync.native(file) !== file) return;
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 8388608n) return;
  const fields: string[][] = [];
  if (selection !== id) {
    if (!selection.startsWith('{')) return;
    for (const pair of selection.slice(1, -1).split(',')) {
      const match = /^\s*(\w+)\s*:\s*(\w+)\.(\w+)\s*$/u.exec(pair);
      if (!match || match[2] !== id || match[1] === '__proto__') return;
      if (fields.some(([, field]) => field === match[3])) return;
      fields.push([match[1]!, match[3]!]);
    }
  }
  return {
    path,
    file,
    fields,
    indent: indent ?? '0',
    device: String(stat.dev),
    inode: String(stat.ino),
  };
}
function jsonQuery(ctx: ReadContext, args: string[]) {
  if (process.platform !== 'darwin' || !ctx.runtime) return;
  const selected = jsonSelection(ctx, args);
  if (!selected) return;
  const { path, fields, indent, device, inode } = selected;
  const file = resolve(ctx.cwd, path);
  const node = runtimeEnvironment(ctx.runtime, {}).ELECTRON_RUN_AS_NODE;
  return [
    '/usr/bin/env',
    '-i',
    'PATH=/usr/bin:/bin',
    ...(node ? ['ELECTRON_RUN_AS_NODE=1'] : []),
    '/bin/sh',
    '-c',
    'cd / && exec "$@"',
    'kite-json',
    ctx.runtime,
    '-e',
    selectFields,
    file,
    fields.length ? JSON.stringify(fields) : '',
    indent,
    device,
    inode,
  ]
    .map(quote)
    .join(' ');
}

// No option parsing or evaluation. Keep the same small literal grammar for
// admission and execution, including exact placeholder arity.
export function literalOutput(name: string, args: readonly string[]) {
  if (name === 'echo') {
    if (args[0]?.startsWith('-') || args.some((a) => a.includes('\\'))) return;
    return args.join(' ') + '\n';
  }
  const [format, ...values] = args;
  if (
    name !== 'printf' ||
    !format ||
    format.startsWith('-') ||
    /[%\\]/u.test(format.replace(/%%|%s|\\[nt]/gu, ''))
  )
    return;
  let pos = 0;
  const text = format.replace(/%%|%s|\\[nt]/gu, (token) => {
    if (token === '%s') return values[pos++] ?? '';
    if (token === '%%') return '%';
    return token === '\\n' ? '\n' : '\t';
  });
  return pos === values.length ? text : undefined;
}

// Negative filter for a write *request*, never evidence of read authority.
// The read planner must still verify every operand and the checkout identity.
export function inspectionInvocation([name, ...args]: readonly string[]) {
  if (!name) return false;
  if (name === 'git') return !!gitQuery(args, false);
  if (name === 'echo' || name === 'printf') return literalOutput(name, args) !== undefined;
  return (
    (programs.has(name) || ['pwd', 'ls', 'date', 'rg'].includes(name)) &&
    operands(name, args) !== undefined
  );
}

function leaf(ctx: ReadContext, argv: readonly string[]) {
  const [raw, ...args] = argv;
  const name = process.platform === 'win32' ? raw?.replace(/^(git|rg)\.exe$/, '$1') : raw;
  if (!name) return;
  if (name === 'git') return gitRead(ctx, args);
  if (name === 'node') return jsonQuery(ctx, args);
  if (name === 'shasum' || name === 'unzip') return archiveOrChecksumRead(ctx, name, args);
  if (['echo', 'printf', 'test'].includes(name)) {
    if (name === 'test') {
      if (
        args.length !== 2 ||
        !['-e', '-f', '-d'].includes(args[0]!) ||
        !local(ctx, args[1]!, false, true)
      )
        return;
    } else if (literalOutput(name, args) === undefined) return;
    if (process.platform === 'win32') {
      if (
        name === 'test' ||
        args.some((a) => a.includes('"') || Array.from(a).some((c) => c.charCodeAt(0) < 32))
      )
        return;
      return ['builtin', name, ...args.map(quote)].join(' ');
    }
    return systemCommand(name, args);
  }
  if (!programs.has(name) && !['pwd', 'ls', 'date', 'rg'].includes(name)) return;
  const paths = operands(name, args);
  // diff can derive another filename from a directory and the other operand.
  if (!paths?.every((path) => path === '-' || local(ctx, path, name === 'diff'))) return;
  if (process.platform === 'win32' && name === 'sed') {
    if (
      !paths.length ||
      args.some((a) => a.includes('"') || Array.from(a).some((c) => c.charCodeAt(0) < 32))
    )
      return;
    return [join(dirname(ctx.shell), 'sed.exe').replaceAll('\\', '/'), ...args]
      .map(quote)
      .join(' ');
  }
  if (process.platform === 'win32')
    return windowsBashRead({ argv }, ctx.shell, ctx.git, ctx.rgPath)?.command;
  if (!programs.has(name))
    return readOnlySearchLeaf(argv, ctx.shell, false, ctx.rgPath ? () => ctx.rgPath! : undefined);
  return systemCommand(name, args);
}

/** Before checkout there is no filesystem entry to resolve. The caller must
 * additionally prove its mode in the pinned tree and check the live path. */
export function checkoutFileRead(name: string, args: string[], target: string) {
  if (!['cat', 'head', 'tail', 'wc', 'sed'].includes(name)) return;
  const paths = operands(name, args);
  const file = paths?.[0];
  if (paths?.length !== 1 || !file || file !== args.at(-1) || !file.startsWith(target + '/'))
    return;
  const relative = file.slice(target.length + 1);
  if (
    sensitive.test(relative) ||
    /[\p{Cc}\p{Cf}\\]/u.test(relative) ||
    relative.split('/').some((part) => !part || ['.', '..', '.git'].includes(part.toLowerCase()))
  )
    return;
  const command = systemCommand(name, args);
  return command ? { kind: 'file' as const, relative, command } : undefined;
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

export type WindowsReadStep = {
  command: string;
  operator: ';' | '&&';
  git: boolean;
  gitArgv?: readonly string[];
  usesRipgrep: boolean;
  selection?: JsonSelection;
};

// Keep pipelines inside one Runner. Lists involving Git need separate invocations
// because MSYS cannot fork another native tool within the read Job's process cap.
export function windowsReadSteps(
  expression: LiteralRead,
  compile: (argv: readonly string[]) => Pick<WindowsReadStep, 'command' | 'selection'> | undefined,
) {
  const steps: WindowsReadStep[] = [];
  function visit(node: LiteralRead, operator: ';' | '&&'): boolean {
    if ('argv' in node) {
      const compiled = compile(node.argv);
      if (!compiled || steps.length >= 16) return false;
      steps.push({
        ...compiled,
        operator,
        git: containsGit(node),
        usesRipgrep: readUsesRipgrep(node),
      });
      return true;
    }
    return (
      (node.operator === ';' || node.operator === '&&') &&
      visit(node.left, operator) &&
      visit(node.right, node.operator)
    );
  }
  return visit(expression, ';') ? steps : undefined;
}
function hasNode(node: LiteralRead): boolean {
  return 'argv' in node ? node.argv[0] === 'node' : hasNode(node.left) || hasNode(node.right);
}
type GitAsset = { path: string; digest: string };
export type ReadLaunch = {
  /** A verified Git query in a registered linked checkout needs its common directory. */
  linkedGitRead?: true;
  checkoutMarkers?: string[];
  /** Only the host-built, argument-only Git or rg query can use this worker. */
  queryWorker?: string;
  steps?: WindowsReadStep[];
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

/** Compile a host-owned read step after the workspace and literal argv checks. */
export function windowsQuery(
  argv: readonly string[],
  git: string | undefined,
  rg: string | undefined,
  discard = false,
) {
  const [program, ...args] = argv;
  if (!discard && (program === 'printf' || program === 'echo')) {
    const output = literalOutput(program, args);
    if (output === undefined || /[\u2018-\u201f\0]/u.test(output)) return;
    // The read-only worker already sets Console.OutputEncoding to UTF-8.
    // Quote a single data argument. No user script is sent to PowerShell.
    return { command: "[Console]::Write('" + output.replaceAll("'", "''") + "')" };
  }
  const search = program === 'rg' || program === 'rg.exe';
  const query =
    search && rg && readOnlyRipgrepPaths(args)
      ? [rg, '--no-config', ...args]
      : (program === 'git' || program === 'git.exe') && git && !discard
        ? gitQuery(args)
        : undefined;
  if (!query) return;
  if (!search) query.unshift(git!);
  // The worker receives a fixed image and literal argv only. Avoid ambiguous
  // Windows quoting, PowerShell's additional string delimiters and empty argv.
  if (query.some((a) => !a || /["\u2018-\u201f\r\n\0]/u.test(a))) return;
  const literals = query.map((a) => "'" + a.replaceAll("'", "''") + "'").join(' ');
  return { command: '& ' + literals + (discard ? ' > $null' : '') + '\nexit $LASTEXITCODE' };
}

/** The proof, permission digest and launch all consume this same plan. */
export function createReadPlanner(
  base: Omit<ReadContext, 'cwd'>,
  windowsGit?: GitAsset,
  queryWorker?: string,
) {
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
      if (ps.gitSteps) {
        if (
          !git ||
          ps.gitSteps.some((step) => step.argv && !workspaceShellRead(ctx, { argv: step.argv }))
        )
          return;
        return {
          command: source,
          git,
          usesRipgrep: false,
          steps: ps.gitSteps.map((step) => ({
            command: step.command,
            operator: ';' as const,
            git: !!step.query,
            gitArgv: step.query,
            usesRipgrep: false,
          })),
        };
      }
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

    if (queryWorker && process.platform === 'win32') {
      const tree = classified.discardedRead
        ? { argv: classified.discardedRead }
        : classified.readExpression;
      const steps =
        tree &&
        windowsReadSteps(tree, (argv) => {
          if (!workspaceShellRead(ctx, { argv })) return;
          return windowsQuery(argv, git?.path, ctx.rgPath, !!classified.discardedRead);
        });
      if (steps?.length)
        return {
          command: source,
          queryWorker,
          steps,
          ...(steps.some((s) => s.git) ? { git } : {}),
          usesRipgrep: steps.some((s) => s.usesRipgrep),
        };
    }
    if (classified.discardedRead) {
      const command = workspaceShellRead(ctx, { argv: classified.discardedRead });
      return command
        ? {
            command: command + ' >/dev/null',
            ...(process.platform === 'win32' ? { usesRipgrep: true } : {}),
          }
        : undefined;
    }
    const expression = classified.readExpression;
    if (!expression) return;
    const usesGit = git && containsGit(expression);
    if (
      process.platform === 'win32' &&
      ((usesGit && !('argv' in expression)) || hasNode(expression))
    ) {
      const steps = windowsReadSteps(expression, (argv) => {
        if (argv[0] === 'node') {
          let selection: JsonSelection | undefined;
          try {
            selection = jsonSelection(ctx, argv.slice(1));
          } catch {
            return;
          }
          if (!selection) return;
          const command = leaf(ctx, ['cat', '--', selection.path]);
          return command ? { command, selection } : undefined;
        }
        const command = workspaceShellRead(ctx, { argv });
        return command ? { command } : undefined;
      });
      if (!steps?.length) return;
      return {
        command: steps.map((s, i) => (i ? s.operator + ' ' : '') + s.command).join(' '),
        steps,
        ...(usesGit ? { git } : {}),
        usesRipgrep: readUsesRipgrep(expression),
      };
    }
    let linkedGitRead = false;
    const markers = new Map<string, string[]>();
    const command = workspaceShellRead(
      {
        ...ctx,
        onWorktreeList(common) {
          if (process.platform === 'darwin' && !markers.has(common))
            markers.set(common, checkoutMarkers(common));
        },
        onLinkedGitRead: () => {
          linkedGitRead = true;
        },
      },
      expression,
    );
    if (!command) return;
    return {
      command,
      ...(process.platform === 'win32' ? { usesRipgrep: readUsesRipgrep(expression) } : {}),
      ...(usesGit && git ? { git } : {}),
      ...(process.platform === 'darwin' && linkedGitRead ? { linkedGitRead: true as const } : {}),
      ...(markers.size ? { checkoutMarkers: [...markers.values()].flat() } : {}),
    };
  };
}
