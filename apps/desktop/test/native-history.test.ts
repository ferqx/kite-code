import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import type { NativeBridge, NativeSelection } from '../src/native-bridge';
import { type HistoryState, NativeHistory } from '../src/native-history';
import { nativeHistoryStart } from '../src/native-history-pages';

const selection = (id = 's', upper = '5001') =>
  ({
    storeId: 'store',
    session: { id, nextSeq: upper },
    viewSelection: 1,
    viewGeneration: 1,
  }) as unknown as NativeSelection;
const incrementalSelection = (cursor: number, upper = '2') => ({
  ...selection('s', upper),
  viewGeneration: cursor,
  historyCursor: String(cursor),
});
function until(predicate: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const poll = () => {
      if (predicate()) resolve();
      else if (Date.now() > deadline) reject(Error('history_fixture_timeout'));
      else setTimeout(poll, 1);
    };
    poll();
  });
}

test('a recent window confirms the start only at EOF or when it meets a complete prefix', () => {
  expect(nativeHistoryStart(null)).toBe('included');
  expect(nativeHistoryStart('41', '40')).toBe('included');
  expect(nativeHistoryStart('42', '40')).toBe('unconfirmed');
  expect(nativeHistoryStart('41')).toBe('unconfirmed');
  expect(nativeHistoryStart(undefined, '40')).toBe('unconfirmed');
});

test('a live cache return presents current rows before a failed cursor resume finishes scanning', async () => {
  const older: Message = {
    id: 'original',
    sessionId: 's',
    seq: '1',
    role: 'user',
    status: 'complete',
    runId: 'run',
    content: 'Earlier saved input',
  };
  const reply: Message = {
    ...older,
    id: 'reply',
    seq: '2',
    role: 'assistant',
    status: 'incomplete',
    content: 'Cached reply',
  };
  const updated = { ...reply, content: 'Current streamed reply' };
  const rebasedReply = { ...reply, content: 'Reply after the reading epoch changed' };
  const finishScan = Promise.withResolvers<void>();
  const finishOlderWindow = Promise.withResolvers<void>();
  const requests: string[] = [];
  let returning = false;
  let rebasing = false;
  const live = (view: number) =>
    ({
      ...incrementalSelection(view),
      viewSelection: view,
      canReadHistoryPreviews: true,
      canReadConversationWindow: true,
      runs: [
        {
          id: 'run',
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
    }) as NativeSelection;
  const window = (messages: Message[], nextBeforeSeq: string | null) => ({
    messages,
    highWaterSeq: '2',
    nextAfterSeq: null,
    window: {
      snapshotCursor: returning ? '2' : '1',
      nextBeforeSeq,
      runs: [],
      tools: [],
      executions: [],
      reviews: [],
    },
  });
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages') throw Error('unexpected_request');
        if (request.sessionId !== 's')
          return { messages: [], highWaterSeq: '0', nextAfterSeq: null };
        if (request.window) {
          if (returning) requests.push('recent window');
          if (request.beforeSeq && rebasing) await finishOlderWindow.promise;
          return request.beforeSeq
            ? window([older], null)
            : window([rebasing ? rebasedReply : returning ? updated : reply], '2');
        }
        requests.push(request.resume ? 'cursor resume' : 'full scan');
        await finishScan.promise;
        return { messages: [older, updated], highWaterSeq: '2', nextAfterSeq: null };
      },
    } as NativeBridge,
    () => {},
    true,
  );
  try {
    reader.select(1, live(1));
    await until(() => reader.state.phase === 'complete');
    const savedInput = reader.state.messages[0];
    reader.preview('other');
    reader.select(1, { ...selection('other', '0'), viewSelection: 2 });
    await until(() => reader.state.phase === 'complete');
    returning = true;
    reader.preview('s');
    expect(reader.state).toMatchObject({ historyStart: 'included', observation: 'pending' });
    reader.select(1, live(3));
    await until(() => requests.length === 2);
    expect(requests).toEqual(['recent window', 'cursor resume']);
    expect(reader.state.phase).toBe('loading');
    expect(reader.state).toMatchObject({ historyStart: 'included', observation: 'recent' });
    expect(reader.state.messages).toEqual([older, updated]);
    expect(reader.state.messages[0]).toBe(savedInput);
    finishScan.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages).toEqual([older, updated]);
    expect(reader.state.observation).toBe('baseline');

    rebasing = true;
    reader.select(1, live(3), 1);
    await until(() => reader.state.observation === 'recent');
    expect(reader.state.historyStart).toBe('unconfirmed');
    expect(reader.state.messages).toEqual([older, rebasedReply]);
    expect(reader.state.messages[0]).toBe(savedInput);
    finishOlderWindow.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages).toEqual([older, rebasedReply]);
  } finally {
    finishScan.resolve();
    finishOlderWindow.resolve();
    reader.dispose();
  }
});

test('a complete first window publishes the saved exchange as a baseline on its first readable update', async () => {
  const messages: Message[] = [
    {
      id: 'input',
      sessionId: 's',
      seq: '1',
      runId: 'run',
      role: 'user',
      status: 'complete',
      content: 'Input',
    },
    {
      id: 'reply',
      sessionId: 's',
      seq: '2',
      runId: 'run',
      role: 'assistant',
      status: 'complete',
      content: 'Reply',
    },
  ];
  const shown: HistoryState[] = [];
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages' || !request.window || request.beforeSeq !== undefined)
          throw Error('unexpected_request');
        return {
          messages,
          highWaterSeq: '2',
          nextAfterSeq: null,
          window: {
            snapshotCursor: '2',
            nextBeforeSeq: null,
            runs: [],
            tools: [],
            executions: [],
            reviews: [],
          },
        };
      },
    } as NativeBridge,
    (state) => {
      if (state.messages.length) shown.push(state);
    },
    true,
  );
  try {
    reader.select(1, { ...incrementalSelection(2), canReadConversationWindow: true });
    await until(() => reader.state.phase === 'complete');
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      phase: 'complete',
      observation: 'baseline',
      historyStart: 'included',
      cursor: '2',
      messages,
      window: { messages },
    });
  } finally {
    reader.dispose();
  }
});

test('a cold long selection can show recent verified rows before its baseline without granting a checkpoint', async () => {
  const tail: Message = {
    id: 'latest',
    sessionId: 's',
    seq: '5001',
    role: 'assistant',
    status: 'complete',
    runId: 'run',
    content: 'Latest saved reply',
  };
  const older: Message = { ...tail, id: 'original', seq: '1', content: 'Earlier saved reply' };
  const baseline = Promise.withResolvers<void>();
  const positions: string[] = [];
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages') throw Error('unexpected_request');
        positions.push(request.afterSeq!);
        const full = request.afterSeq === '0';
        if (full) await baseline.promise;
        return {
          highWaterSeq: '5001',
          nextAfterSeq: null,
          messages: structuredClone(full ? [older, tail] : [tail]),
        };
      },
    } as NativeBridge,
    () => {},
    true,
  );
  try {
    reader.select(1, { ...selection(), historyCursor: '2', canReadHistoryPreviews: true });
    await until(() => reader.state.observation === 'recent');
    expect(reader.state).toMatchObject({
      phase: 'loading',
      observation: 'recent',
      historyStart: 'unconfirmed',
      cursor: undefined,
      messages: [tail],
    });
    const displayed = reader.state.messages[0];
    baseline.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state).toMatchObject({ historyStart: 'included', observation: 'baseline' });
    expect(reader.state.cursor).toBe('2');
    expect(reader.state.messages).toEqual([older, tail]);
    expect(reader.state.messages[1]).toBe(displayed);
    expect(positions).toEqual(['4953', '0']);
  } finally {
    baseline.resolve();
    reader.dispose();
  }
});

