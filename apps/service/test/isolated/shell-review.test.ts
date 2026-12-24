import { expect } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, nativeTest } from './shell-configuration.fixture';

for (const answer of ['reject', 'approve_once', 'ask_user'] as const) {
  nativeTest(
    'one dangerous Shell review before dispatch: ' + answer,
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        review: answer,
        command: 'rm draft.txt',
      });
      const path = join(f.workspace, 'draft.txt');
      try {
        writeFileSync(path, 'synthetic');
        await f.submit();
        if (answer === 'ask_user') {
          await f.card('shell.command');
          expect(existsSync(path)).toBe(true);
          await f.approve('shell.command', 'approve-action');
        }
        await f.done();
        expect(f.a.reviews).toHaveLength(1);
        expect(f.a.reviews[0]).toMatchObject({
          purpose: 'dangerous_shell',
          command: 'rm draft.txt',
          reasons: ['data_loss'],
        });
        const jobs = (await f.store.listExecutions('s')).filter(
          (r) => r.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.authorization?.dispatched, JSON.stringify(jobs[0]?.result)).toBe(
          answer !== 'reject',
        );
        expect(existsSync(path)).toBe(answer === 'reject');
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(
          answer === 'ask_user' ? 1 : 0,
        );
      } finally {
        await f.close();
      }
    },
    15000,
  );
}
nativeTest(
  'sensitive reads are reviewed without sending their contents',
  async () => {
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      command: 'cat .env',
    });
    try {
      writeFileSync(join(f.workspace, '.env'), 'never-pass-this-to-reviewer');
      await f.submit();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      expect(JSON.stringify(f.a.reviews)).not.toContain('never-pass-this');
      expect(
        (await f.store.listExecutions('s')).find((r) => r.definitionId === 'shell.command')
          ?.authorization?.dispatched,
      ).toBe(false);
    } finally {
      await f.close();
    }
  },
  15000,
);
