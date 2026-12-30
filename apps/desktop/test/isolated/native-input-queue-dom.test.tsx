import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  NativeInputQueueObservation,
  NativeInputQueueSubmission,
} from '../../src/input-queue-bridge';
import type { NativeBridge, NativeSelection } from '../../src/native-bridge';
import { useNativeInputQueue } from '../../src/native-input-queue';
import { backgroundItem } from '../background-item.fixture';
import { prepareDesktopDom } from '../native-page-dom.fixture';

const selection = (id = 'root'): NativeSelection => ({
  storeId: 'store',
  viewGeneration: 1,
  viewSelection: 1,
  session: { ...backgroundItem(1, true).rootSession, id },
  runs: [],
  executions: [],
  interactions: [],
  interactionsAfterId: null,
  canReadModelOutput: false,
  canReadInputQueue: true,
});
const metadata = (
  phase: NativeInputQueueSubmission['phase'],
  text?: string,
): NativeInputQueueSubmission => ({
  kind: 'input.queue.submission',
  scope: { storeId: 'store', sessionId: 'root', workspaceId: selection().session.workspaceId },
  commandId: 'original-withdraw',
  operation: 'edit',
  targetCommandId: 'a',
  phase,
  ...(text === undefined ? {} : { text }),
});

async function fixture(handler: NativeBridge['request']) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'http://localhost',
    pretendToBeVisual: true,
  });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    DOMParser: globalThis.DOMParser,
  };
  const restore = prepareDesktopDom(dom);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    DOMParser: dom.window.DOMParser,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!,
    root = createRoot(host);
  const bridge = { request: handler } as NativeBridge;
  let current: ReturnType<typeof useNativeInputQueue>;
  const texts: string[] = [];
  const results: string[] = [];
  let savedInputs: ReadonlySet<string> | undefined;
  function Harness({ selected, available }: { selected: NativeSelection; available: boolean }) {
    current = useNativeInputQueue({
      bridge,
      generation: 1,
      selection: selected,
      historyEpoch: 0,
      savedInputs,
      available,
      onDeleteResult: (message) => results.push(message),
      onEditText: (text) => {
        texts.push(text);
        return true;
      },
    });
    return (
      <div>
        {current.queue?.items.map((item) => (
          <span key={item.id}>{item.text}</span>
        ))}
        {current.error}
      </div>
    );
  }
  return {
    host,
    texts,
    results,
    get state() {
      return current!;
    },
    async render(selected = selection(), available = true, saved?: ReadonlySet<string>) {
      savedInputs = saved;
      await act(async () => root.render(<Harness selected={selected} available={available} />));
    },
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      restore();
      Object.assign(globalThis, previous);
    },
  };
}
const observed = (
  request: { readId: string; generation: number; viewSelection: number; historyEpoch: number },
  sessionId = 'root',
  entries = [{ id: 'a', text: '**原始**\n\n```sh\necho 雪🙂\n```', editable: true }],
  submissions: NativeInputQueueSubmission[] = [],
): NativeInputQueueObservation => ({
  kind: 'input.queue.observation',
  scope: {
    generation: request.generation,
    viewSelection: request.viewSelection,
    historyEpoch: request.historyEpoch,
    storeId: 'store',
    sessionId,
    workspaceId: selection().session.workspaceId,
  },
  readId: request.readId,
  observationId: 7,
  revision: 'a'.repeat(64),
  entries,
  submissions,
});

test('steer history arriving before the next queue read never restores the original prompt', async () => {
  const refresh = Promise.withResolvers<void>();
  let reads = 0;
  const item = { id: 'original', text: 'same', editable: true, steerable: true, afterRunId: 'run' };
  const other = { ...item, id: 'other' };
  const f = await fixture(async (request) => {
    if (request.method === 'input.queue.read') {
      if (++reads > 1) await refresh.promise;
      return observed(request, 'root', reads > 1 ? [other] : [item, other]);
    }
    if (request.method === 'input.queue.steer')
      return {
        scope: {
          storeId: 'store',
          sessionId: 'root',
          workspaceId: selection().session.workspaceId,
        },
        subjectId: 'owner',
        request: {
          kind: 'input.steer',
          commandId: 'guide',
          queuedInputCommandId: 'original',
          expectedStoreId: 'store',
        },
        target: { kind: 'run', id: 'run', contextSelectionId: 'selection' },
        bodyDigest: 'a'.repeat(64),
        requestDigest: 'b'.repeat(64),
        phase: 'accepted',
      };
    return null;
  });
  try {
    await f.render();
    await act(async () => {
      await f.state.queue!.onSteer!('original');
    });
    expect(f.state.guidance.get('original')?.commandId).toBe('guide');
    await f.render(selection(), true, new Set(['guide']));
    expect(f.state.guidance.size).toBe(0);
    expect(f.state.queue!.items.map((row) => row.id)).toEqual(['other']);
    await act(async () => refresh.resolve());
    expect(f.state.queue!.items.map((row) => row.id)).toEqual(['other']);
  } finally {
    refresh.resolve();
    await f.close();
  }
});

