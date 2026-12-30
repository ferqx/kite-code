import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import type { Message as DisplayMessage } from '@kite-ai/ui/desktop';
import { act } from 'react';
import { NativeTranscriptDisplay } from '../../src/native-transcript-display';
import {
  elapsedTrigger,
  expectInitialStructurePending,
  expectReadableDuringMetadata,
  final,
  fixture,
  planMarkdown,
  raw,
  summary,
} from './native-history-presentation-dom.fixture';

test('an interrupted assistant reply stays readable without a redundant display label', async () => {
  const f = fixture(false, false, false, { interruptedReply: 'alone' });
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes(final));
    const reply = f.host.querySelector(
      '.message.assistant[data-message-id="partial_interrupted-model"]',
    );
    expect(reply?.textContent).toContain(final);
    expect(reply?.getAttribute('aria-label')).toBeTruthy();
    expect(f.host.textContent).not.toContain('已中断的回复片段');
  } finally {
    await f.close();
  }
});

for (const scenario of ['empty', 'ordinary', 'unrelated', 'resumed', 'retried'] as const)
  test(`interrupted text and later attempt remain scoped in the Desktop activity: ${scenario}`, async () => {
    const f = fixture(false, false, false, { interruptedReply: scenario });
    const prefix = '.message.assistant[data-message-id="partial_interrupted-model"]';
    const folds = scenario === 'resumed' || scenario === 'retried';
    const verify = async () => {
      await f.release('runs');
      await f.release('tools');
      await f.until(() => !!f.host.querySelector('.agent-turn-summary'));
      const selector = `${prefix}`;
      if (folds) {
        expect(f.host.querySelector(selector)).toBeNull();
        const disclosure = f.host.querySelector<HTMLButtonElement>('button.agent-turn-summary');
        expect(disclosure?.getAttribute('aria-expanded')).toBe('false');
        await act(async () => disclosure!.click());
        await f.until(() => !!f.host.querySelector(selector));
        expect(f.host.querySelector(selector)?.closest('.agent-turn-content')).toBeTruthy();
        expect(f.host.querySelectorAll(selector)).toHaveLength(1);
        expect(f.host.querySelector('.agent-turn-final')?.textContent).toContain(
          '确认后的新回复。',
        );
        expect(f.host.querySelector('.agent-turn-final')?.textContent).not.toContain(final);
        await act(async () => disclosure!.click());
      } else {
        await f.until(() => !!f.host.querySelector(selector));
        expect(f.host.querySelector(selector)?.closest('.agent-turn-content')).toBeNull();
      }
    };
    try {
      await f.render();
      await verify();
      if (folds) {
        await f.select('Other session');
        await f.until(() => !!f.host.textContent?.includes('Other ready'));
        await f.select('Original');
        await verify();
      }
    } finally {
      await f.close();
    }
  });

test('the same Run keeps new streaming prose outside the old interrupted activity', async () => {
  const f = fixture(false, false, false, { interruptedReply: 'live' });
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    const old = () => f.host.querySelector('[data-message-id="partial_interrupted-model"]');
    const current = () => f.host.querySelector('[data-message-id="partial_replacement-model"]');
    await f.until(() => !!current() && !old());
    expect(f.host.textContent).not.toContain(final);
    expect(current()?.textContent).toContain('确认后的新回复。');
    expect(current()?.closest('.agent-turn-content')).toBeNull();
  } finally {
    await f.close();
  }
});

for (const scenario of ['retrying', 'cancelled-retries'] as const)
  test(`only the newest of six interrupted responses is visible during ${scenario} and after reopening`, async () => {
    const f = fixture(false, false, false, { interruptedReply: scenario });
    const verify = async () => {
      expect(f.host.textContent).not.toMatch(/第[1-5]份回答/);
      await f.release('runs');
      await f.release('tools');
      await f.until(() => !!f.host.textContent?.includes('第6份回答'));
      expect(f.host.textContent?.match(/第[1-6]份回答/g)).toEqual(['第6份回答']);
    };
    try {
      await f.render();
      await verify();
      await f.select('Other session');
      await f.until(() => !!f.host.textContent?.includes('Other ready'));
      await f.select('Original');
      await verify();
    } finally {
      await f.close();
    }
  });

