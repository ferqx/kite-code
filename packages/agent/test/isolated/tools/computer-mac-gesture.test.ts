import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { Json, ToolContext } from '../../../src/extensions';
import { parseDesktopCommand } from '../../../src/jobs/desktop-application';
import { ComputerVision } from '../../../src/tools/computer-vision';

const base = { imageRef: 'once', x: 80, y: 95 };
const end = { toX: 105, toY: 130 };
async function captured() {
  const delivered: Record<string, unknown>[] = [];
  const commands: string[] = [];
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47);
  png.writeUInt32BE(200, 16);
  png.writeUInt32BE(220, 20);
  const context = {
    runId: 'run',
    sessionId: 'session',
    signal: new AbortController().signal,
    artifacts: { publish: async () => ({}) },
  } as unknown as ToolContext;
  const vision = new ComputerVision(async (input) => {
    if (input.action === 'capture')
      return { png: png.toString('base64'), token: 'once', width: 200, height: 220 };
    delivered.push(input);
    return { sent: true };
  });
  const view = { window: 'w-42', state: '123456789abc' };
  const authorize = async (command: string) => {
    commands.push(command);
    return { ...view, pid: 42, bundle: '/Applications/App.app', instance: 'p' };
  };
  await vision.perform(context, 'App', view, authorize);
  const gesture = (method: string, args: Record<string, Json>) =>
    vision.gesture(context, 'App', method, { ...base, ...args });
  return {
    delivered,
    commands,
    gesture,
    perform: (method: string, args: Record<string, Json>) =>
      vision.perform(context, 'App', view, authorize, gesture(method, args)),
  };
}
test('macOS timed drag, triple click and signed scroll retain their approved parameters and one-use image', async () => {
  const cases: [string, Record<string, Json>, Record<string, Json>][] = [
    [
      'drag',
      { ...end, durationMs: 1000, releaseDelayMs: 500 },
      { durationMs: 1000, releaseDelayMs: 500 },
    ],
    ['drag', { ...end, releaseDelayMs: 20 }, { durationMs: 120, releaseDelayMs: 20 }],
    ['scroll', { deltaX: -750, deltaY: 1250 }, { deltaX: -750, deltaY: 1250 }],
    ['scroll', { deltaY: -2000 }, { deltaX: 0, deltaY: -2000 }],
    ['tripleClick', {}, {}],
  ];
  for (const [method, args, fields] of cases) {
    const f = await captured();
    const { info } = await f.perform(method, args);
    expect(f.commands).toHaveLength(2);
    expect(parseDesktopCommand(f.commands[1]!)).toMatchObject({ action: method, ...fields });
    expect(f.delivered).toHaveLength(1);
    expect(f.delivered[0]).toMatchObject({ action: method, ...fields });
    expect(info).toMatchObject({ delivery: 'sent_unverified', ...fields });
    expect(() => f.gesture(method, args)).toThrow('computer_image_stale');
  }
});
test('macOS visual approval grammar refuses mixed, fractional and oversized parameters', async () => {
  const f = await captured();
  const scrolls: Record<string, Json>[] = [
    { deltaX: 0 },
    { deltaY: 2.5 },
    { deltaX: -1001, deltaY: 1000 },
    { deltaX: 1, amount: 5 },
    { deltaY: 1, direction: 'up' },
  ];
  for (const fields of scrolls) expect(() => f.gesture('scroll', fields)).toThrow();
  const drags: Record<string, Json>[] = [
    { durationMs: 119 },
    { durationMs: 1001 },
    { releaseDelayMs: 501 },
    { releaseDelayMs: -1 },
    { durationMs: 130.5 },
  ];
  for (const fields of drags) expect(() => f.gesture('drag', { ...end, ...fields })).toThrow();
  expect(f.delivered).toHaveLength(0);
  const cmd = (method: string, extra: string) =>
    parseDesktopCommand(
      'computer_execute ' +
        method +
        " --app 'App' --window-id w-42 --state 123456789abc --pixels 1,2" +
        extra,
    );
  for (const args of [
    ' --axes 0 0',
    ' --axes 1001 1000',
    ' --axes 1.5 1',
    ' --scroll left 10 --axes 1 1',
    ' --axes 1 1 --timing 200 0',
  ])
    expect(cmd('scroll', args)).toBeUndefined();
  for (const args of ['119 0', '120 501', '1001 0', '120 -1', '120 0 --extra'])
    expect(cmd('drag', ',3,4 --timing ' + args)).toBeUndefined();
  expect(cmd('tripleClick', ' --timing 120 0')).toBeUndefined();
});
test('macOS native drag keeps scoped routing and releases after interruption; axes remain a single wheel event', () => {
  const source = readFileSync(
    new URL('../../../../../apps/desktop/native/macos/computer-pointer.m', import.meta.url),
    'utf8',
  );
  expect(source).toContain('CGEventPostToPid(pid,event)');
  expect(source).not.toMatch(/CGEventPost\(|CGWarpMouseCursorPosition|activateIgnoringOtherApps/);
  expect(source).toContain('fabs(coords[2])+fabs(coords[3])>2000');
  expect(source).toContain(
    'durationMs<120 || durationMs>1000 || releaseDelayMs<0 || releaseDelayMs>500',
  );
  expect(source).toMatch(
    /left=releaseDelayMs[\s\S]+verify\(pid,wid,frame,path\)[\s\S]+kCGEventLeftMouseUp,current,1\) \|\| !complete/,
  );
  expect(source.match(/CGEventCreateScrollWheelEvent/g)).toHaveLength(1);
});
