import type { IpcMain, WebContents } from 'electron';

type Listener = Parameters<IpcMain['on']>[1];
type Handler = Parameters<IpcMain['handle']>[1];

export type NativeModalIpc = {
  on(channel: string, listener: Listener): unknown;
  off(channel: string, listener: Listener): unknown;
  handle(channel: string, handler: Handler): void;
  removeHandler(channel: string): void;
};

/** Modal messages are dispatched only inside the owning Root and its overlay surfaces. */
export function createNativeModalIpc(root: WebContents) {
  const scopes = new Set<IpcMain>([root.ipc]);
  const listeners = new Map<string, Set<Listener>>();
  const handlers = new Map<string, Handler>();
  const ipc: NativeModalIpc = {
    on(channel, listener) {
      const values = listeners.get(channel) ?? new Set();
      values.add(listener);
      listeners.set(channel, values);
      for (const scope of scopes) scope.on(channel, listener);
    },
    off(channel, listener) {
      listeners.get(channel)?.delete(listener);
      for (const scope of scopes) scope.off(channel, listener);
    },
    handle(channel, handler) {
      if (handlers.has(channel)) throw Error('native_modal_handler_exists');
      handlers.set(channel, handler);
      for (const scope of scopes) scope.handle(channel, handler);
    },
    removeHandler(channel) {
      if (handlers.delete(channel)) for (const scope of scopes) scope.removeHandler(channel);
    },
  };
  return {
    ipc,
    add(contents: WebContents) {
      const scope = contents.ipc;
      scopes.add(scope);
      for (const [channel, values] of listeners)
        for (const listener of values) scope.on(channel, listener);
      for (const [channel, handler] of handlers) scope.handle(channel, handler);
      contents.once('destroyed', () => scopes.delete(scope));
    },
  };
}
