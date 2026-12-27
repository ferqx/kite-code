import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { ClientError, type Message } from '@kite-ai/client';
import { JSDOM } from 'jsdom';
import { act, useEffect, useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import type { NativeBackgroundChild } from '../../src/background-bridge';
import type { NativeBridge, NativeSelection } from '../../src/native-bridge';
import { NativeChildDetail } from '../../src/native-child-detail';
import { useNativeEnvironment } from '../../src/native-environment';
import { backgroundItem } from '../background-item.fixture';
import { prepareDesktopDom } from '../native-page-dom.fixture';

test('sibling-only directory reads preserve each cached child and resume its own cursor', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  let rejectedDeltas = 0;
  const facts = [1, 2].map((index): NativeBackgroundChild => {
    const item = backgroundItem(index, true);
    const sessionId = `child-${index}`;
    const runId = `run-${index}`;
    item.execution.childSessionId = sessionId;
    const session = { ...item.childSession!, id: sessionId, nextSeq: '2' };
    item.childSession = session;
    item.childRun = { ...item.childRun!, id: runId, sessionId };
    return {
      item,
      session,
      upperSeq: '2',
      historyCursor: String(index * 10),
      messages: [
        {
          id: `assignment-${index}`,
          seq: '1',
          sessionId,
          runId,
          role: 'user',
          status: 'complete',
          content: `Assignment ${index}`,
        },
        {
          id: `reply-${index}`,
          seq: '2',
          sessionId,
          runId,
          role: 'assistant',
          status: 'incomplete',
          content: `Reply ${index}`,
        },
      ],
      modelOutputs: [],
      presentation: { runs: [], executions: [], tools: [] },
    };
  });
  const reading = { rootSessionId: 'root', storeId: 'store', viewSelection: 1 };
  const releaseDelta = Promise.withResolvers<void>();
  const earlier: string[] = [];
  const verified: string[] = [];
  const previews: string[] = [];
  const cursors: string[] = [];
  let selected = 0;
  let returning = false;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open') {
        const index = selected;
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          storeId: 'store',
          rootSessionId: 'root',
          readId: request.readId,
          observationId: index + 1,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [facts[index]!.item],
        };
      }
      if (request.method !== 'background.child.open') return null;
      const index = facts.findIndex(({ item }) => item.execution.id === request.executionId);
      const original = facts[index]!;
      let body = original;
      if (request.preview) {
        if (request.earlier) earlier.push(request.earlier.beforeSeq);
        else previews.push(original.session.id);
        body = {
          ...original,
          preview: true,
          beforeSeq: index === 0 && !request.earlier ? '2' : null,
          messages:
            index !== 0
              ? original.messages
              : request.earlier
                ? original.messages.slice(0, 1)
                : original.messages.slice(1),
          presentation: { ...original.presentation!, window: true },
        };
      } else if (request.changes) {
        if (index === 1 && ++rejectedDeltas <= 2) throw new Error('background_child_invalid');
        const after = request.changes.afterCursor;
        const advance = returning && after === '10' && index === 0;
        if (advance) {
          cursors.push(after);
          await releaseDelta.promise;
        }
        body = {
          ...original,
          historyCursor: advance ? '11' : after,
          changes: { afterCursor: after, upperCursor: advance ? '11' : after, removedIds: [] },
          messages: advance ? [{ ...original.messages[1]!, content: 'Reply 1 while away' }] : [],
        };
      } else if (request.cursor) {
        const afterSeq = request.cursor.afterSeq;
        verified.push(afterSeq);
        body = {
          ...original,
          afterSeq,
          messages: original.messages.filter((message) => BigInt(message.seq) > BigInt(afterSeq)),
        };
      }
      const bytes = new TextEncoder().encode(JSON.stringify(body));
      return {
        kind: 'background.child.opened',
        ...reading,
        viewGeneration: 1,
        readId: request.readId,
        observationId: index + 1,
        executionId: request.executionId,
        childSessionId: original.session.id,
        childRunId: original.item.childRun!.id,
        wireBytes: String(bytes.length),
        wireHash: createHash('sha256').update(bytes).digest('hex'),
        inlineWire: bytes.buffer,
      };
    },
  };
  let environment!: ReturnType<typeof useNativeEnvironment>;
  function Harness({ index }: { index: number }) {
    const { session, item } = facts[index]!;
    environment = useNativeEnvironment({
      bridge,
      generation: 1,
      revision: 1,
      unavailable: false,
      childReading: reading,
      childDisplay: reading,
      onChanged: async () => {},
    });
    const current = useRef(environment);
    current.current = environment;
    useEffect(
      () => current.current.openChild(session.id, item.execution.id),
      [session.id, item.execution.id],
    );
    const detail = environment.childForTab(session.id, item.execution.id);
    return <output>{detail?.facts?.messages.at(-1)?.content}</output>;
  }
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++)
      await act(async () => {
        await Bun.sleep(10);
      });
    expect(condition()).toBe(true);
  };
  const shown = () => dom.window.document.querySelector('output')?.textContent;
  try {
    await act(async () => root.render(<Harness index={0} />));
    await until(() => shown() === 'Reply 1' && environment.child?.loading === false);
    expect(earlier).toEqual([]);
    expect([...new Set(verified)]).toEqual(['1']);
    expect(environment.child?.facts?.historyStart).toBe('unconfirmed');
    await act(async () => {
      const request = () =>
        environment.setChildOpeningNeedsHistory('child-1', facts[0]!.item.execution.id, true);
      request();
      request();
    });
    await until(() => environment.child?.facts?.historyStart === 'included');
    expect(earlier).toEqual(['2']);
    expect(environment.child?.facts?.messages).toEqual(facts[0]!.messages);
    selected = 1;
    await act(async () => root.render(<Harness index={1} />));
    await until(() => shown() === 'Reply 2' && environment.child?.loading === false);
    // A rejected delta is covered by the full read, with no immediate retry.
    await until(() => rejectedDeltas > 0 && !environment.child?.loading);
    expect(rejectedDeltas).toBe(1);
    selected = 0;
    returning = true;
    await act(async () => root.render(<Harness index={0} />));
    expect(shown()).toBe('Reply 1');
    await until(() => cursors.length > 0);
    expect(cursors).toEqual(['10']);
    expect(previews).toEqual(['child-1', 'child-2']);
    await act(async () => releaseDelta.resolve());
    await until(() => shown() === 'Reply 1 while away');
    expect(previews).toEqual(['child-1', 'child-2']);
  } finally {
    releaseDelta.resolve();
    await act(async () => root.unmount());
    restoreLayout();
    for (const [key, descriptor] of prior)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  }
});

