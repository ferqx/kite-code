import { expect, test } from 'bun:test';
import type { Message, Run } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Composer } from '../../../../packages/ui/src/desktop/Composer';
import { SessionSummaryOverview } from '../../../../packages/ui/src/desktop/SessionSummaryOverview';
import type {
  NativeBridge,
  NativeExecutionObservation,
  NativeRequest,
  NativeSelection,
} from '../../src/native-bridge';
import { useNativeContextUsage } from '../../src/native-context-usage';
import { modelUsageMessageKey, type NativeContextUsagePage } from '../../src/tool-messages-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const selected = (id = 's', viewSelection = 2) =>
  ({
    storeId: 'store',
    session: { id, workspaceId: 'w', contextSelectionId: `context-${id}` },
    viewSelection,
  }) as NativeSelection;
const message = (id = 's', seq = '1'): Message => ({
  id: `message-${id}`,
  sessionId: id,
  seq,
  runId: `run-${id}`,
  role: 'assistant',
  status: 'complete',
  content: `answer-${id}`,
  sourceIds: [`model-${id}`],
});
type Request = Extract<NativeRequest, { method: 'toolMessages.contextUsage' }>;
const page = (
  request: Request,
  id: string,
  totalInputTokens = 340,
  contextWindowTokens: number | undefined = 500,
): NativeContextUsagePage => ({
  kind: 'toolMessages.contextUsage',
  readId: request.readId,
  scope: {
    generation: request.generation,
    storeId: 'store',
    sessionId: id,
    workspaceId: 'w',
    viewSelection: request.viewSelection,
    historyEpoch: request.historyEpoch,
  },
  context: {
    modelId: 'route',
    contextSelectionId: `context-${id}`,
    totalInputTokens,
    ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
  },
});

function Harness({
  bridge,
  selection = selected(),
  executionObservation,
  messages = [message()],
  complete = true,
  generation = 1,
  historyEpoch = 0,
  modelId,
  modelContextWindow,
  modelRevision,
  modelBindingDigest,
  cached = 99,
  observeLoading = false,
  showSummary = false,
}: {
  bridge: NativeBridge;
  selection?: NativeSelection;
  executionObservation?: NativeExecutionObservation;
  messages?: readonly Message[];
  complete?: boolean;
  generation?: number;
  historyEpoch?: number;
  modelId?: string;
  modelContextWindow?: number;
  modelRevision?: number;
  modelBindingDigest?: string;
  cached?: number;
  observeLoading?: boolean;
  showSummary?: boolean;
}) {
  const facts = useNativeContextUsage({
    bridge,
    selection,
    executionObservation,
    generation,
    historyEpoch,
    messages,
    historyComplete: complete,
  });
  return (
    <div
      className="kite-client"
      data-model={modelId}
      data-window={modelContextWindow}
      data-revision={modelRevision}
      data-binding={modelBindingDigest}
    >
      {showSummary && <SessionSummaryOverview context={facts.summaryMetrics} />}
      <Composer
        draft=""
        model={modelId ? { provider: 'test', name: modelId } : undefined}
        onChange={() => {}}
        active={false}
        stopping={false}
        disabled={false}
        cacheMetrics={{ cacheHitTokens: cached, cacheMissTokens: 100 - cached }}
        contextUsage={facts.metrics}
        contextUsageLoading={observeLoading && facts.pending}
      />
    </div>
  );
}

function fixture() {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const layout = prepareDesktopDom(dom);
  const previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  return {
    dom,
    host,
    root,
    close: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      layout();
      Object.assign(globalThis, previous);
    },
  };
}

test('an estimate notification during an in-flight read refreshes only the original scope', async () => {
  const f = fixture();
  const requests: Request[] = [];
  const pending = Promise.withResolvers<NativeContextUsagePage>();
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      return requests.length === 1 ? pending.promise : page(request, 's');
    },
  } as NativeBridge;
  let estimateReady: ReturnType<typeof useNativeContextUsage>['estimateReady'];
  function Usage() {
    const facts = useNativeContextUsage({
      bridge,
      generation: 1,
      selection: selected(),
      historyEpoch: 0,
      messages: [message()],
      historyComplete: true,
    });
    estimateReady = facts.estimateReady;
    return <output>{facts.metrics?.totalInputTokens}</output>;
  }
  const notice = {
    kind: 'context.estimateReady',
    generation: 1,
    storeId: 'store',
    sessionId: 's',
  } as const;
  try {
    await act(async () => f.root.render(<Usage />));
    await act(async () => estimateReady(notice));
    expect(requests).toHaveLength(1);
    await act(async () =>
      pending.resolve({
        ...page(requests[0]!, 's'),
        context: undefined,
        historicalEstimateUnavailable: true,
      }),
    );
    expect(f.host.querySelector('output')?.textContent).toBe('340');
    await act(async () => estimateReady({ ...notice, sessionId: 'other' }));
    expect(requests.map((request) => request.messageIds)).toEqual([['message-s'], ['message-s']]);
  } finally {
    await f.close();
  }
});

test('the ring uses the publication value from the latest scoped observation until new context arrives', async () => {
  const f = fixture();
  const session = { ...selected(), historyCursor: '10' };
  const observation = {
    observedCursor: '11',
    phase: 'fresh',
    compressionContextUsage: {
      modelId: 'route',
      contextSelectionId: 'context-s',
      totalInputTokens: 111,
      contextWindowTokens: 500,
    },
  } as NativeExecutionObservation;
  const requests: NativeRequest[] = [];
  let finishNext: (() => void) | undefined;
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      if (request.method !== 'toolMessages.contextUsage') return null;
      if (request.messageIds[0] === 'message-next')
        await new Promise<void>((resolve) => {
          finishNext = resolve;
        });
      return page(request, 's', 240);
    },
  } as NativeBridge;
  const render = (
    executionObservation: NativeExecutionObservation,
    messages = [message()],
    modelContextWindow?: number,
  ) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          selection={session}
          executionObservation={executionObservation}
          messages={messages}
          modelId="route"
          modelContextWindow={modelContextWindow}
        />,
      ),
    );
  try {
    const running: NativeExecutionObservation = {
      ...observation,
      observedCursor: '10',
      compressionContextUsage: undefined,
      compressionProgress: {
        runId: 'compression-run',
        executionId: 'compression-execution',
        originStoreId: 'store',
        phase: 'validating',
      },
    };
    await render(running);
    const ring = f.host.querySelector('.composer-context-usage')!;
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 240 / 500 tokens');
    await render(observation);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 111 / 500 tokens');
    // A changed window cannot reprice an old projection without a new Core proof.
    await render(observation, [message()], 250);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 111 / 500 tokens');
    await render(observation);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 111 / 500 tokens');
    expect(requests).toHaveLength(1);
    const next = { ...message(), id: 'message-next', seq: '2', sourceIds: ['model-next'] };
    await render({ ...observation, observedCursor: '12', compressionContextUsage: undefined }, [
      next,
    ]);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 111 / 500 tokens');
    await act(async () => finishNext?.());
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 240 / 500 tokens');
    expect(
      requests.filter((request) => request.method === 'toolMessages.contextUsage'),
    ).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('the context ring uses current input over the full window, independently of the cache hit percentage', async () => {
  const f = fixture(),
    requests: NativeRequest[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      requests.push(request);
      return request.method === 'toolMessages.contextUsage' ? page(request, 's') : null;
    },
  } as NativeBridge;
  const render = (cached = 99, messages: readonly Message[] = [message()]) =>
    act(async () => f.root.render(<Harness bridge={bridge} cached={cached} messages={messages} />));
  try {
    await render();
    const ring = f.host.querySelector('.composer-context-usage')!;
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('缓存命中率 99%');
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 68%');
    expect(ring.querySelector('[stroke-dasharray]')?.getAttribute('stroke-dasharray')).toBe(
      '68 100',
    );
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 340 / 500 tokens');
    await render(10, [{ ...message() }]);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('缓存命中率 10%');
    expect(ring.querySelector('[stroke-dasharray]')?.getAttribute('stroke-dasharray')).toBe(
      '68 100',
    );
    expect(
      requests.filter((request) => request.method === 'toolMessages.contextUsage'),
    ).toHaveLength(1);
    await render(10, [message(), { ...message(), id: 'tool', seq: '2', role: 'tool' }]);
    expect(
      requests.filter((request) => request.method === 'toolMessages.contextUsage'),
    ).toHaveLength(2);
  } finally {
    await f.close();
  }
});

