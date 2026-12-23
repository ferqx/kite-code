import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTemp,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';
import type { NodeProject } from './node-project';

type Slot = { root: LaunchIdentity; id: string; key: string };
let idle: Slot | undefined;
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let cleanupFailure: unknown;
const scopes = new WeakMap<NodeProject, string>();
export function bindProjectScope(project: NodeProject, key: string) {
  scopes.set(project, key);
}
export function inheritScope(selected: NodeProject, project: NodeProject) {
  const key = scopes.get(project);
  if (key) scopes.set(selected, key);
}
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
export async function releaseIdleProject() {
  const slot = take();
  if (slot) await removeRuntimeTempAsync(slot.root);
  if (cleanupFailure) throw cleanupFailure;
}

// One bounded lease. The runner moves the private directory, never a link
// to the install tree. Busy and unscoped calls use fresh private copies.
export async function checkoutProject(project: NodeProject, signal: AbortSignal) {
  const scope = scopes.get(project);
  if (!scope || busy || project.size < 128 || cleanupFailure) return;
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
      const dir = join(realpathSync.native(tmpdir()), 'kite-deps-' + id);
      mkdirSync(dir, { mode: 0o700 });
      slot = { root: launchIdentity(dir), id, key };
    }
    const current = slot;
    verifyLaunchIdentities([current.root]);
    let ended = false;
    return {
      request: { id: current.id, digest, hit, count: records.length, bytes },
      files: hit ? sources : project,
      async finish(ok: boolean) {
        if (ended) return;
        ended = true;
        try {
          if (!ok) await removeRuntimeTempAsync(current.root);
          else {
            verifyLaunchIdentities([current.root]);
            idle = current;
            process.once('exit', dispose);
            timer = setTimeout(() => {
              void releaseIdleProject().catch((error) => {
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
