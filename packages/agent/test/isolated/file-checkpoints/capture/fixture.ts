import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../../src';
import { createArtifactStore } from '../../../../src/artifacts';
import type { Extension, ReadContext } from '../../../../src/extensions';
import {
  createFileCheckpointing,
  createScopedFileCheckpointing,
  type FileCheckpointOptions,
} from '../../../../src/files';
import { semanticDigest } from '../../../../src/json';
import { createWorkspaceSerialLocks } from '../../../../src/resources';
import { openSqliteStore } from '../../../../src/sqlite';
import { presentedFileRead } from '../../../fixtures/presented-file-read';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export async function fixture(
  mode:
    | 'normal'
    | 'root-switch'
    | 'root-missing-proof'
    | 'root-wrong-proof'
    | 'nested-create'
    | 'legacy-write'
    | 'no-boundary'
    | 'after-fail'
    | 'after-cas'
    | 'capture-cancel'
    | 'restore-ask'
    | 'restore-seal'
    | 'restore-before-image-fail'
    | 'restore-after-ledger-fail'
    | 'lazy'
    | 'lazy-close' = 'normal',
) {
  const root = temporaryDirectory('kite-checkpoint-capture-');
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  const original = Buffer.from(`\uFEFF${'完整预像\r\n'.repeat(40000)}`);
  createPrivateText(join(workspace, 'original.txt'), original);
  const alternate = join(root, 'alternate');
  privateDirectory(alternate);
  const alternateOriginal = Buffer.from('alternate preimage\r\n');
  createPrivateText(join(alternate, 'original.txt'), alternateOriginal);
  let selectedRoot = workspace,
    rootEpoch = '0';
  const capturedRoots = new Map<
    string,
    { epoch: string; identity: { device: string; inode: string } }
  >();
  const executionRoot = () => {
    const stat = lstatSync(selectedRoot, { bigint: true });
    return { epoch: rootEpoch, identity: { device: String(stat.dev), inode: String(stat.ino) } };
  };
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore(profile);
  const artifacts = createArtifactStore({ profile, store });
  const locks = createWorkspaceSerialLocks(profile);
  const storeId = (await store.getMetadata()).storeId;
  let calls = 0;
  let captureEntered = false,
    releaseCapture!: () => void;
  const captureGate = new Promise<void>((resolve) => {
    releaseCapture = resolve;
  });
  const checkpointOptions: FileCheckpointOptions = {
    workspace: { id: 'w', root: workspace },
    protectedPaths: [],
    maxBytes: 2 * 1024 * 1024,
    ...(mode === 'no-boundary'
      ? {}
      : {
          async readBoundary(context, actual) {
            const session = await store.getSession(context.sessionId),
              run = await store.getRun(actual.runId!);
            const command = await store.getCommand(actual.originCommandId!);
            const page = await store.getSelectedContext({
              expectedStoreId: storeId,
              sessionId: 's',
              contextSelectionId: session!.contextSelectionId,
            });
            const message = page.messages.find(
              (message) => message.runId === run!.id && message.role === 'user',
            );
            if (
              session?.workspaceId !== 'w' ||
              !run ||
              run.sessionId !== session.id ||
              command?.subjectId !== 'owner' ||
              !message ||
              message.status !== 'complete'
            )
              throw new Error('actual boundary missing');
            const tool = await store.getExecution(actual.id);
            const modelExecutionId = (tool!.decisionSource as { modelExecutionId: string })
              .modelExecutionId;
            const snapshot = await runtime.readModelInput({
              expectedStoreId: storeId,
              sessionId: 's',
              subjectId: 'owner',
              executionId: modelExecutionId,
            });
            const before = page.messages
              .filter((row) => BigInt(row.seq) < BigInt(message.seq))
              .at(-1);
            capturedRoots.set(actual.id, executionRoot());
            return {
              boundary: {
                storeId,
                workspaceId: 'w',
                ...(mode === 'root-missing-proof'
                  ? {}
                  : {
                      executionRoot:
                        mode === 'root-wrong-proof'
                          ? { epoch: rootEpoch, identity: { device: '0', inode: '0' } }
                          : executionRoot(),
                    }),
                sessionId: 's',
                runId: run.id,
                contextSelectionId: page.selection.id,
                messageId: before?.id ?? null,
                messageSeq: before?.seq ?? '0',
                triggerMessageId: message.id,
                triggerSeq: message.seq,
              },
              modelExecutionId,
              modelInputHash: snapshot.bodyHash,
            };
          },
        }),
    async readSelectedLineage(context) {
      const session = await store.getSession(context.sessionId);
      const page = await store.getSelectedContext({
        expectedStoreId: storeId,
        sessionId: 's',
        contextSelectionId: session!.contextSelectionId,
        messageLimit: 200,
        sourceLimit: 100,
      });
      if (page.nextAfterSeq || page.nextAfterSourceId)
        throw new Error('fixture incomplete selection');
      return {
        storeId,
        workspaceId: 'w',
        sessionId: 's',
        contextSelectionId: page.selection.id,
        upperSeq: page.highWaterSeq,
        messages: page.messages.map((message) => ({ id: message.id, seq: message.seq })),
      };
    },
    async verifyCaptureSource(context, point, source) {
      const tool = await store.getExecution(source.executionId);
      if (
        JSON.stringify(capturedRoots.get(source.executionId)) !==
        JSON.stringify(point.boundary.executionRoot)
      )
        throw new Error('original root binding mismatch');
      const binding = tool!.decisionSource as { modelExecutionId: string };
      if (
        binding.modelExecutionId !== source.modelExecutionId ||
        tool!.runId !== point.boundary.runId ||
        tool!.sessionId !== context.sessionId
      )
        throw new Error('original model binding mismatch');
      const model = await store.getExecution(source.modelExecutionId);
      const snapshot = await runtime.readModelInput({
        expectedStoreId: storeId,
        sessionId: 's',
        subjectId: 'owner',
        executionId: source.modelExecutionId,
      });
      if (model?.status !== 'succeeded' || snapshot.bodyHash !== source.modelInputHash)
        throw new Error('original model hash mismatch');
    },
  };
  const checkpoint = createFileCheckpointing(checkpointOptions);
  let stage = 0,
    generation = 0;
  const model: ModelAdapter = {
    async *stream(request) {
      calls++;
      const checkMissing = generation > 1;
      if (stage === (checkMissing ? 6 : 5)) {
        yield finish;
        return;
      }
      const turn = stage++;
      if (checkMissing && turn === 4) {
        yield {
          type: 'tool_call',
          id: 'read-removed',
          name: 'read_file',
          arguments: JSON.stringify({ path: 'created-next.txt' }),
        };
        yield { ...finish, reason: 'tool_calls' };
        return;
      }
      if (mode === 'root-switch' && (turn === 2 || turn === 4)) {
        selectedRoot = turn === 2 ? alternate : workspace;
        rootEpoch = turn === 2 ? '1' : '2';
        checkpointOptions.workspace.root = selectedRoot;
      }
      if (turn === 0 || turn === 2) {
        yield {
          type: 'tool_call',
          id: `read-${turn}`,
          name: 'read_file',
          arguments: JSON.stringify({ path: 'original.txt' }),
        };
        yield { ...finish, reason: 'tool_calls' };
        return;
      }
      const step = turn === 1 ? 0 : turn === 3 ? 1 : 2;
      const feedback = request.messages.filter((message) => message.role === 'tool').at(-1);
      if (step !== 2) expect(presentedFileRead(feedback!.content)?.path).toBe('original.txt');
      if (checkMissing && step === 2)
        expect(feedback?.content).toBe('File does not exist: "created-next.txt".');
      const input =
        step === 2
          ? {
              path:
                mode === 'nested-create'
                  ? 'examples/nested/created'
                  : generation
                    ? 'created-next.txt'
                    : 'created',
              content: 'created\r\n',
            }
          : {
              path: 'original.txt',
              content: step === 0 ? 'middle\r\n' : generation ? 'next-last\r\n' : 'last\r\n',
            };
      yield {
        type: 'tool_call',
        id: `call-${step}`,
        name: 'write_file',
        // The first absolute and later relative paths must share one original checkpoint target.
        arguments: JSON.stringify(
          step === 0 ? { ...input, path: join(workspace, input.path) } : input,
        ),
      };
      yield { ...finish, reason: 'tool_calls' };
    },
  };
  let resolved = 0,
    closed = 0;
  const extension: { -readonly [K in keyof Extension]: Extension[K] } = [
    'lazy',
    'lazy-close',
    'root-switch',
  ].includes(mode)
    ? {
        ...createScopedFileCheckpointing(
          async () => {
            resolved++;
            const capability = createFileCheckpointing(checkpointOptions);
            const close = capability.close;
            capability.close = async () => {
              closed++;
              await close();
              if (mode === 'lazy-close' && resolved === 7)
                throw new Error('scoped close after confirmed physical restore');
            };
            return capability;
          },
          { includeTools: true },
        ),
      }
    : { ...checkpoint.extension };
  if (mode === 'legacy-write')
    extension.tools = extension.tools!.map((tool) =>
      tool.id === 'files.write' ? { ...tool, version: '2' } : tool,
    );
  if (mode === 'after-fail')
    extension.tools = extension.tools!.map((tool) =>
      tool.id === 'files.write'
        ? {
            ...tool,
            async execute(input, context) {
              const reader = context.getExecution;
              context.getExecution = async (id) => {
                // The failure must follow publication, not a particular count of proof reads.
                if (
                  id === context.executionId &&
                  readFileSync(join(workspace, 'original.txt'), 'utf8') === 'middle\r\n'
                )
                  throw new Error('actual after publication proof read fails');
                return reader(id);
              };
              return tool.execute(input, context);
            },
          }
        : tool,
    );
  if (mode === 'after-cas')
    extension.tools = extension.tools!.map((tool) =>
      tool.id === 'files.write'
        ? {
            ...tool,
            async execute(input, context) {
              const original = context.records.write;
              context.records.write = async (value) => {
                if (
                  value.contentType === 'builtin.files.checkpoint.file' &&
                  value.expectedRevision !== null
                ) {
                  const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
                  try {
                    db.run(
                      'UPDATE extension_record SET revision=revision+1 WHERE extension_id=? AND scope_id=? AND key=?',
                      ['builtin.files', 's', value.key],
                    );
                  } finally {
                    db.close();
                  }
                }
                return original(value);
              };
              return tool.execute(input, context);
            },
          }
        : tool,
    );
  extension.actions = [
    ...(extension.actions ?? []),
    {
      id: 'fixture.intent',
      version: '1',
      description: 'Fixture records blocked restore intent only',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['pointId', 'restoreId'],
        properties: { pointId: { type: 'string' }, restoreId: { type: 'string' } },
      },
      async prepare(input) {
        return input;
      },
      async execute(input, context) {
        const value = input as { pointId: string; restoreId: string };
        const record = await checkpoint.recordRestoreIntent(
          context,
          value.pointId,
          value.restoreId,
        );
        return { outcome: 'failed' as const, content: JSON.stringify(record.value) };
      },
    },
  ];
  if (mode === 'restore-seal')
    extension.actions = extension.actions!.map((action) =>
      action.id === 'files.checkpoint.restore'
        ? {
            ...action,
            async execute(prepared, context) {
              const original = context.records.write;
              context.records.write = async (value) => {
                const journal = value.value as { phase?: string; files?: { state: string }[] };
                if (
                  journal.phase === 'restoring' &&
                  journal.files?.some((file) => file.state === 'restored')
                ) {
                  const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
                  try {
                    db.run(
                      'UPDATE extension_record SET revision=revision+1 WHERE extension_id=? AND scope_id=? AND key=?',
                      ['builtin.files', 's', value.key],
                    );
                  } finally {
                    db.close();
                  }
                }
                return original(value);
              };
              return action.execute(prepared, context);
            },
          }
        : action,
    );
  if (mode === 'restore-before-image-fail') {
    let failBeforeImage = true;
    extension.actions = extension.actions!.map((action) =>
      action.id === 'files.checkpoint.restore'
        ? {
            ...action,
            async execute(prepared, context) {
              const publisher = context.artifacts!.publish;
              context.artifacts!.publish = async (input) => {
                if (failBeforeImage && input.mediaType === 'application/octet-stream') {
                  failBeforeImage = false;
                  throw new Error(
                    'fixture before-image publication unavailable before any file effect',
                  );
                }
                return publisher(input);
              };
              return action.execute(prepared, context);
            },
          }
        : action,
    );
  }
  if (mode === 'restore-after-ledger-fail') {
    extension.actions = extension.actions!.map((action) =>
      action.id === 'files.checkpoint.restore'
        ? {
            ...action,
            async execute(prepared, context) {
              const writer = context.records.write;
              let failAfterLedger = true;
              context.records.write = async (input) => {
                const record = await writer(input);
                if (
                  failAfterLedger &&
                  input.contentType === 'builtin.files.checkpoint.restore-effect'
                ) {
                  failAfterLedger = false;
                  throw new Error('fixture loses reply after pending effect ledger commit');
                }
                return record;
              };
              return action.execute(prepared, context);
            },
          }
        : action,
    );
  }
  const runtime = createRuntime({
    store,
    artifacts:
      mode === 'capture-cancel'
        ? {
            ...artifacts,
            async publish(input) {
              const reference = await artifacts.publish(input);
              if (input.mediaType === 'application/octet-stream') {
                captureEntered = true;
                await captureGate;
              }
              return reference;
            },
          }
        : artifacts,
    workspaceSerialLocks: locks,
    model,
    modelId: 'fixed',
    extensions: [extension],
    permissions: {
      async authorize(request) {
        if (
          request.definitionId === 'builtin.files/files.checkpoint.restore' &&
          [
            'restore-ask',
            'restore-seal',
            'restore-before-image-fail',
            'restore-after-ledger-fail',
            'lazy',
            'lazy-close',
          ].includes(mode)
        )
          return {
            allowed: false,
            revision: 'restore-ask-1',
            approval: { request: { title: 'Restore exact original checkpoint bytes' } },
          };
        return { allowed: true, revision: 'fixed' };
      },
    },
  });
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    rootUri: pathToFileURL(workspace).href,
    name: 'w',
  });
  await runtime.createSession({
    expectedStoreId: storeId,
    commandId: 'create',
    sessionId: 's',
    workspaceId: 'w',
    subjectId: 'owner',
    title: 's',
  });
  const read: ReadContext = {
    sessionId: 's',
    readExecutionGroupSafety: () =>
      store.readExecutionGroupSafety({
        expectedStoreId: storeId,
        sessionId: 's',
        subjectId: 'owner',
      }),
    getRun: (id) => store.getRun(id),
    getExecution: async (id) => {
      const execution = await store.getExecution(id);
      return execution
        ? { ...execution, inputDigest: await semanticDigest(execution.input) }
        : null;
    },
    records: {
      get: (key) => store.getExtensionRecord({ sessionId: 's', extensionId: 'builtin.files', key }),
      list: (options) =>
        store.listExtensionRecords({ sessionId: 's', extensionId: 'builtin.files', ...options }),
    },
    artifacts: {
      read: (ref) =>
        artifacts.read({
          expectedStoreId: storeId,
          subjectId: 'owner',
          sessionId: 's',
          refId: ref.id,
          scope: ref.scope!,
        }),
    },
  };
  return {
    root,
    workspace,
    alternate,
    alternateOriginal,
    setRoot(root: string, epoch: string) {
      selectedRoot = root;
      rootEpoch = epoch;
      checkpointOptions.workspace.root = root;
    },
    openCheckpoint(root: string) {
      return createFileCheckpointing({ ...checkpointOptions, workspace: { id: 'w', root } });
    },
    original,
    profile,
    store,
    artifacts,
    storeId,
    checkpoint,
    runtime,
    extension,
    get resolved() {
      return resolved;
    },
    get closed() {
      return closed;
    },
    read,
    get captureEntered() {
      return captureEntered;
    },
    releaseCapture,
    get calls() {
      return calls;
    },
    async runAgain(commandId = 'work-next') {
      generation++;
      stage = 0;
      await runtime.submitCommand({
        expectedStoreId: storeId,
        commandId,
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: '新任务：change next files' },
      });
      await runtime.waitForCommand(commandId);
    },
    async run() {
      await runtime.submitCommand({
        expectedStoreId: storeId,
        commandId: 'work',
        sessionId: 's',
        subjectId: 'owner',
        request: { kind: 'run.start', content: '新任务：change actual files' },
      });
      await runtime.waitForCommand('work');
    },
    async close() {
      releaseCapture();
      await runtime.close();
      await checkpoint.close();
      await artifacts.close();
      await locks.close();
      removeTemporaryDirectory(root);
    },
  };
}

