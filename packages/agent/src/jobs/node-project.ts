import { createHash } from 'node:crypto';
import { mkdir, readlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createProjectFiles } from '../tools/files';
import { projectSnapshot } from '../tools/files/project-snapshot';
import { type LaunchIdentity, verifyLaunchIdentities } from './launch-identity';
import { dependencyDemand, includeTransitive } from './project-demand';
import { bindProjectScope, inheritScope } from './project-lease';
import { scriptResources } from './script-resources';

export type NodeProject = Map<string, Uint8Array>;
const measurements = new WeakMap<
  NodeProject,
  {
    scanned: number;
    indexed: number;
    verifiedStoreFiles?: number;
    verifiedStoreBytes?: number;
    readBytes: number;
    readFiles: number;
    hits: number;
    hitBytes: number;
    copiedBytes: number;
    copiedFiles: number;
  }
>();
export function projectMeasurements(files: NodeProject) {
  const data = measurements.get(files);
  return data ? { ...data } : undefined;
}
export function verifiedStore(project: NodeProject, count: number, bytes: number) {
  const m = measurements.get(project);
  if (m) {
    m.verifiedStoreFiles = count;
    m.verifiedStoreBytes = bytes;
  }
}
function transferred(files: NodeProject) {
  const metrics = measurements.get(files);
  if (!metrics) return;
  for (const [name, bytes] of files)
    if (name.startsWith('node_modules/')) {
      metrics.copiedFiles++;
      metrics.copiedBytes += bytes.length;
    }
}
export function scriptProject(project: NodeProject, entry: string, signal: AbortSignal) {
  const selected = scriptResources(project, entry, signal);
  inheritScope(selected, project);
  const original = measurements.get(project);
  if (selected !== project && original) measurements.set(selected, { ...original });
  return selected;
}
const budget = 128 * 1024 * 1024;
const segment =
  /^(?![.])(?!.*[. ]$)(?!(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|credentials?|secrets?|id_rsa)(?:\.|$))[\p{L}\p{N}_@+.,()[\]$ -]{1,200}$/iu;
