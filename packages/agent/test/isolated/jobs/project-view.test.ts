import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import { commitProject, projectTree } from '../../../src/jobs/project-commit';
import { ShellScratch } from '../../../src/jobs/shell-scratch';
import { projectOperation } from '../../../src/permissions/shell-invocation';
import { createProjectFiles } from '../../../src/tools/files';

test.skipIf(process.platform !== 'darwin')(
  'a nested project copy includes its siblings without copying itself',
  async () => {
    const root = temporaryDirectory('kite-copy-');
    try {
      const staging = join(root, 'temp');
      mkdirSync(staging);
      writeFileSync(join(staging, 'sibling.txt'), 'original');
      const destination = join(staging, 'view');
      const tree = await projectTree(
        launchIdentity(root),
        destination,
        new AbortController().signal,
      );
      expect([...tree.files.keys()]).toEqual(['temp/sibling.txt']);
      expect(readdirSync(join(destination, 'temp'))).toEqual(['sibling.txt']);
      expect(readFileSync(join(destination, 'temp/sibling.txt'), 'utf8')).toBe('original');
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);

for (const scenario of [
  'success',
  'conflict',
  'cancel',
  'closed',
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
        const before = await projectTree(root, view, abort.signal);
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
        if (scenario === 'closed') scratch.closePublication();
        const promise = commitProject({
          root,
          before,
          signal: abort.signal,
          control: launchIdentity(control),
          view: launchIdentity(view),
          executionId: 'fixture',
          checkPublication: () => {
            scratch.checkPublication();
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
  const projectScript = (cmd: string) => projectOperation(cmd)?.kind === 'write';
  const projectTest = (cmd: string) => projectOperation(cmd)?.kind === 'check';
  expect(projectOperation('npm run build')).toEqual({ kind: 'write', task: 'build' });
  expect(projectOperation('MODE=ci bun run format')).toEqual({ kind: 'write', task: 'format' });
  expect(projectOperation('yarn run lint')).toEqual({ kind: 'check', task: 'lint' });
  expect(projectOperation('python3 build.py')).toEqual({ kind: 'write', task: undefined });
  expect(projectOperation('npm run build && node run.js')).toBeUndefined();
  for (const cmd of [
    "printf 'hello\\n' > notes.txt",
    'echo done >> docs/摘要.md',
    "cat <<'END' > file.md\ntext\nEND",
    'python3 scripts/build.py',
    'node --version && node build.mjs && test -f preview.html && cat preview.html',
    'python3 build.py && ls -l out/index.html',
    "node -e 'console.log(1)'",
  ])
    expect(projectScript(cmd)).toBe(true);
  for (const cmd of [
    'node build.mjs && cat ../private.txt',
    'node build.mjs && node second.mjs',
    'node build.mjs && cat $HOME/secret',
    'node build.mjs && rm -rf output',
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
  expect(projectTest('SCOPE=unit MODE=test-1 bun run test')).toBe(true);
  expect(projectTest('SCOPE=$(id) bun run test')).toBe(false);
  expect(projectTest('SCOPE=unit bun run test && echo done')).toBe(false);
  expect(projectTest('SCOPE=unit bun test ../test.ts')).toBe(false);
  expect(projectTest('bun test ../test.ts')).toBe(false);
});

for (const scenario of [
  'concurrent-folder',
  'changed-source',
  'second-root',
  'overwrite',
  'empty',
] as const)
  test.skipIf(process.platform !== 'darwin')('build cannot publish ' + scenario, async () => {
    const dir = temporaryDirectory('kite-build-');
    try {
      const origin = join(dir, 'origin'),
        copy = join(dir, 'copy'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      writeFileSync(join(origin, 'source.txt'), 'source');
      const root = launchIdentity(origin),
        signal = new AbortController().signal;
      const before = await projectTree(root, copy, signal);
      mkdirSync(join(copy, 'dist'));
      writeFileSync(join(copy, 'dist/app.js'), 'compiled');
      if (scenario === 'concurrent-folder') {
        mkdirSync(join(origin, 'dist'));
        writeFileSync(join(origin, 'dist/existing.txt'), 'existing');
      }
      if (scenario === 'changed-source') writeFileSync(join(origin, 'source.txt'), 'changed');
      if (scenario === 'second-root') mkdirSync(join(copy, 'other'));
      if (scenario === 'overwrite' || scenario === 'empty')
        writeFileSync(join(copy, 'source.txt'), scenario === 'empty' ? '' : 'modified');
      const task = commitProject({
        root,
        before,
        task: 'build',
        signal,
        control: launchIdentity(control),
        view: launchIdentity(copy),
        executionId: 'fixture',
        checkPublication: () => {},
      });
      await expect(task).rejects.toThrow();
      expect(existsSync(join(origin, 'dist/app.js'))).toBe(false);
      expect(readFileSync(join(origin, 'source.txt'), 'utf8')).toBe(
        scenario === 'changed-source' ? 'changed' : 'source',
      );
      if (scenario === 'concurrent-folder')
        expect(readFileSync(join(origin, 'dist/existing.txt'), 'utf8')).toBe('existing');
      expect(readdirSync(control).filter((name) => name.startsWith('project-build-'))).toEqual([]);
    } finally {
      removeTemporaryDirectory(dir);
    }
  });

for (const scenario of [
  'new',
  'overwrite',
  'race',
  'wrong-type',
  'truncated',
  'build',
  'mixed',
] as const)
  test.skipIf(process.platform !== 'darwin')('document publication ' + scenario, async () => {
    const dir = temporaryDirectory('kite-document-');
    try {
      const origin = join(dir, 'original'),
        copy = join(dir, 'copy'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      const name = scenario === 'wrong-type' ? '报告.pptx' : '报告.pdf';
      const target = join(origin, name);
      if (scenario === 'overwrite') writeFileSync(target, 'existing');
      const root = launchIdentity(origin),
        signal = new AbortController().signal;
      const before = await projectTree(root, copy, signal);
      if (scenario === 'race') writeFileSync(target, 'existing');
      const bytes = Buffer.from('%PDF-1.7\n%\0\n' + (scenario === 'truncated' ? '' : '%%EOF\n'));
      if (scenario === 'build') mkdirSync(join(copy, 'dist'));
      writeFileSync(join(copy, scenario === 'build' ? 'dist' : '.', name), bytes);
      if (scenario === 'mixed') writeFileSync(join(copy, 'other.xlsx'), bytes);
      const job = commitProject({
        root,
        before,
        signal,
        control: launchIdentity(control),
        view: launchIdentity(copy),
        executionId: 'fixture',
        task: scenario === 'build' ? 'build' : undefined,
        checkPublication: () => {},
      });
      if (scenario === 'new') {
        await job;
        expect(readFileSync(target)).toEqual(bytes);
      } else {
        await expect(job).rejects.toThrow();
        if (scenario === 'race' || scenario === 'overwrite')
          expect(readFileSync(target, 'utf8')).toBe('existing');
        else expect(readdirSync(origin)).toEqual([]);
      }
    } finally {
      removeTemporaryDirectory(dir);
    }
  });

for (const scenario of [
  'existing',
  'fresh',
  'conflict',
  'config',
  'executable',
  'private',
  'multiple',
  'overwrite',
] as const)
  test.skipIf(process.platform !== 'darwin')('ordinary data publication ' + scenario, async () => {
    const dir = temporaryDirectory('kite-output-');
    try {
      const origin = join(dir, 'root'),
        copy = join(dir, 'copy'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      const output = '交付 #1';
      const file = join(output, 'sample.data');
      const data = Buffer.from([1, 0, 2, 0, 3]);
      if (scenario === 'existing' || scenario === 'overwrite') mkdirSync(join(origin, output));
      if (scenario === 'overwrite') writeFileSync(join(origin, file), 'original');
      const root = launchIdentity(origin),
        signal = new AbortController().signal;
      const before = await projectTree(root, copy, signal);
      mkdirSync(join(copy, output), { recursive: true });
      writeFileSync(join(copy, file), data);
      if (scenario === 'conflict') mkdirSync(join(origin, output));
      if (scenario === 'config') writeFileSync(join(copy, output, 'package.json'), '{}');
      if (scenario === 'private') writeFileSync(join(copy, output, 'secret.key'), 'secret');
      if (scenario === 'executable')
        writeFileSync(join(copy, output, 'tool'), 'run', { mode: 0o700 });
      if (scenario === 'multiple') mkdirSync(join(copy, 'more'));
      const job = commitProject({
        root,
        before,
        signal,
        control: launchIdentity(control),
        view: launchIdentity(copy),
        executionId: 'fixture',
        checkPublication: () => {},
      });
      if (scenario === 'existing' || scenario === 'fresh' || scenario === 'multiple') {
        await job;
        if (scenario === 'multiple') expect(readdirSync(join(origin, 'more'))).toEqual([]);
        expect(readFileSync(join(origin, file))).toEqual(data);
      } else {
        await expect(job).rejects.toThrow();
        if (scenario === 'overwrite')
          expect(readFileSync(join(origin, file), 'utf8')).toBe('original');
        else expect(existsSync(join(origin, file))).toBeFalse();
      }
    } finally {
      removeTemporaryDirectory(dir);
    }
  });

test.skipIf(process.platform !== 'darwin')(
  'large data, many files and edits span journal batches without consuming a run quota',
  async () => {
    const dir = temporaryDirectory('kite-large-');
    try {
      const origin = join(dir, 'root'),
        copy = join(dir, 'copy'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      const root = launchIdentity(origin),
        signal = new AbortController().signal;
      const before = await projectTree(root, copy, signal);
      const large = Buffer.alloc(20 * 1024 * 1024, 42);
      writeFileSync(join(copy, 'asset.raw'), large);
      for (let i = 0; i < 130; i++) writeFileSync(join(copy, 'part-' + i + '.csv'), 'a,b');
      const budget = new ShellScratch();
      await commitProject({
        root,
        before,
        signal,
        control: launchIdentity(control),
        view: launchIdentity(copy),
        executionId: 'fixture',
        checkPublication: () => budget.checkPublication(),
      });
      expect(readdirSync(origin)).toHaveLength(131);
      expect(readFileSync(join(origin, 'asset.raw')).equals(large)).toBeTrue();
      const copy2 = join(dir, 'copy2');
      const baseline = await projectTree(root, copy2, signal);
      for (let i = 0; i < 130; i++) writeFileSync(join(copy2, 'part-' + i + '.csv'), 'changed');
      await commitProject({
        root,
        before: baseline,
        signal,
        control: launchIdentity(control),
        view: launchIdentity(copy2),
        executionId: 'second',
        checkPublication: () => budget.checkPublication(),
      });
      expect(readFileSync(join(origin, 'part-129.csv'), 'utf8')).toBe('changed');
    } finally {
      removeTemporaryDirectory(dir);
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'a full staging volume before publication leaves no journal or workspace changes',
  async () => {
    const dir = temporaryDirectory('kite-no-space-');
    try {
      const original = join(dir, 'root'),
        copy = join(dir, 'view'),
        control = join(dir, 'control');
      mkdirSync(original);
      mkdirSync(control);
      const root = launchIdentity(original),
        signal = new AbortController().signal;
      const before = await projectTree(root, copy, signal);
      writeFileSync(join(copy, 'out.dat'), 'data');
      const open = fsPromises.open;
      const failure = Object.assign(new Error('fixture full'), { code: 'ENOSPC' });
      const mock = spyOn(fsPromises, 'open').mockImplementation(async (path, flags, mode) => {
        if (String(path).startsWith(join(control, 'project-journal-')) && flags === 'wx')
          throw failure;
        return open(path, flags, mode);
      });
      try {
        await expect(
          commitProject({
            root,
            before,
            signal,
            control: launchIdentity(control),
            view: launchIdentity(copy),
            executionId: 'fixture',
            checkPublication: () => {},
          }),
        ).rejects.toThrow('fixture full');
      } finally {
        mock.mockRestore();
      }
      expect(readdirSync(original)).toEqual([]);
      expect(readdirSync(control).filter((name) => name.startsWith('project-journal-'))).toEqual(
        [],
      );
    } finally {
      removeTemporaryDirectory(dir);
    }
  },
);

for (const scenario of ['cancel', 'concurrent', 'changed-source'] as const)
  test.skipIf(process.platform !== 'darwin')(
    'streaming publication stops on ' + scenario,
    async () => {
      const dir = temporaryDirectory('kite-stream-interrupt-');
      const files = createProjectFiles({ root: dir, strictReads: true });
      try {
        const source = join(dir, 'source.bin'),
          target = join(dir, 'target.bin');
        writeFileSync(source, Buffer.alloc(512 * 1024, 10));
        const abort = new AbortController(),
          signal = abort.signal;
        const expected = await files.streamProjectFile('source.bin', signal);
        const { parent } = await files.inspectIdentity('target.bin');
        let blocks = 0;
        const job = files.publishProjectFile({
          path: 'target.bin',
          base: null,
          parent,
          expected,
          signal,
          produce: (write) =>
            files.streamProjectFile('source.bin', signal, (block) => {
              write(block);
              if (++blocks !== 2) return;
              if (scenario === 'cancel') abort.abort();
              if (scenario === 'concurrent') writeFileSync(target, 'user data');
              if (scenario === 'changed-source') writeFileSync(source, 'new source');
            }),
        });
        await expect(job).rejects.toThrow();
        expect(blocks).toBeGreaterThanOrEqual(2);
        if (scenario === 'concurrent') expect(readFileSync(target, 'utf8')).toBe('user data');
        else expect(existsSync(target)).toBeFalse();
        expect(readdirSync(dir).filter((n) => n.startsWith('.kite-write-'))).toEqual([]);
      } finally {
        await files.close();
        removeTemporaryDirectory(dir);
      }
    },
  );

test.skipIf(process.platform !== 'darwin')(
  'a cancellation after publication restores original bytes from the journal',
  async () => {
    const dir = temporaryDirectory('kite-stream-rollback-');
    try {
      const origin = join(dir, 'root'),
        copy = join(dir, 'copy'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      const original = 'a'.repeat(65535) + '跨块文本';
      writeFileSync(join(origin, 'a.txt'), original);
      const abort = new AbortController(),
        signal = abort.signal,
        root = launchIdentity(origin);
      const before = await projectTree(root, copy, signal);
      writeFileSync(join(copy, 'a.txt'), original + ' changed');
      writeFileSync(join(copy, 'b.dat'), 'new');
      const open = fsPromises.open;
      const mock = spyOn(fsPromises, 'open').mockImplementation(async (path, flags, mode) => {
        if (String(path).endsWith('/published-0')) abort.abort(Error('cancelled-after-first'));
        return open(path, flags, mode);
      });
      try {
        await expect(
          commitProject({
            root,
            before,
            signal,
            control: launchIdentity(control),
            view: launchIdentity(copy),
            executionId: 'fixture',
            checkPublication: () => {},
          }),
        ).rejects.toThrow('cancelled-after-first');
      } finally {
        mock.mockRestore();
      }
      expect(readFileSync(join(origin, 'a.txt'), 'utf8')).toBe(original);
      expect(readdirSync(origin)).toEqual(['a.txt']);
      expect(readdirSync(control).filter((name) => name.startsWith('project-journal-'))).toEqual(
        [],
      );
    } finally {
      removeTemporaryDirectory(dir);
    }
  },
);

for (const scenario of ['mixed', 'conflict', 'cancel', 'retry'] as const)
  test.skipIf(process.platform !== 'darwin')('ordinary mixed publication ' + scenario, async () => {
    const dir = temporaryDirectory('kite-mixed-');
    try {
      const origin = join(dir, 'root'),
        view = join(dir, 'view'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      mkdirSync(join(origin, 'existing'));
      const root = launchIdentity(origin),
        abort = new AbortController(),
        signal = abort.signal;
      const before = await projectTree(root, view, signal);
      const files = [
        '报告 (1).csv',
        '报告 (1).tsv',
        'cafe\u0301.txt',
        '_导出.mp4',
        '图片/a.bin',
        '视频/b.bin',
        'existing/nested/a.raw',
        'data/values.yaml',
        'config/report.yaml',
        'data/config.yaml',
        'catalog.sqlite',
        'catalog.db',
        '报告',
      ];
      for (const file of files) {
        mkdirSync(dirname(join(view, file)), { recursive: true });
        writeFileSync(join(view, file), file === '报告' ? '%PDF-1.7\n%%EOF' : 'data');
      }
      if (scenario === 'conflict') mkdirSync(join(origin, '视频'));
      const scope = new ShellScratch();
      let checks = 0;
      const commit = () =>
        commitProject({
          root,
          before,
          view: launchIdentity(view),
          control: launchIdentity(control),
          signal,
          executionId: 'mixed',
          checkPublication: () => {
            scope.checkPublication();
            if (scenario === 'cancel' && ++checks === 7) abort.abort();
          },
        });
      if (scenario === 'retry') {
        for (let n = 0; n < 128; n++) writeFileSync(join(view, 'extra' + n + '.csv'), 'first');
        writeFileSync(join(origin, 'extra0.csv'), 'winner');
        await expect(commit()).rejects.toThrow('project_conflict');
        await fsPromises.unlink(join(view, 'extra0.csv'));
        await fsPromises.writeFile(join(view, 'retry.csv'), 'second');
      }
      if (scenario === 'mixed' || scenario === 'retry') {
        await commit();
        for (const file of files)
          expect(readFileSync(join(origin, file))).toEqual(readFileSync(join(view, file)));
        if (scenario === 'retry')
          expect(readFileSync(join(origin, 'extra0.csv'), 'utf8')).toBe('winner');
      } else {
        await expect(commit()).rejects.toThrow();
        expect(readdirSync(origin).sort()).toEqual(
          scenario === 'cancel' ? ['existing'] : ['existing', '视频'],
        );
        expect(readdirSync(join(origin, 'existing'))).toEqual([]);
      }
    } finally {
      removeTemporaryDirectory(dir);
    }
  });

test.skipIf(process.platform !== 'darwin')(
  'a failed commit receipt does not certify a partially rolled back batch',
  async () => {
    const directory = temporaryDirectory('kite-review-marker-');
    try {
      const workspace = join(directory, 'workspace');
      const control = join(directory, 'control');
      mkdirSync(workspace);
      mkdirSync(control);
      const root = launchIdentity(workspace);
      const signal = new AbortController().signal;
      for (const file of ['a.txt', 'b.txt']) writeFileSync(join(workspace, file), 'original');
      const makeCommit = async (name: string) => {
        const copy = join(directory, name);
        const before = await projectTree(root, copy, signal);
        return {
          copy,
          commit: () =>
            commitProject({
              root,
              before,
              view: launchIdentity(copy),
              control: launchIdentity(control),
              signal,
              executionId: name,
              checkPublication() {},
            }),
        };
      };
      const first = await makeCommit('first');
      for (const file of ['a.txt', 'b.txt']) writeFileSync(join(first.copy, file), 'new');
      const open = fsPromises.open;
      const mocked = spyOn(fsPromises, 'open').mockImplementation(async (...args) => {
        const fd = await open(...args);
        if (String(args[0]).endsWith('/commit-ready')) {
          fd.sync = async () => {
            writeFileSync(join(workspace, 'a.txt'), 'user update');
            throw new Error('injected commit marker sync failure');
          };
        }
        return fd;
      });
      try {
        await expect(first.commit()).rejects.toThrow('project_outcome_unknown');
      } finally {
        mocked.mockRestore();
      }
      expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('user update');
      expect(readFileSync(join(workspace, 'b.txt'), 'utf8')).toBe('original');
      const retained = readdirSync(control).find((name) => name.startsWith('project-journal-'))!;
      expect(existsSync(join(control, retained, 'committed'))).toBeFalse();
      const second = await makeCommit('second');
      writeFileSync(join(second.copy, 'followup.txt'), 'followup');
      await expect(second.commit()).rejects.toThrow('project_outcome_unknown');
    } finally {
      removeTemporaryDirectory(directory);
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'only unchanged database output of this binding enters its next copy',
  async () => {
    const dir = temporaryDirectory('kite-database-');
    try {
      const origin = join(dir, 'root'),
        view = join(dir, 'view'),
        control = join(dir, 'control');
      mkdirSync(origin);
      mkdirSync(control);
      writeFileSync(join(origin, 'old.db'), 'private');
      const root = launchIdentity(origin),
        signal = new AbortController().signal;
      const scope = new ShellScratch();
      const capture = (to: string) =>
        projectTree(root, to, signal, undefined, scope.publishedDatabases);
      const before = await capture(view);
      expect(existsSync(join(view, 'old.db'))).toBeFalse();
      writeFileSync(join(view, 'generated.sqlite'), 'result');
      await commitProject({
        root,
        before,
        view: launchIdentity(view),
        control: launchIdentity(control),
        signal,
        executionId: 'database',
        checkPublication: () => scope.checkPublication(),
        publishedDatabases: scope.publishedDatabases,
      });
      expect((await capture(join(dir, 'next'))).files.has('generated.sqlite')).toBeTrue();
      writeFileSync(join(origin, 'generated.sqlite'), 'changed');
      expect((await capture(join(dir, 'changed'))).files.has('generated.sqlite')).toBeFalse();
      expect(readdirSync(join(dir, 'changed'))).toEqual([]);
    } finally {
      removeTemporaryDirectory(dir);
    }
  },
);

test.skipIf(process.platform !== 'darwin' || process.getuid?.() === 0)(
  'a refused mkdir rolls back earlier directories and does not block the next command',
  async () => {
    const dir = temporaryDirectory('kite-mkdir-');
    const origin = join(dir, 'root'),
      control = join(dir, 'control'),
      locked = join(origin, 'z-readonly');
    try {
      mkdirSync(origin);
      mkdirSync(control);
      mkdirSync(locked, { mode: 0o500 });
      const signal = new AbortController().signal,
        root = launchIdentity(origin);
      const run = async (id: string, prepare: (path: string) => void) => {
        const view = join(dir, id);
        const before = await projectTree(root, view, signal);
        prepare(view);
        return commitProject({
          root,
          before,
          view: launchIdentity(view),
          control: launchIdentity(control),
          signal,
          executionId: id,
          checkPublication() {},
        });
      };
      await expect(
        run('first', (view) => {
          mkdirSync(join(view, 'a-allowed'));
          writeFileSync(join(view, 'a-allowed/report.csv'), 'test');
          mkdirSync(join(view, 'z-readonly/new'));
        }),
      ).rejects.toMatchObject({ code: 'EACCES' });
      expect(readdirSync(origin)).toEqual(['z-readonly']);
      expect(readdirSync(control).filter((name) => name.startsWith('project-journal-'))).toEqual(
        [],
      );
      await run('second', (view) => writeFileSync(join(view, 'followup.txt'), 'done'));
      expect(readFileSync(join(origin, 'followup.txt'), 'utf8')).toBe('done');
    } finally {
      await fsPromises.chmod(locked, 0o700).catch(() => {});
      removeTemporaryDirectory(dir);
    }
  },
);
