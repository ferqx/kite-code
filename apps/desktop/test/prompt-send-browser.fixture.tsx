// Isolated Native renderer artifact. Transport barriers and controls are test-only.
import type { Execution, Message, Run } from '@kite-ai/client';
import { createRoot } from 'react-dom/client';
import type {
  NativeGoogleWorkspaceRequest,
  NativeGoogleWorkspaceResult,
} from '../src/google-workspace-bridge';
import type { InputMetadata } from '../src/input';
import type { NativePendingAttachments } from '../src/input-images-bridge';
import { NativeDesktop } from '../src/native';
import type {
  NativeBridge,
  NativeCallerMetadata,
  NativeCompressionSubmission,
  NativeConversationResult,
  NativeDraft,
  NativeRequest,
  NativeSelection,
  NativeSessionSubmission,
  NativeState,
} from '../src/native-bridge';
import type { NativePluginRequest, NativePluginResult } from '../src/plugin-bridge';
import type { NativePromptReference } from '../src/prompt-references-bridge';
import { backgroundItem } from './background-item.fixture';
import { historyIsolationFixture } from './history-isolation.fixture';
import { sessionSwitchBridge } from './session-switch-bridge.fixture';
import '../src/native-tailwind.css';
import '../src/native-startup.css';
import '@kite-ai/ui/desktop/style.css';

const emptyPluginProfile = new URLSearchParams(location.search).has('empty-plugin-profile');
const transport = sessionSwitchBridge({
  initialSelection: !emptyPluginProfile,
  active: false,
  sameModel: true,
  cacheMetrics: false,
  manageSessions: new URLSearchParams(location.search).has('message-fork'),
  ...(new URLSearchParams(location.search).has('message-fork') && {
    modelEfforts: { a: 'high' },
    contextUsage: true,
  }),
});
const sample =
  '# 标题\n\n**说明：**后续中文与 *斜体*、`code`。\n\n| 名称 | 值 |\n| :--- | ---: |\n| 表格 | 12 |\n\n> [!NOTE]\n> 共享公式 $E=mc^2$\n\n- 第一项\n- 第二项\n\n```typescript\nconst text = "雪🙂";\n```\n\n```mermaid\ngraph LR\nA --> B\n```\n\n[本地文件](src/a.ts)';
