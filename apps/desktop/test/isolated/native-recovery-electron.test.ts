import { expect, test } from 'bun:test';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { directoryLink } from '../../../../tests/fixtures/test-filesystem';
import type { RecoveryFixtureHost } from '../../../cli/test/fixtures/recovery-profile';
import { buildNativeDesktop } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';

const require = createRequire(import.meta.url);

async function startWindow(host: RecoveryFixtureHost, kind: string) {
  const { root, artifact, profile, userConfiguration } = host;
  const outdir = join(root, 'native');
  await buildNativeDesktop(
    {
      serviceEntrypoint: artifact.entrypoint,
      serviceSha256: artifact.entrypointSha256,
      bunExecutable: artifact.executable,
      bunSha256: artifact.executableSha256,
      buildId: 'native-recovery',
      apiMajor: 1,
      requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
      profile: { dataRoot: profile.dataRoot, profile: profile.profile },
    },
    outdir,
    { testDiagnostics: true },
  );
  const entrypoint = await buildNativeDriver(root, 'native-recovery-electron.fixture.ts');
  directoryLink(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'));
  const driver = Bun.spawn(
    [
      realpathSync(Bun.which('node')!),
      entrypoint,
      outdir,
      root,
      require('electron') as string,
      kind,
    ],
    {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...userConfiguration.homeEnvironment, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    },
  );
  return {
    driver,
    error: new Response(driver.stderr).text(),
    output: new Response(driver.stdout).text(),
    timer: setTimeout(() => driver.kill('SIGKILL'), 45000),
  };
}

for (const kind of ['run', 'interrupt', 'report'] as const)
  test.skipIf(process.platform !== 'darwin')(
    `actual Electron cold ${kind} recovery preserves one original mutation across lost reply and restart`,
    async () => {
      const module = await import(
        resolve(
          import.meta.dir,
          kind === 'report'
            ? '../../../cli/test/fixtures/recovery-report-profile.ts'
            : '../../../cli/test/fixtures/recovery-profile.ts',
        )
      );
      let window: Awaited<ReturnType<typeof startWindow>> | undefined;
      async function beforeWork(host: RecoveryFixtureHost) {
        // Let Desktop observe the idle session before the other Service creates the work.
        // Otherwise startup recovery has already resumed the orphan before the manual request.
        window = await startWindow(host, kind);
        const deadline = Date.now() + 15000;
        while (!existsSync(join(host.root, 'recovery-observer-ready'))) {
          if (window.driver.exitCode !== null) throw Error(await window.error);
          if (Date.now() >= deadline) throw Error('recovery_observer_not_ready');
          await Bun.sleep(10);
        }
      }
      let closeProfile: (() => void) | undefined;
      try {
        const f = await (kind === 'report'
          ? module.recoveryReportProfile()
          : module.recoveryProfile({ beforeWork }));
        closeProfile = f.close;
        window ??= await startWindow(f, kind);
        const { driver, error, output } = window;
        driver.stdin.write(
          JSON.stringify({
            runId: kind === 'report' ? f.reportId : f.run.id,
            cardId: f.card?.id,
            revision: f.card?.revision,
            ledger: f.ledger,
            workspace: f.workspace,
          }),
        );
        driver.stdin.end();
        const code = await driver.exited;
        const [stderr, stdout] = await Promise.all([error, output]);
        if (code !== 0)
          console.error(stderr, stdout, f.rows('SELECT kind,status FROM command ORDER BY seq'));
        expect(code).toBe(0);
        expect(stdout).toContain('native-recovery-real-qualified');
        if (kind === 'report') {
          const original = f
            .rows('SELECT id,origin_command_id,status FROM run')
            .filter((row: { origin_command_id: string }) => row.origin_command_id === f.reportId);
          expect(original).toHaveLength(1);
          expect(original[0]).toMatchObject({
            origin_command_id: f.reportId,
            status: 'completed',
          });
          expect(f.calls()).toEqual({ parentCalls: 3, childCalls: 1, reviewCalls: 0 });
        } else {
          expect(f.calls()).toBe(kind === 'run' ? 2 : 1);
          if (kind === 'run') {
            const resumes = f.rows(
              "SELECT id,status,json_extract(request_json,'$.runId') AS runId FROM command WHERE kind='run.resume' ORDER BY seq",
            );
            expect(resumes).toHaveLength(2);
            expect(resumes[0]).toMatchObject({ runId: f.run.id, status: 'applied' });
            expect(stdout).toContain(`native-recovery-real-qualified run ${resumes[0].id}`);
            expect(resumes[1]).toMatchObject({
              id: expect.stringMatching(/^desktop-startup-resume-/),
              runId: f.run.id,
              status: 'applied',
            });
            expect(resumes[0].id).not.toBe(resumes[1].id);
          }
        }
      } finally {
        if (window) {
          clearTimeout(window.timer);
          window.driver.kill('SIGKILL');
          await window.driver.exited;
        }
        closeProfile?.();
      }
    },
    60000,
  );