function expectZeroSummary(host: Element) {
  const summary = host.querySelector('.session-summary-overview')!;
  expect(summary.querySelector('.summary-context-total strong')?.textContent).toBe('0%');
  const counts = summary.querySelector('.summary-context-total span')!;
  expect(counts.textContent).toBe('0 / 0 tokens');
  expect(counts.getAttribute('title')).toBe('0 / 0 tokens');
  expect(summary.querySelector('meter')).toBeNull();
  expect(
    Array.from(summary.querySelectorAll('.summary-context-tokens dd'), (dd) => dd.textContent),
  ).toEqual(Array(5).fill(['0', '0%']).flat());
}

test('a confirmed unavailable inherited estimate clears the previous ratio and the next reply can recover', async () => {
  const f = fixture();
  const selection = {
    ...selected(),
    forkOrigin: { sourceSessionId: 'original', sourceUpperSeq: '1' },
  };
  const inherited: Message = {
    ...message(),
    runId: null,
    originMessage: {
      storeId: 'store',
      sessionId: 'original',
      messageId: 'original-reply',
      runId: 'original-run',
      completedReply: true,
    },
  };
  const unavailable = Promise.withResolvers<void>();
  let requests = 0;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests++;
      if (requests === 2) {
        await unavailable.promise;
        return { ...page(request, 's'), context: undefined, historicalEstimateUnavailable: true };
      }
      return page(request, 's', requests === 1 ? 340 : 290);
    },
  } as NativeBridge;
  const render = (messages: Message[]) =>
    act(async () =>
      f.root.render(
        <Harness bridge={bridge} selection={selection} messages={messages} showSummary />,
      ),
    );
  const description = () =>
    f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description');
  const nextInput: Message = { ...message(), id: 'next-input', seq: '2', role: 'user' };
  try {
    await render([inherited]);
    expect(description()).toContain('340 / 500 tokens');
    await render([inherited, nextInput]);
    expect(requests).toBe(2);
    expect(description()).toContain('340 / 500 tokens');
    await act(async () => unavailable.resolve());
    expect(description()).not.toContain('340 / 500 tokens');
    expect(description()).toContain('缓存命中率 99%');
    expectZeroSummary(f.host);
    expect(requests).toBe(2);
    const nextReply = { ...message(), id: 'next-reply', seq: '3', sourceIds: ['next-model'] };
    await render([inherited, nextInput, nextReply]);
    expect(requests).toBe(3);
    expect(description()).toContain('290 / 500 tokens');
  } finally {
    unavailable.resolve();
    await f.close();
  }
});

test('a new session fills the existing summary rows after its first saved reply', async () => {
  const f = fixture();
  const first = message();
  const reading = Promise.withResolvers<NativeContextUsagePage>();
  const requests: Request[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      return reading.promise;
    },
  } as NativeBridge;
  const render = (messages: readonly Message[], complete: boolean) =>
    act(async () =>
      f.root.render(
        <Harness bridge={bridge} messages={messages} complete={complete} showSummary />,
      ),
    );
  const summary = () => f.host.querySelector('.session-summary-overview')!;
  const messageCount = () => summary().querySelector('[data-kind="messages"] > dd');
  const promptCount = () => summary().querySelector('[data-kind="systemPrompt"] > dd');
  try {
    await render([], false);
    const total = summary().querySelector('.summary-context-total');
    const track = summary().querySelector('.summary-context-meter');
    const breakdown = summary().querySelector('.summary-context-tokens');
    const initialCount = messageCount();
    const initialPrompt = promptCount();
    expect(summary().querySelectorAll('.summary-context-tokens > div')).toHaveLength(5);
    expectZeroSummary(f.host);

    await render([{ ...first, status: 'incomplete', content: 'first fragment' }], true);
    expect(requests).toHaveLength(0);
    expect(summary().querySelector('.summary-context-total')).toBe(total);
    expect(summary().querySelector('.summary-context-meter')).toBe(track);
    expect(messageCount()).toBe(initialCount);

    await render([first], true);
    expect(requests.map((request) => request.messageIds)).toEqual([[first.id]]);
    expectZeroSummary(f.host);
    const result = page(requests[0]!, 's');
    await act(async () =>
      reading.resolve({
        ...result,
        context: {
          ...result.context!,
          breakdown: {
            mcpTools: 12,
            systemTools: 40,
            systemPrompt: 53,
            skills: 0,
            messages: 211,
            projectFiles: 20,
            other: 4,
            mcpToolCount: 1,
            mcpToolNames: ['lookup'],
            projectFileCount: 1,
            projectFileNames: ['AGENTS.md'],
          },
        },
      }),
    );
    expect(summary().querySelector('.summary-context-total')).toBe(total);
    expect(summary().querySelector('.summary-context-meter')).toBe(track);
    expect(summary().querySelector('.summary-context-tokens')).toBe(breakdown);
    expect(summary().querySelectorAll('.summary-context-tokens > div')).toHaveLength(5);
    expect(breakdown?.querySelector('[data-kind="projectFiles"]')).toBeNull();
    expect(breakdown?.querySelector('[data-kind="other"]')).toBeNull();
    expect(breakdown?.textContent).not.toContain('项目指令文件');
    expect(breakdown?.textContent).not.toContain('其他上下文');
    expect(promptCount()).toBe(initialPrompt);
    expect(initialPrompt?.textContent).toBe('73');
    expect(messageCount()).toBe(initialCount);
    expect(initialCount?.textContent).toBe('211');
    expect(track?.querySelector('meter')?.getAttribute('value')).toBe('340');
    expect(breakdown?.querySelector('[data-kind="mcpTools"] summary')?.textContent).toContain(
      'MCP 工具',
    );
  } finally {
    await f.close();
  }
});

