import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../tests/fixtures/test-filesystem';
import { githubFileUrl } from '../electron/git';
import { NativeProcessOwner } from '../electron/native-processes';

test('preview links to a verified remote revision with the encoded repository path', async () => {
  const root = temporaryDirectory('kite-preview-github-');
  const processes = new NativeProcessOwner();
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
        cwd: root,
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      }).trimEnd();
    git('init', '-q');
    const directory = join(root, 'docs');
    mkdirSync(directory);
    const name = '报告 #1.md';
    const source = join(directory, name);
    const untracked = join(directory, 'untracked.md');
    writeFileSync(source, 'tracked');
    writeFileSync(untracked, 'untracked');
    git('add', '--', 'docs');
    git('reset', '--', 'docs/untracked.md');
    git(
      '-c',
      'user.name=Kite Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'fixture',
    );
    const commit = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', 'git@github.com:example/kite.git');
    git('update-ref', 'refs/remotes/origin/main', commit);
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    expect(await githubFileUrl(realpathSync.native(source), processes)).toBe(
      `https://github.com/example/kite/blob/${commit}/docs/${encodeURIComponent(name)}`,
    );
    expect(await githubFileUrl(realpathSync.native(untracked), processes)).toBeUndefined();
    git('remote', 'set-url', 'origin', 'https://github.com.example.invalid/example/kite.git');
    expect(await githubFileUrl(realpathSync.native(source), processes)).toBeUndefined();
  } finally {
    await processes.close();
    removeTemporaryDirectory(root);
  }
}, 15000);
