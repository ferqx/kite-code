export const nativePlanModeChannel = 'kite:native:plan-mode';

export type NativePlanModeReply = { ok: true; active: boolean } | { ok: false; code: string };

export interface NativePlanModeBridge {
  readPlanMode(storeId: string, sessionId: string): Promise<boolean>;
  rememberPlanMode(storeId: string, sessionId: string, active: boolean): Promise<void>;
}

const key = (storeId: string, sessionId: string) =>
  `kite.desktop.plan-mode.${JSON.stringify([storeId, sessionId])}`;

export async function readPlanMode(storeId: string, sessionId: string) {
  const host = window.kiteNative;
  return host?.readPlanMode
    ? host.readPlanMode(storeId, sessionId)
    : window.localStorage.getItem(key(storeId, sessionId)) === 'true';
}

export async function rememberPlanMode(storeId: string, sessionId: string, active: boolean) {
  const host = window.kiteNative;
  if (host?.rememberPlanMode) await host.rememberPlanMode(storeId, sessionId, active);
  else window.localStorage.setItem(key(storeId, sessionId), String(active));
}