test('a verified recent reply populates context before a long history finishes without estimating twice', async () => {
  const f = fixture();
  const original = message('s', '400');
  const selection: NativeSelection = {
    ...selected(),
    session: { ...selected().session, nextSeq: '400' },
    canReadHistoryPreviews: true,
    historyCursor: '42',
  };
  const requests: Request[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      return request.messageIds.length === 0
        ? {
            ...page(request, 's', 39_731, 271_974),
            latest: {
              messageKey: modelUsageMessageKey(original),
              upperSeq: '400',
              snapshotCursor: '42',
            },
          }
        : page(request, 's', 400);
    },
  } as NativeBridge;
  const render = (complete: boolean, current = selection, messages: readonly Message[] = []) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          selection={current}
          complete={complete}
          messages={messages}
          showSummary
        />,
      ),
    );
  const meter = () => f.host.querySelector('.session-summary-overview meter');
  try {
    await render(false);
    expect(requests.map(({ messageIds }) => messageIds)).toEqual([[]]);
    expect(meter()?.getAttribute('value')).toBe('39731');
    expect(meter()?.getAttribute('aria-valuetext')).toBe('约 14.6%');
    expect(f.host.querySelector('.summary-context-total strong')?.textContent).toBe('约 14.6%');
    expect(f.host.querySelector('.summary-context-total span')?.textContent).toBe(
      '38.8K / 265.6K tokens',
    );
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 14.6%',
    );
    await render(true, selection, [original]);
    expect(meter()?.getAttribute('value')).toBe('39731');
    expect(requests).toHaveLength(1);

    const next = {
      ...selection,
      session: { ...selection.session, nextSeq: '401' },
      historyTargetCursor: '43',
    };
    await render(false, next, [original]);
    expect(meter()?.getAttribute('value')).toBe('39731');
    const newer = { ...original, id: 'later-reply', seq: '401' };
    await render(true, next, [original, newer]);
    expect(requests.map(({ messageIds }) => messageIds)).toEqual([[], ['later-reply']]);
    expect(meter()?.getAttribute('value')).toBe('400');
  } finally {
    await f.close();
  }
});

test('revisiting a changed long history keeps its verified context while the new watermark is read', async () => {
  const f = fixture();
  const oldReply = message('s', '400');
  const nextReply = { ...oldReply, id: 'later-reply', seq: '401' };
  const reads: Request[] = [];
  let finishLatest: (() => void) | undefined;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      reads.push(request);
      if (request.viewSelection === 3) return page(request, 'other', 50, 250);
      if (request.viewSelection === 2) return page(request, 's', 340);
      return new Promise<NativeContextUsagePage>((resolve) => {
        finishLatest = () =>
          resolve({
            ...page(request, 's', 420),
            latest: {
              messageKey: modelUsageMessageKey(nextReply),
              upperSeq: '401',
              snapshotCursor: '43',
            },
          });
      });
    },
  } as NativeBridge;
  const changed: NativeSelection = {
    ...selected('s', 4),
    session: { ...selected().session, nextSeq: '401' },
    canReadHistoryPreviews: true,
    historyCursor: '43',
  };
  const render = (selection: NativeSelection, messages: readonly Message[], complete = true) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          selection={selection}
          complete={complete}
          messages={messages}
          observeLoading
          showSummary
        />,
      ),
    );
  const value = () =>
    f.host.querySelector('.session-summary-overview meter')?.getAttribute('value');
  try {
    await render(selected(), [oldReply]);
    expect(value()).toBe('340');
    await render(selected('other', 3), [message('other')]);
    expect(value()).toBe('50');
    await render(changed, [oldReply], false);
    expect(reads.at(-1)?.messageIds).toEqual([]);
    expect(value()).toBe('340');
    await act(async () => finishLatest!());
    expect(value()).toBe('420');
    await render(changed, [oldReply, nextReply]);
    expect(value()).toBe('420');
    expect(reads).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('context reads and retained ratios remain bound to their Session, model, epoch and exact original message', async () => {
  const f = fixture();
  const binding = 'a'.repeat(64);
  let hold = false,
    release: (() => void) | undefined;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      const id = request.messageIds[0]!.slice('message-'.length);
      if (hold && id === 's')
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      if (id === 's') return page(request, id);
      const reply = page(request, id, 50, 250);
      return {
        ...reply,
        context: {
          ...reply.context!,
          reportedBaseline: true,
          modelBindingDigest: binding,
          breakdown: {
            mcpTools: 0,
            systemTools: 0,
            systemPrompt: 10,
            skills: 0,
            messages: 21,
            projectFiles: 0,
            other: 0,
          },
        },
      };
    },
  } as NativeBridge;
  const render = (
    id = 's',
    view = 2,
    complete = true,
    modelId = 'route',
    epoch = 0,
    messages = [message(id)],
    modelContextWindow?: number,
  ) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          selection={selected(id, view)}
          messages={messages}
          complete={complete}
          modelId={modelId}
          modelBindingDigest={binding}
          modelContextWindow={modelContextWindow}
          historyEpoch={epoch}
        />,
      ),
    );
  try {
    await render();
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 68%',
    );
    await render('b', 3);
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('上下文估算 50 / 250 tokens');
    await render('s', 4, false);
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 68%',
    );
    hold = true;
    await render('s', 4);
    expect(release).toBeDefined();
    await render('b', 5);
    await act(async () => release!());
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 20%',
    );
    await render('b', 5, false, 'different-route', 0, [message('b')], 500);
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('上下文估算 50 / 250');
    await render('b', 5, false, 'route', 0, [message('b')], 250);
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('上下文估算 50 / 250');
    await render('b', 5, false, 'different-route');
    const ring = f.host.querySelector('.composer-context-usage')!;
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 20%');
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 50 / 250 tokens');
    expect(ring.querySelector('[stroke-dasharray]')).not.toBeNull();
    await render('b', 5, false, undefined, 1);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用未知');
    await render('b', 5, false, undefined, 1, []);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 未知 / 未知 tokens');
  } finally {
    await f.close();
  }
});

test('unknown capacity stays unknown, real zero stays zero and over-capacity labels do not wrap the ring', async () => {
  const f = fixture();
  let tokens = 0,
    capacity: number | undefined = 500;
  const bridge = {
    request: async (request: NativeRequest) =>
      request.method === 'toolMessages.contextUsage'
        ? {
            ...page(request, 's', tokens),
            context: {
              modelId: 'route',
              contextSelectionId: 'context-s',
              totalInputTokens: tokens,
              ...(capacity === undefined ? {} : { contextWindowTokens: capacity }),
            },
          }
        : null,
  } as NativeBridge;
  const render = (view: number) =>
    act(async () =>
      f.root.render(<Harness bridge={bridge} selection={selected('s', view)} showSummary />),
    );
  try {
    await render(2);
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 0%',
    );
    expect(f.host.querySelector('[stroke-dasharray]')).toBeNull();
    const counts = () => f.host.querySelector('.summary-context-total span')?.textContent;
    expect(counts()).toBe('0 / 500 tokens');
    tokens = 200;
    capacity = undefined;
    await render(3);
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用未知',
    );
    expect(f.host.querySelector('[stroke-dasharray]')).toBeNull();
    expectZeroSummary(f.host);
    capacity = 100;
    await render(4);
    expect(counts()).toBe('200 / 100 tokens');
    expect(f.host.querySelector('[data-kind="skills"] dd')?.textContent).toBe('0');
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 200%',
    );
    expect(f.host.querySelector('[stroke-dasharray]')?.getAttribute('stroke-dasharray')).toBe(
      '100 100',
    );
  } finally {
    await f.close();
  }
});

