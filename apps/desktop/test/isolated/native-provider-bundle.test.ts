import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelBodyReference } from '@kite-ai/agent';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { Json } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { sessionTitleInstructions } from '../../../../packages/agent/src/business/session-title/title';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { userConfigurationPath } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import type { ProviderReport } from '../native-provider-electron.fixture';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';
import { linkOwnedDefaultKeychain } from '../owned-default-keychain';

type ProviderWireRequest = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: unknown[];
  reasoning_effort?: string;
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('expected fixture object');
  return value as Record<string, unknown>;
}

const hasOriginalTask = (body: ProviderWireRequest, content: string) =>
  body.messages.some((message) => message.role === 'user' && message.content === content);
test.skipIf(process.platform !== 'darwin')(
  'relocated default Native Provider forms, four physical protocol families, transient effort and cold original save lookup',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-provider-bundle-')),
      home = join(root, 'home'),
      moved = join(root, 'relocated');
    privateDirectory(home);
    linkOwnedDefaultKeychain(home);
    mkdirSync(join(home, 'workspace'));
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    const bodies: { alias: string; body: ProviderWireRequest }[] = [],
      discovery: string[] = [];
    let titleCalls = 0;
    let releaseHeld: (() => void) | undefined;
    let server: ReturnType<typeof Bun.serve> | undefined,
      driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    const leases: ReturnType<typeof acquireArtifactAccess>[] = [];
    let completed = false;
    try {
      const { buildTerminalBundle, installedElectronDist } = await import(
        resolve(import.meta.dir, '../../../../scripts/release/terminal-bundle.ts')
      );
      const electronDist = installedElectronDist(resolve(import.meta.dir, '../../../..'));
      const terminal = await buildTerminalBundle({
        electronDist,
        destination: join(root, 'terminal-build'),
      });
      const built = await buildNativeCandidate({
        testDiagnostics: true,
        terminalRoot: terminal.root,
        electronDist,
        outdir: join(root, 'source'),
      });
      renameSync(join(root, 'source'), moved);
      rmSync(terminal.root, { recursive: true, force: true });
      const candidate = verifyNativeRuntimeBundle(moved);
      expect(candidate.digest).toBe(built.digest);
      leases.push(
        acquireArtifactAccess({ root: moved, mode: 'shared' }),
        acquireArtifactAccess({ root: candidate.terminal.root, mode: 'shared' }),
      );
      const seed = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      let storeId: string;
      try {
        storeId = (await seed.getMetadata()).storeId;
        await seed.createWorkspace({
          expectedStoreId: storeId,
          id: 'w',
          name: 'Providers',
          rootUri: pathToFileURL(join(home, 'workspace')).href,
        });
        for (const id of ['a', 'b'])
          await seed.createSession({
            expectedStoreId: storeId,
            subjectId: 'local-user',
            commandId: `create-${id}`,
            sessionId: id,
            workspaceId: 'w',
            title: `Provider ${id.toUpperCase()}`,
          });
      } finally {
        await seed.close();
      }
      server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const url = new URL(request.url);
          if (url.pathname === '/release') {
            releaseHeld?.();
            return new Response('released');
          }
          if (url.pathname === '/count') return new Response(String(bodies.length));
          const alias = url.pathname.split('/')[1]!;
          expect(['openai', 'deepseek', 'compatible', 'ollama']).toContain(alias);
          if (url.pathname.endsWith('/models')) {
            discovery.push(alias);
            return Response.json({ data: [{ id: 'model-ollama' }] });
          }
          expect(url.pathname.endsWith('/chat/completions')).toBe(true);
          if (alias === 'openai' || alias === 'deepseek')
            expect(request.headers.get('authorization')).toBe(
              `Bearer owned-fixture-${alias}-nonpaid`,
            );
          const body = (await request.json()) as ProviderWireRequest;
          if (
            body.messages.some(
              (message) =>
                message.role === 'system' && message.content === sessionTitleInstructions,
            )
          ) {
            titleCalls++;
            expect(titleCalls).toBe(1);
            expect(body.tools ?? []).toEqual([]);
            const users = body.messages.filter((message) => message.role === 'user');
            console.log('provider_title_wire', JSON.stringify(body.messages));
            expect(users).toHaveLength(1);
            expect(users[0]!.content).toBe('NATIVE_openai_newsession');
            const frame = (delta: unknown, finishReason: string | null) =>
              `data: ${JSON.stringify({ id: 'provider-title', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
            return new Response(
              `${frame({ content: 'Providers' }, null)}${frame({}, 'stop')}data: [DONE]\n\n`,
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }
          bodies.push({ alias, body });
          if (
            hasOriginalTask(body, 'New task: NATIVE_compatible_held') &&
            !hasOriginalTask(body, 'Follow up: NATIVE_plain_steer')
          )
            await new Promise<void>((resolve) => {
              releaseHeld = resolve;
            });
          const frame = (delta: { content?: string }, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: `provider-${bodies.length}`, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
          return new Response(
            frame({ content: `Controlled ${alias} result` }, null) +
              frame({}, 'stop') +
              'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
      });
      writeFileSync(userConfigurationPath(home), JSON.stringify({ models: [] }));
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(resolve(import.meta.dir, '../native-provider-electron.fixture.ts'), 'utf8')
          .replace(
            "'./native-settings-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-settings-page.fixture.ts')),
          )
          .replace(
            "'./native-root-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
          )
          .replace(
            "'../../../tests/fixtures/loopback-model-environment'",
            JSON.stringify(
              resolve(import.meta.dir, '../../../../tests/fixtures/loopback-model-environment.ts'),
            ),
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
      expect(
        (
          await Bun.build({
            entrypoints: [fixture],
            target: 'node',
            format: 'esm',
            packages: 'external',
            outdir: root,
            naming: 'driver.js',
          })
        ).success,
      ).toBe(true);
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          moved,
          home,
          server.url.href.replace(/\/$/, ''),
          storeId!,
          userConfigurationPath(home),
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
        timer = setTimeout(() => driver!.kill('SIGKILL'), 110000);
      try {
        const code = await driver.exited,
          stdout = await out,
          stderr = await err;
        console.log(stdout);
        if (code) console.error({ root, stderr, bodies, discovery });
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
      }
      const report: ProviderReport = JSON.parse(
        readFileSync(join(home, 'provider-report.json'), 'utf8'),
      );
      writeFileSync(join(root, 'physical-wire.json'), JSON.stringify(bodies));
      expect(discovery).toEqual(['ollama']);
      expect(bodies.slice(0, 4).map((x) => x.alias)).toEqual([
        'openai',
        'ollama',
        'deepseek',
        'compatible',
      ]);
      expect(bodies.slice(0, 4).map((x) => x.body.reasoning_effort)).toEqual([
        'high',
        'medium',
        'medium',
        'low',
      ]);
      expect(bodies.slice(4).map((x) => x.alias)).toEqual([
        'compatible',
        'compatible',
        'openai',
        'openai',
      ]);
      expect(bodies.slice(4).map((x) => x.body.reasoning_effort)).toEqual([
        'low',
        'low',
        'high',
        'medium',
      ]);
      expect(report.refsRevoked).toBe(2);
      for (const pid of report.pids) expect(() => process.kill(pid, 0)).toThrow();
      await withStoppedNativeStore(profile, async (coldProfile) => {
        const cold = await openSqliteStore({
          dataRoot: coldProfile.dataRoot,
          profile: coldProfile.profile,
          mode: 'readonly',
        });
        const artifacts = createArtifactStore({ profile: coldProfile, store: cold });
        try {
          expect(titleCalls).toBe(1);
          const titleRun = report.runs.find((run) => run.marker === 'NATIVE_openai_newsession')!;
          const titleSession = (await cold.getSession(titleRun.sessionId))!;
          expect(titleSession.title).toBe('Providers');
          const titleExecutions = await cold.listExecutions(titleSession.id);
          const titleIds = ['builtin.session-title/fallback', 'builtin.session-title/generate'];
          const titleJobs = titleExecutions.filter((row) => titleIds.includes(row.definitionId));
          expect(titleJobs.map((row) => row.definitionId).sort()).toEqual(titleIds);
          for (const row of titleJobs)
            expect(row).toMatchObject({
              kind: 'job',
              runId: null,
              childSessionId: null,
              status: 'succeeded',
            });
          const generation = titleJobs.find(
            (row) => row.definitionId === 'builtin.session-title/generate',
          )!;
          const titleModels = titleExecutions.filter(
            (row) => row.kind === 'model' && row.runId === null,
          );
          expect(titleModels).toHaveLength(1);
          expect(titleModels[0]).toMatchObject({
            definitionId: report.models.find((model) => model.provider === 'openai')!.id,
            definitionVersion: '1',
            sessionId: titleSession.id,
            runId: null,
            childSessionId: null,
            parentExecutionId: generation.id,
            status: 'succeeded',
          });
          expect((await cold.getView(titleSession.id)).runs).toHaveLength(1);
          expect(
            (await cold.listSessions()).filter(
              (session) => session.parentSessionId === titleSession.id,
            ),
          ).toEqual([]);
          expect(
            titleExecutions
              .filter((row) => row.kind !== 'model')
              .map((row) => row.definitionId)
              .sort(),
          ).toEqual(titleIds);
          const cursor = (await cold.getMetadata()).lastChangeCursor;
          let wireCursor = 0;
          async function expand(value: Json): Promise<unknown> {
            if (!value || typeof value !== 'object' || Array.isArray(value) || !value.body)
              return value;
            const ref = object(value.body).reference as ModelBodyReference['reference'];
            const bytes = await artifacts.read({
              expectedStoreId: storeId!,
              refId: ref.id,
              sessionId: ref.sessionId,
              subjectId: ref.subjectId,
              scope: ref.scope,
            });
            expect(createHash('sha256').update(bytes).digest('hex')).toBe(ref.hash);
            expect(String(bytes.byteLength)).toBe(ref.size);
            return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
          }
          for (const run of report.runs) {
            const original = await cold.getRun(run.id);
            expect(original?.status).toBe('completed');
            const command = await cold.getCommand(original!.originCommandId);
            expect(command!.originStoreId).toBe(storeId!);
            expect(command!.sessionId).toBe(run.sessionId);
            expect(object(command!.request).content).toBe(run.content);
            const publicCommand = (await cold.getCommand(original!.rootWorkCommandId))!;
            expect(publicCommand).toMatchObject({
              status: 'applied',
              sessionId: run.sessionId,
              originStoreId: storeId!,
            });
            expect(publicCommand.id).toBe(command!.id);
            expect(publicCommand.receipt).toMatchObject({ runId: original!.id });
            expect(object(command!.request).modelId).toBe(run.modelId);
            const executions = (await cold.listExecutions(run.sessionId)).filter(
              (x) => x.runId === run.id && x.kind === 'model',
            );
            expect(executions.length).toBe(run.marker.endsWith('_held') ? 2 : 1);
            const config = object(original!.configuration);
            const configuration = object(object(config.snapshot).configuration);
            expect(config.modelId).toBe(run.modelId);
            expect(configuration.modelId).toBe(run.modelId);
            for (const execution of executions) {
              const sealed = await cold.getModelInputSnapshot({
                expectedStoreId: storeId!,
                sessionId: run.sessionId,
                executionId: execution.id,
                subjectId: 'local-user',
              });
              const request = object(await expand(sealed.input)),
                metadata = object(await expand(sealed.metadata)),
                wire = bodies[wireCursor++]!;
              expect(object(command!.request).reasoningEffort).toBe(wire.body.reasoning_effort);
              expect(sealed.identity.modelId).toBe(run.modelId);
              expect(request.modelId).toBe(run.modelId);
              expect(JSON.stringify(request)).toContain(JSON.stringify(run.content));
              expect(object(object(metadata.adapter).provider).family).toBe(
                wire.alias === 'compatible' ? 'openai-compatible' : wire.alias,
              );
              expect(object(object(metadata.adapter).provider).modelId).toBe(wire.body.model);
              expect(object(object(metadata.adapter).settings).reasoningEffort).toBe(
                wire.body.reasoning_effort,
              );
              if (!Array.isArray(configuration.models)) throw Error('expected fixture models');
              const selected = configuration.models.map(object).find((m) => m.id === run.modelId)!;
              expect(selected.provider).toBe(wire.alias);
              expect(selected.model).toBe(wire.body.model);
              expect(selected.options ? object(selected.options).reasoningEffort : undefined).toBe(
                wire.body.reasoning_effort,
              );
              expect(selected.baseURL).toBe(
                `${server!.url.href.replace(/\/$/, '')}/${wire.alias}/v1`,
              );
              expect(JSON.stringify({ sealed, request, metadata })).not.toContain('owned-fixture-');
              console.log(
                'provider_cold_model_input',
                JSON.stringify({ runId: run.id, identity: sealed.identity, metadata }),
              );
            }
          }
          expect(report.steers).toHaveLength(1);
          const steer = await cold.getCommand(report.steers[0]!.request.commandId);
          expect(steer!.request).toMatchObject({
            kind: 'input.steer',
            content: 'Follow up: NATIVE_plain_steer',
            targetRunId: report.runs.find((r) => r.marker.endsWith('_held'))!.id,
          });
          expect('modelId' in object(steer!.request)).toBe(false);
          expect('reasoningEffort' in object(steer!.request)).toBe(false);
          expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
          expect(bodies).toHaveLength(8);
        } finally {
          await artifacts.close();
          await cold.close();
        }
      });
      for (const lease of leases.splice(0)) lease.release();
      for (const path of [moved, candidate.terminal.root]) {
        const exclusive = acquireArtifactAccess({ root: path, mode: 'exclusive' });
        exclusive.release();
      }
      console.log(
        JSON.stringify({
          root,
          sourceFree: true,
          defaultVault: true,
          nativeDigest: built.digest,
          terminalDigest: candidate.terminal.digest,
          aliases: 4,
          modelCalls: bodies.length,
          discoveries: discovery.length,
          coldLookupGets: 1,
          ownedServicePids: report.pids,
        }),
      );
      completed = true;
    } finally {
      if (driver && !driver.exitCode) driver.kill('SIGKILL');
      server?.stop(true);
      for (const lease of leases) lease.release();
      if (completed) rmSync(root, { recursive: true, force: true });
      else console.error('provider_failed_candidate_retained', root);
    }
  },
  180000,
);