test('message file failures use the current conversation Toast and retire old file feedback after revisiting', async () => {
  const finish: ((error: Error) => void)[] = [];
  const f = fixture(false, false, false, {
    openMessageFile: () => new Promise((_resolve, reject) => finish.push(reject)),
  });
  const link = (text: string) =>
    [...f.host.querySelectorAll<HTMLElement>('.agent-turn-final .file-link')].find(
      (button) =>
        button.textContent?.trim() === text && button.getAttribute('aria-disabled') !== 'true',
    );
  const toast = () => document.querySelector<HTMLElement>('.native-toast-card');
  const opens = () => f.requests.filter((request) => request.method === 'messageFile.open');
  const click = async (text: string) => {
    await f.until(() => !!link(text));
    await act(async () => link(text)!.click());
  };
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await click('缺失文件');
    expect(toast()).toBeNull();
    expect(opens()).toEqual([
      {
        method: 'messageFile.open',
        generation: 1,
        historyEpoch: 0,
        viewSelection: expect.any(Number),
        messageId: 'final',
        path: 'missing.txt',
        editor: 'auto',
      },
    ]);
    await act(async () => finish.shift()!(Error('file_editor_target_unavailable')));
    expect(toast()?.textContent).toContain('无法打开文件，请确认文件仍存在且可读取。');
    expect(f.host.querySelector('.native-file-preview')).toBeNull();
    await act(async () =>
      toast()!.querySelector<HTMLButtonElement>('[aria-label="关闭提示"]')!.click(),
    );

    await click('缺失文件');
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!link('缺失文件'));
    await act(async () => finish.shift()!(Error('file_editor_target_unavailable')));
    expect(toast()).toBeNull();

    await click('代码文件（第 28 行）');
    expect(opens()).toHaveLength(3);
    expect(opens()[2]).toMatchObject({ messageId: 'final', path: 'src/main.ts', line: 28 });
    expect(opens()[2]!.viewSelection).not.toBe(opens()[1]!.viewSelection);
    await act(async () =>
      finish.shift()!(
        Object.assign(Error('fixture editor error'), { code: 'file_editor_open_failed' }),
      ),
    );
    expect(toast()?.textContent).toContain('所选应用未能打开文件，请检查应用或在常规设置中更换。');
    expect(f.host.querySelector('.native-file-preview')).toBeNull();
    expect(opens()).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test('a matched reply link opens the same output target once and ignores stale admissions', async () => {
  const target = {
    storeId: 'store',
    sessionId: 'root',
    fileId: 'delivery-file',
    locator: { kind: 'delivery' as const, key: 'delivery/exact' },
  };
  const file = {
    ...target,
    ownerRunId: 'old-run',
    name: 'missing.txt',
    mediaType: 'text/plain',
    size: '5',
    publishedAt: '',
  };
  const pending = Promise.withResolvers<void>();
  let clicks = 0;
  const f = fixture(false, false, false, {
    openMessageFile: async () => {
      if (++clicks === 2) await pending.promise;
      return { kind: 'messageFile.delivery', file };
    },
  });
  const click = () =>
    act(async () => {
      f.host.querySelector<HTMLElement>('.agent-turn-final .file-link')!.click();
    });
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final .file-link'));
    await click();
    const opens = () => f.requests.filter((r) => r.method === 'outputs.openInApp');
    expect(opens()).toEqual([{ method: 'outputs.openInApp', generation: 1, target }]);
    await click();
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await act(async () => pending.resolve());
    expect(clicks).toBe(2);
    expect(opens()).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('message link retains its tab and re-admits the original source after session switch', async () => {
  const identity = 'c'.repeat(64);
  let admission = 0;
  let active = '';
  const f = fixture(false, false, false, {
    openMessageFile: async () => {
      active = `handle-${++admission}`;
      return {
        kind: 'messageFile.preview',
        handleId: active,
        name: 'missing.txt',
        mediaType: 'text/plain',
        storeId: 'store',
        sessionId: 'root',
        sourceIdentity: identity,
      };
    },
    localPreviewRequest: async (request) => {
      if (request.method === 'localPreview.release') return null;
      if ('handleId' in request && request.handleId !== active)
        throw Error('local_preview_released');
      return request.method === 'localPreview.open'
        ? { kind: 'outputs.preview', status: 'ready', mediaType: 'text/plain' }
        : null;
    },
  });
  const opens = () => f.requests.filter((r) => r.method === 'messageFile.open');
  const tab = () => f.host.querySelector('[role=tab][aria-selected=true]');
  const link = () =>
    [...f.host.querySelectorAll<HTMLElement>('.agent-turn-final .file-link')].find(
      (el) => el.textContent?.trim() === '缺失文件' && el.getAttribute('aria-disabled') !== 'true',
    );
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!link());
    await act(async () => link()!.click());
    await f.until(
      () => tab()?.textContent === 'missing.txt' && !!f.host.querySelector('.native-file-preview'),
    );
    expect(admission).toBe(1);
    const preview = f.host.querySelector('.native-file-preview')!;
    const message = f.host.querySelector('.agent-turn-final')!;
    const viewport = f.host.querySelector('.conversation-viewport')!;
    const text = message.textContent;
    for (const loading of [true, false, true, false]) {
      await f.refreshSelection(loading);
      expect(f.host.querySelector('.native-file-preview') === preview).toBe(true);
      expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
      expect(f.host.querySelector('.agent-turn-final') === message).toBe(true);
      expect(message.textContent).toBe(text);
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.requests.filter((r) => r.method === 'localPreview.open')).toHaveLength(1);
    }
    const tabId = tab()?.id.split('-trigger-')[1];
    expect(opens()[0]).not.toHaveProperty('expectedSourceIdentity');
    active = '';
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.release('runs');
    await f.release('tools');
    await f.until(
      () =>
        admission === 2 &&
        tab()?.textContent === 'missing.txt' &&
        !f.host.querySelector('.native-file-preview-state'),
    );
    expect(tab()?.id.split('-trigger-')[1]).toBe(tabId);
    expect(opens()[1]).toMatchObject({
      method: 'messageFile.open',
      messageId: 'final',
      path: 'missing.txt',
      expectedSourceIdentity: identity,
      generation: 1,
      historyEpoch: 0,
    });
    expect(opens()[1]!.viewSelection).not.toBe(opens()[0]!.viewSelection);
    const restored = f.host.querySelector('.native-file-preview')!;
    await f.refreshSelection(true);
    expect(restored.isConnected).toBe(true);
    await f.refreshSelection(false);
    expect(restored.isConnected).toBe(true);
    expect(opens()).toHaveLength(2);
    expect(
      f.requests.some((r) => r.method === 'localPreview.open' && r.handleId === 'handle-2'),
    ).toBe(true);
    expect(f.host.textContent).not.toContain('文件或访问权限已变化');
  } finally {
    await f.close();
  }
});

test('retained transcript does not cover changed complete reply bytes, message sources or a new owner boundary', () => {
  const display = new NativeTranscriptDisplay();
  const saved = { messages: [] };
  const fresh: { messages: DisplayMessage[] } = {
    messages: [{ id: 'fresh', role: 'assistant', text: 'new verified reply', settled: true }],
  };
  const original: Message = {
    id: 'message',
    sessionId: 'root',
    seq: '1',
    role: 'assistant',
    status: 'complete',
    runId: 'run',
    content: 'saved preview',
    sourceIds: ['original-source'],
  };
  const input = {
    bridge: {},
    boundary: 'generation/store',
    key: 'root/epoch',
    messages: [original],
    replies: [{ identity: 'original-body', text: 'old complete bytes' }],
    transcript: saved,
    loading: false,
    unavailable: false,
    complete: true,
  };
  display.project(input);
  expect(display.project({ ...input, loading: true, transcript: fresh }).messages).toBe(
    saved.messages,
  );
  expect(
    display.project({
      ...input,
      loading: true,
      replies: [{ identity: 'original-body', text: 'new complete bytes 雪🙂' }],
      transcript: fresh,
    }),
  ).toBe(fresh);
  expect(
    display.project({
      ...input,
      loading: true,
      messages: [{ ...original, sourceIds: ['different-source'] }],
      transcript: fresh,
    }),
  ).toBe(fresh);
  expect(
    display.project({
      ...input,
      loading: true,
      boundary: 'new-generation/store',
      transcript: fresh,
    }),
  ).toBe(fresh);
});

