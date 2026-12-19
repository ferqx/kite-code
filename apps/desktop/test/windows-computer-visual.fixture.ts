// Run with Bun on an interactive Windows desktop after an agent-desktop snapshot
// has initialized the per-user interaction lease. Only targets the fixture HWND.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeDesktopBuildEnvironment } from '../../../scripts/development/windows-desktop-environment';
import { buildWindowsVisual } from '../scripts/build-windows-visual';

initializeDesktopBuildEnvironment();
const directory = mkdtempSync(join(tmpdir(), 'kite-visual-test-'));
try {
  const helper = await buildWindowsVisual(directory);
  const fixture = join(directory, 'visual-fixture.exe');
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
    assert.equal(info.length, 3);
    assert.equal(Number(info[1]), receiver.pid);
    const run = (...args: string[]) =>
      Bun.spawnSync([join(directory, helper.relativePath), ...info, 'visual-fixture', ...args], {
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
    receiver.kill();
    await receiver.exited;
    let events = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      events += Buffer.from(next.value).toString();
    }
    // WM_LBUTTONUP (click, drag, double-click), WM_LBUTTONDBLCLK, WM_CONTEXTMENU, WM_MOUSEWHEEL.
    assert.equal(events.match(/msg 514\b/g)?.length, 3);
    for (const message of [515, 123, 522]) assert.ok(events.includes(`msg ${message}`));
  } finally {
    if (receiver.exitCode === null) receiver.kill();
    await receiver.exited;
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
