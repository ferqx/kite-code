export type FileCheckStage = 'before-open' | 'after-open' | 'preflight' | 'publication';
type Stage = FileCheckStage | 'create' | 'format-read' | 'format-publish';
type ObjectKind =
  | 'profile-directory'
  | 'database'
  | 'wal'
  | 'shm'
  | 'marker'
  | 'marker-temp'
  | 'journal';

/** The Worker transfers causes, not the native stack. Never include a path, SID or caller text. */
export function observeOwnerCheck<T>(stage: Stage, object: ObjectKind, check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === 'windows_path_security_denied' &&
      error.cause instanceof Error &&
      error.cause.message === 'windows_acl_owner_mismatch' &&
      error.cause.cause === undefined &&
      Object.isExtensible(error.cause)
    ) {
      try {
        Object.defineProperty(error.cause, 'cause', {
          value: new Error(`sqlite_owner_check stage=${stage} object=${object}`),
          configurable: true,
        });
      } catch {
        // Diagnostics must never replace the original access denial.
      }
    }
    throw error;
  }
}
