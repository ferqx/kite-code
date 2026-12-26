import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { retainWindowsCandidateFiles } from '@kite-ai/agent/artifact-access';
import {
  assertSqliteReleaseIdentity,
  parseSqliteReleaseIdentity,
} from '@kite-ai/service/sqlite-release-assets';
import type { WindowsInstallationInventoryEntry } from '../../../packages/agent/src/platform/windows-installation-removal';
import { macosMinimumSystemVersion } from '../../../scripts/release/macos-dmg/mach-o';
import { verifyMacosRendererPages } from '../../../scripts/release/macos-dmg/renderer-pages';
import { signMacosTerminalCode } from '../../../scripts/release/macos-dmg/terminal-signing';
import { runNativeRelease } from '../../../scripts/release/native';
import { buildTerminalBundle } from '../../../scripts/release/terminal-bundle';
import { runUnifiedRelease } from '../../../scripts/release/unified';
import {
  ensureInstalledWindowsElectron,
  stageInstalledWindowsInput,
} from '../../../scripts/release/windows-installed-inputs';
import { privateDirectory } from '../../fixtures/test-filesystem';
import {
  releaseDirectory as mkdirSync,
  releaseScratch as mkdtempSync,
} from '../../fixtures/unified-agent/release-filesystem';

const repositoryRoot = resolve(import.meta.dir, '../../..');
test.skipIf(process.platform !== 'darwin')(
  'macOS DMG rejects payloads requiring more than 13.5',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-dmg-target-'));
    try {
      const compile = (target: string, arch: 'arm64' | 'x64') => {
        const path = target + '.dylib';
        const output = join(root, path);
        execFileSync(
          '/usr/bin/xcrun',
          [
            '--sdk',
            'macosx',
            'clang',
            '-arch',
            arch === 'x64' ? 'x86_64' : 'arm64',
            '-dynamiclib',
            '-mmacosx-version-min=' + target,
            '-x',
            'c',
            '-',
            '-o',
            output,
          ],
          { input: 'int probe(void){return 0;}' },
        );
        return { path, size: readFileSync(output).length };
      };
      for (const arch of ['arm64', 'x64'] as const) {
        const compatible = [compile('13.0', arch), compile('13.5', arch)];
        expect(macosMinimumSystemVersion(root, compatible, arch)).toBe('13.5');
        const newer = compile('13.5.1', arch);
        expect(() => macosMinimumSystemVersion(root, [...compatible, newer], arch)).toThrow(
          'macos_dmg_deployment_target_exceeded:13.5.1.dylib:13.5.1',
        );
        expect(() =>
          macosMinimumSystemVersion(root, compatible, arch === 'x64' ? 'arm64' : 'x64'),
        ).toThrow();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  60_000,
);

test('macOS DMG requires all renderer entries and their local scripts and styles', () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-dmg-pages-'));
  try {
    mkdirSync(join(root, 'app'));
    const paths = ['shared.js', 'assets/ui.css', 'assets/vendor.js'];
    for (const page of [
      'index',
      'global-dialog',
      'image-gallery',
      'preview-menu',
      'session-search',
      'settings',
      'trajectory',
    ]) {
      const entry = page === 'index' ? 'renderer.js' : `${page}-renderer.js`;
      paths.push(`${page}.html`, entry);
      writeFileSync(
        join(root, 'app', `${page}.html`),
        `<link rel="modulepreload" href="./assets/vendor.js"><link href="./assets/ui.css" rel="stylesheet">
         <script defer src="./shared.js"></script><script src="./${entry}"></script>`,
      );
    }
    const files = paths.map((path) => ({ path: `app/${path}`, size: 1 }));
    verifyMacosRendererPages(root, files);
    for (const missing of [
      'settings.html',
      'shared.js',
      'assets/ui.css',
      'assets/vendor.js',
      'trajectory-renderer.js',
    ]) {
      expect(() =>
        verifyMacosRendererPages(
          root,
          files.filter((file) => file.path !== `app/${missing}`),
        ),
      ).toThrow(/macos_dmg_renderer_/);
    }
    writeFileSync(join(root, 'app/index.html'), '<script src="./renderer.js"></script>');
    expect(() => verifyMacosRendererPages(root, files)).toThrow('macos_dmg_renderer_entry_missing');
    writeFileSync(
      join(root, 'app/index.html'),
      '<script src="./renderer.js"></script><link rel="stylesheet" href="/assets/ui.css">',
    );
    expect(() => verifyMacosRendererPages(root, files)).toThrow('macos_dmg_renderer_asset_missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('macOS Terminal signing seals the final OfficeCLI digest and retains its upstream digest', () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-signed-shell-tools-'));
  try {
    const agent = join(root, 'agent');
    const files = join(agent, 'native/files');
    const tools = join(agent, 'platform/process/tools');
    for (const directory of [files, tools]) mkdirSync(directory, { recursive: true });
    const bun = join(root, 'bun');
    const officecli = join(tools, 'officecli');
    const program = Buffer.from('feedfacf00000000', 'hex');
    const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const unsigned = sha(program);
    for (const file of [bun, join(files, 'files.node'), join(tools, 'rg'), officecli])
      writeFileSync(file, program);
    writeFileSync(join(files, 'manifest.json'), JSON.stringify({ sha256: unsigned }));
    writeFileSync(
      join(tools, 'manifest.json'),
      JSON.stringify({
        rg: { sha256: unsigned },
        officecli: { upstreamSha256: unsigned, sha256: unsigned },
      }),
    );
    const signed = Buffer.concat([program, Buffer.from('signature')]);
    const roles = new Map<string, string>();
    signMacosTerminalCode(root, bun, agent, {
      sign(path, role) {
        roles.set(path, role);
        writeFileSync(path, signed);
      },
    });
    expect(roles.get(officecli)).toBe('code');
    expect(roles.get(bun)).toBe('bun');
    expect(JSON.parse(readFileSync(join(tools, 'manifest.json'), 'utf8'))).toMatchObject({
      rg: { sha256: sha(signed) },
      officecli: { upstreamSha256: unsigned, sha256: sha(signed) },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('registered frontdoor preserves bounded business codes without exposing error details', async () => {
  const entry = pathToFileURL(
    join(repositoryRoot, 'scripts/release/entrypoints/registered-entry.ts'),
  ).href;
  for (const [error, expected] of [
    ["Object.assign(Error('private details'),{code:'owner_busy'})", 'owner_busy'],
    ["Error('cli_registration_invalid')", 'cli_registration_invalid'],
    [
      "Object.assign(Error('private details'),{code:'PRIVATE:secret/path'})",
      'cli_registration_failed',
    ],
    ["Error('secret/path')", 'cli_registration_failed'],
  ]) {
    const child = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `import {registeredEntrypoint} from ${JSON.stringify(entry)};await registeredEntrypoint(async()=>{throw ${error};});`,
      ],
      { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`${expected}\n`);
  }
});
test('reviewed builtin source is exact; version ranges, near hashes and extra metadata cannot approve an engine', () => {
  const identity = {
    driver: 'bun:sqlite',
    linkage: 'builtin',
    version: '3.53.2',
    sourceId:
      '2026-06-03 19:12:13 d6e03d8c777cfa2d35e3b60d8ec3e0187f3e9f99d8e2ee9cac695fd6fcdf1a24',
  } as const;
  expect(parseSqliteReleaseIdentity(identity)).toEqual(identity);
  assertSqliteReleaseIdentity(identity, identity);
  for (const value of [
    { ...identity, sourceId: `${identity.sourceId.slice(0, -1)}0` },
    { ...identity, version: '3.53.1' },
    { ...identity, version: '3.53.3' },
    { ...identity, version: '999.0.0' },
    { ...identity, linkage: 'system' },
    { ...identity, driver: 'node:sqlite', linkage: 'dynamic' },
    { ...identity, reviewed: true },
  ])
    expect(() => parseSqliteReleaseIdentity(value)).toThrow('sqlite_release_identity_invalid');
  expect(() =>
    assertSqliteReleaseIdentity(identity, {
      version: identity.version,
      sourceId: `${identity.sourceId.slice(0, -1)}0`,
    }),
  ).toThrow('sqlite_release_identity_mismatch');
});
async function execute(
  entry: string,
  argv: string[],
  cwd: string,
  home: string,
  systemRoot = process.env.SystemRoot,
) {
  const child = Bun.spawn(
    [process.execPath, join(repositoryRoot, 'scripts/release', entry), ...argv],
    {
      cwd,
      env:
        process.platform === 'win32'
          ? {
              PATH: '',
              HOME: home,
              USERPROFILE: home,
              SystemRoot: systemRoot,
              BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
            }
          : { PATH: '/usr/bin:/bin', HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await child.exited;
    }
  }
}
test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows setup gives a hard-linked npm Bun input a private, single-link build copy',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-setup-input-')));
    const original = join(root, 'original.exe');
    const linked = join(root, 'linked.exe');
    const staging = join(root, 'staging');
    const destination = join(staging, 'bun.exe');
    try {
      writeFileSync(original, 'npm-linked runtime');
      linkSync(original, linked);
      privateDirectory(staging);
      expect(() => retainWindowsCandidateFiles(root, ['linked.exe'])).toThrow(
        'artifact_scope_denied',
      );
      const inventory: WindowsInstallationInventoryEntry[] = [];
      expect(() => stageInstalledWindowsInput(linked, staging, 'bun.exe', inventory)).toThrow(
        'windows_setup_installed_input_invalid',
      );
      stageInstalledWindowsInput(linked, staging, 'bun.exe', inventory, true);
      const pin = retainWindowsCandidateFiles(staging, ['bun.exe']);
      try {
        pin.verify();
        expect(readFileSync(destination)).toEqual(readFileSync(original));
        expect(inventory).toEqual([{ path: 'bun.exe', kind: 'file' }]);
      } finally {
        pin.release();
      }
    } finally {
      rmSync(destination, { force: true });
      rmSync(linked, { force: true });
      rmSync(original, { force: true });
      if (existsSync(staging)) rmdirSync(staging);
      rmdirSync(root);
    }
  },
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows setup prepares the Electron binary when only the npm package is installed',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-setup-electron-')));
    const apps = join(root, 'apps');
    const desktop = join(apps, 'desktop');
    const modules = join(desktop, 'node_modules');
    const electron = join(modules, 'electron');
    const dist = join(electron, 'dist');
    const executable = join(dist, 'electron.exe');
    const manifest = join(electron, 'package.json');
    const installer = join(electron, 'install.js');
    try {
      mkdirSync(electron, { recursive: true });
      writeFileSync(manifest, JSON.stringify({ name: 'electron' }));
      writeFileSync(
        installer,
        `const fs = require('node:fs');
if (process.env.ELECTRON_INSTALL_PLATFORM !== 'win32' || process.env.ELECTRON_INSTALL_ARCH !== 'x64')
  process.exit(1);
fs.mkdirSync(__dirname + '/dist');
fs.writeFileSync(__dirname + '/dist/electron.exe', 'installed');`,
      );
      expect(await ensureInstalledWindowsElectron(root, process.env)).toBe(dist);
      expect(readFileSync(executable, 'utf8')).toBe('installed');
      rmSync(installer);
      expect(await ensureInstalledWindowsElectron(root, process.env)).toBe(dist);
    } finally {
      for (const file of [executable, manifest, installer]) rmSync(file, { force: true });
      for (const directory of [dist, electron, modules, desktop, apps, root])
        if (existsSync(directory)) rmdirSync(directory);
    }
  },
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows setup finds system PowerShell without an inherited SystemRoot or PATH',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-release-setup-shell-')));
    const archive = join(root, 'zstd.tar.gz');
    try {
      writeFileSync(archive, '');
      const result = await execute(
        'unified.ts',
        ['windows-setup', '--zstd-archive', archive, '--directory', root],
        root,
        root,
        '',
      );
      expect(result).toEqual({
        code: 1,
        stdout: '',
        stderr: 'windows_setup_destination_exists\n',
      });
    } finally {
      rmSync(archive, { force: true });
      rmdirSync(root);
    }
  },
);

