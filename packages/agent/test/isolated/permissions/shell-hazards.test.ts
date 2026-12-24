import { expect, test } from 'bun:test';
import { discoverWindowsPowerShell } from '../../../src/jobs/windows-powershell';
import { gitQuery } from '../../../src/permissions/git-read';
import { createPowerShellCommandPolicy } from '../../../src/permissions/powershell-command-policy';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';
import { collectHazards, type ShellAction } from '../../../src/permissions/shell-hazards';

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
  for (const args of [
    ['clean', '-df'],
    ['clean', '--dry-run', '-f'],
    ['clean', '-d'],
    ['clean', '-n', '--', '-f'],
  ])
    expect(gitQuery(args)).toBeUndefined();
});
test.skipIf(process.platform !== 'win32')(
  'the installed PowerShell parser distinguishes a preview, a quoted example and real effects',
  async () => {
    const policy = createPowerShellCommandPolicy(
      await discoverWindowsPowerShell(),
      process.cwd(),
      'rg.exe',
    );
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
