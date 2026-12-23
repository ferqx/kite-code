import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultWindowsPathSecurity } from '../platform/windows-path-security';
import { createProjectFiles } from '../tools/files';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTemp,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';
import type { NodeProject } from './node-project';

type Slot = { root: LaunchIdentity; id: string; key: string };
const scopes = new WeakMap<NodeProject, string>();
export function bindProjectScope(project: NodeProject, key: string) {
  scopes.set(project, key);
}
export function inheritScope(selected: NodeProject, project: NodeProject) {
  const key = scopes.get(project);
  if (key) scopes.set(selected, key);
}
function exclusiveSlot(prefix: string) {
  let idle: Slot | undefined;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleanupFailure: unknown;
  function take() {
    const slot = idle;
    idle = undefined;
    clearTimeout(timer);
    process.off('exit', dispose);
    return slot;
  }
  function dispose() {
    const slot = take();
    if (slot) removeRuntimeTemp(slot.root);
  }
  async function clear() {
    const slot = take();
    if (slot) await removeRuntimeTempAsync(slot.root);
    if (cleanupFailure) throw cleanupFailure;
  }

  async function checkout(key: string, signal: AbortSignal) {
    if (busy || cleanupFailure) return;
    busy = true;
    let slot = take();
    try {
      if (slot && slot.key !== key) {
        await removeRuntimeTempAsync(slot.root);
        slot = undefined;
      }
      signal.throwIfAborted();
      const hit = !!slot;
      if (!slot) {
        const id = randomBytes(16).toString('hex');
        const dir = join(realpathSync.native(tmpdir()), prefix + id);
        if (process.platform === 'win32') defaultWindowsPathSecurity()!.createDirectory(dir, true);
        else mkdirSync(dir, { mode: 0o700 });
        slot = { root: launchIdentity(dir), id, key };
      }
      const current = slot;
      verifyLaunchIdentities([current.root]);
      defaultWindowsPathSecurity()?.verifyDirectory(current.root.canonical);
      let ended = false;
      return {
        root: current.root,
        id: current.id,
        hit,
        async finish(ok: boolean) {
          if (ended) return;
          ended = true;
          try {
            if (!ok) await removeRuntimeTempAsync(current.root);
            else {
              verifyLaunchIdentities([current.root]);
              defaultWindowsPathSecurity()?.verifyDirectory(current.root.canonical);
              idle = current;
              process.once('exit', dispose);
              timer = setTimeout(() => {
                void clear().catch((error) => {
                  cleanupFailure = error;
                });
              }, 90000);
              timer.unref();
            }
          } finally {
            busy = false;
          }
        },
      };
    } catch (error) {
      busy = false;
      if (slot) await removeRuntimeTempAsync(slot.root);
      throw error;
    }
  }

  return { checkout, clear };
}
const deps = exclusiveSlot('kite-deps-');
const runtimes = exclusiveSlot('kite-runtime-');
export async function releaseIdleProject() {
  try {
    await deps.clear();
  } finally {
    await runtimes.clear();
  }
}
export function checkoutRuntime(project: NodeProject, digest: string | null, signal: AbortSignal) {
  const key = scopes.get(project);
  return key && digest ? runtimes.checkout(key + ':' + digest, signal) : undefined;
}
// One bounded lease. The runner moves the private directory, never a link
// to the install tree. Busy and unscoped calls use fresh private copies.
export async function checkoutProject(project: NodeProject, signal: AbortSignal) {
  const scope = scopes.get(project);
  if (!scope || project.size < 128) return;
  const records: string[] = [];
  const sources: NodeProject = new Map();
  let bytes = 0;
  for (const [name, data] of project) {
    if (!name.startsWith('node_modules/')) {
      if (/^node_modules(?:\/|$)/iu.test(name)) return;
      sources.set(name, data);
      continue;
    }
    if (data.length > 12 * 1024 * 1024 || name.endsWith('.node')) return;
    bytes += data.length;
    records.push(
      Buffer.from(name.slice(13)).toString('hex') +
        ':' +
        createHash('sha256').update(data).digest('hex') +
        '\n',
    );
  }
  if (records.length < 128 || !sources.size || bytes > 128 * 1024 * 1024) return;
  signal.throwIfAborted();
  const digest = createHash('sha256').update(records.sort().join('')).digest('hex');
  const key = scope + ':' + digest;

  const slot = await deps.checkout(key, signal);
  if (!slot) return;
  return {
    ...slot,
    request: { id: slot.id, digest, hit: slot.hit, count: records.length, bytes },
    files: slot.hit ? sources : project,
  };
}
// Verify the moved copy through the ordinary Rust Files owner, never through
// ambient paths. An unexpected entry is rejected before reading its content.
async function verifyMovedTree(dir: LaunchIdentity, project: NodeProject, signal: AbortSignal) {
  const files = createProjectFiles(
    {
      root: dir.canonical,
      expectedRootIdentity: { dev: dir.device, ino: dir.inode },
      strictReads: true,
      protectReads: true,
    },
    true,
  );
  const expected = new Set([...project.keys()].filter((p) => p.startsWith('node_modules/')));
  const parents = new Set<string>();
  for (const name of expected) {
    let part = name;
    while (part.includes('/')) {
      part = part.slice(0, part.lastIndexOf('/'));
      parents.add(part);
    }
  }
  const pending = ['node_modules'];
  try {
    while (pending.length) {
      signal.throwIfAborted();
      const folder = pending.pop()!;
      const names: string[] = [];
      const entries = files.projectEntries(folder);
      if (!entries.length) throw Error('project_store_invalid');
      for (const entry of entries) {
        const path = folder + '/' + entry.name;
        if (entry.kind === 'directory' && parents.delete(path)) pending.push(path);
        else if (entry.kind === 'file' && expected.delete(path)) names.push(entry.name);
        else throw Error('project_store_invalid');
      }
      for (let i = 0; i < names.length; i += 32) {
        const batch = names.slice(i, i + 32);
        const max = batch.reduce(
          (total, name) => total + project.get(folder + '/' + name)!.length,
          0,
        );
        const leaves = await files.readSiblings(folder, batch, signal, max);
        if (leaves.length !== batch.length) throw Error('project_store_invalid');
        for (const leaf of leaves)
          if (Buffer.compare(leaf.bytes, project.get(leaf.path)!) !== 0)
            throw Error('project_store_invalid');
      }
    }
    if (expected.size) throw Error('project_store_invalid');
  } finally {
    await files.close();
  }
}
export async function macProjectLease(
  dir: LaunchIdentity,
  project: NodeProject,
  signal: AbortSignal,
) {
  const lease = await checkoutProject(project, signal);
  if (!lease) return;
  const live = join(dir.canonical, 'node_modules');
  const saved = join(lease.root.canonical, 'node_modules');
  if (lease.request.hit) {
    try {
      await rename(saved, live);
      await verifyMovedTree(dir, project, signal);
    } catch (error) {
      await lease.finish(false);
      throw error;
    }
  }
  return {
    ...lease,
    async finish(ok: boolean) {
      let moved = false;
      try {
        if (ok) {
          verifyLaunchIdentities([lease.root, dir]);
          await rename(live, saved);
          moved = true;
        }
      } finally {
        await lease.finish(moved);
      }
    },
  };
}
