import type { PermissionSubmission } from './controller';

// Keep every unresolved receipt queryable. Only writes to the selected
// authority interfere with a new permission observation or choice.
export function pendingPermissionFor(
  row: PermissionSubmission,
  view:
    | {
        storeId: string;
        session: { id: string; rootSessionId?: string | null; workspaceId: string };
      }
    | undefined,
) {
  if (!['saved', 'submitting', 'unknown'].includes(row.phase)) return false;
  if (!view) return true;
  if (row.intent.expectedStoreId !== view.storeId) return false;
  if (row.kind === 'workspace.trust') return row.workspaceId === view.session.workspaceId;
  return (
    ('makeDefault' in row.intent && row.intent.makeDefault) ||
    row.rootSessionId === (view.session.rootSessionId ?? view.session.id)
  );
}

/**
 * A frequent state frame reports current operation status, not the historical
 * command journal. Every unresolved operation is still observable; completed
 * operations contribute only the most recent status of each selected kind.
 */
export function currentOperationStatuses<T extends { kind: string }>(
  rows: readonly T[],
  unresolved: (row: T) => boolean,
  selected: (row: T) => boolean,
  explicitlyRead?: (row: T) => boolean,
): T[] {
  const latest = new Map<string, T>();
  for (const row of rows) if (!unresolved(row) && selected(row)) latest.set(row.kind, row);
  return rows.filter(
    (row) => unresolved(row) || latest.get(row.kind) === row || explicitlyRead?.(row),
  );
}

/** Run configuration is authoritative history, not operation status. */
export function operationRunStatus<T extends { configuration?: unknown }>(run: T) {
  const { configuration: _history, ...status } = run;
  return status;
}
