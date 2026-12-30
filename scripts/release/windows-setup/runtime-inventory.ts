import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registryToolPaths } from '@kite-ai/service/runtime-assets';
import { windowsBootstrapFfi } from '../../../packages/agent/src/platform/windows-native-frontdoors';
import { isWindowsBootstrapPath } from '../windows-electron-bootstrap';

type Entry = { path: string; size: number; sha256: string };

// The installer only extracts two files. Preserve full Electron inventory checks
// even though Chromium and its resources aren't needed to run maintenance.
export function setupRuntimeInventory(
  files: ReadonlyMap<string, Uint8Array>,
  outer: readonly Entry[],
  inner: readonly Entry[],
) {
  const archive = files.get('native-manifest.json')?.buffer;
  function verify(source: string, entry: Entry | undefined) {
    const bytes = files.get(source);
    assert(entry && bytes && bytes.buffer === archive);
    assert(bytes.byteOffset >= 512 && bytes.byteOffset % 512 === 0);
    assert(
      entry.size > 0 &&
        bytes.length === entry.size &&
        createHash('sha256').update(bytes).digest('hex') === entry.sha256,
    );
    assert(isWindowsBootstrapPath(source));
    return { source, size: entry.size, sha256: entry.sha256, offset: bytes.byteOffset };
  }
  const electron = outer
    .filter((f) => f.path.startsWith('electron/'))
    .map((f) => verify(f.path, f));
  assert.equal(electron.length, [...files.keys()].filter((p) => p.startsWith('electron/')).length);
  const addon = electron.find((f) => f.source === `electron/${windowsBootstrapFfi}`);
  assert(addon);
  const node = registryToolPaths('win32').node;
  const runtime = [
    {
      ...verify(
        `terminal/${node}`,
        inner.find((f) => f.path === node),
      ),
      path: 'runtime/node.exe',
    },
    { ...addon, path: `runtime/${windowsBootstrapFfi}` },
  ].sort((a, b) => a.offset - b.offset);
  const digest = createHash('sha256');
  for (const file of runtime) digest.update(files.get(file.source)!);
  return { runtime, recoveryHash: digest.digest('hex') };
}
