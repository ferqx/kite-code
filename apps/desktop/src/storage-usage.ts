export const storageGroups = ['database', 'blobs', 'desktop', 'other'] as const;
export type StorageUsage = {
  kind: 'settings.storage';
  storeId: string;
  capacity: number;
  free: number;
  available: number;
  sizes: Record<(typeof storageGroups)[number], number>;
};

type Scope = { generation: number; expectedStoreId: string };
export type StorageRequest = Scope &
  (
    | { method: 'settings.storage.trees'; afterSeq: string }
    | { method: 'settings.storage.inspect'; commandId: string }
    | { method: 'settings.storage.deleteTrees'; targets: { id: string; fingerprint: string }[] }
    | { method: 'settings.storage.deleteChats'; revision: number; targets: { id: string }[] }
  );
export const treeStates = [
  'checking',
  'ready',
  'occupied',
  'dirty',
  'unavailable',
  'unknown',
] as const;
export type StorageTree = {
  commandId: string;
  path: string;
  status: (typeof treeStates)[number];
  fingerprint?: string;
};
export type StorageTreePage = {
  kind: 'settings.storage.trees';
  storeId: string;
  rows: StorageTree[];
  next?: string;
};
export type StorageDeletion = {
  kind: 'settings.storage.deletion';
  storeId: string;
  applied: string[];
  phase: 'applied' | 'unknown' | 'cancelled' | 'failed';
};