test('a selection already activated by attach rebuilds its readers without another selection request', async () => {
  const f = fixture();
  try {
    await f.render(true, false);
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(0);
    expect(f.requests.some((request) => request.method === 'draft.read')).toBe(true);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes(final));
    expectReadableDuringMetadata(f.host);
    await f.select('Other session');
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('sent image thumbnails retain verified nodes and URLs through streaming and cached session switches', async () => {
  const f = fixture(false, false, true);
  try {
    await f.render();
    expectInitialStructurePending(f.host);
    expect(f.urls).toHaveLength(0);
    await f.release('runs');
    expectInitialStructurePending(f.host);
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.native-user-image img'));
    const card = f.host.querySelector('.native-user-image')!;
    const image = card.querySelector('img')!;
    const viewport = f.host.querySelector('.conversation-viewport')!;
    expect(f.urls).toHaveLength(1);
    for (let index = 1; index <= 3; index++) {
      await f.stream(`streamed reply ${index}`);
      expect(f.host.querySelector('.native-user-image')).toBe(card);
      expect(card.querySelector('img')).toBe(image);
      expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
      expect(f.revoked).toHaveLength(0);
      await f.releaseMessages();
      await f.until(() => !!f.host.textContent?.includes(`streamed reply ${index}`));
      expect(f.host.querySelector('.native-user-image')).toBe(card);
      expect(card.querySelector('img')).toBe(image);
      expect(f.urls).toHaveLength(1);
    }
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(f.host.querySelector('.native-user-image')).toBeNull();
    expect(f.revoked).toHaveLength(0);
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(f.host.querySelector('.conversation-viewport') === viewport).toBe(true);
    expect(f.urls).toHaveLength(1);
    expect(f.host.querySelector('.native-user-image img') === image).toBe(true);
    expect(image.getAttribute('src')).toBe(f.urls[0]!);
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.native-user-image img'));
    expect(f.urls).toHaveLength(1);
    expect(f.host.querySelector('.native-user-image img') === image).toBe(true);
    expect(image.getAttribute('src')).toBe(f.urls[0]!);
    expect(f.revoked).toHaveLength(0);
    expect(f.requests.filter((request) => request.method === 'input.image.open')).toHaveLength(1);
  } finally {
    await f.close();
  }
});

for (const first of ['runs', 'tools'] as const) {
  test(`cold Native history publishes its completed collapsed Turn only after ${first} and the remaining structural facts arrive`, async () => {
    const f = fixture();
    try {
      await f.render();
      expect(f.pending('runs')).toBe(1);
      expect(f.pending('tools')).toBe(1);
      expectInitialStructurePending(f.host);
      await f.release(first);
      expect(f.pending(first === 'runs' ? 'tools' : 'runs')).toBe(1);
      expectInitialStructurePending(f.host);
      await f.release(first === 'runs' ? 'tools' : 'runs');
      await f.until(() => !!f.host.querySelector('[data-turn-status="completed"]'));
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelectorAll('.agent-turn')).toHaveLength(1);
      expect(f.host.querySelector(elapsedTrigger)?.getAttribute('aria-expanded')).toBe('false');
      expect(f.host.querySelector(elapsedTrigger)?.textContent).toBe('用时 2 秒');
      expect(f.host.textContent).toContain(final);
      const reply = f.host.querySelector('.agent-turn-final')!;
      const viewport = f.host.querySelector('.conversation-viewport')!;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
      expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
      expect(f.host.querySelector('.context-compacted')).toBeNull();
      expect(f.host.textContent).not.toContain('状态待核对');
      expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
      expect(f.host.querySelector('.conversation-trace-steps')).toBeNull();
      expect(f.host.textContent).not.toContain(summary);
      expect(f.host.textContent).not.toContain(raw);
      await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
      expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
      expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
      expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toBe(
        '已读取 2 个文件',
      );
      await act(async () =>
        f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
      );
      expect(
        [...f.host.querySelectorAll('.tool-step-target')].map((node) => node.textContent),
      ).toEqual(['file-1.ts', 'file-2.ts']);
    } finally {
      await f.close();
    }
  });
}

for (const missing of ['runs', 'tools'] as const) {
  test(`a successful structural read with missing ${missing} publishes the original messages without waiting forever`, async () => {
    const f = fixture(false, false, false, {
      missingRuns: missing === 'runs',
      missingTools: missing === 'tools',
    });
    try {
      await f.render();
      expectInitialStructurePending(f.host);
      await f.release('runs');
      expectInitialStructurePending(f.host);
      await f.release('tools');
      await f.until(() => !!f.host.textContent?.includes(final));
      expect(f.host.querySelector('.conversation-loading')).toBeNull();
      expect(f.host.querySelector('.welcome')).toBeNull();
      expect(f.pending('runs')).toBe(0);
      expect(f.pending('tools')).toBe(0);
      expect(f.host.textContent).not.toContain(summary);
      expect(f.host.textContent).not.toContain(raw);
    } finally {
      await f.close();
    }
  });
}

test('a genuine permission failure bypasses pending structural readers and keeps saved history readable', async () => {
  const f = fixture(false, false, false, { permissionUnavailable: true });
  try {
    await f.render(false);
    await f.until(() => !!f.host.textContent?.includes(final));
    expectReadableDuringMetadata(f.host);
    expect(f.pending('runs')).toBe(0);
    expect(f.pending('tools')).toBe(0);
    expect(f.requests.some((request) => request.method === 'toolMessages.runs')).toBe(false);
    expect(f.requests.some((request) => request.method === 'toolMessages.list')).toBe(false);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('ordinary Native connection loss is visible while saved reading stays in place and recovery clears the notice', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes(final));
    const original = f.host.querySelector('[data-message-id="final"]');
    expect(original).not.toBeNull();
    expect(f.host.textContent).not.toContain('连接暂不可用');
    await f.setConnectionUnavailable(true);
    await f.until(() => !!f.host.textContent?.includes('连接暂不可用，当前状态待核实。'));
    expect(f.host.querySelector('.session-header [role="status"]')?.textContent).toBe(
      '连接暂不可用，当前状态待核实。',
    );
    expect(f.host.querySelector('[data-message-id="final"]')).toBe(original);
    expect(f.host.textContent).toContain(final);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    await f.setConnectionUnavailable(false);
    await f.until(() => !f.host.textContent?.includes('连接暂不可用'));
    expect(f.host.querySelector('[data-message-id="final"]')).toBe(original);
  } finally {
    await f.close();
  }
});

for (const openingWindow of ['completed', 'active'] as const) {
  test(`a newly added ${openingWindow} conversation keeps its visible tail while older rows arrive`, async () => {
    const f = fixture(false, false, false, { openingWindow });
    try {
      await f.render(false, false);
      await f.release('runs');
      await f.release('tools');
      await f.until(() => !!f.host.textContent?.includes('Other ready'));
      await f.publishWindowConversation();
      await f.select('Original');
      await f.until(() => f.pendingHistoryReads() === 1);
      const history = () => f.host.querySelector<HTMLElement>('.history-panel');
      await act(async () => {
        await new Promise<number>((resolve) =>
          f.host.ownerDocument.defaultView!.requestAnimationFrame(resolve),
        );
      });
      expect(history()?.hasAttribute('inert')).toBe(false);
      expect(history()?.textContent).toContain(final);
      expect(history()?.textContent).not.toContain('Other ready');
      const viewport = history()?.querySelector('.conversation-viewport');
      await f.releaseHistoryRead();
      await f.until(
        () =>
          !!history()?.querySelector(
            openingWindow === 'completed' ? elapsedTrigger : '.conversation-trace-trigger',
          ),
      );
      expect(history()?.querySelector('.conversation-viewport')).toBe(viewport);
      expect(history()?.hasAttribute('inert')).toBe(false);
      expect(history()?.textContent).toContain('了解当前项目');
      expect(history()?.textContent).toContain(final);
      expect(history()?.textContent).not.toContain('Other ready');
      if (openingWindow === 'completed') {
        const elapsed = history()?.querySelector<HTMLButtonElement>(elapsedTrigger);
        expect(elapsed?.getAttribute('aria-expanded')).toBe('false');
        expect(elapsed?.textContent).toBe('用时 3 秒');
        await act(async () => elapsed?.click());
      }
      const tools = history()?.querySelector<HTMLButtonElement>('.conversation-trace-trigger');
      expect(tools?.textContent).toBe('已读取 2 个文件');
      await act(async () => tools?.click());
      expect(
        [...history()!.querySelectorAll('.tool-step-target')].map(({ textContent }) => textContent),
      ).toEqual(['file-1.ts', 'file-2.ts']);
      expect(
        f.requests.filter(
          (request) => request.method === 'messages' && request.sessionId === 'root',
        ),
      ).toEqual([
        expect.objectContaining({ window: true }),
        expect.objectContaining({ window: true, beforeSeq: '5' }),
      ]);
    } finally {
      await f.close();
    }
  });
}

for (const openingWindow of ['active', 'completed'] as const)
  for (const nextStatus of ['completed', 'active'] as const) {
    test(`returning to a previously ${openingWindow} conversation waits for its newly saved ${nextStatus} tail`, async () => {
      const f = fixture(false, false, false, { openingWindow });
      const updated = `Original hidden update: ${nextStatus}`;
      const history = () => f.host.querySelector<HTMLElement>('.history-panel');
      try {
        await f.render(false, false);
        await f.release('runs');
        await f.release('tools');
        await f.until(() => !!f.host.textContent?.includes('Other ready'));
        await f.publishWindowConversation();
        await f.select('Original');
        await f.until(() => f.pendingHistoryReads() === 1);
        await f.releaseHistoryRead();
        await f.until(
          () =>
            !!history()?.querySelector(
              openingWindow === 'active' ? '.conversation-trace-trigger' : elapsedTrigger,
            ),
        );
        await f.until(() => history()?.hasAttribute('inert') === false);
        expect(history()?.textContent).toContain(final);
        const original = history()?.querySelector('[data-message-id="final"]');

        await f.select('Other session');
        await f.until(() => !!history()?.textContent?.includes('Other ready'));
        f.prepareUpdatedWindow(updated, nextStatus);
        await f.select('Original');
        await f.until(() => f.pendingHistoryReads() === 1);
        expect(history()?.closest('[inert]')).not.toBeNull();
        expect(history()?.textContent).toContain('Other ready');
        expect(history()?.textContent).not.toContain(final);
        await f.releaseHistoryRead();
        await f.until(() => history()?.hasAttribute('inert') === false);
        expect(history()?.textContent).toContain(updated);
        expect(history()?.textContent).not.toContain(final);
        expect(history()?.textContent).not.toContain('Other ready');
        expect(history()?.querySelector('[data-message-id="final"]')).toBe(original);
      } finally {
        await f.close();
      }
    });
  }

test('a cold Native view shows the verified baseline while newer streaming reads remain pending', async () => {
  const f = fixture(false, false, false, { historyCatchup: true });
  try {
    await f.render(false);
    await f.until(() => f.pendingHistoryReads() === 1);
    expect(f.host.textContent).not.toContain(final);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.until(() => !!f.host.textContent?.includes(final));
    const viewport = f.host.querySelector('.conversation-viewport');
    expect(viewport).not.toBeNull();
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1);
    expect(f.host.textContent).toContain('streamed reply 2');
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.requests.some((request) => request.method === 'select')).toBe(false);
    await f.select('Other session');
    await f.releaseHistoryRead();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(f.host.textContent).not.toContain('streamed reply 3');
  } finally {
    await f.close();
  }
});