test.each([
  false,
  true,
])('a verified user input joins the current Turn before unrelated older windows finish (in first window: %s)', async (supplemented) => {
  const tail: Message = {
    id: 'reply',
    sessionId: 's',
    seq: '120',
    role: 'assistant',
    status: 'complete',
    runId: 'long-run',
    content: 'Saved reply',
  };
  const input: Message = { ...tail, id: 'input', seq: '62', role: 'user', content: 'Saved input' };
  const earlier: Message = { ...input, id: 'older', seq: '5', runId: 'older-run' };
  const finishEarlier = Promise.withResolvers<void>();
  const releaseInputPage = Promise.withResolvers<void>();
  const ranges: (string | undefined)[] = [];
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages' || !request.window) throw Error('unexpected_request');
        ranges.push(request.beforeSeq);
        if (request.beforeSeq === '120') await releaseInputPage.promise;
        if (request.beforeSeq === '62') await finishEarlier.promise;
        const [message, nextBeforeSeq] =
          request.beforeSeq === '62'
            ? ([earlier, null] as const)
            : request.beforeSeq === '120'
              ? ([input, '62'] as const)
              : ([tail, '120'] as const);
        return {
          messages: [structuredClone(message)],
          highWaterSeq: '120',
          nextAfterSeq: null,
          window: {
            snapshotCursor: '2',
            nextBeforeSeq,
            openingInputs:
              supplemented && request.beforeSeq === undefined
                ? [structuredClone(input)]
                : undefined,
            runs: [],
            tools: [],
            executions: [],
            reviews: [],
          },
        };
      },
    } as NativeBridge,
    () => {},
    true,
  );
  try {
    reader.select(1, { ...incrementalSelection(2, '120'), canReadConversationWindow: true });
    await until(() => ranges.length === 2);
    expect(reader.state.messages.map(({ id }) => id)).toEqual(
      supplemented ? ['input', 'reply'] : ['reply'],
    );
    expect(reader.state.window?.openingInputIds?.has(input.id) ?? false).toBe(supplemented);
    const firstInput = reader.state.messages.find(({ id }) => id === input.id);
    releaseInputPage.resolve();
    await until(() => ranges.length === 3);
    expect(reader.state).toMatchObject({
      phase: 'loading',
      observation: 'recent',
      historyStart: 'unconfirmed',
      messages: [input, tail],
      window: { messages: [input, tail] },
    });
    const displayed = reader.state.messages[0];
    if (supplemented) expect(displayed).toBe(firstInput);
    finishEarlier.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages).toEqual([earlier, input, tail]);
    expect(reader.state.messages[1]).toBe(displayed);
    expect(reader.state.window?.openingInputIds).toBeUndefined();
  } finally {
    releaseInputPage.resolve();
    finishEarlier.resolve();
    reader.dispose();
  }
});

test('a viewport waiting on layout receives an earlier reply before the fixed baseline is complete', async () => {
  const reply: Message = {
    id: 'reply',
    sessionId: 's',
    seq: '120',
    runId: 'latest-run',
    role: 'assistant',
    status: 'complete',
    content: 'Latest reply',
  };
  const input: Message = { ...reply, id: 'input', seq: '110', role: 'user' };
  const earlier = { ...reply, id: 'earlier', seq: '62', runId: 'earlier-run' };
  const first = { ...input, id: 'first', seq: '5', runId: 'earlier-run' };
  const finish = Promise.withResolvers<void>();
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages' || !request.window) throw Error('unexpected_request');
        if (request.beforeSeq === '62') await finish.promise;
        const messages =
          request.beforeSeq === '62'
            ? [first]
            : request.beforeSeq === '110'
              ? [earlier]
              : [input, reply];
        return {
          messages,
          highWaterSeq: '120',
          nextAfterSeq: null,
          window: {
            snapshotCursor: '2',
            nextBeforeSeq: request.beforeSeq === '62' ? null : messages[0]!.seq,
            runs: [],
            tools: [],
            executions: [],
            reviews: [],
          },
        };
      },
    } as NativeBridge,
    (state) => {
      if (state.observation === 'recent')
        reader.setOpeningNeedsHistory(JSON.stringify([1, 'store', 's', 1, 0]), true);
    },
    true,
  );
  try {
    reader.select(1, { ...incrementalSelection(2, '120'), canReadConversationWindow: true });
    await until(() => reader.state.messages[0]?.id === earlier.id);
    expect(reader.state).toMatchObject({
      messages: [earlier, input, reply],
      observation: 'recent',
      historyStart: 'unconfirmed',
    });
    const displayed = reader.state.messages[0];
    finish.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages[1]).toBe(displayed);
  } finally {
    finish.resolve();
    reader.dispose();
  }
});

test('after first reveal, older input and tool pages join in one history update', async () => {
  const reply: Message = {
    id: 'reply',
    sessionId: 's',
    seq: '120',
    runId: 'latest-run',
    role: 'assistant',
    status: 'complete',
    content: 'Latest reply',
  };
  const tool: Message = { ...reply, id: 'tool', seq: '115', role: 'tool' };
  const input: Message = { ...reply, id: 'input', seq: '110', role: 'user' };
  const earlier = { ...reply, id: 'earlier', seq: '60', runId: 'earlier-run' };
  const finish = Promise.withResolvers<void>();
  const attempted: (string | undefined)[] = [];
  const shown: string[][] = [];
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages' || !request.window) throw Error('unexpected_request');
        attempted.push(request.beforeSeq);
        if (request.beforeSeq === '110') await finish.promise;
        const messages =
          request.beforeSeq === '110'
            ? [earlier]
            : request.beforeSeq === '115'
              ? [input]
              : request.beforeSeq === '120'
                ? [tool]
                : [reply];
        return {
          messages,
          highWaterSeq: '120',
          nextAfterSeq: null,
          window: {
            snapshotCursor: '2',
            nextBeforeSeq: request.beforeSeq === '110' ? null : messages[0]!.seq,
            runs: [],
            tools: [],
            executions: [],
            reviews: [],
          },
        };
      },
    } as NativeBridge,
    (state) => {
      if (!state.messages.length) return;
      shown.push(state.messages.map(({ id }) => id));
      reader.setOpeningNeedsHistory(JSON.stringify([1, 'store', 's', 1, 0]), false);
    },
    true,
  );
  try {
    reader.select(1, { ...incrementalSelection(2, '120'), canReadConversationWindow: true });
    await until(() => attempted.includes('110'));
    expect(shown).toEqual([['reply']]);
    const tail = reader.state.messages[0];
    finish.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(shown).toEqual([['reply'], ['earlier', 'input', 'tool', 'reply']]);
    expect(reader.state.messages.at(-1)).toBe(tail);
  } finally {
    finish.resolve();
    reader.dispose();
  }
});