export async function invokeRestore(
  f: Awaited<ReturnType<typeof fixture>>,
  checkpointId: string,
  commandId = 'restore',
  restoreId = 'restore-real',
) {
  return f.runtime.submitCommand({
    expectedStoreId: f.storeId,
    commandId,
    sessionId: 's',
    subjectId: 'owner',
    request: {
      kind: 'extension.invoke',
      extensionId: 'builtin.files',
      actionId: 'files.checkpoint.restore',
      definitionVersion: '1',
      input: { checkpointId, restoreId },
    },
  });
}
export async function restoreApproval(f: Awaited<ReturnType<typeof fixture>>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const page = await f.runtime.listInteractions({
      expectedStoreId: f.storeId,
      sessionId: 's',
      state: 'pending',
    });
    if (page.interactions[0]) return page.interactions[0];
    await Bun.sleep(10);
  }
  console.error(
    'restore Ask diagnostic',
    JSON.stringify({
      command: await f.store.getCommand('restore'),
      executions: (await f.store.listExecutions('s'))
        .filter((e) => e.originCommandId === 'restore')
        .map((e) => ({ id: e.id, status: e.status, result: e.result })),
      safety: await f.store.readExecutionGroupSafety({
        expectedStoreId: f.storeId,
        sessionId: 's',
        subjectId: 'owner',
      }),
    }),
  );
  throw new Error('actual restore Ask missing');
}
export async function approveRestore(
  f: Awaited<ReturnType<typeof fixture>>,
  record: Awaited<ReturnType<typeof restoreApproval>>,
) {
  await f.runtime.answerInteraction({
    expectedStoreId: f.storeId,
    commandId: `answer-${record.id}`,
    presentationSessionId: record.presentationSessionId,
    interactionId: record.id,
    expectedRevision: record.revision,
    subjectId: 'owner',
    answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
  });
}
export async function earliestPoint(f: Awaited<ReturnType<typeof fixture>>) {
  const points = await f.read.records.list({ contentType: 'builtin.files.checkpoint' });
  return points
    .map((point) => point.value as { id: string; boundary: { triggerSeq: string } })
    .sort((a, b) => (BigInt(a.boundary.triggerSeq) < BigInt(b.boundary.triggerSeq) ? -1 : 1))[0]!
    .id;
}
