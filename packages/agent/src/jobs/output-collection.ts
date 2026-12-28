import { type JobContext, JobStartError } from '../extensions';
import type { PreparedShellOutputDirectory } from '../output-files';
import { type LaunchIdentity, verifyLaunchIdentities } from './launch-identity';

/** Selected by the host after dispatch authorization, before rewriting the helper argv. */
export type DocumentPublication =
  | { kind: 'stage'; source: string }
  | { kind: 'publish'; name: string };

/** Host-only durable allocation. A resolved preparation transfers directory cleanup ownership. */
export interface ShellOutputCollection {
  /** Same exact selector and standalone command checked before materializing the Job input. */
  isSessionDocumentRead?(command: string): boolean;
  prepare(
    context: JobContext,
    runtimeTemp: LaunchIdentity,
    command?: string,
    publication?: DocumentPublication,
  ): Promise<PreparedShellOutputDirectory>;
}

export class ShellOutputPreparationCleanupError extends Error {
  readonly preparationError: unknown;
  readonly cleanupError: unknown;
  constructor(preparationError: unknown, cleanupError: unknown) {
    super('shell_output_preparation_cleanup_unknown', { cause: cleanupError });
    this.preparationError = preparationError;
    this.cleanupError = cleanupError;
  }
}

export async function prepareShellOutputCollection(
  collection: ShellOutputCollection,
  context: JobContext,
  launch: {
    scratch?: { check?: (signal: AbortSignal) => Promise<void> };
    runtimeTemp: LaunchIdentity;
    cleanup(): void | Promise<void>;
  },
  command?: string,
) {
  try {
    context.signal.throwIfAborted();
    await launch.scratch?.check?.(context.signal);
    if (command) verifyLaunchIdentities([launch.runtimeTemp]);
    context.signal.throwIfAborted();
    // Do not check cancellation after this await: registration transfers cleanup
    // even if the producer is cancelled or cannot subsequently spawn.
    return await collection.prepare(context, launch.runtimeTemp, command);
  } catch (error) {
    try {
      await launch.cleanup();
    } catch (cleanupError) {
      throw new ShellOutputPreparationCleanupError(error, cleanupError);
    }
    throw new JobStartError(
      undefined,
      error instanceof Error &&
        [
          'shell_scratch_capacity_exceeded',
          'session_document_not_found',
          'session_document_mismatch',
          'document_version_conflict',
          'document_source_unavailable',
          'document_origin_unverified',
          'document_workspace_changed',
        ].includes(error.message)
        ? error.message
        : 'shell_output_preparation_failed',
    );
  }
}
