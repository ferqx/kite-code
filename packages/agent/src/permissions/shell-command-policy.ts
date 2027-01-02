import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Language, type Node, Parser } from 'web-tree-sitter';
import { mapAssetVerification } from '../jobs/launch-identity';
import { bundledRipgrepPath } from '../jobs/ripgrep';
import type { WindowsPowerShell } from '../jobs/windows-powershell';
import { desktopAsset } from '../platform/desktop-assets';
import { AgentError } from '../storage/types';
import {
  createPowerShellCommandPolicy,
  type PowerShellClassification,
} from './powershell-command-policy';
import { collectHazards, type ShellAction } from './shell-hazards';
import { type ShellCheckout, shellCheckout } from './shell-worktree-command';
import { literalFileOperands, type temporaryShellScope } from './temporary-shell';
import { inspectionInvocation } from './workspace-shell-read';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let initialization: Promise<void> | undefined;
let initializedRuntimeDigest: string | undefined;
let loadedLanguage: Promise<Language> | undefined;
let loadedGrammarDigest: string | undefined;
const containers = new Set(['program', 'list', 'pipeline', 'command', 'command_name']);
const wordKinds = new Set([
  'word',
  'number',
  'string',
  'string_content',
  'raw_string',
  'concatenation',
]);
const punctuation = new Set(['&&', '||', ';', '|', '"', "'"]);
const presentNode = (node: Node | null): node is Node => node !== null;
// Private scanner marker: an opaque argument retains its position but never
// becomes an asserted literal path or an executable name.
const unknownArgument = '\0kite-opaque-argument\0';

