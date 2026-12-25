import { expect, test } from 'bun:test';
import { channel } from 'node:diagnostics_channel';
import { spawnSupervisor, startPhase } from '../../../src/jobs/shell-start';

test('Shell retains the original exception locally and reports phase and errno', () => {
  const cause = Object.assign(Error('open /private/path'), { code: 'ENOENT' });
  const failures = channel('kite.shell.start.failure');
  const events: unknown[] = [];
  const record = (event: unknown) => {
    events.push(event);
  };
  failures.subscribe(record);
  try {
    const error = (() => {
      try {
        return startPhase('prepare', () => {
          throw cause;
        });
      } catch (error) {
        return error as Error;
      }
    })();
    expect(error.message).toBe('shell_prepare_enoent');
    expect(error.cause).toBe(cause);
    expect(events).toEqual([{ stage: 'prepare', cause }]);
  } finally {
    failures.unsubscribe(record);
  }
});

test('only a synchronous transient spawn failure is retried, once, unless cancelled', () => {
  for (const code of ['EAGAIN', 'EINTR', 'EACCES']) {
    const cause = Object.assign(Error('spawn'), { syscall: 'spawn /bin/sh', code });
    const controller = new AbortController();
    let calls = 0;
    const launch = () => {
      calls++;
      throw cause;
    };
    expect(() => spawnSupervisor(launch, controller.signal)).toThrow(cause);
    expect(calls).toBe(code === 'EACCES' ? 1 : 2);
    calls = 0;
    expect(() =>
      spawnSupervisor(() => {
        controller.abort();
        return launch();
      }, controller.signal),
    ).toThrow();
    expect(calls).toBe(1);
  }
});