test('the permission selector accepts a verified mode change while reply history catches up', async () => {
  const f = fixture(false, false, false, { historyCatchup: true, permissionDuringCatchup: true });
  try {
    await f.render(false);
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1 && !!f.host.textContent?.includes(final));
    await f.until(
      () =>
        f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled === false,
    );
    const trigger = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]')!;
    const viewport = f.host.querySelector('.conversation-viewport');
    const document = f.host.ownerDocument;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new document.defaultView!.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (item) => /工作区内修改|Workspace edits/.test(item.textContent ?? ''),
    );
    expect(option).toBeDefined();
    await act(async () => option!.click());
    expect(f.requests.filter((request) => request.method === 'permission.mode')).toEqual([
      expect.objectContaining({ mode: 'accept_edits', observationId: 1, makeDefault: false }),
    ]);
    expect(f.pendingHistoryReads()).toBe(1);
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('[data-permission-trigger]')).toBe(trigger);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('a readable cold baseline expands its saved trace and fills in the original tool facts when verified', async () => {
  const f = fixture(false, false, false, { historyCatchup: true });
  try {
    await f.render(false);
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.advanceHistoryTarget();
    await f.releaseHistoryRead();
    await f.until(() => f.pendingHistoryReads() === 1);
    await f.releaseHistoryRead();
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    await f.release('runs');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));

    const reply = f.host.querySelector('.agent-turn-final');
    const elapsed = f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!;
    expect(reply?.textContent).toContain('streamed reply 2');
    expect(elapsed.disabled).toBe(false);
    await act(async () => elapsed.click());
    expect(elapsed.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.agent-turn-content')?.getAttribute('aria-busy')).toBe('true');
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent ?? '').not.toContain(
      '已读取 2 个文件',
    );

    await f.release('tools');
    expect(f.host.querySelector(elapsedTrigger)).toBe(elapsed);
    expect(elapsed.disabled).toBe(false);
    expect(elapsed.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.querySelector('.agent-turn-content')?.hasAttribute('aria-busy')).toBe(false);
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toBe(
      '已读取 2 个文件',
    );
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
  } finally {
    await f.close();
  }
});

