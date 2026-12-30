import { writeSync } from 'node:fs';
import { createConnection } from 'node:net';

/** The updater listens on a private inherited pipe for this specific launch.
 * Neither a created process nor the startup frame alone proves a usable desktop. */
export function updateReadiness(token: string | undefined, send: (message: string) => void) {
  let presented = false;
  let connected = false;
  let sent = false;
  return (milestone: 'window' | 'service') => {
    if (sent || !token || !/^[a-f0-9]{32}$/u.test(token)) return;
    if (milestone === 'window') presented = true;
    if (milestone === 'service') connected = true;
    if (!presented || !connected) return;
    sent = true;
    send(`KITE_UPDATE_READY ${token}\n`);
  };
}

export function nativeUpdateReadiness() {
  const token = process.env.KITE_DESKTOP_UPDATE_TRIAL;
  delete process.env.KITE_DESKTOP_UPDATE_TRIAL;
  const report = updateReadiness(token, (message) => {
    if (process.platform === 'win32') {
      // Chromium may replace the inherited stdout of a GUI subsystem process.
      const socket = createConnection(String.raw`\\.\pipe\kite-update-${token}`);
      socket.on('error', () => socket.destroy());
      socket.setTimeout(10000, () => socket.destroy());
      socket.once('connect', () => socket.write(message));
      socket.unref();
      return;
    }
    try {
      writeSync(1, message);
    } catch {
      // The monitor may have stopped. Never turn a lost receipt into a client crash.
    }
  });
  return Object.assign(report, { trial: !!token && /^[a-f0-9]{32}$/u.test(token) });
}
