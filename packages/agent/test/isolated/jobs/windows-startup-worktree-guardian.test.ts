import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import {
  runWindowsStartupWorktreeGuardian,
  windowsStartupWorktreeGuardianExit,
} from '../../../src/jobs/windows-startup-worktree';

(process.platform === 'darwin' || process.platform === 'win32' ? test : test.skip)(
  'Windows Worktree guardian exposes only a fixed diagnostic while preserving the public error',
  async () => {
    const root = temporaryDirectory('worktree-guardian-diagnostic-');
    try {
      const worker = join(root, 'guardian.js');
      writeFileSync(
        worker,
        `process.stdin.once('data', () => {
        process.stderr.write('never report private child stderr', () => process.exit(${windowsStartupWorktreeGuardianExit.elevatedToken}));
      });`,
      );
      const executable = launchIdentity(process.execPath, true);
      await expect(
        runWindowsStartupWorktreeGuardian(
          worker,
          ['--no-env-file'],
          { executable, worker: executable, argv: [], stateRoot: root, env: {} },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({
        code: 'worktree_supervision_unavailable',
        message: 'worktree_supervision_unavailable',
        cause: { message: 'worktree_guardian phase=elevatedToken transport=none exit=119' },
      });
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);