test('recent history gives the last saved turn its disclosure, footer and tool priority before older messages arrive', async () => {
  const f = fixture(false, false, false, { recentTail: true });
  try {
    await f.render(false);
    await f.until(() => f.pending('tools') === 1 && f.pendingHistoryReads() === 1);
    const read = f.requests.find((request) => request.method === 'toolMessages.list');
    expect(read).toMatchObject({ messageIds: ['tool-2', 'tool-1'] });
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    const reply = f.host.querySelector('.agent-turn-final');
    const elapsed = f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!;
    await act(async () => {
      await new Promise<number>((resolve) =>
        f.host.ownerDocument.defaultView!.requestAnimationFrame(resolve),
      );
    });
    expect(f.host.querySelector('.history-panel')?.hasAttribute('inert')).toBe(false);
    expect(f.host.querySelector('.conversation-footer')?.hasAttribute('inert')).toBe(false);
    expect(f.pending('tools')).toBe(1);
    expect(elapsed.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
    expect(elapsed.textContent).toContain('用时 50 秒');
    expect(
      [...f.host.querySelectorAll('.agent-turn-summary')].map((row) => row.textContent),
    ).toEqual(['用时 50 秒']);
    expect(reply?.querySelector('.message-meta')).not.toBeNull();
    expect(f.host.querySelector('.user-message-body')?.textContent).toBe('结论如何');
    await act(async () => elapsed.click());
    const trace = f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!;
    expect(trace.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelector('button.tool-activity-summary')).toBeNull();
    await act(async () => trace.click());
    expect(trace.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.textContent).not.toContain('正在读取工具结果');
    const tool = f.host.querySelector<HTMLButtonElement>('button.tool-activity-summary')!;
    expect(tool.disabled).toBe(false);
    await act(async () => tool.click());
    expect(f.host.textContent).toContain('正在读取工具结果');
    expect(f.host.textContent).not.toContain(raw);
    await f.release('tools');
    expect(f.host.querySelector(elapsedTrigger)).toBe(elapsed);
    expect(f.host.querySelector('.conversation-trace-trigger')).toBe(trace);
    expect(trace.getAttribute('aria-expanded')).toBe('true');
    expect(f.host.textContent).toContain('file-2.ts');
    expect(f.pendingHistoryReads()).toBe(1);
    await f.releaseHistoryRead();
    await act(async () => {
      const viewport = f.host.querySelector('.conversation-viewport')!;
      viewport.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    await f.until(() => !!f.host.querySelector('[data-message-id="archived-reply"]'));
    expect(f.host.querySelector('[data-message-id="final"]')?.closest('.agent-turn-final')).toBe(
      reply,
    );
    const order = f.host.querySelector('.reading-column')!.textContent!;
    expect(order.indexOf('较早的问题')).toBeLessThan(order.indexOf('用时 1 小时'));
    expect(order.indexOf('用时 1 小时')).toBeLessThan(order.indexOf('较早的回复'));
    expect(order.indexOf('较早的回复')).toBeLessThan(order.indexOf('结论如何'));
  } finally {
    await f.close();
  }
});

for (const outcome of ['receipt', 'read failure', 'slow read', 'catchup'] as const) {
  test(`cold stopped history with a saved tool presents by the next frame: ${outcome}`, async () => {
    const f = fixture(outcome === 'read failure', false, false, {
      skillStop: true,
      historyCatchup: outcome === 'catchup',
    });
    const pending = () => !!f.host.querySelector('[data-presentation-pending]');
    const failedSkill = () =>
      f.host.querySelector('.agent-turn')?.textContent?.includes('技能加载失败');
    try {
      await f.render(false);
      if (outcome === 'catchup') {
        await f.until(() => f.pendingHistoryReads() === 1);
        await f.advanceHistoryTarget();
        await f.releaseHistoryRead();
        await f.until(() => f.pendingHistoryReads() === 1);
      }
      await f.until(
        () => f.pending('tools') === 1 && !!f.host.querySelector('[data-turn-status="cancelled"]'),
      );
      // Polling the fixture may already have crossed the first animation frame.
      const firstViewport = f.host.querySelector('.conversation-viewport');
      expect(failedSkill()).toBe(false);
      if (outcome !== 'slow read') await f.release('tools');
      await act(async () => {
        await new Promise<number>((resolve) =>
          f.host.ownerDocument.defaultView!.requestAnimationFrame(resolve),
        );
      });
      expect(pending()).toBe(false);
      expect(f.host.querySelector('.history-panel')?.hasAttribute('inert')).toBe(false);
      expect(f.host.querySelector('.conversation-viewport')).toBe(firstViewport);
      expect(f.host.textContent).toContain('先核对原来保存的工具结果。');
      expect(f.host.textContent).toContain('你已停止');
      expect(failedSkill()).toBe(outcome === 'receipt' || outcome === 'catchup');
      if (outcome === 'catchup') {
        expect(f.pendingHistoryReads()).toBe(1);
        expect(
          f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
        ).toBe(true);
      }
      const viewport = f.host.querySelector('.conversation-viewport');
      if (outcome === 'slow read') {
        expect(f.pending('tools')).toBe(1);
        await f.release('tools');
        expect(failedSkill()).toBe(true);
        expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
        expect(pending()).toBe(false);
      }
    } finally {
      await f.close();
    }
  });
}

for (const planningStop of ['skip', 'manual'] as const) {
  test(`a saved plan ${planningStop} settles with the correct stop notice and a scoped file preview`, async () => {
    const f = fixture(false, false, false, { planningStop });
    try {
      await f.render();
      await f.release('runs');
      expect(f.host.textContent).not.toContain('你已停止');
      await f.release('tools');
      await f.until(() => !!f.host.querySelector('.agent-turn-summary-static'));
      expect(f.host.querySelectorAll(elapsedTrigger)).toHaveLength(0);
      expect(f.host.querySelector('.agent-turn-process')?.getAttribute('data-state')).toBe('open');
      expect(f.host.textContent?.includes('你已停止')).toBe(planningStop === 'manual');
      let file = f.host.querySelector<HTMLButtonElement>('.tool-step-target button');
      if (!file) {
        await act(async () =>
          f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
        );
        file = f.host.querySelector<HTMLButtonElement>('.tool-step-target button');
      }
      expect(file?.textContent).toBe('plan.md');
      expect(f.host.textContent).not.toContain(planMarkdown);
      expect(f.requests.filter((request) => request.method === 'messages.text')).toHaveLength(0);
      await act(async () => file!.click());
      if (planningStop === 'skip') {
        await f.until(() => !!f.host.querySelector('#session-tabs [aria-label="读取文件"]'));
        expect(f.host.querySelector('#session-tabs pre')).toBeNull();
        await f.releasePlanText();
      }
      await f.until(() => f.host.querySelector('#session-tabs pre')?.textContent === planMarkdown);
      expect(f.host.querySelectorAll('#session-tabs [role="tab"][title="plan.md"]')).toHaveLength(
        1,
      );
      const close = f.host.querySelector<HTMLButtonElement>(
        'button[aria-label="关闭标签页：plan.md"]',
      );
      expect(close).not.toBeNull();
      await act(async () => close!.click());
      expect(f.host.querySelector('#session-tabs pre')).toBeNull();
      expect(f.host.contains(file)).toBe(true);
    } finally {
      await f.close();
    }
  });
}

test('a history scan failure ends cold structural waiting and preserves the saved original messages', async () => {
  const f = fixture();
  try {
    await f.render();
    expectInitialStructurePending(f.host);
    await f.failHistory();
    await f.until(() => !!f.host.textContent?.includes(final));
    expectReadableDuringMetadata(f.host);
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    expect(f.requests.some((request) => request.method === 'submit')).toBe(false);
  } finally {
    await f.close();
  }
});

test('a failed cold historical tool check keeps history readable and publishes exact tool cards only after successful retry', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    expect(f.host.textContent).not.toContain('重新核对工具状态');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.textContent).not.toContain('部分工具状态尚无法核实');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
    expect(f.host.textContent).not.toContain(raw);
    // No complete Tool metadata has ever been admitted in this cold scope.
    // Keep ordinary history readable without inventing a partial Tool card.
    expect(f.host.querySelector('.tool-activity-summary')).toBeNull();
    f.fail('tools', false);
    await f.until(() => f.pending('tools') > 0);
    const pendingReads = f.requests.filter(
      (request) => request.method === 'toolMessages.list',
    ).length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
    });
    expect(f.requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(
      pendingReads,
    );
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toBe(
      '已读取 2 个文件',
    );
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(
      [...f.host.querySelectorAll('.tool-step-target')].map((node) => node.textContent),
    ).toEqual(['file-1.ts', 'file-2.ts']);
    expect(f.host.textContent).toContain(final);
    expect(f.host.textContent).not.toContain(raw);
  } finally {
    await f.close();
  }
});

