import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';
import { workspaceShellRead } from '../../../src/permissions/workspace-shell-read';

test.skipIf(process.platform === 'win32')(
  'only complete literal queries bound to the selected checkout can skip review',
  async () => {
    const tmp = realpathSync(temporaryDirectory('kite-query-')),
      root = join(tmp, 'project');
    try {
      mkdirSync(root);
      const shell = '/bin/sh';
      const policy = await createShellCommandPolicy({ cwd: root, shellExecutable: shell });
      const ctx = {
        root,
        cwd: root,
        shell,
        git: '/usr/bin/git',
        protectedPaths: [join(root, 'private')],
      };
      const plan = async (cmd: string, cwd = root) =>
        workspaceShellRead(
          { ...ctx, cwd },
          (await policy.classify(cmd, undefined, cwd)).readExpression,
        );
      execFileSync('git', ['init', '-q'], { cwd: root });
      for (const file of ['AGENTS.md', 'a.txt', 'b.txt', 'a b.txt', '.env', 'private', 'key.pem'])
        writeFileSync(join(root, file), 'marker\n');
      writeFileSync(join(tmp, 'outside'), 'external');
      symlinkSync(join(tmp, 'outside'), join(root, 'link'));
      for (const cmd of [
        'pwd && cat AGENTS.md',
        'cat "a b.txt"',
        'cat a.txt b.txt | head -100',
        'ls -la; wc -l a.txt',
        'grep marker a.txt || tail -n 2 b.txt',
        'grep -e marker a.txt b.txt',
        'stat a.txt',
        'file a.txt',
        'find . -name "*.txt"',
        "sed -n '1,120p' a.txt",
        'sort a.txt | uniq | cut -c 1',
        'diff a.txt b.txt',
        'pwd && git status --short --branch && rg --files -g "*.md" | head -100',
        'git branch --show-current && cat a.txt b.txt',
        'git branch --list',
        'git log --oneline -10',
        'git diff --stat',
        'git diff --cached',
        'git show HEAD:a.txt',
        'git rev-parse HEAD',
        'git ls-files',
        'git worktree list',
      ])
        expect(await plan(cmd), cmd).toBeDefined();
      const command = await plan("pwd && cat 'a b.txt' | head -1; grep absent a.txt || cat b.txt");
      expect(
        execFileSync(shell, ['-c', command!], { cwd: root, encoding: 'utf8', env: { PATH: root } }),
      ).toBe(root + '\nmarker\nmarker\n');
      for (const cmd of [
        'grep ../outside -e marker',
        'grep link -e marker',
        'grep a.txt -e ../outside',
        'cut a.txt -d ../outside',
        'diff . a.txt',
        'cat ../outside',
        'cat link',
        'cat private',
        'cat .env',
        'cat key.pem',
        'cat a.txt > b.txt',
        'pwd; touch a.txt',
        'ls && git add a.txt',
        'cat a.txt || rm a.txt',
        'cat a.txt | sh',
        'echo "$(pwd)"',
        'cat "$HOME/key"',
        'sed -i s/a/b/ a.txt',
        'sed -n "1w b.txt" a.txt',
        'find . -delete',
        'find . -exec echo {} \\;',
        'rg --pre helper marker .',
        'rg -L marker .',
        'rg --hidden marker .',
        'rg --files ../',
        'rg --files | head -1 > b.txt',
        'sort -o b.txt a.txt',
        'uniq a.txt b.txt',
        'git status && git commit -m update',
        'git branch new',
        'git diff --output=b.txt',
        'git diff --ext-diff',
        'git -c core.fsmonitor=helper status',
        'git show HEAD:.env',
        'git worktree remove other',
        'git worktree list --expire now',
        'git rev-parse --local-env-vars',
        'cat .git/config',
        'cat /etc/passwd',
        'cat a.txt &',
        'ls |& head -1',
      ])
        expect(await plan(cmd), cmd).toBeUndefined();
      expect(await plan('pwd', tmp)).toBeUndefined();
      writeFileSync(join(root, '.git/config'), '[filter "custom"]\nclean = custom\n');
      expect(await plan('git status')).toBeUndefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);
