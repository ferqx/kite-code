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
    expect(changes.hazards).toEqual([{ program: 'git', reason: 'data_loss', targets: [] }]);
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
