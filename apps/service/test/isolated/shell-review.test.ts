import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

for (const answer of ['reject', 'approve_once', 'changed-target'] as const)
  nativeTest(
    'Auto reviews a named local Git push offline: ' + answer,
    async () => {
      const command = 'git push origin HEAD:refs/heads/demo';
      let changeRemote!: () => void;
      const f = await fixture({
        hostBoundary: true,
        persistentPermissions: true,
        mode: 'auto',
        review:
          answer === 'changed-target'
            ? async () => {
                changeRemote();
                return JSON.stringify({
                  risk: 'high',
                  authorization: 'high',
                  scopeMatch: 'matched',
                  prohibited: false,
                  reason: 'approved original local repository',
                });
              }
            : answer,
        command,
      });
      try {
        const git = (...args: string[]) =>
          execFileSync('/usr/bin/git', args, {
            cwd: f.workspace,
            env: {
              PATH: '/usr/bin:/bin',
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
            },
          })
            .toString()
            .trim();
        git('init', '-q');
        git(
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          'commit',
          '--allow-empty',
          '-qm',
          'fixture',
        );
        git('init', '--bare', '-q', 'fixture.git');
        git('remote', 'add', 'origin', './fixture.git');
        if (answer === 'changed-target') {
          git('init', '--bare', '-q', 'changed.git');
          changeRemote = () => {
            git('remote', 'set-url', 'origin', './changed.git');
          };
        }
        await f.submit();
        await f.runtime.waitForCommand('work', { timeoutMs: 20000 });
        const jobs = (await f.store.listExecutions('s')).filter(
          (e) => e.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        expect(f.a.reviews).toHaveLength(1);
        expect(f.a.reviews[0]?.reasons).toContain('remote_change');
        expect(jobs[0]?.authorization?.dispatched).toBe(answer === 'approve_once');
        if (answer === 'approve_once') {
          expect(jobs[0]?.status, JSON.stringify(jobs[0]?.result)).toBe('succeeded');
          expect(git('--git-dir=fixture.git', 'rev-parse', 'refs/heads/demo')).toBe(
            git('rev-parse', 'HEAD'),
          );
        } else expect(existsSync(join(f.workspace, 'fixture.git/refs/heads/demo'))).toBe(false);
        if (answer === 'changed-target') {
          expect(git('remote', 'get-url', 'origin')).toBe('./changed.git');
          expect(existsSync(join(f.workspace, 'changed.git/refs/heads/demo'))).toBe(false);
        }
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    30000,
  );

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
        await f.done();
        expect(f.a.reviews).toHaveLength(1);
        expect(f.a.reviews[0]).toMatchObject({
          purpose: 'dangerous_shell',
          command: 'rm draft.txt',
          workdir: f.workspace,
          reasons: ['data_loss'],
        });
        const jobs = (await f.store.listExecutions('s')).filter(
          (r) => r.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.authorization?.dispatched, JSON.stringify(jobs[0]?.result)).toBe(
          answer === 'approve_once',
        );
        expect(existsSync(path)).toBe(answer !== 'approve_once');
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    15000,
  );
}
nativeTest(
  'Auto reviews replacement of existing targets before move, archive copy or descriptor truncation',
  async () => {
    const commands = ['mv source target', 'cp -a source target', 'printf ok 2> target'];
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      commands,
    });
    try {
      writeFileSync(join(f.workspace, 'source'), 'incoming');
      writeFileSync(join(f.workspace, 'target'), 'retain');
      await f.submit();
      await f.done();
      expect(f.a.reviews.map((review) => review.command)).toEqual(commands);
      const jobs = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.command',
      );
      expect(jobs.map((row) => row.authorization?.dispatched)).toEqual([false, false, false]);
      expect(readFileSync(join(f.workspace, 'target'), 'utf8')).toBe('retain');
      expect(readFileSync(join(f.workspace, 'source'), 'utf8')).toBe('incoming');
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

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
          return '{"risk":"high","authorization":"medium","scopeMatch":"matched","prohibited":false,"reason":"approved","recommendation":"Use a dry run."}';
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
        if (scenario === 'manual') {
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
        const approved = ['background', 'child', 'manual'].includes(scenario);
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
          scenario === 'manual' ? 1 : 0,
        );
        const db = new Database(f.profile.databasePath, { readonly: true });
        try {
          const records = db
            .query('SELECT state,reason,ended_at FROM shell_review WHERE action_domain IS NULL')
            .all() as {
            state: string;
            reason: string;
            ended_at: number;
          }[];
          expect(records).toHaveLength(scenario === 'manual' ? 0 : 1);
          expect(
            db.query("SELECT state FROM shell_review WHERE action_domain='delegation'").all(),
          ).toEqual([]);
          if (scenario === 'child') {
            const spawn = (await f.store.listExecutions('s')).find(
              (e) => e.definitionId === 'task.spawn',
            );
            expect(spawn).toMatchObject({
              status: 'succeeded',
              authorization: { dispatched: true },
            });
            expect(spawn?.authorization?.check).toBeUndefined();
            expect(spawn?.authorization?.human).toBeUndefined();
            expect(records[0]?.state).toBe('approve_once');
          }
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

async function confirmRemoval(f: Awaited<ReturnType<typeof fixture>>, approve: boolean) {
  const card = await f.card('shell.command');
  expect(card.request).toMatchObject({
    options: [{ kind: 'once' }],
    input: { command: expect.stringContaining('clean -fd') },
  });
  await f.runtime.answerInteraction({
    ...f.base,
    presentationSessionId: 's',
    commandId: 'decide-removal',
    interactionId: card.id,
    expectedRevision: card.revision,
    answer: approve
      ? { kind: 'approval', decision: 'approve', optionId: 'once' }
      : { kind: 'approval', decision: 'deny' },
  });
}
for (const mode of ['accept_edits', 'auto', 'full'] as const)
  for (const review of ['reject', 'approve_once'] as const)
    nativeTest(
      mode + ' git clean preview and actual removal ' + review,
      async () => {
        const f = await fixture({
          hostBoundary: true,
          persistentPermissions: true,
          mode,
          review,
          commands: ['git clean -nd', 'git clean -fd'],
        });
        try {
          execFileSync('git', ['init', '-q'], {
            cwd: f.workspace,
            env: {
              PATH: process.env.PATH,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
            },
          });
          const path = join(f.workspace, 'draft.txt');
          writeFileSync(path, 'synthetic');
          await f.submit();
          await confirmRemoval(f, review === 'approve_once');
          await f.done();
          const jobs = (await f.store.listExecutions('s')).filter(
            (e) => e.definitionId === 'shell.command',
          );
          expect(jobs).toHaveLength(2);
          expect(jobs[0]?.status).toBe('succeeded');
          expect(jobs[1]?.authorization?.dispatched).toBe(review === 'approve_once');
          expect(existsSync(path)).toBe(review === 'reject');
          expect(f.a.reviews).toHaveLength(0);
          expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(1);
        } finally {
          await f.close();
        }
      },
      15000,
    );

for (const scenario of ['git-replacement', 'narrow', 'timeout'] as const)
  nativeTest(
    'invalidate pending approval on ' + scenario,
    async () => {
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        command: scenario === 'git-replacement' ? 'git clean -fd' : 'rm draft.txt',
        review: async () => {
          await barrier;
          return '{"risk":"high","authorization":"medium","scopeMatch":"matched","prohibited":false,"reason":"approved","recommendation":"Use a dry run."}';
        },
      });
      try {
        if (scenario === 'git-replacement')
          execFileSync('git', ['init', '-q'], {
            cwd: f.workspace,
            env: {
              PATH: process.env.PATH,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
            },
          });
        const path = join(f.workspace, 'draft.txt');
        writeFileSync(path, 'original');
        await f.submit();
        if (scenario === 'git-replacement') await f.card('shell.command');
        else await until(async () => (f.a.reviews.length === 1 ? true : undefined));
        if (scenario === 'narrow') {
          const current = await f.permissionManagement.readMode(f.base);
          await f.permissionManagement.setMode({
            ...f.base,
            mode: 'accept_edits',
            commandId: 'narrow',
            ifRevision: current.revision,
            ifDefaultRevision: current.defaultRevision,
            makeDefault: false,
          });
        }
        if (scenario === 'git-replacement') {
          writeFileSync(path, 'replaced');
          await confirmRemoval(f, true);
        }
        if (scenario !== 'timeout') release();
        await f.runtime.waitForCommand('work', {
          timeoutMs: scenario === 'timeout' ? 36000 : 8000,
        });
        if (scenario === 'timeout') {
          const deadline = Date.now() + 33000;
          while (
            (await f.store.listExecutions('s')).some(
              (j) => j.definitionId === 'shell.command' && j.status === 'planned',
            ) &&
            Date.now() < deadline
          )
            await Bun.sleep(100);
        }
        release();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.authorization?.dispatched).toBe(false);
        expect(existsSync(path)).toBe(true);
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(
          scenario === 'git-replacement' ? 1 : 0,
        );
        expect(f.a.reviews).toHaveLength(scenario === 'git-replacement' ? 0 : 1);
        if (scenario === 'timeout') {
          const db = new Database(f.profile.databasePath, { readonly: true });
          try {
            expect(db.query('SELECT state,reason FROM shell_review').all()).toEqual([
              { state: 'failed', reason: 'shell_review_timeout' },
            ]);
          } finally {
            db.close();
          }
          expect(jobs[0]?.status).toBe('failed');
        }
      } finally {
        release();
        await f.close();
      }
    },
    42000,
  );

