import { expect } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, nativeTest } from './shell-configuration.fixture';

for (const mode of ['auto', 'accept_edits'] as const)
  nativeTest(
    'host Shell runs only the requested system temporary file effects without approval in ' + mode,
    async () => {
      const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kite-temp-scope-')));
      const target = join(scratch, 'note.txt'),
        moved = join(scratch, 'moved.txt');
      writeFileSync(target, 'OLD');
      const command = [
        "printf 'NEW' > " + target,
        'mv ' + target + ' ' + moved,
        'cat ' + moved,
      ].join(' && ');
      const f = await fixture({
        mode,
        hostBoundary: true,
        ordinaryHostTools: true,
        persistentPermissions: true,
        command,
        review: 'reject',
      });
      try {
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter((e) => e.kind === 'job');
        expect(f.a.reviews).toHaveLength(0);
        expect(jobs.map((job) => job.status)).toEqual(['succeeded']);
        expect(readFileSync(moved, 'utf8')).toBe('NEW');
        expect(existsSync(target)).toBe(false);
        expect(
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
            })
          ).interactions,
        ).toHaveLength(0);
      } finally {
        await f.close();
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    20000,
  );
