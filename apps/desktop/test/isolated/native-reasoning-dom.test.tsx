import { expect, test } from 'bun:test';
import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { ModelOutputMessage } from '@kite-ai/ui';
import {
  Conversation,
  ConversationActivityContext,
  MessageContent,
  SessionPage,
} from '@kite-ai/ui/desktop';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ConversationCache } from '../../../../packages/ui/src/desktop/ConversationCache';
import { desktopMessages } from '../../src/native-presentation';
import {
  NativeReasoningCache,
  rememberNativeReasoningSnapshot,
  renderNativeReasoning,
} from '../../src/native-reasoning';
import { desktopTranscript } from '../../src/native-transcript';
import type { NativeRunFact } from '../../src/tool-messages-bridge';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const user: Message = {
  id: 'user',
  sessionId: 's',
  runId: 'r',
  seq: '1',
  role: 'user',
  status: 'complete',
  content: 'Explain the project',
};
const thought: Message = {
  id: 'partial_model',
  sessionId: 's',
  runId: 'r',
  seq: '2',
  role: 'assistant',
  status: 'incomplete',
  content: '',
  firstOutput: 'reasoning',
  sourceIds: ['model'],
};
const run: NativeRunFact = {
  id: 'r',
  sessionId: 's',
  originStoreId: 'store',
  status: 'running',
  isActive: true,
  createdAt: 1000,
  finishedAt: null,
  reason: null,
};

for (const mode of ['inline', 'artifact'] as const)
  test(`Native reasoning-only ${mode} stays a status and starts streaming only when actual text arrives`, async () => {
    const dom = new JSDOM('<div id="root"></div>', {
      url: 'http://localhost',
      pretendToBeVisual: true,
    });
    const restoreLayout = prepareDesktopDom(dom);
    const previous = { window: globalThis.window, document: globalThis.document };
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const host = dom.window.document.getElementById('root')!,
      root = createRoot(host);
    const observed: string[] = [];
    const observer = new dom.window.MutationObserver(() => observed.push(host.textContent ?? ''));
    observer.observe(host, { childList: true, subtree: true, characterData: true });
    let reads = 0;
    let current: Message = {
      ...thought,
      ...(mode !== 'inline'
        ? {
            outputBody: {
              kind: 'model_output',
              executionId: 'model',
              complete: false,
              contentBytes: '0',
              reasoningBytes: '70000',
              toolCallCount: 0,
            },
          }
        : {}),
    };
    async function render(message: Message, state = run) {
      const messages = [
        user,
        // A failed/retried Model can leave its original incomplete reasoning
        // prefix in history. It must not own a later attempt's activity label.
        { ...thought, id: 'old_attempt', sourceIds: ['old_model'] },
        { ...message, seq: '3' },
      ];
      const transcript = desktopTranscript({
        messages,
        runs: [state],
        tools: [],
        storeId: 'store',
        sessionId: 's',
      });
      await act(async () =>
        root.render(
          <SessionPage
            workspaces={[]}
            sessionLabel="reasoning"
            readingKey="s"
            loading={false}
            connected
            connectionLabel="local"
            actions={{}}
            messages={transcript.messages}
            turnActivity={transcript.turnActivity}
            renderMessageContent={(model) => (
              <ModelOutputMessage
                message={messages.find((entry) => entry.id === model.id)!}
                storeId="store"
                renderText={(text) => <MessageContent text={text} />}
                onRead={async () => {
                  reads++;
                  throw Error('unexpected_body_read');
                }}
              />
            )}
          />,
        ),
      );
      return transcript;
    }
    try {
      const reasoning = await render(current);
      expect(reasoning.messages.find((message) => message.id === current.id)?.role).toBe(
        'thinking',
      );
      expect(host.textContent).toContain('正在思考');
      expect(host.querySelector('.message.assistant')).toBeNull();
      expect(host.querySelector('.model-output-message')).toBeNull();
      expect(host.querySelectorAll('.response-status')).toHaveLength(1);
      expect(host.querySelector('.response-status')?.textContent).toBe('正在思考');
      expect(host.querySelector('.agent-turn-summary')).toBeNull();
      expect(host.textContent).not.toContain('查看完整回复');
      expect(reads).toBe(0);

      current = {
        ...current,
        content: 'PUBLIC_ANSWER_PREFIX',
        ...(current.outputBody
          ? { outputBody: { ...current.outputBody, contentBytes: '20' } }
          : {}),
      };
      const answering = await render(current);
      expect(answering.messages.find((message) => message.id === current.id)?.role).toBe(
        'assistant',
      );
      expect(host.querySelector('.message.assistant')?.textContent).toContain(
        'PUBLIC_ANSWER_PREFIX',
      );
      expect(host.querySelector('.response-status')).toBeNull();
      expect(host.querySelector('[data-final-reply="true"]')).toBeNull();
      expect(host.querySelector('.agent-turn-status-label')?.textContent).toBe('进行中');
      const running = host.querySelector('.agent-turn-status-label');

      // More reasoning does not change the original first channel or retract actual text.
      current = {
        ...current,
        ...(current.outputBody
          ? { outputBody: { ...current.outputBody, reasoningBytes: '80000' } }
          : {}),
      };
      await render(current);
      expect(host.querySelector('.message.assistant')?.textContent).toContain(
        'PUBLIC_ANSWER_PREFIX',
      );
      current = {
        ...current,
        status: 'complete',
        ...(current.outputBody ? { outputBody: { ...current.outputBody, complete: true } } : {}),
      };
      await render(current);
      expect(host.querySelector('[data-final-reply="true"]')).toBeNull();
      expect(host.querySelector('.agent-turn-status-label')).toBe(running);
      expect(host.querySelector('.response-status')).toBeNull();
      await render(current, { ...run, status: 'completed', isActive: false, finishedAt: 3000 });
      expect(host.querySelectorAll('[data-final-reply="true"]')).toHaveLength(1);
      expect(host.querySelector('.agent-turn-final')?.textContent).toContain(
        'PUBLIC_ANSWER_PREFIX',
      );
      expect(host.querySelector('.response-status')).toBeNull();
      expect(reads).toBe(0);
      expect(observed.some((text) => text.includes('正在思考'))).toBe(true);
    } finally {
      observer.disconnect();
      await act(async () => root.unmount());
      restoreLayout();
      Object.assign(globalThis, previous);
      if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
      else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      dom.window.close();
    }
  });

