import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { acquireProfileAccess } from '@kite-ai/agent/profile-access';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { acquireNodeArtifactAccess } from '../../electron/artifact-access';
import { acquireDesktopProfileAccess } from '../../electron/profile-access';

function helperAssets(name: string) {
  const bunExecutable = realpathSync(process.execPath);
  const helperPath = join(import.meta.dir, '../../electron', name);
  const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  return {
    bunExecutable,
    bunSha256: digest(bunExecutable),
    helperPath,
    helperSha256: digest(helperPath),
  };
}

test.skipIf(process.platform !== 'darwin')(
  'Main and Service independently retain the same preinstalled read-only artifact lock',
  async () => {
    const parent = realpathSync(temporaryDirectory('kite-readonly-app-'));
    const root = join(parent, 'native');
    const path = join(parent, '.use-native.lock');
    try {
      privateDirectory(root);
      writeFileSync(path, '', { mode: 0o400 });
      const original = lstatSync(path);
      const main = await acquireNodeArtifactAccess({
        root,
        ...helperAssets('artifact-access-helper.ts'),
      });
      try {
        const service = acquireArtifactAccess({ root, mode: 'shared' });
        try {
          expect(lstatSync(path).ino).toBe(original.ino);
          expect(lstatSync(path).mode).toBe(original.mode);
          chmodSync(path, 0o600);
          const exclusive = () => acquireArtifactAccess({ root, mode: 'exclusive' }).release();
          expect(exclusive).toThrow('Lock is busy.');
          main.close();
          expect(exclusive).toThrow('Lock is busy.');
        } finally {
          service.release();
        }
      } finally {
        main.close();
      }
      acquireArtifactAccess({ root, mode: 'exclusive' }).release();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'Main shares an existing read-only Profile lock and never recreates a missing lock',
  async () => {
    const dataRoot = realpathSync(temporaryDirectory('kite-readonly-profile-'));
    const profile = { dataRoot, profile: 'default' };
    const options = { profile, ...helperAssets('profile-access-helper.ts') };
    try {
      const initial = acquireProfileAccess(profile);
      const path = initial.lock.path;
      initial.lock.release();
      chmodSync(path, 0o400);
      const original = lstatSync(path);
      const main = await acquireDesktopProfileAccess(options);
      try {
        const service = acquireProfileAccess(profile);
        try {
          expect(lstatSync(path).ino).toBe(original.ino);
          expect(lstatSync(path).mode).toBe(original.mode);
        } finally {
          service.lock.release();
        }
      } finally {
        main.close();
      }
      unlinkSync(path);
      await expect(acquireDesktopProfileAccess(options)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(existsSync(path)).toBe(false);
    } finally {
      rmSync(dataRoot, { recursive: true, force: true });
    }
  },
);
