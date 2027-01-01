import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createPermissionPolicy } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createClient, createTrajectoryBundle, readTrajectoryEvidence } from '@kite-ai/client';
import type { TrajectoryEvent } from '@kite-ai/trajectory';
import { grantScopeDigest } from '../../../../packages/agent/src/permission-grants';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { forkSession as forkFromCli, lookupManagementOutcome } from '../../../cli/src';
import { startService } from '../../../service/src';
import { createPermissionManagement } from '../../../service/src/permission-management';
import { createTrajectorySource } from '../../../service/src/trajectory';
import { NativeSessionManagement } from '../../electron/session-management';
import { NativeToolMessages } from '../../electron/tool-messages';
import { NativeTrajectory } from '../../electron/trajectory';
import type { NativeModelSettingsFacts } from '../../src/native-bridge';
import { resolveNativeModelChoice } from '../../src/native-model-picker';

const subjectId = 'owner';
const workspaceId = 'workspace';
const modelId = 'fixture-model';
const modelSelection = { modelId, reasoningEffort: 'high' } as const;
const fixtureTool = { kind: 'tool', definitionId: 'fixture.read', definitionVersion: '1' } as const;
const candidate = {
  ruleId: 'read',
  contractId: 'fixture.read',
  scope: { record: 'exact' },
  bindings: [fixtureTool],
  presentation: { label: 'Read this record', details: ['exact'] },
};

function reply(text: string, inputTokens: number): ModelEvent[] {
  return [
    { type: 'text_delta', text },
    { type: 'finish', reason: 'stop', usage: { inputTokens, outputTokens: 3 } },
  ];
}

