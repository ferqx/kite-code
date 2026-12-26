import { expect, test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { launchPairedService } from '@kite-ai/service/paired';
import {
  localModelConfiguration,
  ownedUserConfiguration,
} from '../../../apps/service/test/fixtures/user-configuration-fixture';
import { nodeFfiAsset } from '../../../packages/agent/src/platform/native-ffi';
import { buildDevelopmentService } from '../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../scripts/development/node-runtime';
import { fixtureReviewRequest } from '../../fixtures/authorization-review-request';
import { loopbackModelEnvironment } from '../../fixtures/loopback-model-environment';
import { fixtureScopeOption } from '../../fixtures/permission-grant';

const repository = realpathSync(join(import.meta.dir, '../../..'));
const nativeTest = process.platform === 'darwin' ? test : test.skip;
const shellNames = ['exec_command', 'poll_command', 'terminate_session'];

nativeTest(
  'actual Desktop development Service executes Shell for root and child roles and runs session-approved GUI Jobs in Aqua',
  async () => {
    // A launchd guardian must not find dependencies through repository ancestors.
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'development-shell-')));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const user = ownedUserConfiguration(join(root, 'home'));
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'development' });
    const requests: {
      marker: string;
      names: string[];
      results: string[];
    }[] = [];
    const guiReviews: unknown[] = [];
    const guiCommand = `printf 'DEV_SHELL_GUI_EXECUTED\\n'`;
    const issued = new Set<string>();
    let callSequence = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === '/kite-page')
          return new Response('unexpected fixture page request', { status: 404 });
        const body = (await request.json()) as {
          messages: { role: string; content: string | null }[];
          tools?: { function: { name: string } }[];
        };
        const response = (delta: unknown, hasCalls: boolean) => {
          const frame = (value: unknown, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: 'development-shell', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: value, finish_reason: finishReason }] })}\n\n`;
          return new Response(
            `${frame(delta, null)}${frame({}, hasCalls ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
            {
              headers: { 'content-type': 'text/event-stream' },
            },
          );
        };
        const review = fixtureReviewRequest(
          body.messages.filter(({ role }) => role === 'user').at(-1)?.content,
        );
        if (review) {
          guiReviews.push(review);
          return new Response('unexpected automatic GUI review', { status: 400 });
        }
        const names = body.tools?.map((tool) => tool.function.name) ?? [];
        const content =
          body.messages.find(
            (row) =>
              row.role === 'user' &&
              /DEV_SHELL_(PARENT|CHILD_DEFAULT|CHILD_EXPLORE|GUI)/.test(row.content ?? ''),
          )?.content ?? '';
        const gui = content.includes('DEV_SHELL_GUI');
        const marker = content.includes('DEV_SHELL_CHILD_EXPLORE')
          ? 'DEV_SHELL_CHILD_EXPLORE'
          : content.includes('DEV_SHELL_CHILD_DEFAULT')
            ? 'DEV_SHELL_CHILD_DEFAULT'
            : gui
              ? 'DEV_SHELL_GUI'
              : 'DEV_SHELL_PARENT';
        const results = body.messages
          .filter((row) => row.role === 'tool')
          .map((row) => row.content ?? '');
        if (names.length) requests.push({ marker, names, results });
        const calls: { name: string; input: unknown }[] = [];
        if (names.length && !results.length && !issued.has(marker)) {
          issued.add(marker);
          if (marker === 'DEV_SHELL_PARENT')
            calls.push(
              {
                name: 'spawn_agent',
                input: { message: 'DEV_SHELL_CHILD_DEFAULT', task_name: 'Default shell' },
              },
              {
                name: 'spawn_agent',
                input: {
                  message: 'DEV_SHELL_CHILD_EXPLORE',
                  task_name: 'Explore shell',
                  agent_type: 'explore',
                },
              },
            );
          calls.push({
            name: 'exec_command',
            input: {
              cmd: gui ? guiCommand : `printf '${marker}_EXECUTED\\n'`,
              wait_ms: 3000,
              ...(gui ? { gui: 'Electron', filesystem: 'full_access', network: 'internet' } : {}),
            },
          });
        } else if (names.length && issued.has(marker)) {
          const receipts = results.flatMap((result) => {
            try {
              const parsed = JSON.parse(result);
              return parsed && Number.isSafeInteger(parsed.session_id) ? [parsed] : [];
            } catch {
              return [];
            }
          });
          const latest = receipts.at(-1);
          assert.ok(latest, `missing Shell receipt for ${marker}: ${JSON.stringify(results)}`);
          if (!latest.terminal || latest.has_more)
            calls.push({
              name: 'poll_command',
              input: { session_id: latest.session_id, wait_ms: 1000 },
            });
          else {
            assert.equal(latest.status, 'succeeded');
            assert.ok(receipts.some((receipt) => receipt.output === `${marker}_EXECUTED\n`));
          }
        }
        for (const call of calls) assert.ok(names.includes(call.name), `missing ${call.name}`);
        const responseId = ++callSequence;
        return response(
          calls.length
            ? {
                tool_calls: calls.map((call, index) => ({
                  index,
                  id: `call-${responseId}-${index}`,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.input) },
                })),
              }
            : { content: names.length ? `${marker}_DONE` : 'Development Shell' },
          calls.length > 0,
        );
      },
    });
    let service: Awaited<ReturnType<typeof launchPairedService>> | undefined;
    try {
      writeFileSync(user.path, JSON.stringify(localModelConfiguration(`${provider.url.href}v1`)), {
        mode: 0o600,
      });
      // Use the ordinary development builder and process entry, without host/tool/policy injection.
      const app = join(root, 'app');
      const executable = developmentElectronExecutable(repository);
      const built = await buildDevelopmentService(repository, app, executable);
      const binding = join(app, 'services', built.id, 'assets/ffi/koffi.node');
      expect(readFileSync(binding).equals(readFileSync(nodeFfiAsset()))).toBe(true);
      service = await launchPairedService({
        entrypoint: join(app, 'services', built.id, 'main.js'),
        executable,
        buildId: `development-${built.sha256}`,
        instanceId: 'development-shell',
        apiMajor: 1,
        profile,
        desktopBrowser: {
          endpoint: new URL('/kite-page', provider.url).href,
          token: crypto.randomUUID() + crypto.randomUUID(),
        },
        spawnChild: (command, { env }) =>
          user.spawnChild(command, {
            env: { ...env, ...loopbackModelEnvironment(provider.url), ELECTRON_RUN_AS_NODE: '1' },
          }),
        requiredCapabilities: ['commands', 'permission_controls', 'host_status'],
      });
      const client = service.client;
      const expectedStoreId = service.bootstrap.storeId!;
      expect((await client.getHostStatus()).execution.shell).toMatchObject({
        configured: true,
        available: true,
        supervision: 'macos_coalition',
        reason: null,
      });
      await client.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'development-shell',
        rootUri: pathToFileURL(workspace).href,
      });
      await client.createSession({
        expectedStoreId,
        commandId: 'create',
        sessionId: 's',
        workspaceId: 'w',
        title: 'Development Shell',
      });
      const mode = await client.getPermissionMode('s', { storeId: expectedStoreId });
      await client.setPermissionMode('s', {
        expectedStoreId,
        commandId: 'full',
        mode: 'full',
        makeDefault: false,
        ifRevision: mode.revision,
        ifDefaultRevision: mode.defaultRevision,
      });
      const trust = await client.getWorkspaceTrust('w', { storeId: expectedStoreId });
      await client.setWorkspaceTrust('w', {
        expectedStoreId,
        commandId: 'trust',
        trusted: true,
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
        ifRevision: trust.revision,
      });
      await client.startRun('s', {
        expectedStoreId,
        commandId: 'run',
        kind: 'run.start',
        content: 'DEV_SHELL_PARENT',
      });
      // The default catalog delivers child completion without a wait_agent call.
      const deadline = Date.now() + 15000;
      let view = await client.getView('s');
      const childExecutions = (actual: typeof view) =>
        actual.executions.filter(
          (execution) =>
            execution.definitionId === 'agent/general' ||
            execution.definitionId === 'agent/explore',
        );
      while (
        !view.runs.some((run) => run.originCommandId === 'run' && !run.isActive) ||
        childExecutions(view).length !== 2 ||
        childExecutions(view).some((execution) =>
          ['planned', 'dispatching', 'running'].includes(execution.status),
        )
      ) {
        if (Date.now() > deadline)
          throw Error('development_shell_run_deadline', {
            cause: { requests, executions: view.executions, runs: view.runs },
          });
        await Bun.sleep(10);
        view = await client.getView('s');
      }
      expect(view.runs.find((run) => run.originCommandId === 'run')?.status).toBe('completed');
      const children = childExecutions(view);
      expect(children).toHaveLength(2);
      for (const execution of children) {
        expect(execution.status).toBe('succeeded');
        expect(execution.childSessionId).toBeString();
      }
      const views = [{ actual: view, marker: 'DEV_SHELL_PARENT' }];
      for (const child of children)
        views.push({
          actual: await client.getView(child.childSessionId!),
          marker:
            child.definitionId === 'agent/explore'
              ? 'DEV_SHELL_CHILD_EXPLORE'
              : 'DEV_SHELL_CHILD_DEFAULT',
        });
      for (const { actual, marker } of views) {
        const commands = actual.executions.filter(
          (execution) => execution.definitionId === 'shell.command',
        );
        expect(commands).toHaveLength(1);
        expect(commands[0]!.status).toBe('succeeded');
        expect(commands[0]!.result).toMatchObject({ details: { processTreeStopped: true } });
        const foreground = actual.executions.filter(
          (execution) => execution.definitionId === 'shell.execute',
        );
        expect(foreground).toHaveLength(1);
        expect(foreground[0]!.status).toBe('succeeded');
        const starter = foreground[0]!.result;
        expect(starter).toMatchObject({
          outcome: 'succeeded',
          details: { ref: { executionId: commands[0]!.id }, session_id: expect.any(Number) },
        });
        const reads = actual.executions.filter((entry) => entry.definitionId === 'shell.read');
        for (const read of reads) {
          expect(read.result).toMatchObject({
            outcome: 'succeeded',
            details: { ref: { executionId: commands[0]!.id } },
          });
        }
        const terminal = [starter, ...reads.map((entry) => entry.result)];
        expect(terminal).toContainEqual(
          expect.objectContaining({
            details: expect.objectContaining({
              status: 'succeeded',
              terminal: true,
              has_more: false,
            }),
          }),
        );
        expect(terminal).toContainEqual(
          expect.objectContaining({
            details: expect.objectContaining({ output: `${marker}_EXECUTED\n` }),
          }),
        );
      }
      for (const marker of [
        'DEV_SHELL_PARENT',
        'DEV_SHELL_CHILD_DEFAULT',
        'DEV_SHELL_CHILD_EXPLORE',
      ]) {
        const calls = requests.filter((request) => request.marker === marker);
        expect(calls.length).toBeGreaterThanOrEqual(2);
        for (const call of calls) expect(call.names).toEqual(expect.arrayContaining(shellNames));
        expect(
          calls.some((call) =>
            call.results.some((result) => result.includes(`${marker}_EXECUTED`)),
          ),
        ).toBe(true);
      }
      await client.createSession({
        expectedStoreId,
        commandId: 'create-gui',
        sessionId: 'gui',
        workspaceId: 'w',
        title: 'Development GUI Shell',
      });
      const guiMode = await client.getPermissionMode('gui', { storeId: expectedStoreId });
      if (guiMode.mode !== 'auto')
        await client.setPermissionMode('gui', {
          expectedStoreId,
          commandId: 'set-auto',
          mode: 'auto',
          makeDefault: false,
          ifRevision: guiMode.revision,
          ifDefaultRevision: guiMode.defaultRevision,
        });
      await client.startRun('gui', {
        expectedStoreId,
        commandId: 'run-gui',
        kind: 'run.start',
        content: 'DEV_SHELL_GUI',
      });
      let approved: string | undefined;
      const guiDeadline = Date.now() + 15000;
      for (;;) {
        const guiView = await client.getView('gui');
        const run = guiView.runs.find((row) => row.originCommandId === 'run-gui');
        if (run && !run.isActive) {
          expect(run.status).toBe('completed');
          break;
        }
        const id = guiView.executions.find((row) => row.authorization?.human?.state === 'pending')
          ?.authorization?.human?.interactionId;
        const card =
          id &&
          (
            await client.listInteractions('gui', { storeId: expectedStoreId, state: 'pending' })
          ).interactions.find((row) => row.id === id);
        if (card && !approved) {
          expect(card).toMatchObject({
            kind: 'approval',
            definitionId: 'shell.command',
            sessionId: 'gui',
            request: {
              input: {
                command: guiCommand,
                gui: 'Electron',
                permissions: { filesystem: 'full_access', network: 'internet' },
              },
              policy: { mode: 'auto', macosGuiShell: true },
            },
          });
          expect(guiView.executions.find((row) => row.id === card.executionId)).toMatchObject({
            status: 'planned',
            authorization: { dispatched: false },
          });
          await client.answerInteraction('gui', card.id, {
            expectedStoreId,
            commandId: 'approve-gui',
            expectedRevision: card.revision,
            answer: {
              kind: 'approval',
              decision: 'approve',
              optionId: fixtureScopeOption(card.request),
            },
          });
          approved = card.id;
        }
        if (Date.now() > guiDeadline)
          throw Error('development_gui_shell_run_deadline', { cause: guiView.executions });
        await Bun.sleep(10);
      }
      const cold = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        mode: 'readonly',
      });
      try {
        const [job] = (await cold.listExecutions('gui')).filter(
          (row) => row.definitionId === 'shell.command',
        );
        expect(job).toMatchObject({
          status: 'succeeded',
          input: { gui: 'Electron' },
          authorization: {
            dispatched: true,
            human: { interactionId: approved, decision: 'approve', accepted: true },
          },
          reference: {
            confinement: { backend: 'macos-gui-user-process' },
            ownedProcesses: { coalition: { domain: expect.stringMatching(/^gui\//) } },
          },
          result: {
            details: {
              processTreeStopped: true,
              ownedProcesses: { coalition: { registrationRemoved: true } },
            },
          },
        });
        expect(approved).toBeString();
        expect(job?.authorization?.check).toBeUndefined();
      } finally {
        await cold.close();
      }
      expect(guiReviews).toHaveLength(0);
    } finally {
      await service?.close();
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  45000,
);
