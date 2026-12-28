import { expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fixture, nativeTest, type ShellStep } from './shell-configuration.fixture';

const original = [
  'target="$(dirname "$PWD")/next"',
  'if [ -e "$target" ]; then echo "TARGET_EXISTS: $target"; exit 2; fi',
  'git worktree add --detach "$target" HEAD && printf \'WORKTREE_PATH=%s\\n\' "$target"',
].join('; ');

async function setup(
  command: string,
  mode: 'auto' | 'accept_edits' = 'auto',
  commands?: ShellStep[],
) {
  const f = await fixture({
    mode,
    command,
    commands,
    review: 'reject',
    persistentPermissions: true,
    hostBoundary: true,
    durableWorkspace: true,
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('/usr/bin/git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: f.root,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    }).trim();
  const target = join(dirname(f.workspace), 'next');
  git(f.workspace, 'init', '-q', '-b', 'main');
  writeFileSync(join(f.workspace, 'greeting.txt'), 'base');
  git(f.workspace, 'add', 'greeting.txt');
  git(
    f.workspace,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'seed',
  );
  writeFileSync(join(f.workspace, 'greeting.txt'), 'private draft');
  const head = git(f.workspace, 'rev-parse', 'HEAD');
  return { f, target, git, head };
}

const inspection = [
  "printf '%s\\n' '--- location ---'",
  'pwd',
  "printf '%s\\n' '--- status ---'",
  'git status --short --branch',
  "printf '%s\\n' '--- relevant files ---'",
  "rg --files -g 'AGENTS.md' -g 'greeting.txt' -g '!**/.git/**'",
  "printf '%s\\n' '--- root listing ---'",
  'ls -la',
].join('; ');

function inCheckout(workdir: string, cmd: string) {
  return () => ({ name: 'exec_command', input: { cmd, workdir } });
}

const guardedInspection = [
  'target="$(dirname "$PWD")/next"',
  'if [ -e "$target" ]; then echo "EXISTS: $target"; exit 2; fi',
  'git worktree add --detach "$target" HEAD' +
    " && printf '\\n-- verified worktree --\\n'" +
    ' && git -C "$target" rev-parse --show-toplevel && git -C "$target" status --short',
].join('; ');

const guardedCreation = [
  'target="$(dirname "$PWD")/next"',
  'if [ -e "$target" ]; then printf \'Target already exists: %s\\n\' "$target"; exit 2; fi',
  'git worktree add --detach "$target" HEAD',
].join('; ');

for (const variant of ['original', 'explicit', 'guarded'])
  nativeTest(
    `checkout followed by Git inspection keeps one approval and queries the ${variant} root`,
    async () => {
      const commands: ShellStep[] = [];
      const { f, target } = await setup(original, 'auto', commands);
      try {
        const inTarget = variant !== 'original';
        const query = inTarget
          ? `git -C ${target} rev-parse --show-toplevel`
          : 'git rev-parse --show-toplevel';
        const create =
          variant === 'guarded'
            ? guardedInspection
            : `git worktree add --detach ${target} HEAD && ${query}`;
        commands.push(create, inCheckout(target, inspection));
        await f.submit();
        const card = await f.card('shell.command');
        expect(card.request).toMatchObject({
          input: { command: create },
          policy: { shellWorktreeTarget: { action: 'create', path: target } },
          options: [{ kind: 'once' }],
        });
        expect(existsSync(target)).toBe(false);
        await f.approve('shell.command', 'allow');
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs.map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
        const output = await f.store.listExecutionOutput({
          executionId: jobs[0]!.id,
          afterSeq: '0',
          limit: 20,
        });
        expect(
          output.items
            .map((i) => i.content)
            .join('')
            .split('\n'),
        ).toContain(inTarget ? target : f.workspace);
        if (variant === 'guarded')
          expect(output.items.map((i) => i.content).join('')).toContain('-- verified worktree --');
        expect(jobs[1]!.result).toMatchObject({ details: { executionCwd: target, exitCode: 0 } });
        expect(f.a.reviews).toHaveLength(0);
        expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(1);
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
      } finally {
        await f.close();
      }
    },
    20000,
  );

for (const linked of [false, true])
  nativeTest(
    'checkout file inspection verifies the pinned entry before granting creation, link=' + linked,
    async () => {
      const command =
        'git worktree add --detach ../next HEAD && git -C ../next status --short --branch && cat ../next/greeting.txt';
      const { f, git, target } = await setup(command);
      try {
        if (linked) {
          renameSync(join(f.workspace, 'greeting.txt'), join(f.workspace, 'draft'));
          symlinkSync('../workspace/draft', join(f.workspace, 'greeting.txt'));
          git(f.workspace, 'add', 'greeting.txt');
          git(
            f.workspace,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=test@example.invalid',
            'commit',
            '-qm',
            'link',
          );
        }
        await f.submit();
        if (!linked) {
          const card = await f.card('shell.command');
          expect(card.request).toMatchObject({
            input: { command },
            policy: { shellWorktreeTarget: { action: 'create', path: target } },
          });
          expect(existsSync(target)).toBe(false);
          await f.approve('shell.command', 'allow-create');
        }
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        if (linked) {
          expect(existsSync(target)).toBe(false);
          expect(jobs.some((job) => job.authorization?.dispatched)).toBe(false);
          expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(0);
          return;
        }
        expect(jobs.map((j) => j.status)).toEqual(['succeeded']);
        const output = await f.store.listExecutionOutput({
          executionId: jobs[0]!.id,
          afterSeq: '0',
          limit: 20,
        });
        expect(
          output.items
            .map((i) => i.content)
            .join('')
            .trim(),
        ).toEndWith('base');
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'after approved creation the same task can inspect only its new checkout without a second review',
  async () => {
    const commands: ShellStep[] = [guardedCreation];
    const { f, target, git } = await setup(guardedCreation, 'auto', commands);
    try {
      commands.push(
        inCheckout(target, inspection),
        inCheckout(target, 'cat greeting.txt'),
        inCheckout(target, 'cat ../workspace/greeting.txt'),
      );
      await f.submit();
      await f.approve('shell.command', 'approve-create');
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(['succeeded', 'succeeded', 'succeeded', 'failed']);
      expect(f.a.reviews).toHaveLength(1);
      expect(jobs[3]?.authorization?.dispatched).toBe(false);
      expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(1);
      const output = async (n: number) =>
        (
          await f.store.listExecutionOutput({
            executionId: jobs[n]!.id,
            afterSeq: '0',
            limit: 30,
          })
        ).items
          .map((i) => i.content)
          .join('');
      const details = await output(1);
      expect(details).toContain(target);
      expect(details).toContain('## HEAD (no branch)');
      expect(details).toContain('greeting.txt');
      expect(await output(2)).toBe('base');
      expect(await output(3)).toBe('');
      expect(git(target, 'status', '--porcelain')).toBe('');
      expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
    } finally {
      await f.close();
    }
  },
  20000,
);

for (const scenario of ['existing checkout', 'different task', 'replaced marker', 'write']) {
  nativeTest(
    `Shell inspection does not extend creation approval to ${scenario}`,
    async () => {
      const commands: ShellStep[] = [];
      const { f, target, git, head } = await setup(original, 'auto', commands);
      try {
        if (scenario === 'existing checkout') {
          git(f.workspace, 'worktree', 'add', '--quiet', '--detach', target, head);
        } else {
          commands.push(original);
        }
        if (scenario === 'different task') {
          await f.submit('original');
          await f.approve('shell.command', 'approve-create');
          await f.done('original');
          expect(existsSync(join(target, '.git'))).toBe(true);
          commands.length = 0;
        }
        const write = scenario === 'write';
        if (write) commands.push(inCheckout(target, inspection));
        commands.push(() => {
          if (scenario === 'replaced marker') {
            const marker = join(target, '.git');
            renameSync(marker, `${marker}.old`);
            writeFileSync(marker, readFileSync(`${marker}.old`));
          }
          return inCheckout(target, write ? 'printf change > greeting.txt' : inspection)();
        });
        await f.submit();
        if (scenario === 'replaced marker' || write)
          await f.approve('shell.command', 'approve-create');
        if (write) {
          const card = await f.card('shell.command');
          expect(card.request).toMatchObject({
            policy: { shellWorktreeTarget: { action: 'write', path: target } },
          });
          await f.runtime.answerInteraction({
            ...f.base,
            presentationSessionId: 's',
            commandId: 'refuse-edit',
            interactionId: card.id,
            expectedRevision: card.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
        }
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs.at(-1)?.authorization?.dispatched).toBe(false);
        expect(f.a.reviews).toHaveLength(write ? 0 : 1);
        expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe('base');
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
      } finally {
        await f.close();
      }
    },
    20000,
  );
}

for (const [mode, command] of [
  ['auto', original],
  ['accept_edits', 'git worktree add -b feature ../next HEAD'],
] as const) {
  nativeTest(
    mode + ' requests exactly one external checkout before dispatching Shell',
    async () => {
      const { f, target, git, head } = await setup(command, mode);
      try {
        await f.submit();
        const card = await f.card('shell.command');
        expect(card.request).toMatchObject({
          input: { command },
          policy: {
            shellWorktreeTarget: { action: 'create', path: target },
            executionScope: { filesystem: 'workspace_write', network: 'none' },
          },
          options: [{ kind: 'once' }],
        });
        expect(existsSync(target)).toBe(false);
        expect(git(f.workspace, 'worktree', 'list', '--porcelain')).not.toContain(target);
        expect(f.a.reviews).toHaveLength(0);
        await f.approve('shell.command', 'allow');
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        const output = await f.store.listExecutionOutput({
          executionId: jobs[0]!.id,
          afterSeq: '0',
          limit: 20,
        });
        const text = output.items.map((i) => i.content).join('');
        expect(jobs[0]!.result, text).toMatchObject({
          details: { executionCwd: f.workspace, exitCode: 0 },
        });
        if (mode === 'auto') expect(text).toContain('WORKTREE_PATH=' + target);
        expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
        expect(git(target, 'branch', '--show-current')).toBe(mode === 'auto' ? '' : 'feature');
        expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe('base');
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
        expect(git(f.workspace, 'status', '--porcelain')).toBe('M greeting.txt');
        expect(git(f.workspace, 'rev-parse', 'HEAD')).toBe(head);
        expect(f.a.reviews).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    20000,
  );
}

for (const testCase of ['deny', 'occupied', 'replaced parent', 'changed base', 'symlink']) {
  nativeTest(
    'Shell checkout refuses ' + testCase + ' without touching either checkout',
    async () => {
      const changeParent = testCase === 'replaced parent';
      const {
        f,
        target: leaf,
        git,
      } = await setup(
        'git worktree add --detach ' + (changeParent ? '../new-parent/next' : '../next') + ' HEAD',
      );
      const target = changeParent ? join(dirname(leaf), 'new-parent', 'next') : leaf;
      if (changeParent) mkdirSync(dirname(target));
      try {
        await f.submit();
        const card = await f.card('shell.command');
        if (testCase === 'occupied') {
          mkdirSync(target);
          writeFileSync(join(target, 'keep'), 'original');
        }
        if (changeParent) {
          renameSync(dirname(target), dirname(target) + '-old');
          mkdirSync(dirname(target));
        }
        if (testCase === 'changed base')
          git(
            f.workspace,
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=test@example.invalid',
            'commit',
            '--allow-empty',
            '-qm',
            'new base',
          );
        if (testCase === 'symlink') {
          const other = join(dirname(target), 'keep');
          mkdirSync(other);
          symlinkSync(other, target);
        }
        await f.runtime.answerInteraction({
          ...f.base,
          presentationSessionId: 's',
          commandId: 'reply',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer:
            testCase === 'deny'
              ? { kind: 'approval', decision: 'deny' }
              : { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        await f.done();
        expect(git(f.workspace, 'worktree', 'list', '--porcelain')).not.toContain(target);
        expect(existsSync(join(target, '.git'))).toBe(false);
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
        if (testCase === 'occupied')
          expect(readFileSync(join(target, 'keep'), 'utf8')).toBe('original');
        else if (testCase !== 'symlink') expect(existsSync(target)).toBe(false);
        expect(
          (await f.store.listExecutions('s')).some(
            (j) => j.definitionId === 'shell.command' && j.authorization?.dispatched,
          ),
        ).toBe(false);
      } finally {
        await f.close();
      }
    },
    20000,
  );
}

for (const allow of [true, false]) {
  nativeTest(
    'a dynamic verification path does not hide a checkout edit, allow=' + allow,
    async () => {
      const commands: ShellStep[] = [guardedCreation];
      const { f, target, git } = await setup(guardedCreation, 'auto', commands);
      try {
        const edit = [
          "python3 - <<'PY'",
          'from pathlib import Path',
          'p = Path("greeting.txt")',
          'assert p.read_text() == "base"',
          'p.write_text("edited")',
          'PY',
          'git diff --check && git diff -- greeting.txt && git status --short --branch',
          'git -C "$(dirname "$PWD")/workspace" status --short --branch',
        ].join('\n');
        commands.push(inCheckout(target, inspection), inCheckout(target, edit));
        await f.submit();
        await f.approve('shell.command', 'create-target');
        const card = await f.card('shell.command');
        expect(card.request).toMatchObject({
          input: { command: edit, workdir: target },
          policy: { shellWorktreeTarget: { action: 'write', path: target } },
          options: [{ kind: 'once' }],
        });
        expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe('base');
        await f.runtime.answerInteraction({
          ...f.base,
          presentationSessionId: 's',
          commandId: 'edit-target',
          interactionId: card.id,
          expectedRevision: card.revision,
          answer: allow
            ? { kind: 'approval', decision: 'approve', optionId: 'once' }
            : { kind: 'approval', decision: 'deny' },
        });
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(3);
        expect(jobs[2]?.authorization?.dispatched).toBe(allow);
        expect(f.a.reviews).toHaveLength(0);
        if (allow) {
          const lines = await f.store.listExecutionOutput({
            executionId: jobs[2]!.id,
            afterSeq: '0',
            limit: 40,
          });
          const output = lines.items.map((i) => i.content).join('');
          expect(output).toContain('+edited');
          expect(output).not.toContain('Operation not permitted');
        }
        expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe(allow ? 'edited' : 'base');
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
        expect(git(f.workspace, 'status', '--porcelain')).toBe('M greeting.txt');
      } finally {
        await f.close();
      }
    },
    20000,
  );
}

for (const decision of ['deny', 'approve', 'replace registration']) {
  const approve = decision === 'approve';
  nativeTest(
    'a linked checkout edit requires its own exact Job approval - ' + decision,
    async () => {
      const command = [
        "python3 - <<'PY'",
        'from pathlib import Path',
        'p = Path("greeting.txt")',
        'assert p.read_text()=="base"',
        'p.write_text("isolated")',
        'PY',
        'test "$(cat greeting.txt)" = isolated || exit 2',
        'if printf damaged > ../workspace/greeting.txt; then exit 3; fi',
        'if printf damaged > ../sibling; then exit 4; fi',
        'if printf damaged > ../workspace/.git/HEAD; then exit 5; fi',
        'git diff -- greeting.txt',
      ].join('\n');
      const { f, git, target, head } = await setup(command);
      try {
        git(f.workspace, 'worktree', 'add', '--detach', '--quiet', target, head);
        f.a.workdir(target);
        await f.submit();
        const card = await f.card('shell.command');
        expect(card.request).toMatchObject({
          input: { command, workdir: target },
          policy: { shellWorktreeTarget: { action: 'write', path: target } },
          options: [{ kind: 'once' }],
        });
        expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe('base');
        if (decision === 'replace registration') {
          const marker = join(target, '.git');
          const original = readFileSync(marker);
          renameSync(marker, marker + '.old');
          writeFileSync(marker, original);
        }
        if (decision !== 'deny') await f.approve('shell.command', 'accept');
        else
          await f.runtime.answerInteraction({
            ...f.base,
            commandId: 'deny',
            presentationSessionId: 's',
            interactionId: card.id,
            expectedRevision: card.revision,
            answer: { kind: 'approval', decision: 'deny' },
          });
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (e) => e.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        const job = jobs[0]!;
        expect(job.authorization?.dispatched).toBe(approve);
        if (approve) {
          const out = await f.store.listExecutionOutput({
            executionId: job.id,
            afterSeq: '0',
            limit: 24,
          });
          const text = out.items.map((e) => e.content).join('');
          expect(job.result, text).toMatchObject({
            details: { executionCwd: target, exitCode: 0 },
          });
          expect(text).toContain('+isolated');
        }
        expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe(
          approve ? 'isolated' : 'base',
        );
        expect(readFileSync(join(f.workspace, 'greeting.txt'), 'utf8')).toBe('private draft');
        expect(existsSync(join(dirname(target), 'sibling'))).toBe(false);
        expect(git(f.workspace, 'rev-parse', 'HEAD')).toBe(head);
      } finally {
        await f.close();
      }
    },
    20000,
  );
}

nativeTest(
  'read-only Git list checks linked metadata without falsely reporting a live checkout as prunable',
  async () => {
    const { f, git, target, head } = await setup(
      "printf '%s\\n' '--- original worktree status (preservation check) ---'; git status --short --branch; printf '%s\\n' '--- registered worktrees ---'; git worktree list --porcelain",
    );
    try {
      git(f.workspace, 'worktree', 'add', '--quiet', '--detach', target, head);
      writeFileSync(join(target, 'greeting.txt'), 'private linked contents');
      const stale = join(dirname(target), 'missing');
      git(f.workspace, 'worktree', 'add', '--quiet', '--detach', stale, head);
      renameSync(stale, stale + '-moved');
      const expected = git(f.workspace, 'worktree', 'list', '--porcelain');
      expect(expected.match(/prunable/g)).toHaveLength(1);
      await f.submit();
      await f.done();
      const job = (await f.store.listExecutions('s')).find(
        (j) => j.definitionId === 'shell.command',
      )!;
      const out = await f.store.listExecutionOutput({
        executionId: job.id,
        afterSeq: '0',
        limit: 32,
      });
      const text = out.items.map((e) => e.content).join('');
      expect(text).toContain(expected);
      expect(text.match(/prunable/g)).toHaveLength(1);
      expect(text).not.toContain('private linked contents');
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'inspecting a linked checkout never requests an extra write grant for a compound read',
  async () => {
    const command = [
      'pwd',
      'git status --short',
      "printf '%s\\n' 'Tracked greeting files:'",
      "git ls-files -- '*greeting.txt' 'greeting.txt'",
      'find .. -name AGENTS.md -print',
      "if [ -f greeting.txt ]; then sed -n '1,80p' greeting.txt; else echo missing; fi",
    ].join('; ');
    const { f, git, target, head } = await setup(command);
    try {
      git(f.workspace, 'worktree', 'add', '--quiet', '--detach', target, head);
      f.a.workdir(target);
      await f.submit();
      await f.done();
      const job = (await f.store.listExecutions('s')).find(
        (job) => job.definitionId === 'shell.command',
      );
      // The fixture's ordinary reviewer rejects the parent traversal. It must not be
      // replaced by an unrelated human prompt for write access to the checkout.
      expect(f.a.reviews).toHaveLength(1);
      expect(job?.authorization?.dispatched).toBe(false);
      expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(0);
      expect(readFileSync(join(target, 'greeting.txt'), 'utf8')).toBe('base');
    } finally {
      await f.close();
    }
  },
  20000,
);