test('an exact child opens during parent re-selection and keeps cursor updates through older reads', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  const initialText = 'Original cached reply';
  const input: Message = {
    id: 'saved-assignment',
    sessionId: 'child',
    runId: item.childRun!.id,
    seq: '1',
    role: 'user',
    status: 'complete',
    content: 'Original assigned work',
  };
  const reply: Message = {
    id: 'stream-reply',
    sessionId: 'child',
    runId: item.childRun!.id,
    seq: '2',
    role: 'assistant',
    status: 'incomplete',
    content: initialText,
  };
  const baseline: NativeBackgroundChild = {
    item,
    session: item.childSession!,
    upperSeq: '2',
    historyCursor: '10',
    messages: [input, reply],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  const firstChanges = Promise.withResolvers<void>();
  const slowHistory = Promise.withResolvers<void>();
  const recalibration = Promise.withResolvers<void>();
  const wire = new Map<string, Buffer>();
  const cursors: string[] = [];
  let latest = '11';
  let fullReads = 0;
  let previews = 0;
  let parentReady = false;
  let childConnected = true;
  let historyEpoch = 0;
  let expireCursor: string | undefined;
  const prefix = (cursor: string) => ({ ...reply, content: `Verified live prefix ${cursor}` });
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open') {
        expect(parentReady).toBe(true);
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        };
      }
      if (request.method === 'background.child.open') {
        let body: NativeBackgroundChild;
        if (request.preview) {
          previews++;
          expect(request.target).toEqual({
            rootSessionId: 'root',
            viewSelection: 1,
            childSessionId: 'child',
          });
          body = {
            ...baseline,
            preview: true,
            beforeSeq: null,
            presentation: {
              ...baseline.presentation!,
              window: true,
              dispatchModel: {
                runId: item.childRun!.id,
                name: 'child-model',
                reasoningEffort: 'low',
              },
            },
          };
        } else if (request.changes) {
          expect(request.observationId).toBeUndefined();
          expect(request.target).toEqual({
            rootSessionId: 'root',
            viewSelection: 1,
            childSessionId: 'child',
          });
          const afterCursor = request.changes.afterCursor;
          cursors.push(afterCursor);
          if (afterCursor === expireCursor) throw new ClientError('cursor_expired');
          if (parentReady) await firstChanges.promise;
          body = {
            ...baseline,
            historyCursor: latest,
            changes: { afterCursor, upperCursor: latest, removedIds: [] },
            messages: [prefix(latest)],
          };
        } else {
          if (++fullReads > 1) await slowHistory.promise;
          body = {
            ...baseline,
            historyCursor: '11',
            messages: [input, prefix('11')],
            ...(request.cursor ? { afterSeq: '0' } : {}),
          };
          if (expireCursor) {
            await recalibration.promise;
            body = {
              ...baseline,
              historyCursor: '14',
              messages: [input, prefix('14')],
            };
          }
        }
        const bytes = Buffer.from(JSON.stringify(body));
        wire.set(request.readId, bytes);
        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          observationId: 1,
          readId: request.readId,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const bytes = wire.get(request.readId)!;
        const chunk = bytes.subarray(request.offset, request.offset + request.limit);
        const nextOffset = request.offset + chunk.length;
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: request.offset,
          nextOffset,
          eof: nextOffset === bytes.length,
          data: chunk.toString('base64'),
        };
      }
      if (request.method === 'background.child.close') wire.delete(request.readId);
      return null;
    },
  };
  let environment!: ReturnType<typeof useNativeEnvironment>;
  function Harness() {
    environment = useNativeEnvironment({
      bridge,
      generation: 1,
      revision: 1,
      historyEpoch,
      unavailable: !parentReady,
      connectionInterrupted: !childConnected,
      childDisplay: { rootSessionId: 'root', storeId: 'store' },
      childReading: childConnected
        ? { rootSessionId: 'root', storeId: 'store', viewSelection: 1 }
        : undefined,
      onChanged: async () => {},
      selection: parentReady
        ? ({
            viewGeneration: 1,
            viewSelection: 1,
            storeId: 'store',
            session: item.rootSession,
            canReadHistoryPreviews: true,
            runs: [],
            executions: [],
            interactions: [],
            interactionsAfterId: null,
          } as unknown as NativeSelection)
        : undefined,
    });
    return (
      <NativeChildDetail
        child={environment.child}
        generation={1}
        storeId="store"
        sessionId="child"
        executionId={item.execution.id}
        readActive
        onTitleChange={() => {}}
      />
    );
  }
  async function until(condition: () => boolean) {
    for (let i = 0; i < 100 && !condition(); i++)
      await act(async () => {
        await Bun.sleep(10);
      });
    expect(condition()).toBe(true);
  }
  const row = () => dom.window.document.querySelector('article[data-message-id="stream-reply"]');
  const model = () => dom.window.document.querySelector('.native-child-model');
  const userRow = () =>
    dom.window.document.querySelector('article[data-message-id="saved-assignment"]');
  const open = () => environment.openChild('child', item.execution.id);
  const announce = () =>
    act(async () =>
      environment.advanceChild({
        kind: 'messages.changed',
        generation: 1,
        storeId: 'store',
        sessionId: 'child',
        viewSelection: 1,
        historyEpoch,
        cursor: latest,
      }),
    );
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => open());
    await until(
      () =>
        userRow()?.textContent?.includes(input.content) === true &&
        row()?.textContent?.includes('prefix 11') === true,
    );
    expect(cursors).toEqual(['10']);
    expect(previews).toBe(1);
    expect(fullReads).toBe(0);
    const initialModel = model();
    expect(initialModel?.textContent).toBe('child-model·轻度');
    const initialInput = userRow();
    parentReady = true;
    await act(async () => root.render(<Harness />));
    await until(() => environment.child?.loading === false);
    await until(() => environment.approvalOwners.some(({ sessionId }) => sessionId === 'child'));
    expect(fullReads).toBe(1);
    expect(model()).toBe(initialModel);
    expect(userRow()).toBe(initialInput);
    latest = '12';
    await act(async () => environment.closeChild());
    await act(async () => open());
    expect(row()?.textContent).toContain('prefix 11');
    const cachedModel = model();
    expect(cachedModel?.textContent).toBe('child-model·轻度');
    const cachedRow = row();
    const cachedInput = userRow();
    expect(cachedInput?.textContent).toContain(input.content);
    await until(() => cursors.length === 2 && fullReads === 2);
    await act(async () => firstChanges.resolve());
    await until(() => row()?.textContent?.includes('prefix 12') === true);
    expect(environment.child?.loading).toBe(true);
    latest = '13';
    await announce();
    await until(() => row()?.textContent?.includes('prefix 13') === true);
    expect(cursors).toEqual(['10', '11', '12']);
    expect(row()).toBe(cachedRow);
    expect(userRow()).toBe(cachedInput);
    await act(async () => slowHistory.resolve());
    await until(() => environment.child?.loading === false);
    expect(row()).toBe(cachedRow);
    expect(row()?.textContent).toContain('prefix 13');
    expect(userRow()).toBe(cachedInput);
    expect(environment.child?.facts?.historyCursor).toBe('13');

    expireCursor = '13';
    latest = '15';
    await announce();
    await until(() => fullReads === 3);
    expect(row()?.textContent).toContain('prefix 13');
    expect(userRow()).toBe(cachedInput);
    await act(async () => recalibration.resolve());
    await until(() => row()?.textContent?.includes('prefix 15') === true);
    expect(cursors).toEqual(['10', '11', '12', '13', '14']);
    expect(row()).toBe(cachedRow);
    expect(userRow()).toBe(cachedInput);

    parentReady = false;
    childConnected = false;
    historyEpoch++;
    await act(async () => root.render(<Harness />));
    expect(row()).toBe(cachedRow);
    expect(userRow()).toBe(cachedInput);
    childConnected = true;
    historyEpoch++;
    latest = '16';
    await act(async () => root.render(<Harness />));
    await act(async () => open());
    await until(() => row()?.textContent?.includes('prefix 16') === true);
    expect(cursors.at(-1)).toBe('15');
    expect(model()).toBe(cachedModel);
    expect(previews).toBe(1);
    expect(fullReads).toBe(3);
    expect(row()).toBe(cachedRow);
    expect(userRow()).toBe(cachedInput);
  } finally {
    firstChanges.resolve();
    slowHistory.resolve();
    recalibration.resolve();
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('a failed first child read recovers the exact dispatch without inserting an error or a retry', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  const later = backgroundItem(2, true);
  later.childRun!.id = 'later-child-run';
  const facts = {
    item,
    session: item.childSession,
    upperSeq: '0',
    messages: [],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  const bytes = Buffer.from(JSON.stringify(facts));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opens = 0;
  let directoryOpens = 0;
  const directoryResult = Promise.withResolvers<void>();
  const targets: string[] = [];
  const closed: string[] = [];
  let retriedReadId = '';
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open') {
        directoryOpens++;
        await directoryResult.promise;
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 2,
          total: 2,
          complete: true,
          entries: [item, later],
        };
      }
      if (request.method === 'background.child.open') {
        targets.push(request.executionId);
        opens++;
        if (opens === 1) throw Error('fixture_child_read_failed');
        retriedReadId = request.readId;
        await held;
        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          rootSessionId: 'root',
          viewSelection: 1,
          storeId: 'store',
          observationId: 1,
          readId: request.readId,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const chunk = bytes.subarray(request.offset, request.offset + request.limit);
        const nextOffset = request.offset + chunk.length;
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: request.offset,
          nextOffset,
          eof: nextOffset === bytes.length,
          data: chunk.toString('base64'),
        };
      }
      if (request.method === 'background.child.close') closed.push(request.readId);
      return null;
    },
  };
  let environment!: ReturnType<typeof useNativeEnvironment>;
  const pendingFrames: { busy: string | null; alert: boolean; retry: boolean; welcome: boolean }[] =
    [];
  function Harness() {
    environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection: {
        viewGeneration: 1,
        viewSelection: 1,
        storeId: 'store',
        session: item.rootSession,
        runs: [],
        executions: [],
        interactions: [],
        interactionsAfterId: null,
      } as unknown as NativeSelection,
      revision: 1,
      holdDirectory: true,
      unavailable: false,
      onChanged: async () => {},
    });
    useLayoutEffect(() => {
      if (!environment.child?.facts)
        pendingFrames.push({
          busy:
            dom.window.document
              .querySelector('[aria-label="会话消息"]')
              ?.getAttribute('aria-busy') ?? null,
          alert: !!dom.window.document.querySelector('.native-child-detail [role="alert"]'),
          retry: (dom.window.document.body.textContent ?? '').includes('重新读取'),
          welcome: !!dom.window.document.querySelector('.welcome'),
        });
    });
    return (
      <NativeChildDetail
        child={environment.child}
        generation={1}
        storeId="store"
        sessionId="child"
        executionId={item.execution.id}
        readActive
        onTitleChange={() => {}}
      />
    );
  }
  const wait = async (milliseconds: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
    });
  try {
    await act(async () => root.render(<Harness />));
    expect(directoryOpens).toBe(0);
    expect(dom.window.document.querySelector('[aria-label="正在加载聊天"]')).not.toBeNull();
    await act(async () => environment.openChild('child', item.execution.id));
    expect(environment.child?.error).toBe('fixture_child_read_failed');
    expect(directoryOpens).toBe(1);
    expect(dom.window.document.querySelector('.native-child-detail [role="alert"]')).toBeNull();
    expect(dom.window.document.querySelector('.welcome')).toBeNull();
    expect(dom.window.document.querySelector('[aria-label="正在加载聊天"]')).toBeNull();
    expect(opens).toBe(1);
    await wait(300);
    expect(opens).toBe(2);
    expect(targets).toEqual([item.execution.id, item.execution.id]);
    expect(environment.child?.loading).toBe(true);
    // The next timer fires after 1000 ms while the exact retry is still held.
    await wait(1250);
    expect(opens).toBe(2);
    expect(closed).not.toContain(retriedReadId);
    expect(dom.window.document.querySelector('.native-child-detail [role="alert"]')).toBeNull();
    expect(dom.window.document.querySelector('.welcome')).toBeNull();
    await act(async () => release());
    await wait(20);
    expect(environment.child?.loading).toBe(false);
    expect(environment.child?.error).toBeUndefined();
    expect(environment.child?.facts?.session.id).toBe('child');
    // Only a successfully verified empty log can admit the empty-history state.
    expect(
      dom.window.document.querySelector('[aria-label="会话消息"]')?.getAttribute('aria-busy'),
    ).toBe('false');
    expect(dom.window.document.querySelector('.welcome')).not.toBeNull();
    expect(pendingFrames.length).toBeGreaterThan(2);
    expect(pendingFrames.some((frame) => frame.busy === 'true')).toBe(true);
    expect(pendingFrames.every((frame) => !frame.alert && !frame.retry && !frame.welcome)).toBe(
      true,
    );
    await wait(1100);
    expect(opens).toBe(2);
    expect(dom.window.document.body.textContent).not.toContain('fixture_child_read_failed');
  } finally {
    release();
    directoryResult.resolve();
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('automatic child retries retain verified messages through repeated child and directory failures', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const frames: string[] = [];
  let sawTranscript = false;
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const item = backgroundItem(1, true);
  const facts = {
    item,
    session: item.childSession,
    upperSeq: '1',
    messages: [
      {
        id: 'child-message',
        sessionId: 'child',
        seq: '1',
        role: 'assistant',
        status: 'incomplete',
        runId: item.childRun!.id,
        content: 'Saved child progress',
      },
    ],
    modelOutputs: [],
    presentation: { runs: [], tools: [], executions: [] },
  };
  const bytes = Buffer.from(JSON.stringify(facts));
  let opens = 0;
  let revision = 1;
  let directoryFail = false;
  let childFail = false;
  let directoryReads = 0;
  const bridge: NativeBridge = {
    watch: () => () => {},
    async request(request) {
      if (request.method === 'background.open') {
        directoryReads++;
        if (directoryFail) throw Error('directory_offline');
        return {
          kind: 'background.page',
          viewGeneration: 1,
          viewSelection: 1,
          rootSessionId: 'root',
          storeId: 'store',
          readId: request.readId,
          observationId: 1,
          startIndex: 0,
          nextIndex: 1,
          total: 1,
          complete: true,
          entries: [item],
        };
      }
      if (request.method === 'background.child.open') {
        opens++;
        if (childFail) throw Error('fixture_child_read_failed');

        return {
          kind: 'background.child.opened',
          viewGeneration: 1,
          rootSessionId: 'root',
          viewSelection: 1,
          storeId: 'store',
          observationId: 1,
          readId: request.readId,
          executionId: item.execution.id,
          childSessionId: item.childSession!.id,
          childRunId: item.childRun!.id,
          wireBytes: String(bytes.length),
          wireHash: createHash('sha256').update(bytes).digest('hex'),
        };
      }
      if (request.method === 'background.child.read') {
        const chunk = bytes.subarray(request.offset, request.offset + request.limit);
        const nextOffset = request.offset + chunk.length;
        return {
          kind: 'background.child.chunk',
          readId: request.readId,
          offset: request.offset,
          nextOffset,
          eof: nextOffset === bytes.length,
          data: chunk.toString('base64'),
        };
      }
      return null;
    },
  };
  let environment!: ReturnType<typeof useNativeEnvironment>;
  function Harness() {
    environment = useNativeEnvironment({
      bridge,
      generation: 1,
      selection: {
        viewGeneration: 1,
        viewSelection: 1,
        storeId: 'store',
        session: item.rootSession,
        runs: [],
        executions: [],
        interactions: [],
        interactionsAfterId: null,
      } as unknown as NativeSelection,
      revision,
      unavailable: false,
      onChanged: async () => {},
    });
    useLayoutEffect(() => {
      const text = dom.window.document.body.textContent ?? '';
      if (text.includes('Saved child progress')) sawTranscript = true;
      if (sawTranscript) frames.push(text);
    });
    return (
      <NativeChildDetail
        child={environment.child}
        generation={1}
        storeId="store"
        sessionId="child"
        executionId={item.execution.id}
        readActive
        onTitleChange={() => {}}
      />
    );
  }
  const wait = async (milliseconds: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
    });
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => environment.openChild('child', item.execution.id));
    await wait(30);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    expect(environment.child?.facts?.session.id).toBe('child');
    const savedMessage = dom.window.document.querySelector('[data-message-id="child-message"]');
    expect(savedMessage).not.toBeNull();
    childFail = true;
    revision++;
    await act(async () => root.render(<Harness />));
    expect(environment.child?.error).toBe('fixture_child_read_failed');
    expect(environment.child?.facts?.session.id).toBe('child');
    expect(dom.window.document.querySelector('[data-message-id="child-message"]')).toBe(
      savedMessage,
    );
    expect(dom.window.document.querySelector('.native-child-detail [role="alert"]')).toBeNull();
    directoryFail = true;
    revision++;
    await act(async () => root.render(<Harness />));
    expect(environment.child?.facts?.session.id).toBe('child');
    await wait(400);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    expect(environment.child?.error).toBe('fixture_child_read_failed');
    const reads = directoryReads;
    await wait(1200);
    expect(directoryReads).toBeGreaterThan(reads);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    directoryFail = false;
    childFail = false;
    const deadline = Date.now() + 5000;
    while (environment.child?.error && Date.now() < deadline) await wait(25);
    expect(environment.child?.error).toBeUndefined();
    expect(environment.child?.loading).toBe(false);
    expect(environment.child?.facts?.messages[0]?.content).toBe('Saved child progress');
    expect(opens).toBeGreaterThan(2);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames.every((text) => text.includes('Saved child progress'))).toBe(true);
    expect(frames.every((text) => !/无法读取子 Agent 记录|记录刷新失败|重新读取/.test(text))).toBe(
      true,
    );
    expect(dom.window.document.body.textContent).toContain('Saved child progress');
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}, 10000);

