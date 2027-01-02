import { expect, spyOn, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { windowsSandboxGuard } from '../../../src/jobs/windows-shell';

const native = process.platform === 'win32' && process.arch === 'x64' ? test : test.skip;

test.skipIf(process.platform !== 'win32' || process.env.KITE_EXPECT_GUARD !== '1')(
  'desktop activation is immediate but ordinary file edits wait for a new process',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'kite-guard-choice-'));
    const file = join(home, '.kite-code', 'kite-code.jsonc');
    const binding = pathToFileURL(join(import.meta.dir, '../../../src/files-native-binding.ts'));
    const run = (code: string) =>
      JSON.parse(
        childProcess.execFileSync(
          process.execPath,
          [
            '-e',
            `import {windowsGuardStatus as status, windowsSandboxEnabled as enabled} from ${JSON.stringify(binding.href)};
             import {writeFileSync} from 'node:fs';
             const save = enabled => writeFileSync(${JSON.stringify(file)}, JSON.stringify({sandbox:{enabled}}));
             ${code}`,
          ],
          {
            encoding: 'utf8',
            windowsHide: true,
            env: { ...process.env, HOME: home, USERPROFILE: home },
          },
        ),
      );
    try {
      mkdirSync(join(home, '.kite-code'));
      writeFileSync(file, '{"sandbox":{"enabled":');
      expect(
        run(`
          try { console.log(JSON.stringify(enabled())); }
          catch (error) { console.log(JSON.stringify(error.message)); }
        `),
      ).toContain('invalid_configuration');
      expect(
        run(`
        save(false);
        const states = [await status(), await status(true)];
        save(true);
        states.push(await status(), await status(true), await status());
        save(false);
        states.push(await status());
        console.log(JSON.stringify(states));
      `),
      ).toEqual(['hidden', 'hidden', 'hidden', 'ready', 'ready', 'ready']);
      expect(run('console.log(JSON.stringify(await status()))')).toBe('hidden');
      expect(run('console.log(JSON.stringify(enabled()))')).toBe(false);
      writeFileSync(file, '{"sandbox":{"enabled":true}}');
      expect(run('console.log(JSON.stringify(enabled()))')).toBe(true);
      expect(run('console.log(JSON.stringify(await status()))')).toBe('ready');
      expect(
        run(`
        const states = [await status(), await status(false)];
        save(false);
        states.push(await status());
        save(true);
        states.push(await status(), await status(true), await status());
        console.log(JSON.stringify(states));
      `),
      ).toEqual(['ready', 'hidden', 'hidden', 'hidden', 'ready', 'ready']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

native(
  'desktop guard resolves the active runtime and validates its files before requesting consent',
  async () => {
    const runtime = mkdtempSync(join(tmpdir(), 'kite-guard-runtime-'));
    const dir = join(runtime, 'code/@kite-ai/agent/platform/process/windows-shell');
    const spawn = spyOn(childProcess, 'spawn').mockImplementation((() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('exit', 3));
      return child as childProcess.ChildProcess;
    }) as typeof childProcess.spawn);
    try {
      mkdirSync(dir, { recursive: true });
      const install = 'Install Kite Sandbox Server.exe';
      const remove = 'Uninstall Kite Sandbox Server.exe';
      const runner = 'kite-windows-runner.exe';
      const files = Object.fromEntries(
        [runner, install, remove, 'ktipc.dll'].map((name) => {
          writeFileSync(join(dir, name), name);
          return [name, createHash('sha256').update(name).digest('hex')];
        }),
      );
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          protocol: 7,
          runtime: 'windows-restricted-token',
          minimumWindowsVersion: '10.0.19045',
          files,
        }),
      );
      for (const [action, file] of [
        ['request', install],
        ['enable', install],
        ['remove', remove],
        ['status', runner],
      ] as const) {
        expect(await windowsSandboxGuard(action, runtime)).toBe(3);
        expect(spawn).toHaveBeenLastCalledWith(join(dir, file), [`--guard-${action}`], {
          cwd: dir,
          stdio: 'ignore',
          windowsHide: true,
        });
      }
      for (const [action, file] of [
        ['request', install],
        ['remove', remove],
      ] as const) {
        rmSync(join(dir, file));
        expect(await windowsSandboxGuard(action, runtime)).toBe(1);
        writeFileSync(join(dir, file), 'changed');
        expect(await windowsSandboxGuard(action, runtime)).toBe(1);
        writeFileSync(join(dir, file), file);
      }
      writeFileSync(join(dir, 'ktipc.dll'), 'changed');
      expect(await windowsSandboxGuard('request', runtime)).toBe(1);
      expect(spawn).toHaveBeenCalledTimes(4);
    } finally {
      spawn.mockRestore();
      rmSync(runtime, { recursive: true, force: true });
    }
  },
);
