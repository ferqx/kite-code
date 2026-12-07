// Isolated Native renderer artifact. Transport barriers and controls are test-only.
import type { Message, Run } from '@kite-ai/client';
import { createRoot } from 'react-dom/client';
import type { InputMetadata } from '../src/input';
import type { NativePendingAttachments } from '../src/input-images-bridge';
import { NativeDesktop } from '../src/native';
import type {
  NativeBridge,
  NativeCompressionSubmission,
  NativeConversationResult,
  NativeDraft,
  NativeRequest,
  NativeState,
} from '../src/native-bridge';
import type { NativePromptReference } from '../src/prompt-references-bridge';
import { backgroundItem } from './background-item.fixture';
import { historyIsolationFixture } from './history-isolation.fixture';
import { sessionSwitchBridge } from './session-switch-bridge.fixture';
import '../src/native-tailwind.css';
import '../src/native-startup.css';
import '@kite-ai/ui/desktop/style.css';

const transport = sessionSwitchBridge({ active: false, sameModel: true, cacheMetrics: false });
const sample =
  '# 标题\n\n**说明：**后续中文与 *斜体*、`code`。\n\n| 名称 | 值 |\n| :--- | ---: |\n| 表格 | 12 |\n\n> [!NOTE]\n> 共享公式 $E=mc^2$\n\n- 第一项\n- 第二项\n\n```typescript\nconst text = "雪🙂";\n```\n\n```mermaid\ngraph LR\nA --> B\n```\n\n[本地文件](src/a.ts)';