for (const [phase, message] of [
  ['applied', '排队消息已删除'],
  ['rejected', '排队消息已变化，操作未生效。'],
  ['unknown', '队列操作结果尚未确认，请核对原操作。'],
] as const)
  for (const view of ['ready', 'refreshing', 'replaced'] as const)
    test(`queue deletion reports the original ${phase} result only once (view ${view})`, async () => {
      const pending = Promise.withResolvers<NativeInputQueueSubmission>();
      const f = await fixture(async (request) => {
        if (request.method === 'input.queue.read') return observed(request);
        if (request.method === 'input.queue.withdraw') return pending.promise;
        return null;
      });
      try {
        await f.render();
        let action: void | Promise<void>;
        await act(async () => {
          action = f.state.queue!.onDelete('a');
        });
        if (view !== 'ready')
          await f.render(selection(view === 'replaced' ? 'other' : 'root'), false);
        expect(f.results).toEqual([]);
        await act(async () => {
          pending.resolve({ ...metadata(phase), operation: 'delete' });
          await action;
        });
        await f.render();
        expect(f.results).toEqual(view === 'replaced' ? [] : [message]);
        expect(f.texts).toEqual([]);
      } finally {
        await f.close();
      }
    });

test('edit waits for exact withdrawal, fills the complete original once and never submits a replacement', async () => {
  const calls: string[] = [];
  let resolve!: (result: NativeInputQueueSubmission) => void;
  let removed = false;
  const text = '**原始**\n\n```sh\necho 雪🙂\n```';
  const f = await fixture(async (request) => {
    calls.push(request.method);
    if (request.method === 'input.queue.read')
      return observed(request, 'root', removed ? [] : undefined);
    if (request.method === 'input.queue.withdraw') {
      expect(request).toEqual({
        method: 'input.queue.withdraw',
        generation: 1,
        observationId: 7,
        targetCommandId: 'a',
        purpose: 'edit',
      });
      return new Promise((done) => {
        resolve = done;
      });
    }
    return null;
  });
  try {
    await f.render();
    let operation!: Promise<void>;
    await act(async () => {
      operation = Promise.resolve(f.state.queue!.onEdit('a'));
    });
    expect(f.texts).toEqual([]);
    expect(f.state.busy).toBe(true);
    await act(async () => {
      removed = true;
      resolve(metadata('applied', text));
      await operation;
    });
    expect(f.texts).toEqual([text]);
    expect(f.state.queue!.items).toEqual([]);
    expect(calls.filter((method) => method === 'input.queue.withdraw')).toHaveLength(1);
    expect(calls.filter((method) => method === 'input.queue.ack')).toHaveLength(1);
    expect(
      calls.some((method) => ['submit', 'cancelInput', 'conversation.send'].includes(method)),
    ).toBe(false);
  } finally {
    await f.close();
  }
});

test('a late original-session edit never fills or exposes entries in a replacement Session', async () => {
  let resolve!: (result: NativeInputQueueSubmission) => void;
  let reads = 0;
  const calls: string[] = [];
  const f = await fixture(async (request) => {
    calls.push(request.method);
    if (request.method === 'input.queue.read') {
      reads++;
      return observed(request, reads === 1 ? 'root' : 'other', [
        {
          id: reads === 1 ? 'a' : 'b',
          text: reads === 1 ? 'old draft' : 'new queue',
          editable: true,
        },
      ]);
    }
    if (request.method === 'input.queue.withdraw')
      return new Promise((done) => {
        resolve = done;
      });
    return null;
  });
  try {
    await f.render();
    let operation!: Promise<void>;
    await act(async () => {
      operation = Promise.resolve(f.state.queue!.onEdit('a'));
    });
    await f.render(selection('other'));
    expect(f.host.textContent).toBe('new queue');
    await act(async () => {
      resolve(metadata('applied', 'old draft'));
      await operation;
    });
    expect(f.texts).toEqual([]);
    expect(calls).not.toContain('input.queue.ack');
    expect(f.host.textContent).toBe('new queue');
  } finally {
    await f.close();
  }
});

