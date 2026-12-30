import { expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import type { ProfileBackup, ProfileRestoreJournal } from '@kite-ai/agent/maintenance';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { buildNativeCandidate } from '../../../apps/desktop/scripts/build-native';
import { withStoppedNativeStore } from '../../../apps/desktop/test/native-stopped-store.fixture';
import { acquireProfileAccess } from '../../../packages/agent/src/platform/profile';
import {
  installNativeBundle,
  uninstallNativeBundle,
} from '../../../scripts/release/native-install';
import {
  buildTerminalBundle,
  installedElectronDist,
} from '../../../scripts/release/terminal-bundle';
import { privateDirectory } from '../../fixtures/test-filesystem';

const repositoryRoot = resolve(import.meta.dir, '../../..');
test.skipIf(process.platform !== 'darwin')(
  'installed PC refuses an absent profile before and after restore-holder SIGKILL, then reads the explicitly reconciled original session',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-restore-interruption-'))),
      home = join(root, 'home'),
      workspace = join(home, 'workspace'),
      prefix = join(root, 'installed');
    privateDirectory(workspace);
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    const restorePhase = 'old_directory_moved';
    let holder: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined,
      driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined,
      holderOutput: Promise<string> | undefined,
      holderError: Promise<string> | undefined,
      installedCLI = '',
      originalStoreId = '',
      preservedDirectory = '',
      rollbackCandidateDirectory = '',
      journal: { journal: ProfileRestoreJournal; digest: string } | undefined,
      providerCalls = 0,
      completed = false,
      rollbackDone = false;
    let prepareNextRestore: (() => Promise<void>) | undefined;
    const nativeRoots: string[] = [];
    let rollbackCandidateCore: Buffer<ArrayBuffer> | undefined,
      rollbackCandidateConfig: Buffer<ArrayBuffer> | undefined;
    const leases: ReturnType<typeof acquireArtifactAccess>[] = [];
    const identity = () => {
      const stat = lstatSync(join(profile.coordinationPath, 'profile-use.lock'));
      return { dev: stat.dev, ino: stat.ino };
    };
    let lockIdentity: ReturnType<typeof identity>;
    let preservedCore: Buffer<ArrayBuffer>, preservedConfig: Buffer<ArrayBuffer>;
    const maintenance = async (args: string[]) => {
      const child = Bun.spawn([installedCLI, 'maintenance', ...args], {
        cwd: home,
        env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const out = new Response(child.stdout).text(),
        err = new Response(child.stderr).text(),
        timer = setTimeout(() => child.kill('SIGKILL'), 15000);
      try {
        expect(await child.exited).toBe(0);
        expect(await err).toBe('');
        const result = JSON.parse(await out);
        expect(result.kind).toBe('offline_maintenance');
        expect(result.coverage.profileComplete).toBe(false);
        return result;
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
          child.kill('SIGKILL');
          await child.exited;
        }
        await Promise.all([out, err]);
      }
    };
    const profileArguments = ['--data-root', profile.dataRoot, '--profile', profile.profile];
    const control = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/snapshot') {
          expect(identity()).toEqual(lockIdentity);
          expect(readFileSync(join(preservedDirectory, 'core.db'))).toEqual(preservedCore);
          expect(readFileSync(join(preservedDirectory, 'config.jsonc'))).toEqual(preservedConfig);
          return Response.json({
            profileExists: existsSync(profile.profilePath),
            coreExists: existsSync(profile.databasePath),
            lockIdentity: identity(),
          });
        }
        if (path === '/kill' && request.method === 'POST') {
          expect(holder?.exitCode).toBeNull();
          holder!.kill('SIGKILL');
          expect(await holder!.exited).not.toBe(0);
          expect(await holderError).toBe('');
          console.log(await holderOutput);
          const status = await maintenance(['status', ...profileArguments]);
          journal = status.restore;
          expect(journal!.journal.phase).toBe('prepared');
          expect(journal!.journal.expectedStoreId).toBe(originalStoreId);
          expect(existsSync(profile.profilePath)).toBe(false);
          return Response.json({ ...journal, lockIdentity: identity() });
        }
        if (path === '/prepare-complete' && request.method === 'POST') {
          expect(rollbackDone).toBe(true);
          expect(providerCalls).toBe(0);
          expect(identity()).toEqual(lockIdentity);
          expect(readFileSync(profile.databasePath)).toEqual(preservedCore);
          expect(readFileSync(join(profile.profilePath, 'config.jsonc'))).toEqual(preservedConfig);
          const use = acquireProfileAccess(
            { dataRoot: profile.dataRoot, profile: profile.profile },
            'exclusive',
          );
          use.lock.release();
          for (const lease of leases.splice(0).reverse()) lease.release();
          for (const path of nativeRoots) {
            const lease = acquireArtifactAccess({ root: path, mode: 'exclusive' });
            lease.release();
          }
          for (const path of nativeRoots)
            leases.push(acquireArtifactAccess({ root: path, mode: 'shared' }));
          await prepareNextRestore!();
          return Response.json({ prepared: true, lockIdentity: identity() });
        }
        if (path === '/reconcile' && request.method === 'POST') {
          const input = await request.json();
          if (!rollbackDone) {
            expect(input).toEqual({
              restoreId: journal!.journal.restoreId,
              digest: journal!.digest,
              decision: 'rollback',
            });
            const candidateDirectory = join(profile.dataRoot, journal!.journal.stagingName);
            rollbackCandidateDirectory = candidateDirectory;
            rollbackCandidateCore = readFileSync(join(candidateDirectory, 'core.db'));
            rollbackCandidateConfig = readFileSync(join(candidateDirectory, 'config.jsonc'));
            const result = await maintenance([
              'reconcile',
              ...profileArguments,
              '--restore-id',
              input.restoreId,
              '--journal-digest',
              input.digest,
              '--decision',
              input.decision,
              '--confirm-data-loss',
            ]);
            expect(result.status).toBe('rolled_back');
            expect(result.restoreId).toBe(input.restoreId);
            expect(result.storeId).toBe(originalStoreId);
            expect(result.preservedDirectory).toBe(candidateDirectory);
            expect(result.preservedDirectoryRole).toBe('restore_candidate');
            expect((await maintenance(['status', ...profileArguments])).restore).toBeNull();
            expect(identity()).toEqual(lockIdentity);
            expect(readFileSync(profile.databasePath)).toEqual(preservedCore);
            expect(readFileSync(join(profile.profilePath, 'config.jsonc'))).toEqual(
              preservedConfig,
            );
            expect(readFileSync(join(candidateDirectory, 'core.db'))).toEqual(
              rollbackCandidateCore,
            );
            expect(readFileSync(join(candidateDirectory, 'config.jsonc'))).toEqual(
              rollbackCandidateConfig,
            );
            const current = await openSqliteStore({
              dataRoot: profile.dataRoot,
              profile: profile.profile,
              mode: 'readonly',
            });
            try {
              expect((await current.getMetadata()).storeId).toBe(originalStoreId);
              expect((await current.getSession('s'))!.title).toBe('Later current session');
              expect(await current.getCommand('rename-after-backup')).not.toBeNull();
            } finally {
              await current.close();
            }
            rollbackDone = true;
            return Response.json({ storeId: result.storeId, lockIdentity: identity() });
          }
          expect(input).toEqual({
            restoreId: journal!.journal.restoreId,
            digest: journal!.digest,
            decision: 'complete',
          });
          const result = await maintenance([
            'reconcile',
            ...profileArguments,
            '--restore-id',
            input.restoreId,
            '--journal-digest',
            input.digest,
            '--decision',
            input.decision,
            '--confirm-data-loss',
          ]);
          expect(result.status).toBe('restored');
          expect(result.storeId).toBe(journal!.journal.newStoreId);
          expect(result.storeId).not.toBe(originalStoreId);
          expect((await maintenance(['status', ...profileArguments])).restore).toBeNull();
          expect(identity()).toEqual(lockIdentity);
          return Response.json({ storeId: result.storeId, lockIdentity: identity() });
        }
        providerCalls++;
        return new Response('unexpected_provider_request', { status: 500 });
      },
    });
    try {
      const electronDist = installedElectronDist(repositoryRoot),
        terminal = await buildTerminalBundle({
          destination: join(root, 'terminal-build'),
          electronDist,
        }),
        built = await buildNativeCandidate({
          terminalRoot: terminal.root,
          electronDist,
          outdir: join(root, 'source'),
        });
      renameSync(built.root, join(root, 'relocated'));
      rmSync(terminal.root, { recursive: true, force: true });
      const installation = installNativeBundle({ bundleRoot: join(root, 'relocated'), prefix }),
        candidate = verifyNativeRuntimeBundle(installation.releaseRoot);
      nativeRoots.push(candidate.root, candidate.terminal.root);
      expect(candidate.digest).toBe(built.digest);
      expect(existsSync(built.root)).toBe(false);
      expect(existsSync(terminal.root)).toBe(false);
      leases.push(
        acquireArtifactAccess({ root: candidate.root, mode: 'shared' }),
        acquireArtifactAccess({ root: candidate.terminal.root, mode: 'shared' }),
      );
      installedCLI = join(prefix, 'bin/kite');
      const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      try {
        originalStoreId = (await store.getMetadata()).storeId;
        await store.createWorkspace({
          expectedStoreId: originalStoreId,
          id: 'w',
          name: 'Original restore workspace',
          rootUri: pathToFileURL(workspace).href,
        });
        await store.createSession({
          expectedStoreId: originalStoreId,
          subjectId: 'local-user',
          commandId: 'create-original',
          sessionId: 's',
          workspaceId: 'w',
          title: 'Original backup session',
        });
      } finally {
        await store.close();
      }
      const config = JSON.stringify({
        providers: {
          fixed: {
            type: 'openai-compatible',
            baseURL: control.url.href,
            models: { fixed: {} },
          },
        },
        agent: { tools: { mode: 'selected', include: [] } },
      });
      writeFileSync(join(profile.profilePath, 'config.jsonc'), config, { mode: 0o600 });
      const backup: ProfileBackup = (
        await maintenance(['backup', ...profileArguments, '--destination', join(root, 'backups')])
      ).backup;
      const current = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
      });
      try {
        await current.renameSession({
          expectedStoreId: originalStoreId,
          subjectId: 'local-user',
          commandId: 'rename-after-backup',
          sessionId: 's',
          ifRevision: (await current.getSession('s'))!.controlRevision,
          title: 'Later current session',
        });
      } finally {
        await current.close();
      }
      writeFileSync(join(profile.profilePath, 'config.jsonc'), `${config}\n`, { mode: 0o600 });
      preservedCore = readFileSync(profile.databasePath);
      preservedConfig = readFileSync(join(profile.profilePath, 'config.jsonc'));
      lockIdentity = identity();

      // Only the fault publisher uses the existing internal source observation seam.
      // Actual Main/Service and installed backup/status/reconcile bytes are never patched.
      const holderDirectory = join(root, 'holder');
      privateDirectory(holderDirectory);
      const holderEntry = join(holderDirectory, 'restore-holder.ts');
      const agent = join(candidate.terminal.root, 'node_modules/@kite-ai/agent');
      symlinkSync(join(agent, 'storage'), join(root, 'storage'));
      symlinkSync(join(candidate.terminal.root, 'node_modules'), join(root, 'node_modules'));
      symlinkSync(join(agent, 'node_modules'), join(holderDirectory, 'node_modules'));
      writeFileSync(
        holderEntry,
        `import { runProfileRestore } from ${JSON.stringify(join(repositoryRoot, 'packages/agent/src/maintenance/restore.ts'))};\n` +
          `import { initializeSqliteEngine } from ${JSON.stringify(join(repositoryRoot, 'packages/agent/src/sqlite-engine.ts'))};\n` +
          `initializeSqliteEngine(${JSON.stringify({ root: join(agent, 'storage/node-engine'), manifestSha256: candidate.terminal.manifest.sqlite.manifestSha256 })});\n` +
          `await runProfileRestore(${JSON.stringify({ profile: { dataRoot: profile.dataRoot, profile: profile.profile }, expectedStoreId: originalStoreId, backup, intent: 'replace_with_selected_backup' })}, async point => { if (point === ${JSON.stringify(restorePhase)}) { console.log(point); await new Promise(() => setInterval(() => {}, 1000)); } });\n`,
      );
      const holderBuild = await Bun.build({
        entrypoints: [holderEntry],
        target: 'node',
        external: ['koffi', 'bun:ffi', 'bun:sqlite'],
        outdir: holderDirectory,
        naming: '[name].mjs',
      });
      if (!holderBuild.success) throw new AggregateError(holderBuild.logs, 'restore_holder_build');
      const executable = join(candidate.root, candidate.manifest.entries.electron);
      prepareNextRestore = async () => {
        const child = Bun.spawn(
          [executable, '--no-global-search-paths', join(holderDirectory, 'restore-holder.mjs')],
          {
            cwd: home,
            env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', ELECTRON_RUN_AS_NODE: '1' },
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          },
        );
        holder = child;
        const stderr = new Response(child.stderr).text();
        holderError = stderr;
        const { promise: moved, resolve: signalMoved } = Promise.withResolvers<void>();
        holderOutput = (async () => {
          const decoder = new TextDecoder();
          let output = '';
          for await (const chunk of child.stdout) {
            output += decoder.decode(chunk, { stream: true });
            if (output.split('\n').includes(restorePhase)) signalMoved();
          }
          return output + decoder.decode();
        })();
        const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
        try {
          await Promise.race([
            moved,
            holderOutput.then(async (output) => {
              throw Error('restore_holder_exited_before_move', {
                cause: { output, stderr: await stderr, exit: await child.exited },
              });
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        const status = await maintenance(['status', ...profileArguments]);
        journal = status.restore;
        preservedDirectory = join(profile.dataRoot, journal!.journal.preservedName);
        expect(existsSync(profile.profilePath)).toBe(false);
      };
      await prepareNextRestore();
      const other = await openSqliteStore({ dataRoot: profile.dataRoot, profile: 'other' });
      await other.close();
      const driverBuild = await Bun.build({
        entrypoints: [
          join(repositoryRoot, 'tests/fixtures/unified-agent/native-restore-electron.ts'),
        ],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: '[name].mjs',
      });
      expect(driverBuild.success).toBe(true);
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'native-restore-electron.mjs'),
          join(prefix, 'bin/kite-desktop'),
          home,
          control.url.href,
          originalStoreId,
          join(repositoryRoot, 'apps/desktop/package.json'),
          join(candidate.root, candidate.manifest.entries.electron),
          join(candidate.terminal.root, candidate.terminal.manifest.entries.service),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const out = new Response(driver.stdout).text(),
        err = new Response(driver.stderr).text(),
        deadline = setTimeout(() => driver!.kill('SIGTERM'), 45000);
      try {
        const exit = await driver.exited;
        console.log(await out);
        console.error(await err);
        expect(exit).toBe(0);
      } finally {
        clearTimeout(deadline);
      }
      expect(rollbackDone).toBe(true);
      expect(providerCalls).toBe(0);
      expect(identity()).toEqual(lockIdentity);
      expect(readFileSync(join(preservedDirectory, 'core.db'))).toEqual(preservedCore);
      expect(readFileSync(join(profile.profilePath, 'config.jsonc'), 'utf8')).toBe(config);
      await withStoppedNativeStore(profile, async (copy) => {
        const cold = await openSqliteStore({
          dataRoot: copy.dataRoot,
          profile: copy.profile,
          mode: 'readonly',
        });
        try {
          expect((await cold.getMetadata()).storeId).toBe(journal!.journal.newStoreId);
          expect((await cold.getSession('s'))!.title).toBe('Original backup session');
          expect(await cold.getCommand('rename-after-backup')).toBeNull();
        } finally {
          await cold.close();
        }
      });
      const use = acquireProfileAccess(
        { dataRoot: profile.dataRoot, profile: profile.profile },
        'exclusive',
      );
      use.lock.release();
      for (const lease of leases.splice(0).reverse()) lease.release();
      for (const path of [candidate.root, candidate.terminal.root]) {
        const lease = acquireArtifactAccess({ root: path, mode: 'exclusive' });
        lease.release();
      }
      if (!rollbackCandidateCore || !rollbackCandidateConfig)
        throw Error('rollback_candidate_not_observed');
      expect(readFileSync(join(rollbackCandidateDirectory, 'core.db'))).toEqual(
        rollbackCandidateCore,
      );
      expect(readFileSync(join(rollbackCandidateDirectory, 'config.jsonc'))).toEqual(
        rollbackCandidateConfig,
      );
      const coreBytes = readFileSync(profile.databasePath);
      uninstallNativeBundle(prefix);
      expect(readFileSync(profile.databasePath)).toEqual(coreBytes);
      expect(identity()).toEqual(lockIdentity);
      completed = true;
    } finally {
      if (driver?.exitCode === null) {
        driver.kill('SIGTERM');
        await driver.exited;
      }
      if (holder?.exitCode === null) {
        holder.kill('SIGKILL');
        await holder.exited;
      }
      const [, holderDiagnostic] = await Promise.all([holderOutput, holderError]);
      if (holderDiagnostic) console.error(holderDiagnostic);
      for (const lease of leases.reverse()) lease.release();
      control.stop(true);
      if (completed) rmSync(root, { recursive: true, force: true });
      else console.log(JSON.stringify({ retainedNativeRestoreFixture: root }));
    }
  },
  180000,
);
