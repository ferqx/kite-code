import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import { commitProject, projectTree } from '../../../src/jobs/project-commit';
import { ShellScratch } from '../../../src/jobs/shell-scratch';
import { projectScript, projectTest } from '../../../src/permissions/shell-invocation';

for (const scenario of [
  'success',
  'conflict',
  'cancel',
  'limit',
  'interrupted',
  'partial',
  'changed-again',
  'complete',
] as const)
  test.skipIf(process.platform !== 'darwin')(
    'private project publication ' + scenario,
    async () => {
      const dir = temporaryDirectory('kite-copy-');
      try {
        const origin = join(dir, 'origin'),
          view = join(dir, 'copy'),
          control = join(dir, 'control');
        mkdirSync(origin);
        mkdirSync(control);
        writeFileSync(join(origin, 'source.txt'), 'original');
        const root = launchIdentity(origin);
        const abort = new AbortController();
        const before = await projectTree(root, view, [], abort.signal);
        writeFileSync(join(view, 'a.txt'), 'added');
        writeFileSync(join(view, 'source.txt'), 'modified');
        if (scenario === 'conflict') writeFileSync(join(origin, 'source.txt'), 'new user data');
        const key = createHash('sha256')
          .update(JSON.stringify([root.device, root.inode]))
          .digest('hex');
        const pending = join(control, 'project-journal-' + key);
        const blocked = scenario === 'partial' || scenario === 'changed-again';
        if (blocked || scenario === 'interrupted' || scenario === 'complete') {
          mkdirSync(pending);
          const hash = before.files.get('source.txt')!.baseline.hash;
          const next = scenario === 'complete';
          writeFileSync(
            join(pending, 'intent.json'),
            JSON.stringify({
              execution: 'prior',
              root,
              changes: [
                {
                  path: 'source.txt',
                  before: next ? null : { hash },
                  after: next ? hash : 'different',
                },
                ...(next
                  ? []
                  : [
                      {
                        path: 'missing.txt',
                        before: blocked ? { hash } : null,
                        after: 'different',
                      },
                    ]),
              ],
            }),
          );
          if (scenario === 'changed-again')
            writeFileSync(join(origin, 'source.txt'), 'new user data');
        }
        const scratch = new ShellScratch();
        if (scenario === 'limit') scratch.consumeProjectChanges(31, 0);
        const promise = commitProject({
          root,
          before,
          signal: abort.signal,
          control: launchIdentity(control),
          view: launchIdentity(view),
          executionId: 'fixture',
          protectedPaths: [],
          consume: (files, bytes) => {
            scratch.consumeProjectChanges(files, bytes);
            if (scenario === 'cancel') abort.abort();
          },
        });
        if (blocked) {
          await expect(promise).rejects.toThrow('project_outcome_unknown');
          expect(existsSync(pending)).toBeTrue();
          expect(existsSync(join(origin, 'a.txt'))).toBeFalse();
          expect(readFileSync(join(origin, 'source.txt'), 'utf8')).toBe(
            scenario === 'partial' ? 'original' : 'new user data',
          );
          return;
        }
        const ok = ['success', 'interrupted', 'complete'].includes(scenario);
        if (ok) await promise;
        else expect(await promise.catch((error) => error)).toBeInstanceOf(Error);
        expect(readFileSync(join(origin, 'source.txt'), 'utf8')).toBe(
          ok ? 'modified' : scenario === 'conflict' ? 'new user data' : 'original',
        );
        expect(existsSync(join(origin, 'a.txt'))).toBe(ok);
        expect(readdirSync(control).filter((name) => name.startsWith('project-journal-'))).toEqual(
          [],
        );
      } finally {
        removeTemporaryDirectory(dir);
      }
    },
  );

test('project profile accepts complete literal jobs and excludes ambiguous targets', () => {
  for (const cmd of [
    "printf 'hello\\n' > notes.txt",
    'echo done >> docs/摘要.md',
    "cat <<'END' > file.md\ntext\nEND",
    'python3 scripts/build.py',
    "node -e 'console.log(1)'",
  ])
    expect(projectScript(cmd)).toBe(true);
  for (const cmd of [
    'echo hi > ../file.txt',
    'echo hi > .hidden/x.txt',
    'echo hi > package.json',
    'echo hi > file.txt; pwd',
    "cat <<'END' > file.md\nEND\npwd\nEND",
    "python3- <<'END'\npass\nEND",
    'echo $(id) > notes.md',
  ])
    expect(projectScript(cmd)).toBe(false);
  expect(projectTest('bun test src/example.test.ts')).toBe(true);
  expect(projectTest('bun test ../test.ts')).toBe(false);
});
