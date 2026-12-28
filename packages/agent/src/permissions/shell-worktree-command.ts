import { dirname, join } from 'node:path';
import type { Node } from 'web-tree-sitter';
import { gitQuery, gitVerbOffset } from './git-read';
import { checkoutFileRead, literalOutput } from './workspace-shell-read';

// This is only a reason to ask for a single human approval. A dynamic argument
// in another command must not erase a known edit or supply a verified argv.
export function checkoutWriter([program, ...args]: readonly string[]) {
  const name = program?.split('/').at(-1) ?? '';
  if (name === 'sed') return args.some((arg) => arg.startsWith('-i'));
  if (name === 'git') return args[0] === 'apply' && !args.includes('--check');
  return /^(?:python(?:3(?:\.\d+)?)?|node|bun|ruby|perl|bash|sh|zsh|patch|apply_patch|cp|mv|mkdir|touch|tee)$/u.test(
    name,
  );
}

/** A closed Shell subset. The launcher re-emits only validated argv, never this source. */
export interface ShellCheckout {
  path: string;
  options: string[];
  ref?: string;
  queries?: CheckoutCheck[];
}

type CheckoutCheck =
  | NonNullable<ReturnType<typeof checkoutFileRead>>
  | { kind: 'git'; inTarget: boolean; argv: string[] }
  | { kind: 'printf' | 'echo'; argv: string[] };

function checkoutCheck(
  node: Node,
  path: string,
  literal: (node: Node) => string | null,
  nameOfTarget: string,
): CheckoutCheck | undefined {
  const [program, ...words] = node.namedChildren;
  if (program?.type !== 'command_name') return;
  const name = program.text;
  const args: string[] = [];
  for (const word of words) {
    if (!word) return;
    // Resolve only the checked assignment, never a shell expansion or a printf format.
    const useTarget =
      name === 'git' ? args.length === 1 && args[0] === '-C' : name !== 'printf' || args.length > 0;
    const arg =
      useTarget && nameOfTarget
        ? (targetArgument(word, nameOfTarget, path) ?? literal(word))
        : literal(word);
    if (arg === null) return;
    args.push(arg);
  }
  if (name === 'printf' || name === 'echo') {
    if (literalOutput(name, args) === undefined) return;
    return { kind: name, argv: args };
  }
  if (name !== 'git') return checkoutFileRead(name, args, path);
  // Leave cwd unchanged unless -C explicitly selects this exact destination.
  const inTarget = args[0] === '-C' && args[1] === path;
  if (inTarget) args.splice(0, 2);
  const verb = args[gitVerbOffset(args)];
  if (
    !verb ||
    !['rev-parse', 'branch', 'worktree', 'status', 'ls-files'].includes(verb) ||
    args.includes('--')
  )
    return;
  const argv = gitQuery(args, false);
  if (!argv) return;
  return { kind: 'git', inTarget, argv };
}

function targetArgument(word: Node, name: string, path: string) {
  if (word.type !== 'string') return;
  const value = word.text.slice(1, -1);
  for (const prefix of ['$' + name, '$' + '{' + name + '}']) {
    if (value === prefix) return path;
    const suffix = value.slice(prefix.length);
    if (value.startsWith(prefix) && /^\/[^"$'\\\x60\r\n]+$/u.test(suffix)) return path + suffix;
  }
  return;
}

function directoryValue(node: Node, cwd: string, literal: (node: Node) => string | null) {
  const text = literal(node);
  if (text !== null) return text;
  // Resolve only the host's physical cwd. Never evaluate a command substitution.
  const match = /^"(\$\(dirname "\$PWD"\)|\$PWD|\$\{PWD\})\/([^"$\\\x60\r\n]+)"$/u.exec(node.text);
  if (!match) return;
  return join(match[1]!.startsWith('$(') ? dirname(cwd) : cwd, match[2]!);
}

