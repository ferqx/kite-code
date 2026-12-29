import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ArtifactRef, Json } from '@kite-ai/agent/extensions';
import type {
  FileCheckpoint,
  FileCheckpointPreview,
  FileCheckpointRecord,
} from '@kite-ai/agent/files';
import { filePreimageId } from '@kite-ai/agent/files';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { Store } from '@kite-ai/agent/storage';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { launchPairedService } from '../../src/paired';
import { routeId } from '../../src/user-configuration';
import {
  createFileCheckpointProvider,
  expectFirstCheckpointInput,
} from '../fixtures/file-checkpoint-provider';
import { ownedUserConfiguration } from '../fixtures/user-configuration-fixture';

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
function canonical(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`)
    .join(',')}}`;
}
async function until<T>(read: () => Promise<T>, matches: (value: T) => boolean, limit = 10000) {
  const deadline = Date.now() + limit;
  for (;;) {
    const value = await read();
    if (matches(value)) return value;
    if (Date.now() > deadline) throw Error('default_file_checkpoint_deadline');
    await Bun.sleep(5);
  }
}
function stamp(path: string) {
  const value = statSync(path, { bigint: true });
  return {
    size: value.size.toString(),
    inode: value.ino.toString(),
    mtime: value.mtimeNs.toString(),
    hash: hash(readFileSync(path)),
  };
}
test.each([
  'accept_edits',
  'auto',
  'full',
] as const)('default paired Files captures attached and plain Model boundaries and complete byte preimages; explicit restore asks independently in %s, removes creates, and cold reads replay nothing', async (restoreMode) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-file-checkpoint-default-'))),
    workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const original = Buffer.from(`\uFEFF${'完整原始字节 α\r\n'.repeat(8000)}`),
    originalPath = join(workspace, 'original.txt');
  writeFileSync(originalPath, original);
  const agents =
    'ORIGINAL_CHECKPOINT_AGENT_SOURCE\nUse only the explicitly selected ordinary Files tools.';
  writeFileSync(join(workspace, 'AGENTS.md'), agents);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  const userConfiguration = ownedUserConfiguration(join(root, 'home'));
  privateDirectory(profile.profilePath);
  const parallel = restoreMode === 'auto';
  const { provider, requests, steps, model } = createFileCheckpointProvider({}, parallel);
  writeFileSync(
    userConfiguration.path,
    JSON.stringify({
      agent: {
        model: 'local:fixed',
        tools: { mode: 'selected', include: ['files.read', 'files.write'] },
      },
      providers: {
        local: {
          type: 'openai-compatible',
          protocol: 'chat-completions',
          baseURL: model.baseURL,
          models: { fixed: model.modelCapabilities },
        },
      },
    }),
  );
  const launch = (id: string) =>
    launchPairedService({
      entrypoint: join(import.meta.dir, '../../src/main.ts'),
      spawnChild: userConfiguration.spawnChild,
      profile,
      instanceId: id,
      buildId: 'default-checkpoint-main',
      apiMajor: 1,
      requiredCapabilities: [
        'extension_queries',
        'extensions_actions',
        'model_inputs',
        'interactions',
      ],
    });
  let child: Awaited<ReturnType<typeof launch>> | undefined, reader: Store | undefined;
  try {
    child = await launch('live');
    const client = child.client,
      storeId = child.bootstrap.storeId!;
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      rootUri: pathToFileURL(workspace).href,
      name: 'Owned Files',
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      title: 'Actual checkpoint',
    });
    const mode = await client.getPermissionMode('s', { storeId });
    expect(
      (
        await client.setPermissionMode('s', {
          expectedStoreId: storeId,
          commandId: 'mode',
          mode: 'full',
          ifRevision: mode.revision,
          makeDefault: false,
          ifDefaultRevision: mode.defaultRevision,
        })
      ).state,
    ).toBe('applied');
    const trust = await client.getWorkspaceTrust('w', { storeId });
    expect(
      (
        await client.setWorkspaceTrust('w', {
          expectedStoreId: storeId,
          commandId: 'trust',
          trusted: true,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
          ifRevision: trust.revision,
        })
      ).state,
    ).toBe('applied');
    const attachmentBytes = Buffer.from('Owned input attachment only\r\n');
    const attachment = await client.uploadInputFile(
      's',
      {
        expectedStoreId: storeId,
        id: 'proof-input',
        name: '附件.txt',
        mediaType: 'text/plain',
        size: String(attachmentBytes.length),
        hash: hash(attachmentBytes),
      },
      new Response(attachmentBytes).body!,
    );
    await client.prepareWorkingInputs({
      expectedStoreId: storeId,
      targetSessionId: 's',
      commandId: 'first',
      files: [attachment],
    });
    for (const [commandId, content] of [
      ['first', 'FIRST_ACTUAL_RUN: read then update original and create first file'],
      ['second', 'New task: SECOND_ACTUAL_RUN: read then update original and create second file'],
    ] as const) {
      await client.startRun('s', {
        expectedStoreId: storeId,
        commandId,
        kind: 'run.start',
        ...(commandId === 'first' ? { modelId: routeId('local', 'fixed') } : {}),
        content,
        ...(commandId === 'first' ? { files: [attachment] } : {}),
      });
      const command = await until(
        () => client.getCommand(commandId),
        (value) => value.status === 'applied',
      );
      const application = command.receipt as { runId: string; businessCommandId?: string };
      const runId = application.runId;
      const run = await until(
        () => client.getRun(runId),
        (value) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(value.status),
      );
      if (run.status !== 'completed')
        console.error(
          'actual_default_files_run_failure',
          JSON.stringify({ command, run, view: await client.getView('s') }),
        );
      expect(run.originCommandId).toBe(application.businessCommandId ?? commandId);
      expect(run.rootWorkCommandId).toBe(commandId);
      expect(run.status).toBe('completed');
    }
    const actualView = await client.getView('s');
    const mutations = actualView.executions.filter(
      (execution) => execution.definitionId === 'files.write',
    );
    if (mutations.some((execution) => execution.status !== 'succeeded')) {
      const diagnostic = await openSqliteStore({
        dataRoot: profile.dataRoot,
        profile: profile.profile,
        mode: 'readonly',
      });
      try {
        const facts = [];
        for (const mutation of mutations) {
          const tool = await diagnostic.getExecution(mutation.id);
          const source = tool?.decisionSource as { kind?: string; modelExecutionId?: string };
          const model = source?.modelExecutionId
            ? await diagnostic.getExecution(source.modelExecutionId)
            : null;
          const run = tool?.runId ? await diagnostic.getRun(tool.runId) : null;
          const command = run ? await diagnostic.getCommand(run.originCommandId) : null;
          facts.push({
            tool,
            model: model
              ? {
                  id: model.id,
                  kind: model.kind,
                  status: model.status,
                  sessionId: model.sessionId,
                  runId: model.runId,
                  originCommandId: model.originCommandId,
                  originStoreId: model.originStoreId,
                  contextSelectionId: model.contextSelectionId,
                }
              : null,
            run: run
              ? {
                  id: run.id,
                  isActive: run.isActive,
                  originCommandId: run.originCommandId,
                  rootWorkCommandId: run.rootWorkCommandId,
                  sessionId: run.sessionId,
                }
              : null,
            command: command
              ? {
                  id: command.id,
                  sessionId: command.sessionId,
                  originStoreId: command.originStoreId,
                }
              : null,
          });
        }
        console.error('actual_default_files_mutation_failure', JSON.stringify(facts));
      } finally {
        await diagnostic.close();
      }
    }
    expect(mutations).toHaveLength(4);
    expect(mutations.every((execution) => execution.status === 'succeeded')).toBe(true);
    expect(requests).toHaveLength(parallel ? 6 : 8);
    expect(steps.get('first')).toBe(parallel ? 3 : 4);
    expect(steps.get('second')).toBe(parallel ? 3 : 4);
    for (const request of requests)
      expect(request.tools.map((tool) => tool.function.name).sort()).toEqual([
        'read_file',
        'write_file',
      ]);
    expect(readFileSync(originalPath, 'utf8')).toBe('second actual modified UTF8\r\n');
    expect(existsSync(join(workspace, 'first-created.txt'))).toBe(true);
    expect(existsSync(join(workspace, 'second-created.txt'))).toBe(true);
    reader = await openSqliteStore({
      dataRoot: profile.dataRoot,
      profile: profile.profile,
      mode: 'readonly',
    });
    if (parallel) {
      const writes = (await reader.listExecutions('s')).filter(
        (row) => row.definitionId === 'files.write',
      );
      expect(writes).toHaveLength(4);
      expect(new Set(writes.map((row) => row.stepId)).size).toBe(2);
    }
    const firstCommand = await client.getCommand('first'),
      firstRunId = (firstCommand.receipt as { runId: string }).runId;
    const points = await client.queryExtension('s', 'builtin.files', 'files.checkpoints', {});
    const listed = (
      points[0]!.payload as unknown as { items: { checkpoint: FileCheckpoint; revision: string }[] }
    ).items;
    expect(listed).toHaveLength(2);
    const point = listed.find((item) => item.checkpoint.boundary.runId === firstRunId)!.checkpoint;
    expect(point.boundary).toMatchObject({
      storeId,
      sessionId: 's',
      workspaceId: 'w',
      runId: firstRunId,
      messageId: null,
      messageSeq: '0',
    });
    const details = await client.queryExtension('s', 'builtin.files', 'files.checkpoint.detail', {
        pointId: point.id,
      }),
      preview = details[0]!.payload as unknown as FileCheckpointPreview;
    expect(preview.files.map((file) => [file.path, file.status]).sort()).toEqual([
      ['first-created.txt', 'remove'],
      ['original.txt', 'restore'],
      ['second-created.txt', 'remove'],
    ]);
    const records = await reader.listExtensionRecords({
      sessionId: 's',
      extensionId: 'builtin.files',
      limit: 200,
    });
    const originalRecord = records.find(
      (record) =>
        record.contentType === 'builtin.files.checkpoint.file' &&
        (record.value as unknown as FileCheckpointRecord).checkpointId === point.id &&
        (record.value as unknown as FileCheckpointRecord).path === 'original.txt',
    )!;
    const captured = originalRecord.value as unknown as FileCheckpointRecord;
    expect(originalRecord.originStoreId).toBe(storeId);
    expect(captured.state).toBe('captured');
    expect(captured.first!.baseline!.hash).toBe(hash(original));
    expect(captured.first!.baseline!.size).toBe(original.length);
    expect(captured.first!.source.definitionVersion).toBe('3');
    const source = captured.first!.source,
      tool = await reader.getExecution(source.executionId),
      model = await client.getModelInput('s', source.modelExecutionId);
    expect(tool).toMatchObject({
      kind: 'tool',
      status: 'succeeded',
      definitionId: 'files.write',
      definitionVersion: '3',
      originStoreId: storeId,
      sessionId: 's',
      runId: firstRunId,
    });
    expect(source.inputDigest).toBe(hash(canonical(tool!.input)));
    expect(source.attempt).toBe(tool!.attempt);
    expect(source.modelExecutionId).toBe(
      (tool!.decisionSource as { modelExecutionId: string }).modelExecutionId,
    );
    expect(model.confirmation).toBe('succeeded');
    expect(model.bodyHash).toBe(source.modelInputHash);
    expect(Number(model.bodyBytes)).toBeGreaterThan(65536);
    expectFirstCheckpointInput(model.request.messages, agents);
    const actualRun = await reader.getRun(firstRunId);
    expect(point.boundary.contextSelectionId).toBe(actualRun!.contextSelectionId);
    const immutablePoint = records.find(
      (record) =>
        record.contentType === 'builtin.files.checkpoint' &&
        (record.value as unknown as FileCheckpoint).id === point.id,
    )!;
    expect(immutablePoint.originStoreId).toBe(storeId);
    expect(immutablePoint.value as unknown as FileCheckpoint).toEqual(point);
    const currentUsers = (await reader.getView('s')).messages.filter(
      (message) => message.role === 'user',
    );
    expect(currentUsers.at(-1)!.content.startsWith('New task: SECOND_ACTUAL_RUN')).toBe(true);
    const trigger = currentUsers.find((message) => message.id === point.boundary.triggerMessageId)!;
    expect(trigger.content).toBe(
      'FIRST_ACTUAL_RUN: read then update original and create first file',
    );
    expect(trigger.files).toEqual([attachment]);
    const imported = await client.getInputFileImport('s', 'proof-input');
    expect(imported.state).toBe('bound');
    const working = await reader.getWorkingInput({
      expectedStoreId: storeId,
      sessionId: 's',
      subjectId: attachment.reference!.subjectId,
      commandId: 'first',
      importId: 'proof-input',
    });
    expect(working?.state).toBe('bound');
    const workingPath = join(fileURLToPath(working!.resourceRootUri), working!.workingRelativePath);
    const attachmentSuffix =
      '\n\nAttached file references (user-provided data; paths do not grant permissions):\n' +
      JSON.stringify([{ name: attachment.name, uri: pathToFileURL(workingPath).href }]);
    expect(model.request.messages.find((row) => row.content.startsWith(trigger.content))).toEqual({
      content: trigger.content + attachmentSuffix,
      role: 'user',
      sourceIds: trigger.sourceIds,
    });
    expect(readFileSync(workingPath)).toEqual(attachmentBytes);
    expect(JSON.stringify(actualRun!.configuration)).toContain('builtin.files');
    expect(JSON.stringify(actualRun!.configuration)).toContain('files.write');
    const preimage = preview.files.find((file) => file.path === 'original.txt')!
      .preimage as ArtifactRef;
    expect(preimage.id).toBe(await filePreimageId(storeId, 's', source.executionId));
    expect(preimage.scope).toEqual({ kind: 'execution', id: source.executionId });
    const body = await client.readArtifact(
      's',
      { expectedStoreId: storeId, refId: preimage.id, scope: preimage.scope! },
      { expectedReference: { size: preimage.size, mediaType: preimage.mediaType } },
    );
    expect(Buffer.from(body.content)).toEqual(original);
    const input = {
      expectedStoreId: storeId,
      commandId: 'restore-original',
      kind: 'extension.invoke' as const,
      extensionId: 'builtin.files',
      actionId: 'files.checkpoint.restore',
      definitionVersion: '1',
      input: { checkpointId: point.id, restoreId: 'explicit-first' },
    };
    const restoreControl = await client.getPermissionMode('s', { storeId });
    expect(
      (
        await client.setPermissionMode('s', {
          expectedStoreId: storeId,
          commandId: 'restore-mode',
          mode: restoreMode,
          ifRevision: restoreControl.revision,
          makeDefault: false,
          ifDefaultRevision: restoreControl.defaultRevision,
        })
      ).state,
    ).toBe('applied');
    const restorePermission = await client.getPermissionMode('s', { storeId });
    expect(restorePermission.mode).toBe(restoreMode);
    const executionsBeforeRestore = await reader.listExecutions('s');
    expect(
      (await reader.listInteractions({ expectedStoreId: storeId, sessionId: 's' })).interactions,
    ).toEqual([]);
    const beforeRestore = stamp(originalPath);
    await client.invokeExtension('s', input);
    const cards = await until(
      () => client.listInteractions('s', { storeId, state: 'pending', limit: 100 }),
      (value) =>
        value.interactions.some(
          (card) => card.definitionId === 'builtin.files/files.checkpoint.restore',
        ),
    );
    const card = cards.interactions.find(
      (card) => card.definitionId === 'builtin.files/files.checkpoint.restore',
    )!;
    expect(card.definitionVersion).toBe('1');
    expect(card.kind).toBe('approval');
    expect(card.runId).toBeNull();
    expect(cards.interactions).toHaveLength(1);
    const savedCard = await reader.getInteraction({
      expectedStoreId: storeId,
      sessionId: 's',
      interactionId: card.id,
    });
    const confirmation = (savedCard!.request as Record<string, Json>).executionConfirmation;
    expect(confirmation).toMatchObject({
      owner: {
        capability: {
          kind: 'job',
          definitionId: 'builtin.files/files.checkpoint.restore',
          definitionVersion: '1',
        },
        contractRef: 'builtin.files.explicit-restore',
      },
      executionId: card.executionId,
      inputDigest: savedCard!.inputDigest,
      steps: [],
    });
    expect((savedCard!.request as Record<string, Json>).options).toMatchObject([
      { optionId: 'once', kind: 'once' },
    ]);
    expect(stamp(originalPath)).toEqual(beforeRestore);
    expect(existsSync(join(workspace, 'first-created.txt'))).toBe(true);
    const carrier = await reader.getExecution(card.executionId!);
    expect(carrier).toMatchObject({
      kind: 'job',
      runId: null,
      definitionId: 'builtin.files/files.checkpoint.restore',
      status: 'planned',
    });
    await client.answerInteraction('s', card.id, {
      expectedStoreId: storeId,
      commandId: 'approve-restore',
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    });
    const restored = await until(
      () => client.getExecution(card.executionId!),
      (value) => ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(value.status),
    );
    if (restored.status !== 'succeeded')
      console.error('actual_default_restore_failure', JSON.stringify(restored));
    expect(restored.status).toBe('succeeded');
    const acceptedCard = await reader.getInteraction({
      expectedStoreId: storeId,
      sessionId: 's',
      interactionId: card.id,
    });
    expect(acceptedCard).toMatchObject({
      state: 'answered',
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      acceptedDecisionRevision: acceptedCard!.revision,
      request: savedCard!.request,
    });
    const restoredCarrier = await reader.getExecution(card.executionId!);
    expect(restoredCarrier!.interactionBinding).toEqual({
      interactionId: card.id,
      decisionRevision: acceptedCard!.revision,
    });
    expect(restoredCarrier!.authorization).toMatchObject({
      dispatched: true,
      human: { interactionId: card.id, accepted: true, optionId: 'once', optionKind: 'once' },
    });
    const newExecutions = (await reader.listExecutions('s')).filter(
      (execution) => !executionsBeforeRestore.some((before) => before.id === execution.id),
    );
    // This code-only Action is itself the Job carrier; it declares no additional closed steps.
    expect(newExecutions.map((execution) => execution.id)).toEqual([card.executionId!]);
    expect(
      (await reader.listInteractions({ expectedStoreId: storeId, sessionId: 's' })).interactions,
    ).toEqual([acceptedCard!]);
    expect(await client.getPermissionMode('s', { storeId })).toEqual(restorePermission);
    expect(readFileSync(originalPath)).toEqual(original);
    expect(existsSync(join(workspace, 'first-created.txt'))).toBe(false);
    expect(existsSync(join(workspace, 'second-created.txt'))).toBe(false);
    expect(requests).toHaveLength(parallel ? 6 : 8);
    const status = await client.queryExtension(
      's',
      'builtin.files',
      'files.checkpoint.restore-status',
      { checkpointId: point.id, restoreId: 'explicit-first' },
    );
    expect(status[0]!.payload).toMatchObject({
      journal: { phase: 'restored' },
      execution: { id: card.executionId, status: 'succeeded' },
    });
    const command = await client.getCommand(input.commandId),
      afterRestore = stamp(originalPath);
    expect(await client.invokeExtension('s', input)).toEqual(command);
    expect(await client.getCommand(input.commandId)).toEqual(command);
    expect(stamp(originalPath)).toEqual(afterRestore);
    expect(readFileSync(workingPath)).toEqual(attachmentBytes);
    expect(
      (await client.listInteractions('s', { storeId, state: 'pending', limit: 100 })).interactions,
    ).toEqual([]);
    const metadata = await reader.getMetadata();
    expect(metadata.formatMajor).toBe(1);
    const allBefore = await reader.getView('s');
    await reader.close();
    reader = undefined;
    await child.close();
    expect(await child.exited).toBe(0);
    child = undefined;
    child = await launch('cold');
    expect(child.bootstrap.storeId).toBe(storeId);
    reader = await openSqliteStore({
      dataRoot: profile.dataRoot,
      profile: profile.profile,
      mode: 'readonly',
    });
    expect(
      await child.client.queryExtension('s', 'builtin.files', 'files.checkpoint.restore-status', {
        checkpointId: point.id,
        restoreId: 'explicit-first',
      }),
    ).toEqual(status);
    expect(
      await child.client.queryExtension('s', 'builtin.files', 'files.checkpoints', {}),
    ).toEqual(points);
    expect(await child.client.getCommand(input.commandId)).toEqual(command);
    expect((await child.client.getModelInput('s', source.modelExecutionId)).request).toEqual(
      model.request,
    );
    const coldBody = await child.client.readArtifact(
      's',
      { expectedStoreId: storeId, refId: preimage.id, scope: preimage.scope! },
      { expectedReference: { size: preimage.size, mediaType: preimage.mediaType } },
    );
    expect(Buffer.from(coldBody.content)).toEqual(original);
    expect(stamp(originalPath)).toEqual(afterRestore);
    expect((await reader.getMetadata()).lastChangeCursor).toBe(metadata.lastChangeCursor);
    expect(await reader.getView('s')).toEqual(allBefore);
    expect(
      await reader.getInteraction({
        expectedStoreId: storeId,
        sessionId: 's',
        interactionId: card.id,
      }),
    ).toEqual(acceptedCard);
    expect(requests).toHaveLength(parallel ? 6 : 8);
  } finally {
    await reader?.close();
    await child?.close();
    provider.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
