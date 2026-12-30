import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  parseWindowsNativeInstallationMarker,
  windowsNativeFrontdoorNames,
} from '../../../apps/cli/host/windows-native-installation';
import { setupRuntimeInventory } from '../../../scripts/release/windows-setup/runtime-inventory';

const modulePath = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
function subprocess(code: string) {
  const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 4000 });
  if (child.error || child.status !== 0)
    process.stderr.write(child.stderr || `${String(child.error ?? child.signal)}\n`);
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(0);
  expect(child.stderr).toBe('');
  expect(child.stdout).toBe('owned-close-confirmed\n');
}

test('Windows maintenance uses the two existing archive entries in tar order, rejecting drift in either manifest', () => {
  const data = Buffer.alloc(4096);
  const files = new Map([['native-manifest.json', data.subarray(0, 8)]]);
  const hash = (part: Uint8Array) => createHash('sha256').update(part).digest('hex');
  function add(path: string, offset: number, inner = false) {
    const bytes = data.subarray(offset, offset + 8).fill(offset / 512);
    files.set((inner ? 'terminal/' : '') + path, bytes);
    return { path, size: bytes.length, sha256: hash(bytes) };
  }
  const app = add('electron/electron.exe', 512);
  const ffi = add('electron/kite-bootstrap-ffi.node', 1024);
  const node = add('registry-tools/node/bin/node.exe', 2048, true);
  const read = () => setupRuntimeInventory(files, [app, ffi], [node]);
  const { runtime, recoveryHash } = read();
  expect(runtime.map((f) => f.path)).toEqual([
    'runtime/kite-bootstrap-ffi.node',
    'runtime/node.exe',
  ]);
  expect(recoveryHash).toBe(
    hash(Buffer.concat([data.subarray(1024, 1032), data.subarray(2048, 2056)])),
  );
  for (const offset of [512, 1024, 2048]) {
    const original = data[offset]!;
    data[offset] = 0;
    expect(read).toThrow();
    data[offset] = original;
  }
  files.delete('terminal/' + node.path);
  expect(read).toThrow();
});

// These isolated mocks observe actual public-owner control flow, not Windows native qualification.
test('Windows selection namespace unknown close retains its original EX', () => {
  subprocess(installerScript('selection'));
});
test('Windows DELETE acquisition unknown retains every original EX while ordinary rejection releases', () => {
  subprocess(installerScript('removal'));
});

test('Windows uninstall identifies an in-use candidate and releases all acquired locks before retry', () => {
  subprocess(installerScript('busy'));
});

test('Windows Setup waits once across transient conflicts and never retries unknown cleanup', () => {
  subprocess(`
import assert from 'node:assert/strict';
import { waitForSetupFiles } from ${JSON.stringify(modulePath('scripts/release/windows-setup/wait-for-files.ts'))};
import { WindowsNativeCandidateInUseError } from ${JSON.stringify(modulePath('scripts/release/windows-native-install.ts'))};
import { WindowsInstallationFilesInUseError } from ${JSON.stringify(modulePath('packages/agent/src/platform/windows-installation-removal.ts'))};
const busy = new WindowsNativeCandidateInUseError(Error('owner_busy'));
const events = [];
const conflicts = [busy, new WindowsInstallationFilesInUseError('windows_installation_files_in_use')];
const result = await waitForSetupFiles(() => {
  events.push('attempt');
  if (conflicts.length) throw conflicts.shift();
  return 'installed';
}, () => events.push('wait'));
assert.equal(result, 'installed');
assert.deepEqual(events, ['attempt', 'wait', 'attempt', 'attempt']);
for (const failure of [new AggregateError([busy], 'native_windows_close_unknown'), Error('owner_busy')]) {
  await assert.rejects(waitForSetupFiles(() => { throw failure; }, () => assert.fail()), e => e === failure);
}
let now = 0;
Object.defineProperty(performance, 'now', {value: () => now});
await assert.rejects(waitForSetupFiles(() => { now += 5500; throw busy; }, () => assert.fail()), e => e === busy);
console.log('owned-close-confirmed');
`);
});