test('a failed historical Run check retains readable messages and reconciles automatically', async () => {
  const f = fixture(false, true);
  try {
    await f.render();
    await f.release('tools');
    expectInitialStructurePending(f.host);
    await f.release('runs');
    await f.until(() => f.pending('runs') > 0);
    expect(f.host.textContent).not.toContain('重新核对本轮状态');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
    expect(f.host.textContent).not.toContain('无法核对本轮状态，已保留原消息');
    expect(f.host.textContent).not.toContain(summary);
    expect(f.host.textContent).not.toContain(raw);
    f.fail('runs', false);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    await f.release('runs');
  } finally {
    await f.close();
  }
});

test('reentering cached history restores the original DOM and local controls before fresh tool checks', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    const originalViewport = f.host.querySelector('.conversation-viewport')!,
      originalReply = f.host.querySelector('.agent-turn-final')!,
      originalTools = f.host.querySelector('.tool-activity')!;
    await f.select('Other session');
    await f.until(
      () => !!f.host.querySelector('.conversation-viewport')?.textContent?.includes('Other ready'),
    );
    expect(originalViewport.isConnected).toBe(false);
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(f.host.querySelector('.conversation-loading') === null).toBe(true);
    expect(f.host.querySelector('.conversation-viewport') === originalViewport).toBe(true);
    expect(f.host.querySelector('.agent-turn-final') === originalReply).toBe(true);
    expect(f.host.querySelector('.tool-activity') === originalTools).toBe(true);
    expect(
      f.host.querySelector('.conversation-trace')?.getAttribute('data-restored-expanded'),
    ).toBe('true');
    expect(
      f.host.querySelector('fieldset.conversation-cache-entry')?.hasAttribute('aria-disabled'),
    ).toBe(false);
    const copy = f.host.querySelector<HTMLButtonElement>('.agent-turn-final .message-copy')!;
    expect(copy.getAttribute('aria-disabled')).toBeNull();
    const beforeLocalActions = f.requests.length;
    await act(async () => copy.click());
    expect(f.copied.at(-1)).toContain(final);
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(f.requests.slice(beforeLocalActions)).toEqual([]);
    expect(f.host.querySelector('.agent-turn-final')).toBe(originalReply);
    expect(f.host.textContent).toContain(final);
    await f.release('tools');
    expect(f.host.querySelector('.conversation-viewport') === originalViewport).toBe(true);
    expect(f.host.querySelector('.agent-turn-final') === originalReply).toBe(true);
    await f.release('runs');
    expect(f.host.querySelector('.conversation-viewport') === originalViewport).toBe(true);
    expect(f.host.querySelector('.agent-turn-final') === originalReply).toBe(true);
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(
      f.host.querySelector('.conversation-trace')?.getAttribute('data-restored-expanded'),
    ).toBeNull();
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    expect(
      f.host.querySelector('.conversation-trace')?.getAttribute('data-restored-expanded'),
    ).toBeNull();
    expect(f.host.querySelector('.context-compacted')?.textContent).toBe('已压缩上下文');
    expect(f.host.textContent).not.toContain('状态待核对');
    expect(f.host.textContent).not.toContain(summary);
    expect(f.host.textContent).not.toContain(raw);
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('cached ownership never delays changed complete messages while both metadata readers remain held', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    await f.stream('New complete saved reply while metadata remains held');
    await f.releaseMessages();
    await f.until(
      () => !!f.host.textContent?.includes('New complete saved reply while metadata remains held'),
    );
    expect(f.pending('runs')).toBeGreaterThan(0);
    expect(f.pending('tools')).toBeGreaterThan(0);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).not.toContain(final);
    expect(f.host.textContent).not.toContain(summary);
    expect(f.host.textContent).not.toContain(raw);
    await f.release('runs');
    await f.release('tools');
  } finally {
    await f.close();
  }
});

test('a fresh metadata failure discards stale grouping and reconciles automatically', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    await f.select('Original');
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    f.fail('tools');
    await f.release('tools');
    expect(f.host.textContent).not.toContain('重新核对工具状态');
    expectReadableDuringMetadata(f.host);
    expect(f.host.textContent).not.toContain('部分工具状态尚无法核实');
    expect(f.host.querySelector('.agent-turn-final')).toBeNull();
    await f.release('runs');
    f.fail('tools', false);
    await f.until(() => f.pending('tools') > 0);
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    expect(f.host.textContent).not.toContain('部分工具状态尚无法核实');
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('same-session history epoch recalibration keeps admitted readable content visible while fresh metadata is held', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    expect(f.host.textContent).toContain(final);
    await f.recalibrateHistory();
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.querySelector(elapsedTrigger)?.getAttribute('aria-expanded')).toBe('false');
    await f.release('tools');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    await f.release('runs');
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.querySelector(elapsedTrigger)?.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await f.close();
  }
});

