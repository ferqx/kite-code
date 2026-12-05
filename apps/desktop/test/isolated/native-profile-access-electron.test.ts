import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProfileBackup } from '@kite-ai/agent/maintenance';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { buildDevelopmentService } from '../../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../../scripts/development/node-runtime';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { buildNativeDesktop } from '../../scripts/build-native';

test.skipIf(process.platform !== 'darwin')(
  'actual Electron private SQLite retains profile lock after Service crash until UI close or Node death; maintenance and journals cannot create an empty UI store',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-profile-access-'));
    const { acquireProfileAccess } = await import(
      resolve(import.meta.dir, '../../../../packages/agent/src/platform/profile.ts')
    );
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' }),
      other = selectProfile({ dataRoot: profile.dataRoot, profile: 'other' }),
      blocked = selectProfile({ dataRoot: profile.dataRoot, profile: 'blocked' });
    for (const selected of [profile, other, blocked]) {
      const store = await openSqliteStore(selected);
      const storeId = (await store.getMetadata()).storeId;
      await store.createWorkspace({
        expectedStoreId: storeId,
        id: 'w',
        rootUri: pathToFileURL(workspace).href,
        name: 'fixture',
      });
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: 'create',
        sessionId: 's',
        workspaceId: 'w',
        title: 'Native A',
      });
      await store.close();
    }
    let hold: ReturnType<typeof acquireProfileAccess> | undefined,
      backups = 0,
      verifiedDesktopBackups = 0,
      provider = 0;
    const control = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/hold') {
          hold = acquireProfileAccess(blocked, 'exclusive');
          return new Response('held');
        }
        if (path === '/release') {
          hold?.lock.release();
          hold = undefined;
          return new Response('released');
        }
        if (path === '/journal') {
          writeFileSync(join(blocked.coordinationPath, 'restore-journal.json'), '{}', {
            mode: 0o600,
          });
          return new Response('ok');
        }
        if (path === '/clear-journal') {
          unlinkSync(join(blocked.coordinationPath, 'restore-journal.json'));
          return new Response('ok');
        }
        if (path === '/blocked-ui')
          return Response.json({
            present: existsSync(join(blocked.profilePath, 'desktop-private/data.sqlite')),
          });
        if (path === '/count') return new Response(String(provider));
        if (path === '/maintenance' || path === '/other-maintenance') {
          try {
            const backup = await createProfileBackup({
              profile: path === '/maintenance' ? profile : other,
              destinationRoot: join(root, `backup-${backups++}`),
            });
            if (path === '/maintenance') {
              expect(backup.manifest.version).toBe(21);
              expect(backup.manifest.assets.desktopUi.format?.userVersion).toBe(13);
              const db = new Database(join(backup.directory, 'desktop-private/data.sqlite'), {
                readonly: true,
              });
              try {
                const chunks = db
                  .query<{ bytes: Uint8Array }, []>(
                    "SELECT c.bytes FROM pending_attachment_chunks c JOIN pending_attachment_drafts d ON d.id=c.draft_id WHERE d.session_id='s' ORDER BY c.offset",
                  )
                  .all();
                expect(Buffer.concat(chunks.map(({ bytes }) => bytes)).toString()).toBe(
                  'Owned private pending attachment\n',
                );
                const draft = db
                  .query<{ content: string }, []>(
                    "SELECT content FROM drafts WHERE root_session_id='s'",
                  )
                  .get();
                expect(draft && JSON.parse(draft.content)).toBe(
                  'Retained UI data while Service is dead',
                );
              } finally {
                db.close(true);
              }
              verifiedDesktopBackups++;
            }
            return new Response('available');
          } catch (error) {
            return new Response((error as { code?: string }).code ?? (error as Error).message);
          }
        }
        provider++;
        return new Response('unexpected Provider', { status: 500 });
      },
    });
    const repository = resolve(import.meta.dir, '../../../..'),
      electron = developmentElectronExecutable(repository),
      serviceBuild = await buildDevelopmentService(repository, root, electron),
      serviceEntrypoint = join(root, 'services', serviceBuild.id, 'main.js');
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    const assets = {
      serviceEntrypoint,
      bunExecutable: electron,
      serviceSha256: serviceBuild.sha256,
      bunSha256: sha(electron),
      buildId: 'native-profile-lock-fixture',
      apiMajor: 1,
      requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
    };
    const outdir = join(root, 'app'),
      blockedApp = join(root, 'blocked-app');
    await buildNativeDesktop(
      { ...assets, profile: { dataRoot: profile.dataRoot, profile: profile.profile } },
      outdir,
      { testDiagnostics: true, nodeService: true },
    );
    await buildNativeDesktop(
      { ...assets, profile: { dataRoot: blocked.dataRoot, profile: blocked.profile } },
      blockedApp,
      { testDiagnostics: true, nodeService: true },
    );
    for (const app of [outdir, blockedApp])
      directoryLink(join(repository, 'packages/agent/node_modules'), join(app, 'node_modules'));
    directoryLink(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'));
    const built = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../native-profile-access-electron.fixture.ts')],
      target: 'node',
      format: 'esm',
      packages: 'external',
      outdir: root,
      naming: 'driver.js',
    });
    if (!built.success) throw new AggregateError(built.logs, 'driver_build_failed');
    const child = Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
        join(root, 'driver.js'),
        outdir,
        blockedApp,
        root,
        electron,
        `http://127.0.0.1:${control.port}`,
        serviceEntrypoint,
        join(repository, 'apps/desktop/package.json'),
      ],
      { stdout: 'pipe', stderr: 'pipe', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } },
    );
    const out = new Response(child.stdout).text(),
      err = new Response(child.stderr).text();
    const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
    try {
      const code = await child.exited;
      const stderr = await err;
      if (code !== 0) console.error(stderr);
      expect(code).toBe(0);
      const output = await out;
      console.info(output.trim());
      expect(output).toContain('Native Profile Access Node assertions:');
      expect(provider).toBe(0);
      expect(verifiedDesktopBackups).toBe(2);
    } finally {
      clearTimeout(timer);
      hold?.lock.release();
      child.kill('SIGKILL');
      await child.exited;
      const owned = String(execFileSync('/bin/ps', ['-axo', 'pid=,command=']))
        .split('\n')
        .filter(
          (line) =>
            line.includes(`--user-data-dir=${root}`) ||
            line.trim().endsWith(` ${serviceEntrypoint}`),
        )
        .map((line) => Number(line.trim().split(/\s+/)[0]));
      for (const pid of owned) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      control.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  120000,
);