function guard(node: Node, name: string, path: string, literal: (node: Node) => string | null) {
  if (node.type !== 'if_statement' || !name) return false;
  const parts = node.namedChildren;
  const check = parts[0];
  const stop = parts.at(-1);
  if (
    check?.type !== 'test_command' ||
    stop?.type !== 'command' ||
    !/^exit[ \t]+[1-9]\d?$/u.test(stop.text)
  )
    return false;
  if (check.text !== '[ -e "$' + name + '" ]' && check.text !== '[ -d "$' + name + '" ]')
    return false;
  // Only a diagnostic and an early exit are meaningful on an occupied path.
  if (parts.length === 2) return true;
  const message = parts[1];
  if (parts.length !== 3 || message?.type !== 'command') return false;
  const output = checkoutCheck(message, path, literal, name);
  if (output) return output.kind === 'printf' || output.kind === 'echo';
  // An occupied target fails closed before launch. Only the known path may be
  // interpolated in an inline diagnostic, never another variable or a command.
  const [echo, text, ...rest] = message.namedChildren;
  return (
    echo?.text === 'echo' &&
    text?.type === 'string' &&
    !rest.length &&
    text.namedChildren.every(
      (child) =>
        child?.type === 'string_content' ||
        (child?.type === 'simple_expansion' && child.text === '$' + name),
    )
  );
}

export function shellCheckout(
  root: Node,
  cwd: string,
  literal: (node: Node) => string | null,
): ShellCheckout | undefined {
  if (
    root.hasError ||
    root.childCount > 8 ||
    root.children.some((n) => !n || (!n.isNamed && n.type !== ';'))
  )
    return;
  const parts = [...root.namedChildren];
  let name = '',
    assigned: string | undefined;
  const variable = (word: Node) =>
    name !== '' && (word.text === '"$' + name + '"' || word.text === '"' + '$' + '{' + name + '}"');
  const first = parts[0];
  if (first?.type === 'variable_assignment') {
    name = first.childForFieldName('name')?.text ?? '';
    const value = first.childForFieldName('value');
    if (!/^[a-zA-Z_]\w*$/u.test(name) || !value || !first.text.startsWith(name + '=')) return;
    assigned = directoryValue(value, cwd, literal);
    if (!assigned) return;
    parts.shift();
    if (parts[0] && guard(parts[0], name, assigned, literal)) parts.shift();
  }
  let add = parts[0];
  if (parts.length !== 1 || !add) return;
  const checks: Node[] = [];
  while (add?.type === 'list' && add.childCount === 3 && add.child(1)?.type === '&&') {
    const next = add.child(2);
    if (next?.type !== 'command' || checks.length >= 64) return;
    checks.unshift(next);
    add = add.firstChild;
  }
  if (add?.type !== 'command') return;
  const [git, verb, op, ...words] = add.namedChildren;
  if (
    git?.type !== 'command_name' ||
    git.text !== 'git' ||
    verb?.text !== 'worktree' ||
    op?.text !== 'add' ||
    !words.length
  )
    return;
  const options: string[] = [];
  while (words.length) {
    const flag = words[0]?.text;
    if (flag === '--') {
      words.shift();
      break;
    }
    if (!flag?.startsWith('-')) break;
    if (!['--detach', '-d', '-b', '--quiet', '-q', '--no-track'].includes(flag)) return;
    options.push(flag);
    words.shift();
    if (flag === '-b') {
      const next = words.shift();
      const branch = next && literal(next);
      if (!branch || !/^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(branch)) return;
      options.push(branch);
    }
  }
  const [operand, base, ...rest] = words;
  if (!operand || rest.length || (name && !variable(operand))) return;
  const path = assigned ?? directoryValue(operand, cwd, literal);
  if (!path || path.startsWith('-') || /[\p{Cc}\p{Cf}]/u.test(path)) return;
  const ref = base ? literal(base) : undefined;
  if (base && (!ref || !/^[\p{L}\p{N}_][\p{L}\p{N}_./~^-]*$/u.test(ref))) return;
  const queries: CheckoutCheck[] = [];
  for (const node of checks) {
    const query = checkoutCheck(node, path, literal, name);
    if (!query) return;
    queries.push(query);
  }
  return {
    path,
    options,
    ...(ref ? { ref } : {}),
    ...(queries.length ? { queries } : {}),
  };
}
