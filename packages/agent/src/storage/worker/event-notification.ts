/** Desktop writers send committed public changes. A null wakeup requests durable replay. */
export function storeEventNotificationName(storeId: string) {
  return `kite-store-committed:${storeId}`;
}
