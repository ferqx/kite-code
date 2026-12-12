import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type AgentClient, ClientError } from '@kite-ai/client';
import {
  isProjectlessWorkspace,
  legacyProjectlessWorkspaceId,
  projectlessWorkspaceLabel,
  sharedProjectlessWorkspaceId,
} from '../src/native-projectless';

export async function registerProjectlessWorkspace(
  client: Pick<AgentClient, 'listAllWorkspaces' | 'createWorkspace'>,
  root: string,
  {
    sessionId,
    workspaceId,
    expectedStoreId,
  }: { sessionId: string; workspaceId: string; expectedStoreId: string },
  check: () => void,
) {
  const shared = workspaceId === sharedProjectlessWorkspaceId;
  if (
    !shared &&
    (!isProjectlessWorkspace(workspaceId) ||
      workspaceId !== legacyProjectlessWorkspaceId(sessionId))
  )
    throw new ClientError('projectless_workspace_unavailable');
  check();
  const registered = await client.listAllWorkspaces();
  check();
  const existing = registered.find(({ id }) => id === workspaceId);
  if (!existing) {
    if (!shared) throw new ClientError('projectless_workspace_unavailable');
    await mkdir(root, { recursive: true, mode: 0o700 });
  }
  const parent = await realpath(dirname(root));
  const physicalRoot = await realpath(root);
  if (!(await lstat(root)).isDirectory() || physicalRoot !== join(parent, 'projectless'))
    throw new Error('invalid projectless root');
  const path = join(physicalRoot, shared ? 'shared' : sessionId);
  const rootUri = pathToFileURL(path).href;
  if (
    (existing && existing.rootUri !== rootUri) ||
    registered.some((row) => row.rootUri === rootUri && row.id !== workspaceId)
  )
    throw new Error('projectless workspace identity conflict');
  if (!existing)
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path)
    throw new Error('invalid projectless directory');
  check();
  if (existing) return;
  try {
    const workspace = await client.createWorkspace({
      expectedStoreId,
      id: workspaceId,
      rootUri,
      name: projectlessWorkspaceLabel,
    });
    check();
    if (workspace.id !== workspaceId || workspace.rootUri !== rootUri)
      throw new ClientError('projectless_workspace_unavailable');
  } catch (error) {
    // A simultaneous first send or scheduled run may have registered the same directory.
    check();
    const current = await client.listAllWorkspaces();
    check();
    if (!current.some((workspace) => workspace.id === workspaceId && workspace.rootUri === rootUri))
      throw error;
  }
}
