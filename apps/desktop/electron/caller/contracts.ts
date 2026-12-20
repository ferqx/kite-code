import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Workspace } from '@kite-ai/client';
import type { NativeCallerCommandRequest, NativeDirectory } from '../../src/native-bridge';
import type { UploadedPreviewRequestSource } from '../uploaded-file-preview';

export type PreviewRequestInputs = { image?: Buffer; upload?: UploadedPreviewRequestSource };

export const commandsWithoutWorkspace = new Set<NativeCallerCommandRequest['kind']>([
  'run.start',
  'input.follow_up',
  'input.steer',
  'command.cancel',
  'execution.cancel',
]);

export async function observeProjectRoot(
  workspace: Workspace,
): Promise<NativeDirectory['workspaces'][number]> {
  try {
    if (!(await stat(fileURLToPath(workspace.rootUri))).isDirectory())
      return { ...workspace, rootUnavailable: true };
  } catch (error) {
    if (
      ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')
    )
      return { ...workspace, rootUnavailable: true };
  }
  return workspace;
}

/** Share this allocator across replacement Callers owned by the same Main. */
export function createNativeCallerGenerationOwner(): () => number {
  let generation = 0;
  return () => ++generation;
}

// These Store events update only the Execution record. Run and interaction
// transitions have their own events and still refresh the directory.
export const executionOnlyChanges = new Set([
  'execution.planned',
  'execution.dispatching',
  'execution.running',
]);
