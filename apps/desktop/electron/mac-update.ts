import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { PreparedUpdate } from './desktop-update';
import { type UpdateTarget, updateCommand } from './desktop-update-install';

// Keep one helper alive across draft saving. EOF without the explicit command
// (including a crash or a forced quit) only discards the prepared application.
export function prepareMacUpdate(
  target: Extract<UpdateTarget, { kind: 'macos' }>,
  path: string,
  version: string,
  hash: string,
): Promise<PreparedUpdate> {
  const { file, args } = updateCommand(target, path, version, hash, process.pid);
  const child = spawn(file, args, {
    cwd: '/',
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' },
  });
  return macUpdateHandoff(child);
}

// Never tell Main that installation has started just because stdin was writable.
export function macUpdateHandoff(
  child: ChildProcessByStdio<Writable, Readable, null>,
): Promise<PreparedUpdate> {
  return new Promise((resolve, reject) => {
    const ready = 'KITE_UPDATE_PREPARED\n',
      accepted = 'KITE_UPDATE_ACCEPTED\n';
    let state: 'preparing' | 'ready' | 'installing' | 'closed' = 'preparing';
    let data = '';
    let confirm: (() => void) | undefined;
    let failure: ((error: Error) => void) | undefined;
    let timer = setTimeout(fail, 5 * 60_000);
    function close() {
      if (state === 'closed') return;
      state = 'closed';
      clearTimeout(timer);
      child.stdin.destroy();
      child.stdout.destroy();
      child.unref();
    }
    function fail() {
      if (state === 'closed') return;
      const error = Error('mac_update_' + state + '_failed');
      close();
      if (failure) failure(error);
      else reject(error);
    }
    function install(): Promise<void> {
      if (state !== 'ready') return Promise.reject(Error('mac_update_helper_closed'));
      state = 'installing';
      return new Promise((accept, deny) => {
        confirm = accept;
        failure = deny;
        timer = setTimeout(fail, 10000);
        child.stdin.end('INSTALL\n');
      });
    }
    child.on('error', fail);
    child.once('exit', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    child.stdout.once('end', fail);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (state === 'closed') return;
      data += chunk;
      const expected = state === 'preparing' ? ready : accepted;
      if (state === 'ready' || !expected.startsWith(data)) return fail();
      if (data !== expected) return;
      clearTimeout(timer);
      data = '';
      if (state === 'preparing') {
        state = 'ready';
        resolve({ cancel: close, install });
      } else {
        close();
        confirm?.();
      }
    });
  });
}
