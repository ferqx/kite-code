import { expect, test } from 'bun:test';
import type { JobContext } from '../../../src/extensions';
import { desktopTarget } from '../../../src/jobs/desktop-application';
import { type DesktopPreview, DesktopPreviewJobs } from '../../../src/jobs/desktop-preview';
import { computerCommand } from '../../../src/tools/computer';

const command = computerCommand('TextEdit', 'open', {
  file: 'result.txt',
  text: "Don't forward this",
});
function fixture(proof?: string) {
  const controller = new AbortController();
  const events: Parameters<DesktopPreview>[0][] = [];
  const preview = new DesktopPreviewJobs(async (event) => {
    events.push(event);
  });
  const context: JobContext = {
    executionId: 'job',
    sessionId: 'session',
    signal: controller.signal,
    dispatchAuthorization: {
      revision: '1',
      snapshot: {
        namespace: 'builtin.permissions',
        version: '1',
        data: {
          workspaceTrust: true,
          capability: {
            kind: 'job',
            definitionId: 'shell.command',
            definitionVersion: '1',
            hardAllowed: true,
            macosGuiShell: true,
            desktopApplication: proof ?? 'wrong',
          },
        },
      },
    },
  };
  const handle = { reference: null };
  return { controller, events, preview, context, handle };
}
test('no preview for unverified jobs, status checks or ordinary commands', () => {
  const f = fixture();
  for (const value of [command, 'echo test', computerCommand('TextEdit', 'status', {})])
    f.preview.start(f.handle, f.context, value, 'cli', '/workspace');
  expect(f.events).toEqual([]);
});
test.skipIf(process.platform !== 'darwin')(
  'a verified job publishes only its target and retires on cancellation exactly once',
  async () => {
    const target = desktopTarget(command, 'TextEdit', 'cli');
    expect(target).toBeDefined();
    const f = fixture(target!.digest);
    f.preview.start(f.handle, f.context, command, 'cli', '/workspace');
    expect(f.events).toEqual([
      {
        phase: 'begin',
        jobId: 'job',
        sessionId: 'session',
        app: 'TextEdit',
        bundle: target!.bundle,
        document: '/workspace/result.txt',
        windowId: undefined,
      },
    ]);
    f.controller.abort();
    f.preview.stop(f.handle);
    await Bun.sleep(0);
    expect(f.events.slice(1)).toEqual([{ phase: 'end', jobId: 'job', sessionId: 'session' }]);
  },
);

test.skipIf(process.platform !== 'darwin')(
  'each new effect requires its own grant and cannot reuse the capture approval',
  () => {
    const target = (action: string, args: string) =>
      desktopTarget(
        'computer_execute ' +
          action +
          " --app 'TextEdit' --window-id w-10 --state 123456789abc" +
          args,
        'TextEdit',
        'cli',
      )!.digest;
    const capture = target('capture', '');
    expect(target('point', ' --pixels 1,1')).toBe(capture);
    expect(
      new Set([
        capture,
        target('rightClick', ' --pixels 1,1'),
        target('doubleClick', ' --pixels 1,1'),
        target('press', ' --key ArrowUp'),
        target('scroll', ' --pixels 1,1 --scroll up 5'),
      ]).size,
    ).toBe(5);
  },
);