test('Windows Setup reports only closed error codes to the native dialog', () => {
  const code = `
import { reportSetupFailure } from ${JSON.stringify(modulePath('scripts/release/windows-setup/failure.ts'))};
reportSetupFailure(Object.assign(Error('private file path'),{code:'native_windows_candidate_in_use'}));
reportSetupFailure(Error('var bundled = private data'));
reportSetupFailure(Error('windows_installation_removal_unknown'));
reportSetupFailure(Error('native_archive_rolled_back',{cause:Error('windows_path_security_denied',{cause:Error('windows_create_directory_win32_206')})}));
reportSetupFailure(new AggregateError([Error('private source pathname'), Error('close failed')], 'native_archive_close_unknown'));
reportSetupFailure(new AggregateError([Error('native_archive_invalid'), Error('close failed')], 'native_windows_close_unknown'));
`;
  const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 4000 });
  expect(child.status).toBe(0);
  expect(child.stderr.trim().split(/\r?\n/u)).toEqual([
    'KITE_SETUP_FAILURE native_windows_candidate_in_use',
    'KITE_SETUP_FAILURE operation_failed',
    'KITE_SETUP_FAILURE windows_installation_removal_unknown',
    'KITE_SETUP_DIAGNOSTIC windows_create_directory_win32_206',
    'KITE_SETUP_FAILURE native_archive_rolled_back windows_path_security_denied',
    'KITE_SETUP_FAILURE native_archive_close_unknown operation_failed',
    'KITE_SETUP_FAILURE native_windows_close_unknown native_archive_invalid',
  ]);
});

test('Windows Native rollback preflights the same-nonce Terminal before publication', () => {
  subprocess(installerScript('registration'));
});

test('Windows Native completed publication with unknown original HANDLE close retains selection and resources', () => {
  subprocess(installerScript('move'));
});

test('Windows Native scratch cleanup retries sharing conflicts and stops on unknown acquisition', () => {
  const removalModule = modulePath('packages/agent/src/platform/windows-installation-removal.ts');
  subprocess(`
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
const { WindowsInstallationFilesInUseError, WindowsInstallationRemovalAcquireUnknownError } =
  await import(${JSON.stringify(removalModule)});
const busy = new WindowsInstallationFilesInUseError('windows_installation_files_in_use');
const unknown = new WindowsInstallationRemovalAcquireUnknownError(busy, Error('close failed'));
const input = { root: '/owned-scratch', inventory: [] };
const owner = {};
let failures = [], calls = 0, clock = 0;
mock.module(${JSON.stringify(removalModule)}, () => ({
  WindowsInstallationFilesInUseError,
  retainWindowsInstallationRemoval(request) {
    assert.equal(request, input);
    calls++;
    if (failures.length) throw failures.shift();
    return owner;
  },
}));
Object.defineProperty(performance, 'now', { value: () => clock });
Atomics.wait = (_buffer, _index, _value, duration) => { clock += duration; return 'timed-out'; };
const { retainWindowsNativeScratchRemoval } =
  await import(${JSON.stringify(modulePath('scripts/release/windows-native-scratch.ts'))});
failures = [busy, busy];
assert.equal(retainWindowsNativeScratchRemoval(input), owner);
assert.equal(calls, 3);
assert.equal(clock, 700);
calls = 0; clock = 0; failures = Array(30).fill(busy);
assert.throws(() => retainWindowsNativeScratchRemoval(input), error =>
  error.message === 'native_windows_scratch_in_use' && error.cause === busy);
assert.equal(clock, 5500);
assert.equal(calls, 17);
calls = 0; clock = 0; failures = [unknown];
assert.throws(() => retainWindowsNativeScratchRemoval(input), error => error === unknown);
assert.equal(calls, 1);
assert.equal(clock, 0);
console.log('owned-close-confirmed');
`);
});