test('inline reasoning uses its own byte count and retains cursor fallback for older Services', async () => {
  const thought = {
    id: 'thought',
    sessionId: 's',
    seq: '1',
    role: 'assistant',
    status: 'incomplete',
    firstOutput: 'reasoning',
    content: 'Reply already started',
  } as Message;
  let currentThought = thought;
  const tool = {
    id: 'tool',
    sessionId: 's',
    seq: '2',
    role: 'tool',
    status: 'complete',
    content: 'Receipt',
  } as Message;
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages') throw Error('unexpected');
        const changes = request.changes;
        return {
          messages: structuredClone(
            changes
              ? changes.upperCursor === '2'
                ? [tool]
                : [currentThought]
              : [currentThought, tool],
          ),
          highWaterSeq: '2',
          nextAfterSeq: null,
          ...(changes
            ? { changes: { ...changes, nextCursor: changes.upperCursor, removedIds: [] } }
            : {}),
        };
      },
    } as NativeBridge,
    () => {},
  );
  try {
    reader.select(1, incrementalSelection(1));
    await until(() => reader.state.cursor === '1');
    const original = reader.state.messages[0]!;
    const version = reader.inlineReasoningRevision(original);
    expect(version).toBeDefined();
    reader.select(1, incrementalSelection(2));
    await until(() => reader.state.cursor === '2');
    expect(reader.inlineReasoningRevision(original)).toBe(version);
    reader.select(1, incrementalSelection(3));
    await until(() => reader.state.cursor === '3');
    expect(reader.state.messages[0]).toBe(original);
    expect(reader.inlineReasoningRevision(original)).not.toBe(version);
    const publishThought = async (cursor: number, update: Partial<Message>) => {
      currentThought = { ...currentThought, ...update };
      reader.select(1, incrementalSelection(cursor));
      await until(() => reader.state.cursor === String(cursor));
      return reader.inlineReasoningRevision(reader.state.messages[0]!);
    };
    const first = await publishThought(4, { inlineReasoningBytes: '13' });
    expect(first).toBeDefined();
    expect(await publishThought(5, { content: 'More reply text' })).toBe(first);
    expect(await publishThought(6, { inlineReasoningBytes: '19' })).not.toBe(first);
  } finally {
    reader.dispose();
  }
});
test('Native normal streaming merges same-seq changes without rescanning, loading flashes or replacing stable message objects', async () => {
  const saved = { id: 'saved', sessionId: 's', seq: '1', content: 'saved' } as Message;
  const active = { id: 'active', sessionId: 's', seq: '2', content: 'first' } as Message;
  const calls: Parameters<NativeBridge['request']>[0][] = [],
    states: HistoryState[] = [];
  let release!: () => void;
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      calls.push(request);
      if (!request.changes)
        return {
          messages: [structuredClone(saved), active],
          highWaterSeq: request.upperSeq!,
          nextAfterSeq: null,
        };
      if (request.changes.upperCursor === '2')
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return {
        messages: [{ ...active, content: `revision ${request.changes.upperCursor}` }],
        highWaterSeq: request.upperSeq ?? '2',
        nextAfterSeq: null,
        changes: { ...request.changes, nextCursor: request.changes.upperCursor, removedIds: [] },
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, (state) => states.push(state));
  const notify = (cursor: string, historyEpoch = 0) =>
    reader.advance({
      kind: 'messages.changed',
      generation: 1,
      storeId: 'store',
      sessionId: 's',
      viewSelection: 1,
      historyEpoch,
      cursor,
    });
  try {
    reader.select(1, incrementalSelection(1));
    await until(() => reader.state.phase === 'complete');
    const original = reader.state.messages[0];
    const start = states.length;
    notify('2');
    await until(() => !!release);
    expect(reader.state.phase).toBe('complete');
    notify('3');
    notify('9', 1); // A future epoch may buffer, but cannot advance this reader.
    reader.select(1, { ...incrementalSelection(1), viewGeneration: 2 });
    release();
    await until(() => reader.state.messages.at(-1)?.content === 'revision 3');
    expect(reader.state.messages.map((message) => message.id)).toEqual(['saved', 'active']);
    expect(reader.state.messages[0]).toBe(original);
    expect(states.slice(start).every((state) => state.phase === 'complete')).toBe(true);
    const reads = calls.filter((request) => request.method === 'messages');
    expect(reads.filter((request) => !request.changes)).toHaveLength(1);
    expect(reads.map((request) => request.changes?.afterCursor)).toEqual([undefined, '1', '2']);
    reader.select(1, { ...incrementalSelection(3), viewGeneration: 4 });
    await Bun.sleep(5);
    expect(calls).toHaveLength(3);
  } finally {
    reader.dispose();
    release?.();
  }
});

test('Native commits paginated cursor batches atomically, retains old rows on failure and retries from a full baseline', async () => {
  const saved = { id: 'old', sessionId: 's', seq: '1', content: 'saved' } as Message;
  const reads: Parameters<NativeBridge['request']>[0][] = [];
  let baseline = [saved],
    fail = true;
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      reads.push(request);
      if (!request.changes)
        return { messages: baseline, highWaterSeq: request.upperSeq!, nextAfterSeq: null };
      if (request.afterSeq === '0')
        return {
          messages: [{ ...saved, content: 'not yet committed' }],
          highWaterSeq: request.upperSeq ?? '2',
          nextAfterSeq: '1',
          changes: { ...request.changes, nextCursor: '2', removedIds: [] },
        };
      if (fail) throw Error('owned_delta_page_failed');
      return {
        messages: [],
        highWaterSeq: request.upperSeq!,
        nextAfterSeq: null,
        changes: { ...request.changes, nextCursor: '2', removedIds: [] },
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  try {
    reader.select(1, incrementalSelection(1));
    await until(() => reader.state.phase === 'complete');
    reader.select(1, incrementalSelection(2));
    await until(() => reader.state.phase === 'unavailable');
    expect(reader.state.messages).toEqual([saved]);
    baseline = [{ ...saved, content: 'recovered' }];
    fail = false;
    reader.select(1, incrementalSelection(2));
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages[0]?.content).toBe('recovered');
    expect(reads.at(-1)).toMatchObject({ method: 'messages', afterSeq: '0' });
    expect('changes' in reads.at(-1)!).toBe(false);
  } finally {
    reader.dispose();
  }
});

