import { dirname, join } from 'node:path';
import type { Node } from 'web-tree-sitter';
import { gitQuery, gitVerbOffset } from './git-read';

/** A closed Shell subset. The launcher re-emits only validated argv, never this source. */
export interface ShellCheckout {
  path: string;
  options: string[];
  ref?: string;
  report?: string[];
  queries?: { inTarget: boolean; argv: string[] }[];
}

/** A successful add leaves cwd unchanged. Only an explicit -C may select the new tree. */
function metadataQuery(node: Node, path: string, literal: (node: Node) => string | null) {
  const [program, ...words] = node.namedChildren;
  if (program?.type !== 'command_name' || program.text !== 'git') return;
  const args: string[] = [];
  for (const word of words) {
    const arg = word && literal(word);
    if (!arg) return;
    args.push(arg);
  }
  const inTarget = args[0] === '-C' && args[1] === path;
  if (inTarget) args.splice(0, 2);
  const offset = gitVerbOffset(args);
  const verb = args[offset];
  if (verb !== 'rev-parse' && verb !== 'branch' && verb !== 'worktree') return;
  const argv = gitQuery(args, false);
  if (!argv) return;
  return { inTarget, argv };
}

function directoryValue(node: Node, cwd: string, literal: (node: Node) => string | null) {
  const text = literal(node);
  if (text !== null) return text;
  // Resolve only the host's physical cwd. Never evaluate a command substitution.
  const match = /^"(\$\(dirname "\$PWD"\)|\$PWD|\$\{PWD\})\/([^"$\\\x60\r\n]+)"$/u.exec(node.text);
  if (!match) return;
  return join(match[1]!.startsWith('$(') ? dirname(cwd) : cwd, match[2]!);
}

function guard(node: Node, name: string) {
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
  return (
    parts.length === 3 &&
    message?.type === 'command' &&
    /^echo[ \t]+"[^"\\\x60]*"$/u.test(message.text) &&
    !message.text.includes('$(')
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
  const first = parts[0];
  if (first?.type === 'variable_assignment') {
    name = first.childForFieldName('name')?.text ?? '';
    const value = first.childForFieldName('value');
    if (!/^[a-zA-Z_]\w*$/u.test(name) || !value || !first.text.startsWith(name + '=')) return;
    assigned = directoryValue(value, cwd, literal);
    if (!assigned) return;
    parts.shift();
    if (parts[0] && guard(parts[0], name)) parts.shift();
  }
  let add = parts[0];
  if (parts.length !== 1 || !add) return;
  const variable = (word: Node) =>
    name !== '' && (word.text === '"$' + name + '"' || word.text === '"' + '$' + '{' + name + '}"');
  let report: string[] | undefined;
  const checks: Node[] = [];
  while (add?.type === 'list' && add.childCount === 3 && add.child(1)?.type === '&&') {
    const next = add.child(2);
    if (next?.type !== 'command' || checks.length >= 4) return;
    checks.unshift(next);
    add = add.firstChild;
  }
  const print = checks.at(-1);
  if (print?.firstNamedChild?.text === 'printf') {
    if (!assigned) return;
    const [cmd, format, path, ...more] = print.namedChildren;
    if (cmd?.text !== 'printf' || !format || !path || more.length || !variable(path)) return;
    const label = literal(format);
    if (!label || !/^[\w .:=/-]*%s(?:\\n)?$/u.test(label)) return;
    report = [label, assigned];
    checks.pop();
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
  const queries: NonNullable<ShellCheckout['queries']> = [];
  for (const node of checks) {
    const query = metadataQuery(node, path, literal);
    if (!query) return;
    queries.push(query);
  }
  return {
    path,
    options,
    ...(ref ? { ref } : {}),
    ...(report ? { report } : {}),
    ...(queries.length ? { queries } : {}),
  };
}
