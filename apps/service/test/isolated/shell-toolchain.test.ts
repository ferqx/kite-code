import { expect, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as events from '../../../../packages/agent/src/execution-runtime/seatbelt-events';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { fixture, nativeTest } from './shell-configuration.fixture';

for (const isolated of [true, false])
  nativeTest(
    'unknown host installation with helpers and a version alias in ' +
      (isolated ? 'isolated' : 'workspace'),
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
        const command = isolated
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
          command: isolated ? 'python3 -m unittest' : command,
        });
        try {
          if (isolated)
            writeFileSync(
              join(f.workspace, 'test_launch.py'),
              `import subprocess\nsubprocess.run(${JSON.stringify(command)},shell=True,check=True)`,
            );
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
          expect(output).toContain('fixture-ok');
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

for (const scenario of ['approved', 'changed', 'rejected', 'ambiguous', 'missing', 'live'] as const)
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
          command: 'python3 -m unittest',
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
        // macOS may omit individual log rows. Exercise each exact evidence set
        // with real confined processes, and independently run the live OS path.
        let samples = 0;
        const live = events.readSeatbeltEvents;
        let observed = false;
        const capture = spyOn(events, 'readSeatbeltEvents').mockImplementation(
          async (temp, roots) => {
            samples++;
            if (scenario === 'live') {
              const actual = await live(temp, roots);
              observed = 'read' in actual && !!actual.read;
              return actual;
            }
            const tag = basename(temp);
            const names =
              scenario === 'missing'
                ? []
                : scenario === 'ambiguous'
                  ? ['other', 'runtime.info']
                  : ['runtime.info'];
            const rows = names
              .map((name) =>
                JSON.stringify({
                  processID: 0,
                  subsystem: 'com.apple.sandbox.reporting',
                  eventMessage: `Sandbox: cat(812) deny(1) file-read-data ${join(root, name)}\n${tag}`,
                }),
              )
              .join('\n');
            return events.resolveDenials(rows, tag, roots);
          },
        );
        try {
          writeFileSync(
            join(f.workspace, 'test_launch.py'),
            "import subprocess\nsubprocess.run(['fixture-reader'],check=True)",
          );
          await f.submit();
          await f.done();
          const job = (await f.store.listExecutions('s')).find(
            (j) => j.definitionId === 'shell.command',
          )!;
          expect(samples).toBe(1);
          const output = (
            await f.store.listExecutionOutput({ executionId: job.id, afterSeq: '0', limit: 32 })
          ).items
            .map((i) => i.content)
            .join('');
          expect(output).toContain('runtime.info');
          expect(output).not.toContain('unexpected');
          expect(output).not.toContain('private\n');
          if (
            scenario === 'ambiguous' ||
            scenario === 'missing' ||
            (scenario === 'live' && !observed)
          ) {
            expect(output).not.toContain('manifest-ok');
            expect(job.result).not.toHaveProperty('details.sandboxRecovery');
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
                projectCopy: true,
                installationRead: { selector: 'SAMPLE_ROOT', name: 'runtime.info' },
              },
            },
          });
          if (scenario === 'approved' || scenario === 'live') {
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
          capture.mockRestore();
          await f.close();
        }
      } finally {
        removeTemporaryDirectory(root);
      }
    },
    20000,
  );