/** Return only source words whose spelling is already their literal argv value. */
function literal(node: Node): string | null {
  if (node.type === 'word' || node.type === 'number') {
    if (
      (node.text === '\\(' || node.text === '\\)') &&
      node.parent?.childForFieldName('name')?.text === 'find'
    )
      return node.text[1]!;
    if (node.namedChildCount || /^[=]/u.test(node.text) || /[{}*?[\]\\~^#$`]/u.test(node.text))
      return null;
    return node.text;
  }
  if (node.type === 'raw_string') return node.text.slice(1, -1);
  if (node.type === 'string') {
    if (node.namedChildren.some((part) => part === null || part.type !== 'string_content'))
      return null;
    const content = node.text.slice(1, -1);
    return /\\[$`"\\\n]/u.test(content) ? null : content;
  }
  if (node.type === 'concatenation') {
    const parts = node.namedChildren.map((part) => (part ? literal(part) : null));
    return parts.some((part) => part === null) ? null : parts.join('');
  }
  return null;
}

// The pinned Git read already forces --no-optional-locks.
function optionalLocksDisabled(node: Node) {
  return (
    node.type === 'variable_assignment' &&
    node.text === 'GIT_OPTIONAL_LOCKS=0' &&
    node.parent?.childForFieldName('name')?.text === 'git'
  );
}

function invocation(node: Node, partial: boolean, officeAlias = false): readonly string[] | null {
  const name = node.namedChildren.find((part) => part?.type === 'command_name');
  const first = name?.firstNamedChild
    ? officeAlias
      ? 'officecli'
      : literal(name.firstNamedChild)
    : null;
  if (first === null) return null;
  const words = [first];
  let afterName = false;
  for (const child of node.namedChildren) {
    if (!child) return null;
    if (child === name || child.id === name?.id) {
      afterName = true;
      continue;
    }
    if (!afterName) {
      if (!partial && !optionalLocksDisabled(child)) return null;
      continue;
    }
    const value = literal(child);
    if (value === null) {
      if (!partial) return null;
      if (!['file_redirect', 'heredoc_redirect', 'herestring_redirect'].includes(child.type))
        words.push(unknownArgument);
      continue;
    }
    words.push(value);
  }
  return words;
}

type LiteralRead =
  | { readonly argv: readonly string[] }
  | {
      readonly operator: '&&' | '||' | ';' | '|';
      readonly left: LiteralRead;
      readonly right: LiteralRead;
    };
function literalRead(node: Node, remaining = 64): LiteralRead | null {
  if (!remaining) return null;
  if (node.type === 'command') {
    const argv = invocation(node, false);
    return argv && { argv };
  }
  if (!['program', 'pipeline', 'list'].includes(node.type)) return null;
  const parts = node.children;
  if (!parts.length || parts.length > 127) return null;
  // Bash omits newline separators from the AST. Reconstruct only complete
  // top-level sequences, never split source lines inside quoted arguments.
  if (node.type === 'program' && process.platform !== 'win32') {
    let sequence: LiteralRead | null = null;
    let previous: Node | undefined;
    for (const part of parts) {
      if (!part) return null;
      if (part.type === ';') {
        if (!previous) return null;
        previous = undefined;
        continue;
      }
      if (
        previous &&
        !/^[ \t]*\n[ \t\n]*$/u.test(
          node.text.slice(previous.endIndex - node.startIndex, part.startIndex - node.startIndex),
        )
      )
        return null;
      const next = literalRead(part, remaining - 1);
      if (!next) return null;
      sequence = sequence ? { operator: ';', left: sequence, right: next } : next;
      previous = part;
    }
    return sequence;
  }
  if (parts.length % 2 === 0) return null;
  let left = literalRead(parts[0]!, remaining - 1);
  for (let i = 1; i < parts.length; i += 2) {
    const operator = parts[i]?.type;
    if (!left || (operator !== '&&' && operator !== '||' && operator !== '|' && operator !== ';'))
      return null;
    const right = literalRead(parts[i + 1]!, remaining - 1);
    if (!right) return null;
    left = { operator, left, right };
  }
  return left;
}

/** Preserve the only compound form used by the existing POSIX search rewrite. */
function readOnlyCommands(expression: LiteralRead | null): readonly (readonly string[])[] | null {
  if (!expression) return null;
  const leaves: (readonly string[])[] = [];
  const stack = [expression];
  while (stack.length) {
    const item = stack.pop()!;
    if ('argv' in item) leaves.push(item.argv);
    else if (item.operator === '&&') stack.push(item.right, item.left);
    else return null;
  }
  return leaves;
}

const executable = (value: string) =>
  value
    .replace(/\\/gu, '/')
    .split('/')
    .at(-1)
    ?.toLowerCase()
    .replace(/\.(exe|cmd|com)$/u, '') ?? '';
function unwrap(words: readonly string[], cwd: string): { words: readonly string[]; cwd: string } {
  let index = 0;
  for (let depth = 0; depth < 8; depth += 1) {
    const name = executable(words[index] ?? '');
    if (name === 'env') {
      index += 1;
      while (index < words.length) {
        const value = words[index]!;
        if (value === '--') {
          index += 1;
          break;
        }
        if (
          /^[A-Za-z_][A-Za-z0-9_]*=/u.test(value) ||
          value === '-i' ||
          value === '--ignore-environment' ||
          value.startsWith('--unset=')
        ) {
          index += 1;
          continue;
        }
        if (value.startsWith('--chdir=')) {
          cwd = pathAt(value.slice('--chdir='.length), cwd);
          index += 1;
          continue;
        }
        if (value === '-u' || value === '--unset' || value === '-C' || value === '--chdir') {
          if ((value === '-C' || value === '--chdir') && words[index + 1])
            cwd =
              words[index + 1] === unknownArgument
                ? unknownArgument
                : pathAt(words[index + 1]!, cwd);
          index += 2;
          continue;
        }
        break;
      }
    } else if (['command', 'builtin', 'exec', 'nohup', 'sudo', 'runas'].includes(name)) {
      index += 1;
      while (words[index] === '--' || words[index] === '-p') index += 1;
    } else break;
  }
  return { words: words.slice(index), cwd };
}

const windowsPath = (value: string) =>
  /^[a-z]:[\\/]/iu.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/u.test(value);
// A normalized Windows UNC directory uses forward slashes. An initial //path
// or a command argument in a POSIX directory retains its POSIX interpretation.
const windowsDirectory = (value: string) =>
  windowsPath(value) || /^\/\/[^\\/]+\/[^\\/]+/u.test(value);

function pathAt(value: string, cwd: string): string {
  if (value === unknownArgument) return unknownArgument;
  if (cwd === unknownArgument && !posix.isAbsolute(value) && !win32.isAbsolute(value))
    return unknownArgument;
  return windowsPath(value) || windowsDirectory(cwd)
    ? win32.resolve(cwd, value).replace(/\\/gu, '/')
    : posix.resolve(cwd, value);
}
function critical(value: string): boolean {
  const normalized = value.replace(/\\/gu, '/').toLowerCase().replace(/\/$/u, '') || '/';
  if (/^[a-z]:$/u.test(normalized)) return true;
  return [
    '/',
    '/etc',
    '/boot',
    '/bin',
    '/sbin',
    '/lib',
    '/lib64',
    '/sys',
    '/proc',
    '/dev',
    'c:/windows',
  ].some((root) => normalized === root || (root !== '/' && normalized.startsWith(`${root}/`)));
}
function dangerous(words: readonly string[], cwd: string): string | null {
  const unwrapped = unwrap(words, cwd);
  const args = unwrapped.words;
  cwd = unwrapped.cwd;
  const name = executable(args[0] ?? '');
  if (name === 'rm') {
    const options = args.slice(1, args.indexOf('--') < 0 ? undefined : args.indexOf('--'));
    const forced = options.some((arg) => arg === '--force' || /^-[^-]*f/u.test(arg));
    if (forced && args.slice(1).some((arg) => !arg.startsWith('-') && critical(pathAt(arg, cwd))))
      return 'shell_critical_system_removal';
  }
  if (
    name !== 'git' ||
    !args.some((arg) => ['checkout', 'clean', 'reset', 'restore', 'rm'].includes(arg))
  )
    return null;
  let directory = cwd;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '-C' && args[index + 1]) {
      directory = pathAt(args[++index]!, directory);
      if (critical(directory)) return 'shell_critical_system_git_destruction';
    } else if (arg.startsWith('-C') && arg.length > 2) {
      directory = pathAt(arg.slice(2), directory);
      if (critical(directory)) return 'shell_critical_system_git_destruction';
    } else if (arg === '--git-dir' || arg === '--work-tree') {
      if (args[index + 1] && critical(pathAt(args[++index]!, directory)))
        return 'shell_critical_system_git_destruction';
    } else if (arg.startsWith('--git-dir=') || arg.startsWith('--work-tree=')) {
      if (critical(pathAt(arg.slice(arg.indexOf('=') + 1), directory)))
        return 'shell_critical_system_git_destruction';
    }
  }
  return critical(directory) ? 'shell_critical_system_git_destruction' : null;
}

type InstalledBashScan = { powerShell: Map<string, boolean> };

// Recognize actual Windows interpreter entry points. A mention in a text
// argument, a file name or an echo is never itself a command.
function windowsInvocation(
  argv: readonly string[],
  hazards: ShellAction[],
  scan: InstalledBashScan,
  unbound: boolean,
) {
  const program = executable(argv[0] ?? '');
  if (program === 'pwsh' || program === 'powershell') {
    const index = argv.findIndex((word) => /^-(?:c|command|file|f)$/iu.test(word));
    if (index < 0 || !/^-(?:c|command)$/iu.test(argv[index]!)) return;
    const source = argv.slice(index + 1).join(' ');
    if (source && source !== '-' && !source.includes(unknownArgument))
      scan.powerShell.set(source, unbound || !!scan.powerShell.get(source));
    return;
  }
  if (program !== 'cmd') return;
  // MSYS callers also use //c to preserve the switch during path conversion.
  const flag = argv.findIndex((word) => /^\/{1,2}[ck]$/iu.test(word));
  if (flag < 0) return;
  const args = argv.slice(flag + 1);
  const tokens = args.length === 1 ? (args[0]!.match(/(?:"[^"]*"|[^\s"&|])+|[&|]+/gu) ?? []) : args;
  let changedDirectory = false;
  let words: string[] = [];
  for (const token of [...tokens, '&']) {
    if (!/^[&|]+$/u.test(token)) {
      words.push(token.replace(/^"(.*)"$/u, '$1'));
      continue;
    }
    if (!words.length) continue;
    const verb = executable(words[0]!);
    const deletes = ['del', 'erase', 'rd', 'rmdir'].includes(verb);
    if (deletes)
      words = [
        verb === 'rd' ? 'rmdir' : verb,
        ...words.slice(1).filter((w) => !/^\/{1,2}[fpqs]$/iu.test(w)),
      ];
    const start = hazards.length;
    if (!(deletes && words.length === 2 && words[1] === '/?')) collectHazards(hazards, words);
    if (changedDirectory) for (const action of hazards.slice(start)) action.unbound = true;
    if (['cd', 'chdir', 'pushd', 'popd'].includes(verb)) changedDirectory = true;
    words = [];
  }
}

// Only pass here-document text to the matching interpreter. A command
// receiving a script filename treats the same bytes as input data instead.
function stdinProgram(node: Node, cwd: string) {
  const statement = node.parent;
  if (statement?.type !== 'redirected_statement') return;
  const body = statement.childForFieldName('body');
  const fd = node.childForFieldName('descriptor')?.text;
  if (body?.type !== 'command' || (fd !== undefined && fd !== '0')) return;
  const words = invocation(body, true);
  if (!words) return;
  const command = unwrap(words, cwd);
  const [name, ...args] = command.words;
  const program = executable(name ?? '');
  const source = node.namedChildren.find((n) => n?.type === 'heredoc_body')?.text;
  if (!source) return;
  if (['sh', 'bash', 'zsh', 'dash'].includes(program) && (!args.length || args[0] === '-s'))
    return { program, source, cwd: command.cwd, flag: '-c', shell: true };
  if (args.length && args[0] !== '-') return;
  if (/^python(?:\d+(?:\.\d+)?)?$/u.test(program)) {
    // Skip comments and string literals, including multiline replacement
    // text in scripts that edit other scripts.
    const code = source.replace(
      /#[^\n]*|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/gu,
      ' ',
    );
    return { program, source: code, cwd: command.cwd, flag: '-c', shell: false };
  }
  if (program === 'node' || program === 'bun')
    return { program, source, cwd: command.cwd, flag: '-e', shell: false };
  return;
}

/** Keep possible literal directories; a failed or conditional cd can retain its caller's cwd. */
function scanTree(
  root: Node,
  cwd: string,
  parser: Parser,
  depth: number,
  hazards: ShellAction[],
  installedBash?: InstalledBashScan,
): string | null {
  // Git Bash can interpret rooted paths in either namespace. Keep the
  // Windows cwd alongside the POSIX spelling, including across cd and env.
  const origins = new Set([cwd]);
  if (windowsDirectory(cwd))
    origins.add(cwd.startsWith('//') ? posix.resolve(cwd) : '/' + cwd.replace(':', ''));
  const initialCount = origins.size;
  // Only a single top-level AND chain has no consumer of failed cd branches.
  // Pipelines, OR lists, later statements and subshells keep all alternatives.
  const chain = new Set<number>();
  if (root.type === 'program' && root.namedChildCount === 1 && origins.size === 1) {
    const parts = [root.firstNamedChild!];
    while (parts.length) {
      const part = parts.pop()!;
      if (part.type === 'command') chain.add(part.startIndex);
      else if (part.type === 'list' && part.childCount === 3 && part.child(1)?.text === '&&')
        parts.push(part.child(0)!, part.child(2)!);
      else {
        chain.clear();
        break;
      }
    }
  }
  const stack = [{ node: root, directories: origins }];
  const isolated = new Set([
    'subshell',
    'command_substitution',
    'process_substitution',
    'function_definition',
  ]);
  while (stack.length) {
    const item = stack.pop()!;
    const { node } = item;
    const directories = isolated.has(node.type) ? new Set(item.directories) : item.directories;
    if (node.type === 'heredoc_redirect') {
      const stdin = stdinProgram(node, cwd);
      if (stdin) {
        const inner = [stdin.program, stdin.flag, stdin.source];
        const start = hazards.length;
        if (stdin.shell) {
          const denial = scanDanger(inner, stdin.cwd, parser, depth, hazards, installedBash);
          if (denial) return denial;
        } else collectHazards(hazards, inner);
        if (stdin.cwd !== cwd || directories.size > initialCount)
          for (const action of hazards.slice(start)) action.unbound = true;
      }
    }
    if (node.type === 'file_redirect' && node.lastNamedChild) {
      // With an explicit file descriptor the first child is the number.
      const operator = node.children.find((part) => part && !part.isNamed)?.text;
      const target = literal(node.lastNamedChild);
      // Native Bash can write beyond the workspace. Bind actual append targets
      // too, but never treat a normal in-workspace append as truncation.
      if (
        installedBash &&
        operator &&
        ['>', '>|', '&>', '>>', '&>>'].includes(operator) &&
        target !== '/dev/null'
      ) {
        if (!target || directories.size > initialCount)
          hazards.push({ program: 'redirect', reason: 'data_loss', targets: [], unbound: true });
        else if (operator.endsWith('>>'))
          hazards.push({ program: 'append', reason: 'data_loss', targets: [target] });
      }
      if (target && operator && ['>', '>|', '&>', '<', '>>', '&>>'].includes(operator))
        collectHazards(hazards, [
          operator === '<' ? 'input' : operator.endsWith('>>') ? 'append' : 'redirect',
          target,
        ]);
    }
    if (node.type === 'command') {
      const words = invocation(node, true);
      if (words) {
        const { words: inner, cwd: effective } = unwrap(words, cwd);
        const start = hazards.length;
        if (
          ['env', 'sudo', 'runas'].includes(executable(words[0]!)) &&
          (!inner.length || executable(words[0]!) !== 'env')
        )
          collectHazards(hazards, words);
        collectHazards(hazards, inner);
        const unbound =
          effective !== cwd ||
          directories.size > initialCount ||
          !directories.has(cwd) ||
          words.includes(unknownArgument);
        if (installedBash) windowsInvocation(inner, hazards, installedBash, unbound);
        if (unbound) for (const action of hazards.slice(start)) action.unbound = true;
        for (const directory of directories) {
          const reason = scanDanger(words, directory, parser, depth, hazards, installedBash);
          if (reason !== null) return reason;
        }
        // env/exec and external cd programs cannot change the parent Shell.
        // Only the literal builtin, optionally through command/builtin, is tracked.
        let index = 0;
        while (['command', 'builtin'].includes(words[index] ?? '')) {
          index += 1;
          while (words[index] === '--' || words[index] === '-p') index += 1;
        }
        if (words[index] === 'cd') {
          index += 1;
          while (['-L', '-P', '-e'].includes(words[index] ?? '')) index += 1;
          if (words[index] === '--') index += 1;
          const target = words.length === index + 1 ? words[index] : unknownArgument;
          if (target && chain.has(node.startIndex) && posix.isAbsolute(target)) {
            directories.clear();
            directories.add(pathAt(target, cwd));
          } else
            for (const directory of [...directories])
              directories.add(pathAt(target ?? unknownArgument, directory));
          // Never discard known critical possibilities to satisfy an analysis budget.
          if (directories.size > 64) throw new AgentError('shell_command_analysis_limit');
        }
      }
    }
    const children = node.namedChildren.filter(presentNode);
    for (const child of [...children].reverse())
      if (child)
        stack.push({
          node: child,
          // Earlier pipeline elements cannot change the enclosing cwd. The last
          // may run in the parent (zsh or Bash lastpipe), so retain that possibility.
          directories:
            node.type === 'pipeline' && child !== children.at(-1)
              ? new Set(directories)
              : directories,
        });
  }
  return null;
}

function scanDanger(
  words: readonly string[],
  cwd: string,
  parser: Parser,
  depth: number,
  hazards: ShellAction[],
  installedBash?: InstalledBashScan,
): string | null {
  const direct = dangerous(words, cwd);
  if (direct !== null || depth >= 8) return direct;
  const unwrapped = unwrap(words, cwd);
  const args = unwrapped.words;
  cwd = unwrapped.cwd;
  if (
    !['bash', 'zsh', 'sh', 'dash'].includes(executable(args[0] ?? '')) ||
    !['-c', '-lc'].includes(args[1] ?? '') ||
    args[2] === undefined ||
    args[2] === unknownArgument
  )
    return null;
  const nested = parser.parse(args[2]);
  if (!nested) throw new AgentError('shell_parser_failed');
  try {
    return scanTree(nested.rootNode, cwd, parser, depth + 1, hazards, installedBash);
  } finally {
    nested.delete();
  }
}

async function loadShellGrammar(signal?: AbortSignal) {
  let assets: readonly { path: string; digest: string }[];
  let language: Language;
  try {
    signal?.throwIfAborted();
    const runtime = await realpath(
      desktopAsset('assets/shell/tree-sitter.wasm') ??
        fileURLToPath(import.meta.resolve('web-tree-sitter/tree-sitter.wasm')),
    );
    const grammar = await realpath(
      desktopAsset('assets/shell/tree-sitter-bash.wasm') ??
        join(
          dirname(fileURLToPath(import.meta.resolve('tree-sitter-bash/package.json'))),
          'tree-sitter-bash.wasm',
        ),
    );
    const [runtimeBytes, grammarBytes] = await mapAssetVerification(
      [runtime, grammar],
      (path, signal) => readFile(path, { signal }),
      signal,
    );
    if (!runtimeBytes || !grammarBytes) throw Error('missing_parser_asset');
    assets = Object.freeze([
      Object.freeze({ path: runtime, digest: digest(runtimeBytes) }),
      Object.freeze({ path: grammar, digest: digest(grammarBytes) }),
    ]);
    if (initializedRuntimeDigest !== undefined && initializedRuntimeDigest !== assets[0]!.digest)
      throw Error('changed_runtime');
    initializedRuntimeDigest = assets[0]!.digest;
    initialization ??= Parser.init({ wasmBinary: runtimeBytes });
    await initialization;
    if (loadedGrammarDigest !== undefined && loadedGrammarDigest !== assets[1]!.digest)
      throw Error('changed_grammar');
    loadedGrammarDigest = assets[1]!.digest;
    loadedLanguage ??= Language.load(grammarBytes);
    language = await loadedLanguage;
    signal?.throwIfAborted();
  } catch {
    signal?.throwIfAborted();
    throw new AgentError('shell_parser_asset_unavailable');
  }
  return { language, assets };
}

// Never descend into functions, conditions, substitutions or here-documents.
export async function staticShellStatements(files: string[]) {
  const { language } = await loadShellGrammar();
  const parser = new Parser();
  const result: string[] = [];
  try {
    parser.setLanguage(language);
    for (const file of files) {
      const tree = parser.parse(file);
      if (!tree) continue;
      try {
        for (const node of tree.rootNode.namedChildren) {
          if (!node || node.hasError || node.startPosition.row !== node.endPosition.row) continue;
          if (['declaration_command', 'variable_assignment', 'command'].includes(node.type))
            result.push(node.text);
        }
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }
  return result;
}

/** Analyze syntax without invoking any command from the supplied script. */
export async function createShellCommandPolicy(input: {
  cwd: string;
  shellExecutable: string;
  powerShell?: WindowsPowerShell;
  windowsRead?: { gitAvailable: boolean };
  installedBash?: { powerShell?: WindowsPowerShell };
  signal?: AbortSignal;
}): Promise<{
  assets: readonly { path: string; digest: string }[];
  classify(
    command: string,
    signal?: AbortSignal,
    cwd?: string,
  ): Promise<{
    fileOperands?: readonly { path: string; write: boolean }[];
    temporary?: ReturnType<typeof temporaryShellScope>;
    /** File selection only. Never use grouped commands for read or prefix grants. */
    groupedCommands?: readonly (readonly string[])[];
    /** Parsed commands with redirections. Never used for read proofs or prefix grants. */
    networkOperands?: readonly (readonly string[])[];
    plainCommands: readonly (readonly string[])[] | null;
    readOnlyCommands: readonly (readonly string[])[] | null;
    hardDenied: string | null;
    hazards?: ShellAction[];
    powerShell?: PowerShellClassification;
    /** Literal operands and operators alone do not confer permission. */
    readExpression?: LiteralRead;
    checkout?: ShellCheckout;
    checkoutWriter?: true;
    discardedRead?: readonly string[];
    officeCli?: { readonly argv: readonly string[]; readonly configuredAlias: boolean };
  }>;
}> {
  if (input.powerShell) {
    const policy = createPowerShellCommandPolicy(
      input.powerShell,
      input.cwd,
      bundledRipgrepPath(),
      input.windowsRead?.gitAvailable,
    );
    return {
      assets: policy.assets,
      async classify(command, signal, cwd) {
        const powerShell = await policy.assess(command, cwd, signal);
        return {
          plainCommands: null,
          readOnlyCommands: null,
          hardDenied: powerShell.denial,
          ...(powerShell.fileOperands ? { fileOperands: powerShell.fileOperands } : {}),
          ...(powerShell.hazards ? { hazards: powerShell.hazards } : {}),
          powerShell,
          ...(powerShell.officeCli ? { officeCli: powerShell.officeCli } : {}),
        };
      },
    };
  }
  const { language, assets } = await loadShellGrammar(input.signal);
  // Absolute analysis inputs retain their path syntax on every host. Relative
  // inputs still refer to the real caller's working directory.
  const cwd = windowsPath(input.cwd)
    ? win32.resolve(input.cwd).replace(/\\/gu, '/')
    : posix.isAbsolute(input.cwd)
      ? posix.resolve(input.cwd)
      : resolve(input.cwd);
  const supported = ['bash', 'zsh', 'sh', 'dash', 'bash.exe', 'sh.exe'].includes(
    basename(input.shellExecutable).toLowerCase(),
  );
  // Tool, Job and launch often parse identical Bash text. Keep only the last
  // syntax result of this fixed parser and cwd, never the permission decision.
  type Syntax = Awaited<
    ReturnType<Awaited<ReturnType<typeof createShellCommandPolicy>>['classify']>
  >;
  const inspector = input.installedBash?.powerShell
    ? createPowerShellCommandPolicy(
        input.installedBash.powerShell,
        input.cwd,
        bundledRipgrepPath(),
        input.windowsRead?.gitAvailable,
      )
    : undefined;
  let last: { command: string; directory: string; syntax: Syntax } | undefined;
  return {
    assets: inspector ? [...assets, ...inspector.assets] : assets,
    async classify(command, signal, directory = input.cwd) {
      signal?.throwIfAborted();
      // The runtime and grammar use the bytes bound during policy assembly.
      if (!supported) return { plainCommands: null, readOnlyCommands: null, hardDenied: null };
      if (last?.command === command && last.directory === directory)
        return structuredClone(last.syntax);
      const parser = new Parser();
      try {
        parser.setLanguage(language);
        const tree = parser.parse(command);
        if (!tree) throw new AgentError('shell_parser_failed');
        try {
          const stack = [tree.rootNode];
          const commands: Node[] = [];
          // A Shell can execute an earlier complete line before reporting a
          // later syntax error. Error recovery never proves argv, but known
          // literal critical operations still participate in hard denial.
          let plain = !tree.rootNode.hasError;
          let fileOnly = plain;
          const redirects: string[][] = [];
          let grouped = false;
          while (stack.length) {
            const node = stack.pop()!;
            if (node.type === 'file_redirect') {
              const op = node.children.find((c) => c && !c.isNamed)?.text;
              const path = node.lastNamedChild && literal(node.lastNamedChild);
              if (
                !op ||
                !['>', '>>', '<', '>|', '&>', '&>>'].includes(op) ||
                !path ||
                node.namedChildCount !== 1
              )
                fileOnly = false;
              else redirects.push([op === '<' ? '<' : '>', path]);
              plain = false;
              continue;
            }
            if (node.type === 'command') commands.push(node);
            if (optionalLocksDisabled(node)) continue;
            if (
              node.type === 'compound_statement' ||
              node.type === 'subshell' ||
              (!node.isNamed && ['{', '}', '(', ')'].includes(node.type))
            )
              grouped = true;
            else if (node.isNamed) {
              if (!containers.has(node.type) && !wordKinds.has(node.type)) {
                plain = false;
                if (node.type !== 'redirected_statement') fileOnly = false;
              }
              if ((node.type === 'word' || node.type === 'number') && literal(node) === null)
                plain = false;
            } else if (!punctuation.has(node.type) && node.type.trim()) fileOnly = plain = false;
            stack.push(...node.children.filter(presentNode));
          }
          commands.sort((left, right) => left.startIndex - right.startIndex);
          const exact = commands.map((node) => invocation(node, false));
          const hazards: ShellAction[] = [];
          const installedBash = input.installedBash
            ? { powerShell: new Map<string, boolean>() }
            : undefined;
          let hardDenied = scanTree(tree.rootNode, cwd, parser, 0, hazards, installedBash);
          // Inspect literal -Command input with the pinned PowerShell parser.
          // Its read plans and grants cannot apply to the surrounding Bash.
          if (!hardDenied && installedBash?.powerShell.size) {
            if (!inspector) throw new AgentError('shell_parser_asset_unavailable');
            for (const [source, unbound] of installedBash.powerShell) {
              const nested = await inspector.assess(source, directory, signal);
              if (nested.denial === 'shell_command_hard_denied') hardDenied = nested.denial;
              for (const action of nested.hazards ?? [])
                hazards.push(unbound ? { ...action, unbound: true } : action);
            }
          }
          const expression = plain && !grouped ? literalRead(tree.rootNode) : null;
          // This one host-owned variable is only a candidate for the packaged
          // OfficeCLI proof. It is never a general literal or process grant.
          const sole = tree.rootNode.childCount === 1 ? tree.rootNode.firstChild : null;
          // Only a single verified read may discard its stdout. The Windows
          // query worker supports this form solely for the pinned search tool.
          const discardedRead =
            !tree.rootNode.hasError &&
            sole?.type === 'redirected_statement' &&
            sole.childCount === 2 &&
            sole.firstChild?.type === 'command' &&
            sole.lastChild?.type === 'file_redirect' &&
            /^1?>[ \t]*\/dev\/null$/u.test(sole.lastChild.text) &&
            commands.length === 1 &&
            (process.platform !== 'win32' ||
              (input.windowsRead && /^(rg|rg\.exe)$/u.test(exact[0]?.[0] ?? '')))
              ? exact[0]
              : undefined;
          const officeCliConfiguredAlias =
            sole?.firstNamedChild?.type === 'command_name' &&
            /^"\$(?:KITE_OFFICE_CLI|\{KITE_OFFICE_CLI\})"$/u.test(sole.firstNamedChild.text);
          const officeCliArgv =
            !tree.rootNode.hasError && sole?.type === 'command'
              ? invocation(sole, false, officeCliConfiguredAlias)
              : null;
          const officeCli =
            officeCliArgv && /(?:^|[\\/])officecli(?:[.]exe)?$/iu.test(officeCliArgv[0]!)
              ? { argv: officeCliArgv, configuredAlias: officeCliConfiguredAlias }
              : undefined;
          const literals = plain && exact.every((words) => words !== null) ? exact : null;
          const checkout =
            process.platform === 'darwin' && command.includes('worktree') && command.length <= 16384
              ? shellCheckout(tree.rootNode, directory, literal)
              : undefined;
          const writer =
            process.platform === 'darwin' &&
            !tree.rootNode.hasError &&
            exact.some((argv, index) => {
              if (!argv || inspectionInvocation(argv)) return false;
              // A substitution is data for another command, not an independent edit request.
              for (let p = commands[index]?.parent; p; p = p.parent) {
                if (p.type === 'command_substitution' || p.type === 'process_substitution')
                  return false;
              }
              return true;
            });
          const operands =
            fileOnly && !grouped && exact.every((words) => words !== null)
              ? literalFileOperands([...exact, ...redirects])
              : undefined;
          const syntax = {
            ...(operands?.length ? { fileOperands: operands } : {}),
            plainCommands: grouped ? null : literals,
            ...(!tree.rootNode.hasError &&
            (grouped || !literals) &&
            exact.every((words) => words !== null)
              ? { networkOperands: exact }
              : {}),
            ...(grouped && literals ? { groupedCommands: literals } : {}),
            // The legacy search-only path accepts a single command or && chain.
            readOnlyCommands:
              tree.rootNode.lastChild?.type === ';' ? null : readOnlyCommands(expression),
            hardDenied,
            ...(hazards.length ? { hazards } : {}),
            ...(expression ? { readExpression: expression } : {}),
            ...(checkout ? { checkout } : {}),
            ...(writer ? { checkoutWriter: true as const } : {}),
            ...(discardedRead ? { discardedRead } : {}),
            ...(officeCli ? { officeCli } : {}),
          };
          if (command.length <= 8192)
            last = { command, directory, syntax: structuredClone(syntax) };
          return syntax;
        } finally {
          tree.delete();
        }
      } finally {
        parser.delete();
      }
    },
  };
}

export type { LiteralRead };
