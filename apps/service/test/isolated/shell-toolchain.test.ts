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

for (const scenario of ['approved', 'changed', 'rejected', 'ambiguous'] as const)
  nativeTest(
    'only the reviewed installation file becomes readable: ' + scenario,
    async () => {
      const root = temporaryDirectory('kite-manifest-');
      try {
        const bin = join(root, 'bin');
        mkdirSync(bin);
        const file = join(root, 'runtime.info');
        writeFileSync(file, 'manifest-ok');
        writeFileSync(join(root, 'other'), 'private');
        writeFileSync(
          join(bin, 'fixture-reader'),
          `#!/bin/sh
${scenario === 'ambiguous' ? 'cat "$SAMPLE_ROOT/other" 2>/dev/null' : ''}
cat "$SAMPLE_ROOT/runtime.info" || exit 1
if cat "$SAMPLE_ROOT/other" 2>/dev/null; then exit 2; fi
exit 0
`,
          { mode: 0o755 },
        );
        const f = await fixture({
          mode: 'auto',
          persistentPermissions: true,
          hostBoundary: true,
          packageEnv: { PATH: bin + ':/usr/bin:/bin', SAMPLE_ROOT: root },
          command: 'fixture-reader',
          review: async () => {
            if (scenario === 'changed') writeFileSync(file, 'unexpected');
            return JSON.stringify({
              risk: 'low',
              authorization: 'high',
              scopeMatch: 'matched',
              prohibited: false,
              recovery: scenario === 'rejected' ? 'scope_unnecessary' : 'safe_to_repeat',
              reason: 'Review synthetic runtime metadata.',
              recommendation: 'Check output.',
            });
          },
        });
        try {
          f.a.workdir('$KITE_SCRATCH_DIR');
          await f.submit();
          await f.done();
          const job = (await f.store.listExecutions('s')).find(
            (j) => j.definitionId === 'shell.command',
          )!;
          if (scenario === 'ambiguous') {
            expect(f.a.reviews).toHaveLength(0);
            expect(job.status).toBe('failed');
            return;
          }
          expect(f.a.reviews).toHaveLength(1);
          expect(f.a.reviews[0]).toMatchObject({
            recovery: {
              proposedLaunch: {
                kind: 'seatbelt',
                network: 'none',
                scratchOnly: true,
                installationRead: { selector: 'SAMPLE_ROOT', name: 'runtime.info' },
              },
            },
          });
          const output = (
            await f.store.listExecutionOutput({ executionId: job.id, afterSeq: '0', limit: 32 })
          ).items
            .map((i) => i.content)
            .join('');
          expect(output).not.toContain('unexpected');
          expect(output).not.toContain('private\n');
          if (scenario === 'approved') {
            expect(job.status).toBe('succeeded');
            expect(output).toContain('manifest-ok');
          } else {
            expect(job.status).toBe('failed');
            if (scenario === 'changed')
              expect(job.result).toMatchObject({
                details: {
                  sandboxRecovery: { state: 'not_repeated', reason: 'shell_review_target_changed' },
                },
              });
            expect(output).not.toContain('manifest-ok');
          }
        } finally {
          await f.close();
        }
      } finally {
        removeTemporaryDirectory(root);
      }
    },
    20000,
  );
