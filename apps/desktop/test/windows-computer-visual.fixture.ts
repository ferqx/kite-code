// Run with Bun on an interactive Windows desktop after an agent-desktop snapshot
// has initialized the per-user interaction lease. Only targets the fixture HWND.
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolContext } from '../../../packages/agent/src/extensions';
import { launchIdentity } from '../../../packages/agent/src/jobs/launch-identity';
import {
  createWindowsComputerTool,
  windowsComputerCapability,
} from '../../../packages/agent/src/tools/windows-computer';
import {
  windowsButton,
  windowsView,
} from '../../../packages/agent/src/tools/windows-computer-controls';
import { initializeDesktopBuildEnvironment } from '../../../scripts/development/windows-desktop-environment';
import { buildTraceEngineAssets } from '../../service/src/trace-extensions/engine/build-assets';
import { windowsComputerExecutor } from '../../service/src/windows-computer-executor';
import { buildWindowsVisual } from '../scripts/build-windows-visual';

initializeDesktopBuildEnvironment();
const directory = mkdtempSync(join(tmpdir(), 'kite-visual-test-'));
try {
  const helper = await buildWindowsVisual(directory);
  // Only the Electron app path is synthetic. The real preview adapter checks
  // the helper digest, issues its own one-use token and executes the binary.
  mock.module('electron', () => ({ app: { getAppPath: () => directory }, nativeImage: {} }));
  Object.assign(globalThis, { __KITE_DESKTOP_WINDOWS_VISUAL__: helper });
  const { WindowsComputerPreview } = await import('../electron/windows-computer-preview');
  const preview = new WindowsComputerPreview(() => true);
  const executor = windowsComputerExecutor(
    (await buildTraceEngineAssets(join(directory, 'engine'))).directory,
  );
  assert(executor);
  const app = 'KiteVisual' + randomUUID().replaceAll('-', '').slice(0, 10);
  const fixture = join(directory, app + '.exe');
  const build = Bun.spawnSync(
    [
      process.env.KITE_WINDOWS_MSVC!,
      '/nologo',
      '/utf-8',
      '/EHsc',
      '/std:c++17',
      '/MT',
      join(import.meta.dir, 'windows-computer-visual.fixture.cc'),
      '/Fo' + join(directory, 'fixture.obj'),
      '/Fe' + fixture,
      '/link',
      'user32.lib',
      'gdi32.lib',
    ],
    { env: { ...process.env }, stdout: 'inherit', stderr: 'inherit' },
  );
  assert.equal(build.exitCode, 0);
  const receiver = Bun.spawn([fixture], { stdout: 'pipe' });
  try {
    const reader = receiver.stdout.getReader();
    const info = Buffer.from((await reader.read()).value!)
      .toString()
      .trim()
      .split(' ');
    assert.equal(info.length, 7);
    const box = info.splice(3);
    assert.equal(Number(info[1]), receiver.pid);
    const run = (...args: string[]) =>
      Bun.spawnSync([join(directory, helper.relativePath), ...info, app, ...args], {
        timeout: 5000,
        stderr: 'inherit',
      });
    const capture = run('capture');
    assert.equal(capture.exitCode, 0);
    assert.equal(capture.stdout.readUInt32LE(), 200);
    assert.equal(capture.stdout.readUInt32LE(4), 130);
    assert.equal(capture.stdout.length, 72 + 200 * 130 * 4);
    const digest = capture.stdout.subarray(8, 72).toString();
    assert.match(digest, /^[a-f0-9]{64}$/);
    for (const method of ['click', 'drag', 'doubleClick', 'rightClick', 'scroll']) {
      assert.equal(run(method, digest, '18', '67', '150', '90', 'down', '600').exitCode, 0, method);
    }
    assert.equal(run('press', digest, '0', '0', '0', '0', 'Alt+F4', '0').exitCode, 2);
    assert.equal(run('click', digest, '18', '3', '0', '0', '-', '0').exitCode, 2);
    assert.equal(run('click', '0'.repeat(64), '18', '67', '0', '0', '-', '0').exitCode, 2);
    const program = Bun.resolveSync(
      'agent-desktop/bin/agent-desktop-win32-x64.exe',
      join(import.meta.dir, '../../service'),
    );
    const session = randomUUID();
    const windowId = 'w-' + info[0];
    const cli = (...args: string[]) => {
      const result = Bun.spawnSync([program, ...args, '--session', session], {
        env: { ...process.env, AGENT_DESKTOP_HOME: join(directory, 'home') },
        timeout: 4000,
      });
      assert.equal(result.exitCode, 0, result.stdout.toString());
      return JSON.parse(result.stdout.toString()).data;
    };
    const raw = cli(
      'snapshot',
      '--app',
      app,
      '--window-id',
      windowId,
      '--include-bounds',
      '--compact',
    );
    const refs = new Map<string, string>();
    const view = windowsView(raw, windowId, refs);
    const probe = view.controls.find((c) => c.name === 'Probe');
    assert.ok(probe, JSON.stringify(raw));
    const { buttonHash, coords } = windowsButton(view, { ref: probe.ref });
    assert.deepEqual(coords.map(String), box);
    assert.deepEqual(cli('get', refs.get(probe.ref)!, '--property', 'bounds').value, probe.bounds);
    for (const method of ['button-rightClick', 'button-doubleClick']) {
      const proof = run(method, '-', ...box, buttonHash, '0');
      assert.equal(proof.exitCode, 0, method + ' inspect');
      const seal = proof.stdout.toString();
      assert.match(seal, /^[a-f0-9]{64}$/);
      assert.equal(run(method, seal, ...box, '0'.repeat(64), '0').exitCode, 2);
      assert.equal(run(method, seal, ...box.slice(0, 3), '25', buttonHash, '0').exitCode, 2);
      assert.equal(run(method, '0'.repeat(64), ...box, buttonHash, '0').exitCode, 2);
    }
    const cliDigest = launchIdentity(program, true).digest!;
    const capability = windowsComputerCapability({ app }, cliDigest);
    assert(capability.guiTarget);
    for (const [method, approve] of [
      ['rightClick', false],
      ['rightClick', true],
      ['doubleClick', true],
    ] as const) {
      const executionId = randomUUID();
      let reviewed = false,
        delivered = false,
        seal = '';
      const tool = createWindowsComputerTool(
        executor.create,
        {
          async desktopVisual(event, signal) {
            assert.equal(event.action, method);
            assert.equal(event.jobId, executionId);
            assert.equal(event.windowId, windowId);
            assert.equal(event.pid, receiver.pid);
            assert.equal(event.instance, info[2]);
            assert.equal(event.buttonHash, buttonHash);
            assert.deepEqual(event.coords, coords);
            assert.equal(receiver.exitCode, null);
            const input = { ...event, storeId: 'fixture', previewId: 'probe' };
            if (event.inspectButton === true) {
              assert.equal(seal, '');
              const proof = await preview.visual(input, signal);
              assert(proof.token, JSON.stringify(proof));
              seal = proof.token;
              return proof;
            }
            assert(approve && reviewed && !delivered);
            assert.equal(event.token, seal);
            const response = await preview.visual(input, signal);
            delivered = response.sent === true;
            assert.equal((await preview.visual(input, signal)).error, 'computer_image_stale');
            return response;
          },
        },
        program,
        cliDigest,
      );
      const result = await tool.execute(
        {
          app,
          visual: true,
          code: `
        const view=await computer.snapshot({windowId:${JSON.stringify(windowId)},includeBounds:true});
        return await computer.${method}({ref:view.controls.find(c=>c.name==='Probe').ref});`,
        },
        {
          executionId,
          sessionId: session,
          signal: AbortSignal.timeout(10000),
          operations: {
            async ensure({
              request,
            }: {
              request: { definitionId: string; input: Record<string, unknown> };
            }) {
              assert.equal(request.definitionId, 'computer.action');
              assert.equal(request.input.parent, executionId);
              assert.equal(request.input.window, windowId);
              assert.equal(request.input.app, app);
              assert.equal(request.input.method, method);
              assert.equal(request.input.target, 'Probe');
              assert.equal(request.input.requireReview, true);
              assert.equal(request.input.visual, true);
              assert(!reviewed && seal);
              reviewed = true;
              return { id: randomUUID() };
            },
            async wait() {
              return {
                status: approve ? 'succeeded' : 'failed',
                parentExecutionId: executionId,
                sessionId: session,
                definitionId: 'computer.action',
                authorization: { dispatched: approve },
              };
            },
          },
          dispatchAuthorization: {
            revision: 'test',
            snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'full' } },
            acceptedGrant: {
              contractId: 'builtin.gui.session',
              scope: { tool: 'computer.execute', ...capability.guiTarget },
            },
          },
        } as unknown as ToolContext,
      );
      assert.equal(result.outcome, approve ? 'succeeded' : 'failed', result.content);
      assert(reviewed, result.content);
      assert.equal(delivered, approve);
      assert.match(result.content, approve ? /sent_unverified/ : /computer_action_not_authorized/);
      console.log(method, approve ? 'delivered after approval' : 'denied before dispatch');
    }
    let events = '';
    let cancelOnDown: (() => void) | undefined;
    const readEvents = async () => {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        events += Buffer.from(next.value).toString();
        if (cancelOnDown && events.includes('msg 513 at ')) {
          cancelOnDown();
          cancelOnDown = undefined;
        }
      }
    };
    const received = readEvents();
    const gesture = async (
      method: string,
      first: string,
      second: string,
      expected: number,
      option = '-',
    ) => {
      const end = method === 'drag' ? ['150', '90'] : ['0', '0'];
      const started = performance.now();
      const child = Bun.spawn(
        [
          join(directory, helper.relativePath),
          ...info,
          app,
          method,
          digest,
          '18',
          '67',
          ...end,
          option,
          '0',
          first,
          second,
        ],
        { stdin: 'pipe', timeout: 5000, stderr: 'inherit' },
      );
      // The open parent side is the helper's cancellation lease. Keep it
      // reachable for the whole gesture, even if Bun collects the subprocess.
      const pipe = child.stdin;
      if (expected === 3) {
        cancelOnDown = () => {
          pipe.write('!');
          void pipe.flush();
        };
      }
      const exit = await child.exited;
      await pipe.end();
      const elapsed = Math.round(performance.now() - started);
      assert.equal(
        exit,
        expected,
        `${method} exited ${exit} after ${elapsed} ms. Fixture messages:\n${events}`,
      );
      console.log(`${method} (${first}, ${second}) exited ${exit} after ${elapsed} ms`);
    };
    await gesture('scroll', '-1001', '1000', 2);
    await gesture('drag', '119', '0', 2);
    await gesture('drag', '300', '150', 0);
    await gesture('scroll', '-121', '110', 0);
    await gesture('scroll', '0', '-120', 2, 'Ctrl');
    await gesture('scroll', '0', '-120', 0, 'Shift');
    const completed = events;
    events = '';
    await gesture('drag', '1000', '500', 3);
    assert.equal(receiver.exitCode, null);
    receiver.kill();
    await receiver.exited;
    await received;
    assert(!events.includes('interference') && !completed.includes('interference'));
    assert.equal(events.match(/msg 513\b/g)?.length, 1);
    assert.equal(events.match(/msg 514\b/g)?.length, 1);
    assert.ok((events.match(/msg 512\b/g)?.length ?? 0) < 12);
    events = completed;
    assert.equal(events.match(/button context/g)?.length, 1);
    assert.equal(events.match(/button double/g)?.length, 1);
    // WM_LBUTTONUP (click, drag, double-click), WM_LBUTTONDBLCLK, WM_CONTEXTMENU, WM_MOUSEWHEEL.
    assert.equal(events.match(/msg 514\b/g)?.length, 4);
    assert.ok(events.includes('msg 526 delta -240'));
    assert.ok(events.includes('msg 522 delta -120'));
    assert.ok(events.includes('msg 522 delta 120 flags 4'));
    const lastTime = (message: number) =>
      Number(
        [...events.matchAll(/msg (\d+) at (\d+)/g)]
          .filter((m) => Number(m[1]) === message)
          .at(-1)?.[2],
      );
    assert.ok(lastTime(512) - lastTime(513) >= 300);
    assert.ok(lastTime(514) - lastTime(512) >= 150);
    console.log(
      `Measured drag ${lastTime(512) - lastTime(513)} ms, hold ${lastTime(514) - lastTime(512)} ms`,
    );
    for (const message of [515, 123, 522]) assert.ok(events.includes(`msg ${message}`));
  } finally {
    if (receiver.exitCode === null) receiver.kill();
    await receiver.exited;
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