test('child live Shell commands keep the same expanded row through fresh snapshots and the exact receipt handoff', async () => {
  const dom = new JSDOM('<div id="root"/>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const item = backgroundItem(1, true);
  const execution = {
    ...item.execution,
    id: 'live-shell',
    sessionId: 'child',
    runId: item.childRun!.id,
    kind: 'tool' as const,
    definitionId: 'shell.execute',
  };
  const command = 'printf "%s" "雪🙂"\n# exact live command';
  const liveFact = {
    messageId: 'native-execution:live-shell',
    executionId: execution.id,
    definitionId: execution.definitionId,
    definitionVersion: '1',
    status: execution.status,
    resultRevision: execution.resultRevision,
    inputSource: {
      storeId: 'store',
      sessionId: 'child',
      runId: item.childRun!.id,
      toolCallId: 'original-call',
    },
    shellInput: {
      operation: 'execute' as const,
      shellId: 'original-shell',
      command,
      commandOffset: 0,
      commandNextOffset: null,
    },
  };
  let facts: NativeBackgroundChild = {
    item,
    session: item.childSession!,
    upperSeq: '0',
    messages: [],
    modelOutputs: [],
    presentation: {
      runs: [item.childRun!],
      tools: [],
      executions: [execution],
      liveTools: [liveFact],
    },
  };
  const writes: string[] = [];
  const render = () =>
    act(async () =>
      root.render(
        <NativeChildDetail
          child={{
            scope: 'fixture',
            sessionId: 'child',
            executionId: item.execution.id,
            loading: false,
            facts,
          }}
          generation={1}
          storeId="store"
          sessionId="child"
          executionId={item.execution.id}
          readActive
          onTitleChange={() => {}}
          writeClipboardText={async (text) => {
            writes.push(text);
          }}
        />,
      ),
    );
  try {
    await render();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('.shell-activity button.tool-activity-summary')!
        .click(),
    );
    let row = host.querySelector<HTMLElement>('.shell-activity')!;
    expect(row).not.toBeNull();
    const commandNode = row.querySelector('.shell-command-text')!;
    expect(commandNode.textContent).toBe(command);
    expect(row.querySelector('.shell-command-block')?.getAttribute('data-preview')).toBeNull();
    await act(async () =>
      row.querySelector<HTMLButtonElement>('[data-slot="code-block-copy-button"]')!.click(),
    );
    expect(writes).toEqual([command]);
    expect(host.textContent).not.toContain('命令执行成功');

    facts = { ...facts, presentation: { ...facts.presentation!, liveTools: [{ ...liveFact }] } };
    await render();
    expect(host.querySelector('.shell-activity') === row).toBe(true);
    expect(row.querySelector('.shell-command-text') === commandNode).toBe(true);

    facts = { ...facts, presentation: { ...facts.presentation!, liveTools: [] } };
    await render();
    expect(host.querySelector('.shell-activity') === null).toBe(true);
    expect(host.querySelector('[data-slot="code-block-copy-button"]') === null).toBe(true);

    const preview = `${command}…`;
    facts = {
      ...facts,
      presentation: {
        ...facts.presentation!,
        liveTools: [
          {
            ...liveFact,
            target: preview,
            shellInput: { operation: 'execute', shellId: 'original-shell' },
          },
        ],
      },
    };
    await render();
    row = host.querySelector('.shell-activity')!;
    expect(row.querySelector('.shell-command-text')?.textContent).toBe(preview);
    expect(row.querySelector('.shell-command-preview-label')?.textContent).toContain('命令摘要');
    expect(row.querySelector('[data-slot="code-block-copy-button"]')).toBeNull();

    const previewNode = row.querySelector('.shell-command-text')!;
    const receipt: Message = {
      id: 'saved-receipt',
      sessionId: 'child',
      runId: item.childRun!.id,
      seq: '1',
      role: 'tool',
      status: 'complete',
      content: 'original saved Tool receipt',
      sourceIds: [execution.id],
      toolCallId: 'original-call',
    };
    facts = {
      ...facts,
      upperSeq: '1',
      messages: [receipt],
      presentation: {
        ...facts.presentation!,
        tools: [{ ...liveFact, messageId: receipt.id, status: 'succeeded', resultRevision: '1' }],
        executions: [{ ...execution, status: 'succeeded', resultRevision: '1' }],
        liveTools: [],
      },
    };
    await render();
    expect(host.querySelectorAll('.shell-activity')).toHaveLength(1);
    expect(host.querySelector('.shell-activity') === row).toBe(true);
    expect(row.querySelector('.shell-command-text') === previewNode).toBe(true);
    expect(previewNode.textContent).toBe(command);
    expect(row.textContent).toContain('original saved Tool receipt');
    expect(row.querySelector('[data-slot="code-block-copy-button"]')).not.toBeNull();
    expect(writes).toEqual([command]);
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('retained child history freezes at its last observation and a reopened timeout keeps its reason', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const restoreLayout = prepareDesktopDom(dom);
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const prior = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const item = backgroundItem(1, true);
  const original = item.childRun!;
  const createdAt = Date.now() - 59 * 60000;
  const deadlineAt = createdAt + 30 * 60000;
  const observedAt = createdAt + 40000;
  const active = { ...original, createdAt, deadlineAt };
  const stopped = {
    ...active,
    status: 'cancelled' as const,
    isActive: false,
    finishedAt: deadlineAt + 10000,
    reason: 'child_deadline_exceeded',
  };
  const messages: Message[] = [
    {
      id: 'child-assignment',
      sessionId: 'child',
      runId: original.id,
      seq: '1',
      role: 'user',
      status: 'complete',
      content: 'Review the proposal',
    },
    {
      id: 'child-progress',
      sessionId: 'child',
      runId: original.id,
      seq: '2',
      role: 'assistant',
      status: 'incomplete',
      content: 'Saved progress',
    },
  ];
  const render = (run: typeof active, loading: boolean) =>
    act(async () =>
      root.render(
        <NativeChildDetail
          child={{
            scope: 'fixture',
            sessionId: 'child',
            executionId: item.execution.id,
            loading,
            observedAt,
            facts: {
              item: { ...item, childRun: run },
              session: item.childSession!,
              upperSeq: '2',
              messages,
              modelOutputs: [],
              presentation: { runs: [run], tools: [], executions: [] },
            },
          }}
          generation={1}
          storeId="store"
          sessionId="child"
          executionId={item.execution.id}
          readActive
          onTitleChange={() => {}}
        />,
      ),
    );
  try {
    await render(active, true);
    const clock = () => host.querySelector('.agent-turn-running')?.textContent;
    const shimmer = () => host.querySelector('.agent-turn-running [class~="motion-safe:shimmer"]');
    expect(clock()).toBe('进行中 40 秒');
    expect(shimmer()).toBeNull();
    expect(host.textContent).toContain('Saved progress');
    await render(active, false);
    expect(clock()).toBe('进行中 30 分 0 秒');
    expect(shimmer()).toBeNull();
    await render(stopped, false);
    expect(clock()).toBeUndefined();
    expect(host.textContent).toContain('子 Agent 达到 30 分钟执行时限，已停止');
    expect(host.textContent).not.toContain('你已停止');
    expect(host.textContent).toContain('用时 30 分 10 秒');
  } finally {
    await act(async () => root.unmount());
    restoreLayout();
    dom.window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
