import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClientError } from '@kite-ai/client';
import type { NativeDirectory, NativeRequest } from '../../src/native-bridge';
import { isProjectlessWorkspace } from '../../src/native-projectless';
import type { ProjectSkills } from '../../src/skills-bridge';
import type { NativeCaller } from './core';

type Workspace = NativeDirectory['workspaces'][number];
type Cached = { verifying?: boolean; stamp?: string; group?: ProjectSkills; checked?: number };
const caches = new WeakMap<NativeCaller, Map<string, Cached>>();

async function configurationStamp(root: string) {
  try {
    const uri = new URL(root);
    if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost')) return;
    const directory = join(fileURLToPath(uri), '.kite-code');
    if (!(await lstat(directory)).isDirectory()) return;
    const stamps = await Promise.all(
      ['kite-code.jsonc', 'skills'].map(async (name) => {
        const info = await lstat(join(directory, name), { bigint: true }).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
        return info ? [info.ino, info.ctimeNs, info.mtimeNs, info.size].join('/') : 'absent';
      }),
    );
    return stamps.join('|');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
  }
  return undefined;
}

export async function listProjectSkills(
  caller: NativeCaller,
  request: Extract<NativeRequest, { method: 'settings.skills.projects' }>,
) {
  const { generation, expectedStoreId: storeId, refreshWorkspace } = request;
  const check = () => {
    caller.assertGeneration(generation);
    if (
      caller.directoryUnavailable ||
      caller.observationUnavailable ||
      caller.directory?.storeId !== storeId ||
      caller.client.serverInfo?.storeId !== storeId
    )
      throw new ClientError('native_generation_changed');
    return caller.directory;
  };
  const roots = check().workspaces.filter(
    (w) => !w.rootUnavailable && !isProjectlessWorkspace(w.id),
  );
  const key = (w: Workspace) => JSON.stringify([generation, storeId, w.id, w.rootUri]);
  const cache = caches.get(caller) ?? new Map<string, Cached>();
  caches.set(caller, cache);
  const live = new Set(roots.map(key));
  for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
  const targets = refreshWorkspace ? roots.filter((w) => w.id === refreshWorkspace) : roots;
  if (refreshWorkspace && !targets.length) throw new ClientError('native_generation_changed');

  async function read(w: Workspace) {
    const id = key(w);
    const previous = cache.get(id);
    if (!refreshWorkspace && previous?.verifying) return;
    const record: Cached = { group: previous?.group, verifying: !!refreshWorkspace };
    cache.set(id, record);
    const stamp = await configurationStamp(w.rootUri);
    if (cache.get(id) !== record) return;
    // Periodically revalidate on activity even for edits confined to SKILL.md.
    if (
      !refreshWorkspace &&
      !request.force &&
      stamp &&
      stamp === previous?.stamp &&
      previous.checked &&
      Date.now() - previous.checked < 60000
    ) {
      cache.set(id, previous);
      return;
    }
    try {
      const page = await caller.client.listAllSkills(w.id, {
        storeId,
        signal: AbortSignal.timeout(8000),
      });
      if (page.availability !== 'available') throw new ClientError('skill_catalogue_unavailable');
      const entries = page.entries.flatMap((item) =>
        item.source?.scope === 'project' &&
        ((item.enabled && item.state === 'available') || item.state === 'disabled')
          ? [
              {
                id: item.id,
                name: item.name || item.id,
                detail: item.description ?? undefined,
                enabled: item.enabled,
              },
            ]
          : [],
      );
      record.group = { id: w.id, name: w.name, revision: page.revision, entries };
      record.stamp = stamp;
      record.checked = Date.now();
    } catch (error) {
      if (
        error instanceof ClientError &&
        (error.status === 401 ||
          error.status === 403 ||
          error.status === 404 ||
          [
            'workspace_untrusted',
            'workspace_not_found',
            'permission_controls_unavailable',
            'store_identity_mismatch',
          ].includes(error.code))
      )
        record.group = undefined;
      if (refreshWorkspace) throw error;
    } finally {
      record.verifying = false;
    }
  }
  let next = 0;
  // On Windows the catalogue reads share the local Service with interactive
  // session pages. Keep only one background scan ahead of a sidebar click.
  const concurrency = process.platform === 'win32' ? 1 : 4;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
      while (next < targets.length) {
        check();
        await read(targets[next++]!);
      }
    }),
  );
  const current = check().workspaces;
  const projects = targets.flatMap((w) => {
    const registered = current.find((item) => key(item) === key(w) && !item.rootUnavailable);
    const group = cache.get(key(w))?.group;
    if (refreshWorkspace && (!registered || !group))
      throw new ClientError('skill_catalogue_changed');
    return registered && group?.entries.length
      ? [{ ...group, name: caller.workspaceDisplayNames.get(w.id) ?? registered.name }]
      : [];
  });
  return { kind: request.method, projects };
}