export async function projectInputs(
  root: LaunchIdentity,
  protectedRoots: readonly string[],
  signal: AbortSignal,
  dependencies = true,
  nextDev: boolean | 'available' = false,
  entry?: string,
  authority?: string,
) {
  verifyLaunchIdentities([root]);
  const protectedPaths = protectedRoots
    .map((p) => relative(root.canonical, p))
    .filter((p) => p && !isAbsolute(p) && p !== '..' && !p.startsWith('..' + sep))
    .map((p) => p.split(sep).join('/'));
  const snapshot =
    authority && dependencies
      ? projectSnapshot([root, authority, protectedRoots, entry, nextDev])
      : undefined;
  const files = createProjectFiles(
    {
      root: root.canonical,
      expectedRootIdentity: { dev: root.device, ino: root.inode },
      strictReads: true,
      protectReads: true,
      protectedPaths,
    },
    true,
    snapshot,
  );
  const result: NodeProject = new Map();
  const digest = createHash('sha256');
  let size = 0,
    entries = 0;
  // FILE_ID_INFO uses a volume serial; Bun's Windows lstat dev is a drive
  // index. Compare native identities from the same held Files owner.
  // Only decode a link as a package edge. Never open its path or follow
  // its target via the host filesystem. All content still goes through Files.
  const platform = process.platform === 'win32' ? 'win32-x64-msvc' : 'darwin-' + process.arch;
  const swc = 'node_modules/@next/swc-' + platform + '/next-swc.' + platform + '.node';
  let compiler = false;
  const visiting = new Set<string>();
  // Physical keys come only from validated virtual-store paths in this
  // capture. Reuse bytes across aliases, but charge every logical file.
  const captured = new Map<string, Uint8Array>();
  let reusedFiles = 0,
    reusedBytes = 0;
  const resolvedPackages = new Map<string, string>();
  let hasModules = false;
  let demand: Set<string> | undefined;
  const pending = new Map<string, { depth: number; link: boolean }>();
  function include(path: string, bytes: Uint8Array) {
    if (demand && path.endsWith('/package.json') && !includeTransitive(bytes, demand))
      demand = undefined;
  }
  async function packageLink(physical: string, logical: string, depth: number, volume: string) {
    const name = logical.split('node_modules/').at(-1)!;
    if (!/^(?:@[\w.-]+\/)?[\w.-]+$/u.test(name)) throw Error('project_link_invalid');
    const link = join(root.canonical, physical);
    const raw = await readlink(link);
    const path = relative(root.canonical, resolve(dirname(link), raw))
      .split(sep)
      .join('/');
    const match = /^node_modules\/\.pnpm\/([^/]+)\/node_modules\/(.+)$/u.exec(path);
    if (!match || !segment.test(match[1]!) || !match[1]!.includes('@') || match[2] !== name)
      throw Error('project_link_invalid');
    resolvedPackages.set(logical, path);
    if (visiting.has(path)) return;
    visiting.add(path);
    try {
      await walk(path, depth, volume, logical);
      if (!result.has(logical + '/package.json')) throw Error('project_link_invalid');
      const peers = path.slice(0, -name.length - 1);
      await walk(peers, depth + 1, volume, logical + '/node_modules', true);
      if ((await readlink(link)) !== raw) throw Error('project_link_changed');
    } finally {
      visiting.delete(path);
    }
  }
  async function walk(dir: string, depth: number, volume: string, dest = dir, peers = false) {
    if (depth > 32) throw Error('project_view_limit');
    signal.throwIfAborted();
    const listing = files.projectEntries(dir);
    for (let offset = 0; offset < listing.length; offset += 200) {
      signal.throwIfAborted();
      const siblings: string[] = [];
      for (const item of listing.slice(offset, offset + 200)) {
        if (++entries > 30000) throw Error('project_view_limit');
        const name = item.name;
        if (!segment.test(name)) continue;
        const physical = dir ? dir + '/' + name : name;
        const path = dest ? dest + '/' + name : name;
        if (path.split('/').length > 33) throw Error('project_view_limit');
        const dep = path === 'node_modules' || path.startsWith('node_modules/');
        if (dep && !dependencies) continue;
        if (entry && path === 'node_modules' && item.kind === 'directory') {
          hasModules = true;
          continue;
        }
        if (
          entry &&
          (dir === 'node_modules' || /^node_modules\/@[^/]+$/u.test(dir)) &&
          (item.kind === 'directory' || item.kind === 'symlink') &&
          !(item.kind === 'directory' && dir === 'node_modules' && name.startsWith('@'))
        ) {
          pending.set(path.slice('node_modules/'.length), {
            depth: depth + 1,
            link: item.kind === 'symlink',
          });
          continue;
        }
        if (dep && item.kind === 'symlink') {
          await packageLink(physical, path, depth + 1, volume);
          continue;
        }
        if (peers) {
          if (item.kind === 'directory' && name.startsWith('@'))
            await walk(physical, depth + 1, volume, path, true);
          continue;
        }
        if (item.kind === 'directory') {
          if (!dep && ['dist', 'coverage', 'out', 'build', 'venv'].includes(name)) continue;
          await walk(physical, depth + 1, volume, path);
          continue;
        }
        if (nextDev && (path === swc || path === 'node_modules/next/' + swc)) {
          if (compiler || item.kind !== 'file' || result.size >= 12000)
            throw Error('project_compiler_invalid');
          const file = await files.readBytes(physical, { maxBytes: 192 * 1024 * 1024, signal });
          if (file.baseline.device !== volume) throw Error('project_compiler_invalid');
          result.set(path, file.bytes);
          compiler = true;
          continue;
        }
        if (
          !/\.(?:[cm]?js|jsx|tsx?|css|html|json)$/iu.test(name) &&
          !(
            dep &&
            /(?:^|\/)node_modules\/@rollup\/rollup-[\w-]+\/rollup[.][\w-]+[.]node$/u.test(path)
          )
        )
          continue;
        if (name === 'package-lock.json') continue;
        if (
          name.endsWith('.d.ts') &&
          !(nextDev && /^node_modules\/@types\/(?:node|react)\/index\.d\.ts$/u.test(path))
        )
          continue;
        if (item.kind !== 'file') throw Error('project_view_invalid');
        if (dep) {
          const bytes = captured.get(physical);
          if (bytes) {
            if (result.has(path)) throw Error('project_package_conflict');
            size += bytes.length;
            if (size > budget || result.size >= 12000) throw Error('project_view_limit');
            result.set(path, bytes);
            include(path, bytes);
            reusedFiles++;
            reusedBytes += bytes.length;
          } else siblings.push(name);
          continue;
        }
        const { bytes, baseline } = await files.readBytes(physical, {
          maxBytes: 12 * 1024 * 1024,
          signal,
        });
        size += bytes.length;
        if (size > budget || result.size >= 12000 || baseline.device !== volume)
          throw Error('project_view_limit');
        if (result.has(path)) throw Error('project_package_conflict');
        result.set(path, bytes);
        digest.update(path).update('\0').update(Buffer.from(baseline.hash, 'hex'));
      }
      if (siblings.length) {
        if (result.size + siblings.length > 12000) throw Error('project_view_limit');
        const batch = await files.readSiblings(dir, siblings, signal, budget - size);
        for (const [i, file] of batch.entries()) {
          const path = dest + '/' + siblings[i]!;
          if (result.has(path) || file.baseline.device !== volume)
            throw Error('project_package_conflict');
          size += file.bytes.length;
          result.set(path, file.bytes);
          include(path, file.bytes);
          if (dir.startsWith('node_modules/.pnpm/'))
            captured.set(dir + '/' + siblings[i]!, file.bytes);
        }
      }
    }
  }
  try {
    const identity = await files.inspectRootIdentity!();
    await walk('', 0, identity.device);
    if (entry && hasModules) {
      demand = dependencyDemand(result, entry);
      await walk('node_modules', 1, identity.device);
      // Entries come only from the pinned listing. A declaration cannot
      // invent a path. New transitive names extend the same work queue.
      const load = async (name: string) => {
        const pkg = pending.get(name);
        if (!pkg) return;
        pending.delete(name);
        const path = 'node_modules/' + name;
        if (pkg.link) await packageLink(path, path, pkg.depth, identity.device);
        else await walk(path, pkg.depth, identity.device);
      };
      if (demand)
        for (const name of demand) {
          await load(name);
          if (!demand) break;
        }
      if (!demand) for (const name of pending.keys()) await load(name);
    }
    if (nextDev === true && !compiler) throw Error('project_compiler_missing');
    // Identical peer links must resolve to one module instance (React hooks).
    // Only collapse a link when the nearest installed ancestor is identical.
    const redundant = new Set<string>();
    for (const [logical, physical] of resolvedPackages) {
      const parts = logical.split('/node_modules/');
      const name = parts.pop()!;
      while (parts.length) {
        parts.pop();
        const peer = parts.length
          ? parts.join('/node_modules/') + '/node_modules/' + name
          : 'node_modules/' + name;
        if (resolvedPackages.get(peer) === physical) redundant.add(logical);
        if (resolvedPackages.has(peer) || result.has(peer + '/package.json')) break;
      }
    }
    if (redundant.size)
      for (const path of result.keys()) {
        let parent = path;
        while (parent.includes('/')) {
          parent = parent.slice(0, parent.lastIndexOf('/'));
          if (redundant.has(parent)) {
            result.delete(path);
            break;
          }
        }
      }
  } finally {
    await files.close();
  }
  signal.throwIfAborted();
  snapshot?.commit();
  if (snapshot) bindProjectScope(result, snapshot.key);
  if (snapshot) measurements.set(result, { ...snapshot.metrics, copiedBytes: 0, copiedFiles: 0 });
  return {
    files: result,
    digest: digest.digest('hex'),
    compiler,
    reusedFiles,
    reusedBytes,
    metrics: snapshot?.metrics,
  };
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
  transferred(project);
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
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length >= 256 * 1024) {
      parts.push(head, name);
      length += 8 + name.length;
      await flush();
      // Avoid copying an entire compiler binary into a second pipe buffer.
      for (let start = 0; start < view.length; start += 1024 * 1024) {
        signal.throwIfAborted();
        await write(view.subarray(start, start + 1024 * 1024));
      }
      continue;
    }
    parts.push(head, name, view);
    length += 8 + name.length + bytes.length;
    if (length >= 256 * 1024) await flush();
  }
  if (length) await flush();
  transferred(project);
}
