import { expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import {
  createConfigurationSnapshot,
  createTemporaryCredentialBackend,
  type EffectiveConfiguration,
  type JsonObject,
} from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { historyReview } from '../fixtures/history-review';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const finish = (reason: 'tool_calls' | 'stop'): ModelEvent => ({
  type: 'finish',
  reason,
  usage: { inputTokens: 1, outputTokens: 1 },
});

test(
  'completed ordinary explore child rebinds fresh turns to current settings and scope without resurrecting old tools',
  async () => {
    const root = temporaryDirectory('kite-child-followup-retired-tool-');
    const workspace = join(root, 'work');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    privateDirectory(workspace);
    privateDirectory(profile.profilePath);
    const configPath = join(profile.profilePath, 'config.jsonc');
    const config = {
      agent: { model: 'fixture:owned-model' },
      providers: {
        fixture: {
          type: 'ollama',
          baseURL: 'http://127.0.0.1:1/v1',
          models: { 'owned-model': { enabled: true } },
        },
      },
    };
    writeFileSync(configPath, JSON.stringify(config));
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: configPath,
      ordinaryHostTools: true,
      localCodex: false,
      browser: false,
      credentialBackend: createTemporaryCredentialBackend(),
      authorizationCheck: {
        id: 'owned-review',
        version: '1',
        modelId: 'fixture:owned-model',
        model: {
          async *stream() {
            yield {
              type: 'text_delta',
              text: JSON.stringify({ decision: 'approve_once', reason: 'Owned fixture' }),
            };
            yield finish('stop');
          },
        },
      },
    });
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const identity = { expectedStoreId, subjectId: 'owner', sessionId: 'root' };
    const childRequests: { sessionId: string; tools: string[] }[] = [];
    const attempted = new Set<string>();
    let target = '';
    const parent: ModelAdapter = {
      async *stream(request) {
        const next = ['first', 'second', 'changed', 'changed-scope'].find(
          (id) =>
            !attempted.has(id) &&
            request.messages.some(({ role, content }) => role === 'user' && content === id),
        );
        if (next) {
          attempted.add(next);
          yield {
            type: 'tool_call',
            id: `tool-${next}`,
            name: next === 'first' ? 'spawn_agent' : 'follow_up_agent',
            arguments: JSON.stringify(
              next === 'first'
                ? {
                    task_name: 'Read original',
                    message: 'Read the original task.',
                    agent_type: 'explore',
                  }
                : { target, message: `Read the ${next} task.` },
            ),
          };
          yield finish('tool_calls');
        } else {
          yield { type: 'text_delta', text: 'Parent reported.' };
          yield finish('stop');
        }
      },
    };
    let scopePhase = 0;
    const child: ModelAdapter = {
      async *stream(request) {
        const execution = (await store.getExecution(request.requestId))!;
        childRequests.push({
          sessionId: execution.sessionId,
          tools: request.tools.map(({ id }) => id),
        });
        const revokedTurn = request.messages.some(
          ({ role, content }) => role === 'user' && content === 'Read the changed-scope task.',
        );
        if (revokedTurn && scopePhase++ === 0) {
          // Untrusted model output can still propose an old alias. Do not execute it.
          yield {
            type: 'tool_call',
            id: 'revoked-read',
            name: 'read_file',
            arguments: JSON.stringify({ path: 'private-input.txt' }),
          };
          yield {
            type: 'tool_call',
            id: 'read-only-write',
            name: 'write_file',
            arguments: JSON.stringify({ path: 'should-not-exist.txt', content: 'forbidden' }),
          };
          yield finish('tool_calls');
          return;
        }
        if (revokedTurn && scopePhase === 2) {
          yield {
            type: 'tool_call',
            id: 'allowed-relay',
            name: 'send_agent_message',
            arguments: JSON.stringify({ target: 'parent', message: 'Fresh authorized relay.' }),
          };
          yield finish('tool_calls');
          return;
        }
        yield { type: 'text_delta', text: 'Child reported.' };
        yield finish('stop');
      },
    };
    const diagnostics: string[] = [];
    const approvals = historyReview(true);
    let legacyProbed = false;
    const runtime = createRuntime({
      ...host,
      store,
      permissions: host.permissions!,
      artifacts: createArtifactStore({ profile, store }),
      async resolveRunConfiguration(input) {
        try {
          return {
            ...approvals.delegation(await host.resolveRunConfiguration!(input)),
            model: parent,
          };
        } catch (error) {
          diagnostics.push(error instanceof Error ? error.stack! : String(error));
          throw error;
        }
      },
      async resolveChildRunConfiguration(input) {
        try {
          if (input.followUpSessionId && input.originalConfiguration && !legacyProbed) {
            // Simulate an older, valid structural shape/version of this same child.
            // The fresh preparer must use current authority, not replay that shape.
            // This synthetic preparation is disposed without publishing a Run.
            const originalConfiguration = structuredClone(input.originalConfiguration);
            const outer = originalConfiguration.snapshot as JsonObject;
            const marker = outer.snapshot as JsonObject;
            const service = marker.configuration as JsonObject;
            const effective = service.configuration as EffectiveConfiguration;
            const tools = [...(effective.tools ?? [])];
            const afterImage = tools.findIndex(({ id }) => id === 'files.view_images') + 1;
            expect(afterImage).toBeGreaterThan(0);
            tools.splice(afterImage, 0, { id: 'files.reinspect_images' });
            const legacySnapshot = createConfigurationSnapshot({ ...effective, tools });
            marker.configuration = { ...service, ...legacySnapshot };
            marker.roleVersion = 'legacy-fixture-version';
            const legacy = await host.resolveChildRunConfiguration!({
              ...input,
              originalConfiguration: {
                ...originalConfiguration,
                version: 'legacy-fixture-version',
              },
            });
            try {
              const legacyMarker = legacy.snapshot as JsonObject;
              const recovered = legacyMarker.configuration as JsonObject;
              expect(recovered.digest).not.toBe(legacySnapshot.digest);
              expect(legacyMarker.roleVersion).not.toBe('legacy-fixture-version');
              expect(legacy.toolIds).not.toContain('files.reinspect_images');
              expect(legacy.toolIds).not.toContain('files.write');
              legacyProbed = true;
            } finally {
              await legacy.dispose?.();
            }
          }
          return {
            ...approvals.delegation(await host.resolveChildRunConfiguration!(input)),
            model: child,
          };
        } catch (error) {
          if (error instanceof AgentError) diagnostics.push(error.message);
          throw error;
        }
      },
    });
    const directory = () => store.listStableAgents({ ...identity, extensionId: 'builtin.task' });
    const begin = (id: string, model = 'owned-model') =>
      runtime.submitCommand({
        ...identity,
        commandId: id,
        request: { kind: 'run.start', modelId: routeId('fixture', model), content: id },
      });
    const until = async <T>(read: () => Promise<T | undefined>) => {
      const deadline = Date.now() + 7000;
      for (;;) {
        const result = await read();
        if (result !== undefined) return result;
        if (Date.now() > deadline)
          throw Error(`child-followup-deadline: ${diagnostics.join('; ')}`);
        await Bun.sleep(10);
      }
    };
    const completeParent = async (id: string) => {
      const accepted = await runtime.waitForCommand(id, { timeoutMs: 7000 });
      expect({ status: accepted.status, receipt: accepted.receipt, diagnostics }).toMatchObject({
        status: 'applied',
      });
      expect((await store.getRun((accepted.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
    };
    try {
      host.permissionManagement!(runtime);
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'Owned fixture',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...identity,
        commandId: 'create',
        workspaceId: 'w',
        title: 'Explore continuation',
      });
      await initializeLivePermissionFixture({
        ...identity,
        runtime,
        profile,
        workspaceId: 'w',
        mode: 'auto',
        trusted: true,
      });
      await begin('first');
      await completeParent('first');
      const original = await until(async () =>
        (await directory()).items.find(({ state }) => state === 'idle'),
      );
      await runtime.waitForCommand(`child-start-${original.ref.executionId}`, { timeoutMs: 7000 });
      const childId = original.agentId;
      target = `a${original.seq}`;
      const first = (await store.getView(childId)).runs[0]!;
      expect(first.status).toBe('completed');
      expect(childRequests).toHaveLength(1);
      expect(childRequests[0]!.tools).toContain('read_file');
      expect(childRequests[0]!.tools).not.toContain('write_file');
      expect(childRequests[0]!.tools).not.toContain('reinspect_images');
      // A harmless settings change creates a different Service digest, but not
      // a new child identity or authority grant.
      writeFileSync(
        configPath,
        JSON.stringify({
          ...config,
          agent: { ...config.agent, autoApproval: { timeoutMs: 45000 } },
        }),
      );
      await begin('second');
      await completeParent('second');
      const followup = (await store.listExecutions('root')).find(
        ({ definitionId }) => definitionId === 'task.follow_up',
      );
      expect({ status: followup?.status, diagnostics }).toEqual({
        status: 'succeeded',
        diagnostics: [],
      });
      const next = await until(async () => {
        const runs = (await store.getView(childId)).runs;
        return runs.length === 2 && runs[1]?.status === 'completed' ? runs[1] : undefined;
      });
      expect(legacyProbed).toBeTrue();
      expect(next.id).not.toBe(first.id);
      expect((await directory()).items).toHaveLength(1);
      expect((await directory()).items[0]!.agentId).toBe(childId);
      expect(childRequests).toEqual([childRequests[0]!, childRequests[0]!]);
      const carriers = (await store.listExecutions('root')).filter(
        ({ childSessionId }) => childSessionId,
      );
      expect(carriers.map(({ childSessionId }) => childSessionId)).toEqual([childId, childId]);
      const originalConfig = (
        first.configuration as { snapshot: { configuration: { digest: string } } }
      ).snapshot.configuration;
      const nextConfig = (next.configuration as { snapshot: { configuration: { digest: string } } })
        .snapshot.configuration;
      expect(originalConfig.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(nextConfig.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(nextConfig.digest).not.toBe(originalConfig.digest);
      // Fresh work follows the parent's current model/route, not the old
      // provider fingerprint. The previous Run's stored configuration is untouched.
      const changedConfig = {
        ...config,
        agent: { ...config.agent, model: 'fixture:second-model' },
        providers: {
          fixture: {
            ...config.providers.fixture,
            baseURL: 'http://127.0.0.1:2/v1',
            models: { ...config.providers.fixture.models, 'second-model': { enabled: true } },
          },
        },
      };
      writeFileSync(configPath, JSON.stringify(changedConfig));
      await begin('changed', 'second-model');
      await completeParent('changed');
      const third = await until(async () => {
        const runs = (await store.getView(childId)).runs;
        return runs.length === 3 && runs[2]?.status === 'completed' ? runs[2] : undefined;
      });
      const selectedPreset = (configuration: unknown) => {
        const manifest = configuration as {
          modelId: string;
          snapshot: { configuration: { configuration: EffectiveConfiguration } };
        };
        return manifest.snapshot.configuration.configuration.models?.find(
          ({ id }) => id === manifest.modelId,
        );
      };
      expect(selectedPreset(third.configuration)).toMatchObject({
        model: 'second-model',
        baseURL: 'http://127.0.0.1:2/v1',
      });
      expect(selectedPreset(first.configuration)).toMatchObject({
        model: 'owned-model',
        baseURL: 'http://127.0.0.1:1/v1',
      });
      expect(childRequests).toHaveLength(3);
      // Revoked parent tool is absent from a new model catalogue. A hostile
      // model proposing it cannot get the old permission, while a legitimate
      // remaining action and the unrelated fresh task still complete.
      writeFileSync(join(workspace, 'private-input.txt'), 'fixture-only private marker');
      writeFileSync(
        configPath,
        JSON.stringify({
          ...changedConfig,
          agent: { ...changedConfig.agent, tools: { mode: 'all', exclude: ['files.read'] } },
        }),
      );
      await begin('changed-scope');
      await completeParent('changed-scope');
      const fourth = await until(async () => {
        const runs = (await store.getView(childId)).runs;
        return runs.length === 4 && runs[3]?.status === 'completed' ? runs[3] : undefined;
      });
      const allFollowups = (await store.listExecutions('root')).filter(
        ({ definitionId }) => definitionId === 'task.follow_up',
      );
      expect(allFollowups.map(({ status }) => status)).toEqual([
        'succeeded',
        'succeeded',
        'succeeded',
      ]);
      expect(
        childRequests
          .slice(3)
          .every(
            ({ sessionId, tools }) =>
              sessionId === childId &&
              !tools.includes('read_file') &&
              !tools.includes('write_file') &&
              !tools.includes('reinspect_images') &&
              tools.includes('send_agent_message'),
          ),
      ).toBeTrue();
      expect(childRequests.length).toBeGreaterThan(4);
      const localTools = (await store.listExecutions(childId)).filter(
        ({ runId, kind }) => runId === fourth.id && kind === 'tool',
      );
      expect(
        localTools.filter(
          ({ definitionId, authorization }) =>
            ['files.read', 'files.write'].includes(definitionId) && authorization?.dispatched,
        ),
      ).toEqual([]);
      expect(
        localTools.some(
          ({ definitionId, status }) => definitionId === 'task.message' && status === 'succeeded',
        ),
      ).toBeTrue();
      expect(existsSync(join(workspace, 'should-not-exist.txt'))).toBeFalse();
      const thirdAnchor = await store.readSessionModelAnchors({
        expectedStoreId,
        sessionId: childId,
        workspaceId: 'w',
        toolRunId: third.id,
      });
      const fourthAnchor = await store.readSessionModelAnchors({
        expectedStoreId,
        sessionId: childId,
        workspaceId: 'w',
        toolRunId: fourth.id,
      });
      expect(thirdAnchor?.firstId).toBe(fourthAnchor?.firstId);
      expect(thirdAnchor?.nativeSearch).toBeFalse();
      expect(fourthAnchor?.nativeSearch).toBeFalse();
      expect(thirdAnchor?.firstWorkspaceModelId).toBeTruthy();
      expect(fourthAnchor?.firstWorkspaceModelId).toBeTruthy();
      expect((await store.getExecution(thirdAnchor!.firstWorkspaceModelId!))?.runId).toBe(third.id);
      expect((await store.getExecution(fourthAnchor!.firstWorkspaceModelId!))?.runId).toBe(
        fourth.id,
      );
      expect((await directory()).items).toHaveLength(1);
      expect(
        (await store.listExecutions('root'))
          .filter(({ childSessionId }) => childSessionId)
          .map(({ childSessionId }) => childSessionId),
      ).toEqual([childId, childId, childId, childId]);
      expect(diagnostics).toEqual([]);
    } finally {
      await runtime.close();
      await store.close();
      removeTemporaryDirectory(root);
    }
  },
  process.platform === 'win32' ? 120000 : 30000,
);