type FixtureDraft = Pick<NativeDraft, 'content' | 'revision' | 'consumedFrom'>;
const persisted = JSON.parse(sessionStorage.getItem('prompt-fixture-history') ?? 'null') as {
  epoch: number;
  sequence: number;
  histories: [string, Message[]][];
  runs: [string, Run[]][];
  submissions: InputMetadata[];
  drafts: [string, FixtureDraft][];
  posts: NativeRequest[];
} | null;
let epoch = persisted?.epoch ?? 0;
let sequence = persisted?.sequence ?? 0;
let pending: Extract<NativeRequest, { method: 'submit' | 'conversation.send' }> | undefined;
let pendingDraft: FixtureDraft | undefined;
let acknowledge: ((value: InputMetadata) => void) | undefined;
let acknowledgeFirst: ((value: NativeConversationResult) => void) | undefined;
let firstPreparation: NativeState['creationSubmissions'][number] | undefined;
let fileReadRevoked = false;
const withAttachments = new URLSearchParams(location.search).has('attachments');
const withReferences = new URLSearchParams(location.search).has('references');
const withCompression = new URLSearchParams(location.search).has('compression');
type FixtureCompressionResult = boolean | { code: string } | { error: string };
let finishCompression: ((result: FixtureCompressionResult) => void) | undefined;
let compressionProgress: NonNullable<NativeState['selection']>['compressionProgress'];
let compressionSubmission: NativeCompressionSubmission | undefined;
const deferredCompressionInputs: string[] = [];
const withPlanning = new URLSearchParams(location.search).has('plan');
const referenceReads: { sessionId: string; query: string }[] = [];
const heldReferenceReads = new Map<string, () => void>();
let nextHeldReferenceQuery: string | undefined = '';
let promptReferenceRevision = 0;
let referenceEntries: NativePromptReference[] = [
  {
    kind: 'file',
    id: 'README.md',
    name: 'README.md',
    detail: 'README.md',
    uri: 'file:///fixture/README.md',
  },
  {
    kind: 'file',
    id: 'docs/guide.md',
    name: 'guide.md',
    detail: 'docs/guide.md',
    uri: 'file:///fixture/docs/guide.md',
  },
  { kind: 'skill', id: 'computer-use', name: 'computer-use', source: 'builtin' },
  { kind: 'skill', id: 'office.docx', name: 'docx', source: 'builtin' },
  { kind: 'skill', id: 'office.pdf', name: 'pdf', source: 'builtin' },
  { kind: 'skill', id: 'office.pptx', name: 'pptx', source: 'builtin' },
  {
    kind: 'skill',
    id: 'office.xlsx',
    name: 'xlsx',
    source: 'builtin',
    detail: '创建和编辑 Excel 工作簿',
  },
  { kind: 'skill', id: 'user-skill.xlsx', name: 'xlsx', source: 'user', detail: '个人工作簿规范' },
  { kind: 'skill', id: 'code-simplification', name: 'code-simplification', source: 'workspace' },
  {
    kind: 'skill',
    id: 'document-before-commit',
    name: 'document-before-commit',
    source: 'workspace',
    detail: '在交付代码之前核对产品行为、技术边界及验证结果',
  },
  { kind: 'plugin', id: 'docs-provider', name: '文档插件', detail: '官方文档' },
  { kind: 'plugin', id: 'calendar-provider', name: '日历插件' },
  { kind: 'plugin', id: 'files-provider', name: '资料插件' },
  { kind: 'plugin', id: 'team-provider', name: '团队插件' },
  { kind: 'plugin', id: 'project-provider', name: '项目插件' },
];
const attachmentDrafts = new Map<string, NativePendingAttachments>(
  JSON.parse(sessionStorage.getItem('prompt-fixture-attachments') ?? 'null') ??
    ['a', 'new-conversation'].map((scope) => [
      scope,
      {
        kind: 'input.attachments',
        revision: 1,
        attachments: [
          {
            id: `file-${scope}`,
            kind: 'reference',
            name: '原草稿附件.pdf',
            uri: 'file:///fixture/original.pdf',
            state: 'ready',
          },
        ],
      },
    ]),
);
const histories = new Map<string, Message[]>(
  persisted?.histories ?? [
    ['a', []],
    ['b', []],
  ],
);
const runs = new Map<string, Run[]>(
  persisted?.runs ?? [
    ['a', []],
    ['b', []],
  ],
);
if (withCompression && !persisted) {
  const original = {
    ...backgroundItem().run!,
    id: 'original-turn',
    sessionId: 'a',
    status: 'completed' as const,
    isActive: false,
    createdAt: Date.now() - 1000,
    finishedAt: Date.now(),
    configuration: {
      modelId: 'model-a',
      snapshot: {
        version: 1 as const,
        digest: 'a'.repeat(64),
        configuration: {
          models: [{ id: 'model-a', provider: 'compatible', protocol: 'chat-completions' }],
        },
      },
    },
  };
  runs.set('a', [original]);
  histories.set('a', [
    {
      id: 'original-input',
      sessionId: 'a',
      runId: original.id,
      role: 'user',
      status: 'complete',
      seq: '1',
      content: '原始问题',
      createdAt: original.createdAt,
    },
    {
      id: 'original-reply',
      sessionId: 'a',
      runId: original.id,
      role: 'assistant',
      status: 'complete',
      seq: '2',
      content: '原始回复',
      createdAt: original.finishedAt,
    },
  ]);
}
const historyIsolation = new URLSearchParams(location.search).has('history-isolation')
  ? historyIsolationFixture(histories, runs)
  : undefined;