test('a hidden compression row cannot displace the following thought and prose', () => {
  const transcript = desktopTranscript({
    traceTurns: true,
    messages: [
      user,
      {
        ...thought,
        id: 'compressing',
        sourceIds: ['compression'],
        compression: { id: 'compression', trigger: 'automatic', status: 'running' },
      },
      { ...thought, seq: '3', content: 'Stage text' },
    ],
    runs: [run],
    tools: [],
    storeId: 'store',
    sessionId: 's',
  });
  expect(
    transcript.messages.filter((row) => row.reasoningSource).map((row) => row.reasoningSource),
  ).toEqual([thought.id]);
  expect(transcript.messages.find((row) => row.id === thought.id)?.text).toBe('Stage text');
});

test('settling an artifact with an empty preview keeps its thought and body mounted', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const restore = prepareDesktopDom(dom);
  const previous = { window: globalThis.window, document: globalThis.document };
  const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const draw = async (complete: boolean, text: string) => {
    const transcript = desktopTranscript({
      traceTurns: true,
      messages: [
        user,
        {
          ...thought,
          status: complete ? 'complete' : 'incomplete',
          outputBody: {
            kind: 'model_output',
            executionId: 'model',
            complete,
            contentBytes: String(text.length),
            reasoningBytes: '70000',
            toolCallCount: 0,
          },
        },
      ],
      runs: [run],
      tools: [],
      storeId: 'store',
      sessionId: 's',
    });
    await act(async () =>
      root.render(
        <Conversation
          selected
          connected
          loading={false}
          traceTurns
          saveReading={() => {}}
          messages={transcript.messages}
          turnActivity={transcript.turnActivity}
          renderMessageContent={(row) => (row.id === thought.id ? text : row.text)}
        />,
      ),
    );
  };
  try {
    await draw(false, '');
    const heading = host.querySelector('.conversation-reasoning');
    expect(heading).not.toBeNull();
    expect(host.querySelector('.message.assistant')).toBeNull();
    await draw(false, 'Stage');
    const body = host.querySelector('.message.assistant');
    expect(body).not.toBeNull();
    await draw(false, 'Stage text');
    await draw(true, 'Stage text');
    expect(host.querySelector('.message.assistant')).toBe(body);
    expect(body?.textContent).toContain('Stage text');
    expect(host.querySelector('.conversation-reasoning')).toBe(heading);
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, previous);
    if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    restore();
    dom.window.close();
  }
});

