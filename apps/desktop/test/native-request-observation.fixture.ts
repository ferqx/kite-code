export type ObservedNativeRequest = {
  method: string;
  path: string;
  startup?: { operation?: string; expectedStoreId?: string };
};

/** The private startup-worktree transport uses POST for both lookups and mutations. */
export function isNativeRead(row: ObservedNativeRequest, storeId: string) {
  return (
    row.method === 'GET' ||
    (row.method === 'POST' &&
      row.path === '/internal/desktop/startup-worktree' &&
      row.startup?.operation === 'lookup' &&
      row.startup.expectedStoreId === storeId)
  );
}

/** Session selection can reconcile only the sessions the fixture actually opened. */
export function unexpectedSessionWrites<Row extends ObservedNativeRequest>(
  requests: readonly Row[],
  storeId: string,
  sessionIds: readonly string[],
) {
  const allowed = new Set(
    sessionIds.map((id) => `/v1/sessions/${encodeURIComponent(id)}/reconcile`),
  );
  return requests.filter(
    (row) => !isNativeRead(row, storeId) && !(row.method === 'POST' && allowed.has(row.path)),
  );
}