const submissions: InputMetadata[] = persisted?.submissions ?? [];
const drafts = new Map<string, FixtureDraft>(
  persisted?.drafts ?? [
    ['a', { content: sample, revision: 1 }],
    ['b', { content: '另一会话草稿', revision: 1 }],
  ],
);
const posts: NativeRequest[] = persisted?.posts ?? [];
for (const id of histories.keys()) if (!['a', 'b'].includes(id)) transport.registerSession(id);
const pendingSessionId = () => {
  if (!pending) throw Error('no_pending_prompt');
  return pending.method === 'conversation.send' ? pending.creation.sessionId : pending.sessionId;
};
function persist() {
  sessionStorage.setItem(
    'prompt-fixture-history',
    JSON.stringify({
      epoch,
      sequence,
      histories: [...histories],
      runs: [...runs],
      submissions,
      drafts: [...drafts],
      posts,
    }),
  );
}
const bridge: NativeBridge = {
  ...transport.bridge,
  async request(request) {
    if (withCompression && request.method === 'input.queue.read') {
      const current = await transport.bridge.request({
        method: 'state',
        generation: request.generation,
      });
      if (!current || !('selection' in current) || !current.selection)
        throw Error('missing_selection');
      const { storeId, session } = current.selection;
      return {
        kind: 'input.queue.observation',
        scope: {
          generation: request.generation,
          viewSelection: request.viewSelection,
          historyEpoch: request.historyEpoch,
          storeId,
          sessionId: session.id,
          workspaceId: session.workspaceId,
        },
        readId: request.readId,
        observationId: 1,
        revision: '1',
        entries:
          compressionProgress && session.id === 'a'
            ? [
                {
                  id: 'queued-compression',
                  text: '压缩后处理这条引导',
                  editable: true,
                  steerable: true,
                },
              ]
            : [],
        submissions: [],
      };
    }
    if (withCompression && request.method === 'input.queue.close') return null;
    if (withCompression && request.method === 'input.queue.steer') {
      if (
        !request.defer ||
        !compressionProgress ||
        request.targetCommandId !== 'queued-compression'
      )
        throw Error('fixture_expected_deferred_guidance');
      deferredCompressionInputs.push(request.targetCommandId);
      return { kind: 'input.queue.deferred', targetCommandId: request.targetCommandId };
    }
    if (withCompression && request.method === 'context.compressCurrent') {
      posts.push(request);
      persist();
      const result = await new Promise<FixtureCompressionResult>((resolve) => {
        finishCompression = resolve;
      });
      if (result === false) throw Error('network_outcome_unknown');
      if (typeof result === 'object' && 'error' in result) throw Error(result.error);
      return {
        id: request.commandId ?? `compress-${request.sessionId}`,
        sessionId: request.sessionId,
        originStoreId: 'store',
        kind: 'context.compress',
        status: result === true ? 'accepted' : 'rejected',
        receipt: result === true ? null : result,
        cancelRequestedAt: null,
      };
    }
    if (request.method === 'settings.general.shell.read')
      return {
        kind: 'settings.general.shell',
        storeId: 'store',
        preference: 'powershell',
        automatic: 'powershell',
        gitBashAvailable: false,
        powerShellAvailable: true,
        powerShellVersion: null,
        powerShell7Version: null,
      };
    if (withReferences && request.method === 'input.references.resolve') {
      const available = new Set(referenceEntries.map(({ kind, id }) => `${kind}:${id}`));
      return {
        kind: 'input.references.resolve',
        unavailableIds: request.ids.filter((id) => !available.has(id)),
      };
    }
    if (withReferences && request.method === 'input.references.search') {
      referenceReads.push({ sessionId: request.sessionId, query: request.query });
      if (nextHeldReferenceQuery === request.query) {
        nextHeldReferenceQuery = undefined;
        await new Promise<void>((resolve) => {
          heldReferenceReads.set(request.query, resolve);
        });
      }
      return {
        kind: 'input.references.search',
        entries: referenceEntries
          .filter((entry) => entry.id.includes(request.query))
          .map((entry) =>
            request.sessionId === 'b' && entry.id === 'README.md'
              ? { ...entry, name: 'Session B README.md' }
              : entry,
          ),
      };
    }
    if (withAttachments && request.method === 'input.attachments.read')
      return (
        attachmentDrafts.get(request.sessionId) ?? {
          kind: 'input.attachments',
          revision: 0,
          attachments: [],
        }
      );
    if (historyIsolation) {
      if (request.method === 'select') historyIsolation.activate();
      if (request.method === 'messages') return historyIsolation.readMessages(request);
      if (request.method === 'outputs.sources')
        return { kind: 'outputs.sources', scope: request.scope, sources: [] };
      if (request.method === 'outputs.query') return historyIsolation.readOutputs(request);
      if (request.method === 'fileTargets.list') {
        const observation = await historyIsolation.readFileTargets();
        const result = await transport.bridge.request(request);
        if (result && 'kind' in result && result.kind === 'fileTargets.page' && 'entries' in result)
          return {
            ...result,
            entries: request.messageIds
              .filter((id) => id.startsWith('old-tool-'))
              .map((id) => ({
                messageId: id,
                changeId: observation ? `target-${id}-${observation}` : `target-${id}`,
                ...(id === 'old-tool-edit'
                  ? { path: '原差异.md', operation: 'edit' as const, preview: 'available' as const }
                  : {
                      path: `原档-${id.slice('old-tool-'.length)}.md`,
                      operation: 'read' as const,
                      preview: 'unavailable' as const,
                    }),
                openable: true,
              })),
          };
        return result;
      }
      if (request.method === 'fileChanges.detail')
        return historyIsolation.readDiff(request.changeId);
      if (request.method === 'fileChanges.open') {
        historyIsolation.targetOpens.push(request.changeId);
        return null;
      }
      if (request.method === 'toolMessages.list') {
        const result = await transport.bridge.request(request);
        if (
          result &&
          'kind' in result &&
          result.kind === 'toolMessages.page' &&
          'entries' in result
        )
          return {
            ...result,
            entries: request.messageIds
              .filter((id) => id.startsWith('old-tool-'))
              .map((messageId) => ({
                messageId,
                executionId: messageId.replace('old-tool', 'old-exe'),
                definitionId: messageId === 'old-tool-edit' ? 'files.edit' : 'files.read',
                definitionVersion: messageId === 'old-tool-edit' ? '2' : '4',
                status: 'succeeded' as const,
                resultRevision: '1',
                target:
                  messageId === 'old-tool-edit'
                    ? '原差异.md'
                    : `原档-${messageId.slice('old-tool-'.length)}.md`,
              })),
          };
        return result;
      }
    }
    if (request.method === 'submit') {
      posts.push(request);
      persist();
      pending = request;
      pendingDraft = drafts.get(request.sessionId);
      return new Promise<InputMetadata>((resolve) => {
        acknowledge = resolve;
      });
    }
    if (request.method === 'conversation.send') {
      posts.push(request);
      pending = request;
      histories.set(request.creation.sessionId, []);
      runs.set(request.creation.sessionId, []);
      pendingDraft = { content: request.intent.content, revision: 1 };
      drafts.set(request.creation.sessionId, pendingDraft);
      persist();
      return new Promise<NativeConversationResult>((resolve) => {
        acknowledgeFirst = resolve;
      });
    }
    if (request.method === 'lookupInput')
      return submissions.find((entry) => entry.intent.commandId === request.commandId) ?? null;
    if (request.method === 'draft.read' || request.method === 'draft.write') {
      let saved = drafts.get(request.sessionId) ?? { content: '', revision: 1 };
      if (request.method === 'draft.write') {
        if (saved.revision !== request.revision) throw Error('draft_revision_conflict');
        saved = { content: request.content, revision: saved.revision + 1 };
        drafts.set(request.sessionId, saved);
        persist();
      }
      return {
        id: request.sessionId,
        storeId: 'store',
        workspaceId: request.sessionId === 'new-conversation' ? 'new-conversation' : 'w',
        rootSessionId: request.sessionId,
        ...saved,
      };
    }
    if (request.method === 'messages')
      return {
        messages: histories
          .get(request.sessionId)!
          .filter(
            (message) =>
              BigInt(message.seq) > BigInt(request.afterSeq ?? '0') &&
              BigInt(message.seq) <= BigInt(request.upperSeq!),
          ),
        nextAfterSeq: null,
        highWaterSeq: request.upperSeq!,
      };
    if (request.method === 'background.open') return null;
    let result = await transport.bridge.request(request);
    if (request.method === 'state' && result && 'generation' in result && firstPreparation) {
      const directory = await transport.bridge.request({
        method: 'directory',
        generation: result.generation,
      });
      if (directory && 'workspaces' in directory && 'sessions' in directory)
        result = { ...result, directory, creationSubmissions: [firstPreparation] };
    }
    if (
      withCompression &&
      request.method === 'directory' &&
      result &&
      'workspaces' in result &&
      'sessions' in result
    ) {
      return {
        ...result,
        sessions: result.sessions.map((session) => ({
          ...session,
          activity: { run: null, queued: false, pendingInteractions: 0, updatedAt: null },
        })),
      };
    }
    if (
      (request.method === 'attach' || request.method === 'state' || request.method === 'select') &&
      result &&
      'generation' in result &&
      result.selection
    ) {
      const id = result.selection.session.id;
      const observedCompression =
        withCompression && (compressionSubmission?.sessionId === id || !!compressionProgress);
      const active = withPlanning ? runs.get(id)?.find((run) => run.isActive) : undefined;
      return {
        ...result,
        historyEpoch: historyIsolation ? 0 : epoch,
        ...(observedCompression && {
          executionObservation: {
            generation: result.generation,
            storeId: result.selection.storeId,
            sessionId: id,
            workspaceId: result.selection.session.workspaceId,
            viewSelection: result.selection.viewSelection ?? result.selection.viewGeneration,
            historyEpoch: epoch,
            observedCursor: String(epoch),
            phase: 'fresh',
            session: result.selection.session,
            runs: runs.get(id)!,
            executions: [],
            compressionProgress,
          },
        }),
        ...(withReferences && { promptReferenceRevision }),
        ...(compressionSubmission && { compressionSubmissions: [compressionSubmission] }),
        ...(withAttachments && { pendingAttachmentDrafts: true }),
        ...(historyIsolation && { outputFilesDisplay: historyIsolation.display(id) }),
        inputSubmissions: [...submissions],
        creationSubmissions: firstPreparation ? [firstPreparation] : result.creationSubmissions,
        selection: {
          ...result.selection,
          ...(withCompression && {
            canReadContext: true,
            canReadInputQueue: true,
            compressionProgress: id === 'a' ? compressionProgress : undefined,
            compressionMessages: histories.get(id)?.filter((message) => message.compression),
          }),
          ...(active && {
            activeCommand: {
              id: active.originCommandId,
              kind: 'run.start',
              sessionId: id,
              originStoreId: 'store',
              status: 'applied',
              receipt: null,
              cancelRequestedAt: null,
            },
          }),
          ...(historyIsolation && {
            viewSelection:
              (result.selection.viewSelection ?? result.selection.viewGeneration) +
              historyIsolation.selectionOffset(),
          }),
          ...(historyIsolation && fileReadRevoked && { permissionUnavailable: true }),
          runs: historyIsolation ? structuredClone(runs.get(id)!) : runs.get(id)!,
          ...historyIsolation?.cursor(),
          session: {
            ...result.selection.session,
            ...(withPlanning && { contextSelectionId: `plan-context-${id}` }),
            nextSeq: String(
              (histories.get(id)!.at(-1)?.seq ? Number(histories.get(id)!.at(-1)!.seq) : 0) + 1,
            ),
          },
        },
      } satisfies NativeState;
    }
    return result;
  },
};
function metadata(phase: InputMetadata['phase']): InputMetadata {
  if (!pending) throw Error('no_pending_prompt');
  return {
    sessionId: pendingSessionId(),
    intent: {
      kind: pending.intent.kind,
      expectedStoreId: 'store',
      commandId: pending.intent.commandId,
    },
    phase,
  };
}
const root = createRoot(document.getElementById('root')!);
Object.defineProperty(window, 'kiteNative', { value: bridge });
document.documentElement.dataset.platform = 'windows';
document.documentElement.dataset.nativeWindow = 'true';
const mount = () => root.render(<NativeDesktop nativeWindow />);
const control = {
  sample,
  posts,
  deferredCompressionInputs,
  settleCompression(result: FixtureCompressionResult) {
    const finish = finishCompression;
    finishCompression = undefined;
    finish?.(result);
  },
  rejectAcceptedCompression(reason: string) {
    const request = posts.at(-1);
    if (request?.method !== 'context.compressCurrent' || !request.commandId)
      throw Error('missing_compression_intent');
    const { commandId, sessionId } = request;
    compressionSubmission = {
      kind: 'compress',
      sessionId,
      rootSessionId: sessionId,
      phase: 'failed',
      intent: {
        expectedStoreId: 'store',
        commandId,
        expectedContextSelectionId: 'context-a',
        expectedCompressionId: 'compression-record',
        focusBytes: 0,
        focusHash: '',
      },
      command: {
        id: commandId,
        sessionId,
        originStoreId: 'store',
        kind: 'context.compress',
        status: 'rejected',
        receipt: { reason },
        cancelRequestedAt: null,
      },
    };
    transport.publish();
  },
  showCompression(
    phase: 'starting' | 'preparing' | 'summarizing' | 'validating' | 'finishing' | 'completed',
  ) {
    const finished = phase === 'finishing' || phase === 'completed';
    const current = posts.find(
      (request) => request.method === 'context.compressCurrent' && request.sessionId === 'a',
    );
    if (current?.method !== 'context.compressCurrent' || !current.commandId)
      throw Error('missing_compression_intent');
    const run: Run = {
      ...backgroundItem().run!,
      id: 'compression-run',
      sessionId: 'a',
      originCommandId: current.commandId,
      status: finished ? 'completed' : 'running',
      isActive: !finished,
      createdAt: runs.get('a')?.find(({ id }) => id === 'compression-run')?.createdAt ?? Date.now(),
      finishedAt: finished ? Date.now() : null,
    };
    runs.set('a', [...runs.get('a')!.filter(({ id }) => id !== run.id), run]);
    if (phase === 'starting') {
      compressionProgress = undefined;
      compressionSubmission = {
        kind: 'compress',
        sessionId: run.sessionId,
        rootSessionId: run.sessionId,
        phase: 'submitting',
        intent: {
          expectedStoreId: run.originStoreId,
          commandId: run.originCommandId,
          expectedContextSelectionId: 'context-a',
          expectedCompressionId: null,
          focusBytes: 0,
          focusHash: '',
        },
      };
    } else if (phase === 'finishing') {
      compressionProgress = undefined;
    } else if (phase === 'completed') {
      compressionProgress = undefined;
      compressionSubmission = undefined;
      histories.get('a')!.push({
        id: 'compression-result',
        sessionId: 'a',
        runId: run.id,
        role: 'assistant',
        status: 'complete',
        seq: '3',
        content: 'Stored compression summary',
        sourceIds: ['compression-model'],
        createdAt: Date.now(),
        compression: {
          id: 'compression-record',
          trigger: 'manual',
          status: 'completed',
          accounting: {
            basis: 'local-context-estimate-v1',
            beforeTokens: 102400,
            afterTokens: 20480,
          },
        },
      });
      epoch++;
      persist();
    } else {
      compressionProgress = {
        runId: run.id,
        originStoreId: 'store',
        executionId: 'compression-model',
        phase,
      };
    }
    transport.publish();
  },
  referenceReads,
  holdSelection: transport.hold,
  selectionPending: () => transport.pending('selection') > 0,
  resumeSelection: transport.resume,
  holdReferenceRead: (query: string) => {
    nextHeldReferenceQuery = query;
  },
  resolveReferenceRead(query = '') {
    const resolve = heldReferenceReads.get(query);
    heldReferenceReads.delete(query);
    resolve?.();
  },
  changeReferenceCatalogue() {
    referenceEntries = referenceEntries.map((entry) =>
      entry.id === 'office.docx' ? { ...entry, name: 'docx updated' } : entry,
    );
    promptReferenceRevision++;
    nextHeldReferenceQuery = '';
    transport.publish();
  },
  draft: (sessionId: string) => drafts.get(sessionId)?.content,
  phase: () => (acknowledge || acknowledgeFirst ? 'sending' : submissions.at(-1)?.phase),
  accept() {
    const value = metadata('accepted');
    submissions.push(value);
    if (pendingDraft && drafts.get(value.sessionId) === pendingDraft)
      drafts.set(value.sessionId, {
        content: '',
        revision: pendingDraft.revision + 1,
        consumedFrom: { revision: pendingDraft.revision, commandId: value.intent.commandId },
      });
    if (withAttachments && pending?.attachmentRevision !== undefined) {
      const scope = pending.method === 'conversation.send' ? 'new-conversation' : pending.sessionId;
      const draft = attachmentDrafts.get(scope)!;
      if (draft.revision !== pending.attachmentRevision) throw Error('wrong_attachment_revision');
      attachmentDrafts.set(scope, { ...draft, revision: draft.revision + 1, attachments: [] });
      sessionStorage.setItem('prompt-fixture-attachments', JSON.stringify([...attachmentDrafts]));
    }
    if (pending?.method === 'conversation.send') {
      transport.registerSession(pending.creation.sessionId);
      acknowledgeFirst?.({
        kind: 'conversation',
        commandId: pending.intent.commandId,
        phase: 'accepted',
        stage: 'input',
        creation: { input: pending.creation, phase: 'created' },
        input: value,
      });
      acknowledgeFirst = undefined;
    }
    acknowledge?.(value);
    acknowledge = undefined;
    persist();
    transport.publish();
  },
  unknown() {
    acknowledge?.(metadata('unknown'));
    acknowledge = undefined;
    transport.publish();
  },
  reject() {
    if (!acknowledge) throw Error('send_not_pending');
    acknowledge(metadata('rejected'));
    acknowledge = undefined;
    transport.publish();
  },
  publishFirstPreparation() {
    if (pending?.method !== 'conversation.send' || !acknowledgeFirst)
      throw Error('first_send_not_pending');
    firstPreparation = {
      input: { ...pending.creation, firstInputCommandId: pending.intent.commandId },
      phase: 'created',
    };
    transport.publish();
  },
  publishFirstInput() {
    if (pending?.method !== 'conversation.send' || firstPreparation?.phase !== 'created')
      throw Error('first_preparation_missing');
    transport.registerSession(pending.creation.sessionId);
    this.save();
  },
  rejectFirst() {
    if (pending?.method !== 'conversation.send' || !acknowledgeFirst)
      throw Error('first_send_not_pending');
    histories.delete(pending.creation.sessionId);
    runs.delete(pending.creation.sessionId);
    drafts.delete(pending.creation.sessionId);
    persist();
    acknowledgeFirst({
      kind: 'conversation',
      commandId: pending.intent.commandId,
      phase: 'failed',
      stage: 'input',
      creation: {
        input: { ...pending.creation, firstInputCommandId: pending.intent.commandId },
        phase: 'created',
      },
      code: 'caller_capacity_exceeded',
    });
    acknowledgeFirst = undefined;
    transport.publish();
  },
  save() {
    if (!pending || !('content' in pending.intent)) throw Error('prompt_missing');
    const id = pendingSessionId();
    const run: Run = {
      ...backgroundItem().run!,
      id: `prompt-run-${++sequence}`,
      sessionId: id,
      originCommandId: pending.intent.commandId,
      status: 'running',
      isActive: true,
      createdAt: Date.now(),
      finishedAt: null,
      reason: null,
      configuration: {
        modelId: 'model-a',
        snapshot: {
          version: 1,
          digest: 'a'.repeat(64),
          configuration: {
            models: [
              {
                id: 'model-a',
                provider: 'compatible',
                model: 'Model A',
                protocol: 'chat-completions',
              },
            ],
          },
        },
      },
    };
    runs.get(id)!.push(run);
    const message: Message = {
      id: `saved-${sequence}`,
      sessionId: id,
      runId: run.id,
      role: 'user',
      status: 'complete',
      seq: String(histories.get(id)!.length + 1),
      content: pending.intent.content,
      files: 'files' in pending.intent ? pending.intent.files : undefined,
      createdAt: Date.now(),
      humanInput: {
        inputCommandId: `business-${sequence}`,
        publicCommandId: pending.intent.commandId,
      },
    };
    histories.get(id)!.push(message);
    if (historyIsolation) {
      historyIsolation.changed(message);
      historyIsolation.start(run.id);
    } else epoch++;
    persist();
    transport.publish();
  },
  reply() {
    const id = pendingSessionId();
    const run = runs.get(id)!.at(-1)!;
    Object.assign(run, { status: 'completed', isActive: false, finishedAt: Date.now() });
    histories.get(id)!.push({
      id: `reply-${sequence}`,
      sessionId: id,
      runId: run.id,
      role: 'assistant',
      status: 'complete',
      seq: String(histories.get(id)!.length + 1),
      content: histories
        .get(id)!
        .find((message) => message.runId === run.id && message.role === 'user')!.content,
    });
    epoch++;
    persist();
    transport.publish();
  },
  stream(text: string) {
    if (!historyIsolation) throw Error('history_fixture_unavailable');
    const id = pendingSessionId();
    const run = runs.get(id)!.at(-1)!;
    const history = histories.get(id)!;
    const previous = history.at(-1);
    const message: Message =
      previous?.id === `reply-${sequence}`
        ? { ...previous, content: previous.content + text }
        : {
            id: `reply-${sequence}`,
            sessionId: id,
            role: 'assistant',
            runId: run.id,
            seq: String(history.length + 1),
            status: 'incomplete',
            content: text,
          };
    if (previous?.id === message.id) history[history.length - 1] = message;
    else history.push(message);
    historyIsolation.changed(message);
    transport.publish();
  },
  finishStream() {
    if (!historyIsolation) throw Error('history_fixture_unavailable');
    const id = pendingSessionId();
    const run = runs.get(id)!.at(-1)!;
    const history = histories.get(id)!;
    Object.assign(run, { status: 'completed', isActive: false, finishedAt: Date.now() });
    const message: Message = { ...history.at(-1)!, status: 'complete' };
    history[history.length - 1] = message;
    historyIsolation.addFile(run.id, '新轮次产出.pdf');
    historyIsolation.changed(message);
    transport.publish();
  },
  publishLateOutput() {
    historyIsolation?.addFile('old-run-1', '旧轮晚到.pdf');
    transport.publish();
  },
  outputQueries: historyIsolation?.queries,
  targetOpens: historyIsolation?.targetOpens,
  diffReads: historyIsolation?.diffReads,
  releaseDiff: historyIsolation?.releaseDiff,
  holdNextRescan: historyIsolation?.holdNextRescan,
  rescanStarted: historyIsolation?.rescanStarted,
  releaseRescan: historyIsolation?.releaseRescan,
  fileTargetsPending: historyIsolation?.fileTargetsPending,
  releaseFileTargets: historyIsolation?.releaseFileTargets,
  setHistoricalFileReadRevoked(revoked: boolean) {
    fileReadRevoked = revoked;
    transport.publish();
  },
  refresh: transport.publish,
};
Object.assign(window, { promptSendFixture: control });
mount();
// Explicit artifact controls; never reachable from a dev/prod application entry.
const controls = document.createElement('nav');
controls.setAttribute('aria-label', '隔离测试步骤');
controls.style.cssText =
  'position:fixed;top:8px;left:350px;z-index:9999;display:flex;gap:8px;background:#eee;color:#111;padding:6px';
for (const [label, action] of [
  ['确认受理', control.accept],
  ['保存用户消息', control.save],
  ['完成回复', control.reply],
  ['结果未知', control.unknown],
  ['刷新核对', control.refresh],
] as const) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', action);
  controls.append(button);
}
document.body.append(controls);

declare global {
  interface Window {
    promptSendFixture: typeof control;
  }
}