test('repeatedly opening the current conversation preserves its nodes and reading state without selecting or reading again', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    // Opening the saved turn starts a deferred output read independently of navigation.
    await f.until(() =>
      f.requests.some(
        (request) => request.method === 'outputs.query' && request.runId === 'old-run',
      ),
    );
    expect(
      f.requests.filter((request) => request.method === 'outputs.query' && !request.runId),
    ).toMatchObject([{ scope: { storeId: 'store', sessionId: 'root' } }]);
    const viewport = f.host.querySelector<HTMLElement>('.conversation-viewport')!,
      reply = f.host.querySelector('.message.assistant[data-final-reply="true"]'),
      compression = f.host.querySelector('.context-compacted'),
      input = f.host.querySelector('[role="textbox"][contenteditable]');
    viewport.scrollTop = 23;
    const requests = f.requests.length;
    for (let index = 0; index < 3; index++) await f.select('Original');
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.session-row[aria-current="page"]')!.dispatchEvent(
        new f.host.ownerDocument.defaultView!.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
        }),
      ),
    );
    expect(f.requests.slice(requests)).toEqual([]);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.message.assistant[data-final-reply="true"]')).toBe(reply);
    expect(f.host.querySelector('.context-compacted')).toBe(compression);
    expect(f.host.querySelector('[role="textbox"][contenteditable]')).toBe(input);
    expect(viewport.scrollTop).toBe(23);
    expect(f.host.querySelector('.conversation-trace-trigger')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
  } finally {
    await f.close();
  }
});