test('image evidence waits for a new completed model receipt while keeping the original window', async () => {
  const f = fixture();
  const reads: string[] = [];
  const first = message();
  const image: Message = { ...first, id: 'image', seq: '2', role: 'tool' };
  const nextTool: Message = { ...image, id: 'another-tool', seq: '3' };
  const next: Message = { ...first, id: 'next-assistant', seq: '4', sourceIds: ['next-model'] };
  let imageAvailable = false;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      const id = request.messageIds[0]!;
      reads.push(id);
      if (!imageAvailable) return page(request, 's');
      if (id === next.id) return page(request, 's', 420);
      return {
        ...page(request, 's'),
        context: { modelId: 'route', contextSelectionId: 'context-s', contextWindowTokens: 500 },
      };
    },
  } as NativeBridge;
  const render = (messages: readonly Message[], viewLoading = false) =>
    act(async () =>
      f.root.render(
        <Harness bridge={bridge} selection={{ ...selected(), viewLoading }} messages={messages} />,
      ),
    );
  try {
    await render([first]);
    const ring = f.host.querySelector('.composer-context-usage')!;
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 68%');
    imageAvailable = true;
    await render([first, image]);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 68%');
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 340 / 500 tokens');
    expect(ring.getAttribute('aria-description')).toContain('缓存命中率 99%');

    const running: Message = { ...next, content: 'more', status: 'incomplete' };
    await render([first, image, nextTool], true);
    await render([first, image, nextTool, running]);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 650)));
    expect(reads).toEqual([first.id, first.id]);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 340 / 500 tokens');

    await render([first, image, nextTool, next]);
    expect(reads).toEqual([first.id, first.id, next.id]);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 84%');
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 420 / 500 tokens');
  } finally {
    await f.close();
  }
});

test('same-scope context refresh keeps the visible estimate and disclosure while stale replies are discarded', async () => {
  const f = fixture();
  const reads: Request[] = [];
  const closed: string[] = [];
  const inflight = new Map<string, (result: NativeContextUsagePage) => void>();
  const estimate = (
    request: Request,
    count = 340,
    window = 500,
    skills = 40,
    projectFiles = 12,
  ): NativeContextUsagePage => {
    const reading = page(request, 's', count, window);
    return {
      ...reading,
      context: {
        ...reading.context!,
        breakdown: {
          mcpTools: 10,
          systemTools: 10,
          systemPrompt: 10,
          skills,
          messages: count,
          projectFiles,
          other: 0,
          mcpToolCount: 1,
          mcpToolNames: ['example-tool'],
          projectFileCount: 1,
          projectFileNames: ['AGENTS.md'],
        },
      },
    };
  };
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method === 'toolMessages.close') closed.push(request.readId);
      if (request.method !== 'toolMessages.contextUsage') return null;
      reads.push(request);
      if (reads.length === 1) return estimate(request);
      return new Promise<NativeContextUsagePage>((resolve) =>
        inflight.set(request.readId, resolve),
      );
    },
  } as NativeBridge;
  const first = message();
  const next: Message = { ...message('s', '7'), id: 'new-answer', sourceIds: ['next-model'] };
  const tool = (seq: number): Message => ({
    ...first,
    id: `tool-${seq}`,
    seq: String(seq),
    role: 'tool',
  });
  const render = (
    messages: readonly Message[],
    selection: NativeSelection = selected(),
    modelRevision = 0,
  ) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          messages={messages}
          selection={selection}
          modelRevision={modelRevision}
          observeLoading
          showSummary
        />,
      ),
    );
  const complete = (request: Request, count: number, window = 500, skills = 200) =>
    act(async () => inflight.get(request.readId)!(estimate(request, count, window, skills, 29)));
  try {
    await render([first]);
    const ring = f.host.querySelector('.composer-context-usage')!;
    const meter = () => f.host.querySelector('.session-summary-overview meter');
    const breakdown = () => f.host.querySelector('.summary-context-tokens');
    const skillTokens = () => breakdown()?.querySelector('[data-kind="skills"] dd');
    const promptTokens = () => breakdown()?.querySelector('[data-kind="systemPrompt"] dd');
    const disclosure = () => f.host.querySelector<HTMLDetailsElement>('.summary-context-items');
    const initialMeter = meter();
    const initialBreakdown = breakdown();
    const initialSkillTokens = skillTokens();
    const initialPromptTokens = promptTokens();
    const initialDisclosure = disclosure()!;
    await act(async () => initialDisclosure.querySelector('summary')!.click());
    expect(initialDisclosure.open).toBe(true);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 68%');
    expect(initialSkillTokens?.textContent).toBe('40');
    expect(initialPromptTokens?.textContent).toBe('22');
    await render([first, tool(2)]);
    const originalRead = reads[1]!;
    const refreshing = { ...selected(), permissionUnavailable: true, viewLoading: true };
    for (let seq = 3; seq <= 6; seq++) await render([first, tool(seq)], refreshing);
    await render([first, next], refreshing);
    await render([first, next, tool(8)], refreshing);
    expect(reads).toHaveLength(2);
    expect(closed).toEqual([]);
    expect(f.host.querySelector('.composer-context-usage')).toBe(ring);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 68%');
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 340 / 500 tokens');
    expect(meter()).toBe(initialMeter);
    expect(meter()?.getAttribute('value')).toBe('340');
    expect(breakdown()).toBe(initialBreakdown);
    expect(skillTokens()?.textContent).toBe('40');
    expect(promptTokens()?.textContent).toBe('22');
    expect(disclosure()).toBe(initialDisclosure);
    expect(initialDisclosure.open).toBe(true);
    expect(ring.getAttribute('aria-description')).toContain('缓存命中率 99%');
    expect(ring.getAttribute('tabindex')).toBe('0');

    await complete(originalRead, 10, 10, 1);
    expect(reads).toHaveLength(2);
    expect(closed).toEqual([]);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 340 / 500 tokens');
    expect(skillTokens()?.textContent).toBe('40');
    expect(promptTokens()?.textContent).toBe('22');
    await render([first, next, tool(8)]);
    expect(reads).toHaveLength(3);
    expect(reads[2]?.messageIds).toEqual([next.id]);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 340 / 500 tokens');
    await complete(reads[2]!, 420);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 84%');
    expect(meter()).toBe(initialMeter);
    expect(meter()?.getAttribute('value')).toBe('420');
    expect(breakdown()).toBe(initialBreakdown);
    expect(skillTokens()).toBe(initialSkillTokens);
    expect(skillTokens()?.textContent).toBe('200');
    expect(promptTokens()).toBe(initialPromptTokens);
    expect(promptTokens()?.textContent).toBe('39');
    expect(disclosure()).toBe(initialDisclosure);
    expect(initialDisclosure.open).toBe(true);

    await render([first, next, tool(9)]);
    const revokedRead = reads[3]!;
    await render([first, next, tool(9)], { ...selected(), permissionUnavailable: true });
    expect(closed).toEqual([revokedRead.readId]);
    await complete(revokedRead, 200);
    expectZeroSummary(f.host);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 未知 / 未知 tokens');

    await render([first, next, tool(9)]);
    await complete(reads[4]!, 420);
    expect(ring.getAttribute('aria-label')).toBe('上下文占用约 84%');
    expect(skillTokens()?.textContent).toBe('200');
    await render([first, next, tool(9)], selected(), 1);
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 420 / 500 tokens');
  } finally {
    await f.close();
  }
});