test('Native expired change cursors rebase automatically and an epoch change rejects a late incremental response', async () => {
  let content = 'baseline',
    expire = true,
    release!: () => void;
  const reads: Parameters<NativeBridge['request']>[0][] = [];
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      reads.push(request);
      if (request.changes) {
        if (expire) {
          expire = false;
          throw Error('cursor_expired');
        }
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return {
        messages: [
          {
            id: 'm',
            sessionId: 's',
            seq: '1',
            content: request.changes ? 'late old epoch' : content,
          } as Message,
        ],
        highWaterSeq: request.upperSeq ?? '2',
        nextAfterSeq: null,
        ...(request.changes
          ? {
              changes: {
                ...request.changes,
                nextCursor: request.changes.upperCursor,
                removedIds: [],
              },
            }
          : {}),
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  try {
    reader.select(1, incrementalSelection(1));
    await until(() => reader.state.phase === 'complete');
    content = 'rebased';
    reader.select(1, incrementalSelection(2));
    await until(() => reader.state.messages[0]?.content === 'rebased');
    expect(
      reads.filter((request) => request.method === 'messages' && !request.changes),
    ).toHaveLength(2);
    reader.select(1, incrementalSelection(3));
    await until(() => !!release);
    content = 'new epoch';
    reader.select(1, incrementalSelection(4), 1);
    await until(() => reader.state.phase === 'complete');
    release();
    await Bun.sleep(5);
    expect(reader.state.messages[0]?.content).toBe('new epoch');
    reader.preview('other');
    reader.select(1, incrementalSelection(5), 1);
    await until(() => reader.state.phase === 'complete');
    expect(
      reads.filter((request) => request.method === 'messages' && !request.changes),
    ).toHaveLength(4);
  } finally {
    reader.dispose();
    release?.();
  }
});

test('Native incremental removal uses original IDs and never merges distinct messages with equal content', async () => {
  const original = ['a', 'b'].map(
    (id, index) =>
      ({ id, sessionId: 's', seq: String(index + 1), content: 'same text' }) as Message,
  );
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      return {
        messages: request.changes ? [{ ...original[1]!, content: 'changed' }] : original,
        highWaterSeq: request.upperSeq ?? '2',
        nextAfterSeq: null,
        ...(request.changes
          ? {
              changes: {
                ...request.changes,
                nextCursor: request.changes.upperCursor,
                removedIds: ['a'],
              },
            }
          : {}),
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  try {
    reader.select(1, incrementalSelection(1));
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages).toHaveLength(2);
    reader.select(1, incrementalSelection(2));
    await until(() => reader.state.messages.length === 1);
    expect(reader.state.messages).toEqual([{ ...original[1]!, content: 'changed' }]);
  } finally {
    reader.dispose();
  }
});
test('Native a streaming wakeup ahead of metadata cannot become a baseline or omit a newly allocated message', async () => {
  const calls: Parameters<NativeBridge['request']>[0][] = [];
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      calls.push(request);
      return {
        messages: request.changes
          ? [{ id: 'new', sessionId: 's', seq: '3', content: 'new message' } as Message]
          : [],
        highWaterSeq: request.changes ? '4' : '2',
        nextAfterSeq: null,
        ...(request.changes
          ? {
              changes: {
                ...request.changes,
                nextCursor: request.changes.upperCursor,
                removedIds: [],
              },
            }
          : {}),
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  try {
    reader.select(1, { ...incrementalSelection(1), historyTargetCursor: '2' });
    await until(() => reader.state.messages.length === 1);
    expect(reader.state.highWaterSeq).toBe('4');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      changes: { afterCursor: '1', upperCursor: '2' },
      upperSeq: undefined,
    });
    reader.select(1, { ...incrementalSelection(1), historyTargetCursor: '3' });
    await until(() => calls.length === 3);
    expect(calls[2]).toMatchObject({ changes: { afterCursor: '2', upperCursor: '3' } });
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages).toHaveLength(1);
  } finally {
    reader.dispose();
  }
});

test('a refreshed View at the same cursor completes the history read already in flight', async () => {
  const reply = Promise.withResolvers<unknown>();
  const reads: Parameters<NativeBridge['request']>[0][] = [];
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      reads.push(request);
      return reply.promise;
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  try {
    reader.select(1, incrementalSelection(1));
    reader.select(1, { ...incrementalSelection(1), viewGeneration: 2 });
    expect(reader.state.phase).toBe('loading');
    reply.resolve({
      messages: [{ id: 'saved', sessionId: 's', seq: '1', content: 'first message' }],
      highWaterSeq: '2',
      nextAfterSeq: null,
    });
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.cursor).toBe('1');
    expect(reader.state.messages[0]?.content).toBe('first message');
    expect(reads).toHaveLength(1);
  } finally {
    reader.dispose();
  }
});

test('Native automatically reads >4096 observed records and >8MiB multi-message history at one fixed high water without dropping the first page', async () => {
  const records = Array.from({ length: 5001 }, (_, i) => ({
    id: `m-${i + 1}`,
    sessionId: 's',
    seq: String(i + 1),
    content: `${'complete history paragraph '.repeat(90)}TAIL-${i + 1}`,
  })) as unknown as Message[];
  const uppers: string[] = [];
  let value!: HistoryState;
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      uppers.push(request.upperSeq!);
      const page = records
        .filter((item) => BigInt(item.seq) > BigInt(request.afterSeq!))
        .slice(0, 200);
      return {
        messages: page,
        highWaterSeq: request.upperSeq!,
        nextAfterSeq: page.length === 200 ? page.at(-1)!.seq : null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, (state) => {
    value = state;
  });
  reader.select(1, selection());
  await until(() => value.phase === 'complete');
  expect(value.messages).toHaveLength(5001);
  expect(value.messages[0]?.id).toBe('m-1');
  expect(value.messages.at(-1)?.id).toBe('m-5001');
  expect(Buffer.byteLength(JSON.stringify(value.messages))).toBeGreaterThan(8 * 1048576);
  expect(new Set(uppers)).toEqual(new Set(['5001']));
  reader.close();
});
test('Native recalibration keeps the completed reading snapshot until its fixed high water completes or fails', async () => {
  for (const failed of [false, true]) {
    const original = { id: 'first', sessionId: 's', seq: '1', content: 'original text' } as Message;
    const updated = { ...original, content: 'updated text' };
    const last = { id: 'last', sessionId: 's', seq: '2', content: 'new text' } as Message;
    let recalibrating = false,
      entered = false,
      release!: () => void,
      value!: HistoryState;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bridge = {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages') throw Error('unexpected');
        if (!recalibrating) return { messages: [original], highWaterSeq: '1', nextAfterSeq: null };
        if (request.afterSeq === '0')
          return { messages: [updated], highWaterSeq: '2', nextAfterSeq: '1' };
        entered = true;
        await gate;
        if (failed) throw Error('owned_last_page_failed');
        return { messages: [last], highWaterSeq: '2', nextAfterSeq: null };
      },
    } as NativeBridge;
    const reader = new NativeHistory(bridge, (state) => {
      value = state;
    });
    reader.select(1, selection('s', '1'));
    await until(() => value.phase === 'complete');
    expect(value.messages).toEqual([original]);
    recalibrating = true;
    reader.select(1, { ...selection('s', '2'), viewGeneration: 2 });
    await until(() => entered);
    expect(value.phase).toBe('loading');
    expect(value.messages).toEqual([original]);
    release();
    await until(() => value.phase === (failed ? 'unavailable' : 'complete'));
    expect(value.messages).toEqual(failed ? [original] : [updated, last]);
    expect(value.error).toBe(failed ? 'owned_last_page_failed' : undefined);
    reader.close();
  }
});
test('Native failed scan preserves read pages; switching aborts only its GET and rejects late old pages', async () => {
  let fail = true,
    release!: () => void,
    entered = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let value!: HistoryState;
  const closed: string[] = [];
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') {
        closed.push(request.readId);
        return null;
      }
      if (request.method !== 'messages') throw Error('unexpected');
      if (request.sessionId === 'other')
        return { messages: [], highWaterSeq: '0', nextAfterSeq: null };
      if (request.afterSeq === '0')
        return {
          messages: [{ id: 'first', sessionId: 's', seq: '1' } as Message],
          highWaterSeq: '2',
          nextAfterSeq: '1',
        };
      if (fail) throw Error('owned_page_failed');
      entered = true;
      await gate;
      return {
        messages: [{ id: 'late', sessionId: 's', seq: '2' } as Message],
        highWaterSeq: '2',
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, (state) => {
    value = state;
  });
  reader.select(1, selection('s', '2'));
  await until(() => value.phase === 'unavailable');
  expect(value.messages.map((m) => m.id)).toEqual(['first']);
  fail = false;
  reader.select(1, selection('s', '2'));
  await until(() => entered);
  reader.preview('other');
  reader.select(1, selection('other', '0'));
  await until(() => value.phase === 'complete');
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(value.messages).toEqual([]);
  expect(closed.length).toBeGreaterThanOrEqual(2);
  reader.preview('s');
  expect(value.messages.map((m) => m.id)).toEqual(['first']);
  reader.close();
});
test('Native switching away from an unfinished recalibration restores only the last published reading snapshot', async () => {
  const original = { id: 'first', sessionId: 's', seq: '1', content: 'original text' } as Message;
  const updated = { ...original, content: 'unpublished updated text' };
  let recalibrating = false,
    entered = false,
    release!: () => void,
    value!: HistoryState;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      if (request.sessionId === 'other')
        return { messages: [], highWaterSeq: '0', nextAfterSeq: null };
      if (!recalibrating) return { messages: [original], highWaterSeq: '1', nextAfterSeq: null };
      if (request.afterSeq === '0')
        return { messages: [updated], highWaterSeq: '2', nextAfterSeq: '1' };
      entered = true;
      await gate;
      return { messages: [], highWaterSeq: '2', nextAfterSeq: null };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, (state) => {
    value = state;
  });
  reader.select(1, selection('s', '1'));
  await until(() => value.phase === 'complete');
  recalibrating = true;
  reader.select(1, { ...selection('s', '2'), viewGeneration: 2 });
  await until(() => entered);
  reader.preview('other');
  reader.select(1, selection('other', '0'));
  await until(() => value.phase === 'complete');
  reader.preview('s');
  expect(value.messages).toEqual([original]);
  reader.select(1, { ...selection('s', '2'), viewGeneration: 3 });
  expect(value.messages).toEqual([original]);
  reader.close();
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(value.messages).toEqual([original]);
});

