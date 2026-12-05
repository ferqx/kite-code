import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { directoryLink } from '../../../../tests/fixtures/test-filesystem';
import { buildNativeDesktop } from '../../scripts/build-native';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

const require = createRequire(import.meta.url);
test.skipIf(process.platform !== 'darwin')(
  'actual Electron replaces 20-card pending pages, closes stale reads, answers original later card once and reconciles lost POST',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-interaction-pages-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const store = await openSqliteStore(profile);
      const storeId = (await store.getMetadata()).storeId;
      await store.createWorkspace({
        expectedStoreId: storeId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(root).href,
      });
      for (const id of ['s', 'other'])
        await store.createSession({
          expectedStoreId: storeId,
          subjectId: 'local-user',
          commandId: `create-${id}`,
          sessionId: id,
          workspaceId: 'w',
          title: id,
        });
      await store.close();
      directoryLink(
        resolve(import.meta.dir, '../../../../node_modules'),
        join(root, 'node_modules'),
      );
      const source = join(root, 'service.ts');
      writeFileSync(
        source,
        readFileSync(
          resolve(import.meta.dir, '../interaction-pages-child.fixture.ts'),
          'utf8',
        ).replace("'LEDGER_PATH'", JSON.stringify(join(root, 'ledger'))),
      );
      const service = await Bun.build({
        entrypoints: [source],
        target: 'bun',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'service.js',
      });
      if (!service.success)
        throw new AggregateError(service.logs, 'interaction_pages_service_build_failed');
      const serviceEntrypoint = join(root, 'service.js'),
        bunExecutable = realpathSync(process.execPath),
        outdir = join(root, 'app');
      const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
      await buildNativeDesktop(
        {
          serviceEntrypoint,
          bunExecutable,
          serviceSha256: hash(serviceEntrypoint),
          bunSha256: hash(bunExecutable),
          buildId: 'interaction-pages-fixture',
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'history', 'commands', 'interactions'],
          profile,
        },
        outdir,
        { testDiagnostics: true },
      );
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(resolve(import.meta.dir, '../interaction-pages-electron.fixture.ts'), 'utf8')
          .replace(
            "'./native-root-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
          )
          .replace(
            "'./native-model-selection.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
          )
          .replace(
            "import { _electron } from 'playwright';",
            `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
          ),
      );
      const built = await Bun.build({
        entrypoints: [fixture],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'driver.js',
      });
      if (!built.success)
        throw new AggregateError(built.logs, 'interaction_pages_driver_build_failed');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          outdir,
          root,
          storeId,
          require('electron') as string,
        ],
        { stdout: 'pipe', stderr: 'pipe', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } },
      );
      const stdout = new Response(driver.stdout).text(),
        stderr = (async () => {
          const chunks: string[] = [];
          for await (const chunk of driver!.stderr) {
            const text = Buffer.from(chunk).toString('utf8');
            chunks.push(text);
            console.error(text.trim());
          }
          return chunks.join('');
        })();
      const exit = await Promise.race([
        driver.exited,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('interaction_pages_electron_timeout')), 45000);
        }),
      ]);
      if (exit !== 0) console.error((await stderr).slice(0, 7000));
      expect(exit).toBe(0);
      const result = await stdout;
      console.info(result.trim());
      const prefix = 'Native interaction pages assertions: passed ';
      const receipt = result.split('\n').find((line) => line.startsWith(prefix));
      expect(receipt).toBeDefined();
      const terminal = JSON.parse(receipt!.slice(prefix.length)) as {
        storeId: string;
        originalRun: string;
      };
      expect(terminal.storeId).toBe(storeId);
      expect(readFileSync(join(root, 'ledger'), 'utf8').trim().split('\n')).toHaveLength(40);
      expect(result).toContain('Native interaction pages ordinary exit:');
      await withStoppedNativeStore(selectProfile(profile), async (coldProfile) => {
        const cold = await openSqliteStore({
          dataRoot: coldProfile.dataRoot,
          profile: coldProfile.profile,
          mode: 'readonly',
        });
        try {
          const view = await cold.getView('s');
          expect(view.storeId).toBe(storeId);
          expect(view.session.id).toBe('s');
          expect(view.runs.map((run) => [run.id, run.status])).toEqual([
            [terminal.originalRun, 'completed'],
          ]);
          const jobs = view.executions.filter(
            (execution) => execution.definitionId === 'fixture.job',
          );
          expect(jobs).toHaveLength(40);
          expect(new Set(jobs.map((job) => job.id)).size).toBe(40);
          const parent = view.executions.find(
            (execution) =>
              execution.definitionId === 'fixture.parent' &&
              execution.runId === terminal.originalRun,
          );
          expect(parent?.status).toBe('succeeded');
          expect(
            jobs.every(
              (job) =>
                job.parentExecutionId === parent!.id &&
                job.rootWorkCommandId === parent!.rootWorkCommandId &&
                job.status === 'succeeded',
            ),
          ).toBe(true);
          console.info(
            'Native interaction pages cold Store:',
            JSON.stringify({
              storeId: view.storeId,
              originalRun: terminal.originalRun,
              succeededJobs: jobs.length,
            }),
          );
        } finally {
          await cold.close();
        }
      });
    } finally {
      clearTimeout(timer);
      driver?.kill('SIGKILL');
      await driver?.exited;
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);
