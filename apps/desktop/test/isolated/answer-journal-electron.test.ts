import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../../scripts/development/node-runtime';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { buildNativeDesktop } from '../../scripts/build-native';

test.skipIf(process.platform !== 'darwin')(
  'actual two Electron Main lifetimes retain complete original answer and reconcile only its command GET',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-answer-journal-'));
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
      const repository = resolve(import.meta.dir, '../../../..');
      const electron = developmentElectronExecutable(repository);
      const serviceGeneration = await buildDevelopmentService(repository, root, electron);
      const serviceDirectory = join(root, 'services', serviceGeneration.id);
      const source = join(serviceDirectory, 'answer-journal-fixture.ts');
      writeFileSync(
        source,
        readFileSync(resolve(import.meta.dir, '../answer-journal-child.fixture.ts'), 'utf8')
          .replace("'LEDGER_PATH'", JSON.stringify(join(root, 'ledger')))
          .replace("'@kite-ai/service/main'", "'./service.js'"),
      );
      const service = await Bun.build({
        entrypoints: [source],
        target: 'node',
        format: 'esm',
        packages: 'external',
        external: ['./service.js'],
        outdir: serviceDirectory,
        naming: 'answer-journal-fixture.js',
      });
      if (!service.success)
        throw new AggregateError(service.logs, 'answer_journal_service_build_failed');
      const serviceEntrypoint = join(serviceDirectory, 'answer-journal-main.js'),
        outdir = join(root, 'app');
      // Load the shared generation and its verified workspace resolver before the extension fixture.
      writeFileSync(
        serviceEntrypoint,
        "await import('./main.js');\nawait import('./answer-journal-fixture.js');\n",
      );
      const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
      await buildNativeDesktop(
        {
          serviceEntrypoint,
          bunExecutable: electron,
          serviceSha256: hash(serviceEntrypoint),
          bunSha256: hash(electron),
          buildId: 'answer-journal-fixture',
          apiMajor: 1,
          requiredCapabilities: ['sessions', 'history', 'commands', 'interactions'],
          profile,
        },
        outdir,
        { testDiagnostics: true, nodeService: true },
      );
      directoryLink(join(repository, 'packages/agent/node_modules'), join(outdir, 'node_modules'));
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(resolve(import.meta.dir, '../answer-journal-electron.fixture.ts'), 'utf8')
          .replace(
            "'./native-root-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
          )
          .replace(
            "'./native-model-selection.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
          )
          .replace(
            "'../../../tests/fixtures/unified-agent/native-service-process'",
            JSON.stringify(
              resolve(
                import.meta.dir,
                '../../../../tests/fixtures/unified-agent/native-service-process.ts',
              ),
            ),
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
        throw new AggregateError(built.logs, 'answer_journal_driver_build_failed');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          outdir,
          root,
          storeId,
          electron,
          serviceEntrypoint,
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
          timer = setTimeout(() => reject(Error('answer_journal_electron_timeout')), 45000);
        }),
      ]);
      if (exit !== 0) console.error((await stderr).slice(0, 7000));
      expect(exit).toBe(0);
      const result = await stdout;
      console.info(result.trim());
      expect(result).toContain('Native cold answer assertions:');
      expect(readFileSync(join(root, 'ledger'), 'utf8').trim().split('\n')).toHaveLength(1);
    } finally {
      clearTimeout(timer);
      driver?.kill('SIGKILL');
      await driver?.exited;
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);
