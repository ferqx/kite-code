import { expect, test } from 'bun:test';
import { rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

test('real Service resolves original Run configuration with an offline managed Skill after raw deletion', async () => {
  const root = temporaryDirectory('kite-deleted-plugin-skill-');
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const packets: { messages: unknown[] }[] = [];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      packets.push((await request.json()) as { messages: unknown[] });
      const frame = {
        id: 'local',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, delta: { content: 'Finished.' }, finish_reason: 'stop' }],
      };
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  const configPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    configPath,
    JSON.stringify({
      agent: { model: 'local:fixture', tools: { mode: 'selected', include: ['skills.load'] } },
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: new URL('v1', provider.url).href,
          models: { fixture: {} },
        },
      },
    }),
  );
  const plugins = createAgentPluginStore(profile.profilePath);
  plugins.install(
    {
      source: 'fixture/market',
      revision: '1'.repeat(40),
      files: new Map([
        [
          'plugin.json',
          Buffer.from(
            JSON.stringify({
              $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
              name: 'test-market',
            }),
          ),
        ],
        [
          'skills/guide/SKILL.md',
          Buffer.from('---\nname: guide\ndescription: An original private guide.\n---\nBody.\n'),
        ],
      ]),
    },
    'w',
  );
  const managed = plugins.skills('w')[0]!;
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: configPath,
    observerSubjectId: 'owner',
  });
  const store = await openSqliteStore(profile);
  const runtime = createRuntime({
    ...host,
    store,
    permissions: host.permissions!,
    artifacts: createArtifactStore({ profile, store }),
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, subjectId: 'owner', sessionId: 's' };
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'Workspace',
      rootUri: pathToFileURL(workspace).href,
    });
    await runtime.createSession({
      ...base,
      commandId: 'create',
      workspaceId: 'w',
      title: 'Session',
    });
    host.permissionManagement?.(runtime);
    await initializeLivePermissionFixture({
      ...base,
      runtime,
      profile,
      workspaceId: 'w',
      mode: 'full',
      trusted: true,
    });
    const runOnce = async (commandId: string, sessionId = 's') => {
      await runtime.submitCommand({
        ...base,
        sessionId,
        commandId,
        request: {
          kind: 'run.start',
          modelId: routeId('local', 'fixture'),
          content: commandId,
          selectedSkills: [managed.id],
        },
      });
      expect((await runtime.waitForCommand(commandId)).status).toBe('applied');
      const deadline = Date.now() + 8000;
      for (;;) {
        const view = await store.getView(sessionId);
        const run = view.runs.find(({ originCommandId }) => originCommandId === commandId);
        if (run && !run.isActive) {
          expect(run.status).toBe('completed');
          return run;
        }
        if (Date.now() >= deadline) throw Error('service_run_deadline');
        await Bun.sleep(5);
      }
    };
    const run = await runOnce('before-delete');
    expect(packets).toHaveLength(1);
    expect(JSON.stringify(packets[0])).not.toContain(managed.id);
    expect(JSON.stringify(packets[0])).not.toContain('search_skills');
    expect(JSON.stringify(packets[0])).toContain('load_skill');
    unlinkSync(join(managed.path, 'SKILL.md'));
    const resolved = await host.resolveRecoveryRunConfiguration!({
      command: (await store.getCommand(run.originCommandId))!,
      run,
      session: (await store.getSession('s'))!,
      workspace: (await store.getWorkspace('w'))!,
      signal: AbortSignal.timeout(5000),
    });
    try {
      expect(resolved.snapshot).toMatchObject({
        skillSelection: { requested: [managed.id], resolvedIds: [managed.id] },
      });
      const facts = run.configuration as {
        snapshot: { actualCapabilities: unknown; digest: string };
      };
      expect(resolved.snapshot).toMatchObject({
        actualCapabilities: facts.snapshot.actualCapabilities,
        digest: facts.snapshot.digest,
      });
      const sources = await resolved.sources?.capture({
        sessionId: 's',
        workspaceId: 'w',
        definitionId: 'runtime.workspace_context',
        input: null,
      });
      expect(sources?.some(({ kind }) => kind === 'skill' || kind === 'skill_catalogue')).toBe(
        false,
      );
      expect(packets).toHaveLength(1);
    } finally {
      await resolved.dispose?.();
    }
    await runOnce('fresh-with-stale-selection');
    expect(packets).toHaveLength(2);
    const first = packets[0]!.messages;
    expect(packets[1]!.messages.slice(0, first.length)).toEqual(first);
    const added = JSON.stringify(packets[1]!.messages.slice(first.length));
    expect(added).not.toContain(managed.id);
    expect(added).not.toContain('An original private guide');
    const fresh = { ...base, sessionId: 'fresh' };
    await runtime.createSession({
      ...fresh,
      commandId: 'create-fresh',
      workspaceId: 'w',
      title: 'Fresh',
    });
    await initializeLivePermissionFixture({
      ...fresh,
      runtime,
      profile,
      workspaceId: 'w',
      mode: 'full',
      trusted: true,
    });
    await runOnce('fresh-after-delete', 'fresh');
    expect(packets).toHaveLength(3);
    expect(JSON.stringify(packets[2])).not.toContain(managed.id);
    expect(JSON.stringify(packets[2])).not.toContain('An original private guide');
  } finally {
    try {
      await runtime.close();
      await store.close();
    } finally {
      provider.stop(true);
      rmSync(root, { recursive: true });
    }
  }
}, 30000);
