import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifactRelativePath } from '../../../src/artifact-port';
import type { WorkingInputRecord } from '../../../src/input-working-files';
import type { ArtifactReference } from '../../../src/storage/types';
import { createWorkingInputFiles } from '../../../src/tools/input-working-files';

const bytes = new TextEncoder().encode('immutable original');
const reference: ArtifactReference = {
  id: 'input-file-import',
  storeId: 'store',
  sessionId: 'session',
  subjectId: 'owner',
  scope: { kind: 'session', id: 'session' },
  hash: createHash('sha256').update(bytes).digest('hex'),
  size: String(bytes.length),
  mediaType: 'application/octet-stream',
};

for (const scenario of [
  'missing',
  'tampered',
  'hardlink',
  'symlink',
  'replaced',
  'cancel',
  'protected',
  'wrong-hash',
  'valid',
]) {
  test('read-only artifact binding: ' + scenario, async () => {
    const root = await mkdtemp(join(realpathSync.native(tmpdir()), 'kite-bind-'));
    try {
      const relativePath = artifactRelativePath(reference.hash);
      const path = join(root, relativePath);
      const rootUri = pathToFileURL(root).href;
      const port = createWorkingInputFiles({
        protectedPaths: scenario === 'protected' ? [root] : [],
      });
      const input = { rootUri, relativePath, reference, existing: null };
      if (scenario === 'missing') {
        await expect(port.inspect(input)).rejects.toThrow();
        expect(await readdir(root)).toEqual([]);
        return;
      }
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, bytes, { mode: 0o600 });
      if (scenario === 'valid' || scenario === 'replaced') {
        const ids = await port.inspect(input);
        const existing: WorkingInputRecord = {
          ...ids,
          state: 'bound',
          workspaceRootUri: rootUri,
          resourceRootUri: rootUri,
          workingRelativePath: relativePath,
          commandId: 'command',
          importId: 'import',
          inputRefId: reference.id,
        };
        if (scenario === 'valid') {
          expect(await port.inspect({ ...input, existing })).toEqual(ids);
          expect(await readdir(root)).toEqual(['blobs']);
          expect(await readFile(path)).toEqual(Buffer.from(bytes));
        } else {
          await rename(path, path + '.saved');
          await writeFile(path, bytes);
          await expect(port.inspect({ ...input, existing })).rejects.toThrow();
        }
        return;
      }
      if (scenario === 'tampered') await writeFile(path, 'bad');
      if (scenario === 'hardlink') await link(path, path + '.link');
      if (scenario === 'symlink') {
        await rename(dirname(path), dirname(path) + '.saved');
        await symlink(dirname(path) + '.saved', dirname(path), 'dir');
      }
      if (scenario === 'wrong-hash') input.relativePath = artifactRelativePath('0'.repeat(64));
      await expect(
        port.inspect({ ...input, signal: scenario === 'cancel' ? AbortSignal.abort() : undefined }),
      ).rejects.toThrow();
      expect(await readFile(path)).toEqual(
        scenario === 'tampered' ? Buffer.from('bad') : Buffer.from(bytes),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