test('Native attach changes clear all snapshots while history epoch changes retain only the active reading', async () => {
  for (const change of ['generation', 'epoch'] as const) {
    let blocked = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bridge = {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages') throw Error('unexpected');
        if (blocked) await gate;
        return {
          messages: [{ id: request.sessionId, sessionId: request.sessionId, seq: '1' }],
          highWaterSeq: '1',
          nextAfterSeq: null,
        };
      },
    } as NativeBridge;
    const reader = new NativeHistory(bridge, () => {});
    reader.select(1, selection('inactive', '1'));
    await until(() => reader.state.phase === 'complete');
    reader.preview('active');
    reader.select(1, selection('active', '1'));
    await until(() => reader.state.phase === 'complete');
    blocked = true;
    reader.select(
      change === 'generation' ? 2 : 1,
      selection('active', '1'),
      change === 'epoch' ? 1 : 0,
    );
    expect(reader.state.phase).toBe('loading');
    expect(reader.state.messages.map((message) => message.id)).toEqual(
      change === 'generation' ? [] : ['active'],
    );
    reader.preview('inactive');
    expect(reader.state.messages).toEqual([]);
    reader.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reader.state.messages).toEqual([]);
  }
});

test('a reconnect cannot replace newer streamed messages with an older View boundary', async () => {
  const user = { id: 'user', sessionId: 's', seq: '1', content: 'question' } as Message;
  const reply = { id: 'reply', sessionId: 's', seq: '3', content: 'streamed prefix' } as Message;
  const upperSequences: string[] = [];
  const states: HistoryState[] = [];
  let replyText = reply.content;
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      upperSequences.push(request.upperSeq!);
      return {
        messages: [
          user,
          ...(BigInt(request.upperSeq!) >= BigInt(reply.seq)
            ? [{ ...reply, content: replyText }]
            : []),
        ],
        highWaterSeq: request.upperSeq!,
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, (state) => states.push(state));
  try {
    reader.select(1, selection('s', '3'));
    await until(() => reader.state.phase === 'complete');
    const original = reader.state.messages[1];
    reader.select(1, selection('s', '2'), 1);
    expect(reader.state.phase).toBe('loading');
    expect(reader.state.messages[1]).toBe(original);
    expect(upperSequences).toEqual(['3']);
    replyText = 'streamed prefix and continuation';
    reader.select(1, selection('s', '4'), 1);
    await until(() => reader.state.phase === 'complete');
    expect(upperSequences).toEqual(['3', '4']);
    expect(reader.state.messages.map((message) => message.content)).toEqual([
      'question',
      replyText,
    ]);
    expect(states.slice(2).every((state) => state.messages.length === 2)).toBe(true);
  } finally {
    reader.dispose();
  }
});

test('Native Store or Session changes never retain the previous identity reading', async () => {
  for (const change of ['store', 'session'] as const) {
    let block = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const bridge = {
      async request(request) {
        if (request.method === 'messages.close') return null;
        if (request.method !== 'messages') throw Error('unexpected');
        if (block) await gate;
        return {
          messages: [{ id: request.expectedStoreId, sessionId: request.sessionId, seq: '1' }],
          highWaterSeq: '1',
          nextAfterSeq: null,
        };
      },
    } as NativeBridge;
    const reader = new NativeHistory(bridge, () => {});
    reader.select(1, selection('s', '1'));
    await until(() => reader.state.phase === 'complete');
    block = true;
    reader.select(1, {
      ...selection(change === 'session' ? 'other' : 's', '1'),
      storeId: change === 'store' ? 'other-store' : 'store',
    });
    expect(reader.state.phase).toBe('loading');
    expect(reader.state.messages).toEqual([]);
    reader.dispose();
    release();
  }
});

test('Native a new epoch discards an inactive snapshot just restored by preview', async () => {
  let block = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      if (block) await gate;
      return {
        messages: [{ id: request.sessionId, sessionId: request.sessionId, seq: '1' }],
        highWaterSeq: '1',
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  reader.select(1, selection('inactive', '1'));
  await until(() => reader.state.phase === 'complete');
  reader.preview('active');
  reader.select(1, selection('active', '1'));
  await until(() => reader.state.phase === 'complete');
  reader.preview('inactive');
  expect(reader.state.messages.map((message) => message.id)).toEqual(['inactive']);
  block = true;
  reader.select(1, selection('inactive', '1'), 1);
  expect(reader.state.phase).toBe('loading');
  expect(reader.state.messages).toEqual([]);
  reader.dispose();
  release();
});

test('Native late old-epoch pages and their lease closes cannot replace the new epoch reading', async () => {
  let reads = 0;
  let oldReadId = '';
  let oldPageReturned = false;
  let lateLeaseClosed = false;
  const closed: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') {
        closed.push(request.readId);
        if (request.readId === oldReadId && oldPageReturned) lateLeaseClosed = true;
        return null;
      }
      if (request.method !== 'messages') throw Error('unexpected');
      const read = ++reads;
      if (read === 2) {
        if (!request.readId) throw Error('history_fixture_read_id_missing');
        oldReadId = request.readId;
        await gate;
        oldPageReturned = true;
      }
      return {
        messages: [{ id: 'm', sessionId: 's', seq: '1', content: `read-${read}` }],
        highWaterSeq: '1',
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  reader.select(1, selection('s', '1'));
  await until(() => reader.state.phase === 'complete');
  reader.select(1, selection('s', '1'), 1);
  await until(() => !!oldReadId);
  expect(reader.state.phase).toBe('loading');
  expect(reader.state.messages[0]?.content).toBe('read-1');
  reader.select(1, selection('s', '1'), 2);
  await until(() => reader.state.phase === 'complete');
  expect(reader.state.messages[0]?.content).toBe('read-3');
  expect(closed).toContain(oldReadId);
  release();
  await until(() => lateLeaseClosed);
  expect(reader.state.phase).toBe('complete');
  expect(reader.state.messages[0]?.content).toBe('read-3');
  reader.select(1, selection('s', '1'), 2);
  expect(reads).toBe(3);
  reader.dispose();
});

test('Native confirmed Store removal clears published and inactive history and rejects a pending old page', async () => {
  let blocked = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const closed: string[] = [];
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') {
        closed.push(request.readId);
        return null;
      }
      if (request.method !== 'messages') throw Error('unexpected');
      if (blocked) await gate;
      return {
        messages: [{ id: request.sessionId, sessionId: request.sessionId, seq: '1' }],
        highWaterSeq: '1',
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  let publications = 0;
  const reader = new NativeHistory(bridge, () => publications++);
  reader.select(1, selection('inactive', '1'));
  await until(() => reader.state.phase === 'complete');
  reader.preview('active');
  reader.select(1, selection('active', '1'));
  await until(() => reader.state.phase === 'complete');
  reader.evictStore('foreign');
  expect(reader.state.messages[0]?.id).toBe('active');
  blocked = true;
  reader.select(1, { ...selection('active', '1'), viewGeneration: 2 });
  reader.evictStore('store');
  expect(reader.state.messages).toEqual([]);
  reader.preview('inactive');
  expect(reader.state.messages).toEqual([]);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reader.state.messages).toEqual([]);
  expect(closed.length).toBeGreaterThan(0);
  reader.clear();
  reader.dispose();
  const afterDispose = publications;
  reader.select(1, selection('active', '1'));
  reader.preview('inactive');
  expect(reader.state.messages).toEqual([]);
  expect(publications).toBe(afterDispose);
});

