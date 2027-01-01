import { expect, test } from 'bun:test';
import type { ToolContext } from '../../../src/extensions';
import { invokesWindowsDesktop } from '../../../src/tools/windows-computer';
import { WindowsVision } from '../../../src/tools/windows-computer-vision';

const target = {
  app: 'Fixture',
  processName: 'Fixture',
  pid: 1,
  instance: 'i',
  windowId: 'w-42',
  sessionId: 'session',
};
const context = {
  sessionId: 'session',
  runId: 'run',
  executionId: 'execution',
  signal: new AbortController().signal,
  artifacts: { publish: async () => ({ id: 'png' }) },
} as unknown as ToolContext;
const header = Buffer.alloc(24);
header.writeUInt32BE(0x89504e47);
header.writeUInt32BE(320, 16);
header.writeUInt32BE(240, 20);
const capture = { token: 'secret', png: header.toString('base64'), width: 320, height: 240 };

test('Windows image actions use a single scoped credential without exposing it to the script', async () => {
  const calls: Record<string, unknown>[] = [];
  const vision = new WindowsVision(async (event) => {
    calls.push(event);
    return event.action === 'capture' ? capture : { sent: true };
  });
  const { info } = await vision.capture(context, target, 'scroll');
  expect(JSON.stringify(info)).not.toContain('secret');
  const args = { imageRef: info.imageRef, x: 20, y: 60, direction: 'down' };
  const run = () => vision.act(context, 'Fixture', 'scroll', args, () => {});
  expect(await run()).toEqual({ sent: true });
  expect(calls[1]).toMatchObject({
    ...target,
    amount: 600,
    token: 'secret',
    coords: [20, 60, 0, 0],
  });
  await expect(run()).rejects.toThrow('computer_image_stale');
  expect(calls).toHaveLength(2);
  expect(invokesWindowsDesktop('"C:\\Kite\\kite-window.exe" 1')).toBe(true);
});
test('Windows invalid and mismatched gestures never dispatch input', async () => {
  const vision = new WindowsVision(async () => capture);
  let count = 0;
  for (const [method, params] of [
    ['press', { key: 'Alt+F4' }],
    ['click', { x: -1, y: 1 }],
    ['drag', { x: 1, y: 1, toX: 320, toY: 4 }],
    ...[119, 1001, 150.5, '300', null].map(
      (durationMs) => ['drag', { x: 1, y: 60, toX: 2, toY: 80, durationMs }] as const,
    ),
    ...[-1, 501, 1.1, false].map(
      (releaseDelayMs) => ['drag', { x: 1, y: 60, toX: 2, toY: 80, releaseDelayMs }] as const,
    ),
    ['scroll', { x: 1, y: 60, deltaX: 0, deltaY: 0 }],
    ['scroll', { x: 1, y: 60, deltaX: -1001, deltaY: 1000 }],
    ['scroll', { x: 1, y: 60, deltaY: 1.5 }],
    ['scroll', { x: 1, y: 60, deltaX: 1, direction: 'up' }],
    ['scroll', { x: 1, y: 60, deltaY: 1, amount: 1 }],
    ['scroll', { x: 1, y: 60, deltaY: 1, modifiers: ['Ctrl'] as string[] }],
    ['scroll', { x: 1, y: 1, direction: 'left', amount: 2001 }],
  ] as const) {
    const { info } = await vision.capture(context, target, method);
    await expect(
      vision.act(context, 'Fixture', method, { imageRef: info.imageRef, ...params }, () => count++),
    ).rejects.toThrow('invalid_computer_arguments');
  }
  for (const mismatch of [{ runId: 'other' }, { sessionId: 'other' }, {}]) {
    const { info } = await vision.capture(context, target, 'click');
    await expect(
      vision.act(
        { ...context, ...mismatch },
        'Fixture',
        Object.keys(mismatch).length ? 'click' : 'doubleClick',
        { imageRef: info.imageRef, x: 1, y: 55 },
        () => count++,
      ),
    ).rejects.toThrow('computer_image_stale');
  }
  expect(count).toBe(0);
});

test('Windows timed drag and wheel vectors each consume one proof even on partial delivery', async () => {
  const calls: Record<string, unknown>[] = [];
  const vision = new WindowsVision(async (event) => {
    if (event.action === 'capture') return capture;
    calls.push(event);
    return { error: 'computer_delivery_unknown' };
  });
  for (const [method, params, expected] of [
    [
      'drag',
      { toX: 110, toY: 120, releaseDelayMs: 500 },
      { coords: [20, 60, 110, 120], durationMs: 120, releaseDelayMs: 500 },
    ],
    ['drag', { toX: 110, toY: 120, durationMs: 1000 }, { durationMs: 1000, releaseDelayMs: 0 }],
    [
      'scroll',
      { deltaX: -120, deltaY: 1880 },
      { coords: [20, 60, 0, 0], deltaX: -120, deltaY: 1880 },
    ],
    ['scroll', { deltaY: -120 }, { deltaX: 0, deltaY: -120 }],
    [
      'scroll',
      { deltaY: 120, modifiers: ['Shift'] as string[] },
      { deltaX: 0, deltaY: 120, argument: 'Shift' },
    ],
  ] as const) {
    const { info } = await vision.capture(context, target, method);
    const run = () =>
      vision.act(
        context,
        'Fixture',
        method,
        { imageRef: info.imageRef, x: 20, y: 60, ...params },
        () => {},
      );
    expect(await run()).toEqual({ error: 'computer_delivery_unknown' });
    expect(calls.at(-1)).toMatchObject({ ...expected, action: method, token: 'secret', amount: 0 });
    await expect(run()).rejects.toThrow('computer_image_stale');
  }
  expect(calls).toHaveLength(5);
});
