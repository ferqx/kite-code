import { expect, test } from 'bun:test';
import { readdirSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { retainWindowsArtifactScope } from '../../../packages/agent/src/platform/windows-artifact-scope';
import { defaultWindowsPathSecurity } from '../../../packages/agent/src/platform/windows-path-security';
import { prepareBetaWindowsElectron } from '../../../scripts/ci/prepare-beta-windows';
import {
  createNativeBuildScratch,
  windowsNativeBuildDiagnostic,
} from '../../../scripts/release/native';
import {
  decodeWindowsToolOutput,
  parseWindowsBuildEnvironment,
  prepareWindowsNativeCI,
  verifyWindowsNativeSdk,
  windowsBuildEnvironmentCommand,
} from '../../../scripts/release/prepare-windows-native-ci';

import { releaseErrorCode } from '../../../scripts/release/release-arguments';
import { temporaryDirectory } from '../../fixtures/test-filesystem';

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'native desktop scratch is private from creation and accepted by the production artifact scope',
  async () => {
    const parent = temporaryDirectory('kite-native-build-parent-');
    try {
      const work = await createNativeBuildScratch(parent);
      try {
        expect(dirname(work)).toBe(parent);
        const security = defaultWindowsPathSecurity()!;
        security.verifyDirectory(work);
        // Ordinary private-directory creation is idempotent; build scratch must never be adopted.
        expect(() => security.createDirectory(work, 'exclusive')).toThrow(
          'windows_path_security_denied',
        );
        security.createDirectory(work);
        const scope = retainWindowsArtifactScope(work);
        try {
          scope.verify();
        } finally {
          scope.release();
        }
      } finally {
        rmdirSync(work);
      }
    } finally {
      rmdirSync(parent);
    }
  },
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows Setup obtains the locked official Electron ZIP and rejects altered bytes before staging',
  async () => {
    const root = temporaryDirectory('kite-beta-electron-checksum-');
    try {
      const repository = resolve(import.meta.dir, '../../..');
      const workspace = resolve(repository, 'apps/desktop/package.json');
      const { devDependencies } = createRequire(workspace)(workspace);
      let requested = '';
      await expect(
        prepareBetaWindowsElectron(repository, root, async (url) => {
          requested = url;
          return Uint8Array.of(80, 75, 3, 4);
        }),
      ).rejects.toThrow('Windows Electron checksum mismatch');
      expect(requested).toBe(
        `https://github.com/electron/electron/releases/download/v${devDependencies.electron}/electron-v${devDependencies.electron}-win32-x64.zip`,
      );
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmdirSync(root);
    }
  },
);