test('reopening the same history while metadata loads does not restart its pending readers', async () => {
  const f = fixture();
  try {
    await f.render();
    const requests = f.requests.length;
    await f.select('Original');
    await f.select('Original');
    expect(f.requests.slice(requests)).toEqual([]);
    expect(f.pending('runs')).toBe(1);
    expect(f.pending('tools')).toBe(1);
    expectInitialStructurePending(f.host);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('repeatedly selecting an in-flight target reuses the original selection request', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    await act(async () =>
      f.host.querySelector<HTMLButtonElement>('.conversation-trace-trigger')!.click(),
    );
    const reply = f.host.querySelector('.agent-turn-final')!,
      process = f.host.querySelector('.conversation-trace')!;
    f.holdNextSelection();
    await f.select('Other session');
    expectInitialStructurePending(f.host);
    expect(reply.isConnected).toBe(false);
    expect(process.isConnected).toBe(false);
    expect(f.host.querySelector('.session-row[aria-current="page"]')?.textContent).toBe(
      'Other session',
    );
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
    const requests = f.requests.filter((request) => request.method === 'select').length;
    await f.select('Other session');
    await f.select('Other session');
    expect(f.requests.filter((request) => request.method === 'select')).toHaveLength(requests);
    await f.releaseSelection();
    await f.until(
      () => !!f.host.querySelector('.conversation-viewport')?.textContent?.includes('Other ready'),
    );
  } finally {
    await f.close();
  }
});

test('cached history restores original nodes and local controls while the selection request gates writes', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    const viewport = f.host.querySelector('.conversation-viewport')!,
      reply = f.host.querySelector('.agent-turn-final')!;
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(viewport.isConnected).toBe(false);

    f.holdNextSelection();
    await f.select('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    expect(f.host.textContent).toContain(final);
    expect(f.host.textContent).not.toContain('Other ready');
    expect(
      f.host.querySelector('fieldset.conversation-cache-entry')?.getAttribute('aria-disabled'),
    ).toBeNull();
    const copy = reply.querySelector<HTMLButtonElement>('.message-copy')!;
    expect(copy.getAttribute('aria-disabled')).toBeNull();
    const submit = f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    const beforeActions = f.requests.length;
    await act(async () => {
      copy.click();
      submit.click();
      submit.form!.dispatchEvent(
        new f.host.ownerDocument.defaultView!.Event('submit', {
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(f.copied.at(-1)).toContain(final);
    expect(f.requests.slice(beforeActions)).toEqual([]);

    await f.releaseSelection();
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
    await f.release('runs');
    await f.release('tools');
    expect(f.host.querySelector('.conversation-viewport')).toBe(viewport);
    expect(f.host.querySelector('.agent-turn-final')).toBe(reply);
    expect(f.host.textContent).not.toContain('Other ready');
  } finally {
    await f.close();
  }
});

test('a cached conversation with an unavailable model restores its own composer in the same commit', async () => {
  const f = fixture(false, false, false, {
    unavailableModel: true,
    permissionDuringCatchup: true,
    drafts: { root: 'Original unsent draft', other: 'Other unsent draft' },
  });
  try {
    const prompt = () => f.host.querySelector<HTMLTextAreaElement>('.composer .prompt-editor');
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final') && !prompt()?.readOnly);
    const targetViewport = f.host.querySelector('.conversation-viewport');
    const permissionLabel = f.host.querySelector('[data-permission-trigger]')!.textContent;
    expect(prompt()?.value).toBe('Original unsent draft');

    await f.select('Other session');
    await f.until(() => prompt()?.value === 'Other unsent draft');
    f.holdNextSelection();
    const beforeSelection = f.requests.length;
    await f.select('Original', () => {
      expect(f.requests.slice(beforeSelection)).toContainEqual(
        expect.objectContaining({ method: 'select', sessionId: 'root' }),
      );
    });

    expect(f.host.querySelector('.conversation-viewport')).toBe(targetViewport);
    expect(f.host.querySelector('.conversation-loading')).toBeNull();
    const targetEditor = prompt();
    expect(targetEditor?.value).toBe('Original unsent draft');
    expect(targetEditor?.readOnly).toBe(true);
    const permission = f.host.querySelector<HTMLButtonElement>('[data-permission-trigger]');
    expect(permission?.textContent).toBe(permissionLabel);
    expect(permission?.getAttribute('aria-busy')).toBeNull();
    expect(permission?.getAttribute('data-read-gated')).toBe('true');
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);

    await f.releaseSelection();
    await f.until(() => f.pending('runs') > 0 && f.pending('tools') > 0);
    expect(prompt()).toBe(targetEditor);
    await f.release('runs');
    await f.release('tools');
    await f.until(() => prompt()?.readOnly === false);
    expect(prompt()).toBe(targetEditor);
    expect(targetEditor?.value).toBe('Original unsent draft');

    await f.publishDirectoryOnlyState();
    expect(f.host.querySelector('.session-row[aria-current="page"]')?.textContent).toBe('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(targetViewport);
    expect(prompt()).toBe(targetEditor);
    expect(targetEditor?.value).toBe('Original unsent draft');
    expect(
      f.host.querySelector<HTMLButtonElement>('.composer button[type="submit"]')?.disabled,
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test('a late cached selection cannot replace a newer selected conversation', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.agent-turn-final'));
    const originalViewport = f.host.querySelector('.conversation-viewport')!;
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    const otherViewport = f.host.querySelector('.conversation-viewport')!,
      otherReply = f.host.querySelector('.message.assistant')!;

    f.holdNextSelection();
    await f.select('Original');
    expect(f.host.querySelector('.conversation-viewport')).toBe(originalViewport);
    expect(f.host.textContent).not.toContain('Other ready');
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    expect(f.host.querySelector('.conversation-viewport')).toBe(otherViewport);
    expect(f.host.querySelector('.message.assistant')).toBe(otherReply);
    expect(originalViewport.isConnected).toBe(false);
    const beforeLateSelection = f.requests.length;
    await f.releaseSelection();
    expect(f.host.querySelector('.conversation-viewport')).toBe(otherViewport);
    expect(f.host.querySelector('.message.assistant')).toBe(otherReply);
    expect(f.host.textContent).toContain('Other ready');
    expect(f.host.textContent).not.toContain(final);
    expect(f.requests.slice(beforeLateSelection)).toEqual([]);
    expect(f.host.querySelector('.session-row[aria-current="page"]')?.textContent).toBe(
      'Other session',
    );
  } finally {
    await f.close();
  }
});

test('metadata recovery pauses while hidden and stops on success without exposing retry controls', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    const reads = () =>
      f.requests.filter((request) => request.method === 'toolMessages.list').length;
    const before = reads();
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(reads()).toBe(before);
    f.fail('tools', false);
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await f.until(() => f.pending('tools') > 0);
    await f.release('tools');
    const completed = reads();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(reads()).toBe(completed);
    expect(f.host.textContent).not.toContain('重新核对工具状态');
    expect(f.host.textContent).toContain(final);
  } finally {
    await f.close();
  }
});

test('leaving a failed metadata scope cancels its automatic recovery', async () => {
  const f = fixture(true);
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await f.select('Other session');
    await f.until(() => !!f.host.textContent?.includes('Other ready'));
    const before = f.requests.filter((request) => request.method === 'toolMessages.list').length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(f.requests.filter((request) => request.method === 'toolMessages.list')).toHaveLength(
      before,
    );
    expect(f.host.textContent).not.toContain('重新核对工具状态');
  } finally {
    await f.close();
  }
});

test('late verified child directory updates its direct row without replacing expanded ordinary tool readers on either side', async () => {
  const f = fixture(false, false, false, { lateChild: true });
  try {
    await f.render();
    await f.release('runs');
    await f.release('tools');
    await act(async () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!.click());
    const toolDisclosure = '[data-direct-trace-tool] button.tool-activity-summary';
    await f.until(() => f.host.querySelectorAll(toolDisclosure).length === 2);
    const disclosures = [...f.host.querySelectorAll<HTMLButtonElement>(toolDisclosure)];
    expect(disclosures.map((button) => button.querySelector('.tool-label')?.textContent)).toEqual([
      'custom.reader-1',
      'custom.reader-2',
    ]);
    expect(f.host.querySelectorAll('.conversation-trace > button')).toHaveLength(0);
    for (const button of disclosures) {
      await act(async () => button.click());
    }
    await f.until(() => !!f.host.querySelector('.child-agent-activity'));
    const child = f.host.querySelector('.child-agent-activity')!;
    expect(child.closest('.conversation-trace')).toBeNull();
    expect(child.textContent).toContain('子 Agent');
    expect(child.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    expect(child.querySelector('[aria-expanded]')).toBeNull();
    expect(f.host.textContent).not.toContain('CHILD_RECEIPT_MUST_STAY_HIDDEN');
    const ordinary = () => [
      ...f.host.querySelectorAll<HTMLElement>(
        '.agent-turn .tool-activity:not(.child-agent-activity)',
      ),
    ];
    expect(ordinary()).toHaveLength(2);
    const rows = ordinary();
    await f.until(() => rows.every((row) => !!row.querySelector('.tool-activity-content')));
    const bodies = rows.map((row) => row.querySelector('.tool-activity-content'));
    expect(bodies.every(Boolean)).toBe(true);
    const viewport = f.host.querySelector<HTMLElement>('.conversation-viewport')!;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 200 },
    });
    await act(async () => {
      viewport.scrollTop = 71;
      viewport.dispatchEvent(new viewport.ownerDocument.defaultView!.Event('scroll'));
    });
    await f.releaseChildren();
    await f.until(() => !!child.textContent?.includes('Verified child'));
    expect(f.host.querySelector('.child-agent-activity')).toBe(child);
    expect(ordinary()).toEqual(rows);
    expect(rows.map((row) => row.querySelector('.tool-activity-content'))).toEqual(bodies);
    expect(viewport.scrollTop).toBe(71);
    expect(f.host.textContent).not.toContain('CHILD_RECEIPT_MUST_STAY_HIDDEN');
  } finally {
    await f.close();
  }
});

test('closed saved reads wait for the process and retain their verified facts when reopened', async () => {
  const f = fixture(false, false, false, { foldedReads: true });
  const requests = () => f.requests.filter((r) => r.method === 'toolMessages.list');
  const elapsed = () => f.host.querySelector<HTMLButtonElement>(elapsedTrigger);
  try {
    await f.render(false);
    await f.release('runs');
    await f.until(
      () => !!elapsed() && f.host.querySelector('.history-panel')?.hasAttribute('inert') === false,
    );
    const header = elapsed()!;
    const reply = f.host.querySelector('[data-message-id="final"]');
    expect(reply).not.toBeNull();
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(requests()).toHaveLength(0);
    await act(async () => header.click());
    await f.until(() => f.pending('tools') === 1);
    expect(requests()[0]).toMatchObject({ messageIds: ['tool-1', 'tool-2'] });
    expect(elapsed()).toBe(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    await f.release('tools');
    await f.until(() => !!f.host.querySelector('.conversation-trace-trigger'));
    expect(elapsed()).toBe(header);
    expect(f.host.querySelector('[data-message-id="final"]')).toBe(reply);
    await act(async () => header.click());
    await act(async () => header.click());
    expect(requests()).toHaveLength(1);
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toContain(
      '已读取 2 个文件',
    );
  } finally {
    await f.close();
  }
});

test('a delayed saved tool cannot reopen a closed process or replace its reply', async () => {
  const f = fixture(false, false, false, { foldedReads: true });
  try {
    await f.render(false);
    await f.release('runs');
    await f.until(() => !!f.host.querySelector(elapsedTrigger));
    const header = f.host.querySelector<HTMLButtonElement>(elapsedTrigger)!;
    const reply = f.host.querySelector('[data-message-id="final"]');
    await act(async () => header.click());
    await f.until(() => f.pending('tools') === 1);
    await act(async () => header.click());
    await f.release('tools');
    expect(header.isConnected).toBe(true);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(f.host.querySelector('.conversation-trace-trigger')).toBeNull();
    expect(f.host.querySelector('[data-message-id="final"]')).toBe(reply);
    await act(async () => header.click());
    expect(f.host.querySelector('.conversation-trace-trigger')?.textContent).toContain(
      '已读取 2 个文件',
    );
    expect(f.requests.filter((r) => r.method === 'toolMessages.list')).toHaveLength(1);
  } finally {
    await f.close();
  }
});
