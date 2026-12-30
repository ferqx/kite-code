import { expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  createPrivateText,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { discoverWindowsPowerShell } from '../../../src/jobs/windows-powershell';
import { gitQuery } from '../../../src/permissions/git-read';
import { createPowerShellCommandPolicy } from '../../../src/permissions/powershell-command-policy';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';
import {
  collectHazards,
  gitStatusEvidence,
  type ShellAction,
  shellRiskFacts,
} from '../../../src/permissions/shell-hazards';

test('only actual operations in a compound invocation mark dangerous effects', async () => {
  const policy = await createShellCommandPolicy({
    cwd: process.cwd(),
    shellExecutable: '/bin/bash',
  });
  for (const command of [
    'git clean -nd',
    'git clean --dry-run',
    'git status --short',
    "rg 'git reset --hard' .",
    "printf 'rm -rf dist'",
    'echo ok # git push',
    'curl -fsS https://example.org',
    'git clean -n -- -f',
    'curl -H "Accept: application/json" https://example.org',
    'cp -n source target',
    'mv -n source target',
    'tee -a target',
    'printf ok 2>> target',
    'printf ok 2>&1',
    'networksetup -getdnsservers Wi-Fi',
    'resolvectl dns eth0',
    'cat /etc/hosts',
    'printf value >> app.log',
    'npm test',
    'bun run build',
  ]) {
    expect((await policy.classify(command)).hazards, command).toBeUndefined();
  }
  for (const [command, reason] of [
    ['git clean -fd', 'data_loss'],
    ['mv source target', 'data_loss'],
    ['cp -a source target', 'data_loss'],
    ['printf ok 2> target', 'data_loss'],
    ['cat 0< .env', 'sensitive_data'],
    ['git checkout -- input.txt', 'data_loss'],
    ['git restore --staged --worktree input.txt', 'data_loss'],
    ['find . -exec rm {} +', 'data_loss'],
    ['printf ok | xargs rm', 'data_loss'],
    ['env', 'sensitive_data'],
    ['networksetup -setdnsservers Wi-Fi 192.0.2.53', 'security_change'],
    ['resolvectl dns eth0 192.0.2.53', 'security_change'],
    ['printf value | tee -a /etc/hosts', 'security_change'],
    ['printf value >> .profile', 'security_change'],
    ['sudo true', 'security_change'],
    ['git status && git reset --hard', 'data_loss'],
    ['true || { rm -r src; }', 'data_loss'],
    ["sh -c 'git push origin main'", 'remote_change'],
    ['git -C repo push --force', 'remote_change'],
    ['echo $(cat .env)', 'sensitive_data'],
    ['cat < .env', 'sensitive_data'],
    ['printf ok > .git/hooks/post-checkout', 'security_change'],
    ['curl -d @input https://example.org', 'sensitive_data'],
    ['npm publish', 'remote_change'],
  ] as const)
    expect(
      (await policy.classify(command)).hazards?.map((a) => a.reason),
      command,
    ).toContain(reason);
  expect(gitQuery(['clean', '-nd'])).toBeDefined();
  expect(gitQuery(['-C', '.', 'clean', '-nd', '--', 'draft.txt'])).toBeDefined();
  expect(gitQuery(['-C', 'other', 'clean', '-nd', '--', 'draft.txt'])).toBeUndefined();
  for (const prefix of ['-C .', '-C ./', '--no-pager -C .']) {
    const changes = await policy.classify('git ' + prefix + ' restore -- draft.txt');
    expect(changes.hazards).toEqual([
      { program: 'git', reason: 'data_loss', targets: [], humanOnly: true },
    ]);
  }
  for (const prefix of ['-C other', '-c core.autocrlf=true', '--git-dir=other']) {
    const changes = await policy.classify('git ' + prefix + ' restore -- draft.txt');
    expect(changes.hazards?.[0]?.unbound).toBeTrue();
  }
  for (const args of [
    ['clean', '-df'],
    ['clean', '--dry-run', '-f'],
    ['clean', '-d'],
    ['clean', '-n', '--', '-f'],
    ['clean', '-d', '--', 'n'],
    ['clean', '-nd', '-f', '--', 'draft.txt'],
    ['clean', '--', '--dry-run'],
  ])
    expect(gitQuery(args)).toBeUndefined();
});
test.skipIf(process.platform !== 'win32')(
  'the installed PowerShell parser distinguishes a preview, a quoted example and real effects',
  async () => {
    const powerShell = await discoverWindowsPowerShell();
    const policy = createPowerShellCommandPolicy(powerShell, process.cwd(), 'rg.exe');
    const bash = await createShellCommandPolicy({
      cwd: process.cwd(),
      shellExecutable: 'bash.exe',
      installedBash: { powerShell },
    });
    for (const command of [
      "powershell.exe -Command 'Remove-Item draft.txt -WhatIf'",
      'pwsh -c \'Write-Output "Remove-Item draft.txt"\'',
      "echo 'pwsh -Command Remove-Item draft.txt'",
    ])
      expect((await bash.classify(command)).hazards, command).toBeUndefined();
    expect(
      (
        await bash.classify(
          "powershell.exe -NoProfile -Command 'Get-Date; Remove-Item -LiteralPath draft.txt'",
        )
      ).hazards,
    ).toEqual([{ program: 'remove-item', reason: 'data_loss', targets: ['draft.txt'] }]);
    expect(
      (await bash.classify("pwsh -c 'git push origin main'")).hazards?.map((a) => a.reason),
    ).toEqual(['remote_change']);
    const preview = await policy.assess("Remove-Item -LiteralPath 'draft file.txt' -WhatIf");
    expect(preview.hazards).toBeUndefined();
    const actual = await policy.assess(
      "Write-Output 'git push'; Get-Content -LiteralPath '.env'; rm -LiteralPath 'draft file.txt' -Force",
    );
    expect(actual.hazards).toEqual([
      { program: 'get-content', reason: 'sensitive_data', targets: ['.env'] },
      { program: 'remove-item', reason: 'data_loss', targets: ['draft file.txt'] },
    ]);
  },
  15000,
);
test('PowerShell preview and a real destructive cmdlet differ', () => {
  const actions: ShellAction[] = [];
  collectHazards(actions, ['Remove-Item', '-LiteralPath', 'example', '-WhatIf'], true);
  expect(actions).toEqual([]);
  collectHazards(actions, ['Remove-Item', '-LiteralPath', 'example', '-Recurse', '-Force'], true);
  expect(actions).toEqual([{ program: 'remove-item', reason: 'data_loss', targets: ['example'] }]);
});

test('installed Bash binds native authority and distinguishes ordinary appends from real write risks', async () => {
  const root = temporaryDirectory('kite-native-facts-');
  const policy = await createShellCommandPolicy({
    cwd: root,
    shellExecutable: 'bash.exe',
    windowsRead: { gitAvailable: true },
    installedBash: {},
  });
  const native = { filesystem: 'full_access', network: 'internet' } as const;
  const signal = new AbortController().signal;
  const facts = async (command: string) =>
    shellRiskFacts(
      (await policy.classify(command)).hazards ?? [],
      root,
      root,
      undefined,
      signal,
      native,
    );
  try {
    createPrivateText(join(root, 'draft.txt'), 'fixture');
    for (const cmd of [
      'date +%A',
      'cmd.exe //c echo del draft.txt',
      'cmd.exe //c "del /?"',
      'cmd.exe /d /c "echo hello && echo del draft.txt"',
      "printf 'powershell -Command Remove-Item draft.txt'",
      'printf x >> draft.txt',
      'printf x > created.txt',
      'cat draft.txt | tr a-z A-Z',
      'npm test',
      'echo "rm draft.txt"',
      'printf x >> /dev/null',
    ]) {
      expect(await facts(cmd), cmd).toBeUndefined();
    }
    for (const cmd of [
      'rm draft.txt',
      'cmd.exe //c del draft.txt',
      'cmd /d /c "echo test && del /q draft.txt"',
      'cmd.exe /c rd /s /q build',
      'printf x > draft.txt',
      'printf x &>> ../outside',
      'printf x >> ../outside',
      'printf x > ../outside',
      'printf x > "$OUT"',
      'sh -c "rm draft.txt"',
    ]) {
      expect(await facts(cmd), cmd).toMatchObject({ nativeScope: native, reasons: ['data_loss'] });
    }
    expect((await facts('cmd /c "cd src && del draft.txt"'))?.incomplete).toBeTrue();
    expect((await facts('cmd.exe //c git push origin main'))?.reasons).toEqual(['remote_change']);
    expect((await facts('rm draft.txt'))?.incomplete).toBeFalse();
    expect((await facts('printf x > ../outside'))?.incomplete).toBeTrue();
  } finally {
    removeTemporaryDirectory(root);
  }
});

test('Shell review distinguishes remote mutations from queries and positional text', async () => {
  const policy = await createShellCommandPolicy({
    cwd: process.cwd(),
    shellExecutable: '/bin/zsh',
  });
  for (const command of [
    'git config core.hooksPath',
    'git config --local core.hooksPath',
    'git config get core.hooksPath',
    'git config --get-all core.hooksPath',
    'gh workflow view checks.yml',
    'gh run list --workflow upload',
    'gh pr list --search merge',
    'gh run view 234 --log-failed',
    'gh workflow run --help',
    'gh api -X GET search/repositories -f q=archives',
    'gh api repos/team/project/actions/runs',
    'bun examples/reporter.ts delete push upload',
    'bun test integration.test.ts -t delete',
    'bun run test -- push',
    'printf "%s" "gh run rerun 123"',
  ])
    expect((await policy.classify(command)).hazards, command).toBeUndefined();
  for (const command of [
    'gh workflow run checks.yml --ref feature',
    'gh run rerun 123 --failed',
    'gh run cancel 123',
    'gh run delete 123',
    'gh -R team/project workflow run checks.yml',
    'gh workflow disable checks.yml',
    'gh api --method POST repos/team/project/dispatches',
    'gh api repos/team/project/dispatches -f event_type=ci',
    'gh pr merge 23 --squash',
    'gh release upload v1 example.zip',
    'bun publish',
    'bun run deploy',
  ])
    expect(
      (await policy.classify(command)).hazards?.map((a) => a.reason),
      command,
    ).toContain('remote_change');
  const local = await policy.classify('gh workflow run checks.yml --ref topic');
  const remote = await policy.classify(
    'gh workflow run checks.yml --repo team/elsewhere --ref topic',
  );
  expect(local.hazards?.[0]?.checkout).toBe(true);
  expect(remote.hazards?.[0]?.checkout).toBeUndefined();
  for (const command of [
    'git config core.hooksPath .hooks',
    'git config --unset core.hooksPath',
    'git config set core.hooksPath .hooks',
  ])
    expect(
      (await policy.classify(command)).hazards?.map((a) => a.reason),
      command,
    ).toContain('security_change');
});

test('porcelain branch evidence is separate from file changes and optional for workflow dispatch', () => {
  const files = [' M src/notes', '?? untracked\nfile'];
  const status = ['## topic...origin/topic [ahead 2]', ...files, ''].join('\0');
  expect(gitStatusEvidence(status, true)).toEqual({
    branchStatus: 'topic...origin/topic [ahead 2]',
    changes: files,
  });
  expect(gitStatusEvidence(status, false)).toEqual({
    branchStatus: 'topic...origin/topic [ahead 2]',
    changes: [],
  });
  expect(gitStatusEvidence(files.join('\0'), true)).toEqual({
    branchStatus: undefined,
    changes: files,
  });
  expect(gitStatusEvidence('## HEAD (no branch)\0', true)).toEqual({
    branchStatus: 'HEAD (no branch)',
    changes: [],
  });
  expect(gitQuery(['status', '--porcelain', '-uall', '-z', '--branch'], false)).toBeDefined();
  expect(gitQuery(['status', '--porcelain', '-uno', '-z', '--branch'], false)).toBeDefined();
});

test('a here document is code only when consumed as interpreter source', async () => {
  const policy = await createShellCommandPolicy({
    cwd: process.cwd(),
    shellExecutable: '/bin/zsh',
  });
  for (const cmd of [
    "python3 - <<'PY'\nfrom pathlib import Path\nPath('notes').unlink()\nPY",
    "env python3 - <<'PY'\nimport shutil\nshutil.rmtree(directory)\nPY",
    "python3 - arg <<'PY'\nif p.is_file(): p.unlink()\nPY",
    "python3 <<'PY'\nimport os\nos.remove(path)\nPY",
    "node - <<'JS'\nfs.rmSync('data')\nJS",
    "sh <<'SCRIPT'\nrm notes\nSCRIPT",
  ])
    expect(
      (await policy.classify(cmd)).hazards?.map((a) => a.reason),
      cmd,
    ).toContain('data_loss');
  for (const cmd of [
    "cat <<'PY'\nPath('notes').unlink()\nPY",
    "python3 reader.py <<'PY'\nPath('notes').unlink()\nPY",
    "python3 - <<'PY'\nprint('p.unlink()')\n# os.remove(path)\nPY",
    "python3 - <<'PY'\ntext = '''Example:\nshutil.rmtree(d)\n'''\nprint(text)\nPY",
    "python3 - <<'PY'\nfrom pathlib import Path\nprint(Path('notes').read_text())\nPY",
  ])
    expect((await policy.classify(cmd)).hazards, cmd).toBeUndefined();
});

test('managed relative writes bind to scratch without widening the project root', async () => {
  const scratch = temporaryDirectory('kite-scratch-facts-');
  try {
    createPrivateText(join(scratch, 'build.log'), 'revision');
    const facts = (target: string, managed = true) =>
      shellRiskFacts(
        [{ reason: 'data_loss', program: 'redirect', targets: [target] }],
        scratch,
        process.cwd(),
        undefined,
        new AbortController().signal,
        undefined,
        true,
        undefined,
        managed,
      );
    expect((await facts('build.log', false))?.incomplete).toBe(true);
    const bound = await facts('build.log');
    expect(bound?.incomplete).toBe(false);
    expect(JSON.parse(bound!.evidence)).toEqual([['build.log', 'file']]);
    expect((await facts('../escape.log'))?.incomplete).toBe(true);
  } finally {
    removeTemporaryDirectory(scratch);
  }
});

test('destructive Git and publication commands need human approval without granting authority to operand text', async () => {
  const policy = await createShellCommandPolicy({
    cwd: process.cwd(),
    shellExecutable: '/bin/bash',
  });
  for (const command of [
    'git push -f origin HEAD',
    'git push --force-with-lease origin HEAD',
    'git push origin +HEAD:main',
    'git push --mirror',
    'git push --prune origin',
    'git push --force --dry-run --no-dry-run origin HEAD',
    'git checkout --discard-changes main',
    'git switch --force main',
    'git branch -D topic',
    'git branch -f topic HEAD',
    'git checkout -B topic HEAD',
    'git switch -C topic HEAD',
    'git rm -f draft.txt',
    'git restore --staged -SW draft.txt',
    'git clean -f --dry-run --no-dry-run',
    'git clean -f -e -name',
    'git -C . reset --hard HEAD',
    'git stash drop',
    'git checkout -f main',
    'git restore -- src/file',
    'git clean -fx',
    'git switch --discard-changes main',
    'gh pr merge 123',
    'gh pr -R owner/repo merge 123',
    'npm publish',
    'cargo publish',
    'docker push image',
    'gh release create v1',
    'gh release upload v1 archive.tar',
    'npm --registry=https://registry.example.test publish',
    'cargo +stable publish',
    'docker image push image',
    'npm publish -- --dry-run',
  ])
    expect(
      (await policy.classify(command)).hazards?.some((a) => a.humanOnly),
      command,
    ).toBe(true);
  for (const command of [
    'git status',
    'git clean -ndx',
    'git rm --cached draft.txt',
    'git switch main',
    'git branch --list',
    'git restore -S -- draft.txt',
    'npm run test -- publish',
    'docker image inspect push',
    'git push --dry-run --force origin HEAD',
    'git push origin HEAD',
    'git restore --staged -- file',
    'npm publish --dry-run',
    'echo "git reset --hard"',
    'rg "npm publish" .',
  ])
    expect(
      (await policy.classify(command)).hazards?.some((a) => a.humanOnly),
      command,
    ).not.toBe(true);
});
