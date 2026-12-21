import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClientError } from '@kite-ai/client';
import type { NativeRequest, NativeResult } from '../../src/native-bridge';
import { isProjectlessWorkspace } from '../../src/native-projectless';
import type { NativeCaller } from './core';

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}
function location(root: string, value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('path' in value) ||
    typeof value.path !== 'string'
  )
    return;
  const path = resolve(root, value.path);
  return basename(path) === 'SKILL.md' ? dirname(path) : path;
}

async function inspect(root: string, folder: string, version: string | null, etag: string) {
  if (!version) throw new ClientError('skill_catalogue_changed');
  const directory = relative(root, folder);
  const changed = () => new ClientError('skill_catalogue_changed');
  if (
    (directory !== '' && !inside(root, folder)) ||
    directory.split(sep).some((part) => ['.git', 'node_modules'].includes(part.toLowerCase())) ||
    (await realpath(folder)) !== folder ||
    (await realpath(root)) !== root
  )
    throw changed();
  const stat = await lstat(folder, { bigint: true });
  const file = join(folder, 'SKILL.md');
  const doc = await lstat(file, { bigint: true });
  if (!stat.isDirectory() || !doc.isFile() || doc.nlink !== 1n || doc.size > 1048576n)
    throw changed();
  const handle = await open(file, 'r');
  try {
    const current = await handle.stat({ bigint: true });
    if (current.dev !== doc.dev || current.ino !== doc.ino || current.size !== doc.size)
      throw changed();
    const bytes = Buffer.alloc(Number(doc.size) + 1);
    if ((await handle.read(bytes)).bytesRead !== Number(doc.size)) throw changed();
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, -1));
    const digest = createHash('sha256').update(body).digest('hex');
    if (digest !== version) throw changed();
    const target = createHash('sha256')
      .update(
        JSON.stringify([
          folder,
          stat.dev.toString(),
          stat.ino.toString(),
          stat.mtimeNs.toString(),
          digest,
          etag,
        ]),
      )
      .digest('hex');
    return {
      kind: 'settings.skills.project.document' as const,
      body,
      folderLabel: directory || '.',
      target,
    };
  } finally {
    await handle.close();
  }
}

export async function projectSkill(
  caller: NativeCaller,
  request: Extract<
    NativeRequest,
    { method: 'settings.skills.project.document' | 'settings.skills.project.change' }
  >,
): Promise<NativeResult> {
  const { workspaceId, expectedStoreId: storeId, skillId, generation } = request;
  const rootUri = caller.directory?.workspaces.find((w) => w.id === workspaceId)?.rootUri;
  const check = () => {
    caller.assertGeneration(generation);
    if (
      caller.directoryUnavailable ||
      caller.observationUnavailable ||
      caller.directory?.storeId !== storeId ||
      caller.client.serverInfo?.storeId !== storeId ||
      isProjectlessWorkspace(workspaceId) ||
      !caller.directory.workspaces.some(
        (w) => w.id === workspaceId && w.rootUri === rootUri && !w.rootUnavailable,
      )
    )
      throw new ClientError('native_generation_changed');
  };
  check();
  const config = await caller.client.getConfiguration('workspace', { storeId, workspaceId });
  check();
  const raw = config.raw;
  const skills =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw.skillSources ?? []) : undefined;
  if (!Array.isArray(skills)) throw new ClientError('skill_catalogue_changed');
  const indices = skills.flatMap((skill, index) =>
    skill && typeof skill === 'object' && !Array.isArray(skill) && skill.id === skillId
      ? [index]
      : [],
  );
  const page = await caller.client.listAllSkills(workspaceId, { storeId });
  check();
  const entry = page.entries.find(
    (item) => item.id === skillId && item.source?.scope === 'project',
  );
  if (
    indices.length > 1 ||
    !entry ||
    page.availability !== 'available' ||
    page.revision !== request.revision ||
    !['available', 'disabled'].includes(entry.state)
  )
    throw new ClientError('skill_catalogue_changed');
  const root = fileURLToPath(rootUri!);
  const index = indices[0];
  const inferred = index === undefined;
  if (
    inferred &&
    (entry.source?.origin !== '.kite-code' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(skillId))
  )
    throw new ClientError('skill_catalogue_changed');
  const automatic = { id: skillId, path: `.kite-code/skills/${skillId}` };
  const folder = location(root, inferred ? automatic : skills[index]);
  if (!folder) throw new ClientError('skill_catalogue_changed');
  if (request.method === 'settings.skills.project.document') {
    const document = await inspect(root, folder, entry.version, config.etag);
    check();
    return document;
  }
  const { operation } = request;
  if (operation === 'remove') {
    if (
      !inside(root, folder) ||
      !caller.trashProjectSkill ||
      skills.some((other, i) => {
        const path = location(root, other);
        return (
          i !== index && path && (path === folder || inside(folder, path) || inside(path, folder))
        );
      }) ||
      caller.directory!.workspaces.some(
        (w) =>
          w.id !== workspaceId &&
          w.rootUri.startsWith('file:') &&
          (fileURLToPath(w.rootUri) === folder || inside(folder, fileURLToPath(w.rootUri))),
      )
    )
      throw new ClientError('skill_marketplace_unsafe_directory');
    if ((await inspect(root, folder, entry.version, config.etag)).target !== request.target)
      throw new ClientError('skill_catalogue_changed');
    check();
    if (inferred) {
      const current = await caller.client.getConfiguration('workspace', { storeId, workspaceId });
      if (
        current.etag !== config.etag ||
        (await inspect(root, folder, entry.version, current.etag)).target !== request.target
      )
        throw new ClientError('skill_catalogue_changed');
      check();
      await caller.trashProjectSkill(folder);
      caller.invalidatePromptReferences(false);
      return null;
    }
  }
  const path = ['skillSources', index ?? skills.length];
  const commandId = randomUUID();
  const reply = await caller.client
    .patchConfiguration('workspace', {
      commandId,
      expectedStoreId: storeId,
      workspaceId,
      ifMatch: config.etag,
      operations: [
        operation === 'remove'
          ? { kind: 'remove', path }
          : inferred
            ? { kind: 'set', path, value: { ...automatic, enabled: operation === 'enable' } }
            : { kind: 'set', path: [...path, 'enabled'], value: operation === 'enable' },
      ],
    })
    .catch(async (error) => {
      if (!(error instanceof ClientError) || error.code !== 'network_outcome_unknown') throw error;
      check();
      const receipt = await caller.client.getHostMutation(commandId, { storeId });
      if (
        receipt.kind !== 'config.patch' ||
        receipt.scope !== 'workspace' ||
        receipt.workspaceId !== workspaceId ||
        receipt.ifMatch !== config.etag
      )
        throw error;
      return receipt;
    });
  check();
  if (reply.state !== 'applied')
    throw new ClientError(
      reply.state === 'failed' ? 'configuration_conflict' : 'network_outcome_unknown',
    );

  caller.invalidatePromptReferences(false);
  if (operation === 'remove') {
    try {
      const after = await caller.client.getConfiguration('workspace', { storeId, workspaceId });
      if (!('etag' in reply.receipt) || after.etag !== reply.receipt.etag)
        throw new ClientError('configuration_conflict');
      if ((await inspect(root, folder, entry.version, config.etag)).target !== request.target)
        throw new ClientError('skill_catalogue_changed');
      check();
      await caller.trashProjectSkill!(folder);
    } catch {
      return { kind: 'settings.skills.project.retained' };
    }
  }
  return null;
}