test('a dispatched Model supplies the same summary and ring before history or its first reply', async () => {
  const f = fixture();
  const selection = selected();
  const execution = {
    id: 'active-model',
    sessionId: 's',
    originStoreId: 'store',
    runId: 'active-run',
    kind: 'model',
    status: 'dispatching',
    definitionId: 'route',
    definitionVersion: '1',
    resultRevision: '0',
    cancelRequestedAt: null,
    parentExecutionId: null,
  } as const;
  const observation: NativeExecutionObservation = {
    phase: 'fresh',
    generation: 1,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
    viewSelection: 2,
    historyEpoch: 0,
    observedCursor: '6',
    session: selection.session,
    runs: [
      {
        id: 'active-run',
        sessionId: 's',
        originStoreId: 'store',
        originCommandId: 'start',
        status: 'running',
        isActive: true,
        createdAt: 1,
        finishedAt: null,
        reason: null,
      },
    ],
    executions: [execution],
  };
  const requests: Request[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      const estimate = page(request, 's');
      return requests.length === 1
        ? { ...estimate, context: { ...estimate.context!, totalInputTokens: undefined } }
        : estimate;
    },
  } as NativeBridge;
  const render = (executionObservation: NativeExecutionObservation) =>
    act(async () =>
      f.root.render(
        <Harness
          {...{
            bridge,
            selection,
            executionObservation,
            messages: [],
            complete: false,
            showSummary: true,
          }}
        />,
      ),
    );
  const ring = () => f.host.querySelector('.composer-context-usage');
  try {
    await render(observation);
    expect(requests[0]).toMatchObject({ messageIds: [], activeExecutionId: execution.id });
    expect(ring()?.getAttribute('aria-description')).toContain('未知 / 500 tokens');
    expectZeroSummary(f.host);
    await act(async () => {
      await Bun.sleep(650);
    });
    expect(ring()?.getAttribute('aria-label')).toBe('上下文占用约 68%');
    expect(f.host.textContent).toContain('340 / 500 tokens');
    await render({ ...observation, executions: [{ ...execution, status: 'succeeded' }] });
    expect(requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

for (const failure of ['error', 'empty', 'timeout'] as const)
  test(`a transient context estimate ${failure} recovers without a new message or selection`, async () => {
    const f = fixture();
    let attempts = 0;
    const closed: string[] = [];
    const bridge = {
      request: async (request: NativeRequest) => {
        if (request.method === 'toolMessages.close') closed.push(request.readId);
        if (request.method !== 'toolMessages.contextUsage') return null;
        if (++attempts === 1) {
          if (failure === 'error') throw Error('context_estimate_changed');
          if (failure === 'timeout') throw Error('native_read_timeout');
          const initial = page(request, 's');
          delete initial.context;
          return initial;
        }
        return page(request, 's');
      },
    } as NativeBridge;
    try {
      await act(async () => f.root.render(<Harness bridge={bridge} />));
      expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
        '上下文占用未知',
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 650)));
      expect(attempts).toBe(2);
      expect(closed).toHaveLength(failure === 'timeout' ? 1 : 0);
      expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
        '上下文占用约 68%',
      );
    } finally {
      await f.close();
    }
  });

test('leaving a failed context scope cancels its scheduled retry without replacing the target metrics', async () => {
  const f = fixture();
  const reads: string[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      const id = request.messageIds[0]!.slice('message-'.length);
      reads.push(id);
      if (id === 's') throw Error('context_estimate_changed');
      return page(request, id, 100);
    },
  } as NativeBridge;
  try {
    await act(async () => f.root.render(<Harness bridge={bridge} />));
    await act(async () =>
      f.root.render(
        <Harness bridge={bridge} selection={selected('b', 3)} messages={[message('b')]} />,
      ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 650)));
    expect(reads).toEqual(['s', 'b']);
    expect(f.host.querySelector('.composer-context-usage')?.getAttribute('aria-label')).toBe(
      '上下文占用约 20%',
    );
  } finally {
    await f.close();
  }
});

test('changing the next model or binding keeps both displays without reading until a new receipt', async () => {
  const f = fixture();
  const oldBinding = 'a'.repeat(64);
  const newBinding = 'b'.repeat(64);
  let reads = 0;
  const nextReply = { ...message(), id: 'next-reply', seq: '2', sourceIds: ['next-model'] };
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      reads++;
      const newReply = request.messageIds[0] === nextReply.id;
      const reply = page(request, 's', newReply ? 410 : 340, newReply ? 1000 : 500);
      return {
        ...reply,
        context: {
          ...reply.context!,
          reportedBaseline: true,
          modelBindingDigest: newReply ? newBinding : oldBinding,
          breakdown: {
            mcpTools: 0,
            systemTools: 0,
            systemPrompt: 10,
            projectFiles: 0,
            skills: 0,
            messages: 21,
            other: 0,
          },
        },
      };
    },
  } as NativeBridge;
  const render = (
    modelBindingDigest: string,
    modelRevision: number,
    modelContextWindow: number,
    messages = [message()],
    modelId = 'route',
  ) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          modelId={modelId}
          showSummary
          modelBindingDigest={modelBindingDigest}
          modelRevision={modelRevision}
          modelContextWindow={modelContextWindow}
          messages={messages}
        />,
      ),
    );
  const estimate = () =>
    f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description');
  try {
    await render(oldBinding, 0, 500);
    expect(estimate()).toContain('340 / 500');
    const summary = f.host.querySelector('.session-summary-overview')!;
    const ring = f.host.querySelector('.composer-context-usage')!;
    const observer = new f.dom.window.MutationObserver((records) => mutations.push(...records));
    const mutations: MutationRecord[] = [];
    for (const element of [summary, ring])
      observer.observe(element, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true,
      });
    await render(newBinding, 1, 1000, [message()], 'other');
    expect(f.host.textContent).toContain('other');
    expect(estimate()).toContain('340 / 500');
    await render(newBinding, 1, 1000);
    expect(estimate()).toContain('340 / 500');
    expect(reads).toBe(1);
    mutations.push(...observer.takeRecords());
    observer.disconnect();
    expect(mutations).toHaveLength(0);
    await render(newBinding, 1, 1000, [message(), nextReply]);
    expect(estimate()).toContain('410 / 1000');
    expect(reads).toBe(2);
  } finally {
    await f.close();
  }
});