type FixtureDraft = Pick<NativeDraft, 'content' | 'revision' | 'consumedFrom'>;
const persisted = JSON.parse(sessionStorage.getItem('prompt-fixture-history') ?? 'null') as {
  epoch: number;
  sequence: number;
  histories: [string, Message[]][];
  forkOrigins?: [string, NonNullable<NativeSelection['forkOrigin']>][];
  forkModels?: [string, NonNullable<NativeSelection['forkModel']>][];
  runs: [string, Run[]][];
  submissions: InputMetadata[];
  messageEditSelectionId: string;
  drafts: [string, FixtureDraft][];
  posts: NativeRequest[];
} | null;
let epoch = persisted?.epoch ?? 0;
let publishMessageEditInput: (() => void) | undefined;
let messageEditSelectionId = persisted?.messageEditSelectionId ?? 'message-edit-original';
let sequence = persisted?.sequence ?? 0;
let pending: Extract<NativeRequest, { method: 'submit' | 'conversation.send' }> | undefined;
let pendingDraft: FixtureDraft | undefined;
let acknowledge: ((value: InputMetadata) => void) | undefined;
let acknowledgeFirst: ((value: NativeConversationResult) => void) | undefined;
let firstPreparation: NativeState['creationSubmissions'][number] | undefined;
let fileReadRevoked = false;
const withAttachments = new URLSearchParams(location.search).has('attachments');
const withReferences = new URLSearchParams(location.search).has('references');
const withPluginConnections = new URLSearchParams(location.search).has('plugin-connections');
let pluginInstalled = true;
let pluginConnected = false;
let linearPluginId: string | undefined;
const pluginConnectionRequests: NativeRequest[] = [];
const withCompression = new URLSearchParams(location.search).has('compression');
const guidanceMode = new URLSearchParams(location.search).get('guidance');
let queuedGuidance = false;
let finishGuidance: (() => void) | undefined;
let guidanceReceipt: NativeCallerMetadata | undefined;
const withMessageEdit = new URLSearchParams(location.search).has('message-edit');
let editRunningJob: Execution | undefined;
const withMessageFork = new URLSearchParams(location.search).has('message-fork');
const forkFileRequests: NativeRequest[] = [];
const copiedForkReplies: string[] = [];
const forkImageBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAF0lEQVR4nGPQKj9MEmIY1TAaSoexhgEAQ3oLEMy6DwYAAAAASUVORK5CYII=';
const forkImage = {
  name: '分支图片.png',
  reference: {
    id: 'fork-image',
    storeId: 'store',
    sessionId: 'a',
    subjectId: 'owner',
    scope: { kind: 'session' as const, id: 'a' },
    size: '80',
    mediaType: 'image/png' as const,
    hash: '761ee40e1a60ee6976d861e2dcbf8b26371c11950e2cf776e2fabcf064797320',
  },
};
if (withMessageFork) {
  // Standalone Chrome has no Electron display port. Decode the exact fixture bytes.
  window.kiteNativeImageDisplay = {
    async render(request) {
      if (
        request.region ||
        request.mediaType !== forkImage.reference.mediaType ||
        request.bytes.length !== Number(forkImage.reference.size) ||
        btoa(String.fromCharCode(...request.bytes)) !== forkImageBase64
      )
        return { ok: false, code: 'native_image_display_invalid' };
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(request.bytes)]));
      const { width, height } = bitmap;
      bitmap.close();
      return {
        ok: true,
        value: {
          bytes: request.bytes,
          mimeType: 'image/png',
          width,
          height,
          sourceWidth: width,
          sourceHeight: height,
          animated: false,
          frame: 'static',
        },
      };
    },
    cancel() {},
  };
}
let messageFork: NativeSessionSubmission | undefined;
let finishMessageFork: ((phase: 'applied' | 'unknown' | 'failed') => void) | undefined;
let finishMessageForkSelection: (() => void) | undefined;
let messageForkSelectionAdmitted = !!persisted?.histories.some(([id]) => id === 'message-fork');
type MessageEditOutcome = 'failed' | 'unsettled' | 'unknown' | 'applied';
let finishMessageEdit: ((outcome: MessageEditOutcome) => void) | undefined;
let finishMessageEditSelection: (() => void) | undefined;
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
let sampleSkillEnabled = true;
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
  { kind: 'skill', id: 'browser-use', name: 'browser-use', source: 'builtin' },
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
// The directory and active session describe the same history. A draft-only
// session has no saved messages, so its first available sequence is 1.
function nextSeq(sessionId: string) {
  return String(BigInt(histories.get(sessionId)?.at(-1)?.seq ?? '0') + 1n);
}
const forkOrigins = new Map(persisted?.forkOrigins);
const forkModels = new Map(persisted?.forkModels);
const runs = new Map<string, Run[]>(
  persisted?.runs ?? [
    ['a', []],
    ['b', []],
  ],
);
if ((withCompression || withMessageEdit || withMessageFork || guidanceMode) && !persisted) {
  const original: Run = {
    ...backgroundItem().run!,
    id: 'original-turn',
    sessionId: 'a',
    status: guidanceMode ? 'running' : 'completed',
    isActive: !!guidanceMode,
    createdAt: Date.now() - 1000,
    finishedAt: guidanceMode ? null : Date.now(),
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
      ...(withMessageEdit && {
        files: [{ name: '原消息附件.pdf', uri: 'file:///fixture/original.pdf' }],
      }),
    },
    {
      id: 'original-reply',
      sessionId: 'a',
      runId: original.id,
      role: 'assistant',
      status: 'complete',
      seq: '2',
      content: '原始回复',
      createdAt: original.finishedAt ?? original.createdAt,
    },
  ]);
  if (withMessageEdit)
    histories.get('a')!.splice(1, 0, {
      id: 'original-guidance',
      sessionId: 'a',
      runId: original.id,
      role: 'user',
      status: 'complete',
      seq: '2',
      inputKind: 'input.steer',
      content: '运行中引导',
      createdAt: original.createdAt,
    });
  if (withMessageEdit) histories.get('a')![2]!.seq = '3';
  if (withMessageFork) {
    const later = { ...original, id: 'later-turn' };
    runs.get('a')!.push(later);
    const rows = histories.get('a')!;
    rows[0]!.files = [{ name: '分支附件.pdf', uri: 'file:///workspace/docs/branch.pdf' }];
    rows[0]!.images = [forkImage];
    rows[1]!.seq = '4';
    rows[1]!.sourceIds = ['fork-model-execution'];
    rows[1]!.content += '\n\n[核验文件](src/report.md)';
    rows.splice(
      1,
      0,
      {
        id: 'original-intermediate',
        sessionId: 'a',
        runId: original.id,
        role: 'assistant',
        status: 'complete',
        seq: '2',
        content: '中间回复',
        toolCalls: [{ id: 'fork-call', name: 'files.read', arguments: '{"path":"src/report.md"}' }],
      },
      {
        id: 'original-tool',
        sessionId: 'a',
        runId: original.id,
        role: 'tool',
        status: 'complete',
        seq: '3',
        content: '原工具结果',
        toolCallId: 'fork-call',
        sourceIds: ['fork-read-execution'],
      },
    );
    histories.get('a')!.push({
      id: 'later-input',
      sessionId: 'a',
      runId: later.id,
      role: 'user',
      status: 'complete',
      seq: '5',
      content: '后续问题',
    });
    const other = {
      ...original,
      id: 'other-turn',
      sessionId: 'b',
      originCommandId: 'other-command',
    };
    runs.set('b', [other]);
    histories.set('b', [
      {
        id: 'other-input',
        sessionId: 'b',
        runId: other.id,
        role: 'user',
        status: 'complete',
        seq: '1',
        content: '另一个会话的问题',
      },
      {
        id: 'other-reply',
        sessionId: 'b',
        runId: other.id,
        role: 'assistant',
        status: 'complete',
        seq: '2',
        content: '另一个会话的回复',
      },
    ]);
  }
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
      forkOrigins: [...forkOrigins],
      forkModels: [...forkModels],
      runs: [...runs],
      submissions,
      messageEditSelectionId,
      drafts: [...drafts],
      posts,
    }),
  );
}
const bridge: NativeBridge = {
  ...transport.bridge,
  ...(withMessageFork && {
    async writeClipboardText(text: string) {
      copiedForkReplies.push(text);
    },
  }),
  async request(request) {
    if (
      withMessageFork &&
      (request.method === 'session.message.fork' ||
        (request.method === 'lookupSessionMutation' &&
          request.commandId === messageFork?.intent.commandId))
    ) {
      posts.push(request);
      if (request.method === 'session.message.fork') {
        const source = histories.get(request.sessionId)!;
        const target = source.find(({ id }) => id === request.messageId)!;
        messageFork = {
          source: 'message',
          kind: 'fork',
          phase: 'submitting',
          sessionId: request.sessionId,
          workspaceId: 'w',
          label: 'Session A',
          intent: {
            expectedStoreId: 'store',
            expectedContextSelectionId: 'cs',
            commandId: `fixture-fork-command-${request.sessionId}`,
            ifRevision: '1',
            boundary: { messageId: target.id, seq: target.seq },
            ...(request.modelSelection && { desktop: { model: request.modelSelection } }),
          },
        };
        transport.publish();
      }
      const phase = await new Promise<'applied' | 'unknown' | 'failed'>((resolve) => {
        finishMessageFork = resolve;
      });
      const current = messageFork!;
      messageFork = { ...current, phase };
      if (phase === 'applied') {
        const id = current.sessionId === 'a' ? 'message-fork' : `${current.sessionId}-nested`;
        const { seq } = current.intent.boundary!;
        messageFork.newSessionId = id;
        forkOrigins.set(id, { sourceSessionId: current.sessionId, sourceUpperSeq: seq });
        if (current.intent.desktop?.model) forkModels.set(id, current.intent.desktop.model);
        runs.set(id, []);
        histories.set(
          id,
          histories
            .get(current.sessionId)!
            .filter((row) => BigInt(row.seq) <= BigInt(seq))
            .map((row) => ({
              ...row,
              id: `fork-${row.id}`,
              sessionId: id,
              runId: null,
              originMessage: row.originMessage ?? {
                storeId: 'store',
                sessionId: row.sessionId,
                messageId: row.id,
                runId: row.runId,
                ...(row.id === current.intent.boundary?.messageId
                  ? { completedReply: true as const }
                  : {}),
              },
            })),
        );
        if (id !== 'message-fork') transport.registerSession(id);
        persist();
      }
      transport.publish();
      return { kind: 'session.message.fork.result', submission: messageFork };
    }
    if (withMessageFork && request.method === 'select' && request.sessionId === 'message-fork') {
      if (!messageForkSelectionAdmitted)
        await new Promise<void>((resolve) => {
          finishMessageForkSelection = resolve;
        });
      messageForkSelectionAdmitted = true;
      transport.registerSession(request.sessionId);
    }
    if (withMessageFork) {
      if (request.method === 'workspace.openFolder' || request.method === 'messageFile.open') {
        forkFileRequests.push(request);
        return null;
      }
      if (request.method === 'input.image.open') {
        forkFileRequests.push(request);
        const hasImage = [...histories.values()].some((history) =>
          history.some(
            (message) =>
              message.id === request.messageId &&
              message.images?.[request.index]?.reference.id === forkImage.reference.id,
          ),
        );
        if (!hasImage) throw Error('unexpected_fork_image');
        return {
          kind: 'input.image.open',
          readId: request.readId,
          hash: forkImage.reference.hash,
          size: Number(forkImage.reference.size),
          mediaType: forkImage.reference.mediaType,
        };
      }
      if (request.method === 'input.image.read')
        return {
          kind: 'input.image.chunk',
          readId: request.readId,
          offset: 0,
          nextOffset: Number(forkImage.reference.size),
          data: forkImageBase64,
          done: true,
        };
    }
    if (withMessageEdit && request.method === 'messageEdit.cancel') {
      posts.push(request);
      return null;
    }
    if (
      withMessageEdit &&
      (request.method === 'messageEdit.send' || request.method === 'messageEdit.lookup')
    ) {
      posts.push(request);
      const id = request.sessionId;
      const edited = posts.filter((post) => post.method === 'messageEdit.send').at(-1);
      if (edited?.method !== 'messageEdit.send') throw Error('missing_edit');
      const next: Message[] = [
        {
          id: 'edited-input',
          sessionId: id,
          runId: 'edit-run',
          role: 'user',
          status: 'complete',
          seq: '5',
          content: edited.content,
          originCommandId: edited.commandId,
          files: histories.get('a')?.[0]?.files,
        },
        {
          id: 'edited-reply',
          sessionId: id,
          runId: 'edit-run',
          role: 'assistant',
          status: 'complete',
          seq: '6',
          content: '新回复',
        },
      ];
      const original = runs.get(id)![0]!;
      const originalHistory = histories.get(id)!;
      publishMessageEditInput = () => {
        histories.set(id, [
          ...originalHistory.filter(({ id }) => id !== edited.messageId),
          next[0]!,
        ]);
        transport.publish();
      };
      const outcome = await new Promise<MessageEditOutcome>((resolve) => {
        finishMessageEdit = resolve;
      });
      if (outcome !== 'applied')
        return {
          kind: 'messageEdit.result',
          phase: outcome === 'unsettled' ? 'failed' : outcome,
          error:
            outcome === 'unsettled'
              ? 'context_execution_unsettled'
              : 'message_edit_attachment_unavailable',
        };
      finishMessageEditSelection = () => {
        messageEditSelectionId = 'message-edit-cut';
        runs.set(id, [{ ...original, id: 'edit-run', originCommandId: edited.commandId }]);
        histories.set(id, next);
        epoch++;
        transport.publish();
        persist();
      };
      return {
        kind: 'messageEdit.result',
        phase: 'applied',
        sessionId: id,
        inputCommandId: edited.commandId,
      };
    }
    if ((withCompression || guidanceMode) && request.method === 'input.queue.read') {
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
          queuedGuidance &&
          pending?.method === 'submit' &&
          pending.intent.kind === 'input.follow_up' &&
          session.id === 'a'
            ? [
                {
                  id: pending.intent.commandId,
                  text: pending.intent.content,
                  editable: false,
                  steerable: true,
                  afterRunId: 'original-turn',
                },
              ]
            : compressionProgress && session.id === 'a'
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
    if ((withCompression || guidanceMode) && request.method === 'input.queue.close') return null;
    if (guidanceMode && request.method === 'input.queue.steer') {
      if (!queuedGuidance || request.targetCommandId !== pending?.intent.commandId)
        throw Error('missing_guidance_target');
      posts.push(request);
      await new Promise<void>((resolve) => {
        finishGuidance = resolve;
      });
      if (guidanceMode === 'finishing')
        return { kind: 'input.queue.continuing', targetCommandId: request.targetCommandId };
      queuedGuidance = false;
      guidanceReceipt = {
        scope: { storeId: 'store', sessionId: 'a', workspaceId: 'w' },
        subjectId: 'owner',
        request: {
          commandId: 'guided-command',
          expectedStoreId: 'store',
          kind: 'input.steer',
          queuedInputCommandId: request.targetCommandId,
        },
        target: { kind: 'run', id: 'original-turn' },
        bodyDigest: 'a'.repeat(64),
        requestDigest: 'a'.repeat(64),
        phase: 'accepted',
      };
      transport.publish();
      return guidanceReceipt;
    }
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
      };
    if (withReferences && request.method === 'input.references.resolve') {
      const available = new Set(referenceEntries.map(({ kind, id }) => `${kind}:${id}`));
      if (withPluginConnections && pluginInstalled && linearPluginId)
        available.add(`plugin:${linearPluginId}`);
      return {
        kind: 'input.references.resolve',
        unavailableIds: request.ids.filter((id) => !available.has(id)),
      };
    }
    if (withReferences && request.method === 'input.references.search') {
      referenceReads.push({ sessionId: request.sessionId, query: request.query });
      if (withPluginConnections && request.query.toLowerCase() === 'linear')
        return {
          kind: 'input.references.search',
          cacheable: false,
          entries:
            pluginInstalled && pluginConnected && linearPluginId
              ? [
                  {
                    kind: 'plugin',
                    id: linearPluginId,
                    name: 'Linear',
                  },
                ]
              : [],
        };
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
    if (withPluginConnections && request.method === 'settings.userMcp.read')
      return {
        kind: 'settings.userMcp',
        storeId: 'store',
        observationId: 1,
        canWrite: true,
        errors: [],
        sources: [],
      };
    if (withPluginConnections && request.method === 'settings.userMcp.close') return null;
    if (withPluginConnections && request.method === 'settings.skills.setEnabled') {
      if (request.skillId !== 'sample-skill' || request.expectedStoreId !== 'store')
        throw Error('unexpected_skill');
      sampleSkillEnabled = request.enabled;
      return null;
    }
    if (withPluginConnections && request.method === 'settings.skills.open')
      return {
        kind: 'settings.skills.page',
        readId: request.readId,
        scope: { generation: request.generation, storeId: 'store' },
        page: {
          version: 1,
          storeId: 'store',
          scope: 'user',
          revision: 'b'.repeat(64),
          availability: 'available',
          reason: null,
          entries: [
            {
              id: 'sample-skill',
              name: '整理会议纪要',
              description: '按主题整理记录，提炼结论和后续事项。',
              source: { scope: 'user', origin: '.agents' },
              version: 'a'.repeat(64),
              enabled: sampleSkillEnabled,
              state: sampleSkillEnabled ? 'available' : 'disabled',
              reason: null,
              requiredCapabilities: [],
              missingCapabilities: [],
            },
          ],
          nextAfterId: null,
          complete: true,
        },
      };
    if (withPluginConnections && request.method === 'settings.skills.close') return null;
    if (withPluginConnections && request.method === 'settings.skills.document.close') return null;
    if (withPluginConnections && request.method === 'settings.skills.document')
      return {
        kind: 'settings.skills.document',
        readId: request.readId,
        scope: { generation: request.generation, storeId: 'store' },
        document: {
          storeId: 'store',
          revision: request.revision,
          skillId: request.skillId,
          skillVersion: request.skillVersion,
          body: '## 会议纪要\n\n先整理会议结论，再按负责人列出待办。',
        },
      };
    if (
      withPluginConnections &&
      (request.method === 'settings.googleWorkspace.read' ||
        request.method === 'settings.googleWorkspace.import' ||
        request.method === 'settings.googleWorkspace.connect' ||
        request.method === 'settings.googleWorkspace.disconnect')
    )
      return window.pluginBrowserRequest(request);
    if (withPluginConnections && request.method.startsWith('settings.plugins.')) {
      if (
        request.method === 'settings.plugins.mcp.read' ||
        request.method === 'settings.plugins.mcp.submit'
      )
        pluginConnectionRequests.push(request);
      const reply = await window.pluginBrowserRequest(request as NativePluginRequest);
      if (reply?.kind === 'settings.plugins.list') {
        const plugin = reply.plugins.find((row) => row.marketplaceEntryId === 'kite-apps:linear');
        if (plugin) linearPluginId = plugin.pluginId;
        return pluginInstalled ? reply : { kind: 'settings.plugins.list', plugins: [] };
      }
      if (
        reply?.kind === 'settings.plugins.mcp' &&
        reply.ready &&
        request.method === 'settings.plugins.mcp.read' &&
        request.pluginId === linearPluginId &&
        !pluginConnected
      ) {
        pluginConnected = true;
        promptReferenceRevision++;
        transport.publish();
      }
      return reply;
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
        if (holdFirstDraft && request.sessionId === 'new-conversation') {
          holdFirstDraft = false;
          await new Promise<void>((resolve) => {
            releaseFirstDraft = resolve;
          });
        }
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
    if (request.method === 'messages') {
      if (delayedFirstInput?.sessionId === request.sessionId) withheldFirstInputReads++;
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
    }
    if (request.method === 'background.open') return null;
    let result = await transport.bridge.request(request);
    if (request.method === 'directory' && result && 'sessions' in result)
      result = {
        ...result,
        sessions: result.sessions.map((session) => ({
          ...session,
          nextSeq: nextSeq(session.id),
        })),
      };
    if (
      emptyPluginProfile &&
      request.method === 'directory' &&
      result &&
      'workspaces' in result &&
      'sessions' in result
    )
      return { ...result, workspaces: [], sessions: [] };
    if (
      withMessageFork &&
      request.method === 'toolMessages.contextUsage' &&
      result &&
      'kind' in result &&
      result.kind === 'toolMessages.contextUsage' &&
      'scope' in result
    ) {
      return {
        ...result,
        scope: { ...result.scope, historyEpoch: request.historyEpoch },
        context: {
          modelId: 'model-a',
          contextSelectionId: 'context',
          totalInputTokens: forkOrigins.has(result.scope.sessionId) ? 1242 : 5678,
          contextWindowTokens: 8000,
        },
      };
    }
    if (
      withMessageFork &&
      request.method === 'input.models.read' &&
      result &&
      'kind' in result &&
      result.kind === 'settings.models' &&
      'models' in result
    ) {
      const selection = [...transport.requests]
        .reverse()
        .find((entry) => entry.method === 'select');
      if (selection && forkOrigins.has(selection.sessionId))
        return {
          ...result,
          selectedModelId: undefined,
          models: result.models.map((model) => ({ ...model, reasoningEffort: 'medium' as const })),
        };
    }
    if (
      withMessageFork &&
      request.method === 'toolMessages.list' &&
      result &&
      'kind' in result &&
      result.kind === 'toolMessages.page'
    )
      return {
        ...result,
        entries: request.messageIds
          .filter((messageId) =>
            [...histories.values()].some((history) =>
              history.some(
                (message) =>
                  message.id === messageId && message.sourceIds?.includes('fork-read-execution'),
              ),
            ),
          )
          .map((messageId) => ({
            messageId,
            executionId: 'fork-read-execution',
            definitionId: 'files.read',
            definitionVersion: '4',
            status: 'succeeded' as const,
            resultRevision: '1',
            target: 'src/report.md',
          })),
      };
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
      const active =
        withPlanning || guidanceMode ? runs.get(id)?.find((run) => run.isActive) : undefined;
      return {
        ...result,
        ...(withMessageFork && { localFileReferences: true }),
        historyEpoch: historyIsolation ? 0 : epoch,
        ...(messageFork && { sessionSubmissions: [messageFork] }),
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
        ...(guidanceReceipt && { callerSubmissions: [guidanceReceipt] }),
        creationSubmissions: firstPreparation ? [firstPreparation] : result.creationSubmissions,
        selection: {
          ...result.selection,
          ...(firstThinking?.sessionId === id && {
            executions: [...result.selection.executions, firstThinking],
          }),
          ...(guidanceMode && { canReadInputQueue: true }),
          ...(editRunningJob &&
            id === 'a' && {
              executions: [...result.selection.executions, editRunningJob],
            }),
          ...(withMessageFork && {
            canReadContext: true,
            forkOrigin: forkOrigins.get(id),
            forkModel: forkModels.get(id),
            ...(forkOrigins.has(id) &&
              result.selection.permissions && {
                permissions: {
                  ...result.selection.permissions,
                  mode: { ...result.selection.permissions.mode, mode: 'auto' as const },
                },
              }),
            workspaceGit: {
              repository: true,
              branch: 'shared-checkout',
              executionRootUri: 'file:///workspace',
              executionRootRevision: 'shared-checkout',
              count: 0,
              truncated: false,
            },
          }),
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
            ...(withMessageEdit && id === 'a' && { contextSelectionId: messageEditSelectionId }),
            ...(withPlanning && { contextSelectionId: `plan-context-${id}` }),
            nextSeq: nextSeq(id),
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
document.documentElement.dataset.platform = new URLSearchParams(location.search).has('macos')
  ? 'macos'
  : 'windows';
document.documentElement.dataset.nativeWindow = 'true';
const mount = () => root.render(<NativeDesktop nativeWindow />);
let holdFirstDraft = false;
let releaseFirstDraft: (() => void) | undefined;
let firstThinking: NativeSelection['executions'][number] | undefined;
let delayedFirstInput: Message | undefined;
let withheldFirstInputReads = 0;
const control = {
  holdFirstDraft: () => {
    holdFirstDraft = true;
  },
  firstDraftHeld: () => !!releaseFirstDraft,
  releaseFirstDraft() {
    const release = releaseFirstDraft;
    releaseFirstDraft = undefined;
    release?.();
  },
  think() {
    const sessionId = pendingSessionId();
    const run = runs.get(sessionId)!.at(-1)!;
    firstThinking = {
      id: 'first-reasoning-execution',
      originStoreId: 'store',
      sessionId,
      runId: run.id,
      kind: 'model',
      definitionId: 'model',
      definitionVersion: '1',
      status: 'running',
      result: null,
      resultRevision: '1',
      cancelRequestedAt: null,
    };
    histories.get(sessionId)!.push({
      id: 'first-reasoning-message',
      sessionId,
      runId: run.id,
      role: 'assistant',
      status: 'incomplete',
      seq: '2',
      content: '',
      firstOutput: 'reasoning',
      sourceIds: [firstThinking.id],
    });
    epoch++;
    transport.publish();
  },

  sample,
  posts,
  forkFileRequests,
  copiedForkReplies,
  settleMessageFork(phase: 'applied' | 'unknown' | 'failed') {
    const finish = finishMessageFork;
    finishMessageFork = undefined;
    if (!finish) throw Error('missing_message_fork');
    finish(phase);
  },
  messageForkSelectionPending: () => !!finishMessageForkSelection,
  forkSelections: () =>
    transport.requests.flatMap((request) =>
      request.method === 'select' ? [request.sessionId] : [],
    ),
  deleteForkSource(sessionId: string) {
    transport.deleteSessionFromService(sessionId);
  },
  releaseMessageForkSelection() {
    const finish = finishMessageForkSelection;
    finishMessageForkSelection = undefined;
    if (!finish) throw Error('missing_message_fork_selection');
    finish();
  },
  settleMessageEdit(outcome: MessageEditOutcome) {
    const finish = finishMessageEdit;
    finishMessageEdit = undefined;
    if (!finish) throw Error('missing_message_edit');
    finish(outcome);
  },
  setMessageEditWork(kind: 'run' | 'job' | 'child' | 'unknown' | 'idle') {
    if (!withMessageEdit) throw Error('missing_message_edit_fixture');
    const id = 'edit-other-work';
    const previous = runs.get('a')!.filter((run) => run.id !== id);
    runs.set(
      'a',
      kind === 'run'
        ? [
            ...previous,
            {
              ...previous[0]!,
              id,
              originCommandId: id,
              status: 'running',
              isActive: true,
              finishedAt: null,
            },
          ]
        : previous,
    );
    editRunningJob =
      kind === 'idle' || kind === 'run'
        ? undefined
        : {
            ...backgroundItem(1, kind === 'child').execution,
            sessionId: 'a',
            status: kind === 'unknown' ? 'outcome_unknown' : 'running',
            result: null,
          };
    transport.publish();
  },
  messageEditSelectionPending: () => !!finishMessageEditSelection,
  publishMessageEditPrefix() {
    if (!finishMessageEditSelection) throw Error('missing_message_edit_selection');
    histories.set('a', []);
    transport.publish();
  },
  publishMessageEditInput() {
    if (!publishMessageEditInput) throw Error('missing_message_edit_selection');
    publishMessageEditInput();
  },
  releaseMessageEditSelection() {
    const finish = finishMessageEditSelection;
    finishMessageEditSelection = undefined;
    publishMessageEditInput = undefined;
    if (!finish) throw Error('missing_message_edit_selection');
    finish();
  },
  deferredCompressionInputs,
  publishQueuedGuidance() {
    queuedGuidance = true;
    epoch++;
    transport.publish();
  },
  settleGuidance() {
    if (!finishGuidance) throw Error('guidance_not_pending');
    if (guidanceMode === 'finishing') {
      const original = runs.get('a')![0]!;
      runs.set('a', [
        { ...original, status: 'completed', isActive: false, finishedAt: Date.now() },
      ]);
      transport.publish();
    }
    finishGuidance();
  },
  saveGuidance() {
    if (pending?.method !== 'submit' || pending.intent.kind !== 'input.follow_up')
      throw Error('guidance_source_missing');
    queuedGuidance = false;
    if (guidanceMode === 'finishing') {
      this.save();
      return;
    }
    const history = histories.get('a')!;
    history.push({
      id: 'saved-guide',
      sessionId: 'a',
      runId: 'original-turn',
      seq: String(history.length + 1),
      role: 'user',
      status: 'complete',
      content: pending.intent.content,
      originCommandId: 'guided-command',
      inputKind: 'input.steer',
    });
    epoch++;
    transport.publish();
  },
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
  pluginConnectionRequests,
  setPluginInstalled(value: boolean) {
    pluginInstalled = value;
  },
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
  firstInputReadWithheld: () => withheldFirstInputReads > 0,
  holdFirstInputForNextRead() {
    const rows = histories.get(pendingSessionId())!;
    delayedFirstInput = rows.shift();
    if (delayedFirstInput?.role !== 'user') throw Error('first_message_not_saved');
    epoch++;
    transport.publish();
  },
  releaseFirstInput() {
    if (!delayedFirstInput) throw Error('first_message_not_delayed');
    histories.get(delayedFirstInput.sessionId)!.unshift(delayedFirstInput);
    delayedFirstInput = undefined;
    epoch++;
    persist();
    transport.publish();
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
    runs.set(id, [...runs.get(id)!, run]);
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
      originCommandId: pending.intent.commandId,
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
    const existing = runs.get(id)!;
    const run: Run = {
      ...existing.at(-1)!,
      status: 'completed',
      isActive: false,
      finishedAt: Date.now(),
    };
    runs.set(id, [...existing.slice(0, -1), run]);
    if (firstThinking?.sessionId === id) {
      firstThinking = undefined;
      histories.set(
        id,
        histories.get(id)!.filter(({ id }) => id !== 'first-reasoning-message'),
      );
    }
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
  stream(text: string, complete = false) {
    if (!historyIsolation) throw Error('history_fixture_unavailable');
    const id = pendingSessionId();
    const run = runs.get(id)!.at(-1)!;
    const history = histories.get(id)!;
    const previous = history.at(-1);
    const message: Message =
      previous?.id === `reply-${sequence}`
        ? {
            ...previous,
            content: previous.content + text,
            status: complete ? 'complete' : 'incomplete',
          }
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
if (!withMessageFork && !withPluginConnections) document.body.append(controls);

declare global {
  interface Window {
    promptSendFixture: typeof control;
    pluginBrowserRequest(request: NativePluginRequest): Promise<NativePluginResult | null>;
    pluginBrowserRequest(
      request: NativeGoogleWorkspaceRequest,
    ): Promise<NativeGoogleWorkspaceResult>;
  }
}
