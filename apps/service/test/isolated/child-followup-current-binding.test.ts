import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import {
  createTemporaryCredentialBackend,
  type EffectiveConfiguration,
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

const endings = ['completed', 'cancelled', 'legacy-deadline', 'not-activated'] as const;
for (const role of ['general', 'explore'] as const)
  for (const previous of role === 'general'
    ? ([...endings, 'report', 'report-drift', 'report-binding'] as const)
    : endings)
    test(
      role === 'general'
        ? `general collaborator uses current authority after ${previous}`
        : previous === 'completed'
          ? 'completed ordinary explore child rebinds fresh turns to current settings and scope without resurrecting old tools'
          : 'explicit fresh follow-up after ' +
            previous +
            ' uses the same original service authority',
      async () => {
        const root = temporaryDirectory('kite-child-followup-retired-tool-');
        const workspace = join(root, 'work');
        const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
        privateDirectory(workspace);
        privateDirectory(profile.profilePath);
        const configPath = join(profile.profilePath, 'config.jsonc');
        const config = {
          providers: {
            fixture: {
              type: 'ollama',
              baseURL: 'http://127.0.0.1:1/v1',
              models: { 'owned-model': { enabled: true } },
            },
          },
        };
        writeFileSync(configPath, JSON.stringify(config));
        const fromReport = previous.startsWith('report');
        const sources = join(profile.profilePath, 'mcp.json');
        const setSources = (second: string) =>
          writeFileSync(
            sources,
            JSON.stringify({
              mcpServers: {
                one: { type: 'http', url: 'https://one.invalid/mcp' },
                two: { type: 'http', url: 'https://two.invalid/' + second },
              },
            }),
          );
        if (fromReport) setSources('before');
        const host = createDefaultProcessConfiguration({
          profile,
          userConfigurationPath: configPath,
          ordinaryHostTools: true,
          localCodex: false,
          browser: false,
          credentialBackend: createTemporaryCredentialBackend(),
        });
        const store = await openSqliteStore(profile);
        const expectedStoreId = (await store.getMetadata()).storeId;
        const identity = { expectedStoreId, subjectId: 'owner', sessionId: 'root' };
        const activated = Promise.withResolvers<{ sessionId: string; runId: string }>();
        const activate = store.activateChildRun.bind(store);
        let initial = true;
        store.activateChildRun = async (input) => {
          if (!initial) return activate(input);
          initial = false;
          const actual = await activate(input);
          expect(actual.run.deadlineAt).toBeNull();
          if (previous === 'legacy-deadline' || fromReport) {
            using db = new Database(profile.databasePath);
            db.run('PRAGMA busy_timeout=1000');
            const until = Date.now() + 2000;
            db.query('UPDATE run SET started_at=?,deadline_at=? WHERE id=?').run(
              until - 1800000,
              until,
              actual.run.id,
            );
            return { ...actual, run: (await store.getRun(actual.run.id))! };
          }
          return actual;
        };
        const childRequests: { sessionId: string; tools: string[] }[] = [];
        const attempted = new Set<string>();
        const ready = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const note = 'The final measurement was 431 metres.';
        const observations: { runId: string; ids: readonly string[] }[] = [];
        let target = '';
        const parent: ModelAdapter = {
          async *stream(request) {
            if (fromReport && !attempted.has('second')) {
              const execution = await store.getExecution(request.requestId);
              const wake = await store.getCommand(execution!.originCommandId);
              if (wake?.kind === 'job.report') {
                const original = (await directory()).items[0]!;
                target = `a${original.seq}`;
                attempted.add('second');
                yield {
                  type: 'tool_call',
                  id: 'report-follow-up',
                  name: 'follow_up_agent',
                  arguments: JSON.stringify({ target, message: 'Report the second task.' }),
                };
                yield finish('tool_calls');
                return;
              }
            }
            const next = ['first', 'second', 'changed', 'changed-scope', 'late-scope'].find(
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
                        agent_type: role,
                      }
                    : { target, message: `Read the ${next} task.` },
                ),
              };
              yield finish('tool_calls');
            } else if (
              attempted.has('late-scope') &&
              !attempted.has('send-note') &&
              (await store.getExecution(request.requestId))?.originCommandId === 'late-scope'
            ) {
              attempted.add('send-note');
              await ready.promise;
              yield {
                type: 'tool_call',
                id: 'send-note',
                name: 'send_agent_message',
                arguments: JSON.stringify({ target, message: note }),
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
          async *stream(request, { signal }) {
            const execution = (await store.getExecution(request.requestId))!;
            childRequests.push({
              sessionId: execution.sessionId,
              tools: request.tools.map(({ id }) => id),
            });
            if (
              (previous === 'cancelled' || previous === 'legacy-deadline' || fromReport) &&
              childRequests.length === 1
            ) {
              activated.resolve({ sessionId: execution.sessionId, runId: execution.runId! });
              if (!signal.aborted)
                await new Promise<void>((resolve) =>
                  signal.addEventListener('abort', () => resolve(), { once: true }),
                );
              signal.throwIfAborted();
            }
            if (request.messages.some(({ content }) => content === 'Read the late-scope task.')) {
              for (const message of request.messages.filter(({ content }) =>
                content.includes(note),
              ))
                observations.push({ runId: execution.runId!, ids: message.sourceIds ?? [] });
              ready.resolve();
              await release.promise;
            }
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
        const approvals = historyReview(false);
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
              if (
                previous === 'not-activated' &&
                input.originalConfigurationPurpose === 'follow_up'
              )
                throw new AgentError('configuration_unavailable');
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
        const directory = () =>
          store.listStableAgents({ ...identity, extensionId: 'builtin.task' });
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
          expect({ status: accepted.status, receipt: accepted.receipt, diagnostics }).toMatchObject(
            {
              status: 'applied',
            },
          );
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
            title: 'Collaborator continuation',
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
          if (previous === 'report-drift' || previous === 'report-binding') {
            await activated.promise;
            if (previous === 'report-binding')
              writeFileSync(
                join(profile.profilePath, 'mcp-auth-bindings.json'),
                JSON.stringify({ records: {} }),
                { mode: 0o600 },
              );
            else setSources('after');
          }
          if (previous === 'cancelled') {
            const live = await activated.promise;
            await runtime.cancelRun({ ...identity, ...live, commandId: 'user-stop-child' });
          }
          const original = await until(async () =>
            (await directory()).items.find(({ state }) => state === 'idle'),
          );
          await runtime.waitForCommand(`child-start-${original.ref.executionId}`, {
            timeoutMs: 7000,
          });
          const childId = original.agentId;
          target = `a${original.seq}`;
          const first = (await store.getView(childId)).runs[0]!;
          expect(first.status).toBe(
            previous === 'completed' || previous === 'not-activated' ? 'completed' : 'cancelled',
          );
          if (previous === 'legacy-deadline' || fromReport)
            expect(first.reason).toBe('child_deadline_exceeded');
          if (previous === 'cancelled') expect(first.reason).not.toBe('child_deadline_exceeded');
          expect(childRequests).toHaveLength(1);
          expect(childRequests[0]!.tools).toContain('read_file');
          expect(childRequests[0]!.tools.includes('write_file')).toBe(role === 'general');
          expect(childRequests[0]!.tools).not.toContain('reinspect_images');
          if (previous === 'completed' && role === 'explore')
            // A harmless settings change creates a different Service digest, but not
            // a new child identity or authority grant.
            writeFileSync(
              configPath,
              JSON.stringify({
                ...config,
                agent: { compression: { thresholdTokens: 45000 } },
              }),
            );
          if (fromReport) {
            const frozen = first.configuration as {
              snapshot: { configuration: { mcp: { sources: { servers: unknown[] } } } };
            };
            expect(frozen.snapshot.configuration.mcp.sources.servers).toHaveLength(2);
            await until(async () =>
              (await store.listExecutions('root')).find(
                (t) =>
                  t.definitionId === 'task.follow_up' && ['failed', 'succeeded'].includes(t.status),
              ),
            );
          } else {
            await begin('second');
            await completeParent('second');
          }
          const followup = (await store.listExecutions('root')).find(
            ({ definitionId }) => definitionId === 'task.follow_up',
          );
          if (previous === 'not-activated') {
            expect(followup?.status).toBe('failed');
            expect(JSON.parse((followup!.result as { content: string }).content)).toMatchObject({
              accepted: false,
              error: { code: 'preparation_failed' },
            });
            expect((await store.getView(childId)).runs).toHaveLength(1);
            expect(childRequests).toHaveLength(1);
            return;
          }
          expect({ status: followup?.status, diagnostics }).toEqual({
            status: 'succeeded',
            diagnostics: [],
          });
          const next = await until(async () => {
            const runs = (await store.getView(childId)).runs;
            return runs.length === 2 && runs[1]?.status === 'completed' ? runs[1] : undefined;
          });
          expect(next.id).not.toBe(first.id);
          if (fromReport) {
            const servers = (value: unknown) =>
              (
                value as {
                  snapshot: {
                    configuration: {
                      mcp: { sources: { servers: { id: string; name: string }[] } };
                    };
                  };
                }
              ).snapshot.configuration.mcp.sources.servers;
            const frozen = servers(first.configuration);
            expect(servers(next.configuration)).toEqual(
              previous === 'report-drift' ? frozen.filter((s) => s.name === 'one') : frozen,
            );
          }
          expect(next.deadlineAt).toBeNull();
          expect((await directory()).items).toHaveLength(1);
          expect((await directory()).items[0]!.agentId).toBe(childId);
          expect(childRequests).toEqual([childRequests[0]!, childRequests[0]!]);
          const carriers = (await store.listExecutions('root')).filter(
            ({ childSessionId }) => childSessionId,
          );
          expect(carriers.map(({ childSessionId }) => childSessionId)).toEqual([childId, childId]);
          if (previous !== 'completed' || role === 'general') return;
          const originalConfig = (
            first.configuration as { snapshot: { configuration: { digest: string } } }
          ).snapshot.configuration;
          const nextConfig = (
            next.configuration as { snapshot: { configuration: { digest: string } } }
          ).snapshot.configuration;
          expect(originalConfig.digest).toMatch(/^[a-f0-9]{64}$/);
          expect(nextConfig.digest).toMatch(/^[a-f0-9]{64}$/);
          expect(nextConfig.digest).not.toBe(originalConfig.digest);
          // Fresh work follows the parent's current model/route, not the old
          // provider fingerprint. The previous Run's stored configuration is untouched.
          const changedConfig = {
            ...config,
            agent: { compression: { thresholdTokens: 45000 } },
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
              ({ definitionId, status }) =>
                definitionId === 'task.message' && status === 'succeeded',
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
          expect((await store.getExecution(thirdAnchor!.firstWorkspaceModelId!))?.runId).toBe(
            third.id,
          );
          expect((await store.getExecution(fourthAnchor!.firstWorkspaceModelId!))?.runId).toBe(
            fourth.id,
          );
          expect((await directory()).items).toHaveLength(1);
          const rootExecutions = await store.listExecutions('root');
          expect(
            rootExecutions
              .filter(({ childSessionId }) => childSessionId)
              .map(({ childSessionId }) => childSessionId),
          ).toEqual([childId, childId, childId, childId]);
          const spawn = rootExecutions.find((row) => row.definitionId === 'task.spawn');
          expect(spawn).toMatchObject({ status: 'succeeded', authorization: { dispatched: true } });
          expect(spawn?.authorization?.check).toBeUndefined();
          expect(spawn?.authorization?.human).toBeUndefined();
          expect(approvals.inputs).toEqual([]);
          // Force a real Service-bound send to settle after its original child.
          // The successor consumes the saved envelope with the reduced catalogue.
          const queue = store.queueAgentMessage.bind(store);
          store.queueAgentMessage = async (input) => {
            const row = await queue(input);
            if (input.stableTarget === childId) {
              release.resolve();
              await until(async () =>
                (await directory()).items.find(({ state }) => state === 'idle'),
              );
            }
            return row;
          };
          const previousCalls = childRequests.length;
          await begin('late-scope');
          await completeParent('late-scope');
          const completed = await until(async () => {
            const { runs } = await store.getView(childId);
            return runs[5]?.status === 'completed' ? runs : undefined;
          });
          expect(completed).toHaveLength(6);
          const messages = (await store.listAgentMessages({ ...identity, sessionId: childId }))
            .items;
          const sent = messages.filter(
            (m) => m.kind === 'message' && m.targetRunId === completed[4]!.id,
          );
          expect(sent).toMatchObject([{ state: 'received', receivedRunId: completed[5]!.id }]);
          expect(observations).toEqual([{ runId: completed[5]!.id, ids: [sent[0]!.id] }]);
          const lateCalls = childRequests.slice(previousCalls);
          expect(lateCalls).toHaveLength(2);
          for (const { sessionId, tools } of lateCalls) {
            expect(sessionId).toBe(childId);
            expect(tools).toEqual(childRequests[previousCalls - 1]!.tools);
            expect(tools).not.toContain('read_file');
            expect(tools).not.toContain('write_file');
          }
          expect(approvals.inputs).toEqual([]);
          const coordination = [
            ...(await store.listExecutions('root')),
            ...(await store.listExecutions(childId)),
          ].filter((row) => ['task.follow_up', 'task.message'].includes(row.definitionId));
          expect(coordination.map((row) => row.definitionId).sort()).toEqual([
            'task.follow_up',
            'task.follow_up',
            'task.follow_up',
            'task.follow_up',
            'task.message',
            'task.message',
          ]);
          expect(
            coordination
              .filter((row) => row.definitionId === 'task.message')
              .map((row) => row.sessionId)
              .sort(),
          ).toEqual(['root', childId].sort());
          for (const row of coordination) {
            expect(row.status).toBe('succeeded');
            expect(row.authorization?.dispatched).toBe(true);
            expect(row.authorization?.check).toBeUndefined();
            expect(row.authorization?.human).toBeUndefined();
          }
          expect(diagnostics).toEqual([]);
        } finally {
          ready.resolve();
          release.resolve();
          await runtime.close();
          await store.close();
          removeTemporaryDirectory(root);
        }
      },
      process.platform === 'win32' ? 120000 : 30000,
    );
