import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseNativeBundleManifest } from '@kite-ai/service/native-runtime-assets';
import {
  parseTerminalBundleManifest,
  windowsDesktopRuntimeEntries,
} from '@kite-ai/service/runtime-assets';
import { verifyDesktopCoreBaseline } from '../../../packages/agent/src/maintenance/desktop-upgrade-policy';
import { readCandidateArchiveFiles } from '../terminal-archive';
import { buildWindowsBootstrapScript } from '../windows-electron-bootstrap';
import { setupRuntimeInventory } from './runtime-inventory';

const [archive, sha256, license, work] = process.argv.slice(2);
assert(archive?.toLowerCase().endsWith('.tar.zst') && sha256 && license && work);
assert(process.platform === 'win32' && process.arch === 'x64');
const files = readCandidateArchiveFiles({ archivePath: archive, sha256 });
verifyDesktopCoreBaseline((id) =>
  files.get(`terminal/code/@kite-ai/agent/storage/migrations/${id}.sql`),
);
const terminalManifestBytes = files.get('terminal/terminal-manifest.json');
const nativeManifestBytes = files.get('native-manifest.json');
assert(terminalManifestBytes && nativeManifestBytes);

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const parse = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(bytes));
const nativeManifest = parseNativeBundleManifest(parse(nativeManifestBytes));
const terminalManifest = parseTerminalBundleManifest(parse(terminalManifestBytes), true);
assert(
  terminalManifest.electronRuntime &&
    terminalManifest.entries.runtime === nativeManifest.entries.electron &&
    terminalManifest.entries.service === windowsDesktopRuntimeEntries.service &&
    terminalManifest.electronRuntime.version === nativeManifest.electronVersion &&
    nativeManifest.links.length === 0,
  'Windows desktop setup requires the compact Electron Node candidate',
);
assert(
  ![...files.keys(), ...nativeManifest.directories].some((path) =>
    /(?:^|\/)node_modules(?:\/|$)/iu.test(path),
  ),
);
assert.deepEqual(
  [...files.keys()].filter((path) =>
    /(?:^|\/)(?:bun\.exe|native-verifier\.(?:exe|js)|terminal-verifier\.(?:exe|mjs)|kite\.exe|kite-tui\.exe)$/iu.test(
      path,
    ),
  ),
  [],
);
assert(nativeManifest.target.platform === 'win32' && nativeManifest.target.arch === 'x64');
assert(terminalManifest.target.platform === 'win32' && terminalManifest.target.arch === 'x64');
assert.equal(nativeManifest.terminalManifestSha256, hash(terminalManifestBytes));
const { runtime, recoveryHash } = setupRuntimeInventory(
  files,
  nativeManifest.files,
  terminalManifest.files,
);
const runtimeDirectories = ['runtime'];
const nativePath = (path: string) => `L${JSON.stringify(path.replaceAll('/', '\\'))}`;
const candidateId = hash(nativeManifestBytes);
const [dataSwitch, script, uninstall] = await Promise.all([
  buildWindowsBootstrapScript(
    join(import.meta.dir, 'switch-data.ts'),
    join(work, 'switch-data.mjs'),
    {
      __KITE_SETUP_CANDIDATE__: JSON.stringify(candidateId),
      __KITE_SETUP_VERSION__: JSON.stringify(terminalManifest.productVersion),
    },
  ),
  buildWindowsBootstrapScript(join(import.meta.dir, 'install.ts'), join(work, 'install.mjs'), {
    __KITE_SETUP_CANDIDATE__: JSON.stringify(candidateId),
  }),
  buildWindowsBootstrapScript(join(import.meta.dir, 'uninstall.ts'), join(work, 'uninstall.mjs')),
]);
const version = terminalManifest.productVersion;
assert(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(version));
writeFileSync(
  join(work, 'payload.h'),
  [
    '#pragma once',
    `constexpr wchar_t recoveryHash[] = L"${recoveryHash}";`,
    `constexpr wchar_t dataSwitchHash[] = L"${dataSwitch.sha256}";`,
    `constexpr wchar_t uninstallHash[] = L"${uninstall.sha256}";`,
    `constexpr wchar_t productVersion[] = L"${version}";`,
    `constexpr wchar_t archiveHash[] = L"${sha256}";`,
    `constexpr wchar_t scriptHash[] = L"${script.sha256}";`,
    `constexpr wchar_t expectedCandidate[] = L"${candidateId}";`,
    `constexpr uint64_t installedPayloadBytes = ${[...files.values()].reduce((size, file) => size + file.byteLength, 0)}ULL;`,
    'struct RuntimeFile { const wchar_t* path; const wchar_t* source; size_t offset; DWORD size; const wchar_t* hash; };',
    'constexpr RuntimeFile runtimeFiles[] = {',
    ...runtime.map(
      ({ path, source, offset, size, sha256 }) =>
        `  {${nativePath(path)}, ${nativePath(source)}, ${offset}, ${size}, L"${sha256}"},`,
    ),
    '};',
    'constexpr const wchar_t* runtimeDirectories[] = {',
    ...[...runtimeDirectories].sort().map((path) => `  ${nativePath(path)},`),
    '};',
    '',
  ].join('\n'),
);