test('lost withdrawal reply recovers its original ID, lookup fills once and a lost ack is retried without replay', async () => {
  let applied = false,
    acked = false,
    ackCount = 0;
  const calls: { method: string; commandId?: string }[] = [];
  const f = await fixture(async (request) => {
    calls.push({
      method: request.method,
      ...('commandId' in request ? { commandId: request.commandId } : {}),
    });
    if (request.method === 'input.queue.read')
      return observed(
        request,
        'root',
        applied ? [] : undefined,
        applied && !acked ? [metadata('applied')] : [],
      );
    if (request.method === 'input.queue.withdraw') {
      applied = true;
      throw Error('ipc_reply_lost');
    }
    if (request.method === 'input.queue.lookup') {
      expect(request.commandId).toBe('original-withdraw');
      return metadata('applied', '完整 **原文**');
    }
    if (request.method === 'input.queue.ack') {
      if (++ackCount === 1) throw Error('ack_reply_lost');
      acked = true;
    }
    return null;
  });
  try {
    await f.render();
    await act(async () => {
      await f.state.queue!.onEdit('a');
    });
    expect(f.texts).toEqual([]);
    expect(f.state.submissions.map((item) => item.commandId)).toEqual(['original-withdraw']);
    await act(async () => {
      await f.state.lookup('original-withdraw');
    });
    expect(f.texts).toEqual(['完整 **原文**']);
    await act(async () => {
      await f.state.lookup('original-withdraw');
    });
    expect(f.texts).toEqual(['完整 **原文**']);
    expect(ackCount).toBe(2);
    expect(calls.filter((call) => call.method === 'input.queue.withdraw')).toHaveLength(1);
    expect(f.state.submissions).toEqual([]);
  } finally {
    await f.close();
  }
});

test('foreign observations and a consumed-target rejection never grant editor content', async () => {
  let foreign = true;
  const f = await fixture(async (request) => {
    if (request.method === 'input.queue.read')
      return observed(request, foreign ? 'foreign' : 'root');
    if (request.method === 'input.queue.withdraw') return metadata('rejected');
    return null;
  });
  try {
    await f.render();
    expect(f.state.queue).toBeUndefined();
    expect(f.state.error).toContain('无法核对');
    foreign = false;
    await act(async () => f.state.retry());
    await act(async () => {
      await f.state.queue!.onEdit('a');
    });
    expect(f.texts).toEqual([]);
    await f.render({ ...selection(), canReadInputQueue: false });
    expect(f.state.queue?.disabled).toBe(true);
  } finally {
    await f.close();
  }
});

test('ordinary same-scope refresh retains queue DOM while revoking mutations, and a new scope drops it', async () => {
  const writes: string[] = [];
  const f = await fixture(async (request) => {
    if (request.method === 'input.queue.read') return observed(request);
    if (request.method === 'input.queue.withdraw') writes.push(request.method);
    return null;
  });
  try {
    await f.render();
    const original = f.host.querySelector('span');
    expect(original?.textContent).toContain('原始');
    await f.render(selection(), false);
    expect(f.host.querySelector('span')).toBe(original);
    expect(f.state.queue?.disabled).toBe(true);
    await act(async () => {
      await f.state.queue?.onEdit('a');
    });
    expect(writes).toEqual([]);
    await f.render(selection());
    expect(f.host.querySelector('span')).toBe(original);
    expect(f.state.queue?.disabled).toBe(false);
    await f.render(selection('other'), false);
    expect(f.host.querySelector('span')).toBeNull();
    expect(f.state.queue).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('only a trusted queue span becomes a compact reference preview', async () => {
  const text =
    '正文\n\n<reference source="message"><quote>选区</quote><comment>评论</comment></reference>';
  const f = await fixture(async (request) => {
    if (request.method !== 'input.queue.read') return null;
    const value = observed(request);
    value.entries = [{ id: 'a', editable: true, text, referenceSpan: [4, text.length] }];
    return value;
  });
  try {
    await f.render();
    expect(f.host.textContent).toContain('正文');
    expect(f.host.textContent).toContain('评论');
    expect(f.host.textContent).not.toContain('<reference');
  } finally {
    await f.close();
  }
});
