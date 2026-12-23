import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { createWorkspaceFiles, type FileByteSnapshot } from '../tools/files';
import { type LaunchIdentity, launchIdentity } from './launch-identity';

// These select an isolated execution environment, never direct host access.
// A test can change its private tree but nothing is published. Scripts use
// the same OS boundary and only the bounded, validated diff can leave it.
export function projectTest(command: string) {
  return (
    /^(?:python3 -m (?:unittest(?: discover)?|pytest)|bun test)(?: [\w./-]+)*$/u.test(command) &&
    !command.includes('..') &&
    !command.includes(' /') &&
    !command.includes('\n')
  );
}
const editable = /\.(?:txt|md|csv|json|css|html|ts|tsx|js|jsx|py)$/iu;
export const restrictedProjectName =
  /(?:^|\/)(?:package(?:-lock)?|tsconfig(?:\..+)?|jsconfig|deno|composer|bun|.*\.config|.*\.lock|manifest)\.[^/]+$/iu;
export function editableProjectPath(path: string) {
  return editable.test(path) && !restrictedProjectName.test(path);
}

function literalWrite(command: string) {
  const line =
    /^(?:echo|printf)(?:[ \t]+(?:'[^'\n]*'|"[^"$\x60\\\n]*"|[\w.,:%/-]+))+[ \t]*>>?[ \t]*(\S+)$/u.exec(
      command,
    );
  const block = /^cat[ \t]+<<[ \t]*'([A-Za-z_]\w*)'[ \t]*>>?[ \t]*(\S+)[ \t]*\n/u.exec(command);
  const path = line?.[1] ?? block?.[2];
  if (
    !path ||
    !/^(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(path) ||
    !editableProjectPath(path)
  )
    return false;
  return block ? completeBlock(command, block) : line?.[0] === command;
}
export function projectScript(command: string) {
  if (literalWrite(command)) return true;
  const script =
    /^(?:python3 (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.py|node (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.[cm]?js|bun run (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.[jt]s|(?:sh|bash) (?:\.\/)?(?:[\w-]+\/)*[\w][\w-]*\.sh)(?: [\w.-]+)*$/u.exec(
      command,
    );
  if (script?.[0] === command) return true;
  // The entire interpreter program is opaque. The outer shell must pass a
  // single literal argument. No unquoted redirects, extra steps or expansions.
  const inline =
    /^(?:python3 -c|(?:node|bun) -[ep]|(?:sh|bash) -c) (?:'[^']+'|"[^"\x60$\\]+")$/u.exec(command);
  if (inline?.[0] === command) return true;
  const heredoc = /^python3(?:[ \t]+-)?[ \t]*<<[ \t]*'([A-Za-z_]\w*)'\n/u.exec(command);
  return !!heredoc && completeBlock(command, heredoc);
}
function completeBlock(command: string, heredoc: RegExpExecArray) {
  const lines = command.slice(heredoc[0].length).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.length > 1 && lines.pop() === heredoc[1] && !lines.includes(heredoc[1]!);
}
export interface ProjectTree {
  files: Map<string, FileByteSnapshot>;
  directories: Map<string, { device: string; inode: string }>;
}
export const privateName =
  /^(?:\.|node_modules$|__pycache__$|venv$|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.|$)|secrets?(?:\.|$))|\.(?:p12|pfx|pem|key|kdbx|sqlite|db)$/iu;
const fileLimit = 8 * 1024 * 1024;

// The destination is the fresh Job-owned private temporary directory. No
// process can edit it before the host has finished populating the view.
export async function projectTree(
  root: LaunchIdentity,
  destination: string | undefined,
  protectedPaths: readonly string[],
  signal: AbortSignal,
) {
  const tree: ProjectTree = { files: new Map(), directories: new Map() };
  const excludes = protectedPaths
    .map((path) => relative(root.canonical, path))
    .filter((path) => path && path !== '..' && !path.startsWith('../') && !isAbsolute(path));
  const files = createWorkspaceFiles({
    root: root.canonical,
    expectedRootIdentity: { dev: root.device, ino: root.inode },
    strictReads: true,
    protectReads: true,
    protectedPaths: excludes,
  });
  let remaining = 64 * 1024 * 1024;
  let entries = 4096;
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 24) throw Error('project_view_limit');
    const identity = launchIdentity(join(root.canonical, directory));
    if (identity.device !== root.device || identity.canonical !== join(root.canonical, directory))
      throw Error('project_view_invalid');
    tree.directories.set(directory, { device: identity.device, inode: identity.inode });
    if (destination) await mkdir(join(destination, directory), { mode: 0o700 });
    let next: string | null = null;
    do {
      signal.throwIfAborted();
      const page = await files.list({ path: directory, afterName: next ?? undefined, limit: 200 });
      next = page.next;
      for (const entry of page.entries) {
        signal.throwIfAborted();
        if (--entries < 0) throw Error('project_view_limit');
        if (privateName.test(entry.name)) {
          if (!destination && entry.name !== '__pycache__') throw Error('project_view_unsupported');
          continue;
        }
        if (!entry.name || /[/\\\0]/u.test(entry.name)) throw Error('project_view_invalid');
        const path = join(directory, entry.name);
        if (entry.kind === 'directory') await visit(path, depth + 1);
        else {
          if (entry.kind !== 'file') throw Error('project_view_unsupported');
          const { bytes, baseline } = await files.readBytes(path, { maxBytes: fileLimit, signal });
          remaining -= bytes.length;
          if (baseline.device !== root.device || remaining < 0) throw Error('project_view_limit');
          tree.files.set(path, { path, baseline, bytes });
          if (destination)
            await writeFile(join(destination, path), bytes, { flag: 'wx', mode: 0o600, signal });
        }
      }
    } while (next !== null);
  };
  try {
    await visit('', 0);
    return tree;
  } finally {
    await files.close();
  }
}