test('Native phase presentation retains real content, complete history and compression identity', () => {
  const pendingBody = {
    ...thought,
    outputBody: {
      kind: 'model_output' as const,
      executionId: 'model',
      complete: false,
      contentBytes: '8',
      reasoningBytes: '70000',
      toolCallCount: 0,
    },
  };
  const messages: Message[] = [
    { ...thought, content: 'Actual reply' },
    pendingBody,
    { ...thought, status: 'complete', content: 'Complete reply' },
    { ...thought, compression: { id: 'compression', trigger: 'automatic', status: 'running' } },
    { ...thought, firstOutput: 'tool_calls' },
    { ...thought, firstOutput: 'content' },
    { ...thought, content: ' \n' },
    { ...thought, contentFormat: 'unsupported' },
    {
      ...pendingBody,
      outputBody: { ...pendingBody.outputBody, contentBytes: '0', readAvailability: 'unsupported' },
    },
    {
      ...pendingBody,
      firstOutput: 'tool_calls',
      outputBody: { ...pendingBody.outputBody, contentBytes: '0' },
    },
    { ...thought, firstOutput: undefined },
    {
      ...pendingBody,
      firstOutput: undefined,
      outputBody: { ...pendingBody.outputBody, contentBytes: '0' },
    },
  ];
  const presented = desktopMessages(messages);
  expect(presented.map((message) => message.role)).toEqual(
    messages.filter((message) => !message.compression).map(() => 'assistant'),
  );
  expect(presented[0]!.text).toBe('Actual reply');
  expect(presented[1]!.text).toBe('');
  expect(presented[2]!.text).toBe('Complete reply');
  expect(presented.some((message) => message.systemKind === 'compaction')).toBe(false);
  expect(presented[5]!.text).toBe(' \n');
});

test('the completed reasoning toggle avoids quick loading flicker and reports a real slow read', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayout = prepareDesktopDom(dom);
  const previous = { window: globalThis.window, document: globalThis.document };
  const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const cache = new NativeReasoningCache();
  const pending: {
    signal: AbortSignal;
    resolve: (text: string) => void;
    reject: (error: Error) => void;
  }[] = [];
  const source = { ...thought, status: 'complete' as const };
  const feedback = () => host.querySelector<HTMLElement>('[data-reasoning-read-state]');
  try {
    await act(async () =>
      root.render(
        <Conversation
          traceTurns
          selected
          connected
          loading={false}
          saveReading={() => {}}
          turnActivity={{ turnId: 'r', status: 'running' }}
          messages={[
            {
              id: 'thought',
              turnId: 'r',
              role: 'thinking',
              text: '',
              reasoningSource: source.id,
              settled: true,
            },
          ]}
          renderReasoning={(entry, open) =>
            renderNativeReasoning({
              scope: 'exact-store/session',
              original: entry.reasoningSource === source.id ? source : undefined,
              open,
              cache,
              read: (signal) =>
                new Promise((resolve, reject) => pending.push({ signal, resolve, reject })),
            })
          }
        />,
      ),
    );
    const heading = host.querySelector<HTMLButtonElement>('.conversation-reasoning > button')!;
    expect(heading).not.toBeNull();
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(feedback()).toBeNull();
    expect(pending).toHaveLength(0);

    await act(async () => heading.click());
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    const panel = dom.window.document.getElementById(heading.getAttribute('aria-controls')!)!;
    expect(feedback()).toBeNull();
    await act(async () => Bun.sleep(200));
    expect(panel.contains(feedback())).toBe(true);
    expect(feedback()?.dataset.reasoningReadState).toBe('loading');
    expect(feedback()?.querySelector('[role="status"]')?.textContent?.length).toBeGreaterThan(0);
    expect(pending).toHaveLength(1);

    await act(async () => pending[0]!.reject(Error('PRIVATE_FIXTURE_FAILURE')));
    expect(feedback()?.dataset.reasoningReadState).toBe('unavailable');
    expect(panel.textContent).not.toContain('PRIVATE_FIXTURE_FAILURE');
    await act(async () => feedback()!.querySelector('button')!.click());
    expect(feedback()).toBeNull();
    expect(pending).toHaveLength(2);

    await act(async () => heading.click());
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(pending[1]!.signal.aborted).toBe(true);
    await act(async () => pending[1]!.resolve('STALE_CLOSED_DISCLOSURE'));
    expect(panel.textContent).not.toContain('STALE_CLOSED_DISCLOSURE');

    await act(async () => heading.click());
    expect(pending).toHaveLength(3);
    expect(feedback()).toBeNull();
    await act(async () => pending[2]!.resolve('VERIFIED_REASONING'));
    expect(feedback()).toBeNull();
    expect(panel.querySelector('.reasoning-text')?.textContent).toBe('VERIFIED_REASONING');
    expect(host.querySelector('.conversation-reasoning > button')).toBe(heading);
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    Object.assign(globalThis, previous);
    if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    dom.window.close();
  }
});

