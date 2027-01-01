import { expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import * as mcp from '@kite-ai/agent/mcp';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import * as marker from '../../src/configuration/shared';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

async function until<T>(read: () => Promise<T | undefined>) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw Error('controlled_mcp_deadline');
    await Bun.sleep(5);
  }
}

for (const origin of ['workspace', 'user'] as const)
  test(
    `controlled ${origin} stdio port: exact once reaches logical open, deny or drift never reaches it`,
    () => checkSource(origin),
    45000,
  );

async function checkSource(origin: 'workspace' | 'user') {
  const transportCalls: string[] = [];
  const wire: string[] = [];
  let replaceBeforeJob: (() => void) | undefined;
  // Replace the real factory before host setup; the mock is the only transport.
  const fake = spyOn(mcp, 'createMcpStdioTransportPort').mockImplementation((options) => {
    const edit = replaceBeforeJob;
    replaceBeforeJob = undefined;
    edit?.();
    return {
      async open(binding, context) {
        await options.admit(binding, context);
        options.assertFresh?.(binding, context);
        transportCalls.push(binding.executionId);
        const ended = Promise.withResolvers<{ supervision: 'ended' }>();
        const transport: Awaited<ReturnType<mcp.McpLifecycleTransportPort['open']>>['transport'] = {
          async start() {},
          async close() {
            ended.resolve({ supervision: 'ended' });
            transport.onclose?.();
          },
          async send(frame) {
            if (!('method' in frame) || !('id' in frame)) return;
            wire.push(frame.method);
            switch (frame.method) {
              case 'server/discover':
                transport.onmessage?.({
                  jsonrpc: '2.0',
                  id: frame.id,
                  result: {
                    resultType: 'complete',
                    ttlMs: 0,
                    cacheScope: 'private',
                    supportedVersions: ['2026-07-28'],
                    capabilities: { tools: {} },
                    serverInfo: { name: 'in-memory-only', version: '1' },
                  },
                });
                break;
              case 'tools/list':
                transport.onmessage?.({
                  jsonrpc: '2.0',
                  id: frame.id,
                  result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [] },
                });
                break;
              default:
                transport.onmessage?.({
                  jsonrpc: '2.0',
                  id: frame.id,
                  error: { code: -32601, message: 'unsupported-fixture-method' },
                });
            }
          },
        };
        return {
          transport,
          stopped: ended.promise,
          async stop() {
            await transport.close();
            return { status: 'stopped' };
          },
        };
      },
    };
  });
  const unchangedAdmission = marker.selectMcpHumanConnectionHandoff;
  const admission = spyOn(marker, 'selectMcpHumanConnectionHandoff');
  const credentialBackend = {
    ...createTemporaryCredentialBackend(),
    async resolve() {
      return 'controlled-synthetic-no-network';
    },
  };
  const noNetwork = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async () => {
        throw Error('controlled_mcp_network_forbidden');
      },
      {
        preconnect() {
          throw Error('controlled_mcp_network_forbidden');
        },
      },
    ),
  );
  try {
    for (const scenario of [
      'approve',
      'deny',
      'drift',
      'sibling',
      'approval',
      'unreadable',
      'legacy',
    ] as const) {
      if (scenario === 'legacy') admission.mockReturnValue(false);
      else admission.mockImplementation(unchangedAdmission);
      transportCalls.length = 0;
      wire.length = 0;
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-controlled-')));
      const workspace = join(root, 'workspace');
      mkdirSync(join(workspace, '.kite-code'), { recursive: true, mode: 0o700 });
      const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'test' });
      privateDirectory(profile.profilePath);
      const configurationPath = join(profile.profilePath, 'config.jsonc');
      writeFileSync(
        configurationPath,
        JSON.stringify({
          providers: {
            fixture: {
              type: 'openai-compatible',
              baseURL: 'https://never-network.invalid/v1',
              credentialRef: 'credential:12345678-1234-1234-1234-123456789abc',
              models: { local: {} },
            },
          },
        }),
      );
      const inert = join(root, 'inert-fixture');
      writeFileSync(inert, 'not an executable program', { mode: 0o600 });
      const declaration = join(
        origin === 'workspace' ? join(workspace, '.kite-code') : profile.profilePath,
        'mcp.json',
      );
      const writeDeclaration = (args: string[], sibling = false) =>
        writeFileSync(
          declaration,
          JSON.stringify({
            mcpServers: {
              owned: { type: 'stdio', command: process.execPath, cwd: workspace, args },
              ...(sibling
                ? {
                    other: {
                      type: 'stdio',
                      command: process.execPath,
                      cwd: workspace,
                      args: ['other'],
                    },
                  }
                : {}),
            },
          }),
        );
      writeDeclaration([]);
      const host = createDefaultProcessConfiguration({
        profile,
        userConfigurationPath: configurationPath,
        credentialBackend,
        mcpSources: { stdio: { guardianPath: inert, bunExecutable: process.execPath } },
      });
      const store = await openSqliteStore(profile);
      const expectedStoreId = (await store.getMetadata()).storeId;
      const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      const locks = createWorkspaceSerialLocks(profile);
      host.bindWorkspaceSerialLocks!(locks);
      let model = createFixedModel([]);
      const runtime = createRuntime({
        store,
        workspaceSerialLocks: locks,
        artifacts: createArtifactStore({ profile, store }),
        extensions: host.extensions,
        conditions: host.conditions,
        permissions: host.permissions!,
        initializeRunRequirements: host.initializeRunRequirements,
        supportsExtensionInputs: host.supportsExtensionInputs,
        async resolveRunConfiguration(input) {
          const binding = await host.resolveRunConfiguration!(input);
          return { ...binding, model };
        },
      });
      host.permissionManagement!(runtime);
      try {
        await runtime.createWorkspace({
          expectedStoreId,
          id: 'w',
          name: 'owned',
          rootUri: pathToFileURL(workspace).href,
        });
        await runtime.createSession({
          ...scope,
          commandId: 'create',
          workspaceId: 'w',
          title: 'owned',
        });
        await initializeLivePermissionFixture({
          ...scope,
          runtime,
          profile,
          workspaceId: 'w',
          mode: 'full',
          trusted: true,
        });
        const page = (
          await runtime.queryExtension({
            ...scope,
            extensionId: 'builtin.mcp.sources',
            queryId: 'mcp.sources',
            input: {},
          })
        )[0]!.payload as {
          items: { id: string; admitted: boolean }[];
          readSet: import('@kite-ai/agent/extensions').Json;
        };
        const serverId = page.items[0]!.id;
        const pending = async (sessionId = 's') =>
          (await store.listInteractions({ expectedStoreId, sessionId, state: 'pending' }))
            .interactions[0];
        const answer = (
          card: NonNullable<Awaited<ReturnType<typeof pending>>>,
          decision: 'approved' | 'approve' | 'deny',
        ) =>
          runtime.answerInteraction({
            expectedStoreId,
            subjectId: 'owner',
            commandId: `answer-${card.id}`,
            interactionId: card.id,
            presentationSessionId: card.presentationSessionId,
            expectedRevision: card.revision,
            answer:
              decision === 'approved'
                ? { kind: 'question', answers: { decision } }
                : decision === 'deny'
                  ? { kind: 'approval', decision }
                  : {
                      kind: 'approval',
                      decision,
                      optionId: (card.request as { options: { optionId: string }[] }).options[0]!
                        .optionId,
                    },
          });
        expect(page.items[0]!.admitted).toBe(origin === 'user');
        if (origin === 'workspace') {
          await runtime.submitCommand({
            ...scope,
            commandId: 'admission',
            request: {
              kind: 'extension.invoke',
              extensionId: 'builtin.mcp.sources',
              actionId: 'mcp.source.approve',
              definitionVersion: '1',
              input: { serverId, expectedReadSet: page.readSet },
            },
          });
          const sourceQuestion = await until(pending);
          expect(sourceQuestion.kind).toBe('question');
          await answer(sourceQuestion, 'approved');
          await until(async () =>
            (await store.listExecutions('s')).find(
              (e) => e.originCommandId === 'admission' && e.status === 'succeeded',
            ),
          );
        }
        await initializeLivePermissionFixture({
          ...scope,
          runtime,
          profile,
          workspaceId: 'w',
          mode: 'accept_edits',
        });
        const finish = { type: 'finish' as const, usage: { inputTokens: 1, outputTokens: 1 } };
        const connectModel = () =>
          createFixedModel([
            [
              {
                type: 'tool_call',
                id: 'connect',
                name: 'search_tools',
                arguments: JSON.stringify({ server_name: 'owned' }),
              },
              { ...finish, reason: 'tool_calls' },
            ],
            [{ ...finish, reason: 'stop' }],
          ]);
        model = connectModel();
        await runtime.submitCommand({
          ...scope,
          commandId: 'work',
          request: {
            kind: 'run.start',
            modelId: routeId('fixture', 'local'),
            content: 'Connect to owned MCP',
          },
        });
        const card = await until(async () => {
          const current = await pending();
          const command = await runtime.getCommand('work');
          const run = (await store.getView('s')).runs.find((row) => row.originCommandId === 'work');
          if (
            !current &&
            (command?.status === 'rejected' ||
              run?.status === 'failed' ||
              run?.status === 'completed')
          ) {
            const results = (await store.listExecutions('s')).map((e) => [
              e.definitionId,
              e.status,
              e.result,
            ]);
            throw Error(
              JSON.stringify({ scenario, command: command?.receipt, run: run?.status, results }),
            );
          }
          return current;
        });
        expect(card.definitionId).toBe('mcp.connect');
        expect(card.request).toMatchObject({
          policy: {
            mode: 'accept_edits',
            effects: scenario === 'legacy' ? ['external'] : ['external', 'unknown'],
            mcpConnectionApproval: { serverId, serverName: 'owned', sourceKind: origin },
          },
        });

        expect(transportCalls).toEqual([]);
        if (scenario === 'drift') replaceBeforeJob = () => writeDeclaration(['changed']);
        if (scenario === 'sibling') writeDeclaration([], true);
        if (scenario === 'unreadable')
          writeFileSync(join(profile.profilePath, 'mcp-approvals.json'), '{', { mode: 0o600 });
        if (scenario === 'approval') {
          const approvals = join(profile.profilePath, 'mcp-approvals.json');
          const content = existsSync(approvals)
            ? readFileSync(approvals, 'utf8')
            : '{"records":{}}';
          writeFileSync(approvals, content + '\n', { mode: 0o600 });
        }
        await answer(card, scenario === 'deny' ? 'deny' : 'approve').catch((error) => {
          if (scenario !== 'drift') throw error;
        });
        if (scenario === 'legacy') {
          const independentlyReviewed = await until(pending);
          expect(independentlyReviewed.definitionId).toBe(mcp.mcpSourceConnectionJobId);
          expect(independentlyReviewed.id).not.toBe(card.id);
          expect(transportCalls).toEqual([]);
          await answer(independentlyReviewed, 'deny');
        }
        const work = await until(async () => {
          const next = await pending();
          const runs = (await store.getView('s')).runs;
          if (next && next.id !== card.id)
            throw Error(`unexpected_second_approval:${scenario}:${next.definitionId}`);
          return runs.find(
            (row) =>
              row.originCommandId === 'work' &&
              ['completed', 'failed', 'cancelled'].includes(row.status),
          );
        });
        expect(await pending()).toBeUndefined();
        const permitted =
          scenario === 'approve' ||
          scenario === 'sibling' ||
          scenario === 'approval' ||
          (scenario === 'unreadable' && origin === 'user');
        expect(transportCalls).toHaveLength(permitted ? 1 : 0);
        const sameRun = (await store.listExecutions('s')).filter(
          (e) => e.rootWorkCommandId === work.originCommandId,
        );
        if (permitted) {
          expect(wire).toEqual(['server/discover', 'tools/list']);
          expect(sameRun.find((e) => e.definitionId === 'mcp.connect')?.status).toBe('succeeded');
          const job = sameRun.find((e) => e.id === transportCalls[0]);
          expect(job?.authorization?.policy).toMatchObject({
            reason: 'parent_review',
            sourceExecutionId: card.executionId,
          });
          // Same user-decision command remains an idempotent observation, not a second connection.
          await answer(card, 'approve');
          expect(transportCalls).toHaveLength(1);
          expect(
            (await store.listExecutions('s')).filter(
              (e) => e.definitionId === mcp.mcpSourceConnectionJobId,
            ),
          ).toHaveLength(1);
          // Different Session and Run, same workspace and admitted source: demand a fresh consent.
          const nextScope = { ...scope, sessionId: 'next-session' };
          await runtime.createSession({
            ...nextScope,
            commandId: 'create-next',
            workspaceId: 'w',
            title: 'second owned',
          });
          await initializeLivePermissionFixture({
            ...nextScope,
            runtime,
            profile,
            workspaceId: 'w',
            mode: 'accept_edits',
          });
          model = connectModel();
          await runtime.submitCommand({
            ...nextScope,
            commandId: 'different-run',
            request: {
              kind: 'run.start',
              modelId: routeId('fixture', 'local'),
              content: 'Connect to the same owned MCP',
            },
          });
          const separate = await until(() => pending(nextScope.sessionId));
          expect(separate.definitionId).toBe('mcp.connect');
          expect(separate.id).not.toBe(card.id);
          expect(transportCalls).toHaveLength(1);
          await answer(separate, 'deny');
          await until(async () =>
            (await store.getView(nextScope.sessionId)).runs.find(
              (row) =>
                row.originCommandId === 'different-run' &&
                ['completed', 'failed'].includes(row.status),
            ),
          );
          expect(
            (await store.listExecutions(nextScope.sessionId)).some(
              (e) => e.definitionId === mcp.mcpSourceConnectionJobId && e.authorization?.dispatched,
            ),
          ).toBe(false);
          expect(transportCalls).toHaveLength(1);
        } else {
          expect(wire).toEqual([]);
          expect(
            sameRun.some(
              (e) => e.definitionId === mcp.mcpSourceConnectionJobId && e.authorization?.dispatched,
            ),
          ).toBe(false);
          expect(sameRun.find((e) => e.definitionId === 'mcp.connect')?.status).toBe('failed');
          if (scenario === 'drift') expect(replaceBeforeJob).toBeUndefined();
        }
      } finally {
        await runtime.close();
        await locks.close();
        await store.close();
        rmSync(root, { recursive: true, force: true });
      }
    }
    expect(noNetwork).not.toHaveBeenCalled();
  } finally {
    noNetwork.mockRestore();
    admission.mockRestore();
    fake.mockRestore();
  }
}