for (const decision of ['approve_once', 'reject'] as const) {
  nativeTest(
    'literal Git paths and nested deletion keep their own review: ' + decision,
    async () => {
      const commands = [
        'cat draft.txt >/dev/null',
        'git clean -nd -- draft.txt',
        'git -C . clean -fd -- draft.txt',
        "sh -c 'rm scratch.txt'",
      ];
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        review: decision,
        commands,
      });
      try {
        execFileSync('git', ['init', '-q'], {
          cwd: f.workspace,
          env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        });
        for (const name of ['draft.txt', 'scratch.txt'])
          writeFileSync(join(f.workspace, name), 'temporary');
        await f.submit();
        await confirmRemoval(f, decision === 'approve_once');
        await f.done();
        if (decision === 'reject') {
          expect((await f.store.getView('s')).runs).toMatchObject([
            { status: 'cancelled', reason: 'approval_denied' },
          ]);
          expect(f.a.requests).toHaveLength(3);
        }
        const jobs = (await f.store.listExecutions('s')).filter(
          (e) => e.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(decision === 'approve_once' ? 4 : 3);
        expect(jobs.slice(0, 2).map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
        const output = async (i: number) =>
          (await f.store.listExecutionOutput({ executionId: jobs[i]!.id, afterSeq: '0' })).items
            .map((row) => row.content)
            .join('');
        expect(await output(0)).toBe('');
        expect(await output(1)).toContain('draft.txt');
        expect(f.a.reviews.map((r) => r.command)).toEqual(
          decision === 'approve_once' ? commands.slice(3) : [],
        );
        const approved = decision === 'approve_once';
        for (const job of jobs.slice(2)) {
          expect(job.authorization?.dispatched).toBe(approved);
          expect(job.status).toBe(approved ? 'succeeded' : 'failed');
        }
        for (const name of ['draft.txt', 'scratch.txt'])
          expect(existsSync(join(f.workspace, name))).toBe(!approved);
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
    20000,
  );
}
nativeTest(
  'Auto returns actionable refusal to the next business turn and continues independent work',
  async () => {
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      commands: ['rm draft.txt', 'printf ok > independent'],
    });
    try {
      writeFileSync(join(f.workspace, 'draft.txt'), 'keep');
      await f.submit();
      await f.done();
      const turns = f.a.requests.filter((r) => !JSON.stringify(r).includes('dangerous_shell'));
      const messages = turns
        .flatMap((r) => r.messages as Array<{ role: string; content: string }>)
        .filter((m) => m.role === 'tool');
      const feedback = messages[0]?.content ?? '';
      expect(feedback).toContain('scope rejected by reviewer');
      expect(feedback).toContain('Preview affected targets without changing them.');
      expect(feedback).toContain('命令未执行');
      expect(feedback).not.toContain('The user denied');
      expect(f.a.reviews).toHaveLength(1);
      expect(readFileSync(join(f.workspace, 'draft.txt'), 'utf8')).toBe('keep');
      expect(readFileSync(join(f.workspace, 'independent'), 'utf8')).toBe('ok');
      expect((await f.store.listInteractions(f.base)).interactions).toEqual([]);
    } finally {
      await f.close();
    }
  },
  15000,
);