test('actual release argv help and rejected installation inputs leave absent assets and private profiles untouched', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-release-tools-pure-'))),
    home = join(root, 'home');
  privateDirectory(home);
  try {
    for (const entry of ['unified.ts', 'native.ts']) {
      for (const argv of [['--help'], ['build', '--help']]) {
        const value = await execute(entry, argv, root, home);
        expect(value.code).toBe(0);
        expect(value.stdout).toContain('candidate');
        expect(value.stderr).toBe('');
      }
      for (const argv of [
        ['install'],
        ['install', '--prefix', join(root, 'managed')],
        [
          'install',
          '--archive',
          join(root, 'secret-name'),
          '--sha256',
          'invalid',
          '--prefix',
          join(root, 'managed'),
        ],
        ['build', '--directory'],
        ['verify', '--directory', 'a', '--directory', 'b'],
        ['verify', '--directory', '/absent', '--clean-source', 'false'],
        ['verify', '--directory', '/absent', '--source-commit', 'not-a-commit'],
        ['uninstall'],
        ['smoke', '--unexpected', 'private-value'],
      ]) {
        const value = await execute(entry, argv, root, home);
        expect(value.code).toBe(1);
        expect(value.stdout).toBe('');
        expect(value.stderr).toBe('release_arguments_invalid\n');
      }
    }
    await expect(runUnifiedRelease(['build', '--product', 'invalid'], root)).rejects.toThrow(
      'release_arguments_invalid',
    );
    await expect(runUnifiedRelease(['build', '--electron', '/absent'], root)).rejects.toThrow(
      'release_arguments_invalid',
    );
    await expect(runNativeRelease(['pack'], root)).rejects.toThrow('release_arguments_invalid');
    expect(readdirSync(home)).toEqual([]);
    expect(readdirSync(root)).toEqual(['home']);
    expect(existsSync(join(root, 'managed'))).toBe(false);
    expect(existsSync(join(root, 'dist'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('native launch reports absent or incomplete local candidates before opening a profile', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-launch-missing-')));
  const home = join(root, 'home'),
    partial = join(root, 'partial');
  privateDirectory(home);
  privateDirectory(partial);
  try {
    for (const directory of [join(root, 'missing'), partial]) {
      const result = await execute('native.ts', ['launch', '--directory', directory], root, home);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      if (process.platform === 'win32') expect(result.stderr).toBe('native_platform_unsupported\n');
      else {
        expect(result.stderr).toContain('native_bundle_unavailable\n');
        expect(result.stderr).toContain('npm run release:build -- --product native');
        expect(result.stderr).not.toContain(directory);
      }
    }
    expect(readdirSync(home)).toEqual([]);
    expect(existsSync(join(root, 'dist'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  'current formal release smoke uses a fresh complete candidate for daemon identity and readonly Web, then confirms stop',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-release-tools-actual-')));
    let completed = false;
    try {
      const output = join(root, 'output');
      privateDirectory(output);
      let runtime = process.execPath;
      if (process.platform === 'win32') {
        // Qualify a new private, identical input; never repair the installed runtime's ACL.
        const inputs = join(root, 'inputs');
        mkdirSync(inputs);
        runtime = join(inputs, 'bun.exe');
        copyFileSync(process.execPath, runtime);
        const hash = (path: string) =>
          createHash('sha256').update(readFileSync(path)).digest('hex');
        expect(hash(runtime)).toBe(hash(process.execPath));
      }
      const bundle = await buildTerminalBundle({
        destination: join(output, 'candidate'),
        repositoryRoot,
        bunExecutable: runtime,
        useInstalledElectron: true,
      });
      expect(readdirSync(output)).toEqual(['candidate']);
      const result = await runUnifiedRelease(['smoke', '--directory', bundle.root]);
      expect(result).toEqual({
        candidateId: bundle.candidateId,
        buildId: bundle.buildId,
        entry: true,
        daemon: true,
        web: true,
        cleanup: true,
        modelInvoked: false,
      });
      const verified = await runUnifiedRelease(['verify', '--directory', bundle.root]);
      expect(verified).toMatchObject({ root: bundle.root, candidateId: bundle.candidateId });
      const sourceVerified = await runUnifiedRelease([
        'verify',
        '--directory',
        bundle.root,
        '--source-commit',
        bundle.manifest.source.commit,
      ]);
      expect(sourceVerified).toMatchObject({ candidateId: bundle.candidateId });
      await expect(
        runUnifiedRelease([
          'verify',
          '--directory',
          bundle.root,
          '--source-commit',
          '0'.repeat(40),
        ]),
      ).rejects.toThrow('release_source_mismatch');
      const cleanVerification = runUnifiedRelease([
        'verify',
        '--directory',
        bundle.root,
        '--clean-source',
        'true',
      ]);
      if (bundle.manifest.source.dirty)
        await expect(cleanVerification).rejects.toThrow('release_source_mismatch');
      else
        await expect(cleanVerification).resolves.toMatchObject({ candidateId: bundle.candidateId });
      console.log(
        JSON.stringify({
          qualification: 'release-tools',
          buildId: bundle.buildId,
          ...(result as object),
        }),
      );
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else console.error(`RELEASE_TOOLS_FAILED_ROOT_RETAINED ${root}`);
    }
    // This includes compiling and fingerprinting a complete closure, before the unchanged smoke command budgets.
  },
  process.platform === 'win32' ? 20 * 60_000 : 180_000,
);