function installerScript(scenario: 'selection' | 'removal' | 'registration' | 'move' | 'busy') {
  return `
import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
Object.defineProperty(process, 'platform', { value: 'win32' });
Object.defineProperty(process, 'arch', { value: 'x64' });
mock.module('node:path', () => ({ ...path, ...path.posix }));
const { WindowsInstallationRemovalAcquireUnknownError } = await import(${JSON.stringify(modulePath('packages/agent/src/platform/windows-installation-removal.ts'))});
const { LockBusyError } = await import(${JSON.stringify(modulePath('packages/agent/src/platform/locks.ts'))});
const { windowsNodeNativeVerifier } = await import(${JSON.stringify(modulePath('packages/agent/src/platform/windows-native-frontdoors.ts'))});
const { requireElectronRuntime } = await import(${JSON.stringify(modulePath('apps/service/src/runtime-assets.ts'))});
const a = 'a'.repeat(64), b = 'b'.repeat(64);
const manifest = { electronRuntime: { version: '44.3.0', nodeVersion: '24.20.0' } };
const regions = new Set(), events = [], scratchEntries = new Set(), transferHandles = new Set();
const owned = { terminalPrefix: '/terminal', nativePrefix: '/owned-registration', nonce: 'c'.repeat(32), candidateId: a, version: 1 };
let mode = ${JSON.stringify(scenario)};
const primary = Error('original-admission-error'), cleanup = Error('original-close-error');
const unknown = new WindowsInstallationRemovalAcquireUnknownError(primary, cleanup);
mock.module('node:fs', () => ({ ...fs,
  existsSync(path) { return mode === 'move' && path.includes('/stage-') ? scratchEntries.has(path) : true; }, realpathSync: value => value,
  readdirSync(path) {
    if (path.endsWith('/releases')) return [a, b];
    if (path.endsWith('/bin') || path.endsWith(a) || path.endsWith(b)) return [];
    return ['.kite-native-install.json', 'active', 'bin', 'releases'];
  },
  lstatSync(path) {
    const file = path.endsWith('/active') || path.endsWith('/.kite-native-install.json');
    return { isSymbolicLink: () => false, isDirectory: () => !file, isFile: () => file };
  },
}));
mock.module(${JSON.stringify(modulePath('packages/agent/src/platform/locks.ts'))}, () => ({
  LockBusyError,
  acquireInheritedSharedFileLock() { throw Error('unexpected-inherited-lock'); },
  attachLockResource() { throw Error('unexpected-lock-resource'); },
  acquireFileLock(path, kind) {
    assert.equal(kind, 'exclusive');
    if (mode === 'busy' && path.endsWith('-use-' + b)) throw new LockBusyError('Lock is busy.');
    assert.equal(regions.has(path), false);
    regions.add(path); events.push('acquire:' + path);
    let closed = false;
    return { release() { if (!closed) { regions.delete(path); events.push('close:' + path); closed = true; } } };
  },
}));
mock.module(${JSON.stringify(modulePath('packages/agent/src/platform/windows-installation-coordination.ts'))}, () => ({
  deriveNativeWindowsUseKeys() { throw Error('unexpected-native-use-keys'); },
  windowsInstallationCoordination(prefix) {
    return { prefix, root: prefix + '-coord', selectionLockPath: prefix + '-selection',
      candidateLockPath: id => prefix + '-use-' + id, verify() {},
      release() { events.push('coord-close:' + prefix); if (mode === 'selection') throw cleanup; },
    };
  },
}));
mock.module(${JSON.stringify(modulePath('packages/agent/src/platform/windows-path-security.ts'))}, () => ({
  privateDirectory(path) { if(mode === 'move') scratchEntries.add(path); },
  defaultWindowsPathSecurity() { return {
    verifyDirectory() {}, readScopeFile() { return Buffer.from(a + '\\n' + b + '\\n'); },
    writePrivateFile(path) { scratchEntries.add(path); events.push('write'); }, syncPrivateFile() { events.push('flush'); },
    movePrivateEntry(from,to,replace) {
      assert.equal(replace,true); assert.equal(to,'/owned-move/active'); assert.ok(scratchEntries.has(from));
      scratchEntries.delete(from); transferHandles.add(to); events.push('move-completed'); throw cleanup;
    },
  }; },
}));
mock.module(${JSON.stringify(modulePath('apps/cli/host/windows-native-installation.ts'))}, () => ({
  readWindowsNativeInstallation(root) { return { root, bootstrap: { candidateId: a, files: [{ name: windowsNodeNativeVerifier }] } }; },
  retainWindowsNativeFrontdoor() { return { verify() { if(mode !== 'move') throw primary; }, release() { events.push('frontdoor-close'); } }; },
  parseWindowsNativeInstallationMarker: value => value,
  windowsNativeFrontdoorNames: [],
}));
mock.module(${JSON.stringify(modulePath('apps/service/src/runtime-assets.ts'))}, () => ({
  requireElectronRuntime,
  retainWindowsTerminalRuntimeFiles() { throw Error('unexpected-terminal-file-pin'); },
}));
mock.module(${JSON.stringify(modulePath('apps/service/src/native-runtime-assets.ts'))}, () => ({
  retainWindowsNativeRuntimeFiles() { throw Error('unexpected-native-file-pin'); },
  verifyNativeRuntimeBundle(root) { return { digest: root.endsWith(b) ? b : a, terminal: { manifest } }; },
}));
mock.module(${JSON.stringify(modulePath('scripts/release/native-archive.ts'))}, () => ({
  createWindowsNativeArchiveScratch() { throw Error('unexpected-archive-scratch'); },
  unpackNativeBundle() { throw Error('unexpected-archive-input'); },
}));
mock.module(${JSON.stringify(modulePath('apps/cli/host/cli-registration.ts'))}, () => ({
  OWNED_CLI_REGISTRATION_FILE: '.cli-registration.json',
  readCLIRegistration() { return mode === 'registration' ? owned : undefined; }, sameCLIRegistration: (a,b) => a === b,
}));
mock.module(${JSON.stringify(modulePath('scripts/release/cli-registration.ts'))}, () => ({
  acquireCLIRegistrationLocks(prefixes) {
    return prefixes.map(prefix => {
      const lock = prefix + '-selection';
      assert.equal(regions.has(lock), false); regions.add(lock); events.push('acquire:' + lock);
      return { release() { regions.delete(lock); events.push('close:' + lock); } };
    });
  },
  assertCLIRegistrationRuntime() { throw Error('unexpected-registration-runtime-check'); },
  registerNativeCLIWhileLocked() { throw Error('unexpected-register'); },
  unregisterNativeCLIWhileLocked() {}, verifyCLIRegistrationTargetWhileLocked(target, locks) { assert.equal(mode, 'registration'); assert.equal(target, '/terminal'); assert.equal(locks.length, 2); events.push('target-preflight'); throw primary; },
}));
mock.module(${JSON.stringify(modulePath('packages/agent/src/platform/windows-installation-removal.ts'))}, () => ({
  WindowsInstallationRemovalAcquireUnknownError,
  windowsInstallationRemovalReader() { throw Error('unexpected-removal-reader'); },
  retainWindowsInstallationRemoval() { if(mode === 'move') return { remove() { events.push('scratch-removed'); scratchEntries.clear(); }, release() { events.push('scratch-close'); } }; throw mode === 'unknown' ? unknown : primary; },
}));
const { rollbackWindowsNativeBundle, uninstallWindowsNativeBundle } = await import(${JSON.stringify(modulePath('scripts/release/windows-native-install.ts'))});
if (mode === 'move') {
  assert.throws(() => rollbackWindowsNativeBundle('/owned-move'), error => error === cleanup);
  assert.deepEqual([...regions], ['/owned-move-selection']);
  assert.deepEqual([...transferHandles], ['/owned-move/active']);
  assert.deepEqual(events, ['acquire:/owned-move-selection', 'write', 'flush', 'move-completed']);
  assert.equal(events.some(event=> /close|removed/.test(event)),false);
} else if (mode === 'registration') {
  assert.throws(() => rollbackWindowsNativeBundle('/owned-registration'), error => error === primary);
  assert.equal(regions.size, 0);
  assert.deepEqual(events, ['acquire:/owned-registration-selection', 'acquire:/terminal-selection', 'target-preflight', 'frontdoor-close', 'coord-close:/owned-registration', 'close:/terminal-selection', 'close:/owned-registration-selection']);
} else if (mode === 'selection') {
  const prefix = '/owned-selection';
  assert.throws(() => rollbackWindowsNativeBundle(prefix), error => {
    assert.equal(error.message, 'native_windows_close_unknown');
    assert.deepEqual(error.errors, [primary, cleanup]); return true;
  });
  assert.deepEqual([...regions], [prefix + '-selection']);
  assert.deepEqual(events, ['acquire:' + prefix + '-selection', 'frontdoor-close', 'coord-close:' + prefix]);
} else if (mode === 'busy') {
  assert.throws(() => uninstallWindowsNativeBundle('/owned-busy', undefined, undefined, '/retained'), error => error.code === 'native_windows_candidate_in_use');
  assert.equal(regions.size, 0);
  assert.ok(events.includes('close:/owned-busy-use-' + a));
  assert.ok(!events.some(event => event.includes('/retained')));
} else {
  mode = 'ordinary';
  assert.throws(() => uninstallWindowsNativeBundle('/owned-ordinary'), error => error === primary);
  assert.equal(regions.size, 0);
  assert.deepEqual(events.filter(event => event.startsWith('close:')), [
    'close:/owned-ordinary-use-' + createHash('sha256').update(b + '\\0terminal').digest('hex'),
    'close:/owned-ordinary-use-' + b,
    'close:/owned-ordinary-use-' + createHash('sha256').update(a + '\\0terminal').digest('hex'),
    'close:/owned-ordinary-use-' + a, 'close:/owned-ordinary-selection',
  ]);
  assert.ok(events.indexOf('coord-close:/owned-ordinary') < events.indexOf('close:/owned-ordinary-selection'));
  events.length = 0; mode = 'unknown';
  assert.throws(() => uninstallWindowsNativeBundle('/owned-unknown'), error => error === unknown);
  assert.deepEqual([...regions], ['/owned-unknown-selection', '/owned-unknown-use-' + a, '/owned-unknown-use-' + createHash('sha256').update(a + '\\0terminal').digest('hex'), '/owned-unknown-use-' + b, '/owned-unknown-use-' + createHash('sha256').update(b + '\\0terminal').digest('hex')]);
  assert.deepEqual(unknown.errors, [primary, cleanup]);
  assert.equal(events.some(event => event.startsWith('close:') || event.startsWith('coord-close:')), false);
}
console.log('owned-close-confirmed');
`;
}

