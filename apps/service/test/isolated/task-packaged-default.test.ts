import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../src/user-configuration';
import { ownedUserConfiguration } from '../fixtures/user-configuration-fixture';

async function until<T>(label: string, read: () => Promise<T>, done: (value: T) => boolean) {
  const deadline = Date.now() + 45000;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() >= deadline)
      throw Error(`packaged_task_deadline:${label}:${JSON.stringify(value)}`);
    await Bun.sleep(15);
  }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

test('source-free default collaboration delivers the full child result and wakes the idle parent exactly once', async () => {
  const root = realpathSync(temporaryDirectory('kite-packaged-task-'));
  const buildRoot = join(root, 'build');
  const workspace = join(root, 'workspace');
  const home = join(root, 'home');
  privateDirectory(buildRoot);
  mkdirSync(workspace);
  mkdirSync(home);
  const { buildTerminalBundle, verifyTerminalBundle } = await import(
    '../../../../scripts/release/terminal-bundle'
  );
  const built = await buildTerminalBundle({
    destination: join(buildRoot, 'bundle'),
    repositoryRoot: resolve(import.meta.dir, '../../../..'),
    bunExecutable: process.execPath,
  });
  expect(verifyTerminalBundle(built.root).digest).toBe(built.digest);
  for (const path of [
    built.manifest.entries.service,
    built.manifest.entries.runtime,
    'node_modules/@kite-ai/agent/storage/worker/main.js',
    'node_modules/@kite-ai/agent/platform/process/shell-supervisor.js',
    'node_modules/@kite-ai/agent/mcp/stdio-guardian.js',
    'node_modules/@kite-ai/agent/tools/web-fetch/extractor-worker.js',
  ])
    expect(built.manifest.files.some((file) => file.path === path)).toBe(true);
  expect(built.manifest.entries.service.endsWith('.js')).toBe(true);
  // The bundled XLSX skill names this script as a resource. Workspace runtime modules are compiled.
  const workbookVerifier = 'node_modules/@kite-ai/agent/skills/office/xlsx/verify-sum.ts';
  expect(
    built.manifest.files
      .map(({ path }) => path)
      .filter((path) => /^node_modules\/@kite-ai\/[^/]+\/(?!node_modules\/)/.test(path))
      .filter(
        (path) => path.endsWith('.ts') && !path.endsWith('.d.ts') && path !== workbookVerifier,
      ),
  ).toEqual([]);
  const { selectProfile } = (await import(
    join(built.root, 'node_modules/@kite-ai/agent/profile.js')
  )) as typeof import('@kite-ai/agent/profile');
  const { launchPairedService } = (await import(
    join(built.root, 'node_modules/@kite-ai/service/paired.js')
  )) as typeof import('../../src/paired');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const publicTaskTools = ['spawn_agent', 'follow_up_agent', 'interrupt_agent', 'list_agents'];
  const legacyTaskTools = [
    'read_agent',
    'task_wait',
    'followup_agent',
    'cancel_agent_task',
    'run_agent',
    'wait_agent',
    'wait_agent_events',
    'wait_agents',
    'wait_agent_event',
  ];
  const parentToolDirectories: string[][] = [];
  let parentCalls = 0,
    childCalls = 0,
    reviews = 0;
  let release!: () => void;
  let gate = Promise.resolve();
  const fullResult = `PACKAGED_RESULT_START\n${'中文é👋'.repeat(9000)}\nPACKAGED_RESULT_END`;
  expect(Buffer.byteLength(fullResult)).toBeGreaterThan(65536);
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as {
        model: string;
        messages: { role: string; content: string | null }[];
        tools?: { type: string; function: { name: string } }[];
      };
      const review = body.messages.some((message) => {
        if (message.role !== 'user' || !message.content) return false;
        try {
          return JSON.parse(message.content).purpose === 'authorization_review';
        } catch {
          return false;
        }
      });
      const child =
        !review &&
        body.messages.some(
          (message) => message.role === 'user' && message.content === 'PACKAGED_CHILD_INPUT',
        );
      if (!review && !child)
        parentToolDirectories.push((body.tools ?? []).map((tool) => tool.function.name));
      let selected: unknown = null;
      let content: string;
      if (review) {
        reviews++;
        content = JSON.stringify({ decision: 'ask_user', reason: 'owned independent review' });
      } else if (child) {
        childCalls++;
        await gate;
        content = fullResult;
      } else {
        const index = parentCalls++;
        if (index === 0)
          selected = {
            message: 'PACKAGED_CHILD_INPUT',
            task_name: 'Packaged child',
          };
        content = 'PACKAGED_PARENT_DONE';
      }
      const delta = selected
        ? {
            tool_calls: [
              {
                index: 0,
                id: 'packaged-task-call',
                type: 'function',
                function: { name: 'spawn_agent', arguments: JSON.stringify(selected) },
              },
            ],
          }
        : { content };
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({ id: 'owned', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, selected ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  writeFileSync(
    ownedUserConfiguration(home).path,
    JSON.stringify({
      agent: { model: 'local:fixed' },
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: `${provider.url.href}v1`,
          models: { fixed: { contextWindowTokens: 1_000_000 } },
        },
      },
    }),
  );
  let paired: Awaited<ReturnType<typeof launchPairedService>> | undefined;
  let database: Database | undefined;
  try {
    paired = await launchPairedService({
      entrypoint: join(built.root, built.manifest.entries.service),
      executable: join(built.root, built.manifest.entries.runtime),
      profile,
      instanceId: 'packaged-task',
      buildId: built.buildId,
      apiMajor: 1,
      requiredCapabilities: [
        'commands',
        'interactions',
        'model_inputs',
        'model_outputs',
        'context',
      ],
      spawnChild: (argv, options) =>
        Bun.spawn([...argv], {
          cwd: workspace,
          env: {
            ...options.env,
            HOME: home,
            ...(process.platform === 'win32' ? { USERPROFILE: home } : {}),
          },
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
        }),
    });
    const client = paired.client,
      expectedStoreId = paired.bootstrap.storeId!;
    const subjectId = client.serverInfo!.subjectId!;
    expect(subjectId.length).toBeGreaterThan(0);
    database = new Database(profile.databasePath, { readonly: true });
    await client.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(workspace).href,
    });
    const trust = await client.getWorkspaceTrust('w', { storeId: expectedStoreId });
    expect(
      (
        await client.setWorkspaceTrust('w', {
          expectedStoreId,
          commandId: 'trust',
          trusted: true,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
          ifRevision: trust.revision,
        })
      ).state,
    ).toBe('applied');
    {
      const scenario = 'late-result';
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sessionId = `s-${scenario}`,
        work = `work-${scenario}`;
      await client.createSession({
        expectedStoreId,
        commandId: `create-${scenario}`,
        sessionId,
        workspaceId: 'w',
        title: scenario,
      });
      const mode = await client.getPermissionMode(sessionId, { storeId: expectedStoreId });
      expect(
        (
          await client.setPermissionMode(sessionId, {
            expectedStoreId,
            commandId: `ask-${scenario}`,
            mode: 'accept_edits',
            ifRevision: mode.revision,
            ifDefaultRevision: mode.defaultRevision,
            makeDefault: false,
          })
        ).state,
      ).toBe('applied');
      await client.startRun(sessionId, {
        kind: 'run.start',
        expectedStoreId,
        commandId: work,
        modelId: routeId('local', 'fixed'),
        content: `PACKAGED_PARENT_${scenario}`,
      });
      // Default finite-role creation has two independent record-only dispatch decisions.
      // It does not invent human cards for internal records or approve any child effect.
      await until(
        `child-entered-${scenario}`,
        async () => childCalls,
        (calls) => calls === 1,
      );
      const held = await client.getView(sessionId);
      const heldParent = held.runs.find((run) => run.originCommandId === work)!;
      expect(heldParent).toBeDefined();
      const parentModel = held.executions.find(
        (execution) => execution.kind === 'model' && execution.runId === heldParent.id,
      )!;
      expect(parentModel).toBeDefined();
      const parentInput = await client.getModelInput(sessionId, parentModel.id, {
        expectedStoreId,
      });
      const parentToolIds = parentInput.request.tools.map((tool) => tool.id);
      expect(parentToolDirectories.length).toBeGreaterThan(0);
      for (const ids of [parentToolIds, ...parentToolDirectories]) {
        for (const id of publicTaskTools)
          expect(ids.filter((candidate) => candidate === id)).toHaveLength(1);
        expect(ids).not.toContain('send_agent_message');
        for (const id of legacyTaskTools) expect(ids).not.toContain(id);
      }
      console.log(
        'packaged-task-default-tool-directory',
        JSON.stringify({ parentRun: heldParent.id, parentToolIds, parentToolDirectories }),
      );
      console.log(
        'packaged-task-single-slot-window',
        JSON.stringify({
          scenario,
          parentStatus: heldParent.status,
          parentActive: heldParent.isActive,
          childCalls,
        }),
      );
      const carrier = held.executions.find(
        (execution) => execution.definitionId === 'agent/general',
      )!;
      expect(carrier.childSessionId).toBeTruthy();
      expect(carrier.runId).toBeNull();
      const task = held.executions.find(
        (execution) => execution.definitionId === 'task.spawn' && execution.runId === heldParent.id,
      )!;
      expect(task).toBeDefined();
      expect(task.id).not.toBe(carrier.id);
      expect(task.status).toBe('succeeded');
      expect(carrier.parentExecutionId).toBe(task.id);
      const workSeq = String(
        (database.query('SELECT seq FROM command WHERE id=?').get(work) as { seq: string }).seq,
      );
      const currentMode = await client.getPermissionMode(sessionId, { storeId: expectedStoreId });
      const currentTrust = await client.getWorkspaceTrust('w', { storeId: expectedStoreId });
      for (const execution of [task, carrier]) {
        expect(execution.originStoreId).toBe(expectedStoreId);
        expect(execution.sessionId).toBe(sessionId);
        expect(execution.rootWorkCommandId).toBe(work);
        expect(execution.rootWorkSeq).toBe(workSeq);
        expect(execution.definitionVersion).toBe('1');
        expect(execution.authorization?.dispatched).toBe(true);
        const row = database
          .query(
            'SELECT dispatched,dispatch_authorization_json,intent_json FROM execution WHERE id=?',
          )
          .get(execution.id) as {
          dispatched: number;
          dispatch_authorization_json: string;
          intent_json: string;
        };
        expect(row.dispatched).toBe(1);
        const authorization = JSON.parse(row.dispatch_authorization_json);
        expect(authorization.allowed).toBe(true);
        expect(authorization.revision.length).toBeGreaterThan(0);
        expect(authorization.definitionVersion).toBe('1');
        expect(authorization.inputDigest).toBe(hash(canonical(JSON.parse(row.intent_json))));
        const permissionSnapshot =
          authorization.snapshot.namespace === 'builtin.business.permissions'
            ? authorization.snapshot.data.current
            : authorization.snapshot;
        expect(permissionSnapshot).toMatchObject({
          namespace: 'builtin.permissions',
          version: '1',
          data: {
            mode: 'accept_edits',
            workspaceTrust: true,
            capability: {
              kind: execution.kind,
              definitionId: execution.definitionId,
              definitionVersion: '1',
              internalRecordOnly: true,
              effects: ['record_write'],
            },
          },
        });
        expect(authorization.controlReads).toContainEqual({
          kind: 'permission.mode',
          scope: `session:${sessionId}`,
          revision: currentMode.revision,
        });
        expect(authorization.controlReads).toContainEqual({
          kind: 'workspace.trust',
          scope: 'workspace:w',
          revision: currentTrust.revision,
        });
        expect(authorization.interactionId).toBeUndefined();
      }
      const accepted = JSON.parse((task.result as { content: string }).content);
      expect(accepted.accepted).toBe(true);
      expect(accepted.agent_id).toBe(carrier.childSessionId);
      expect(accepted.state).toBe('running');
      expect(accepted.ref).toBeUndefined();
      const exactCarrierCommandId = (
        database.query('SELECT origin_command_id FROM execution WHERE id=?').get(carrier.id) as {
          origin_command_id: string;
        }
      ).origin_command_id;
      expect((await client.getCommand(exactCarrierCommandId)).receipt).toMatchObject({
        executionId: carrier.id,
      });
      expect(
        (await client.listInteractions(sessionId, { storeId: expectedStoreId })).interactions,
      ).toHaveLength(0);
      expect(
        database
          .query("SELECT id FROM command WHERE session_id=? AND kind='interaction.answer'")
          .all(sessionId),
      ).toHaveLength(0);
      expect(
        held.executions.find((execution) => execution.id === carrier.parentExecutionId)!.runId,
      ).toBe(heldParent.id);
      const parent = await until(
        'original parent completed',
        async () => (await client.getView(sessionId)).runs.find((run) => run.id === heldParent.id)!,
        (run) => run.status === 'completed',
      );
      expect((await client.getView(sessionId)).runs).toHaveLength(1);
      expect(parentCalls).toBe(2);
      expect(childCalls).toBe(1);
      release();
      const view = await until(
        `completed-${scenario}`,
        () => client.getView(sessionId),
        (view) =>
          view.runs.filter((run) => run.status === 'completed').length === 2 &&
          view.executions.some(
            (execution) => execution.id === carrier.id && execution.status === 'succeeded',
          ),
      );
      expect(parentCalls).toBe(3);
      expect(childCalls).toBe(1);
      // Independent default record-only authorizations dispatch no reviewer Model or human answer; child effects retain their own ordinary gates.
      expect(reviews).toBe(0);
      for (const ids of parentToolDirectories) {
        for (const id of publicTaskTools)
          expect(ids.filter((candidate) => candidate === id)).toHaveLength(1);
        expect(ids).not.toContain('send_agent_message');
        for (const id of legacyTaskTools) expect(ids).not.toContain(id);
      }
      const childView = await client.getView(carrier.childSessionId!);
      expect(childView.runs).toHaveLength(1);
      expect(childView.runs[0]!.status).toBe('completed');
      const childModel = childView.executions.find((execution) => execution.kind === 'model')!;
      const output = await client.getModelOutput(carrier.childSessionId!, childModel.id, {
        expectedStoreId,
      });
      expect(output.output.content).toBe(fullResult);
      expect(output.output.complete).toBe(true);
      expect(output.rootSessionId).toBe(sessionId);
      expect(output.rootWorkCommandId).toBe(work);
      expect(Number(output.contentBytes)).toBe(Buffer.byteLength(fullResult));
      expect(output.bodyHash).toBe(hash(canonical(output.output)));
      expect(output.bodyBytes).toBe(String(Buffer.byteLength(canonical(output.output))));
      const childInput = await client.getModelInput(carrier.childSessionId!, childModel.id, {
        expectedStoreId,
      });
      expect(childInput.runId).toBe(childView.runs[0]!.id);
      expect(childInput.request.modelId).toBe(routeId('local', 'fixed'));
      expect(childInput.request.tools.map((tool) => tool.id)).toContain('send_agent_message');
      expect(childInput.request.tools.map((tool) => tool.id)).not.toContain('follow_up_agent');
      {
        const reportRun = view.runs.find((run) => run.id !== parent.id)!;
        expect(reportRun.conversationTurnId).toBe(parent.id);
        expect(await client.getRun(reportRun.id)).toMatchObject({
          id: reportRun.id,
          agentContinuationOf: parent.id,
          conversationTurnId: parent.id,
        });
        const reportCommand = await client.getCommand(reportRun.originCommandId);
        expect(reportCommand.status).toBe('applied');
        const resultMessages = view.messages.filter((message) => message.agentResult);
        expect(resultMessages).toHaveLength(1);
        expect(resultMessages[0]).toMatchObject({
          role: 'system',
          runId: reportRun.id,
          agentResult: {
            executionId: carrier.id,
            childSessionId: carrier.childSessionId,
            conversationTurnId: parent.id,
          },
        });
        const model = view.executions.find(
          (execution) => execution.kind === 'model' && execution.runId === reportRun.id,
        )!;
        const input = await client.getModelInput(sessionId, model.id, { expectedStoreId });
        expect(input.rootWorkCommandId).toBe(work);
        expect(input.rootSessionId).toBe(sessionId);
        expect(input.request.messages.some((message) => message.content.includes(fullResult))).toBe(
          true,
        );
        expect(
          input.request.messages.filter((message) => message.sourceIds?.length),
        ).not.toHaveLength(0);
        const commands = database
          .query("SELECT * FROM command WHERE session_id=? AND kind='job.report'")
          .all(sessionId) as Record<string, unknown>[];
        expect(commands).toHaveLength(1);
        expect(commands[0]!.subject_id).toBe(subjectId);
        expect(commands[0]!.origin_store_id).toBe(expectedStoreId);
        const request = JSON.parse(String(commands[0]!.request_json));
        expect(request.executionId).toBe(carrier.id);
        expect(request.parentRunId).toBe(parent.id);
        const terminalCarrier = view.executions.find((execution) => execution.id === carrier.id)!;
        expect(request.resultRevision).toBe(terminalCarrier.resultRevision);
        expect(terminalCarrier.delivery).toBe('consumed');
        expect(reportCommand.receipt).toMatchObject({
          runId: reportRun.id,
          conversationTurnId: parent.id,
          executionId: carrier.id,
          mode: 'idle_new_turn',
          outcome: 'report_started',
        });
        const context = await client.getContext(sessionId, {
          storeId: expectedStoreId,
          byteLimit: 1048576,
        });
        const source = context.resultSources.find((source) => source.executionId === carrier.id)!;
        expect(source).toBeDefined();
        expect(source.originStoreId).toBe(expectedStoreId);
        expect(source.resultRevision).toBe(request.resultRevision);
        expect(source.inclusion).toBe('automatic');
        expect(
          input.request.messages.some((message) => message.sourceIds?.includes(source.id)),
        ).toBe(true);
        // Context metadata.sources describes contributed host/extension sources, while this is a persisted result Source.
        expect(input.metadata.context?.sourceOrder).toBe('request.messages[].sourceIds');
        const sourceMessage = input.request.messages.find((message) =>
          message.sourceIds?.includes(source.id),
        )!;
        expect(
          input.request.messages.filter((message) => message.sourceIds?.includes(source.id)),
        ).toHaveLength(1);
        const begin = sourceMessage.content.indexOf('PACKAGED_RESULT_START');
        const end =
          sourceMessage.content.indexOf('PACKAGED_RESULT_END', begin) +
          'PACKAGED_RESULT_END'.length;
        expect(begin).toBeGreaterThanOrEqual(0);
        expect(hash(sourceMessage.content.slice(begin, end))).toBe(hash(fullResult));
        expect(view.executions.filter((execution) => execution.kind === 'job')).toHaveLength(1);
        const reportBinding = database
          .query('SELECT after_turn_json FROM execution WHERE run_id=?')
          .all(reportRun.id) as { after_turn_json: string | null }[];
        expect(reportBinding.every((row) => row.after_turn_json === null)).toBe(true);
        const scopes = database
          .query('SELECT root_work_command_id FROM run WHERE id IN (?,?)')
          .all(reportRun.id, parent.id) as { root_work_command_id: string }[];
        expect(scopes.map((row) => row.root_work_command_id)).toEqual([work, work]);
      }
      const before = { parentCalls, childCalls, reviews, runs: view.runs.length };
      for (let n = 0; n < 3; n++) {
        await client.getView(sessionId);
        await client.getModelOutput(carrier.childSessionId!, childModel.id, { expectedStoreId });
      }
      await Bun.sleep(100);
      expect({
        parentCalls,
        childCalls,
        reviews,
        runs: (await client.getView(sessionId)).runs.length,
      }).toEqual(before);
      console.log(
        'packaged-task-qualified',
        JSON.stringify({
          scenario,
          storeId: expectedStoreId,
          subjectId,
          parentRun: parent.id,
          childRun: childView.runs[0]!.id,
          carrier: carrier.id,
          resultBytes: Buffer.byteLength(fullResult),
          resultSha256: hash(fullResult),
          ...before,
        }),
      );
    }
    console.log(
      'packaged-task-bundle',
      JSON.stringify({
        root: built.root,
        digest: built.digest,
        buildId: built.buildId,
        sourceFreeCwd: workspace,
        platform: process.platform,
        arch: process.arch,
        bunVersion: Bun.version,
        servicePid: paired.pid,
        independentHome: home,
      }),
    );
    await paired.close();
    expect(await paired.exited).toBe(0);
    expect(() => process.kill(paired!.pid, 0)).toThrow();
    expect(verifyTerminalBundle(built.root).digest).toBe(built.digest);
  } catch (error) {
    console.error('packaged-task-failure', String(error), paired?.diagnostics);
    if (database)
      console.error(
        'packaged-task-persistent-facts',
        JSON.stringify({
          runs: database.query('SELECT * FROM run').all(),
          executions: database
            .query(
              'SELECT id,session_id,run_id,kind,adapter_id,state,child_session_id,parent_execution_id,result_json FROM execution',
            )
            .all(),
          interactions: database
            .query('SELECT id,definition_id,state,accepted_decision_revision FROM interaction')
            .all(),
        }),
      );
    throw error;
  } finally {
    release?.();
    database?.close();
    await paired?.close().catch(() => {});
    provider.stop(true);
    removeTemporaryDirectory(root);
  }
}, 180000);