for (const validAdvice of [true, false])
  nativeTest(
    'Auto refusal leaves a compound command untouched and permits independent inspection: ' +
      validAdvice,
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        commands: ['rm -f build_year_end_template.py && ls -la', 'ls -la'],
        review: async () =>
          JSON.stringify({
            risk: 'high',
            authorization: 'none',
            scopeMatch: 'effect_added',
            prohibited: true,
            reason: '删除脚本不在任务授权范围。',
            ...(validAdvice ? { recommendation: '保留脚本，只执行 ls -la。' } : {}),
          }),
      });
      try {
        const path = join(f.workspace, 'build_year_end_template.py');
        writeFileSync(path, '# synthetic script; retain\n');
        await f.submit('work', '仅查看工作区状态，保留原文件。');
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (entry) => entry.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(2);
        expect(jobs.map((entry) => entry.authorization?.dispatched)).toEqual([false, true]);
        const db = new Database(f.profile.databasePath, { readonly: true });
        try {
          expect(db.query('SELECT state,reason FROM shell_review').all()).toEqual([
            validAdvice
              ? { state: 'reject', reason: '删除脚本不在任务授权范围。' }
              : { state: 'failed', reason: 'shell_review_unavailable' },
          ]);
        } finally {
          db.close();
        }
        expect(jobs[1]?.status).toBe('succeeded');
        expect(readFileSync(path, 'utf8')).toBe('# synthetic script; retain\n');
        const modelReceipts = f.a.requests
          .flatMap((request) => request.messages as { role: string; content: string }[])
          .filter((message) => message.role === 'tool')
          .map((message) => message.content);
        const rejection = modelReceipts.find((content) => content.includes('主动尝试能完成原目标'));
        expect(rejection).toBeDefined();
        if (validAdvice) expect(rejection).toContain('只执行 ls -la');
        else expect(rejection).toContain('未形成有效决定');
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    20000,
  );