test('Windows Native marker seals all four ordered bootstrap identities and rejects unsealed fields', () => {
  const root = 'C:\\private\\native';
  const value = {
    version: 2,
    root,
    bootstrap: {
      candidateId: 'a'.repeat(64),
      files: windowsNativeFrontdoorNames.map((name) => ({
        name,
        size: 128,
        sha256: 'b'.repeat(64),
      })),
    },
  };
  const marker = parseWindowsNativeInstallationMarker(value, root);
  expect(marker.bootstrap.files.map((file) => file.name)).toEqual([
    'kite.exe',
    'kite-tui.exe',
    'kite-desktop.exe',
    'native-verifier.exe',
  ]);
  expect(Object.isFrozen(marker.bootstrap.files)).toBe(true);
  expect(() => parseWindowsNativeInstallationMarker({ ...value, extra: true }, root)).toThrow(
    'native_windows_install_identity_mismatch',
  );
  expect(() =>
    parseWindowsNativeInstallationMarker(
      { ...value, bootstrap: { ...value.bootstrap, files: [...value.bootstrap.files].reverse() } },
      root,
    ),
  ).toThrow('native_windows_install_identity_mismatch');
  expect(() => parseWindowsNativeInstallationMarker(value, 'C:\\other')).toThrow(
    'native_windows_install_identity_mismatch',
  );
  expect(() =>
    parseWindowsNativeInstallationMarker(
      { ...value, bootstrap: { ...value.bootstrap, files: value.bootstrap.files.slice(0, 3) } },
      root,
    ),
  ).toThrow('native_windows_install_identity_mismatch');
});
