import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import type { JobContext } from '../../../src/extensions';
import { discoverWindowsPowerShell } from '../../../src/jobs/windows-powershell';
import { createWindowsShellJob } from '../../../src/jobs/windows-shell';

const native = process.platform === 'win32' ? test : test.skip;
native(
  'Windows Shell transports large V7 requests with Unicode, empty and prototype keys',
  async () => {
    const root = temporaryDirectory('kite-windows-transport-');
    try {
      const cwd = join(root, 'workspace');
      const controlBase = join(root, 'control');
      const stateRoot = join(root, 'state');
      for (const path of [cwd, controlBase, stateRoot]) privateDirectory(path);
      const powerShell = await discoverWindowsPowerShell();
      // JSON escapes expand these values past 16 MiB on the base64 wire.
      const env: Record<string, string> = {
        PATH: powerShell.systemDirectory,
        USERPROFILE: root,
        ['__proto__']: 'literal',
        '\u{10000}': 'supplementary',
        '\ue000': 'private',
        EMPTY_VALUE: '',
      };
      for (let i = 0; i < 100; i++) env[`BLOCK_${i}`] = '\x01'.repeat(24000);
      const job = await createWindowsShellJob({
        kind: 'powershell',
        powerShell,
        cwd,
        controlBase,
        stateRoot,
        shellExecutable: powerShell.executable.canonical,
        supervisorPath: resolve(
          import.meta.dir,
          '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
        ),
        env,
        executionScope: () => ({ filesystem: 'workspace_write', network: 'none' }),
      });
      const command = [
        '$items = [Environment]::GetEnvironmentVariables()',
        "$items['__proto__']",
        "$items['\u{10000}']",
        "$items['\ue000']",
        "$items.Contains('EMPTY_VALUE')",
        "$items['BLOCK_99'].Length",
      ].join('; ');
      const context = () =>
        ({
          executionId: crypto.randomUUID(),
          sessionId: 'transport',
          signal: AbortSignal.timeout(15000),
        }) as JobContext;
      const handle = await job.start({ command }, context());
      let output = '';
      for await (const event of job.observe(handle)) {
        if (event.type === 'output') output += event.content;
      }
      await job.dispose(handle);
      expect(output.trim().split(/\r?\n/)).toEqual([
        'literal',
        'supplementary',
        'private',
        'True',
        '24000',
      ]);
      const sleeping = await job.start({ command: 'Start-Sleep -Seconds 60' }, context());
      const stopped = job.cancel!(sleeping);
      let outcome: string | undefined;
      for await (const event of job.observe(sleeping)) {
        if (event.type === 'terminal') outcome = event.result.outcome;
      }
      await job.dispose(sleeping);
      expect(await stopped).toEqual({ status: 'stopped' });
      expect(outcome).toBe('cancelled');
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  20000,
);
