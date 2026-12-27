import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import type { ToolDefinition } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createDefaultProcessConfiguration } from '@kite-ai/service/configuration';
import { presentedFileRead } from '../../../../packages/agent/test/fixtures/presented-file-read';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

for (const mode of [
  'declared-32k',
  'declared-128k',
  'declared-256k',
  'declared-1m',
  'default-256k',
  'explicit-threshold',
] as const)
  test(`user provider window and compression threshold survive default SDK assembly: ${mode}`, async () => {
    const contextWindow =
      mode === 'default-256k'
        ? undefined
        : mode === 'declared-32k'
          ? 32768
          : mode === 'declared-128k'
            ? 131072
            : mode === 'declared-256k'
              ? 262144
              : 1048576;
    const expectedWindow = contextWindow;
    const shouldCompress = mode === 'explicit-threshold';
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-user-window-compression-')));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const evidence = 'Original user-window tool evidence, retained without compression.\n'.repeat(
      mode === 'declared-32k' ? 1000 : 5000,
    );
    writeFileSync(join(workspace, 'evidence.txt'), evidence);
    writeFileSync(join(workspace, 'active-evidence.txt'), 'LATEST_UNCONSUMED_EVIDENCE\n');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const capturedDefinitions: ToolDefinition[] = [];
    let summaries = 0;
    let decisions = 0;
    const requests: { messages: { role: string; content: unknown }[]; tools?: unknown[] }[] = [];
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as (typeof requests)[number];
        requests.push(body);
        const summary = body.messages.some(
          (message) =>
            typeof message.content === 'string' &&
            message.content.startsWith('Summarize the preceding recorded conversation'),
        );
        if (summary) summaries++;
        else decisions++;
        const reading = !summary && (decisions === 1 || (shouldCompress && decisions === 2));
        const delta = summary
          ? { content: 'Original evidence summarized.' }
          : reading
            ? {
                tool_calls: [
                  {
                    index: 0,
                    id: `read-evidence-${decisions}`,
                    type: 'function',
                    function: {
                      name: 'read_file',
                      arguments: JSON.stringify({
                        path: decisions === 1 ? 'evidence.txt' : 'active-evidence.txt',
                        limit: 5000,
                      }),
                    },
                  },
                ],
              }
            : { content: 'Understood the current project from the original evidence.' };
        const reason = reading ? 'tool_calls' : 'stop';
        const frame = (value: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'owned', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4-flash', choices: [{ index: 0, delta: value, finish_reason: finishReason }] })}\n\n`;
        return new Response(`${frame(delta, null)}${frame({}, reason)}data: [DONE]\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    const configurationPath = join(profile.profilePath, 'config.jsonc');
    writeFileSync(
      configurationPath,
      JSON.stringify({
        providers: {
          ds: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,

            models: {
              'deepseek-v4-flash': contextWindow ? { contextWindowTokens: contextWindow } : {},
            },
          },
        },
        agent: {
          model: 'ds:deepseek-v4-flash',
          ...(shouldCompress ? { compression: { thresholdTokens: 32768 } } : {}),
        },
      }),
    );
    const host = createDefaultProcessConfiguration({
      profile,
      hostConfiguration: {
        configuration: { tools: [{ id: 'files.read', definitionVersion: '5' }] },
      },
      userConfigurationPath: configurationPath,
      credentialBackend: createTemporaryCredentialBackend(),
    });
    const runtime = createRuntime({
      ...host,
      async resolveRunConfiguration(...args) {
        const resolved = await host.resolveRunConfiguration!(...args);
        capturedDefinitions.splice(
          0,
          capturedDefinitions.length,
          ...[...(host.extensions ?? []), ...(resolved.extensions ?? [])].flatMap(
            (extension) => extension.tools ?? [],
          ),
        );
        return resolved;
      },
      store,
      permissions: host.permissions!,
      artifacts: createArtifactStore({ profile, store }),
    });
    host.permissionManagement!(runtime);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'w',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...scope,
        workspaceId: 'w',
        commandId: 'create',
        title: 'user model window',
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        ...scope,
        workspaceId: 'w',
        mode: 'full',
        trusted: true,
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'work',
        request: {
          kind: 'run.start',
          modelId: routeId('ds', 'deepseek-v4-flash'),
          content: 'Understand the current project from evidence.txt.',
        },
      });
      await runtime.waitForCommand('work', { timeoutMs: 15000 });
      const view = await store.getView('s');
      expect(view.runs).toHaveLength(1);
      expect(view.runs[0]).toMatchObject({ status: 'completed', isActive: false, reason: null });
      expect(summaries).toBe(shouldCompress ? 1 : 0);
      expect(decisions).toBe(shouldCompress ? 3 : 2);
      expect(requests).toHaveLength(shouldCompress ? 4 : 2);
      const evidenceRequest = requests.find((request) =>
        request.messages.some(
          (message) =>
            message.role === 'tool' &&
            typeof message.content === 'string' &&
            presentedFileRead(message.content)?.content === evidence,
        ),
      );
      expect(evidenceRequest).toBeDefined();
      const configuration = view.runs[0]!.configuration as {
        snapshot: {
          configuration: {
            models: { model: string; modelCapabilities?: { contextWindowTokens?: number } }[];
          };
        };
      };
      expect(
        configuration.snapshot.configuration.models.find(
          (model) => model.model === 'deepseek-v4-flash',
        )?.modelCapabilities?.contextWindowTokens,
      ).toBe(expectedWindow);
      const models = view.executions.filter((execution) => execution.kind === 'model');
      expect(models).toHaveLength(shouldCompress ? 4 : 2);
      const retainedPresentations = [
        {
          id: 'fixture.retained-presentations',
          version: '1',
          apiMajor: 1 as const,
          tools: capturedDefinitions.map((tool) => ({
            ...tool,
            async execute() {
              throw Error('Historical definitions cannot dispatch');
            },
          })),
        },
      ];
      const compression = (await store.getSelectedContext({ expectedStoreId, sessionId: 's' }))
        .compression;
      if (shouldCompress) {
        expect(compression).toMatchObject({ trigger: 'automatic', runId: view.runs[0]!.id });
        expect(
          requests
            .at(-1)!
            .messages.some(
              ({ role, content }) =>
                role === 'tool' && String(content).includes('LATEST_UNCONSUMED_EVIDENCE'),
            ),
        ).toBe(true);
      } else expect(compression).toBeUndefined();
      expect(view.executions.filter((execution) => execution.kind === 'tool')).toHaveLength(
        shouldCompress ? 2 : 1,
      );
      expect(
        (await store.getView('s')).executions.every(
          (execution) => execution.status === 'succeeded',
        ),
      ).toBe(true);
      const executionIds = view.executions.map((execution) => execution.id);
      await Bun.sleep(100);
      expect((await store.getView('s')).executions.map((execution) => execution.id)).toEqual(
        executionIds,
      );
      expect(requests).toHaveLength(shouldCompress ? 4 : 2);
      await runtime.close();
      const retainedStore = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        mode: 'readonly',
      });
      const retainedReader = createRuntime({
        store: retainedStore,
        extensions: retainedPresentations,
        artifacts: createArtifactStore({ profile, store: retainedStore }),
        permissions: {
          async authorize() {
            throw Error('Forecast cannot dispatch');
          },
        },
      });
      const estimate = await retainedReader
        .readContextEstimate({ ...scope, executionId: models.at(-1)!.id })
        .finally(() => retainedReader.close());
      expect(estimate.contextWindowTokens).toBe(expectedWindow ?? 262144);
      expect(estimate.usableInputTokens).toBeDefined();
      if (!shouldCompress) {
        expect(estimate.totalInputTokens).toBeGreaterThan(mode === 'declared-32k' ? 1000 : 32768);
        expect(estimate.totalInputTokens).toBeLessThan((expectedWindow ?? 262144) * 0.8);
      }
      // Cold historical estimates use the original Run, even after the user's file changes.
      writeFileSync(
        configurationPath,
        JSON.stringify({ agent: { compression: { thresholdTokens: 1 } } }),
      );
      // A cold host can reuse the recorded presentation carried by the sealed request.
      const unavailableStore = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        mode: 'readonly',
      });
      const unavailable = createRuntime({
        store: unavailableStore,
        artifacts: createArtifactStore({ profile, store: unavailableStore }),
        permissions: {
          async authorize() {
            throw Error('No forecast dispatch');
          },
        },
      });
      const originalInput = { ...scope, executionId: models.at(-1)!.id };
      try {
        const sealedEstimate = await unavailable.readContextEstimate(originalInput);
        expect(sealedEstimate.contextWindowTokens).toBe(estimate.contextWindowTokens);
        expect(sealedEstimate.totalInputTokens).toBe(estimate.totalInputTokens);
        expect((await unavailable.readModelInput(originalInput)).request.modelId).toBe(
          (view.runs[0]!.configuration as { modelId: string }).modelId,
        );
      } finally {
        await unavailable.close();
      }
      // Supplying the captured definitions qualifies an independent readonly reader.
      const coldStore = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        mode: 'readonly',
      });
      const cold = createRuntime({
        store: coldStore,
        extensions: retainedPresentations,
        artifacts: createArtifactStore({ profile, store: coldStore }),
        permissions: {
          async authorize() {
            throw Error('Historical estimate must not authorize or dispatch');
          },
        },
      });
      try {
        const coldEstimate = await cold.readContextEstimate({
          ...scope,
          executionId: models.at(-1)!.id,
        });
        expect(coldEstimate.contextWindowTokens).toBe(expectedWindow ?? 262144);
        expect(coldEstimate.totalInputTokens).toBe(estimate.totalInputTokens);
        expect((await coldStore.getView('s')).executions.map((execution) => execution.id)).toEqual(
          executionIds,
        );
        expect(requests).toHaveLength(shouldCompress ? 4 : 2);
      } finally {
        await cold.close();
      }
    } finally {
      await runtime.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
