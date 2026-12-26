import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { estimateModelContext } from '@kite-ai/agent/context-estimate';
import { createWorkingInputFiles } from '@kite-ai/agent/files';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createTaskExtension } from '@kite-ai/agent/task';
import type { ModelRequest } from '@kite-ai/ai';
import {
  type AgentClient,
  ClientError,
  type CompressionRecord,
  createClient,
  type Message,
  type SessionView,
} from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { NativeCallerJournal } from '../electron/caller-journal';
import { NativeMessageEdit } from '../electron/message-edit';
import { decodeNativeRequest } from '../electron/native-ipc';
import { editableUserMessage, type MessageEditRequest } from '../src/message-edit';
import type { NativeCallerCommandRequest } from '../src/native-bridge';
import { memoryPrivateData } from './private-data.fixture';

const source = {
  storeId: 'store',
  session: { id: 'source', title: 'History', contextSelectionId: 'selection', nextSeq: '42' },
} as SessionView;
const target = {
  id: 'edit-me',
  sessionId: 'source',
  runId: 'run',
  seq: '7',
  role: 'user',
  status: 'complete',
  content: 'Original',
} satisfies Message;
const request = {
  method: 'messageEdit.send',
  generation: 1,
  sessionId: 'source',
  messageId: target.id,
  commandId: 'edit-1',
  content: 'Replacement',
  modelId: 'chosen-edit-model',
  reasoningEffort: 'medium',
} satisfies MessageEditRequest;

test('attachments and reference blocks do not supply editable user text', () => {
  const files = [{ name: 'brief.txt', uri: 'file:///brief.txt' }];
  const block =
    '<reference source="message"><quote>excerpt</quote><comment>note</comment></reference>';
  const referenceOnly = { ...target, content: block, referenceSpan: [0, block.length] as const };
  expect(editableUserMessage({ ...target, files, content: '' })).toBe(false);
  expect(editableUserMessage({ ...target, files, content: '  \n ' })).toBe(false);
  expect(editableUserMessage(referenceOnly)).toBe(false);
  expect(editableUserMessage({ ...target, files })).toBe(true);
  expect(editableUserMessage({ ...target, content: block })).toBe(true);
});

test('only durable ordinary user messages can be edited', () => {
  expect(editableUserMessage(target)).toBe(true);
  expect(editableUserMessage({ ...target, inputKind: 'input.follow_up' })).toBe(true);
  for (const message of [
    { ...target, inputKind: 'input.steer' },
    { ...target, inputKind: 'interaction.answer' },
    { ...target, role: 'assistant' },
    { ...target, role: 'tool' },
    { ...target, role: 'system' },
    { ...target, status: 'incomplete' },
    { ...target, runId: null },
    { ...target, humanInput: { inputCommandId: 'input', duplicateOfMessageId: 'original' } },
  ] satisfies Message[])
    expect(editableUserMessage(message)).toBe(false);
  expect(decodeNativeRequest(request)).toEqual(request);
  expect(() => decodeNativeRequest({ ...request, modelId: undefined })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, reasoningEffort: 'invalid' })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, keepFiles: [] })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, fileIds: ['new-attachment'] })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, imageIds: ['new-image'] })).toThrow(
    'invalid_native_request',
  );
  expect(() => decodeNativeRequest({ ...request, boundary: null })).toThrow(
    'invalid_native_request',
  );
});

function fake(
  options: { loseInput?: boolean; beforePrepare?: (signal: AbortSignal) => Promise<void> } = {},
) {
  let prepared: NativeCallerCommandRequest | undefined;
  let inputPosts = 0;
  let lookups = 0;
  const client = { serverInfo: { storeId: source.storeId } } as AgentClient;
  const journal = {
    async prepareMessageEdit(
      sessionId: string,
      intent: NativeCallerCommandRequest,
      verify: () => void,
      signal: AbortSignal,
    ) {
      expect(sessionId).toBe(source.session.id);
      await options.beforePrepare?.(signal);
      verify();
      prepared = intent;
    },
    async submit(id: string) {
      expect(id).toBe(prepared!.commandId);
      inputPosts++;
      if (options.loseInput) throw new ClientError('network_outcome_unknown');
      return { status: 'applied' };
    },
    async lookup(id: string) {
      expect(id).toBe(prepared!.commandId);
      lookups++;
      return { status: 'applied' };
    },
    record(id: string) {
      return prepared?.commandId === id
        ? {
            phase: 'unknown',
            intent: {
              request: prepared,
              scope: { sessionId: source.session.id, storeId: source.storeId },
            },
          }
        : undefined;
    },
  } as unknown as NativeCallerJournal;
  const editor = new NativeMessageEdit(client, () => journal);
  return {
    editor,
    reopen: () => new NativeMessageEdit(client, () => journal),
    stats: () => ({ prepared, inputPosts, lookups }),
  };
}

