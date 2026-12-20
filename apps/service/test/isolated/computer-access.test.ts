import { expect, test } from 'bun:test';
import { showMacComputerGuide } from '../../src/computer-access';

test('only confirmed accessibility denial starts the native guide', async () => {
  for (const state of ['granted', 'unknown', 'denied']) {
    const calls: string[][] = [];
    const shown = await showMacComputerGuide('fixture', async (args) => {
      calls.push(args);
      return args[0] === 'status'
        ? { ok: true, command: 'status', data: { permissions: { accessibility: { state } } } }
        : { ok: true, command: 'permissions', data: { guide: 'started' } };
    });
    expect(shown).toBe(state === 'denied');
    expect(calls).toEqual(
      state === 'denied' ? [['status'], ['permissions', '--guide']] : [['status']],
    );
  }
});