test('Native close pauses only history and same-revision selection resumes full calibration', async () => {
  let reads = 0;
  let block = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      const read = ++reads;
      if (block) await gate;
      return {
        messages: [{ id: 'm', sessionId: 's', seq: '1', content: `read-${read}` }],
        highWaterSeq: '1',
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  const current = selection('s', '1');
  reader.select(1, current);
  await until(() => reader.state.phase === 'complete');
  reader.select(1, current);
  expect(reads).toBe(1);
  reader.close();
  expect(reader.state.messages[0]?.content).toBe('read-1');
  block = true;
  reader.select(1, current);
  expect(reads).toBe(2);
  expect(reader.state.messages[0]?.content).toBe('read-1');
  reader.close();
  block = false;
  reader.select(1, current);
  await until(() => reader.state.phase === 'complete');
  expect(reads).toBe(3);
  expect(reader.state.messages[0]?.content).toBe('read-3');
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reader.state.messages[0]?.content).toBe('read-3');
  reader.dispose();
});

test('Native same-high-water full calibration replaces existing records only at EOF', async () => {
  for (const change of ['revision', 'epoch'] as const) {
    for (const failed of [false, true]) {
      let failScan = failed;
      const original = { id: 'first', sessionId: 's', seq: '1', content: 'old body' } as Message;
      const removed = {
        id: 'removed',
        sessionId: 's',
        seq: '2',
        content: 'previous tail',
      } as Message;
      const updated = { ...original, content: 'rewritten body at the same seq' };
      let recalibrating = false;
      let entered = false;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const bridge = {
        async request(request) {
          if (request.method === 'messages.close') return null;
          if (request.method !== 'messages') throw Error('unexpected');
          if (!recalibrating)
            return { messages: [original, removed], highWaterSeq: '2', nextAfterSeq: null };
          if (request.afterSeq === '0')
            return { messages: [updated], highWaterSeq: '2', nextAfterSeq: '1' };
          entered = true;
          await gate;
          if (failScan) throw Error('last_page_failed');
          return { messages: [], highWaterSeq: '2', nextAfterSeq: null };
        },
      } as NativeBridge;
      const reader = new NativeHistory(bridge, () => {});
      reader.select(1, selection('s', '2'));
      await until(() => reader.state.phase === 'complete');
      recalibrating = true;
      const changed = { ...selection('s', '2'), viewGeneration: 2 };
      const epoch = change === 'epoch' ? 1 : 0;
      reader.select(1, changed, epoch);
      await until(() => entered);
      expect(reader.state.phase).toBe('loading');
      expect(reader.state.messages).toEqual([original, removed]);
      release();
      await until(() => reader.state.phase === (failed ? 'unavailable' : 'complete'));
      expect(reader.state.messages).toEqual(failed ? [original, removed] : [updated]);
      if (failed) {
        failScan = false;
        reader.select(1, changed, epoch);
        await until(() => reader.state.phase === 'complete');
        expect(reader.state.messages).toEqual([updated]);
        expect(reader.state.error).toBeUndefined();
      }
      reader.dispose();
    }
  }
});

test('Native context selection changes recalibrate the complete session timeline rather than filtering it to the new Model context', async () => {
  const original = {
    id: 'first',
    sessionId: 's',
    seq: '1',
    content: 'old context turn',
  } as Message;
  let reads = 0;
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      reads++;
      return { messages: [original], highWaterSeq: '1', nextAfterSeq: null };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  const initial = selection('s', '1');
  reader.select(1, { ...initial, session: { ...initial.session, contextSelectionId: 'before' } });
  await until(() => reader.state.phase === 'complete');
  reader.select(1, {
    ...initial,
    viewGeneration: 2,
    session: { ...initial.session, contextSelectionId: 'after-rewind' },
  });
  expect(reader.state.messages).toEqual([original]);
  await until(() => reader.state.phase === 'complete');
  expect(reader.state.messages).toEqual([original]);
  expect(reads).toBe(2);
  reader.dispose();
});

test('an edited context always reads a fresh baseline before showing the new tail', async () => {
  const old = { id: 'old', sessionId: 's', seq: '1', content: 'Old reply' } as Message;
  const revised = { id: 'new', sessionId: 's', seq: '2', content: 'New reply' } as Message;
  const requests: Array<Extract<Parameters<NativeBridge['request']>[0], { method: 'messages' }>> =
    [];
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      requests.push(request);
      return {
        messages: [request.upperSeq === '1' ? old : revised],
        highWaterSeq: request.upperSeq,
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, () => {});
  const first = incrementalSelection(1, '1');
  reader.select(1, { ...first, session: { ...first.session, contextSelectionId: 'before' } });
  await until(() => reader.state.phase === 'complete');
  const after = incrementalSelection(2, '2');
  reader.select(1, { ...after, session: { ...after.session, contextSelectionId: 'after' } });
  await until(() => reader.state.phase === 'complete');
  expect(requests).toHaveLength(2);
  expect(requests[1]).not.toHaveProperty('resume');
  expect(reader.state.messages).toEqual([revised]);
  reader.dispose();
});

