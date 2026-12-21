import { expect, spyOn, test } from 'bun:test';
import type { Message, ModelOutputSnapshot } from '@kite-ai/client';
import { parseDesktopMarkdown } from '@kite-ai/ui/desktop/markdown';
import { JSDOM } from 'jsdom';
import { act, useContext, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConversationActivityContext } from '../../../../packages/ui/src/conversation-activity';
import { Conversation } from '../../../../packages/ui/src/desktop/Conversation';
import { ConversationCache } from '../../../../packages/ui/src/desktop/ConversationCache';
import { MessageContent } from '../../../../packages/ui/src/desktop/MessageContent';
import { DesktopMarkdownParseCache } from '../../../../packages/ui/src/desktop/markdown-parse-cache';
import { controlCacheAccounting } from '../../../../packages/ui/test/conversation-cache-accounting.fixture';
import { NativeModelOutputMessage } from '../../src/native-model-output-message';
import { prepareDesktopDom } from '../native-page-dom.fixture';

test('resume-only context updates preserve the retained body while real read gates and messages still update', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const previous = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  let visibility: IntersectionObserverCallback | undefined;
  Object.defineProperty(dom.window, 'IntersectionObserver', {
    value: class {
      constructor(callback: IntersectionObserverCallback) {
        visibility = callback;
      }
      observe() {}
      disconnect() {}
    },
  });
  const message: Message = {
    id: 'message',
    sessionId: 'session',
    runId: null,
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: 'Retained original body',
  };
  let bodyRenders = 0;
  let sourceReads = 0;
  const searchReader = {
    scope: 'session/execution',
    executionId: 'execution',
    live: false,
    async read() {
      sourceReads++;
      return undefined;
    },
  };
  const renderText = (text: string) => {
    bodyRenders++;
    return <p>{text}</p>;
  };
  function Resume() {
    return <span data-resume="">{useContext(ConversationActivityContext).resume}</span>;
  }
  const render = (resume: number, readActive: boolean, current = message) =>
    act(async () =>
      root.render(
        <ConversationActivityContext value={{ resume, readActive }}>
          <Resume />
          <article className="message">
            <NativeModelOutputMessage
              message={current}
              storeId="store"
              renderText={renderText}
              searchReader={searchReader}
            />
          </article>
        </ConversationActivityContext>,
      ),
    );
  try {
    await render(0, false);
    const initial = bodyRenders;
    expect(initial).toBeGreaterThan(0);
    await render(1, false);
    expect(bodyRenders).toBe(initial);
    expect(host.querySelector('[data-resume]')?.textContent).toBe('1');
    await render(2, true);
    expect(bodyRenders).toBeGreaterThan(initial);
    expect(sourceReads).toBe(0);
    await act(async () => {
      const rect = new dom.window.DOMRect(0, 0, 100, 100);
      visibility!(
        [
          {
            boundingClientRect: rect,
            intersectionRatio: 1,
            intersectionRect: rect,
            isIntersecting: true,
            rootBounds: rect,
            target: host.querySelector('article')!,
            time: 0,
          },
        ],
        {} as IntersectionObserver,
      );
    });
    expect(sourceReads).toBe(1);
    const readable = bodyRenders;
    await render(3, false);
    expect(bodyRenders).toBeGreaterThan(readable);
    await render(4, false, { ...message, content: 'Changed original body' });
    expect(host.textContent).toContain('Changed original body');
    expect(host.textContent).not.toContain('Retained original body');
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('Native automatically renders the verified reply and retains exact copy DOM through paused calibration until cache disposal', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const accounting = controlCacheAccounting(dom.window);
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const code = 'const verified = "汉字🙂";\n';
  const content = `完整已核验回复🙂\n\n\`\`\`ts\n${code}\`\`\``,
    contentBytes = String(new TextEncoder().encode(content).length);
  const message: Message = {
    id: 'model',
    sessionId: 'a',
    runId: 'run',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    content: '```ts\nPREVIEW\n```',
    outputBody: {
      kind: 'model_output',
      executionId: 'model-execution',
      complete: true,
      contentBytes,
      reasoningBytes: '0',
      toolCallCount: 0,
    },
  };
  const snapshot: ModelOutputSnapshot = {
    storeId: 'store',
    sessionId: 'a',
    rootSessionId: 'a',
    runId: 'run',
    executionId: 'model-execution',
    originCommandId: 'command',
    rootWorkCommandId: 'command',
    rootWorkSeq: '1',
    attempt: 1,
    status: 'succeeded',
    bodyHash: 'a'.repeat(64),
    bodyBytes: '1',
    contentBytes,
    reasoningBytes: '0',
    snapshotCursor: '1',
    output: { content, reasoning: '', toolCalls: [], complete: true },
  };
  const published: (string | undefined)[] = [],
    writes: string[] = [];
  const bodyRead = Promise.withResolvers<ModelOutputSnapshot>();
  let reads = 0;
  function Reply() {
    const [copy, setCopy] = useState<string>();
    return (
      <Conversation
        selected
        connected
        loading={false}
        saveReading={() => {}}
        messages={[
          {
            id: 'model',
            turnId: 'run',
            role: 'assistant',
            settled: true,
            finalReply: true,
            createdAtMs: 1234567890000,
            text: 'PREVIEW',
            copyText: copy ?? null,
          },
        ]}
        writeClipboardText={async (text) => {
          writes.push(text);
        }}
        renderMessageContent={() => (
          <NativeModelOutputMessage
            message={message}
            storeId="store"
            onRead={() => {
              reads++;
              return bodyRead.promise;
            }}
            onContent={(text) => {
              published.push(text);
              setCopy(text);
            }}
            renderText={(text) => <MessageContent text={text} />}
          />
        )}
      />
    );
  }
  const render = async (identity = 'a', readable = true, scope = 'store') => {
    await act(async () => accounting.flush());
    await act(async () =>
      root.render(
        <ConversationCache
          identity={identity}
          loading={!readable}
          visible
          cache={{ scope, revision: '0', readActive: readable }}
        >
          {identity === 'a' ? <Reply /> : <div>Other</div>}
        </ConversationCache>,
      ),
    );
    await act(async () => accounting.flush());
  };
  try {
    await render();
    const button = host.querySelector<HTMLButtonElement>('.message-copy')!;
    expect(button?.closest('footer')?.querySelector('time')).not.toBeNull();
    expect(reads).toBe(1);
    await act(async () => button.click());
    expect(writes).toEqual(['']);
    expect(reads).toBe(1);
    await act(async () => bodyRead.resolve(snapshot));
    expect(host.querySelector('.message-copy') === button).toBe(true);
    expect(host.querySelector('.model-output-message > button')).toBeNull();
    expect(host.querySelector('.model-output-message > p')).toBeNull();
    const codeButton = host.querySelector<HTMLButtonElement>(
      '[data-slot="code-block-copy-button"]',
    )!;
    expect(codeButton).not.toBeNull();
    const body = host.querySelector('.message-markdown p')!;
    await act(async () => button.click());
    expect(writes).toEqual(['', content]);
    expect(reads).toBe(1);
    expect(button.getAttribute('data-copy-state')).toBe('copied');
    Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: true });
    await act(async () =>
      dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange')),
    );
    expect(published.at(-1)).toBe(content);
    expect(host.querySelector('.message-copy') === button).toBe(true);
    expect(host.querySelector('[data-slot="code-block-copy-button"]') === codeButton).toBe(true);
    Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: false });
    await render('b');
    expect(published.at(-1)).toBe(content);
    await render('a', false);
    expect(host.querySelector('.message-copy') === button).toBe(true);
    expect(host.querySelector('.message-markdown p') === body).toBe(true);
    expect(button.getAttribute('data-copy-state')).toBe('copied');
    await act(async () => button.click());
    await act(async () => codeButton.click());
    expect(writes).toEqual(['', content]);
    await render();
    expect(host.querySelector('.message-copy') === button).toBe(true);
    expect(published.at(-1)).toBe(content);
    await act(async () => codeButton.click());
    expect(writes).toEqual(['', content, code]);
    await render('b');
    await render('b', true, 'other-store');
    expect(published.at(-1)).toBeUndefined();
    await act(async () => codeButton.click());
    expect(writes).toEqual(['', content, code]);
  } finally {
    await act(async () => root.unmount());
    accounting.restore();
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('verified replies stay visible while the shared Agent Worker recovers formats for every row', async () => {
  type FormatJob = { id: number; text: string };
  const workers: FormatWorker[] = [];
  class FormatWorker {
    readonly messages: FormatJob[] = [];
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    stopped = false;

    constructor() {
      workers.push(this);
    }

    postMessage(input: FormatJob) {
      this.messages.push(input);
    }

    terminate() {
      this.stopped = true;
    }

    finish(job: FormatJob) {
      this.onmessage?.({ data: { ...job, tree: parseDesktopMarkdown(job.text) } });
    }
  }

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT', 'Worker'] as const;
  const previous = keys.map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
    Worker: FormatWorker,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const replies = [1, 2, 3].map((index) => {
    const content = [
      '|标题|内容|',
      '|---|---|',
      `|项目|正文 ${index}|`,
      '',
      '长内容 '.repeat(2200),
    ].join('\n');
    const contentBytes = String(new TextEncoder().encode(content).length);
    const identity = {
      storeId: 'format-recovery-store',
      sessionId: 'format-recovery-child',
      runId: `run-${index}`,
      executionId: `reply-${index}`,
    };
    const message: Message = {
      id: `message-${index}`,
      sessionId: identity.sessionId,
      runId: identity.runId,
      seq: String(index),
      role: 'assistant',
      status: 'complete',
      content: 'PREVIEW',
      outputBody: {
        kind: 'model_output',
        executionId: identity.executionId,
        complete: true,
        contentBytes,
        reasoningBytes: '0',
        toolCallCount: 0,
      },
    };
    const snapshot: ModelOutputSnapshot = {
      ...identity,
      rootSessionId: 'parent',
      originCommandId: 'command',
      rootWorkCommandId: 'command',
      rootWorkSeq: '1',
      attempt: 1,
      status: 'succeeded',
      bodyHash: 'a'.repeat(64),
      bodyBytes: '1',
      contentBytes,
      reasoningBytes: '0',
      snapshotCursor: '1',
      output: { content, reasoning: '', toolCalls: [], complete: true },
    };
    return { message, snapshot };
  });
  try {
    await act(async () =>
      root.render(
        replies.map(({ message, snapshot }) => (
          <NativeModelOutputMessage
            key={message.id}
            message={message}
            storeId={snapshot.storeId}
            verifiedSnapshot={snapshot}
          />
        )),
      ),
    );
    const boxes = [...host.querySelectorAll('.message-markdown')];
    const rawText = replies.map(({ snapshot }) => snapshot.output.content);
    expect(boxes.map((element) => element.textContent)).toEqual(rawText);
    expect(workers[0]?.messages.map(({ text }) => text)).toEqual(rawText.slice(0, 1));
    await act(async () => workers[0]!.onerror!());
    expect(workers[0]?.stopped).toBe(true);
    expect(boxes.map((element) => element.textContent)).toEqual(rawText);

    const recovered = workers[1]!;
    expect(recovered.messages.map(({ text }) => text)).toEqual(rawText.slice(1, 2));
    await act(async () => recovered.finish(recovered.messages[0]!));
    await act(async () => recovered.finish(recovered.messages[1]!));
    expect(boxes.map((element) => !!element.querySelector('table'))).toEqual([false, true, true]);

    await act(async () => {
      const deadline = performance.now() + 1000;
      while (recovered.messages.length < 3 && performance.now() < deadline) await Bun.sleep(10);
      expect(recovered.messages[2]?.text).toBe(rawText[0]);
      recovered.finish(recovered.messages[2]!);
    });
    expect(boxes.map((element) => element.querySelector('td:last-child')?.textContent)).toEqual([
      '正文 1',
      '正文 2',
      '正文 3',
    ]);
    expect(host.textContent).not.toContain('PREVIEW');
    const lookup = spyOn(DesktopMarkdownParseCache.prototype, 'get');
    try {
      await act(async () =>
        root.render(
          replies.map(({ message, snapshot }) => (
            <NativeModelOutputMessage
              key={message.id}
              message={{ ...message }}
              storeId={snapshot.storeId}
              verifiedSnapshot={{ ...snapshot }}
            />
          )),
        ),
      );
      expect(lookup).not.toHaveBeenCalled();
      expect(host.querySelectorAll('table')).toHaveLength(3);
    } finally {
      lookup.mockRestore();
    }
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('live text belongs to one row, survives lagging checkpoints and hands off without publishing copy data', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const previous = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const frames = new Map<number, FrameRequestCallback>();
  dom.window.requestAnimationFrame = (fn) => {
    frames.set(1, fn);
    return 1;
  };
  dom.window.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  let reads = 0;
  const body = 'One two three';
  let chunk = body;
  const bridge = {
    async request() {
      return { kind: 'reply.preview' as const, done: reads++ > 0, text: chunk };
    },
  };
  const published: string[] = [];
  const scope = {
    generation: 1,
    viewSelection: 1,
    historyEpoch: 0,
    expectedStoreId: 'store',
    sessionId: 's',
    runId: 'r',
    executionId: 'e',
    messageId: 'm',
  };
  let parentRenders = 0;
  function Row({
    content,
    complete,
    paused = false,
    selection = 1,
  }: {
    content: string;
    complete: boolean;
    paused?: boolean;
    selection?: number;
  }) {
    parentRenders++;
    return (
      <ConversationActivityContext value={{ resume: 0, readActive: !paused }}>
        <NativeModelOutputMessage
          message={{
            id: 'm',
            sessionId: 's',
            runId: 'r',
            sourceIds: ['e'],
            seq: '1',
            role: 'assistant',
            status: complete ? 'complete' : 'incomplete',
            content,
          }}
          storeId="store"
          replyPreview={
            complete ? undefined : { scope: { ...scope, viewSelection: selection }, bridge, paused }
          }
          onContent={(text) => {
            if (text) published.push(text);
          }}
        />
      </ConversationActivityContext>
    );
  }
  const render = (content: string, complete = false) =>
    act(async () => root.render(<Row content={content} complete={complete} />));
  try {
    await render('One');
    const paragraph = host.querySelector('p');
    expect(host.textContent).toBe('One');
    await act(async () => frames.get(1)!(0));
    expect(host.textContent).toBe(body);
    expect(parentRenders).toBe(1);
    expect(published).toEqual([]);
    await render('One two');
    expect(host.textContent).toBe(body);
    expect(reads).toBe(2);
    await act(async () => root.render(<Row content="One two" complete={false} paused />));
    expect(host.querySelector('p')).toBe(paragraph);
    expect(host.textContent).toBe(body);
    expect(reads).toBe(2);
    expect(published).toEqual([]);
    reads = 0;
    chunk = 'One two';
    await render('One two');
    await act(async () => frames.get(1)!(0));
    expect(host.textContent).toBe(body);
    await render('One two three four', true);
    expect(host.querySelector('p')).toBe(paragraph);
    expect(host.textContent).toBe('One two three four');
    reads = 0;
    chunk = body;
    await render('One');
    await act(async () => frames.get(1)!(0));
    expect(host.textContent).toBe(body);
    await act(async () => root.render(<Row content="One" complete={false} paused selection={2} />));
    expect(host.textContent).toBe('One');
    expect(reads).toBe(2);
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
