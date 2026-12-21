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
