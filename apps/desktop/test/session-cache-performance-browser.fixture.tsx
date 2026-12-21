// Standalone acceptance fixture. This bridge, paint marker and control surface
// are never imported by a development or production application entrypoint.
import { canonicalModelBody, type Message, type Run } from '@kite-ai/client';
import { Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { NativeDesktop } from '../src/native';
import type {
  NativeBridge,
  NativeDirectory,
  NativeDraft,
  NativeEvent,
  NativeRequest,
  NativeResult,
  NativeState,
} from '../src/native-bridge';
import { backgroundItem } from './background-item.fixture';
import '../src/native-tailwind.css';
import '../src/native-startup.css';
import '@kite-ai/ui/desktop/style.css';

const versioned = new URLSearchParams(location.search).has('versioned');
const base = backgroundItem();
const agentSummary = new URLSearchParams(location.search).has('agent-summary');
const turns = agentSummary ? 2 : 20;
const workspaces = Array.from({ length: 20 }, (_, index) => ({
  id: `w-${index}`,
  name: `Workspace ${String(index + 1).padStart(2, '0')}`,
  rootUri: `file:///fixture/workspace-${index}`,
}));
const sessions = Array.from({ length: 100 }, (_, index) => ({
  ...base.session,
  id: `s-${index}`,
  workspaceId: workspaces[Math.floor(index / 5)]!.id,
  rootSessionId: `s-${index}`,
  title: `Cache ${String(index + 1).padStart(2, '0')}`,
  nextSeq: String(turns * 2 + 1),
}));
const directory: NativeDirectory = { storeId: 'store', sessions, workspaces };
const histories = new Map<string, Message[]>();
const updatedDrafts = new Map<string, NativeDraft>();
function readDraft(sessionId: string): NativeDraft {
  return (
    updatedDrafts.get(sessionId) ?? {
      id: sessionId,
      storeId: 'store',
      workspaceId: sessions.find((session) => session.id === sessionId)!.workspaceId,
      rootSessionId: sessionId,
      revision: 1,
      content: agentSummary
        ? ''
        : `Draft ${sessionId}` +
          (versioned && sessionId === 's-0'
            ? '\n请核实 /workspace/documents/review/release.md 的内容。'
            : ''),
    }
  );
}
const previewShown = Promise.withResolvers<void>();
const modelReaders = new Map<string, Uint8Array>();
const coldReply = `SESSION-s-0 reply ${turns}.\n\n## 评审结果\n\n${'请复核账单与退款通知并核对数据。'.repeat(64)}`;
const fullReply =
  coldReply +
  '\n\n| State | Result |\n| --- | --- |\n| Saved | Stable |\n\n```ts\nconst cache = "original DOM";\nconsole.log(cache);\n```\n\n核验结束。';
const runLists = new Map<string, Run[]>();
for (const session of sessions) {
  const runs: Run[] = [];
  const messages: Message[] = [];
  for (let index = 0; index < turns; index++) {
    const runId = `run-${session.id}-${index}`;
    runs.push({
      ...base.run!,
      id: runId,
      sessionId: session.id,
      status: 'completed',
      isActive: false,

      reason: null,
      originCommandId: `command-${session.id}-${index}`,
      rootWorkCommandId: `command-${session.id}-${index}`,
      rootWorkSeq: String(index + 1),
      createdAt: 1000 + index * 5000,
      finishedAt: 4000 + index * 5000,
      configuration: {
        modelId: 'model-a',
        snapshot: {
          version: 1,
          digest: 'a'.repeat(64),
          configuration: {
            models: [{ id: 'model-a', provider: 'compatible', protocol: 'chat-completions' }],
          },
        },
      },
    });
    messages.push(
      {
        id: `u-${session.id}-${index}`,
        sessionId: session.id,
        runId,
        role: 'user',
        status: 'complete',
        seq: String(index * 2 + 1),
        content: `Question ${session.id} turn ${index + 1}`,
      },
      {
        id: `m-${session.id}-${index}`,
        sessionId: session.id,
        runId,
        role: 'assistant',
        status: 'complete',
        seq: String(index * 2 + 2),
        content:
          `SESSION-${session.id} reply ${index + 1}. 中文与 emoji🙂 保留阅读位置。` +
          (index === turns - 1
            ? '\n\n| State | Result |\n| --- | --- |\n| Saved | Stable |\n\n```ts\nconst cache = "original DOM";\nconsole.log(cache);\n```'
            : ''),
        sourceIds: [`model-${session.id}-${index}`],
      },
    );
  }
  if (versioned && session.id === 's-0') {
    if (agentSummary) {
      // A saved child report starts an automatic summary in the original user Turn.
      const parent = runs[0]!;
      const summary = runs[1]!;
      runs[1] = {
        ...summary,
        agentContinuationOf: parent.id,
        conversationTurnId: parent.id,
        rootWorkCommandId: parent.rootWorkCommandId,
        rootWorkSeq: parent.rootWorkSeq,
      };
      messages[2] = {
        id: 'report',
        sessionId: session.id,
        runId: summary.id,
        role: 'system',
        status: 'complete',
        seq: '3',
        content: '已核对客户端入口。',
        sourceIds: ['report'],
        agentResult: {
          sourceId: 'report',
          executionId: 'carrier',
          resultRevision: '1',
          childSessionId: 'child',
          childRunId: 'child-run',
          parentRunId: parent.id,
          conversationTurnId: parent.id,
          name: '客户端线索',
          outcome: 'succeeded',
          contentComplete: true,
        },
      };
    }
    const preview = messages.at(-1)!;
    messages[messages.length - 1] = {
      ...preview,
      content: coldReply,
      createdAt: new Date().setHours(agentSummary ? 11 : 10, agentSummary ? 12 : 52, 0, 0),
      firstOutput: 'content',
      toolCalls: [],
      outputBody: {
        kind: 'model_output',
        executionId: preview.sourceIds![0]!,
        complete: true,
        contentBytes: String(new TextEncoder().encode(fullReply).length),
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
  }
  histories.set(session.id, messages);
  runLists.set(session.id, runs);
}

let selected = 's-0';
let view = 1;
let revision = 1;
let selectionDelay = 0;
const returnFrames: { loading: boolean; visible: boolean }[] = [];
let holdNext = false;
const held = new Map<string, () => void>();
const listeners = new Set<(event: NativeEvent) => void>();
const requests: { method: NativeRequest['method']; sessionId?: string; at: number }[] = [];
const selections: { sessionId: string; view: number; startedAt: number; settledAt?: number }[] = [];
const state = (): NativeState => ({
  generation: 1,
  historyEpoch: 0,
  environmentRevision: revision,
  creationSubmissions: [],
  inputSubmissions: [],
  permissionSubmissions: [],
  interactionSubmissions: [],
  selection: {
    storeId: 'store',
    viewGeneration: revision,
    viewSelection: view,
    session: sessions.find((session) => session.id === selected)!,
    runs: runLists.get(selected)!,
    executions: [],
    interactions: [],
    interactionsAfterId: null,
    canReadContext: versioned && selected === 's-0',
    canReadModelOutput: versioned,
    ...(versioned
      ? {
          historyCursor: '1',
          historyTracked: true,
          canReadHistoryPreviews: true,
          canReadConversationWindow: true,
        }
      : {}),
    viewLoading: false,
    permissionUnavailable: false,
    permissions: {
      observationId: view,
      mode: {
        storeId: 'store',
        sessionId: selected,
        scopeSessionId: selected,
        mode: 'auto',
        revision: '1',
        defaultMode: 'auto',
        defaultRevision: '1',
      },
      trust: {
        storeId: 'store',
        workspaceId: sessions.find((session) => session.id === selected)!.workspaceId,
        status: 'trusted',
        trusted: true,
        revision: '1',
        canonicalIdentity: 'a'.repeat(64),
        externalReadScopeDigest: 'b'.repeat(64),
        readScopes: [{ kind: 'workspace', description: 'Workspace' }],
      },
    },
  },
});
const scope = (request: Extract<NativeRequest, { readId: string }>) => ({
  generation: 1,
  storeId: 'store',
  sessionId: selected,
  workspaceId: sessions.find((session) => session.id === selected)!.workspaceId,
  viewSelection: 'viewSelection' in request ? request.viewSelection : view,
  historyEpoch: 0,
});
const localCopies: string[] = [];
const bridge: NativeBridge & { writeClipboardText(text: string): Promise<void> } = {
  async writeClipboardText(text) {
    localCopies.push(text);
  },
  watch(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  async request(request): Promise<NativeResult> {
    requests.push({
      method: request.method,
      sessionId: 'sessionId' in request ? request.sessionId : undefined,
      at: performance.timeOrigin + performance.now(),
    });
    if (request.method === 'modelOutput.open') {
      const sessionId = request.sessionId;
      if (sessionId !== 's-0' || request.executionId !== `model-s-0-${turns - 1}`)
        throw Error('unexpected_fixture_output');
      const content = fullReply;
      const run = runLists.get(sessionId)!.at(-1)!;
      const output = { content, reasoning: '', complete: true, toolCalls: [] };
      const bytes = new TextEncoder().encode(canonicalModelBody(output));
      const bodyHash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const snapshot = {
        storeId: 'store',
        sessionId,
        rootSessionId: sessionId,
        runId: run.id,
        executionId: request.executionId,
        originCommandId: run.originCommandId,
        rootWorkCommandId: run.rootWorkCommandId,
        rootWorkSeq: run.rootWorkSeq,
        attempt: 1,
        status: 'succeeded',
        bodyHash,
        bodyBytes: String(bytes.length),
        contentBytes: String(new TextEncoder().encode(content).length),
        reasoningBytes: '0',
        snapshotCursor: '1',
        output,
      };
      // Deliver only after the preview has been visible for at least two frames.
      await previewShown.promise;
      const wire = new TextEncoder().encode(JSON.stringify(snapshot));
      modelReaders.set(request.readId, wire);
      return {
        kind: 'modelOutput.opened',
        readId: request.readId,
        viewGeneration: 1,
        viewSelection: view,
        storeId: 'store',
        sessionId: request.sessionId,
        executionId: snapshot.executionId,
        wireBytes: String(wire.length),
        bodyHash: snapshot.bodyHash,
        bodyBytes: snapshot.bodyBytes,
      };
    }
    if (request.method === 'modelOutput.read') {
      const wire = modelReaders.get(request.readId);
      if (!wire) throw Error('fixture_model_reader_missing');
      const next = Math.min(wire.length, request.offset + request.limit);
      return {
        kind: 'modelOutput.chunk',
        readId: request.readId,
        offset: request.offset,
        nextOffset: next,
        eof: next === wire.length,
        data: btoa(String.fromCharCode(...wire.slice(request.offset, next))),
      };
    }
    if (request.method === 'modelOutput.close') {
      modelReaders.delete(request.readId);
      return null;
    }
    switch (request.method) {
      case 'attach':
      case 'state':
        return state();
      case 'directory':
        return directory;
      case 'select': {
        selected = request.sessionId;
        view++;
        revision++;
        const result = state();
        const selection = {
          sessionId: request.sessionId,
          view,
          startedAt: performance.timeOrigin + performance.now(),
          settledAt: undefined as number | undefined,
        };
        selections.push(selection);
        if (versioned && request.activationId && result.selection) {
          const current = result.selection;
          const checked = {
            kind: 'history.checked',
            generation: 1,
            storeId: 'store',
            historyEpoch: 0,
            sessionId: request.sessionId,
            viewSelection: view,
            activationId: request.activationId,
            contextSelectionId: current.session.contextSelectionId,
            upperSeq: current.session.nextSeq,
            cursor: '1',
          } as const;
          if (selectionDelay) {
            // The real version proof crosses IPC after opening the target view.
            for (let i = 0; i < 4; i++) {
              await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
              const shown = (node: Element) =>
                node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
              const viewport = document.querySelector('.conversation-viewport');
              returnFrames.push({
                loading: [...document.querySelectorAll('.conversation-loading')].some(shown),
                visible:
                  !!viewport &&
                  shown(viewport) &&
                  !!viewport.textContent?.includes(`SESSION-${request.sessionId} reply`),
              });
            }
          }
          if (holdNext) {
            for (const listener of listeners) {
              listener({ ...checked, cursor: '2' });
              listener({ ...checked, activationId: checked.activationId - 1 });
            }
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            );
            const viewport = document.querySelector('.conversation-viewport');
            if (
              !viewport?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
              !viewport.closest('.client-content-frame[inert]') ||
              viewport.textContent?.includes(`SESSION-${request.sessionId} reply`) ||
              document.querySelector('.conversation-loading')
            )
              throw Error('unverified_cache_visible');
          }
          for (const listener of listeners) listener(checked);
        }
        if (holdNext) {
          holdNext = false;
          await new Promise<void>((resolve) => held.set(request.sessionId, resolve));
        } else if (selectionDelay) {
          await new Promise<void>((resolve) => setTimeout(resolve, selectionDelay));
        }
        selection.settledAt = performance.timeOrigin + performance.now();
        return result;
      }
      case 'draft.read':
        return readDraft(request.sessionId);
      case 'draft.write': {
        const before = readDraft(request.sessionId);
        if (request.sessionId !== selected) throw Error('native_selection_changed');
        if (request.revision !== before.revision) throw Error('draft_revision_conflict');
        const saved = {
          ...before,
          content: request.content,
          revision: before.revision + 1,
          outputFiles: request.outputFiles,
          browserAnnotations: request.browserAnnotations,
          annotationImageOffset: request.annotationImageOffset,
        };
        updatedDrafts.set(request.sessionId, saved);
        return saved;
      }
      case 'messages':
        if (request.window) {
          const rows = histories
            .get(request.sessionId)!
            .filter((m) => Number(m.seq) < Number(request.beforeSeq ?? Infinity))
            .slice(-(request.limit ?? 100));
          const runIds = new Set(rows.map((m) => m.runId));
          return {
            messages: rows,
            nextAfterSeq: null,
            highWaterSeq: request.upperSeq!,
            window: {
              snapshotCursor: '1',
              nextBeforeSeq: rows[0]?.seq === '1' ? null : (rows[0]?.seq ?? null),
              runs: runLists.get(request.sessionId)!.filter((r) => runIds.has(r.id)),
              tools: [],
              executions: [],
              reviews: [],
            },
          };
        }
        if (request.resume)
          return {
            messages: [],
            highWaterSeq: request.upperSeq!,
            nextAfterSeq: null,
            changes: { ...request.resume, removedIds: [], nextCursor: request.resume.upperCursor },
          };
        return {
          messages: histories.get(request.sessionId)!,
          nextAfterSeq: null,
          highWaterSeq: request.upperSeq!,
        };
      case 'conversation.branch':
        return {
          kind: 'conversation.branch',
          storeId: 'store',
          workspaceId: request.workspaceId,
          repository: false,
          branches: [],
          label: 'Fixture',
        };
      case 'conversation.models.read':
      case 'input.models.read':
        return {
          kind: 'settings.models',
          storeId: 'store',
          scope: 'user',
          observationId: view,
          canWrite: false,
          errors: [],
          defaultModelId: 'model-a',
          selectedModelId: 'model-a',
          models: [
            {
              id: 'model-a',
              provider: 'compatible',
              protocol: 'chat-completions',
              model: 'Fixture Model',
              configured: true,
              enabled: true,
              diagnostics: [],
              reasoningEffort: 'medium',
              reasoningEffortChoices: ['low', 'medium', 'high'],
            },
          ],
        };
      case 'toolMessages.runs':
        return {
          kind: 'toolMessages.runs',
          readId: request.readId,
          scope: scope(request),
          runs: runLists.get(selected)!,
        };
      case 'toolMessages.list':
        return {
          kind: 'toolMessages.page',
          readId: request.readId,
          scope: scope(request),
          entries: [],
        };
      case 'toolMessages.usage':
        return {
          kind: 'toolMessages.usage',
          readId: request.readId,
          scope: scope(request),
          entries: [],
        };
      case 'fileTargets.list':
      case 'fileChanges.list':
        return {
          kind: request.method === 'fileTargets.list' ? 'fileTargets.page' : 'fileChanges.page',
          readId: request.readId,
          scope: scope(request),
          entries: [],
        };
      case 'background.open':
        return {
          kind: 'background.page',
          viewGeneration: revision,
          viewSelection: view,
          rootSessionId: selected,
          storeId: 'store',
          readId: request.readId,
          observationId: revision,
          startIndex: 0,
          nextIndex: 0,
          total: 0,
          complete: true,
          entries: [],
        };
      default:
        return null;
    }
  },
};

const colors = [
  [220, 30, 30],
  [20, 170, 40],
  [30, 70, 220],
  [210, 160, 10],
  [180, 30, 190],
  [0, 160, 180],
  [240, 100, 20],
  [110, 50, 220],
  [40, 120, 80],
] as const;
const marker = document.createElement('div');
marker.setAttribute('data-session-cache-paint-marker', '');
Object.assign(marker.style, {
  position: 'fixed',
  right: '0px',
  top: '0px',
  width: '32px',
  height: '32px',
  zIndex: '2147483647',
  pointerEvents: 'none',
  background: 'rgb(0,0,0)',
});
document.body.append(marker);
const clicks: { index: number; target: string; at: number; trusted: boolean }[] = [];
const domFrames: {
  at: number;
  title: string;
  sessionId?: string;
  scrollTop: number;
  busy: boolean;
  complete: boolean;
}[] = [];
const scans: { at: number; root: string }[] = [];
type OriginalNodes = {
  viewport: Element;
  messages: Element[];
  table: Element | null;
  code: Element | null;
};
const identities = new Map<string, OriginalNodes>();
const scrollSamples: { at: number; sessionId: string; scrollTop: number }[] = [];
document.addEventListener(
  'scroll',
  (event) => {
    const viewport = event.target;
    if (!(viewport instanceof HTMLElement)) return;
    for (const [sessionId, original] of identities) {
      if (original.viewport !== viewport) continue;
      scrollSamples.push({
        at: performance.timeOrigin + performance.now(),
        sessionId,
        scrollTop: viewport.scrollTop,
      });
      break;
    }
  },
  true,
);
const reactCommits: {
  phase: string;
  actualDuration: number;
  baseDuration: number;
  startTime: number;
  commitTime: number;
}[] = [];
const componentCommits: {
  id: string;
  phase: string;
  actualDuration: number;
  baseDuration: number;
  startTime: number;
  commitTime: number;
}[] = [];
const nativeRenders: Record<string, unknown>[] = [];
const stateUpdates: { at: number; source: string }[] = [];
const recordComponentCommit = (
  id: string,
  phase: string,
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number,
) =>
  componentCommits.push({
    id,
    phase,
    actualDuration,
    baseDuration,
    startTime: performance.timeOrigin + startTime,
    commitTime: performance.timeOrigin + commitTime,
  });
const longTasks: { start: number; duration: number }[] = [];
new PerformanceObserver((list) => {
  for (const entry of list.getEntries())
    longTasks.push({ start: performance.timeOrigin + entry.startTime, duration: entry.duration });
}).observe({ type: 'longtask', buffered: true });
let paintedSession: string | undefined;
let lastMutation = performance.now();
const originalWalker = Document.prototype.createTreeWalker;
Document.prototype.createTreeWalker = function (...args) {
  const root = args[0];
  if (root instanceof Element && root.classList.contains('conversation-cache-container'))
    scans.push({ at: performance.timeOrigin + performance.now(), root: root.className });
  return originalWalker.apply(this, args);
};
// Sample before the first history is opened, including the frame where
// the original output replaces the saved Markdown preview.
const coldFrames: { top: number; gap: number; full: boolean; actions: boolean }[] = [];
if (versioned) {
  const sample = () => {
    const viewport = document.querySelector('.conversation-viewport');
    const message = viewport?.querySelector(`[data-message-id="m-s-0-${turns - 1}"]`);
    const meta = message?.querySelector('.message-meta');
    if (viewport && message?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      coldFrames.push({
        actions:
          !!meta &&
          getComputedStyle(meta).opacity === '1' &&
          ['[data-copy-state] svg', '[data-message-fork] svg', 'time'].every((selector) => {
            const node = meta.querySelector(selector);
            return (
              node?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
              node.getBoundingClientRect().height > 0 &&
              getComputedStyle(node).opacity === '1'
            );
          }),
        top: meta?.getBoundingClientRect().top ?? -1,
        gap: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
        full: !!message.textContent?.includes('核验结束。'),
      });
    }

    if (!coldFrames.at(-1)?.full || !coldFrames.at(-2)?.full) requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}
const committed = new Set<string>();
let parkedSession: string | undefined;
const observe = () => {
  const viewport = document.querySelector<HTMLElement>('.conversation-viewport');
  const title = document.querySelector('.breadcrumb strong')?.textContent ?? '';
  const match = viewport?.textContent?.match(/SESSION-(s-\d+) reply/);
  const sessionId = match?.[1];
  const session = sessions.find((session) => session.id === sessionId);
  const expected = sessionId ? histories.get(sessionId) : undefined;
  const messages = viewport
    ? [...viewport.querySelectorAll<HTMLElement>('.message[data-message-id]')]
    : [];
  const first = expected?.findIndex((entry) => entry.id === messages[0]?.dataset.messageId) ?? -1;
  const parked = sessionId === parkedSession;
  const complete = !!(
    session &&
    sessionId &&
    title === session.title &&
    committed.has(sessionId) &&
    expected &&
    first >= 0 &&
    (viewport?.querySelector('[data-windowed-history]') || messages.length === expected.length) &&
    messages.every((message, index) => {
      const item = expected[first + index];
      return (
        item &&
        message.dataset.messageId === item.id &&
        message.textContent?.includes(item.content!.split('\n')[0]!)
      );
    }) &&
    viewport?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    (parked ||
      (first + messages.length === expected.length &&
        viewport.querySelector('table') &&
        viewport.querySelector('pre')))
  );
  if (complete && sessionId && sessionId !== paintedSession) {
    paintedSession = sessionId;
    const index = Number(sessionId.slice(2));
    marker.style.background = `rgb(${colors[index % colors.length]!.join(',')})`;
    marker.dataset.sessionId = sessionId;
  } else if (!complete) {
    paintedSession = undefined;
    marker.style.background = 'rgb(0,0,0)';
    delete marker.dataset.sessionId;
  }
  domFrames.push({
    at: performance.timeOrigin + performance.now(),
    title,
    sessionId,
    scrollTop: viewport?.scrollTop ?? 0,
    complete,
    busy:
      document.querySelector('fieldset.conversation-cache-entry')?.getAttribute('aria-busy') ===
      'true',
  });
};
new MutationObserver((records) => {
  if (records.every((record) => record.target === marker)) return;
  lastMutation = performance.now();
  observe();
}).observe(document.getElementById('root')!, {
  subtree: true,
  childList: true,
  characterData: true,
});
document.addEventListener(
  'click',
  (event) => {
    const target = event.target instanceof Element ? event.target.closest('.session-row') : null;
    const title = target?.getAttribute('aria-label');
    const session = sessions.find((session) => session.title === title);
    if (!session) return;
    const click = {
      index: clicks.length,
      target: session.id,
      at: performance.timeOrigin + event.timeStamp,
      trusted: event.isTrusted,
    };
    clicks.push(click);
    performance.mark(`session-cache-click-${click.index}`);
  },
  true,
);
const control = {
  colors,
  localCopies,
  observeCommittedMessages(messages: readonly { id: string; text: string }[]) {
    const rows = messages.filter(({ id }) => /^[um]-s-\d+-\d+$/.test(id));
    const id = rows[0]?.id.match(/^[um]-(s-\d+)-/)?.[1];
    if (!id) return;
    const expected = histories.get(id);
    if (
      expected &&
      rows.length === expected.length &&
      rows.every(
        (row, index) => row.id === expected[index]!.id && row.text === expected[index]!.content,
      )
    )
      committed.add(id);
    else committed.delete(id);
  },
  parkReadingPosition(id: string) {
    parkedSession = id;
    observe();
  },
  markerSession: () => marker.dataset.sessionId,
  requests,
  selections,
  clicks,
  releasePreview: () => previewShown.resolve(),
  coldFrames,
  domFrames,
  scans,
  identities,
  scrollSamples,
  reactCommits,
  componentCommits,
  nativeRenders,
  stateUpdates,
  recordComponentCommit,
  longTasks,
  settled: () => performance.now() - lastMutation >= 80,
  setSelectionDelay(milliseconds: number) {
    selectionDelay = milliseconds;
  },
  returnFrames,
  holdNextSelection(id: string) {
    if (versioned)
      for (const listener of listeners)
        listener({ kind: 'history.invalidated', generation: 1, storeId: 'store', sessionId: id });
    holdNext = true;
  },
  persistDraft(id: string, content: string) {
    const before = readDraft(id);
    updatedDrafts.set(id, { ...before, content, revision: before.revision + 1 });
  },
  readDraft,
  pending: (id: string) => held.has(id),
  release(id: string) {
    const resolve = held.get(id);
    held.delete(id);
    resolve?.();
  },
  remember(id: string) {
    const viewport = document.querySelector('.conversation-viewport')!;
    identities.set(id, {
      viewport,
      messages: [...viewport.querySelectorAll('.message[data-message-id]')],
      table: viewport.querySelector('table'),
      code: viewport.querySelector('pre'),
    });
  },
  same(id: string) {
    const previous = identities.get(id);
    const viewport = document.querySelector('.conversation-viewport');
    const messages = viewport ? [...viewport.querySelectorAll('.message[data-message-id]')] : [];
    return (
      !!previous &&
      previous.viewport === viewport &&
      messages.length === previous.messages.length &&
      messages.every((message, index) => message === previous.messages[index]) &&
      previous.table === viewport?.querySelector('table') &&
      previous.code === viewport?.querySelector('pre')
    );
  },
  selected: () => selected,
};
declare global {
  interface Window {
    sessionCachePerformanceFixture: typeof control;
  }
}
Object.defineProperty(window, 'kiteNative', { value: bridge });
window.sessionCachePerformanceFixture = control;
const native = <NativeDesktop />;
createRoot(document.getElementById('root')!).render(
  new URL(location.href).searchParams.has('profile') ? (
    <Profiler
      id="cache-performance"
      onRender={(_id, phase, actualDuration, baseDuration, startTime, commitTime) =>
        reactCommits.push({
          phase,
          actualDuration,
          baseDuration,
          startTime: performance.timeOrigin + startTime,
          commitTime: performance.timeOrigin + commitTime,
        })
      }
    >
      {native}
    </Profiler>
  ) : (
    native
  ),
);