test.each([
  true,
  false,
])('reported context labels only independent legacy estimates and stays stable on rebind (calibrated=%s)', async (calibrated) => {
  const f = fixture();
  const binding = 'a'.repeat(64);
  const breakdown = {
    mcpTools: 283,
    systemTools: 6744,
    systemPrompt: 2786,
    skills: 686,
    messages: calibrated ? 17393 : 39675,
    projectFiles: 0,
    other: 0,
  };
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      const reply = page(request, 's', 27892, 262144);
      return {
        ...reply,
        context: {
          ...reply.context!,
          reportedBaseline: true,
          modelBindingDigest: binding,
          breakdown,
        },
      };
    },
  } as NativeBridge;
  const render = (modelBindingDigest: string, modelRevision: number) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          modelId="route"
          modelBindingDigest={modelBindingDigest}
          modelRevision={modelRevision}
          modelContextWindow={262144}
          showSummary
        />,
      ),
    );
  const summary = () => f.host.querySelector('.session-summary-overview')!;
  const meter = () => summary().querySelector('meter')?.getAttribute('value');
  const basis = () => summary().querySelector('[data-context-breakdown-basis]');
  try {
    await render(binding, 0);
    expect(meter()).toBe('27892');
    expect(summary().querySelector('.summary-context-total')?.textContent).toContain(
      '27.2K / 256K tokens',
    );
    if (calibrated) expect(basis()).toBeNull();
    else expect(basis()?.textContent).toContain('分项为独立本地估算');
    expect(summary().querySelector('[data-kind="messages"] dd')?.getAttribute('title')).toBe(
      calibrated ? '17393 tokens' : '39675 tokens',
    );
    expect(summary().querySelector('[data-kind="systemTools"] dd')?.getAttribute('title')).toBe(
      '6744 tokens',
    );
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('上下文估算 27892 / 262144');
    await render('b'.repeat(64), 1);
    expect(meter()).toBe('27892');
    expect(summary().querySelector('.summary-context-total')?.textContent).not.toContain(
      '实测基线',
    );
    expect(summary().querySelector('[data-kind="messages"] dd')?.getAttribute('title')).toBe(
      calibrated ? '17393 tokens' : '39675 tokens',
    );
  } finally {
    await f.close();
  }
});

test('a completed compression reset clears and rereads the same message after an evidence wait', async () => {
  const f = fixture();
  let reads = 0;
  let finishRead: (() => void) | undefined;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      const reply = page(request, 's', 340, 500);
      if (++reads === 1)
        return {
          ...reply,
          context: { modelId: 'route', contextWindowTokens: 500, contextSelectionId: 'context-s' },
        };
      await new Promise<void>((resolve) => {
        finishRead = resolve;
      });
      return reply;
    },
  } as NativeBridge;
  const render = (observedCursor: string, checkpoint?: number, reset = false) =>
    act(async () => {
      const run: Run | undefined = reset
        ? {
            id: 'completed-reset',
            sessionId: 's',
            originStoreId: 'store',
            originCommandId: 'reset',
            status: 'completed',
            compressionReset: true,
            isActive: false,
            createdAt: 11,
            finishedAt: 12,
            reason: null,
          }
        : undefined;
      const selection = {
        ...selected(),
        historyCursor: observedCursor,
        session: { ...selected().session, nextSeq: observedCursor },
      };
      f.root.render(
        <Harness
          bridge={bridge}
          modelId="route"
          selection={selection}
          executionObservation={{
            phase: 'fresh',
            generation: 1,
            storeId: 'store',
            sessionId: 's',
            workspaceId: 'w',
            viewSelection: 2,
            historyEpoch: 0,
            observedCursor,
            session: selection.session,
            runs: run ? [run] : [],
            executions: [],
            ...(checkpoint
              ? {
                  compressionContextUsage: {
                    modelId: 'route',
                    contextSelectionId: 'context-s',
                    totalInputTokens: checkpoint,
                    contextWindowTokens: 500,
                  },
                }
              : {}),
          }}
        />,
      );
    });
  const estimate = () =>
    f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description');
  try {
    await render('10');
    expect(estimate()).toContain('未知 / 500');
    await render('11', 111);
    expect(estimate()).toContain('111 / 500');
    await render('12', undefined, true);
    expect(reads).toBe(2);
    expect(estimate()).toContain('未知 / 500');
    await act(async () => finishRead?.());
    expect(estimate()).toContain('340 / 500');
  } finally {
    await f.close();
  }
});

function activeUsageObservation(
  revision: string,
  status: 'dispatching' | 'succeeded' = 'dispatching',
) {
  const selection = selected();
  return {
    phase: 'fresh',
    generation: 1,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
    viewSelection: 2,
    historyEpoch: 0,
    observedCursor: '6',
    session: selection.session,
    runs: [
      {
        id: 'run-s',
        sessionId: 's',
        originStoreId: 'store',
        originCommandId: 'start',
        status: 'running',
        isActive: true,
        createdAt: 1,
        finishedAt: null,
        reason: null,
      },
    ],
    executions: [
      {
        id: 'active-model',
        sessionId: 's',
        originStoreId: 'store',
        runId: 'run-s',
        kind: 'model',
        status,
        definitionId: 'route',
        definitionVersion: '1',
        resultRevision: revision,
        cancelRequestedAt: null,
        parentExecutionId: null,
      },
    ],
  } satisfies NativeExecutionObservation;
}

test('same active model receipt revision wakes exact context read without waiting for retry or a new message', async () => {
  const f = fixture();
  const waiting = Promise.withResolvers<NativeContextUsagePage>();
  const requests: Request[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      return requests.length === 1 ? waiting.promise : page(request, 's', 113001, 262144);
    },
  } as NativeBridge;
  const render = (observation: NativeExecutionObservation) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          executionObservation={observation}
          messages={[]}
          complete={false}
        />,
      ),
    );
  try {
    await render(activeUsageObservation('0'));
    expect(requests).toHaveLength(1);
    await render({ ...activeUsageObservation('0'), observedCursor: '9' });
    expect(requests).toHaveLength(1);
    await render(activeUsageObservation('1', 'succeeded'));
    expect(requests).toHaveLength(1); // one in-flight read, no fanout
    await act(async () => waiting.resolve(page(requests[0]!, 's', 20000, 262144)));
    expect(requests).toHaveLength(2);
    expect(requests.map((r) => r.activeExecutionId)).toEqual(['active-model', 'active-model']);
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('113001 / 262144 tokens');
  } finally {
    waiting.resolve(page(requests[0]!, 's'));
    await f.close();
  }
});

