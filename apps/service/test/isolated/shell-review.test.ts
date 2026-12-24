import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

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

for (const scenario of [
  'invalid-response',
  'changed-file',
  'cancel',
  'child',
  'background',
  'private',
  'manual',
] as const)
  nativeTest(
    'Dangerous Shell lifecycle ' + scenario,
    async () => {
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const f = await fixture({
        mode: scenario === 'manual' ? 'accept_edits' : 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        background: scenario === 'background',
        child: scenario === 'child',
        command: 'rm draft.txt',
        review: async () => {
          if (scenario === 'cancel' || scenario === 'changed-file') await wait;
          if (scenario === 'invalid-response')
            return '{"decision":"approve_once","reason":"x","extra":true}';
          return '{"decision":"approve_once","reason":"within scope"}';
        },
      });
      const path = join(f.workspace, 'draft.txt');
      try {
        writeFileSync(path, 'synthetic');
        await f.submit(
          'work',
          scenario === 'private' ? 'token=synthetic-authority-value' : undefined,
        );
        if (scenario === 'cancel' || scenario === 'changed-file') {
          await until(async () => (f.a.reviews.length === 1 ? true : undefined));
          expect(existsSync(path)).toBe(true);
          if (scenario === 'cancel')
            await f.runtime.cancelCommand({
              ...f.base,
              commandId: 'stop',
              targetCommandId: 'work',
            });
          else writeFileSync(path, 'replacement contents');
          release();
        }
        if (scenario === 'private' || scenario === 'manual') {
          await f.approve('shell.command', 'approve');
        }
        await f.done();
        const job = await until(async () => {
          const id =
            scenario === 'child'
              ? (await f.store.listExecutions('s')).find((e) => e.definitionId === 'agent/general')
                  ?.childSessionId
              : 's';
          if (id) {
            const row = (await f.store.listExecutions(id)).find(
              (e) => e.definitionId === 'shell.command',
            );
            if (row && ['succeeded', 'failed', 'cancelled'].includes(row.status)) return row;
          }
          return undefined;
        });
        const approved = ['background', 'child', 'private', 'manual'].includes(scenario);
        expect(job.authorization?.dispatched, JSON.stringify(job.result)).toBe(approved);
        expect(existsSync(path)).toBe(!approved);
        expect(f.a.reviews).toHaveLength(scenario === 'private' || scenario === 'manual' ? 0 : 1);
        if (scenario === 'child') {
          expect(f.a.reviews[0]?.context).toEqual([
            { source: 'user', text: '新任务：work' },
            { source: 'delegated', text: 'child-shell-task' },
          ]);
        }
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(
          ['manual', 'private'].includes(scenario) ? 1 : 0,
        );
        const db = new Database(f.profile.databasePath, { readonly: true });
        try {
          const records = db.query('SELECT state,reason,ended_at FROM shell_review').all() as {
            state: string;
            reason: string;
            ended_at: number;
          }[];
          expect(records).toHaveLength(scenario === 'manual' ? 0 : 1);
          if (scenario === 'cancel') expect(records[0]?.reason).toBe('shell_review_cancelled');
          expect(records.every((r) => r.ended_at > 0)).toBe(true);
        } finally {
          db.close();
        }
      } finally {
        release();
        await f.close();
      }
    },
    22000,
  );
