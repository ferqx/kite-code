import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  RegistryLocalLaunchContext,
  RegistryPypiLaunchSpec,
} from '../../../src/mcp/registry-local-launcher';
import { prepareRegistryPypi } from '../../../src/mcp/registry-pypi-launch';

test('PyPI prepares wheels without app environment and starts the exact distribution console entry', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-registry-pypi-')));
  const windows = process.platform === 'win32';
  const pythonName = windows ? 'python.exe' : 'python';
  const spec: RegistryPypiLaunchSpec = {
    kind: 'pypi',
    name: 'fixture-time',
    version: '1.2.3',
    uv: join(root, windows ? 'uv.exe' : 'uv'),
    python: join(root, pythonName),
    stagingRoot: root,
    index: 'https://pypi.org/simple',
    cache: join(root, 'cache'),
    environmentNames: ['FIXTURE_API_TOKEN'],
  };
  const installerEnv = { PATH: root };
  const invocations: Parameters<RegistryLocalLaunchContext['runInstaller']>[0][] = [];
  try {
    writeFileSync(spec.python, '');
    for (const fault of [null, 'different-version', 'duplicate-entry', 'gui-only'] as const) {
      invocations.length = 0;
      const stage = join(root, fault ?? 'valid');
      const venv = join(stage, 'venv');
      const bin = join(venv, windows ? 'Scripts' : 'bin');
      const site = windows
        ? join(venv, 'Lib', 'site-packages')
        : join(venv, 'lib', 'python3.13', 'site-packages');
      const context: RegistryLocalLaunchContext = {
        stage,
        installerEnv,
        async runInstaller(invocation) {
          invocations.push(invocation);
          if (invocation.args[0] === 'venv') {
            mkdirSync(bin, { recursive: true });
            mkdirSync(site, { recursive: true });
            writeFileSync(join(bin, pythonName), '');
            writeFileSync(
              join(venv, 'pyvenv.cfg'),
              `home = ${root}\ninclude-system-site-packages = false\nversion_info = 3.13.18\n`,
            );
            return;
          }
          const dist = join(site, 'fixture_time-1.2.3.dist-info');
          mkdirSync(dist);
          writeFileSync(
            join(dist, 'METADATA'),
            `Name: fixture-time\nVersion: ${fault === 'different-version' ? '2.0.0' : '1.2.3'}\n\n`,
          );
          const entries =
            fault === 'duplicate-entry'
              ? 'fixture-time = fixture:main\nFIXTURE-TIME = other:main'
              : 'fixture-time = fixture:app.main';
          const group = fault === 'gui-only' ? 'gui_scripts' : 'console_scripts';
          writeFileSync(join(dist, 'entry_points.txt'), `[${group}]\n${entries}\n`);
        },
      };

      const preparation = prepareRegistryPypi(spec, context);
      if (fault) await expect(preparation).rejects.toThrow('mcp_registry_pypi_entry_invalid');
      else {
        const app = await preparation;
        expect(app.command).toBe(spec.python);
        expect(app.args.slice(0, 4)).toEqual(['-I', '-B', '-S', '-c']);
        expect(app.args.slice(5)).toEqual([site, venv, 'fixture-time', 'fixture', 'app.main']);
      }
      expect(invocations).toHaveLength(2);
      expect(invocations[0]?.args).toEqual([
        'venv',
        '--no-config',
        '--no-python-downloads',
        '--python',
        spec.python,
        venv,
      ]);
      expect(invocations[1]?.args).toContain(':all:');
      expect(invocations[1]?.args.slice(-4)).toEqual([
        '--python',
        join(bin, pythonName),
        '--',
        'fixture-time==1.2.3',
      ]);
      for (const invocation of invocations) {
        expect(invocation.command).toBe(spec.uv);
        expect(invocation.cwd).toBe(stage);
        expect(invocation.env).toEqual(installerEnv);
        expect(JSON.stringify(invocation)).not.toContain('FIXTURE_API_TOKEN');
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
