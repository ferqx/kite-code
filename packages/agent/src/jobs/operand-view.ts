import { lstatSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { createWorkspaceFiles, type FileBaseline } from '../tools/files';
import { type LaunchIdentity, launchIdentity, verifyLaunchIdentities } from './launch-identity';
import { privateName, restrictedProjectName } from './project-view';

const limit = 8 * 1024 * 1024;
type Commands = readonly (readonly string[])[] | null | undefined;

// The host only derives the file set. The existing shell evaluates the original
// command under an offline profile that cannot read or modify the workspace.
export function planOperands(cwd: string, commands: Commands, protectedRoots: readonly string[]) {
  if (!commands?.length || commands.length > 16) return;
  const leaves = new Set<string>();
  for (const [program, ...args] of commands) {
    if (!program || !/^[a-zA-Z0-9_+-]+$/.test(program)) return;
    for (const word of args) {
      if (/[/\0]/u.test(word) || word.startsWith('.') || privateName.test(word)) return;
      if (/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,115}$/u.test(word)) leaves.add(word);
    }
  }
  if (leaves.size < 2 || leaves.size > 16) return;
  for (const root of protectedRoots) {
    const rel = relative(cwd, root);
    if (!rel || relative(root, cwd).split(sep)[0] !== '..') return;
    if (
      [...leaves].some(
        (name) => name.normalize().toLowerCase() === rel.split(sep)[0]!.normalize().toLowerCase(),
      )
    )
      return;
  }
  const absent: string[] = [];
  const sources = [];
  let bytes = 0;
  for (const name of leaves) {
    const path = join(cwd, name);
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat) {
      if (restrictedProjectName.test(name)) return;
      absent.push(name);
    } else {
      bytes += Number(stat.size);
      if (
        !stat.isFile() ||
        stat.nlink !== 1n ||
        bytes > limit ||
        realpathSync.native(path) !== path
      )
        return;
      sources.push({
        name,
        dev: String(stat.dev),
        ino: String(stat.ino),
        change: String(stat.ctimeNs),
      });
    }
  }
  return absent.length && sources.length ? { sources, absent } : undefined;
}
export type OperandView = NonNullable<ReturnType<typeof planOperands>>;

export async function prepareOperands(
  workspace: LaunchIdentity,
  path: string,
  plan: OperandView,
  protectedPaths: string[],
  signal: AbortSignal,
) {
  const original = () =>
    createWorkspaceFiles({
      root: workspace.canonical,
      expectedRootIdentity: { dev: workspace.device, ino: workspace.inode },
      strictReads: true,
      protectReads: true,
      protectedPaths,
    });
  const before = new Map<string, FileBaseline>();
  const files = original();
  try {
    signal.throwIfAborted();
    for (const name of plan.absent)
      if ((await files.inspectIdentity(name)).file) throw Error('file_baseline_conflict');
    await mkdir(path, { mode: 0o700 });
    let bytes = 0;
    for (const source of plan.sources) {
      const snapshot = await files.readBytes(source.name, { maxBytes: limit, signal });
      const info = lstatSync(join(workspace.canonical, source.name), { bigint: true });
      bytes += snapshot.bytes.length;
      if (
        bytes > limit ||
        String(info.ctimeNs) !== source.change ||
        snapshot.baseline.device !== source.dev ||
        snapshot.baseline.inode !== source.ino
      )
        throw Error('operand_changed');
      before.set(source.name, snapshot.baseline);
      await writeFile(join(path, source.name), snapshot.bytes, { flag: 'wx', mode: 0o400, signal });
    }
  } finally {
    await files.close();
  }
  const view = launchIdentity(path);
  return {
    view,
    async commit(consume: (files: number, bytes: number) => void) {
      signal.throwIfAborted();
      verifyLaunchIdentities([workspace, view]);
      const staged = createWorkspaceFiles({
        root: path,
        expectedRootIdentity: { dev: view.device, ino: view.inode },
        strictReads: true,
        protectReads: true,
      });
      try {
        const list = await staged.list({ limit: 32 });
        const created = list.entries.filter((e) => !before.has(e.name));
        const output = created[0]?.name;
        if (
          list.next ||
          created.length > 1 ||
          list.entries.length !== before.size + created.length ||
          list.entries.some((e) => e.kind !== 'file') ||
          (output && !plan.absent.includes(output))
        )
          throw Error('unadmitted_result');
        const target = original();
        try {
          for (const [name, base] of before) {
            const prior = await target.readBytes(name, { maxBytes: limit, signal });
            const item = await staged.readBytes(name, { maxBytes: limit, signal });
            if (
              prior.baseline.hash !== base.hash ||
              prior.baseline.inode !== base.inode ||
              prior.baseline.device !== base.device ||
              item.baseline.hash !== base.hash
            )
              throw Error('operand_changed');
          }
          if (!output) return;
          const result = await staged.readBytes(output, { maxBytes: limit, signal });
          signal.throwIfAborted();
          consume(1, result.bytes.length);
          try {
            await target.restore({
              path: output,
              base: null,
              bytes: result.bytes,
              maxBytes: limit,
            });
          } catch (e) {
            if (e instanceof Error && e.message === 'file_baseline_conflict') throw e;
            throw Error('project_outcome_unknown');
          }
        } finally {
          await target.close();
        }
      } finally {
        await staged.close();
      }
    },
  };
}
