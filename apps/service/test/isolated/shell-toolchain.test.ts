import { expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { fixture, nativeTest } from './shell-configuration.fixture';

for (const scratch of [true, false])
  nativeTest(
    'unknown host installation with helpers and a version alias in ' +
      (scratch ? 'scratch' : 'workspace'),
    async () => {
      const dir = temporaryDirectory('kite-unknown-');
      try {
        const root = join(dir, 'release 1');
        const current = join(dir, 'current');
        const commands = join(root, 'commands');
        mkdirSync(commands, { recursive: true });
        mkdirSync(join(root, 'libexec'));
        symlinkSync(root, current);
        const name = 'sample-' + crypto.randomUUID();
        const key = 'DEMO_' + crypto.randomUUID().replaceAll('-', '') + '_ROOT';
        const env = { PATH: join(current, 'commands') + ':/usr/bin:/bin', [key]: current };
        writeFileSync(join(commands, name), '#!/bin/sh\nexec "$' + key + '/libexec/step"\n', {
          mode: 0o755,
        });
        writeFileSync(join(root, 'libexec/step'), '#!/bin/sh\nprintf "fixture-ok"\n', {
          mode: 0o755,
        });
        writeFileSync(join(root, 'secret'), 'not public');
        expect(execFileSync('/bin/sh', ['-c', name], { env, encoding: 'utf8' })).toBe('fixture-ok');
        const command = scratch
          ? name +
            ' && ! cat "$' +
            key +
            '/secret" 2>/dev/null && test -z "$FIXED_VALUE$EXAMPLE_TOKEN_ROOT"'
          : name;
        const f = await fixture({
          mode: 'auto',
          persistentPermissions: true,
          hostBoundary: true,
          packageEnv: { ...env, EXAMPLE_TOKEN_ROOT: current },
          command,
        });
        try {
          if (scratch) f.a.workdir('$KITE_SCRATCH_DIR');
          await f.submit();
          await f.done();
          const job = (await f.store.listExecutions('s')).find(
            (j) => j.definitionId === 'shell.command',
          )!;
          const output = (
            await f.store.listExecutionOutput({ executionId: job.id, afterSeq: '0', limit: 32 })
          ).items
            .map((i) => i.content)
            .join('');
          expect(output).toBe('fixture-ok');
          expect(job.status).toBe('succeeded');
          expect(f.a.reviews).toHaveLength(0);
        } finally {
          await f.close();
        }
      } finally {
        removeTemporaryDirectory(dir);
      }
    },
    20000,
  );
