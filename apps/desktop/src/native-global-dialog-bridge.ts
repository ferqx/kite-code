import type { DialogLanguage } from '@kite-ai/i18n/locale';
export const nativeGlobalDialogEventChannel = 'kite:native:global-dialog-event';
export const nativeGlobalDialogStateChannel = 'kite:native:global-dialog-state';
export const nativeGlobalDialogActiveChannel = 'kite:native:global-dialog-active';

export type NativeGlobalDialogContent = { language: DialogLanguage } & (
  | { kind: 'full-permission' }
  | { kind: 'library-removal'; label: string }
  | { kind: 'storage-chats' | 'storage-trees' | 'storage-linked-tree'; labels: string[] }
  | { kind: 'archive-deletion'; label: string }
  | { kind: 'branch-discard'; label: string }
  | { kind: 'workspace-removal'; label: string }
  | { kind: 'provider-removal'; label: string; modelCount: number }
);

export type NativeGlobalDialogState =
  | ({
      requestId: string;
      theme: 'light' | 'dark';
    } & NativeGlobalDialogContent)
  | null;

/** This view renders fixed application confirmations and returns decisions only. */
export interface NativeGlobalDialogBridge {
  watch(listener: (state: NativeGlobalDialogState) => void): () => void;
  ready(): void;
  presented(requestId: string): void;
  decide(requestId: string, confirmed: boolean, skipReminder?: true): void;
}

declare global {
  interface Window {
    kiteGlobalDialog?: NativeGlobalDialogBridge;
  }
}