test('Native Fork reopens with exact inherited settings, turn context and readonly trajectory', async () => {
  const root = temporaryDirectory('kite-native-fork-history-');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'audit' });
  const model = createFixedModel([
    [
      { type: 'tool_call', id: 'read', name: 'fixture.read', arguments: '{}' },
      { type: 'finish', reason: 'tool_calls', usage: { inputTokens: 1200, outputTokens: 2 } },
    ],
    reply('reply selected for fork', 1234),
    reply('later source reply', 5678),
  ]);
  let toolCalls = 0;
  const launch = async (cold = false) => {
    const store = await openSqliteStore({ ...profile, ...(cold ? { mode: 'readonly' } : {}) });
    const storeId = (await store.getMetadata()).storeId;
    const policy = createPermissionPolicy({
      readPolicy: () => ({
        mode: 'accept_edits',
        workspaceTrust: true,
        revision: 'fixture',
        allowed: [fixtureTool],
      }),
      describeCapability: () => ({
        ...fixtureTool,
        revision: 'fixture',
        effects: ['process'],
        hardAllowed: true,
        safeRead: false,
        autoReview: 'check',
        grantOffers: [{ ...candidate, scopeDigest: grantScopeDigest(candidate) }],
      }),
    });
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId,
      permissions: {
        ...policy,
        authorize: (request) =>
          request.kind === 'tool'
            ? policy.authorize(request)
            : Promise.resolve({ allowed: true, revision: 'fixture' }),
      },
      extensions: [
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          records: [
            {
              contentType: 'fixture.copy',
              contentVersion: 1,
              schema: { type: 'object' },
              fork: { mode: 'copy', version: '1', onUnsupported: 'omit' },
            },
            {
              contentType: 'fixture.rebuild',
              contentVersion: 1,
              schema: { type: 'object' },
              fork: {
                mode: 'rebuild',
                version: '1',
                onUnsupported: 'omit',
                async prepare({ records }) {
                  return records.map(({ key, contentType, contentVersion, value }) => ({
                    key,
                    contentType,
                    contentVersion,
                    value,
                  }));
                },
              },
            },
          ],
          tools: [
            {
              id: fixtureTool.definitionId,
              version: '1',
              description: 'Fixture read',
              inputSchema: { type: 'object' },
              async execute() {
                toolCalls++;
                return { outcome: 'succeeded', content: 'original tool receipt' };
              },
            },
          ],
        },
      ],
    });
    const target = {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    };
    const service = await startService({
      runtime,
      profile: target,
      buildId: 'native-fork-history',
      subjectId,
      permissionManagement: createPermissionManagement({ runtime, profile, writable: !cold }),
      trajectory: createTrajectorySource(store, (input) => runtime.readTrajectoryEvidence(input)),
    });
    const client = createClient({
      endpoint: service.endpoint,
      bootstrap: service.bootstrap,
      token: service.bootstrap.token,
      expected: {
        profile: target,
        apiMajor: 1,
        requiredCapabilities: ['permission_controls', 'trajectory_evidence'],
      },
    });
    try {
      await client.connect();
    } catch (error) {
      await service.close();
      throw error;
    }
    return {
      client,
      storeId,
      runtime,
      async close() {
        client.disposeNetwork();
        await service.close();
      },
    };
  };

  const sourceId = 'source';
  let host: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    host = await launch();
    const { client, runtime, storeId } = host;
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: workspaceId,
      rootUri: pathToFileURL(root).href,
      name: 'Owned',
    });
    await client.createSession({
      expectedStoreId: storeId,
      sessionId: sourceId,
      commandId: 'create-source',
      workspaceId,
      title: 'Source',
    });
    const mode = await client.getPermissionMode(sourceId, { storeId });
    await client.setPermissionMode(sourceId, {
      expectedStoreId: storeId,
      commandId: 'source-mode',
      ifRevision: mode.revision,
      ifDefaultRevision: mode.defaultRevision,
      makeDefault: false,
      mode: 'accept_edits',
    });
    await client.startRun(sourceId, {
      expectedStoreId: storeId,
      commandId: 'cut',
      kind: 'run.start',
      content: 'first source request',
    });
    const deadline = Date.now() + 10000;
    for (;;) {
      const card = (await client.listInteractions(sourceId, { storeId, state: 'pending' }))
        .interactions[0];
      if (card) {
        const option = (
          card.request as { options: { kind: string; optionId: string }[] }
        ).options.find((entry) => entry.kind === 'scope');
        expect(option).toBeDefined();
        await client.answerInteraction(sourceId, card.id, {
          expectedStoreId: storeId,
          commandId: 'approve-source',
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: option!.optionId },
        });
        break;
      }
      if (Date.now() >= deadline) {
        const view = await client.getView(sourceId);
        throw Error(
          JSON.stringify({
            runs: view.runs.map(({ status }) => status),
            executions: view.executions.map(({ kind, status, result }) => ({
              kind,
              status,
              result,
            })),
          }),
        );
      }
      await Bun.sleep(25);
    }
    await runtime.waitForCommand('cut', { timeoutMs: 10000 });
    expect((await client.listPermissionGrants(sourceId, { storeId })).items).toHaveLength(1);
    await client.startRun(sourceId, {
      expectedStoreId: storeId,
      commandId: 'later',
      kind: 'run.start',
      content: 'later source request',
    });
    await runtime.waitForCommand('later', { timeoutMs: 10000 });
    const source = await client.getView(sourceId);
    const at = source.messages.find((message) => message.content === 'reply selected for fork')!;
    const cutRunId = at.runId!;
    const cutRun = source.runs.find((run) => run.id === cutRunId)!;
    const originalExecutionId = at.sourceIds![0]!;
    const originalEstimate = (
      await client.getContextEstimate(sourceId, {
        storeId,
        executionId: originalExecutionId,
        atTurnEnd: 'true',
      })
    ).totalInputTokens;
    expect(originalEstimate).toBeGreaterThan(1234);
    // Each registered namespace contains one record from an older schema.
    const records = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    try {
      for (const mode of ['copy', 'rebuild']) {
        for (const [suffix, value] of [
          ['known', '{}'],
          ['old', 'false'],
        ] as const) {
          records.run(
            "INSERT INTO extension_record(extension_id,scope_kind,scope_id,key,revision,content_type,content_version,origin_store_id,json) VALUES('fixture','session',?,?,1,?,1,?,?)",
            [sourceId, `${mode}-${suffix}`, `fixture.${mode}`, storeId, value],
          );
        }
      }
    } finally {
      records.close();
    }
    const report = [
      {
        extensionId: 'fixture',
        contentType: 'fixture.copy',
        mode: 'copy',
        copied: 1,
        rebuilt: 0,
        omitted: 1,
      },
      {
        extensionId: 'fixture',
        contentType: 'fixture.rebuild',
        mode: 'rebuild',
        copied: 0,
        rebuilt: 1,
        omitted: 1,
      },
    ];
    const later = source.messages.find((message) => message.content === 'later source request')!;
    const beforeIntent = {
      kind: 'session.fork',
      sessionId: sourceId,
      request: {
        expectedStoreId: storeId,
        commandId: 'cli-fork-before',
        expectedContextSelectionId: source.session.contextSelectionId,
        newSessionId: 'cli-branch-before',
        title: 'CLI branch before the next request',
        boundary: { messageId: later.id, seq: later.seq, before: true },
      },
    } as const;
    const options = { client, write() {} };
    const before = await forkFromCli(sourceId, beforeIntent.request, options);
    const beforeReceipt = {
      sourceUpperSeq: String(BigInt(later.seq) - 1n),
      omittedExtensionState: true,
      namespaceReport: report,
    };
    expect(await client.getCommand(beforeIntent.request.commandId)).toMatchObject({
      status: 'applied',
      receipt: beforeReceipt,
    });
    expect(before).toMatchObject({ status: 'applied', command: { receipt: beforeReceipt } });
    expect(await lookupManagementOutcome(beforeIntent, options)).toMatchObject({
      status: 'applied',
      omittedExtensionState: true,
      command: { receipt: beforeReceipt },
    });
    expect(
      await lookupManagementOutcome(
        {
          ...beforeIntent,
          request: {
            ...beforeIntent.request,
            boundary: { messageId: later.id, seq: later.seq },
          },
        },
        options,
      ),
    ).toMatchObject({ status: 'outcome_unknown' });
    const sessions = new NativeSessionManagement(
      client,
      () => ({ generation: 1, selection: 1, storeId, sessionId: sourceId }),
      () => {},
    );
    const submission = await sessions.forkFromMessage(
      source.session,
      { messageId: at.id, seq: at.seq },
      { kind: 'local', runId: cutRunId },
      modelSelection,
    );
    const nativeCommand = await client.getCommand(submission.intent.commandId);
    expect(nativeCommand).toMatchObject({
      status: 'applied',
      receipt: { omittedExtensionState: true, namespaceReport: report },
    });
    expect(submission).toMatchObject({
      phase: 'applied',
      newSessionId: nativeCommand.sessionId,
      omittedExtensionState: true,
    });
    const branchId = submission.newSessionId!;
    const cliBranchId = 'cli-branch';
    const cliFork = await forkFromCli(
      sourceId,
      {
        expectedStoreId: storeId,
        commandId: 'cli-fork',
        expectedContextSelectionId: source.session.contextSelectionId,
        newSessionId: cliBranchId,
        title: 'CLI branch',
        boundary: { messageId: at.id, seq: at.seq },
      },
      { client, write() {} },
    );
    expect(cliFork).toMatchObject({
      status: 'applied',
      omittedExtensionState: true,
      command: { sessionId: cliBranchId, receipt: { namespaceReport: report } },
    });
    const inheritedEvents = async (sessionId: string) => {
      const scope = { storeId, sessionId };
      const snapshot = await client.openTrajectory(scope);
      const page = await client.readTrajectoryEvents({
        ...scope,
        afterCursor: '0',
        upperCursor: snapshot.upperCursor,
      });
      expect(page.exhausted).toBe(true);
      return page.events.flatMap(({ eventId, forkSource }) =>
        forkSource ? [{ eventId, forkSource }] : [],
      );
    };
    const desktopEvents = await inheritedEvents(branchId);
    expect(desktopEvents.length).toBeGreaterThan(0);
    expect(await inheritedEvents(cliBranchId)).toEqual(desktopEvents);
    expect((await client.getView(cliBranchId)).forkModel).toBeUndefined();
    const changedSource = await client.getPermissionMode(sourceId, { storeId });
    await client.setPermissionMode(sourceId, {
      expectedStoreId: storeId,
      commandId: 'later-source-mode',
      ifRevision: changedSource.revision,
      ifDefaultRevision: changedSource.defaultRevision,
      makeDefault: false,
      mode: 'full',
    });
    const sourceScope = {
      storeId,
      sessionId: sourceId,
      runId: source.runs.find((run) => run.id !== cutRunId)!.id,
    };
    const laterSnapshot = await client.openTrajectory(sourceScope);
    const laterEvents = await client.readTrajectoryEvents({
      ...sourceScope,
      afterCursor: '0',
      upperCursor: laterSnapshot.upperCursor,
    });
    const laterModel = laterEvents.events.find(
      (event) =>
        event.kind === 'model' && event.evidenceRefs.some((entry) => entry.kind === 'model_output'),
    )!;
    const laterRef = laterModel.evidenceRefs.find((entry) => entry.kind === 'model_output')!;
    // Simulate a pre-settlement source without altering its sealed input or usage.
    const sqlite = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    try {
      expect(
        sqlite.run('DELETE FROM turn_context_estimate WHERE execution_id=?', [originalExecutionId])
          .changes,
      ).toBe(1);
    } finally {
      sqlite.close();
    }
    const branch = await client.getView(branchId);
    const branchReply = branch.messages.at(-1)!;
    const nestedSessions = new NativeSessionManagement(
      client,
      () => ({ generation: 1, selection: 2, storeId, sessionId: branchId }),
      () => {},
    );
    const nested = await nestedSessions.forkFromMessage(
      branch.session,
      { messageId: branchReply.id, seq: branchReply.seq },
      { kind: 'sealed' },
      branch.forkModel,
    );
    expect(nested.phase).toBe('applied');
    const nestedId = nested.newSessionId!;

    const audit = async (current: Awaited<ReturnType<typeof launch>>, branchId: string) => {
      const { client, storeId, runtime } = current;
      const before = (await runtime.getMetadata()).lastChangeCursor;
      const view = await client.getView(branchId);
      expect(view.forkModel).toEqual(modelSelection);
      const facts = {
        kind: 'settings.models',
        observationId: 1,
        storeId,
        scope: 'workspace',
        canWrite: false,
        errors: [],

        models: [
          {
            id: modelId,
            provider: 'compatible',
            model: 'Fixture',
            enabled: true,
            configured: true,
            reasoningEffortChoices: ['low', 'high'],
            diagnostics: [],
          },
        ],
      } satisfies NativeModelSettingsFacts;
      expect(resolveNativeModelChoice(facts, view, false, {}).choice).toEqual(modelSelection);
      expect(view.runs).toEqual([]);
      expect(view.executions).toEqual([]);
      expect(view.messages.at(-1)?.content).toBe('reply selected for fork');
      expect(view.messages.at(-1)?.originMessage?.turnTiming).toEqual({
        startedAtMs: cutRun.createdAt,
        finishedAtMs: cutRun.finishedAt!,
      });
      expect(view.messages.some((message) => message.content === 'later source reply')).toBe(false);
      expect(await client.getPermissionMode(branchId, { storeId })).toMatchObject({
        mode: 'accept_edits',
        defaultMode: 'auto',
      });
      expect((await client.listPermissionGrants(branchId, { storeId })).items).toEqual([]);
      expect((await client.listInteractions(branchId, { storeId })).interactions).toEqual([]);
      const selected = { generation: 1, selection: 1, storeId, sessionId: branchId };
      const toolMessages = new NativeToolMessages(
        client,
        () => ({ ...selected, workspaceId, viewSelection: 1, historyEpoch: 1 }),
        () => new Map(view.messages.map((message) => [message.id, message])),
      );
      const context = await toolMessages.contextUsage({
        method: 'toolMessages.contextUsage',
        generation: 1,
        viewSelection: 1,
        historyEpoch: 1,
        readId: 'fork-context',
        messageIds: [view.messages.at(-1)!.id],
      });
      expect(context.context?.totalInputTokens).toBe(originalEstimate);
      expect(context.context?.breakdown?.messages).toBeGreaterThan(0);
      const estimate = await client.getContextEstimate(branchId, {
        storeId,
        executionId: originalExecutionId,
      });
      expect(estimate.measuredInputTokens).toBe(1234);
      expect(estimate.cumulativeUsage.executionCount).toBe(0);
      expect(estimate.origin).toMatchObject({
        storeId,
        sessionId: sourceId,
        runId: cutRunId,
        executionId: originalExecutionId,
      });
      await expect(
        client.getModelInput(branchId, originalExecutionId, { expectedStoreId: storeId }),
      ).rejects.toMatchObject({ code: 'model_input_scope_denied' });

      const trajectory = new NativeTrajectory(client, () => selected);
      try {
        const scope = { storeId, sessionId: branchId };
        const snapshot = await trajectory.open(scope);
        const { upperCursor } = snapshot;
        const events: TrajectoryEvent[] = [];
        let afterCursor = '0';
        while (afterCursor !== upperCursor) {
          const page = await trajectory.readEvents({
            ...scope,
            afterCursor,
            upperCursor,
            limit: 7,
          });
          events.push(...page.events);
          afterCursor = page.scannedThrough;
        }
        expect(
          events.filter((event) => event.runId).every((event) => event.runId === cutRunId),
        ).toBe(true);
        expect(
          events.find((event) => event.kind === 'run' && event.phase === 'completed'),
        ).toMatchObject({
          sessionId: branchId,
          forkSource: { sessionId: sourceId },
          runId: cutRunId,
        });
        const tool = events.find((event) => event.kind === 'tool' && event.phase === 'completed')!;
        const ref = tool.evidenceRefs.find((entry) => entry.kind === 'tool_result')!;
        const evidence = await readTrajectoryEvidence(client, {
          ...scope,
          upperCursor,
          atCursor: tool.sequence,
          eventId: tool.eventId,
          evidenceId: ref.evidenceId,
          contentVersion: ref.contentVersion,
        });
        expect(new TextDecoder().decode(evidence.content)).toContain('original tool receipt');
        await expect(
          client.openTrajectoryEvidence({
            ...scope,
            upperCursor,
            atCursor: laterModel.sequence,
            eventId: laterModel.eventId,
            evidenceId: laterRef.evidenceId,
            contentVersion: laterRef.contentVersion,
          }),
        ).rejects.toMatchObject({ code: 'trajectory_evidence_unavailable' });
        if (branchId === nestedId) {
          const bundledEvents: TrajectoryEvent[] = [];
          for await (const frame of createTrajectoryBundle({
            snapshot,
            readEvents: (request) => trajectory.readEvents(request),
          })) {
            if (frame.path.startsWith('events/')) {
              for (const line of new TextDecoder().decode(frame.bytes).trim().split('\n')) {
                if (line) bundledEvents.push(JSON.parse(line) as TrajectoryEvent);
              }
            }
          }
          expect(bundledEvents.map(({ eventId }) => eventId)).toEqual(
            events.map(({ eventId }) => eventId),
          );
          expect(bundledEvents.find(({ eventId }) => eventId === tool.eventId)).toMatchObject({
            sessionId: branchId,
            forkSource: { sessionId: sourceId },
            evidenceRefs: tool.evidenceRefs,
          });
        }
      } finally {
        await trajectory.close();
      }
      expect((await runtime.getMetadata()).lastChangeCursor).toBe(before);
      expect(model.requests).toHaveLength(3);
      expect(toolCalls).toBe(1);
    };

    await audit(host, branchId);
    await host.close();
    host = undefined;
    host = await launch(true);
    await audit(host, branchId);
    await audit(host, nestedId);

    // Simulate the loss of original settlement evidence while the copied messages remain readable.
    const damaged = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    try {
      expect(
        damaged.run(
          "DELETE FROM change_event WHERE scope_session_id=? AND object_id=? AND type='run.finished'",
          [sourceId, cutRunId],
        ).changes,
      ).toBe(1);
    } finally {
      damaged.close();
    }
    const beforeUnavailable = (await host.runtime.getMetadata()).lastChangeCursor;
    const retainedView = await host.client.getView(nestedId);
    expect(retainedView.messages.at(-1)?.content).toBe('reply selected for fork');
    const toolMessages = new NativeToolMessages(
      host.client,
      () => ({
        generation: 1,
        viewSelection: 1,
        historyEpoch: 1,
        storeId,
        sessionId: nestedId,
        workspaceId,
      }),
      () => new Map(retainedView.messages.map((message) => [message.id, message])),
    );
    for (const messageIds of [[retainedView.messages.at(-1)!.id], []]) {
      const unavailable = await toolMessages.contextUsage({
        method: 'toolMessages.contextUsage',
        generation: 1,
        viewSelection: 1,
        historyEpoch: 1,
        readId: 'unavailable-fork-context',
        messageIds,
      });
      expect(unavailable.historicalEstimateUnavailable).toBe(true);
      expect(unavailable.context).toBeUndefined();
    }
    expect((await host.runtime.getMetadata()).lastChangeCursor).toBe(beforeUnavailable);
    expect(model.requests).toHaveLength(3);
  } finally {
    await host?.close();
    removeTemporaryDirectory(root);
  }
}, 45000);