test('Windows native CI reports fixed stage and reason without leaking child stderr or changing codes', () => {
  const error = Error(
    [
      'terminal_build_failed:src/jobs/build-assets.ts:private stderr',
      'rust-lld: error: C:\\runner\\private\\forward.def: unknown file type',
      'Authorization: hidden',
    ].join('\n'),
  );
  expect(releaseErrorCode(error)).toBe('release_failed');
  expect(windowsNativeBuildDiagnostic('desktop-runtime', error)).toBe(
    'Windows native build: stage=desktop-runtime reason=windows_msys_forward_definition_linker\n',
  );
  expect(
    windowsNativeBuildDiagnostic(
      'desktop-runtime',
      Error('terminal_build_failed:src/jobs/build-assets.ts:secret'),
    ),
  ).toBe('Windows native build: stage=desktop-runtime reason=windows_jobs_assets_build_failed\n');
  const scope = Error('artifact_scope_denied');
  expect(releaseErrorCode(scope)).toBe('artifact_scope_denied');
  expect(windowsNativeBuildDiagnostic('native-candidate', scope)).toBe(
    'Windows native build: stage=native-candidate reason=artifact_scope_denied\n',
  );
  expect(windowsNativeBuildDiagnostic('native-candidate', Error('unrecognized secret'))).toBe(
    'Windows native build: stage=native-candidate reason=unclassified\n',
  );
});

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'failed Windows native child keeps its primary release code beside a sanitized CI diagnostic',
  async () => {
    const parent = temporaryDirectory('kite-native-ci-frontdoor-');
    try {
      const repository = resolve(import.meta.dir, '../../..');
      const child = Bun.spawn(
        [
          process.execPath,
          'run',
          join(repository, 'scripts/release/unified.ts'),
          'build',
          '--product',
          'native',
          '--directory',
          join(parent, 'native'),
          '--desktop-only',
          'true',
          '--electron',
          join(parent, 'private-missing-input'),
        ],
        {
          cwd: repository,
          env: { ...process.env, GITHUB_ACTIONS: 'true' },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [exit, out, error] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(exit).toBe(1);
      expect(out).toBe('');
      expect(error).toBe(
        'Windows native build: stage=desktop-runtime reason=filesystem_entry_missing\nrelease_failed\n',
      );
      expect(readdirSync(parent)).toEqual([]);
    } finally {
      rmdirSync(parent);
    }
  },
  15_000,
);

const environment = {
  PATH: 'C:\\Windows\\System32;C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\bin\\Hostx64\\x64',
  INCLUDE: 'C:\\Program Files (x86)\\Windows Kits\\10\\Include\\10.0.26100.0\\um',
  LIB: 'C:\\Program Files (x86)\\Windows Kits\\10\\Lib\\10.0.26100.0\\um\\x64',
  LIBPATH:
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\lib\\x64',
  VCToolsInstallDir:
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\MSVC\\14.44.35207\\',
  VCToolsVersion: '14.44.35207',
  WindowsSdkDir: 'C:\\Program Files (x86)\\Windows Kits\\10\\',
  WindowsSDKVersion: '10.0.26100.0\\',
  VSCMD_ARG_HOST_ARCH: 'x64',
  VSCMD_ARG_TGT_ARCH: 'x64',
};
const output = (values: Record<string, string> = environment) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\r\n');

test('CMD Unicode and vswhere UTF-8 preserve non-ASCII bytes; malformed bytes never become replacement paths', () => {
  const unicode = {
    ...environment,
    PATH: `${environment.PATH};C:\\环境\\工具😀`,
    INCLUDE: `${environment.INCLUDE};C:\\环境\\头文件`,
    LIB: `${environment.LIB};C:\\环境\\库`,
  };
  expect(
    parseWindowsBuildEnvironment(
      decodeWindowsToolOutput(Buffer.from(output(unicode), 'utf16le'), 'utf16le'),
    ),
  ).toEqual(unicode);
  expect(decodeWindowsToolOutput(Buffer.from('C:\\环境\\Visual Studio\r\n', 'utf8'), 'utf8')).toBe(
    'C:\\环境\\Visual Studio\r\n',
  );
  for (const bytes of [Buffer.from([0x41]), Buffer.from([0x00, 0xd8])])
    expect(() => decodeWindowsToolOutput(bytes, 'utf16le')).toThrow(
      'windows_native_ci_tool_encoding_invalid',
    );
  expect(() => decodeWindowsToolOutput(Buffer.from([0xc3, 0x28]), 'utf8')).toThrow(
    'windows_native_ci_tool_encoding_invalid',
  );
});

test('installed-tool environment preserves exact values, ignores set-prefix matches and accepts identical LIBPATH repeats', () => {
  const parsed = parseWindowsBuildEnvironment(
    `${output()}\r\nLIBPATH=${environment.LIBPATH}\r\nPATHEXT=.EXE\r\nPATH_PRIVATE_TEST_VALUE=hidden\r\nCL=/injected\r\n`,
  );
  expect(parsed).toEqual(environment);
  expect(Object.keys(parsed)).toHaveLength(10);
  expect(parsed.PATH).toContain('Program Files');
  expect('CL' in parsed).toBe(false);
  expect('PATH_PRIVATE_TEST_VALUE' in parsed).toBe(false);
});

test('missing SDK/compiler facts, wrong architecture, conflicting repeated values and unsafe environment cannot be published', () => {
  const { WindowsSdkDir: _sdk, ...missing } = environment;
  expect(() => parseWindowsBuildEnvironment(output(missing))).toThrow(
    'windows_native_ci_environment_incomplete',
  );
  for (const changed of [
    { VSCMD_ARG_HOST_ARCH: 'x86' },
    { VSCMD_ARG_TGT_ARCH: 'x86' },
    { WindowsSDKVersion: 'latest' },
    { VCToolsVersion: '14.44\nINJECTED=value' },
    { PATH: 'C:\\Windows\u0000injected' },
    { WindowsSdkDir: '\\\\server\\sdk' },
    { VCToolsInstallDir: 'C:\\tool%INJECTED%\\' },
  ])
    expect(() => parseWindowsBuildEnvironment(output({ ...environment, ...changed }))).toThrow();
  expect(() => parseWindowsBuildEnvironment(`${output()}\r\nLIBPATH=C:\\different`)).toThrow(
    'windows_native_ci_environment_invalid',
  );
  expect(() => parseWindowsBuildEnvironment('x'.repeat(262145))).toThrow(
    'windows_native_ci_environment_invalid',
  );
});

test('batch command quotes the installed path and rejects computed, device or shell-injected paths', () => {
  const path =
      'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\Common7\\Tools\\VsDevCmd.bat',
    command = windowsBuildEnvironmentCommand(path);
  expect(command.startsWith(`"call "${path}" -arch=x64 -host_arch=x64 >nul && `)).toBe(true);
  expect(command.endsWith('set VSCMD_ARG_TGT_ARCH"')).toBe(true);
  expect(command).not.toContain('echo');
  for (const value of [
    'relative\\VsDevCmd.bat',
    '\\\\?\\C:\\VsDevCmd.bat',
    'C:\\VsDevCmd.bat" & echo injected',
    'C:\\%COMPUTED%\\VsDevCmd.bat',
    'C:\\VsDevCmd.bat\nGITHUB_ENV=value',
  ])
    expect(() => windowsBuildEnvironmentCommand(value)).toThrow('windows_native_ci_path_invalid');
});

test('SDK preflight requires the shared CNG header and the x64 user-mode import library', () => {
  const sdk = 'C:/Program Files (x86)/Windows Kits/10'.replaceAll('/', '\\');
  const version = '10.0.26100.0';
  const sdkPath = (relative: string) =>
    [sdk, relative.replace('{version}', version)].join('/').replaceAll('/', '\\');
  const inputs = [
    sdkPath('Include/{version}/ucrt/stdio.h'),
    sdkPath('Include/{version}/shared/sdkddkver.h'),
    sdkPath('Include/{version}/um/windows.h'),
    sdkPath('Include/{version}/shared/bcrypt.h'),
    sdkPath('Lib/{version}/um/x64/advapi32.lib'),
    sdkPath('Lib/{version}/um/x64/bcrypt.lib'),
    sdkPath('Lib/{version}/ucrt/x64/ucrt.lib'),
  ];
  const installed = new Set(inputs);
  const probed: string[] = [];
  const requireFile = (path: string) => {
    if (!installed.has(path)) throw Error(`sdk_input_missing:${path}`);
    probed.push(path);
  };
  verifyWindowsNativeSdk(sdk, version, requireFile);
  expect(probed).toEqual(inputs);

  // Neither the old incorrect header location nor another architecture is a fallback.
  installed.delete(inputs[3]!);
  installed.add(sdkPath('Include/{version}/um/bcrypt.h'));
  expect(() => verifyWindowsNativeSdk(sdk, version, requireFile)).toThrow(inputs[3]!);
  installed.add(inputs[3]!);
  installed.delete(inputs[5]!);
  installed.add(sdkPath('Lib/{version}/um/x86/bcrypt.lib'));
  expect(() => verifyWindowsNativeSdk(sdk, version, requireFile)).toThrow(inputs[5]!);
});

test.skipIf(process.platform === 'win32')(
  'non-Windows setup fails before tool discovery or environment writes',
  () => {
    expect(() => prepareWindowsNativeCI()).toThrow('windows_native_ci_platform_unsupported');
  },
);