test('a completed disclosure immediately reuses a verified public reply snapshot without another body read', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const prior = { window: globalThis.window, document: globalThis.document };
  const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const cache = new NativeReasoningCache();
  const scope = 'exact-store/session';
  const original: Message = {
    ...thought,
    status: 'complete',
    outputBody: {
      kind: 'model_output',
      executionId: 'model',
      complete: true,
      contentBytes: '5',
      reasoningBytes: '12',
      toolCallCount: 0,
    },
  };
  const snapshot: ModelOutputSnapshot = {
    storeId: 'store',
    sessionId: 's',
    rootSessionId: 's',
    runId: 'r',
    executionId: 'model',
    originCommandId: 'command',
    rootWorkCommandId: 'command',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    bodyHash: 'a'.repeat(64),
    bodyBytes: '17',
    contentBytes: '5',
    reasoningBytes: '12',
    snapshotCursor: '1',
    output: { content: 'reply', reasoning: 'PUBLIC PROOF', toolCalls: [], complete: true },
  };
  let reads = 0;
  const render = (open: boolean, authorized = true, ready?: ModelOutputSnapshot) =>
    act(async () =>
      root.render(
        renderNativeReasoning({
          scope,
          original,
          open,
          authorized,
          cache,
          snapshot: ready,
          read: async () => {
            reads++;
            return 'body reader';
          },
        }),
      ),
    );
  try {
    // Direct archived child snapshots render immediately as well, with no body request.
    await render(true, true, snapshot);
    expect(host.querySelector('.reasoning-text')?.textContent).toBe('PUBLIC PROOF');
    expect(host.querySelector('[data-reasoning-read-state]')).toBeNull();
    expect(reads).toBe(0);
    await act(async () => root.render(null));
    cache.clear();

    // The closed disclosure already exists before the cached reply read completes.
    let writes = 0;
    const store = cache.set.bind(cache);
    cache.set = (...args) => {
      writes++;
      store(...args);
    };
    await render(false);
    rememberNativeReasoningSnapshot({
      scope,
      original,
      snapshot: { ...snapshot, runId: 'wrong-run' },
      cache,
    });
    expect(writes).toBe(0);
    expect(host.textContent).toBe('');
    rememberNativeReasoningSnapshot({ scope, original, snapshot, cache });
    await render(true);
    expect(host.querySelector('.reasoning-text')?.textContent).toBe('PUBLIC PROOF');
    expect(host.querySelector('[data-reasoning-read-state]')).toBeNull();
    expect(reads).toBe(0);
    await render(false);
    await render(true);
    expect(host.querySelector('.reasoning-text')?.textContent).toBe('PUBLIC PROOF');
    expect(reads).toBe(0);
    await render(true, false);
    expect(host.textContent).toBe('');
    expect(reads).toBe(0);
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, prior);
    if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    dom.window.close();
  }
});

