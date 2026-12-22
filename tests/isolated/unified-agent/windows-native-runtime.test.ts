import { expect, test } from 'bun:test';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { probeNativeSqliteEngine } from '../../../apps/desktop/scripts/sqlite-engine';
import { retainWindowsCandidateFiles } from '../../../packages/agent/src/platform/windows-candidate-files';
import { defaultWindowsPathSecurity } from '../../../packages/agent/src/platform/windows-path-security';
import { copyWindowsSystemExecutable } from '../../../scripts/release/build-windows-terminal-launcher';
import {
  buildWindowsBootstrapScript,
  copyWindowsBootstrapFfi,
} from '../../../scripts/release/windows-electron-bootstrap';
import { releaseDirectory, releaseScratch } from '../../fixtures/unified-agent/release-filesystem';

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'sealed Electron runs SQLite and owns a Windows Job with a poisoned cwd and empty PATH',
  async () => {
    const source = join(
      dirname(
        createRequire(resolve(import.meta.dir, '../../../apps/desktop/package.json')).resolve(
          'electron/package.json',
        ),
      ),
      'dist',
    );
    const root = releaseScratch(join(tmpdir(), 'kite-windows-electron-imports-'));
    const input = join(root, 'input'),
      runtime = join(root, 'runtime'),
      cwd = join(root, 'cwd');
    const sourceHashes = new Map<string, string>();
    const files: string[] = [];
    const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    let pin: ReturnType<typeof retainWindowsCandidateFiles> | undefined;
    try {
      releaseDirectory(cwd);
      const copy = (relative: string) => {
        const from = join(source, relative),
          to = join(input, relative);
        const stat = lstatSync(from);
        expect(stat.isSymbolicLink()).toBe(false);
        if (stat.isDirectory()) {
          releaseDirectory(to);
          for (const name of readdirSync(from)) copy(join(relative, name));
        } else {
          sourceHashes.set(relative, hash(from));
          copyFileSync(from, to);
          expect(hash(to)).toBe(sourceHashes.get(relative)!);
          files.push(relative.split('\\').join('/'));
        }
      };
      copy('');
      pin = retainWindowsCandidateFiles(realpathSync(input), files);
      const seal = (relative: string) => {
        const from = join(input, relative),
          to = join(runtime, relative);
        if (lstatSync(from).isDirectory()) {
          releaseDirectory(to);
          for (const name of readdirSync(from)) seal(join(relative, name));
        } else if (/\.(exe|dll)$/i.test(relative))
          copyWindowsSystemExecutable(from, to, 'electron');
        else defaultWindowsPathSecurity()!.copyPrivateFile(from, to);
      };
      seal('');
      pin.verify();
      const binary = join(runtime, 'branded.exe');
      copyWindowsSystemExecutable(join(input, 'electron.exe'), binary, 'electron', true);
      const metadata = execFileSync(
        join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-Item -LiteralPath $env:KITE_IMAGE).VersionInfo | Select-Object FileDescription,ProductName,FileVersion | ConvertTo-Json',
        ],
        { env: { ...process.env, KITE_IMAGE: binary }, encoding: 'utf8', windowsHide: true },
      );
      expect(JSON.parse(metadata)).toEqual({
        FileDescription: 'Kite',
        ProductName: 'Kite',
        FileVersion: readFileSync(join(input, 'version'), 'utf8').trim(),
      });
      const bytes = readFileSync(binary),
        optional = bytes.readUInt32LE(60) + 24;
      expect(bytes.readUInt32LE(optional + 216)).toBe(0);
      expect(bytes.readUInt32LE(optional + 220)).toBe(0);
      expect(lstatSync(join(runtime, 'electron.exe')).size).toBe(
        readFileSync(join(input, 'electron.exe')).length,
      );
      for (const name of [
        'ffmpeg.dll',
        'dbghelp.dll',
        'USERENV.dll',
        'WINSPOOL.DRV',
        'bthprops.cpl',
      ])
        defaultWindowsPathSecurity()!.writePrivateFile(
          join(cwd, name),
          Buffer.from('INVALID_SHADOW_IMAGE'),
        );
      const version = readFileSync(join(input, 'version'), 'utf8').trim();
      const output = await new Promise<string>((done, reject) =>
        execFile(
          binary,
          ['--version'],
          {
            cwd,
            timeout: 15_000,
            windowsHide: true,
            maxBuffer: 65536,
            env: { SystemRoot: process.env.SystemRoot, PATH: '', HOME: cwd, USERPROFILE: cwd },
          },
          (error, stdout) => (error ? reject(error) : done(stdout.trim())),
        ),
      );
      expect(output).toBe(`v${version}`);
      expect(
        await probeNativeSqliteEngine({ executable: binary, root: cwd, electronVersion: version }),
      ).toMatchObject({ driver: 'node:sqlite', linkage: 'builtin' });
      copyWindowsBootstrapFfi(runtime);
      const proofSource = join(root, 'node-job.ts');
      const proof = join(root, 'node-job.mjs');
      const processOwner = resolve(
        import.meta.dir,
        '../../../packages/agent/src/platform/process/windows-owned-child.ts',
      ).replaceAll('\\', '/');
      const pathSecurity = resolve(
        import.meta.dir,
        '../../../packages/agent/src/platform/windows-path-security.ts',
      ).replaceAll('\\', '/');
      defaultWindowsPathSecurity()!.writePrivateFile(
        proofSource,
        Buffer.from(`
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {startWindowsOwnedChild} from ${JSON.stringify(processOwner)};
import {privateDirectory} from ${JSON.stringify(pathSecurity)};
assert.equal(process.versions.electron, ${JSON.stringify(version)});
assert.equal(process.versions.bun, undefined);
privateDirectory(join(process.cwd(), 'private'));
const child = startWindowsOwnedChild({executable: process.execPath, argv: ['-p', 'process.versions.node'],
  cwd: process.cwd(), env: {...process.env}, stdin: 'ignore'});
const collect = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
};
try {
  const [code, output, error] = await Promise.all([child.exited, collect(child.stdout), collect(child.stderr)]);
  assert.equal(code, 0, error);
  assert.equal(output, process.versions.node);
  const stopped = await child.stop({graceMs:0});
  assert.equal(stopped.root.waitConfirmed, true);
  assert.equal(stopped.job.treeStopped, true);
  assert.equal(stopped.job.activeProcesses, 0);
  assert.equal(stopped.job.terminationRequested, false);
} finally {
  await child.close();
}
assert.equal(child.readEvidence().closed, true);
console.log('NODE_WINDOWS_JOB_OK');
`),
      );
      await buildWindowsBootstrapScript(proofSource, proof);
      const job = await new Promise<string>((done, reject) =>
        execFile(
          binary,
          ['--no-global-search-paths', proof],
          {
            cwd,
            timeout: 15_000,
            windowsHide: true,
            maxBuffer: 65536,
            env: {
              SystemRoot: process.env.SystemRoot,
              PATH: '',
              USERPROFILE: cwd,
              ELECTRON_RUN_AS_NODE: '1',
            },
          },
          (error, stdout) => (error ? reject(error) : done(stdout.trim())),
        ),
      );
      expect(job).toBe('NODE_WINDOWS_JOB_OK');
      pin.verify();
      for (const [relative, expected] of sourceHashes)
        expect(hash(join(source, relative))).toBe(expected);
    } finally {
      pin?.release();
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
