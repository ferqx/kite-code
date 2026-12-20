import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const maxFileLines = 2_000;
const dependencyLocks = new Set(['bun.lock', 'Cargo.lock']);

/** Count physical lines, including the last line without a final newline. */
export function countLines(bytes: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 10 || (bytes[i] === 13 && bytes[i + 1] !== 10)) count++;
  }
  const last = bytes.at(-1);
  return count + Number(last !== undefined && last !== 10 && last !== 13);
}

function git(root: string, args: string[]) {
  return execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
}

export function checkSourceSize(root: string, staged = false) {
  const args = staged
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']
    : ['ls-files', '--cached', '--others', '--exclude-standard', '-z'];
  const paths = git(root, args).toString().split('\0').filter(Boolean);
  const failures: string[] = [];
  let checked = 0;
  for (const path of paths) {
    // Dependency locks are package-manager data. Generated API and offline documents are checked.
    if (dependencyLocks.has(path.split('/').at(-1)!)) continue;
    let bytes: Buffer;
    try {
      if (!staged && !lstatSync(resolve(root, path)).isFile()) continue;
      bytes = staged
        ? git(root, ['cat-file', 'blob', ':' + path])
        : readFileSync(resolve(root, path));
    } catch (error) {
      if (!staged && (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (bytes.includes(0)) continue;
    checked++;
    const count = countLines(bytes);
    if (count > maxFileLines) failures.push(`${path} has ${count} lines (limit ${maxFileLines})`);
  }
  return { checked, failures };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--staged'))
    throw Error('Expected --staged or no arguments');
  const { checked, failures } = checkSourceSize(
    resolve(import.meta.dir, '..'),
    args[0] === '--staged',
  );
  for (const failure of failures) console.error(failure);
  console.log(`Checked ${checked} text files, ${failures.length} over ${maxFileLines} lines.`);
  if (failures.length) process.exitCode = 1;
}