test('a live session can resume from the last applied cursor after leaving before a newer batch finishes', async () => {
  type Request = Extract<Parameters<NativeBridge['request']>[0], { method: 'messages' }>;
  const requests: Request[] = [];
  const releases = new Map<string, () => void>();
  const input = { id: 'input', sessionId: 's', seq: '1', content: 'original input' } as Message;
  const reply = { id: 'reply', sessionId: 's', seq: '2', content: 'initial tail' } as Message;
  const bridge = {
    async request(request) {
      if (request.method === 'messages.close') return null;
      if (request.method !== 'messages') throw Error('unexpected');
      requests.push(request);
      if (request.changes) {
        const target = request.changes;
        await new Promise<void>((resolve) => releases.set(target.upperCursor, resolve));
        return {
          messages: [{ ...reply, content: `tail through ${target.upperCursor}` }],
          highWaterSeq: '2',
          nextAfterSeq: null,
          changes: { ...target, nextCursor: target.upperCursor, removedIds: [] },
        };
      }
      if (request.resume)
        return {
          messages: [{ ...reply, content: 'tail through 15' }],
          highWaterSeq: '2',
          nextAfterSeq: null,
          changes: { ...request.resume, nextCursor: '15', removedIds: [] },
        };
      return {
        messages: request.sessionId === 's' ? [input, reply] : [],
        highWaterSeq: '2',
        nextAfterSeq: null,
      };
    },
  } as NativeBridge;
  const open = (id: string, viewSelection: number, historyCursor: string) => {
    const snapshot = selection(id, '2');
    return {
      ...snapshot,
      session: { ...snapshot.session, contextSelectionId: `context-${id}` },
      viewSelection,
      viewGeneration: viewSelection,
      historyCursor,
    };
  };
  const reader = new NativeHistory(bridge, () => {});
  try {
    reader.select(1, { ...open('s', 1, '10'), historyTargetCursor: '12' });
    await until(() => releases.has('12'));
    reader.advance({
      kind: 'messages.changed',
      generation: 1,
      storeId: 'store',
      sessionId: 's',
      viewSelection: 1,
      historyEpoch: 0,
      cursor: '13',
    });
    releases.get('12')!();
    await until(() => releases.has('13'));
    expect(reader.state).toMatchObject({ phase: 'loading', observation: 'baseline', cursor: '12' });
    const publishedTail = reader.state.messages.at(-1);
    expect(publishedTail?.content).toBe('tail through 12');

    reader.preview('other');
    reader.select(1, open('other', 2, '14'));
    await until(() => reader.state.phase === 'complete');
    reader.preview('s');
    expect(reader.state.messages.at(-1)).toBe(publishedTail);
    reader.select(1, open('s', 3, '15'));
    releases.get('13')!();
    await until(() => reader.state.phase === 'complete');
    expect(requests.at(-1)).toMatchObject({
      sessionId: 's',
      resume: { afterCursor: '12', upperCursor: '15' },
    });
    expect(reader.state.messages[0]).toBe(input);
    expect(reader.state.messages.map(({ content }) => content)).toEqual([
      'original input',
      'tail through 15',
    ]);
  } finally {
    reader.dispose();
    for (const release of releases.values()) release();
  }
});

test('Native fixed-high-water EOF publishes saved messages while queued same-scope revisions remain unqualified', async () => {
  const requests: Extract<Parameters<NativeBridge['request']>[0], { method: 'messages' }>[] = [];
  const releases: (() => void)[] = [];
  const publications: HistoryState[] = [];
  const bridge = {
    request(request) {
      if (request.method === 'messages.close') return Promise.resolve(null);
      if (request.method !== 'messages') throw Error('unexpected');
      requests.push(request);
      const revision = requests.length;
      return new Promise((resolve) => {
        releases.push(() =>
          resolve({
            messages: [
              {
                id: 'streaming-message',
                sessionId: 's',
                seq: '1',
                role: 'assistant',
                status: 'incomplete',
                runId: 'active-run',
                content: `same-seq body revision ${revision}`,
              },
            ],
            highWaterSeq: request.upperSeq!,
            nextAfterSeq: null,
          }),
        );
      });
    },
  } as NativeBridge;
  const reader = new NativeHistory(bridge, (value) => publications.push(value));
  try {
    reader.select(1, selection('s', '1'));
    await until(() => requests.length === 1);
    // Three newer metadata views arrive before their predecessor's sealed H=1
    // scan reaches EOF. Neither scope identity nor message seq changes.
    for (let revision = 1; revision <= 3; revision++) {
      reader.select(1, { ...selection('s', '1'), viewGeneration: revision + 1 });
      releases[revision - 1]!();
      await until(() => requests.length === revision + 1);
      expect(reader.state.phase).toBe('loading');
      expect(reader.state.observation).toBe('baseline');
      expect(reader.state.messages[0]?.content).toBe(`same-seq body revision ${revision}`);
    }
    releases[3]!();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages[0]?.content).toBe('same-seq body revision 4');
    // Even after a usable completion, a new same-H view must revoke reading
    // qualification until its own EOF; nextSeq is not a content revision key.
    reader.select(1, { ...selection('s', '1'), viewGeneration: 5 });
    await until(() => requests.length === 5);
    expect(reader.state.phase).toBe('loading');
    expect(reader.state.messages[0]?.content).toBe('same-seq body revision 4');
    releases[4]!();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages[0]?.content).toBe('same-seq body revision 5');
    expect(requests.map((request) => [request.afterSeq, request.upperSeq])).toEqual(
      Array.from({ length: 5 }, () => ['0', '1']),
    );
    expect(new Set(requests.map((request) => request.readId)).size).toBe(5);
    expect(
      new Set(publications.map((value) => value.messages[0]?.content).filter(Boolean)),
    ).toEqual(
      new Set(Array.from({ length: 5 }, (_, index) => `same-seq body revision ${index + 1}`)),
    );
    expect(
      publications
        .filter((value) => value.phase === 'complete')
        .map((value) => value.messages[0]?.content),
    ).toEqual(['same-seq body revision 4', 'same-seq body revision 5']);
  } finally {
    reader.close();
    for (const release of releases) release();
  }
});

test('recent changes overtake both a held opening and older pages without sealing the baseline', async () => {
  const opening = Promise.withResolvers<void>(),
    older = Promise.withResolvers<void>();
  const input: Message = {
    id: 'input',
    runId: 'run',
    sessionId: 's',
    seq: '1',
    role: 'user',
    status: 'complete',
    content: 'ask',
  };
  const reply: Message = { ...input, id: 'reply', role: 'assistant', seq: '2', content: 'v1' };
  const previews: string[] = [];
  const active = new Set<string>();
  const reader = new NativeHistory(
    {
      async request(r) {
        if (r.method === 'messages.close') {
          active.delete(r.readId);
          return null;
        }
        if (r.method !== 'messages') throw Error('unexpected');
        active.add(r.readId!);
        if (r.changes) {
          const v = r.changes.upperCursor;
          if (r.previews) previews.push(v);
          return {
            messages: [{ ...reply, content: `v${v}` }],
            highWaterSeq: '3',
            nextAfterSeq: null,
            changes: { ...r.changes, nextCursor: v, removedIds: [] },
          };
        }
        await (r.beforeSeq ? older : opening).promise;
        return {
          messages: [r.beforeSeq ? input : reply],
          highWaterSeq: '3',
          nextAfterSeq: null,
          window: {
            snapshotCursor: '1',
            runs: [],
            tools: [],
            executions: [],
            reviews: [],
            nextBeforeSeq: r.beforeSeq ? null : '2',
          },
        };
      },
    } as NativeBridge,
    () => {},
    true,
  );
  const current = {
    ...incrementalSelection(1, '3'),
    canReadConversationWindow: true,
    canReadHistoryPreviews: true,
  };
  reader.select(1, current);
  reader.select(1, { ...current, historyTargetCursor: '2' });
  await until(() => previews.includes('2') && active.size === 1);
  opening.resolve();
  await until(() => reader.state.observation === 'recent');
  expect(reader.state.messages.at(-1)?.content).toBe('v2');
  reader.advance({
    kind: 'messages.changed',
    generation: 1,
    viewSelection: 1,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    cursor: '3',
  });
  await until(() => reader.state.messages.at(-1)?.content === 'v3');
  expect(reader.state.phase).toBe('loading');
  expect(reader.state.cursor).toBeUndefined();
  older.resolve();
  await until(() => reader.state.phase === 'complete');
  expect(reader.state.cursor).toBe('3');
  expect(reader.state.messages.map((x) => x.content)).toEqual(['ask', 'v3']);
  reader.dispose();
});

