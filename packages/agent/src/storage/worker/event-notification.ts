/** A wakeup carries no data or cursor authority. Consumers replay the committed WAL. */
export function storeEventNotificationName(storeId: string) {
  return `kite-store-committed:${storeId}`;
}
