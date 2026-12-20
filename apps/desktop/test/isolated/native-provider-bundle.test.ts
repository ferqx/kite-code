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
import { createCompatibleModelBinding, createSdkModelAdapter } from '@kite-ai/ai/sdk';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { sessionTitleInstructions } from '../../../../packages/agent/src/business/session-title/title';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { encodeFrames, responseFrames } from '../../../service/test/fixtures/responses-wire';
import { userConfigurationPath } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';
import type { ProviderReport } from '../native-provider-electron.fixture';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';
import { linkOwnedDefaultKeychain } from '../owned-default-keychain';

type ProviderWireRequest = {
  model: string;
  input: { role?: string; content?: unknown }[];
  tools?: unknown[];
  reasoning?: { effort?: string };
};
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('expected fixture object');
  return value as Record<string, unknown>;
}

function userTexts(body: ProviderWireRequest) {
  return body.input
    .filter((message) => message.role === 'user')
    .map(({ content }) => {
      if (!Array.isArray(content) || content.length !== 1) return undefined;
      const part = object(content[0]);
      return part.type === 'input_text' ? part.text : undefined;
    });
}

function providerEndpoint() {
  const bodies: { alias: string; body: ProviderWireRequest }[] = [];
  const discovery: string[] = [];
  let titleCalls = 0;
  let releaseHeld: (() => void) | undefined;
  const server = Bun.serve({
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
      expect(url.pathname).toBe(`/${alias}/v1/responses`);
      expect(request.headers.get('authorization')).toBe(
        alias === 'openai' || alias === 'deepseek' ? `Bearer owned-fixture-${alias}-nonpaid` : null,
      );
      const body = (await request.json()) as ProviderWireRequest;
      const title = body.input.some(
        (message) =>
          (message.role === 'system' || message.role === 'developer') &&
          message.content === sessionTitleInstructions,
      );
      const users = userTexts(body);
      if (title) {
        titleCalls++;
        expect(titleCalls).toBe(1);
        expect(body.tools ?? []).toEqual([]);
        expect(users).toEqual(['NATIVE_openai_newsession']);
      } else {
        bodies.push({ alias, body });
        if (
          users.includes('New task: NATIVE_compatible_held') &&
          !users.includes('Follow up: NATIVE_plain_steer')
        )
          await new Promise<void>((resolve) => {
            releaseHeld = resolve;
          });
      }
      const frames = responseFrames(
        {
          id: title ? 'resp_title' : `resp_provider_${bodies.length}`,
          model: body.model,
          text: [title ? 'Providers' : `Controlled ${alias} result`],
        },
        body,
      );
      return new Response(encodeFrames(frames), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  return {
    server,
    bodies,
    discovery,
    get titleCalls() {
      return titleCalls;
    },
  };
}

test('the native provider fixture accepts real Responses requests from all four manual families', async () => {
  const endpoint = providerEndpoint();
  try {
    for (const [alias, modelId, reasoningEffort] of [
      ['openai', 'model-openai', 'high'],
      ['ollama', 'model-ollama', 'medium'],
      ['deepseek', 'model-deepseek', 'medium'],
      ['compatible', 'model-a', 'low'],
    ] as const) {
      const binding = createCompatibleModelBinding({
        name: alias,
        protocol: 'responses',
        modelId,
        baseURL: `${endpoint.server.url.origin}/${alias}/v1`,
        ...(alias === 'openai' || alias === 'deepseek'
          ? { apiKey: `owned-fixture-${alias}-nonpaid` }
          : {}),
      });
      const adapter = createSdkModelAdapter({
        models: new Map([[modelId, binding]]),
        presets: new Map([[modelId, { reasoningEffort }]]),
      });
      const content = `New task: NATIVE_${alias}_effort`;
      let text = '';
      for await (const part of adapter.stream(
        {
          modelId,
          requestId: `request-${alias}`,
          messages: [{ role: 'user', content }],
          tools: [],
        },
        { signal: new AbortController().signal },
      )) {
        if (part.type === 'text_delta') text += part.text;
      }
      expect(text).toBe(`Controlled ${alias} result`);
      const captured = endpoint.bodies.at(-1)!;
      expect(captured.alias).toBe(alias);
      expect(captured.body).toMatchObject({
        model: modelId,
        reasoning: { effort: reasoningEffort },
      });
      expect(userTexts(captured.body)).toEqual([content]);
    }
    expect(endpoint.bodies).toHaveLength(4);
  } finally {
    endpoint.server.stop(true);
  }
});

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
    const endpoint = providerEndpoint();
    const { server, bodies, discovery } = endpoint;
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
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
      writeFileSync(userConfigurationPath(home), JSON.stringify({ models: [] }));
      await buildNativeDriver(root, 'native-provider-electron.fixture.ts');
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
      expect(bodies.slice(0, 4).map((x) => x.body.reasoning?.effort)).toEqual([
        'high',
        'medium',
        'medium',
        'low',
      ]);
      expect(bodies.slice(4).map((x) => x.alias)).toEqual([
        'compatible',
        'openai',
        'openai',
        'openai',
      ]);
      expect(bodies.slice(4).map((x) => x.body.reasoning?.effort)).toEqual([
        'low',
        'high',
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
          expect(endpoint.titleCalls).toBe(1);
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
          expect(report.steers).toHaveLength(1);
          const held = report.runs.find((run) => run.marker === 'NATIVE_compatible_held')!;
          const steer = await cold.getCommand(report.steers[0]!.request.commandId);
          const guidedModelId = report.models.find((model) => model.provider === 'openai')!.id;
          expect(steer).toMatchObject({
            status: 'applied',
            sessionId: held.sessionId,
            originStoreId: storeId,
            request: {
              kind: 'input.steer',
              content: 'Follow up: NATIVE_plain_steer',
              targetRunId: held.id,
              modelId: guidedModelId,
              reasoningEffort: 'high',
            },
          });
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
            const guided = run.id === held.id;
            expect(executions).toHaveLength(guided ? 2 : 1);
            expect(object(original!.configuration).modelId).toBe(
              guided ? guidedModelId : run.modelId,
            );
            for (const [index, execution] of executions.entries()) {
              // The first dispatch retains its binding when guidance changes the continuing Run.
              const input = object(index === 0 ? command!.request : steer!.request);
              const modelId = index === 0 ? run.modelId : guidedModelId;
              const settled = await cold.getRunAtSettledExecution(run.id, execution.id);
              const config = object(settled.configuration);
              const configuration = object(object(config.snapshot).configuration);
              expect(config.modelId).toBe(modelId);
              expect(configuration.modelId).toBe(modelId);
              const sealed = await cold.getModelInputSnapshot({
                expectedStoreId: storeId!,
                sessionId: run.sessionId,
                executionId: execution.id,
                subjectId: 'local-user',
              });
              const request = object(await expand(sealed.input)),
                metadata = object(await expand(sealed.metadata)),
                wire = bodies[wireCursor++]!;
              expect(input.reasoningEffort).toBe(wire.body.reasoning?.effort);
              expect(sealed.identity.modelId).toBe(modelId);
              expect(request.modelId).toBe(modelId);
              expect(JSON.stringify(request)).toContain(JSON.stringify(run.content));
              if (index > 0) expect(JSON.stringify(request)).toContain('NATIVE_plain_steer');
              expect(object(object(metadata.adapter).provider).family).toBe(
                wire.alias === 'compatible' ? 'openai-compatible' : wire.alias,
              );
              expect(object(object(metadata.adapter).provider).modelId).toBe(wire.body.model);
              expect(object(object(metadata.adapter).settings).reasoningEffort).toBe(
                wire.body.reasoning?.effort,
              );
              if (!Array.isArray(configuration.models)) throw Error('expected fixture models');
              const selected = configuration.models.map(object).find((m) => m.id === modelId)!;
              expect(selected.provider).toBe(wire.alias);
              expect(selected.protocol).toBe('responses');
              expect(selected.model).toBe(wire.body.model);
              expect(selected.options ? object(selected.options).reasoningEffort : undefined).toBe(
                wire.body.reasoning?.effort,
              );
              expect(selected.baseURL).toBe(
                `${server.url.href.replace(/\/$/, '')}/${wire.alias}/v1`,
              );
              expect(JSON.stringify({ sealed, request, metadata })).not.toContain('owned-fixture-');
              console.log(
                'provider_cold_model_input',
                JSON.stringify({ runId: run.id, identity: sealed.identity, metadata }),
              );
            }
          }
          expect(wireCursor).toBe(bodies.length);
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
      server.stop(true);
      for (const lease of leases) lease.release();
      if (completed) rmSync(root, { recursive: true, force: true });
      else console.error('provider_failed_candidate_retained', root);
    }
  },
  180000,
);