test('a queued navigation interrupts a very large baseline before it is admitted', async () => {
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method !== 'messages') return null;
        const count = request.sessionId === 's' ? 30000 : 1;
        const messages: Message[] = Array.from({ length: count }, (_, i) => ({
          sessionId: request.sessionId,
          id: String(i),
          runId: 'run',
          seq: String(i + 1),
          role: 'assistant',
          status: 'complete',
          content: 'saved',
        }));
        return { messages, highWaterSeq: request.upperSeq!, nextAfterSeq: null };
      },
    } as NativeBridge,
    (state) => {
      if (state.phase === 'complete') seen.push(state.messages[0]!.sessionId);
    },
  );
  const seen: string[] = [];
  setTimeout(() => reader.select(1, selection('next', '2')), 0);
  reader.select(1, selection('s', '30001'));
  await until(() => seen.includes('next'));
  expect(seen).toEqual(['next']);
  reader.dispose();
});

test('matching saved history can render after selection verification but never grants a write while reading', async () => {
  const held = Promise.withResolvers<void>();
  let reload = false;
  const original: Message = {
    id: 'm',
    seq: '1',
    sessionId: 's',
    runId: 'r',
    role: 'assistant',
    status: 'complete',
    content: 'original',
  };
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method !== 'messages') return null;
        if (reload) await held.promise;
        return {
          messages: request.sessionId === 's' ? [original] : [],
          nextAfterSeq: null,
          highWaterSeq: request.upperSeq!,
        };
      },
    } as NativeBridge,
    () => {},
    true,
  );
  const current = { ...incrementalSelection(1), canReadHistoryPreviews: true };
  try {
    reader.select(1, current);
    await until(() => reader.state.phase === 'complete');
    reader.preview('other');
    reader.select(1, selection('other', '0'));
    await until(() => reader.state.phase === 'complete');
    reload = true;
    reader.preview('s');
    expect(reader.state.cacheValidation).toBe('pending');
    reader.select(1, { ...current, viewSelection: 3 });
    expect(reader.state).toMatchObject({
      cacheValidation: 'matched',
      phase: 'loading',
      observation: 'pending',
    });
    expect(reader.state.messages[0]).toBe(original);
    held.resolve();
    await until(() => reader.state.phase === 'complete');
  } finally {
    held.resolve();
    reader.dispose();
  }
});

test('late or incomplete preview changes cannot mutate a newer window or replace a canceled selection', async () => {
  const { NativeHistoryTail } = await import('../src/native-history-tail');
  const original: Message = {
    id: 'r',
    sessionId: 's',
    runId: 'r',
    role: 'assistant',
    seq: '1',
    status: 'incomplete',
    content: 'current',
  };
  const gate = Promise.withResolvers<void>();
  let published = 0;
  const closed: string[] = [];
  const tail = new NativeHistoryTail(
    {
      async request(request) {
        if (request.method === 'messages.close') {
          closed.push(request.readId);
          return null;
        }
        if (request.method !== 'messages' || !request.changes) throw Error('unexpected');
        const version = request.changes.upperCursor;
        if (version === '4') await gate.promise;
        return {
          messages: [{ ...original, content: version }],
          highWaterSeq: '2',
          nextAfterSeq: version === '3' ? '1' : null,
          changes: { ...request.changes, nextCursor: version, removedIds: [] },
        };
      },
    } as NativeBridge,
    { generation: 1, sessionId: 's', storeId: 'store' },
    '1',
    () => published++,
  );
  const rows = [original];
  tail.confirmOpening('3');
  tail.advance('2');
  await until(() => closed.length === 1);
  expect(tail.project(rows)).toBe(rows);
  tail.advance('3');
  await until(() => closed.length === 2);
  expect(tail.project(rows)).toBe(rows);
  tail.advance('4');
  tail.close();
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(published).toBe(1);
  expect(tail.project(rows)).toBe(rows);
  expect(new Set(closed).size).toBe(3);
});

test('legacy ranges show only a plain user-led suffix until fixed-water verification finishes', async () => {
  const gate = Promise.withResolvers<void>();
  const positions: string[] = [];
  const reader = new NativeHistory(
    {
      async request(request) {
        if (request.method !== 'messages') return null;
        expect(request.previews).toBeUndefined();
        positions.push(request.afterSeq!);
        if (request.afterSeq === '0') await gate.promise;
        const messages: Message[] = Array.from({ length: 500 }, (_, i) => ({
          id: String(i),
          sessionId: 's',
          runId: String(Math.floor(i / 2)),
          role: i % 2 ? 'assistant' : 'user',
          seq: String(i + 1),
          status: 'complete',
          content: 'saved',
        }));
        const rows = messages.filter((m) => Number(m.seq) > Number(request.afterSeq)).slice(0, 200);
        return {
          messages: rows,
          nextAfterSeq: rows.at(-1)?.seq === '500' ? null : rows.at(-1)!.seq,
          highWaterSeq: '501',
        };
      },
    } as NativeBridge,
    () => {},
    true,
  );
  try {
    reader.select(1, selection('s', '501'));
    await until(() => reader.state.observation === 'recent');
    expect(reader.state.messages[0]?.role).toBe('user');
    expect(reader.state.messages.at(-1)?.id).toBe('499');
    expect(reader.state.historyStart).toBe('unconfirmed');
    expect(reader.state.cursor).toBeUndefined();
    gate.resolve();
    await until(() => reader.state.phase === 'complete');
    expect(reader.state.messages.length).toBe(500);
    expect(positions).toEqual(['453', '0', '200', '400']);
  } finally {
    gate.resolve();
    reader.dispose();
  }
});

for (const mode of ['stall', 'fail', 'switch'] as const) {
  test(`legacy history does not wait for optional presentation or retry failed pages: ${mode}`, async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    let jobs = 0,
      retired = 0;
    const page = Promise.withResolvers<void>();
    const id = `legacy-${mode}`;
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      value: class {
        onerror?: () => void;
        postMessage() {
          jobs++;
          if (mode === 'fail') this.onerror?.();
        }
        terminate() {
          retired++;
        }
      },
    });
    const reader = new NativeHistory(
      {
        async request(request) {
          if (request.method !== 'messages') return null;
          if (request.sessionId === 'replacement')
            return { messages: [], highWaterSeq: '1', nextAfterSeq: null };
          const offset = Number(request.afterSeq);
          if (offset === 200 && mode === 'switch') await page.promise;
          const messages = Array.from({ length: Math.min(200, 600 - offset) }, (_, i) => ({
            id: String(offset + i),
            sessionId: id,
            seq: String(offset + i + 1),
            role: 'user' as const,
            runId: 'r',
            status: 'complete' as const,
            content: 'saved',
          }));
          return {
            messages,
            highWaterSeq: '601',
            nextAfterSeq: offset + messages.length === 600 ? null : messages.at(-1)!.seq,
          };
        },
      } as NativeBridge,
      () => {},
      true,
    );
    try {
      reader.select(1, selection(id, '601'));
      await until(() => jobs > 0);
      if (mode === 'switch') {
        reader.select(1, selection('replacement', '1'));
        page.resolve();
      }
      const deadline = Date.now() + 500;
      await until(() => reader.state.phase === 'complete' || Date.now() > deadline);
      expect(reader.state.phase).toBe('complete');
      expect(reader.state.messages.length).toBe(mode === 'switch' ? 0 : 600);
      expect(jobs).toBe(1);
      expect(retired).toBeGreaterThan(0);
    } finally {
      page.resolve();
      reader.dispose();
      if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor);
      else Reflect.deleteProperty(globalThis, 'Worker');
    }
  });
}
