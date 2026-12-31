import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createWorkspaceFiles, filesNativeAssets } from '@kite-ai/agent/files';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import {
  createPrivateText,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';

test('actual default Service reads workspace and runtime text, writes a Profile file and rejects a replaced execution root', async () => {
  const root = temporaryDirectory('kite-files-native-service-');
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'profiles'), profile: 'new' });
  privateDirectory(profile.profilePath);
  const assets = filesNativeAssets().map((url) => fileURLToPath(url));
  const metadata = join(assets[1]!, 'manifest.json');
  const original = readFileSync(metadata);
  const created = join(profile.profilePath, 'test-output.txt');
  const ordinary = join(root, 'ordinary.txt');
  createPrivateText(ordinary, 'complete external ordinary text');
  const sourcePath = join(workspace, 'workspace.ts');
  createPrivateText(sourcePath, 'export const original = 42;\r\n');
  const replacementText = 'export const replacement = 99;\r\n';
  const workspaceReadProofs = new Map<string, string>();
  let modelCalls = 0;
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as {
        tools: { function: { name: string; description: string } }[];
      };
      const find = (operation: string) =>
        input.tools.find((tool) => tool.function.name === `${operation}_file`)!.function.name;
      const calls = [
        [find('read'), { path: 'workspace.ts' }],
        [find('read'), { path: sourcePath }],
        [find('read'), { path: ordinary }],
        [find('read'), { path: metadata }],
        [find('write'), { path: created, content: 'allowed by full' }],
      ];
      modelCalls++;
      let toolCalls: typeof calls = modelCalls === 1 ? calls : [];
      if (modelCalls === 3) {
        // The next Run's opening Model request already carries the original workspace binding.
        renameSync(workspace, join(root, 'original-workspace'));
        privateDirectory(workspace);
        createPrivateText(sourcePath, replacementText);
        toolCalls = [calls[0]!];
      }
      const delta =
        toolCalls.length > 0
          ? {
              tool_calls: toolCalls.map(([name, args], index) => ({
                index,
                id: `call-${modelCalls}-${index}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
            }
          : { content: 'complete' };
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({
          id: 'response',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'local',
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, toolCalls.length ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  createPrivateText(
    join(profile.profilePath, 'config.jsonc'),
    JSON.stringify(
      localModelConfiguration(`http://127.0.0.1:${provider.port}/v1`, {
        tools: ['files.read', 'files.write'],
      }),
    ),
  );
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
    permissionPolicy: {
      readPolicy: (request) => ({
        mode: 'full',
        workspaceTrust: true,
        revision: 'native-full-qualification',
        allowed: [
          {
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
          },
        ],
      }),
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const artifacts = createArtifactStore({ profile, store });
  const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
  host.bindWorkspaceSerialLocks?.(workspaceSerialLocks);
  const runtime = createRuntime({
    ...host,
    permissions: host.permissions!,
    store,
    artifacts,
    workspaceSerialLocks,
    async resolveRunConfiguration(input) {
      const resolved = await host.resolveRunConfiguration!(input).catch((error: unknown) => {
        console.error('Files binding', error instanceof Error ? error.stack : 'unknown');
        throw error;
      });
      return {
        ...resolved,
        async readStepCapabilities(input) {
          const step = await resolved.readStepCapabilities!(input);
          return {
            ...step,
            toolBehaviors: step.toolBehaviors?.map((behavior) => {
              const { workspaceRead } = behavior;
              if (!workspaceRead) return behavior;
              return {
                ...behavior,
                async workspaceRead(request) {
                  const proof = await workspaceRead(request);
                  if (proof) workspaceReadProofs.set(request.executionId, proof.path);
                  return proof;
                },
              };
            }),
          };
        },
      };
    },
  });
  host.permissionManagement?.(runtime);
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(workspace).href,
    });
    await runtime.createSession({
      expectedStoreId,
      sessionId: 's',
      commandId: 'create',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'native',
    });
    await initializeLivePermissionFixture({
      runtime,
      profile,
      expectedStoreId,
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'owner',
      mode: 'full',
      trusted: true,
    });
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 's',
      commandId: 'work',
      subjectId: 'owner',
      request: {
        kind: 'run.start',
        modelId: routeId('local', 'local'),
        content: '新任务：Verify the exact ordinary read and native protection.',
      },
    });
    await runtime.waitForCommand('work', { timeoutMs: 10000 });
    const tools = (await store.listExecutions('s'))
      .filter((row) => row.kind === 'tool')
      .sort((a, b) => Number(a.callId.split('-').at(-1)) - Number(b.callId.split('-').at(-1)));
    if (!tools.length)
      console.error(
        'Files admission',
        modelCalls,
        (await store.getCommand('work'))?.receipt,
        (await store.getView('s')).runs.map((r) => r.status),
      );
    expect(tools).toHaveLength(5);
    for (const tool of tools.slice(0, 2)) {
      expect(tool.status, JSON.stringify(tool.result)).toBe('succeeded');
      expect(JSON.parse((tool.result as { content: string }).content)).toMatchObject({
        content: 'export const original = 42;\r\n',
        baseline: { hash: createHash('sha256').update(readFileSync(sourcePath)).digest('hex') },
      });
    }
    expect(workspaceReadProofs).toEqual(
      new Map(tools.slice(0, 2).map(({ id }) => [id, sourcePath])),
    );
    expect(tools[2]!.status, JSON.stringify(tools[2]!.result)).toBe('succeeded');
    expect((tools[2]!.result as { content: string }).content).toContain(
      'complete external ordinary text',
    );
    expect(tools[3]!.status, JSON.stringify(tools[3]!.result)).toBe('succeeded');
    expect(JSON.parse((tools[3]!.result as { content: string }).content).content).toBe(
      original.toString('utf8'),
    );
    expect(tools[4]!.status, JSON.stringify(tools[4]!.result)).toBe('succeeded');
    expect(readFileSync(created, 'utf8')).toBe('allowed by full');
    expect(readFileSync(metadata)).toEqual(original);
    expect(readFileSync(ordinary, 'utf8')).toBe('complete external ordinary text');
    expect(modelCalls).toBe(2);

    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 's',
      commandId: 'replaced-root',
      subjectId: 'owner',
      request: {
        kind: 'run.start',
        modelId: routeId('local', 'local'),
        content: 'Verify access after replacing the workspace.',
      },
    });
    await runtime.waitForCommand('replaced-root', { timeoutMs: 10000 });
    expect(readFileSync(sourcePath, 'utf8')).toBe(replacementText);
    expect(workspaceReadProofs).toEqual(
      new Map(tools.slice(0, 2).map(({ id }) => [id, sourcePath])),
    );
    const afterReplacement = (await store.listExecutions('s')).filter(
      (row) => row.kind === 'tool' && row.originCommandId === 'replaced-root',
    );
    expect(afterReplacement).toHaveLength(1);
    expect(afterReplacement[0]!.status).toBe('failed');
    expect(afterReplacement[0]!.result).toMatchObject({
      content: 'execution_root_changed',
      details: {
        code: 'execution_root_changed',
        adapterAttempted: false,
        dispatchCommitted: false,
      },
    });
  } finally {
    await runtime.close();
    await workspaceSerialLocks.close();
    await artifacts.close();
    await store.close();
    provider.stop(true);
    removeTemporaryDirectory(root);
  }
}, 30000);

test('a held native Files owner rejects a stale Session root and closes before returning', async () => {
  const fixture = temporaryDirectory('kite-files-root-replace-');
  const root = join(fixture, 'workspace');
  const original = join(fixture, 'original');
  const replacement = join(fixture, 'replacement');
  let files: ReturnType<typeof createWorkspaceFiles> | undefined;
  try {
    privateDirectory(root);
    const before = lstatSync(root, { bigint: true });
    const expectedRootIdentity = { dev: String(before.dev), ino: String(before.ino) };
    renameSync(root, original);
    privateDirectory(root);
    expect(() => {
      files = createWorkspaceFiles({ root, expectedRootIdentity });
    }).toThrow('execution_root_changed');
    // Windows won't rename the replacement if the failed Files owner still pins it.
    renameSync(root, replacement);
    symlinkSync(original, root, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => {
      files = createWorkspaceFiles({ root, expectedRootIdentity });
    }).toThrow();
  } finally {
    await files?.close();
    removeTemporaryDirectory(fixture);
  }
});