test('verified reasoning survives a read epoch without reviving revoked, unrelated or late output', async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const restoreLayout = prepareDesktopDom(dom);
  const previous = { window: globalThis.window, document: globalThis.document };
  const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const cache = new NativeReasoningCache();
  const pending: {
    signal: AbortSignal;
    resolve: (text: string) => void;
    reject: (error: Error) => void;
  }[] = [];
  let reads = 0;
  let message = thought;
  let scope = JSON.stringify([1, 'store', 's']);
  let epoch = 0;
  let revision = '1';
  let active = true;
  let available = true;
  let authorized = true;
  let open = true;
  let preview = false;
  let mounted = 0;
  const render = () =>
    act(async () => {
      const accessEpoch = cache.observe('connection', authorized);
      root.render(
        <ConversationActivityContext key={mounted} value={{ readActive: active, resume: 0 }}>
          {renderNativeReasoning({
            scope: JSON.stringify([scope, accessEpoch]),
            original: message,
            open,
            preview,
            revision,
            readEpoch: epoch,
            authorized,
            cache,
            read: available
              ? (signal) => {
                  reads++;
                  return new Promise<string>((resolve, reject) =>
                    pending.push({ signal, resolve, reject }),
                  );
                }
              : undefined,
          })}
        </ConversationActivityContext>,
      );
    });
  const finish = (text: string) => act(async () => pending.at(-1)!.resolve(text));
  const fail = () =>
    act(async () => pending.at(-1)!.reject(Error('model_output_identity_mismatch')));
  try {
    const feedback = () =>
      host.querySelector<HTMLElement>('[data-reasoning-read-state]')?.dataset.reasoningReadState;
    preview = true;
    await render();
    expect(host.textContent).toBe('思考中');
    await finish('\n  第一段\r\n续行\r\n  \r\n第二段');
    expect(host.textContent).toBe('第一段\r\n续行');
    revision = '2';
    await render();
    expect(reads).toBe(1);
    revision = '1';
    authorized = false;
    await render();
    expect(host.textContent).toBe('');
    authorized = true;
    preview = false;
    reads = 0;
    pending.length = 0;
    mounted++;
    available = false;
    await render();
    expect(feedback()).toBe('unavailable');
    expect(host.querySelector('button')).toBeNull();
    expect(reads).toBe(0);
    available = true;
    await render();
    expect(feedback()).toBeUndefined();
    await act(async () => Bun.sleep(200));
    expect(feedback()).toBe('loading');
    await fail();
    expect(feedback()).toBe('unavailable');
    revision = 'empty';
    await render();
    await finish('');
    expect(feedback()).toBe('unavailable');
    open = false;
    await render();
    open = true;
    await render();
    const literal = '**VERIFIED_STREAM_PREFIX**\n[example](https://example.org)';
    await finish(literal);
    expect(host.textContent).toBe(literal);
    expect(host.querySelector('strong, a')).toBeNull();
    const paragraph = host.querySelector<HTMLElement>('.reasoning-text')!;
    Object.defineProperties(paragraph, {
      clientHeight: { value: 100 },
      scrollHeight: { get: () => (paragraph.textContent === literal ? 300 : 500) },
    });
    paragraph.scrollTop = 200;
    expect(host.textContent).toContain('VERIFIED_STREAM_PREFIX');
    revision = '2';
    await render();
    const slow = pending.at(-1)!;
    const reading = reads;
    for (const update of ['3', '4', '5']) {
      revision = update;
      await render();
    }
    expect(slow.signal.aborted).toBe(false);
    expect(reads).toBe(reading);
    const verified = 'VERIFIED_STREAM_PREFIX AFTER_SLOW_READ';
    await act(async () => slow.resolve(verified));
    expect(host.textContent).toBe(verified);
    expect(reads).toBe(reading + 1);
    expect(paragraph.scrollTop).toBe(500);
    paragraph.scrollTop = 32;
    await finish(verified + ' plus new text');
    expect(paragraph.scrollTop).toBe(32);
    expect(paragraph.textContent).toBe(verified + ' plus new text');
    revision = '5b';
    await render();
    await finish(verified);
    revision = '6';
    await render();
    const oldRead = pending.at(-1)!;
    active = false;
    available = false;
    epoch++;
    await render();
    expect(oldRead.signal.aborted).toBe(true);
    expect(host.querySelector('.reasoning-text')).toBe(paragraph);
    expect(host.textContent).toBe(verified);
    expect(host.querySelector('[role="status"]')).toBeNull();
    await act(async () => oldRead.resolve('STALE_OFFLINE_OUTPUT'));
    expect(host.textContent).toBe(verified);
    const pausedReads = reads;
    epoch++;
    await render();
    expect(reads).toBe(pausedReads);
    expect(host.textContent).toBe(verified);

    // A trace can be rebuilt before the streamed body gets a complete revision.
    mounted++;
    revision = 'same-source-new-revision';
    await render();
    expect(reads).toBe(pausedReads);
    expect(host.textContent).toBe(verified);
    expect(host.querySelector('[role="status"]')).toBeNull();

    active = true;
    available = true;
    await render();
    expect(reads).toBe(pausedReads + 1);
    expect(host.textContent).toBe(verified);
    const range = dom.window.document.createRange();
    range.selectNodeContents(host.querySelector('.reasoning-text')!.firstChild!);
    const selection = dom.window.getSelection()!;
    selection.addRange(range);
    await finish(`${verified} AND_RECONNECTED_SUFFIX`);
    expect(selection.toString()).toBe(verified);
    expect(host.textContent).toContain('AND_RECONNECTED_SUFFIX');
    message = { ...message, status: 'complete' };
    await render();
    expect(host.textContent).toContain('AND_RECONNECTED_SUFFIX');
    await finish('VERIFIED_FINAL_REASONING');
    const finalReads = reads;
    open = false;
    await render();
    open = true;
    await render();
    expect(reads).toBe(finalReads);
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');

    // A stale or empty retry never interrupts a previously verified body.
    const verifiedBody = host.querySelector('.reasoning-text');
    epoch++;
    await render();
    await fail();
    expect(host.querySelector('.reasoning-text')).toBe(verifiedBody);
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');
    epoch++;
    await render();
    await finish('');
    expect(host.querySelector('.reasoning-text')).toBe(verifiedBody);
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');
    epoch++;
    await render();
    await finish('VERIFIED_FINAL_REASONING');
    expect(host.querySelector('.reasoning-text')).toBe(verifiedBody);
    expect(reads).toBe(finalReads + 3);

    // A restarted view paints its cached body during reader calibration and then revalidates.
    epoch++;
    active = false;
    available = false;
    mounted++;
    await render();
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');
    expect(reads).toBe(finalReads + 3);
    active = true;
    available = true;
    await render();
    expect(reads).toBe(finalReads + 4);
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');
    await finish('VERIFIED_FINAL_REASONING');

    active = false;
    available = false;
    mounted++;
    revision = 'same-source-complete-revision-changed';
    await render();
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');
    expect(reads).toBe(finalReads + 4);
    active = true;
    available = true;
    await render();
    expect(reads).toBe(finalReads + 5);
    expect(host.textContent).toBe('VERIFIED_FINAL_REASONING');
    const revokedRead = pending.at(-1)!;
    authorized = false;
    await render();
    expect(revokedRead.signal.aborted).toBe(true);
    expect(host.textContent).toBe('');
    await act(async () => revokedRead.resolve('STALE_REVOKED_OUTPUT'));
    expect(host.textContent).toBe('');
    authorized = true;
    await render();
    expect(feedback()).toBeUndefined();
    expect(host.querySelector('.reasoning-text')).toBeNull();
    expect(reads).toBe(finalReads + 6);
    await finish('NEWLY_VERIFIED_AFTER_CAPABILITY_RESTORED');
    expect(host.textContent).toBe('NEWLY_VERIFIED_AFTER_CAPABILITY_RESTORED');

    for (const change of [
      () => {
        scope = JSON.stringify([1, 'store', 'different-session']);
      },
      () => {
        scope = JSON.stringify([1, 'different-store', 'different-session']);
      },
      () => {
        scope = JSON.stringify([2, 'different-store', 'different-session']);
      },
      () => {
        message = { ...message, runId: 'different-run' };
      },
      () => {
        message = { ...message, sourceIds: ['different-execution'] };
      },
    ]) {
      revision += '-next';
      await render();
      const stale = pending.at(-1)!;
      change();
      await render();
      expect(stale.signal.aborted).toBe(true);
      expect(feedback()).toBeUndefined();
      expect(host.querySelector('.reasoning-text')).toBeNull();
      await act(async () => stale.resolve('UNRELATED_LATE_OUTPUT'));
      expect(host.querySelector('.reasoning-text')).toBeNull();
      expect(host.textContent).not.toContain('UNRELATED_LATE_OUTPUT');
      await finish('VERIFIED_CURRENT_IDENTITY');
      expect(host.textContent).toBe('VERIFIED_CURRENT_IDENTITY');
    }
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    Object.assign(globalThis, previous);
    if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
    else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    dom.window.close();
  }
});

