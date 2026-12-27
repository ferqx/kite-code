import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import {
  discoverWindowsToolDirectories,
  unambiguousWindowsTools,
} from '../../src/windows-tool-directories';

const windows = process.platform === 'win32';

test.skipIf(!windows)(
  'a multi-root search variable respects quoted directories and custom extensions',
  async () => {
    const home = temporaryDirectory('kite-sdk-list-');
    try {
      const first = join(home, 'alpha tools');
      const second = join(home, 'beta tools');
      privateDirectory(first);
      privateDirectory(join(second, 'bin'));
      createPrivateText(join(first, 'alpha.cmd'), '');
      createPrivateText(join(second, 'bin', 'beta.custom'), '');
      const value = ['.', '"' + first + '"', 'relative', second, first].join(';');
      for (const key of ['GOPATH', 'CUSTOM_TOOL_PATH']) {
        const tools = await discoverWindowsToolDirectories(
          { HOME: home, [key]: value, PathExt: '.CMD; .CUSTOM ' },
          false,
          AbortSignal.timeout(2500),
        );
        expect(unambiguousWindowsTools(tools)).toEqual([first, join(second, 'bin')]);
      }
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

test.skipIf(!windows)(
  'child junctions, unselected versions and grandchildren stay out of PATH',
  async () => {
    const home = temporaryDirectory('kite-scoped-sdk-');
    try {
      const root = join(home, 'sdk');
      const target = join(home, 'external');
      for (const dir of [target, join(root, 'v2.0'), join(root, 'tools', 'nested')]) {
        privateDirectory(dir);
        createPrivateText(join(dir, 'hidden.exe'), '');
      }
      await fs.symlink(target, join(root, 'redirect'), 'junction');
      createPrivateText(join(root, 'tools', 'allowed.exe'), '');
      const tools = await discoverWindowsToolDirectories(
        { SDK_ROOT: root },
        false,
        AbortSignal.timeout(2500),
      );
      expect(tools.map(({ dir }) => dir)).toEqual([join(root, 'tools')]);
    } finally {
      removeTemporaryDirectory(home);
    }
  },
);

test.skipIf(!windows)(
  'all direct children participate in command conflicts across batches',
  async () => {
    const root = temporaryDirectory('kite-wide-sdk-');
    try {
      const folders = Array.from({ length: 33 }, (_, i) =>
        join(root, `tools-${String(i).padStart(2, '0')}`),
      );
      for (const dir of folders) privateDirectory(dir);
      createPrivateText(join(folders[0]!, 'shared.exe'), '');
      createPrivateText(join(folders[1]!, 'unique.exe'), '');
      createPrivateText(join(folders[32]!, 'SHARED.cmd'), '');
      const tools = await discoverWindowsToolDirectories(
        { SDK_ROOT: root },
        false,
        AbortSignal.timeout(2500),
      );
      expect(tools.map(({ dir }) => dir)).toEqual([folders[0]!, folders[1]!, folders[32]!]);
      expect(unambiguousWindowsTools(tools)).toEqual([folders[1]!]);
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);

test.skipIf(!windows)(
  'large tool directories retain commands throughout enumeration',
  async () => {
    const root = temporaryDirectory('kite-large-sdk-');
    try {
      createPrivateText(join(root, 'aaa.exe'), '');
      for (let i = 0; i < 1024; i++) createPrivateText(join(root, `data-${i}.txt`), '');
      createPrivateText(join(root, 'zzz.exe'), '');
      const tools = await discoverWindowsToolDirectories(
        { SDK_ROOT: root },
        false,
        AbortSignal.timeout(2500),
      );
      expect(tools.map(({ commands }) => [...commands].sort())).toEqual([['AAA', 'ZZZ']]);
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  15000,
);

test.skipIf(!windows)(
  'cancellation discards prior commands and stops further child batches',
  async () => {
    const root = temporaryDirectory('kite-cancel-sdk-');
    const controller = new AbortController();
    const open = fs.opendir;
    const probe = spyOn(fs, 'opendir').mockImplementation((async (path: string) => {
      const handle = await open(path);
      if (path === join(root, 'child-0')) controller.abort();
      return handle;
    }) as typeof open);
    try {
      createPrivateText(join(root, 'main.exe'), '');
      for (let i = 0; i < 40; i++) privateDirectory(join(root, `child-${i}`));
      const tools = await discoverWindowsToolDirectories(
        { SDK_ROOT: root },
        false,
        controller.signal,
      );
      expect(controller.signal.aborted).toBe(true);
      expect(tools).toEqual([]);
      expect(probe.mock.calls.length).toBeLessThanOrEqual(33);
    } finally {
      probe.mockRestore();
      removeTemporaryDirectory(root);
    }
  },
);