test('exact estimate-ready event wakes a same active request even after all scheduled retries have stopped', async () => {
  const f = fixture();
  let attempts = 0,
    ready = false;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      attempts++;
      const result = page(request, 's', 113001, 262144);
      return ready
        ? result
        : { ...result, context: { ...result.context!, totalInputTokens: undefined } };
    },
  } as NativeBridge;
  let wake!: ReturnType<typeof useNativeContextUsage>['estimateReady'];
  function Usage() {
    const facts = useNativeContextUsage({
      bridge,
      generation: 1,
      selection: selected(),
      executionObservation: activeUsageObservation('0'),
      historyEpoch: 0,
      messages: [],
      historyComplete: false,
    });
    wake = facts.estimateReady;
    return <output>{facts.metrics?.totalInputTokens}</output>;
  }
  // Collapse only the hook's existing backoff durations; leave the actual
  // bridge deadline and React timers untouched.
  const original = globalThis.setTimeout;
  const retryDelays = new Set([500, 1000, 2000, 4000, 8000, 16000, 30000]);
  globalThis.setTimeout = ((
    callback: Parameters<typeof setTimeout>[0],
    delay?: number,
    ...args: unknown[]
  ) =>
    original(callback, delay && retryDelays.has(delay) ? 0 : delay, ...args)) as typeof setTimeout;
  try {
    await act(async () => f.root.render(<Usage />));
    for (let i = 0; i < 20 && attempts < 8; i++)
      await act(async () => {
        await Bun.sleep(5);
      });
    expect(attempts).toBe(8);
    await act(async () => {
      await Bun.sleep(20);
    });
    expect(attempts).toBe(8);
    ready = true;
    await act(async () =>
      wake({ kind: 'context.estimateReady', generation: 1, storeId: 'store', sessionId: 'other' }),
    );
    expect(attempts).toBe(8);
    await act(async () =>
      wake({ kind: 'context.estimateReady', generation: 1, storeId: 'store', sessionId: 's' }),
    );
    expect(attempts).toBe(9);
    expect(f.host.querySelector('output')?.textContent).toBe('113001');
  } finally {
    globalThis.setTimeout = original;
    await f.close();
  }
});

test('old active estimate stays stable during capacity-only refresh and next assembly recovers', async () => {
  const f = fixture();
  const pending = Promise.withResolvers<NativeContextUsagePage>();
  let attempts = 0;
  const requests: Request[] = [];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      if (++attempts === 1) return page(request, 's', 80000, 262144);
      if (attempts === 2) return pending.promise;
      return page(request, 's', 113001, 262144);
    },
  } as NativeBridge;
  const render = (observation: NativeExecutionObservation) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          executionObservation={observation}
          messages={[]}
          complete={false}
          cached={94}
          showSummary
          observeLoading
        />,
      ),
    );
  const ring = () => f.host.querySelector('.composer-context-usage')!;
  const meter = () => f.host.querySelector('.session-summary-overview meter');
  try {
    await render(activeUsageObservation('0'));
    expect(ring().getAttribute('aria-description')).toContain('上下文估算 80000 / 262144 tokens');
    expect(meter()?.getAttribute('value')).toBe('80000');
    await render(activeUsageObservation('1', 'succeeded'));
    expect(ring().getAttribute('aria-label')).toContain('上下文占用约');
    expect(ring().getAttribute('aria-description')).toContain('上下文估算 80000 / 262144 tokens');
    expect(meter()?.getAttribute('value')).toBe('80000');
    await act(async () =>
      pending.resolve({
        ...page(requests[1]!, 's'),
        context: { modelId: 'route', contextSelectionId: 'context-s', contextWindowTokens: 262144 },
      }),
    );
    expect(ring().getAttribute('aria-label')).toContain('上下文占用约');
    expect(ring().getAttribute('aria-description')).toContain('上下文估算 80000 / 262144 tokens');
    expect(ring().getAttribute('aria-description')).toContain('缓存命中率 94%');
    expect(meter()?.getAttribute('value')).toBe('80000');
    const next = activeUsageObservation('0');
    await render({ ...next, executions: [{ ...next.executions[0]!, id: 'new-model' }] });
    expect(requests.at(-1)?.activeExecutionId).toBe('new-model');
    expect(ring().getAttribute('aria-description')).toContain('上下文估算 113001 / 262144 tokens');
    expect(ring().getAttribute('aria-description')).not.toContain('上次');
    expect(meter()?.getAttribute('value')).toBe('113001');
  } finally {
    pending.resolve(page(requests[1]!, 's'));
    await f.close();
  }
});

for (const mode of ['same-route', 'changed-binding', 'changed-window'] as const)
  test(`completed conversation retains only a compatible previous projection during next Run summary: ${mode}`, async () => {
    const f = fixture();
    const binding = 'a'.repeat(64),
      newBinding = mode === 'changed-binding' ? 'b'.repeat(64) : binding;
    const newWindow = mode === 'changed-window' ? 128000 : 262144;
    const pending = Promise.withResolvers<NativeContextUsagePage>();
    const requests: Request[] = [];
    const bridge = {
      request: async (request: NativeRequest) => {
        if (request.method !== 'toolMessages.contextUsage') return null;
        requests.push(request);
        if (requests.length === 1)
          return {
            ...page(request, 's', 229267, 262144),
            context: {
              ...page(request, 's', 229267, 262144).context!,
              modelBindingDigest: binding,
            },
          };
        if (requests.length === 2) return pending.promise;
        return {
          ...page(request, 's', 14880, newWindow),
          context: {
            ...page(request, 's', 14880, newWindow).context!,
            modelBindingDigest: newBinding,
          },
        };
      },
    } as NativeBridge;
    const active = (id: string, revision = '0') => {
      const base = activeUsageObservation(revision);
      return {
        ...base,
        runs: [{ ...base.runs[0]!, id: 'new-run' }],
        executions: [{ ...base.executions[0]!, id, runId: 'new-run' }],
      };
    };
    const render = (observation?: NativeExecutionObservation) =>
      act(async () =>
        f.root.render(
          <Harness
            bridge={bridge}
            executionObservation={observation}
            modelId="route"
            modelContextWindow={262144}
            modelBindingDigest={binding}
            messages={[message()]}
            showSummary
            observeLoading
          />,
        ),
      );
    const ring = () => f.host.querySelector('.composer-context-usage')!;
    const meter = () => f.host.querySelector('.session-summary-overview meter');
    try {
      await render();
      expect(ring().getAttribute('aria-description')).toContain('229267 / 262144 tokens');
      const total = () => f.host.querySelector('.summary-context-total')!.textContent;
      const before = total();
      await render(active('summary-model'));
      expect(requests.at(-1)?.activeExecutionId).toBe('summary-model');
      expect(ring().getAttribute('aria-label')).toBe('上下文占用约 87.5%');
      expect(total()).toBe(before);
      expect(meter()?.closest('[aria-busy="true"]')).toBeNull();
      expect(f.host.textContent).not.toContain('待更新');
      await act(async () =>
        pending.resolve({
          ...page(requests[1]!, 's'),
          context: {
            modelId: 'route',
            contextSelectionId: 'context-s',
            contextWindowTokens: newWindow,
            modelBindingDigest: newBinding,
          },
        }),
      );
      if (mode === 'same-route') {
        expect(ring().getAttribute('aria-description')).toContain(
          '上下文估算 229267 / 262144 tokens',
        );
        expect(meter()?.getAttribute('value')).toBe('229267');
      } else {
        expect(ring().getAttribute('aria-description')).not.toContain('229267');
        expectZeroSummary(f.host);
      }
      await render(active('new-business-model'));
      expect(requests.at(-1)?.activeExecutionId).toBe('new-business-model');
      expect(ring().getAttribute('aria-description')).toContain(`14880 / ${newWindow} tokens`);
      expect(ring().getAttribute('aria-label')).not.toContain('上次估算');
    } finally {
      pending.resolve(page(requests[1] ?? requests[0]!, 's'));
      await f.close();
    }
  });