const versionFields = [...version.split('.').map(Number), 0];
assert(versionFields.every((part) => part <= 65535));
const versionResource = versionFields.join(',');
const icon = resolve(import.meta.dir, '../../../apps/desktop/app-icon.ico');
function versionInfo(description: string, filename: string) {
  return [
    '1 VERSIONINFO',
    ` FILEVERSION ${versionResource}`,
    ` PRODUCTVERSION ${versionResource}`,
    ' FILEFLAGSMASK VS_FFI_FILEFLAGSMASK',
    ' FILEOS VOS_NT_WINDOWS32',
    ' FILETYPE VFT_APP',
    'BEGIN',
    ' BLOCK "StringFileInfo"',
    ' BEGIN',
    '  BLOCK "080404b0"',
    '  BEGIN',
    `   VALUE "FileDescription", "${description}"`,
    '   VALUE "ProductName", "Kite"',
    `   VALUE "FileVersion", "${version}"`,
    `   VALUE "ProductVersion", "${version}"`,
    `   VALUE "OriginalFilename", "${filename}"`,
    '  END',
    ' END',
    ' BLOCK "VarFileInfo"',
    ' BEGIN',
    '  VALUE "Translation", 0x0804, 1200',
    ' END',
    'END',
  ];
}

writeFileSync(
  join(work, 'maintenance.rc'),
  [
    '#pragma code_page(65001)',
    '#include "location-dialog.rc"',
    `106 RCDATA ${JSON.stringify(dataSwitch.path)}`,
    `1 RT_MANIFEST ${JSON.stringify(join(import.meta.dir, 'setup.manifest'))}`,
    `10 ICON ${JSON.stringify(icon)}`,
    `105 RCDATA ${JSON.stringify(uninstall.path)}`,
    ...versionInfo('Kite', 'Kite.exe'),
    '',
  ].join('\n'),
);
writeFileSync(
  join(work, 'setup.rc'),
  [
    '#pragma code_page(65001)',
    '#include "location-dialog.rc"',
    `106 RCDATA ${JSON.stringify(dataSwitch.path)}`,
    '104 RCDATA "maintenance.exe"',
    `1 RT_MANIFEST ${JSON.stringify(join(import.meta.dir, 'setup.manifest'))}`,
    `IDI_KITE ICON ${JSON.stringify(icon)}`,
    `101 RCDATA ${JSON.stringify(archive)}`,
    `102 RCDATA ${JSON.stringify(script.path)}`,
    `103 RCDATA ${JSON.stringify(license)}`,
    ...versionInfo('Kite Setup', 'KiteDesktopSetup.exe'),
    '',
  ].join('\n'),
);
console.log(JSON.stringify({ archiveSha256: sha256, candidateId }));