test('edit rewinds before the exact user message and submits the changed body with all original file references once', async () => {
  const { editor, stats } = fake();
  const message = {
    ...target,
    files: [
      { name: 'retained.txt', uri: 'file:///fixture/retained.txt' },
      { name: 'also-retained.txt', uri: 'file:///fixture/also-retained.txt' },
    ],
  };
  const verify = () => {};
  const [a, b] = await Promise.all([
    editor.send(request, message, source, verify),
    editor.send(request, message, source, verify),
  ]);
  expect(a).toEqual(b);
  expect(a.phase).toBe('applied');
  expect(stats().prepared).toMatchObject({
    edit: {
      messageId: target.id,
      seq: target.seq,
      expectedContextSelectionId: 'selection',
      expectedHighWaterSeq: '42',
    },
  });
  expect(stats().prepared).toMatchObject({
    kind: 'run.start',
    content: 'Replacement',
    modelId: request.modelId,
    reasoningEffort: request.reasoningEffort,
    files: message.files,
  });
  expect(stats()).toMatchObject({ inputPosts: 1 });
});

test('cancelling a held preparation leaves the session alone and retry submits once', async () => {
  const entered = Promise.withResolvers<void>();
  let held = true;
  const { editor, stats } = fake({
    beforePrepare: async (signal) => {
      if (!held) return;
      entered.resolve();
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const verify = () => {};
  const pending = editor.send(request, target, source, verify);
  await entered.promise;
  const cancel = {
    method: 'messageEdit.cancel',
    generation: 1,
    sessionId: 'source',
    messageId: target.id,
    commandId: request.commandId,
  } as const;
  expect(decodeNativeRequest(cancel)).toEqual(cancel);
  editor.cancel(cancel);
  const stopped = await pending;
  expect(stopped).toMatchObject({ phase: 'failed', error: 'message_edit_cancelled' });
  expect(stats()).toMatchObject({ inputPosts: 0 });
  held = false;
  expect(await editor.send(request, target, source, verify)).toMatchObject({
    phase: 'applied',
    sessionId: source.session.id,
  });
  expect(stats()).toMatchObject({ inputPosts: 1 });
});

test('a lost response only queries the original command', async () => {
  const { editor, reopen, stats } = fake({ loseInput: true });
  const verify = () => {};
  const lookup = {
    method: 'messageEdit.lookup',
    generation: 1,
    sessionId: 'source',
    messageId: target.id,
    commandId: request.commandId,
  } as const;
  expect((await editor.send(request, target, source, verify)).phase).toBe('unknown');
  expect(stats()).toMatchObject({ inputPosts: 1, lookups: 0 });
  expect(await reopen().lookup(lookup)).toMatchObject({
    phase: 'applied',
    inputCommandId: request.commandId,
  });
  expect(stats()).toMatchObject({ inputPosts: 1, lookups: 1 });
});

test('message edits and nested edits recover the original cut and forecast across compactions and reset', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-message-edit-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const requests: ModelRequest[] = [];
  const summaryEntered = Promise.withResolvers<void>();
  const summaryReleased = Promise.withResolvers<void>();
  const editPreparation = Promise.withResolvers<void>();
  let summaries = 0;
  let abortableSummary = false;
  let rejectSummary = false;
  let canReset = false;
  let automaticDone = false;
  const model = {
    async *stream(request: ModelRequest) {
      requests.push(structuredClone(request));
      const summarizing = request.messages.some((row) => row.content.includes('TEST EDIT SUMMARY'));
      if (summarizing && abortableSummary) {
        summaryEntered.resolve();
        await summaryReleased.promise;
      }
      const text = summarizing
        ? `Summary ${++summaries}`
        : `Reply to ${request.messages.filter((row) => row.role === 'user' && row.sourceIds?.length).at(-1)?.content}`;
      yield { type: 'text_delta' as const, text };
      yield {
        type: 'finish' as const,
        reason: 'stop' as const,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    workingInputFiles:
      process.env.KITE_TEST_EDIT_ATTACHMENTS_NATIVE === '1'
        ? createWorkingInputFiles()
        : {
            async materialize(input) {
              expect(realpathSync(fileURLToPath(input.rootUri))).toBe(root);
              const path = join(root, input.relativePath);
              const content: Uint8Array[] = [];
              for await (const chunk of input.content()) content.push(chunk);
              mkdirSync(dirname(path), { recursive: true });
              writeFileSync(path, Buffer.concat(content));
              const identity = (file: string) => {
                const info = statSync(file, { bigint: true });
                return { device: String(info.dev), inode: String(info.ino) };
              };
              return { rootIdentity: identity(root), fileIdentity: identity(path) };
            },
          },
    extensions: [
      createTaskExtension({
        roles: [{ id: 'explore', configurationId: 'explore', description: 'Read-only review' }],
        presets: ['explore'],
      }),
    ],
    compressor: {
      id: 'edit-fixture',
      version: '1',
      async prepare() {
        return { instructions: 'TEST EDIT SUMMARY', snapshot: {} };
      },
      async shouldCompress(input) {
        if (automaticDone || !input.messages.some((row) => row.content === 'Automatic target'))
          return false;
        automaticDone = true;
        return true;
      },
      async validateSummary() {
        return !rejectSummary;
      },
      async validateExpanded() {
        return canReset;
      },
    },
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'owned' };
      },
    },
    readMaxConcurrentSubagents: () => 4,
    resolveRunConfiguration: async ({ command }) => {
      if (command.id === 'edit-model-unavailable') {
        await editPreparation.promise;
        throw new AgentError('model_unavailable');
      }
      const selection = command.request as Partial<MessageEditRequest>;
      return {
        model,
        modelId: selection.modelId ?? 'fixed',
        snapshot: { fixture: true, effort: selection.reasoningEffort ?? 'none' },
      };
    },
  });
  const service = await startService({
    runtime,
    profile: { dataRoot: profile.dataRoot, name: profile.profile, accessKey: storeId },
    buildId: 'message-edit-fixture',
    subjectId: 'owner',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      profile: service.bootstrap.profile,
      apiMajor: 1,
      requiredCapabilities: ['history', 'context', 'input_images'],
    },
  });
  const data = memoryPrivateData();
  const journalClient = new Proxy(client, {
    get(parent, property) {
      if (property === 'getView')
        return () => Promise.reject(new ClientError('response_too_large'));
      const value = Reflect.get(parent, property);
      return typeof value === 'function' ? value.bind(parent) : value;
    },
  });
  const noAttachmentTransport = new Proxy(client, {
    get(parent, property) {
      if (
        ['readArtifact', 'uploadInputImage', 'uploadInputFile', 'prepareWorkingInputs'].includes(
          String(property),
        )
      )
        return () => {
          throw Error('desktop_attachment_transport_used');
        };
      return Reflect.get(parent, property);
    },
  });
  const editor = new NativeMessageEdit(
    noAttachmentTransport,
    () => new NativeCallerJournal(journalClient, data),
  );
  const settle = async (sessionId: string, commandId: string) => {
    const deadline = Date.now() + 8000;
    do {
      const view = await client.getView(sessionId);
      if (view.runs.some((run) => run.originCommandId === commandId && !run.isActive)) return view;
      await Bun.sleep(5);
    } while (Date.now() < deadline);
    throw Error('message_edit_reply_timeout');
  };
  try {
    await client.connect();
    await client.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'Workspace',
    });
    await client.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 'source',
      workspaceId: 'w',
      title: 'History',
    });
    const file = join(root, 'preserved.txt');
    writeFileSync(file, 'keep the workspace');
    const selected = (sessionId = 'source') => client.getContext(sessionId, { storeId });
    const startCompaction = async (commandId: string) => {
      const source = await client.getView('source');
      return client.compressContext('source', {
        expectedStoreId: storeId,
        expectedContextSelectionId: source.session.contextSelectionId,
        commandId,
      });
    };
    const compact = async (commandId: string) => {
      await startCompaction(commandId);
      const settled = await settle('source', commandId);
      expect(settled.runs.find((run) => run.originCommandId === commandId)?.status).toBe(
        'completed',
      );
      return (await selected()).compression!;
    };
    const work = async (commandId: string, content: string) => {
      await client.startRun('source', {
        kind: 'run.start',
        expectedStoreId: storeId,
        commandId,
        content,
      });
      return settle('source', commandId);
    };
    await work('seed', 'Exact prefix');
    await work('first', 'Earlier turn');
    const firstCompression = await compact('compact-first');
    const pixels =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKZkAAAAASUVORK5CYII=';
    const image = await client.uploadInputImage('source', {
      expectedStoreId: storeId,
      id: 'image',
      name: 'original.png',
      mediaType: 'image/png',
      data: pixels,
    });
    await client.startRun('source', {
      kind: 'run.start',
      expectedStoreId: storeId,
      commandId: 'second',
      content: 'Original question',
      images: [image],
    });
    await settle('source', 'second');
    const secondCompression = await compact('compact-second');
    await work('after-second', 'After second');

    rejectSummary = true;
    await startCompaction('failed-compaction');
    const failed = await settle('source', 'failed-compaction');
    rejectSummary = false;
    expect(failed.runs.find((run) => run.originCommandId === 'failed-compaction')).toMatchObject({
      status: 'failed',
      reason: 'compression_not_reducible',
    });
    expect((await selected()).compression?.id).toBe(secondCompression.id);

    abortableSummary = true;
    await startCompaction('cancelled-compaction');
    await Promise.race([
      summaryEntered.promise,
      settle('source', 'cancelled-compaction').then(() => {
        throw Error('compression finished before reaching the cancellation barrier');
      }),
    ]);
    const busy = await client.getView('source');
    const busyTarget = (await client.listMessages('source')).find(
      (row) => row.content === 'After second',
    )!;
    const sessionsWhileBusy = (await client.listSessions()).map((session) => session.id);
    const requestsWhileBusy = requests.length;
    expect(
      await editor.send(
        { ...request, commandId: 'edit-while-compressing', messageId: busyTarget.id },
        busyTarget,
        busy,
        () => {},
      ),
    ).toMatchObject({ phase: 'failed', error: 'context_execution_unsettled' });
    expect((await client.listSessions()).map((session) => session.id)).toEqual(sessionsWhileBusy);
    expect(data.callers().map(({ phase }) => phase)).toEqual(['rejected']);
    expect(requests).toHaveLength(requestsWhileBusy);
    const active = busy.runs.find((run) => run.originCommandId === 'cancelled-compaction')!;
    await client.cancelRun('source', {
      kind: 'run.cancel',
      expectedStoreId: storeId,
      commandId: 'cancel',
      runId: active.id,
    });
    summaryReleased.resolve();
    const cancelled = await settle('source', 'cancelled-compaction');
    abortableSummary = false;
    expect(cancelled.runs.find((run) => run.id === active.id)?.status).toBe('cancelled');
    expect((await selected()).compression?.id).toBe(secondCompression.id);
    await work('after-cancel', 'After cancelled attempt');

    const resetCompression = (commandId: string) =>
      client.resetCompressionContext('source', {
        expectedStoreId: storeId,
        expectedContextSelectionId: cancelled.session.contextSelectionId,
        expectedCompressionId: secondCompression.id,
        commandId,
      });
    await resetCompression('refused-reset');
    const refusedReset = await settle('source', 'refused-reset');
    expect(refusedReset.runs.find((run) => run.originCommandId === 'refused-reset')).toMatchObject({
      status: 'failed',
      reason: 'compression_reset_unsafe',
    });
    expect((await selected()).compression?.id).toBe(secondCompression.id);
    await work('after-refused-reset', 'After refused reset');
    canReset = true;
    await resetCompression('reset');
    const reset = await settle('source', 'reset');
    expect(reset.runs.find((run) => run.originCommandId === 'reset')?.status).toBe('completed');
    const resetRuns = [reset, await client.getSessionState('source')];
    for (const view of resetRuns)
      expect(
        view.runs.filter((run) => run.compressionReset).map((run) => run.originCommandId),
      ).toEqual(['refused-reset', 'reset']);
    const completedReset = reset.runs.find((run) => run.originCommandId === 'reset')!;
    expect((await client.getRun(completedReset.id)).compressionReset).toBe(true);
    expect((await selected()).compression).toBeUndefined();

    await work('automatic', 'Automatic target');
    const automatic = (await selected()).compression!;
    expect(automatic.trigger).toBe('automatic');
    await work('after-automatic', 'After automatic');

    const original = await client.getView('source');
    const before = await client.listMessages('source');
    const earlier = before.find((row) => row.content === 'Earlier turn')!;
    const message = before.find((row) => row.content === 'Original question')!;
    const afterSecond = before.find((row) => row.content === 'After second')!;
    const automaticTarget = before.find((row) => row.content === 'Automatic target')!;
    const directEdit = {
      expectedStoreId: storeId,
      commandId: 'tampered-edit',
      kind: 'run.start' as const,
      content: 'Rejected replacement',
      edit: {
        messageId: message.id,
        seq: message.seq,
        expectedContextSelectionId: original.session.contextSelectionId,
        expectedHighWaterSeq: original.session.nextSeq,
      },
    };
    await expect(client.startRun('source', directEdit)).rejects.toMatchObject({
      code: 'invalid_input_request',
    });
    await expect(
      client.startRun('source', {
        ...directEdit,
        images: message.images,
        files: [{ name: 'extra.txt', uri: 'file:///fixture/extra.txt' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_input_request' });
    const replyTarget = before.find((row) => row.role === 'assistant')!;
    await expect(
      client.startRun('source', {
        ...directEdit,
        edit: { ...directEdit.edit, messageId: replyTarget.id, seq: replyTarget.seq },
      }),
    ).rejects.toMatchObject({ code: 'context_boundary_invalid' });
    await expect(
      client.startRun('source', {
        ...directEdit,
        edit: { ...directEdit.edit, expectedHighWaterSeq: '0' },
      }),
    ).rejects.toMatchObject({ code: 'context_selection_changed' });
    const fault = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    try {
      fault.exec(`CREATE TRIGGER reject_edit_intake BEFORE INSERT ON command
        WHEN NEW.id='fault-edit-intake'
        BEGIN SELECT RAISE(ABORT,'injected edit intake failure'); END`);
      await expect(
        client.startRun('source', {
          ...directEdit,
          commandId: 'fault-edit-intake',
          images: message.images,
        }),
      ).rejects.toBeInstanceOf(ClientError);
      expect(await store.getCommand('fault-edit-intake')).toBeNull();
    } finally {
      fault.exec('DROP TRIGGER IF EXISTS reject_edit_intake');
      fault.close();
    }
    expect(await client.listMessages('source')).toEqual(before);
    expect((await client.getSessionState('source')).session.contextSelectionId).toBe(
      original.session.contextSelectionId,
    );
    const modelFailure = await client.startRun('source', {
      ...directEdit,
      commandId: 'edit-model-unavailable',
      images: message.images,
    });
    expect(modelFailure.status).toBe('accepted');
    expect(await client.listMessages('source')).toEqual(before);
    expect((await client.getSessionState('source')).session.contextSelectionId).toBe(
      original.session.contextSelectionId,
    );
    editPreparation.resolve();
    const rejectedModel = await runtime.waitForCommand(modelFailure.id, { timeoutMs: 5000 });
    expect(rejectedModel).toMatchObject({
      status: 'rejected',
      receipt: { reason: 'model_unavailable' },
    });
    expect(await client.listMessages('source')).toEqual(before);
    expect((await client.getSessionState('source')).session.contextSelectionId).toBe(
      original.session.contextSelectionId,
    );
    const beforeApplication = await client.getSessionState('source');
    const failedWrite = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    try {
      failedWrite.exec(`CREATE TRIGGER reject_edit_message BEFORE INSERT ON message
        WHEN json_extract(NEW.source_json,'$.originCommandId')='fault-edit-application'
        BEGIN SELECT RAISE(ABORT,'injected replacement write failure'); END`);
      const application = await client.startRun('source', {
        ...directEdit,
        commandId: 'fault-edit-application',
        edit: { ...directEdit.edit, expectedHighWaterSeq: beforeApplication.session.nextSeq },
        images: message.images,
      });
      expect((await runtime.waitForCommand(application.id, { timeoutMs: 5000 })).status).toBe(
        'rejected',
      );
      expect(await client.listMessages('source')).toEqual(before);
      expect((await client.getSessionState('source')).session.contextSelectionId).toBe(
        beforeApplication.session.contextSelectionId,
      );
    } finally {
      failedWrite.exec('DROP TRIGGER IF EXISTS reject_edit_message');
      failedWrite.close();
    }
    expect(editableUserMessage(message)).toBe(true);
    expect(BigInt(firstCompression.coveredThroughSeq) >= BigInt(earlier.seq)).toBe(true);
    expect(BigInt(firstCompression.publishedSeq) < BigInt(message.seq)).toBe(true);
    expect(BigInt(secondCompression.coveredThroughSeq) >= BigInt(message.seq)).toBe(true);
    expect(BigInt(secondCompression.publishedSeq) < BigInt(afterSecond.seq)).toBe(true);
    expect(BigInt(automatic.coveredThroughSeq) >= BigInt(automaticTarget.seq)).toBe(true);
    expect(
      (await client.getContext('source', { storeId, upperSeq: message.seq })).messages.map(
        (row) => row.id,
      ),
    ).toEqual([message.id]);
    const cases: { target: string; point?: CompressionRecord; assistants: string[] }[] = [
      { target: 'Exact prefix', assistants: [] },
      { target: 'Earlier turn', assistants: ['Exact prefix'] },
      { target: 'Original question', point: firstCompression, assistants: [] },
      { target: 'After second', point: secondCompression, assistants: [] },
      { target: 'After cancelled attempt', point: secondCompression, assistants: ['After second'] },
      {
        target: 'After refused reset',
        point: secondCompression,
        assistants: ['After second', 'After cancelled attempt'],
      },
      {
        target: 'Automatic target',
        assistants: [
          'Exact prefix',
          'Earlier turn',
          'Original question',
          'After second',
          'After cancelled attempt',
          'After refused reset',
        ],
      },
      { target: 'After automatic', point: automatic, assistants: ['Automatic target'] },
    ];
    for (const [index, { target, point, assistants }] of cases.entries()) {
      // Start each independent cut from a copy of the same completed history.
      const caseId = `case-${index}`;
      await client.forkSession('source', {
        expectedStoreId: storeId,
        expectedContextSelectionId: original.session.contextSelectionId,
        commandId: `fixture-${caseId}`,
        newSessionId: caseId,
        title: caseId,
      });
      const view = await client.getView(caseId);
      const originalMessage = view.messages.find(
        (row) => row.role === 'user' && row.content === target,
      )!;
      const replacement = `Revised ${target}`;
      const count = requests.length;
      const result = await editor.send(
        {
          ...request,
          sessionId: caseId,
          commandId: `edit-${originalMessage.seq}`,
          messageId: originalMessage.id,
          content: replacement,
        },
        originalMessage,
        view,
        () => {},
      );
      expect(result).toMatchObject({ phase: 'applied', sessionId: caseId });
      const branchId = result.sessionId!;
      const input = data.callers().find((entry) => entry.intent.scope.sessionId === branchId)!
        .intent.request;
      if (input.kind !== 'run.start') throw Error('missing_edit_request');
      expect(input).toMatchObject({
        modelId: request.modelId,
        reasoningEffort: request.reasoningEffort,
      });
      await settle(branchId, input.commandId);
      expect(await client.startRun(branchId, input)).toMatchObject({ id: input.commandId });
      await expect(
        client.startRun(branchId, { ...input, content: 'Wrong retry body' }),
      ).rejects.toMatchObject({ code: 'command_conflict' });
      expect(requests).toHaveLength(count + 1);
      const branch = await client.listMessages(branchId);
      expect(branch.filter((row) => row.role === 'user').map((row) => row.content)).toEqual([
        ...before
          .filter((row) => row.role === 'user' && BigInt(row.seq) < BigInt(originalMessage.seq))
          .map((row) => row.content),
        replacement,
      ]);
      expect(branch.at(-1)).toMatchObject({
        role: 'assistant',
        content: `Reply to ${replacement}`,
      });
      if (target === 'Original question')
        expect(
          branch.find((row) => row.content === replacement)?.images?.[0]?.reference,
        ).toMatchObject({
          sessionId: branchId,
          hash: image.reference.hash,
        });
      expect((await selected(branchId)).compression?.originCompressionId).toBe(point?.id);
      const [execution] = (await store.listExecutions(branchId)).filter(
        (row) => row.kind === 'model',
      );
      const archived = await runtime.readModelInput({
        expectedStoreId: storeId,
        subjectId: 'owner',
        sessionId: branchId,
        executionId: execution!.id,
      });
      expect(archived.request.modelId).toBe(request.modelId);
      const messages = archived.request.messages;
      expect(messages.filter((row) => row.role === 'assistant').map((row) => row.content)).toEqual(
        assistants.map((text) => `Reply to ${text}`),
      );
      expect(messages.filter((row) => row.role === 'user' && row.content === target)).toHaveLength(
        0,
      );
      expect(
        messages.filter((row) => row.role === 'user' && row.content === replacement),
      ).toHaveLength(1);
      const summaries = messages.filter((row) => row.content.startsWith('Context summary'));
      if (point) {
        const saved = await runtime.readModelOutput({
          expectedStoreId: storeId,
          subjectId: 'owner',
          sessionId: 'source',
          executionId: point.modelExecutionId,
        });
        expect(summaries).toHaveLength(1);
        expect(summaries[0]?.content).toContain(saved.output.content);
      } else {
        expect(summaries).toHaveLength(0);
      }
      if (target === 'Original question') {
        expect(messages.at(-1)?.content).toContain('Child Agent concurrency limit: 4');
        expect(messages.find((row) => row.content === replacement)?.images).toHaveLength(1);
        const estimate = await client.getContextEstimate(branchId, {
          storeId,
          executionId: execution!.id,
          includeBreakdown: 'true',
        });
        const reply = { role: 'assistant' as const, content: branch.at(-1)!.content };
        expect(estimate.totalInputTokens).toBe(
          1 + estimateModelContext({ messages: [reply], tools: [] }).estimate.totalInputTokens,
        );
        expect(estimate).toMatchObject({
          source: 'reported_baseline',
          measuredInputTokens: 1,
          estimatedInputTokens: estimateModelContext({ messages: [reply], tools: [] }).estimate
            .totalInputTokens,
        });
        const {
          mcpTools,
          systemTools,
          systemPrompt,
          skills,
          messages: textTokens,
          projectFiles,
        } = estimate.breakdown!;
        expect(mcpTools + systemTools + systemPrompt + skills + textTokens + projectFiles).toBe(
          estimate.totalInputTokens,
        );
      }
      if (
        target === 'After second' ||
        target === 'After automatic' ||
        target === 'Automatic target'
      ) {
        const nestedCase = cases.find(
          (item) =>
            item.target ===
            (target === 'After automatic' ? 'Automatic target' : 'Original question'),
        )!;
        const chosen = branch.find((candidate) => candidate.content === nestedCase.target)!;
        expect(editableUserMessage(chosen)).toBe(true);
        const revised = `Nested ${target}: ${nestedCase.target}`;
        const nested = await editor.send(
          {
            ...request,
            sessionId: branchId,
            commandId: `nested-${caseId}`,
            messageId: chosen.id,
            content: revised,
          },
          chosen,
          await client.getView(branchId),
          () => {},
        );
        expect(nested).toMatchObject({ phase: 'applied', sessionId: caseId });
        const nestedId = nested.sessionId!;
        const nestedInput = data
          .callers()
          .find(
            ({ intent }) =>
              intent.scope.sessionId === nestedId &&
              intent.request.kind === 'run.start' &&
              intent.request.content === revised,
          )!.intent.request;
        await settle(nestedId, nestedInput.commandId);
        const state = await client.getSessionState(nestedId);
        expect(state.runs[0]).toMatchObject({
          originCommandId: input.commandId,
          transcriptExcluded: true,
        });
        expect((await selected(nestedId)).compression?.originCompressionId).toBe(
          nestedCase.point?.id,
        );
        const nestedMessages = requests.at(-1)!.messages;
        expect(
          nestedMessages.filter((row) => row.role === 'assistant').map((row) => row.content),
        ).toEqual(nestedCase.assistants.map((text) => `Reply to ${text}`));
        expect(
          nestedMessages.filter((row) => row.content.startsWith('Context summary')),
        ).toHaveLength(nestedCase.point ? 1 : 0);
        const edit = nestedMessages.find((row) => row.role === 'user' && row.content === revised);
        expect(edit).toBeDefined();
        if (nestedCase.target === 'Original question') expect(edit?.images).toHaveLength(1);
      }
    }
    expect((await selected()).compression?.id).toBe(automatic.id);
    expect(await client.listMessages('source')).toEqual(before);
    expect(readFileSync(file, 'utf8')).toBe('keep the workspace');
    // The intermediate branch inherits a point at its tip and then resets it locally.
    const fork = async (from: string, to: string, target?: Message) => {
      const view = await client.getView(from);
      const value = await client.forkSession(from, {
        commandId: `fork-${to}`,
        newSessionId: to,
        title: to,
        expectedStoreId: storeId,
        expectedContextSelectionId: view.session.contextSelectionId,
        ...(target ? { boundary: { messageId: target.id, seq: target.seq, before: true } } : {}),
      });
      if (target)
        expect((value.command.receipt as { sourceUpperSeq: string }).sourceUpperSeq).toBe(
          String(BigInt(target.seq) - 1n),
        );
      return (await selected(to)).compression;
    };
    const origin = (point?: CompressionRecord | null) => point?.originCompressionId;
    expect(
      origin(
        await fork(
          'source',
          'middle',
          (await client.listMessages('source')).find((row) => row.content === 'After second'),
        ),
      ),
    ).toBe(secondCompression.id);
    const middleContext = await selected('middle');
    const middleView = await client.getView('middle');
    await client.resetCompressionContext('middle', {
      expectedStoreId: storeId,
      expectedContextSelectionId: middleView.session.contextSelectionId,
      expectedCompressionId: middleContext.compression!.id,
      commandId: 'middle-reset',
    });
    const middleReset = await settle('middle', 'middle-reset');
    expect(middleReset.runs.find((run) => run.originCommandId === 'middle-reset')?.status).toBe(
      'completed',
    );
    expect(origin((await selected('middle')).compression)).toBeUndefined();
    const workOn = async (id: string, content: string, commandId = id + '-work') => {
      await client.startRun(id, {
        kind: 'run.start',
        expectedStoreId: storeId,
        commandId,
        content,
      });
      expect(
        (await settle(id, commandId)).runs.find((run) => run.originCommandId === commandId)?.status,
      ).toBe('completed');
      return (await client.listMessages(id)).find((row) => row.content === content)!;
    };
    const afterMiddleReset = await workOn('middle', 'BRANCH LOCAL AFTER RESET');
    expect(origin(await fork('middle', 'child'))).toBeUndefined();
    const childMessage = await workOn('child', 'CHILD ORIGINAL QUESTION');
    expect(origin(await fork('child', 'grandchild', childMessage))).toBeUndefined();
    const grandchildMessages = await client.listMessages('grandchild');
    const inheritedAfterReset = grandchildMessages.find((row) => row.seq === afterMiddleReset.seq)!;
    const inheritedBeforeReset = grandchildMessages.find(
      (row) => row.content === 'Original question',
    )!;
    expect(
      origin(await fork('grandchild', 'cut-after-reset', inheritedAfterReset)),
    ).toBeUndefined();
    expect(origin(await fork('grandchild', 'cut-before-reset', inheritedBeforeReset))).toBe(
      firstCompression.id,
    );
    await workOn('cut-before-reset', 'BEFORE BRANCH RESET VERIFICATION');
    expect(
      requests.at(-1)!.messages.filter((row) => row.content.startsWith('Context summary')),
    ).toHaveLength(1);
    expect(requests.at(-1)!.messages.filter((row) => row.role === 'assistant')).toHaveLength(0);
    await workOn('cut-after-reset', 'AFTER BRANCH RESET VERIFICATION');
    expect(
      requests.at(-1)!.messages.filter((row) => row.content.startsWith('Context summary')),
    ).toHaveLength(0);
    expect(
      requests
        .at(-1)!
        .messages.some(
          (row) => row.role === 'assistant' && row.content === 'Reply to Original question',
        ),
    ).toBe(true);
    const oldUpper = String(BigInt(inheritedBeforeReset.seq) - 1n);
    const [originalAtCut, inheritedAtCut, afterResetAtCut] = await Promise.all([
      client.getContext('source', { storeId, upperSeq: oldUpper }),
      client.getContext('grandchild', { storeId, upperSeq: oldUpper }),
      client.getContext('grandchild', {
        storeId,
        upperSeq: String(BigInt(inheritedAfterReset.seq) - 1n),
      }),
    ]);
    expect(originalAtCut.compression?.id).toBe(firstCompression.id);
    expect(inheritedAtCut.compression?.originCompressionId).toBe(firstCompression.id);
    expect(inheritedAtCut.messages.some((row) => row.content === 'Reply to Earlier turn')).toBe(
      false,
    );
    expect(afterResetAtCut.compression).toBeUndefined();
    expect(afterResetAtCut.messages.some((row) => row.content === 'Reply to Earlier turn')).toBe(
      true,
    );
    const beforeAnyPoint = (await client.listMessages('source')).find(
      (row) => row.content === 'Earlier turn',
    )!;
    expect(origin(await fork('source', 'early-fork', beforeAnyPoint))).toBeUndefined();
    let crossing: Message | undefined;
    for (let n = 0; n < 10; n++) {
      const response = await workOn('early-fork', `LOCAL RANGE ${n}`, `range-${n}`);
      if (BigInt(response.seq) > BigInt(firstCompression.publishedSeq) + 1n) {
        crossing = response;
        break;
      }
    }
    expect(crossing).toBeDefined();
    expect(origin(await fork('early-fork', 'overlap-cut', crossing))).toBeUndefined();

    const fileBytes = Buffer.from('immutable managed file');
    const managed = await client.uploadInputFile(
      'source',
      {
        expectedStoreId: storeId,
        id: 'edit-managed-file',
        name: 'original.txt',
        mediaType: 'text/plain',
        size: String(fileBytes.byteLength),
        hash: new Bun.CryptoHasher('sha256').update(fileBytes).digest('hex'),
      },
      fileBytes,
    );
    await client.prepareWorkingInputs({
      expectedStoreId: storeId,
      targetSessionId: 'source',
      commandId: 'mixed-source',
      files: [managed],
    });
    await client.startRun('source', {
      kind: 'run.start',
      expectedStoreId: storeId,
      commandId: 'mixed-source',
      content: 'Mixed attachments',
      images: [image, { ...image, name: 'second.png' }],
      files: [managed],
    });
    await settle('source', 'mixed-source');
    await fork('source', 'mixed-parent');
    await fork('mixed-parent', 'mixed-child');
    await fork('mixed-parent', 'mixed-missing');
    const sendMixed = async (sessionId: string, commandId: string) => {
      const view = await client.getView(sessionId);
      const message = view.messages.find((row) => row.content === 'Mixed attachments')!;
      return editor.send(
        {
          ...request,
          sessionId,
          commandId,
          messageId: message.id,
          content: 'Mixed edited',
        },
        message,
        view,
        () => {},
      );
    };
    const mixed = await sendMixed('mixed-child', 'mixed-edit');
    expect(mixed).toMatchObject({ phase: 'applied', sessionId: 'mixed-child' });
    await settle('mixed-child', 'mixed-edit');
    const savedMixed = (await client.listMessages('mixed-child')).find(
      (row) => row.content === 'Mixed edited',
    )!;
    expect(
      savedMixed.images?.map(({ name, reference }) => [name, reference.hash, reference.sessionId]),
    ).toEqual([
      ['original.png', image.reference.hash, 'mixed-child'],
      ['second.png', image.reference.hash, 'mixed-child'],
    ]);
    expect(savedMixed.files?.[0]?.reference).toMatchObject({
      hash: managed.reference!.hash,
      sessionId: 'mixed-child',
    });
    expect(savedMixed.files?.[0]?.uri).toBe(managed.uri);
    const working = await store.getWorkingInput({
      expectedStoreId: storeId,
      sessionId: 'mixed-child',
      subjectId: 'owner',
      commandId: 'mixed-edit',
      importId: savedMixed.files![0]!.reference!.id.slice('input-file-'.length),
    });
    expect(working).toMatchObject({ state: 'bound', commandId: 'mixed-edit' });
    expect(readFileSync(join(root, working!.workingRelativePath))).toEqual(fileBytes);
    const beforeMissing = await client.getView('mixed-missing');
    unlinkSync(fileURLToPath(managed.uri));
    expect(await sendMixed('mixed-missing', 'missing-edit')).toMatchObject({
      phase: 'failed',
      error: 'message_edit_attachment_unavailable',
    });
    const afterMissing = await client.getView('mixed-missing');
    expect(afterMissing.session.contextSelectionId).toBe(beforeMissing.session.contextSelectionId);
    expect(afterMissing.messages).toEqual(beforeMissing.messages);
    expect(await store.getCommand('missing-edit')).toBeNull();
  } finally {
    summaryReleased.resolve();
    editPreparation.resolve();
    data.close();
    await service.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);