test('same exact active estimate-ready refresh marks previous value until new receipt settles', async () => {
  const f = fixture();
  const waiting = Promise.withResolvers<NativeContextUsagePage>();
  const requests: Request[] = [];
  let wake!: ReturnType<typeof useNativeContextUsage>['estimateReady'];
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      requests.push(request);
      return requests.length === 1 ? page(request, 's', 340) : waiting.promise;
    },
  } as NativeBridge;
  function Usage() {
    const facts = useNativeContextUsage({
      bridge,
      generation: 1,
      selection: selected(),
      executionObservation: activeUsageObservation('0'),
      historyEpoch: 0,
      messages: [],
      historyComplete: false,
    });
    wake = facts.estimateReady;
    return (
      <output
        data-previous={
          facts.metrics && 'previousEstimate' in facts.metrics
            ? String(facts.metrics.previousEstimate)
            : ''
        }
      >
        {facts.metrics?.totalInputTokens}
      </output>
    );
  }
  try {
    await act(async () => f.root.render(<Usage />));
    expect(f.host.querySelector('output')?.textContent).toBe('340');
    expect(f.host.querySelector('output')?.getAttribute('data-previous')).toBe('');
    await act(async () =>
      wake({ kind: 'context.estimateReady', generation: 1, storeId: 'store', sessionId: 's' }),
    );
    expect(requests).toHaveLength(2);
    expect(f.host.querySelector('output')?.textContent).toBe('340');
    expect(f.host.querySelector('output')?.getAttribute('data-previous')).toBe('true');
    await act(async () => waiting.resolve(page(requests[1]!, 's', 420)));
    expect(f.host.querySelector('output')?.textContent).toBe('420');
    expect(f.host.querySelector('output')?.getAttribute('data-previous')).toBe('');
  } finally {
    waiting.resolve(page(requests[1] ?? requests[0]!, 's'));
    await f.close();
  }
});

test('only the ring shows the last receipt until the summary receives a forecast', async () => {
  const f = fixture();
  let forecast = true;
  const bridge = {
    request: async (request: NativeRequest) =>
      request.method === 'toolMessages.contextUsage'
        ? {
            ...page(request, 's', forecast ? 177898 : 190000, 262144),
            context: {
              modelId: 'route',
              contextSelectionId: 'context-s',
              totalInputTokens: forecast ? 177898 : 190000,
              reportedBaseline: true,
              contextWindowTokens: 262144,
              usableInputTokens: 246784,
              lastActualInput: { executionId: 'model-s', inputTokens: 177898 },
              ...(forecast ? { forecastUnavailable: true } : {}),
            },
          }
        : null,
  } as NativeBridge;
  const render = (view: number) =>
    act(async () =>
      f.root.render(<Harness bridge={bridge} selection={selected('s', view)} showSummary />),
    );
  try {
    await render(2);
    const ring = f.host.querySelector('.composer-context-usage')!;
    const heading = () =>
      f.host.querySelector('.summary-context-total')?.previousElementSibling?.textContent;
    expect(heading()).toBe('上下文');
    expect(ring.getAttribute('aria-label')).toContain('上次实际输入');
    expect(ring.getAttribute('aria-description')).toContain('上次实际输入 177898 / 262144 tokens');
    expect(ring.getAttribute('aria-description')).toContain('下次估算未知');
    const total = f.host.querySelector('.summary-context-total')!;
    expectZeroSummary(f.host);
    expect(f.host.textContent).not.toContain('上次实际输入');
    expect(f.host.textContent).not.toContain('下次估算未知');
    expect(f.host.textContent).not.toContain('可用输入预算占用');
    expect(f.host.textContent).not.toContain('100.7');
    forecast = false;
    await render(3);
    expect(heading()).toBe('上下文');
    expect(f.host.querySelector('.summary-context-total')).toBe(total);
    expect(total.querySelector('strong')?.textContent).toBe('约 72.5%');
    expect(f.host.querySelector('.summary-context-meter meter')?.getAttribute('value')).toBe(
      '190000',
    );
    expect(f.host.textContent).not.toContain('上次实际输入');
    expect(ring.getAttribute('aria-description')).toContain('上下文估算 190000 / 262144 tokens');
    expect(ring.getAttribute('aria-description')).not.toContain('上次实际输入');
    expect(f.host.textContent).not.toContain('可用输入预算占用');
  } finally {
    await f.close();
  }
});

test('summary keeps the settled estimate until a new active request reports its own input', async () => {
  const f = fixture();
  let settled = false;
  const bridge = {
    request: async (request: NativeRequest) => {
      if (request.method !== 'toolMessages.contextUsage') return null;
      const active = request.activeExecutionId;
      const result = page(request, 's', settled ? 420 : active ? 350 : 340);
      if (active)
        result.context!.lastActualInput = {
          executionId: settled ? 'active-model' : 'model-s',
          inputTokens: settled ? 410 : 330,
        };
      return result;
    },
  } as NativeBridge;
  const render = (executionObservation?: NativeExecutionObservation) =>
    act(async () =>
      f.root.render(
        <Harness bridge={bridge} executionObservation={executionObservation} showSummary />,
      ),
    );
  const summary = () => f.host.querySelector('.summary-context-total span')?.textContent;
  try {
    await render();
    expect(summary()).toBe('340 / 500 tokens');
    await render(activeUsageObservation('0'));
    expect(summary()).toBe('340 / 500 tokens');
    expect(
      f.host.querySelector('.composer-context-usage')?.getAttribute('aria-description'),
    ).toContain('350 / 500 tokens');
    settled = true;
    await render(activeUsageObservation('1', 'succeeded'));
    expect(summary()).toBe('420 / 500 tokens');
  } finally {
    await f.close();
  }
});

test('a cancelled run without a new reply releases the previous sidebar estimate', async () => {
  const f = fixture();
  let count = 340;
  const bridge = {
    request: async (request: NativeRequest) =>
      request.method === 'toolMessages.contextUsage' ? page(request, 's', count) : null,
  } as NativeBridge;
  const active = { ...activeUsageObservation('0'), executions: [] };
  const input: Message = { ...message('s', '2'), role: 'user', id: 'next', sourceIds: [] };
  const render = (observation?: NativeExecutionObservation) =>
    act(async () =>
      f.root.render(
        <Harness
          bridge={bridge}
          executionObservation={observation}
          messages={observation ? [message(), input] : [message()]}
          showSummary
        />,
      ),
    );
  const summary = () => f.host.querySelector('.summary-context-total span')?.textContent;
  try {
    await render();
    count = 350;
    await render(active);
    expect(summary()).toBe('340 / 500 tokens');
    await render({
      ...active,
      runs: [{ ...active.runs[0]!, isActive: false, status: 'cancelled', finishedAt: 2 }],
    });
    expect(summary()).toBe('350 / 500 tokens');
  } finally {
    await f.close();
  }
});
