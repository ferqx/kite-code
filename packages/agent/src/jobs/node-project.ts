import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { createWorkspaceFiles } from '../tools/files';
import { type LaunchIdentity, verifyLaunchIdentities } from './launch-identity';

export type NodeProject = Map<string, Uint8Array>;
const budget = 128 * 1024 * 1024;
const segment =
  /^(?![.])(?!.*[. ]$)(?!(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|credentials?|secrets?|id_rsa)(?:\.|$))[\p{L}\p{N}_@+.,()[\]$ -]{1,200}$/iu;
export async function projectInputs(
  root: LaunchIdentity,
  protectedRoots: readonly string[],
  signal: AbortSignal,
  dependencies = true,
) {
  verifyLaunchIdentities([root]);
  const protectedPaths = protectedRoots
    .map((p) => relative(root.canonical, p))
    .filter((p) => p && !isAbsolute(p) && p !== '..' && !p.startsWith('..' + sep))
    .map((p) => p.split(sep).join('/'));
  const files = createWorkspaceFiles({
    root: root.canonical,
    expectedRootIdentity: { dev: root.device, ino: root.inode },
    strictReads: true,
    protectReads: true,
    protectedPaths,
  });
  const result: NodeProject = new Map();
  const digest = createHash('sha256');
  let size = 0,
    entries = 0;
  // FILE_ID_INFO uses a volume serial; Bun's Windows lstat dev is a drive
  // index. Compare native identities from the same held Files owner.
  async function walk(dir: string, depth: number, volume: string) {
    if (depth > 32) throw Error('project_view_limit');
    let afterName: string | undefined;
    do {
      signal.throwIfAborted();
      const page = await files.list({ path: dir, afterName, limit: 200 });
      afterName = page.next ?? undefined;
      for (const item of page.entries) {
        if (++entries > 30000) throw Error('project_view_limit');
        const name = item.name;
        if (!segment.test(name)) continue;
        const path = dir ? dir + '/' + name : name;
        const dep = path === 'node_modules' || path.startsWith('node_modules/');
        if (dep && !dependencies) continue;
        if (item.kind === 'directory') {
          if (!dep && ['dist', 'coverage', 'out', 'build', 'venv'].includes(name)) continue;
          await walk(path, depth + 1, volume);
          continue;
        }
        if (
          !/\.(?:[cm]?js|jsx|tsx?|css|html|json)$/iu.test(name) &&
          !/^node_modules\/@rollup\/rollup-[\w-]+\/rollup[.][\w-]+[.]node$/u.test(path)
        )
          continue;
        if (/(?:\.d\.ts|package-lock\.json)$/u.test(name)) continue;
        if (item.kind !== 'file') throw Error('project_view_invalid');
        const { bytes, baseline } = await files.readBytes(path, {
          maxBytes: 12 * 1024 * 1024,
          signal,
        });
        size += bytes.length;
        if (size > budget || result.size >= 12000 || baseline.device !== volume)
          throw Error('project_view_limit');
        result.set(path, bytes);
        if (!dep)
          digest.update(path).update('\0').update(createHash('sha256').update(bytes).digest());
      }
    } while (afterName);
  }
  try {
    const identity = await files.inspectRootIdentity!();
    await walk('', 0, identity.device);
    return { files: result, digest: digest.digest('hex') };
  } finally {
    await files.close();
  }
}

export async function materialize(dir: string, project: NodeProject, signal: AbortSignal) {
  const created = new Set<string>();
  for (const [path, bytes] of project) {
    signal.throwIfAborted();
    if (!path.split('/').every((part) => segment.test(part))) throw Error('project_view_invalid');
    const target = join(dir, path),
      parent = dirname(target);
    if (!created.has(parent)) {
      await mkdir(parent, { recursive: true, mode: 0o700 });
      created.add(parent);
    }
    await writeFile(target, bytes, { flag: 'wx', mode: 0o600, signal });
  }
}

// Pack bounded records into chunks to avoid one pipe round trip per module.
export async function sendProject(
  project: NodeProject,
  write: (bytes: Buffer) => Promise<void>,
  signal: AbortSignal,
) {
  let parts: Buffer[] = [],
    length = 0;
  const flush = async () => {
    await write(Buffer.concat(parts, length));
    parts = [];
    length = 0;
  };
  for (const [path, bytes] of project) {
    signal.throwIfAborted();
    const name = Buffer.from(path);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(name.length);
    head.writeUInt32LE(bytes.length, 4);
    parts.push(head, name, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    length += 8 + name.length + bytes.length;
    if (length >= 256 * 1024) await flush();
  }
  if (length) await flush();
}
