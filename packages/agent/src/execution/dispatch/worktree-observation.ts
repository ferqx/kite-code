import { dirname, isAbsolute } from 'node:path';
import type { ContextSources } from '../../context';
import type { ToolResult } from '../../extensions';

export function captureWorktreeObservation(
  sources: ContextSources | undefined,
  definitionId: string,
  result: ToolResult,
) {
  const details = result.details;
  if (!details || typeof details !== 'object' || Array.isArray(details)) return;
  let directory: string;
  let created = false;
  if (definitionId === 'shell.command') {
    if (
      !['succeeded', 'failed'].includes(result.outcome) ||
      typeof details.executionCwd !== 'string' ||
      !Number.isSafeInteger(details.exitCode)
    )
      return;
    directory = details.executionCwd;
  } else if (result.outcome === 'succeeded' && definitionId === 'git.worktree') {
    if (
      details.action !== 'create' ||
      details.mutation !== 'completed' ||
      typeof details.path !== 'string'
    )
      return;
    directory = details.path;
    created = true;
  } else if (
    result.outcome === 'succeeded' &&
    ['files.write', 'files.edit'].includes(definitionId)
  ) {
    const change = details.fileChange ?? details.fileOutput;
    if (
      !change ||
      typeof change !== 'object' ||
      Array.isArray(change) ||
      typeof change.path !== 'string' ||
      !isAbsolute(change.path)
    )
      return;
    directory = dirname(change.path);
  } else return;
  return captureCheckoutIdentity(sources, directory, created);
}

export function captureCheckoutIdentity(
  sources: ContextSources | undefined,
  directory: string,
  created = false,
) {
  if (!isAbsolute(directory)) return;
  try {
    return sources?.verifyWorktreeActivity?.(directory, created)?.checkoutIdentity;
  } catch {
    // Evidence is optional and must never change execution settlement.
    return;
  }
}