test('a missing selection preserves the last reasoning capability only within its boundary', () => {
  const cache = new NativeReasoningCache();
  const initialEpoch = cache.observe('connection', true);
  const body = { text: 'cached reasoning' };
  cache.set('body', body);
  expect(cache.observe('connection', undefined)).toBe(initialEpoch);
  expect(cache.get('body')).toBe(body);

  const revokedEpoch = cache.observe('connection', false);
  expect(revokedEpoch).toBe(initialEpoch + 1);
  expect(cache.get('body')).toBeUndefined();
  expect(cache.observe('connection', undefined)).toBe(revokedEpoch);
  expect(cache.observe('connection', false)).toBe(revokedEpoch);

  expect(cache.observe('connection', true)).toBe(revokedEpoch);
  cache.set('body', body);
  cache.observe('new connection', undefined);
  expect(cache.get('body')).toBeUndefined();
});

for (const scenario of ['active-loading', 'inactive-loading', 'folded'] as const)
  test(`explicit reasoning capability removal retires ${scenario} conversation trees and body cache`, async () => {
    const dom = new JSDOM('<div id="root"></div>', {
      url: 'http://localhost',
      pretendToBeVisual: true,
    });
    const restoreLayout = prepareDesktopDom(dom);
    const previous = { window: globalThis.window, document: globalThis.document };
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const host = dom.window.document.getElementById('root')!;
    const root = createRoot(host);
    const cache = new NativeReasoningCache();
    const pending: { signal: AbortSignal; resolve: (text: string) => void }[] = [];
    let authorized = true;
    let loading = false;
    let session = 's';
    let folded = false;
    let readEpoch = 0;
    let reads = 0;
    function Detail({ accessEpoch, allowed }: { accessEpoch: number; allowed: boolean }) {
      return renderNativeReasoning({
        scope: JSON.stringify(['s', accessEpoch]),
        readEpoch,
        original: { ...thought, status: 'complete' },
        open: true,
        authorized: allowed,
        cache,
        read: (signal) => {
          reads++;
          return new Promise<string>((resolve) => pending.push({ signal, resolve }));
        },
      });
    }
    const render = () =>
      act(async () => {
        const accessEpoch = cache.observe('connection', authorized);
        root.render(
          <ConversationCache
            identity={session}
            visible
            loading={loading}
            cache={{
              scope: JSON.stringify(['connection', accessEpoch]),
              revision: 'directory',
              readActive: authorized && !loading,
            }}
          >
            {session === 's' && !folded ? (
              <Detail accessEpoch={accessEpoch} allowed={authorized} />
            ) : (
              <p>OTHER_OR_FOLDED</p>
            )}
          </ConversationCache>,
        );
      });
    try {
      await render();
      await act(async () => pending.at(-1)!.resolve('PRE_REVOCATION_REASONING'));
      expect(host.textContent).toContain('PRE_REVOCATION_REASONING');
      readEpoch++;
      await render();
      const stale = pending.at(-1)!;
      if (scenario === 'inactive-loading') session = 'other';
      if (scenario === 'folded') folded = true;
      if (scenario === 'active-loading') loading = true;
      await render();
      if (scenario === 'active-loading')
        expect(host.textContent).toContain('PRE_REVOCATION_REASONING');
      authorized = false;
      await render();
      expect(stale.signal.aborted).toBe(true);
      expect(host.textContent).not.toContain('PRE_REVOCATION_REASONING');
      await act(async () => stale.resolve('LATE_REVOKED_REASONING'));
      expect(host.textContent).not.toContain('LATE_REVOKED_REASONING');
      authorized = true;
      await render();
      const beforeReturnReads = reads;
      session = 's';
      folded = false;
      loading = true;
      await render();
      expect(host.textContent).not.toContain('PRE_REVOCATION_REASONING');
      expect(host.textContent).not.toContain('LATE_REVOKED_REASONING');
      expect(reads).toBe(beforeReturnReads);
      loading = false;
      await render();
      expect(reads).toBe(beforeReturnReads + 1);
      expect(host.textContent).not.toContain('PRE_REVOCATION_REASONING');
      await act(async () => pending.at(-1)!.resolve('CURRENT_VERIFIED_REASONING'));
      expect(host.textContent).toContain('CURRENT_VERIFIED_REASONING');
    } finally {
      await act(async () => root.unmount());
      restoreLayout();
      Object.assign(globalThis, previous);
      if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
      else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      dom.window.close();
    }
  });
