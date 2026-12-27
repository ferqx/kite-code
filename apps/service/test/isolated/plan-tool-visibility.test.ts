import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelTool } from '@kite-ai/ai';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

for (const mode of ['ordinary', 'formal', 'restricted'] as const)
  test(`plan tools respect ${mode} Service binding`, async () => {
    const root = temporaryDirectory('kite-work-steps-');
    const workspace = join(root, 'project');
    const profile = selectProfile({ dataRoot: join(root, 'state'), profile: 'test' });
    privateDirectory(workspace);
    privateDirectory(profile.profilePath);
    const path = join(profile.profilePath, 'config.jsonc');
    writeFileSync(
      path,
      JSON.stringify({
        agent: {
          model: 'local:fixed',
          ...(mode === 'restricted'
            ? { tools: { mode: 'selected', include: ['files.read'] } }
            : {}),
        },
        providers: {
          local: {
            type: 'openai-compatible',
            protocol: 'chat-completions',
            baseURL: 'http://127.0.0.1:1/v1',
            models: { fixed: {} },
          },
        },
      }),
    );
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: path,
      ordinaryHostTools: true,
      localCodex: false,
      browser: false,
      credentialBackend: createTemporaryCredentialBackend(),
    });
    const store = await openSqliteStore(profile);
    const locks = createWorkspaceSerialLocks(profile);
    host.bindWorkspaceSerialLocks?.(locks);
    const { storeId: expectedStoreId } = await store.getMetadata();
    const catalogues: (readonly ModelTool[])[] = [];
    const model: ModelAdapter = {
      async *stream(request) {
        catalogues.push(request.tools);
        yield { type: 'text_delta', text: 'Done' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const runtime = createRuntime({
      ...host,
      store,
      permissions: host.permissions!,
      workspaceSerialLocks: locks,
      artifacts: createArtifactStore({ profile, store }),
      async resolveRunConfiguration(input) {
        return { ...(await host.resolveRunConfiguration!(input)), model };
      },
    });
    host.permissionManagement!(runtime);
    const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'w',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...base,
        workspaceId: 'w',
        commandId: 'new',
        title: 'Checklist',
      });
      await initializeLivePermissionFixture({
        ...base,
        workspaceId: 'w',
        runtime,
        profile,
        mode: 'accept_edits',
        trusted: true,
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'run',
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'fixed'),
          content: 'Review scope',
          ...(mode === 'formal'
            ? {
                extensionInputs: [
                  {
                    extensionId: 'builtin.planning',
                    definitionVersion: '1',
                    input: { mode: 'plan' },
                  },
                ],
              }
            : {}),
        },
      });
      await runtime.waitForCommand('run', { timeoutMs: 15000 });
      expect(catalogues.length).toBeGreaterThan(0);
      for (const catalogue of catalogues) {
        const tools = catalogue.map((tool) => tool.id);
        expect(tools).not.toContain('update_plan');
        const planning = tools.filter((id) =>
          ['read_plan', 'write_plan', 'request_plan_review', 'update_plan_progress'].includes(id),
        );
        expect(planning.sort()).toEqual(
          mode === 'formal' ? ['request_plan_review', 'update_plan_progress', 'write_plan'] : [],
        );
        if (mode === 'formal') {
          const expected: Record<string, string[]> = {
            write_plan: ['body', 'steps', 'title'],
            request_plan_review: [],
            update_plan_progress: ['execution_id', 'status', 'step_id'],
          };
          for (const tool of catalogue.filter(({ id }) => planning.includes(id))) {
            const properties = Object.keys(tool.inputSchema.properties ?? {}).sort();
            expect(properties).toEqual(expected[tool.id]!);
            expect(tool.inputSchema.additionalProperties).toBe(false);
            expect([...((tool.inputSchema.required as string[] | undefined) ?? [])].sort()).toEqual(
              properties.filter((key) => key !== 'execution_id'),
            );
            expect(tool.description).not.toMatch(/\b(?:plan_id|\w+_ref|complete_plan)\b/);
          }
        }
      }
    } finally {
      await runtime.close();
      await locks.close();
      await store.close();
      removeTemporaryDirectory(root);
    }
  }, 30000);
