export const updateChannel = 'kite:desktop:update';
export const updateEvent = 'kite:desktop:update-state';
export type UpdateState =
  | { phase: 'idle' }
  | {
      phase: 'downloading' | 'verifying' | 'opening';
      version: string;
      bytes: number;
      total: number;
    }
  | { phase: 'available' | 'ready' | 'failed' | 'preparing' | 'quitting'; version: string };
export interface DesktopUpdateBridge {
  watchUpdate(listener: (state: UpdateState) => void): () => void;
  updateKite(): Promise<void>;
}
