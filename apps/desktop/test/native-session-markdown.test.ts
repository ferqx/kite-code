import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { AgentClient, Message, SessionView } from '@kite-ai/client';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { NativeCaller } from '../electron/native-caller';
import { registerNativeIpc } from '../electron/native-ipc';
import { type NativeReply, nativeChannel } from '../src/native-bridge';

const request = { method: 'session.directory.copyMarkdown', generation: 1, sessionId: 'branch' };
const session = {
  id: request.sessionId,
  workspaceId: 'workspace',
  rootSessionId: request.sessionId,
  title: '会话 #1',
  controlRevision: '0',
  contextSelectionId: 'selected-history',
  nextSeq: '103',
  deletedAt: null,
  parentSessionId: null,
};

test('directory copy reads saved dialogue through to EOF, then writes the full Markdown once in Main', async () => {
  const prompt = '# 原始 Markdown\r\n雪🪁 '.repeat(80000);
  const promptBytes = Buffer.from(prompt);
  const sha256 = createHash('sha256').update(promptBytes).digest('hex');
  const reply = '保留 **继承的 Markdown**';
  const reasoning = 'private-reasoning';
  const message = (seq: number, role: Message['role'], content: string): Message => ({
    id: `message-${seq}`,
    sessionId: session.id,
    runId: 'run',
    seq: String(seq),
    status: 'complete',
    role,
    content,
  });
  const user: Message = {
    ...message(1, 'user', 'preview'),
    deferredText: { bytes: String(promptBytes.length), sha256 },
  };
  const rows = [
    user,
    ...Array.from({ length: 99 }, (_, index) => message(index + 2, 'tool', 'private-tool')),
    {
      ...message(101, 'assistant', 'reply preview'),
      runId: null,
      originMessage: {
        storeId: 'original-store',
        sessionId: 'original',
        messageId: 'original-answer',
        runId: 'original-run',
      },
      outputBody: {
        kind: 'model_output',
        executionId: 'original-model',
        complete: true,
        contentBytes: String(Buffer.byteLength(reply)),
        reasoningBytes: String(Buffer.byteLength(reasoning)),
        toolCallCount: 0,
      },
    } satisfies Message,
    message(102, 'system', 'private-system'),
    { ...message(103, 'assistant', '已保存的未完成正文'), status: 'incomplete' } satisfies Message,
  ];
  const pages: string[] = [];
  const textOffsets: string[] = [];
  const copied: string[] = [];
  let snapshotReads = 0;
  let foreignDelta = false;
  let badCursor = false;
  let badText = false;
  let deleted = false;
  let windowClosed = false;
  let closeDuringRead = false;
  const client = {
    serverInfo: {
      storeId: 'store',
      capabilities: ['sessions', 'history', 'session_state', 'message_changes', 'model_outputs'],
    },
    async connect() {},
    async observe({ signal }: { signal: AbortSignal }) {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    },
    disposeNetwork() {},
    async listAllWorkspaces() {
      return [{ id: session.workspaceId }];
    },
    async listAllSessions() {
      return [session];
    },
    async getSessionState(id: string) {
      expect(id).toBe(session.id);
      return {
        storeId: 'store',
        session: { ...session, deletedAt: deleted ? 100 : null },
        snapshotCursor: ++snapshotReads % 2 === 1 ? '20' : '21',
      } as SessionView;
    },
    async listMessages(id: string, opts: NonNullable<Parameters<AgentClient['listMessages']>[1]>) {
      expect(id).toBe(session.id);
      expect(opts).toMatchObject({ upperSeq: session.nextSeq, previews: true });
      pages.push(opts.afterSeq!);
      if (closeDuringRead) windowClosed = true;
      return rows.filter((row) => BigInt(row.seq) > BigInt(opts.afterSeq!)).slice(0, opts.limit);
    },
    async listMessageChanges(id: string, opts: Parameters<AgentClient['listMessageChanges']>[1]) {
      expect(opts).toMatchObject({ afterCursor: '20', upperCursor: '21', storeId: 'store' });
      return {
        storeId: 'store',
        sessionId: id,
        afterCursor: opts.afterCursor,
        upperCursor: opts.upperCursor,
        nextCursor: badCursor ? opts.afterCursor : opts.upperCursor,
        highWaterSeq: opts.upperSeq!,
        nextAfterSeq: null,
        messages: [{ ...user, ...(foreignDelta ? { content: 'changed' } : {}) }],
        removedIds: [],
      };
    },
    async readMessageText(
      id: string,
      messageId: string,
      query: Parameters<AgentClient['readMessageText']>[2],
    ) {
      expect(id).toBe(session.id);
      expect(messageId).toBe(user.id);
      expect(query).toMatchObject({ storeId: 'store', sha256, seq: user.seq });
      textOffsets.push(query.offset);
      const start = Number(query.offset);
      const data = promptBytes.subarray(start, start + 65536);
      return {
        storeId: 'store',
        sessionId: id,
        messageId,
        seq: user.seq,
        sha256,
        bytes: String(promptBytes.length),
        offset: query.offset,
        nextOffset: String(start + data.length),
        data: badText ? 'd3Jvbmc=' : data.toString('base64'),
      };
    },
    async getExecution(id: string) {
      expect(id).toBe('original-model');
      return {
        id,
        kind: 'model',
        originStoreId: 'original-store',
        sessionId: 'original',
        runId: 'original-run',
      };
    },
    async getModelOutput(
      sourceId: string,
      executionId: string,
      opts: Parameters<AgentClient['getModelOutput']>[2],
    ) {
      expect(sourceId).toBe('original');
      expect(executionId).toBe('original-model');
      expect(opts).toMatchObject({ expectedStoreId: 'store' });
      return {
        storeId: 'store',
        sessionId: sourceId,
        runId: 'original-run',
        executionId,
        contentBytes: String(Buffer.byteLength(reply)),
        reasoningBytes: String(Buffer.byteLength(reasoning)),
        output: { content: reply, reasoning, toolCalls: [], complete: true },
      };
    },
  } satisfies Partial<Record<keyof AgentClient, unknown>>;
  const main = new NativeCaller(client as unknown as AgentClient, () => {});
  type Invoke = (event: IpcMainInvokeEvent, payload: unknown) => Promise<NativeReply>;
  const handlers = new Map<string, Invoke>();
  const ipcMain = {
    handle: (channel: string, handler: Invoke) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  } as unknown as IpcMain;
  const rendererUrl = 'file:///kite-desktop/index.html';
  const senderFrame = { url: rendererUrl };
  const sender = { mainFrame: senderFrame };
  const window = {
    webContents: sender,
    isDestroyed: () => windowClosed,
  } as unknown as BrowserWindow;
  const event = { sender, senderFrame } as unknown as IpcMainInvokeEvent;
  const dispose = registerNativeIpc({
    ipcMain,
    rendererUrl,
    window: () => window,
    caller: async () => main,
    writeSessionMarkdown: (text) => copied.push(text),
  });
  const send = (payload = request) => handlers.get(nativeChannel)!(event, payload);
  try {
    await main.invoke({ method: 'attach' });
    await main.invoke({ method: 'directory', generation: 1 });
    expect(await send()).toEqual({ ok: true, value: null });
    expect(pages).toEqual(['0', '100']);
    expect(textOffsets.length).toBeGreaterThan(16);
    expect(promptBytes.length).toBeGreaterThan(1048576);
    expect(copied).toEqual([
      `# 会话 \\#1\n\n## 用户\n\n${prompt}\n\n## 助手\n\n${reply}\n\n## 助手（未完成）\n\n已保存的未完成正文\n`,
    ]);

    foreignDelta = true;
    expect(await send()).toEqual({ ok: false, code: 'session_markdown_history_changed' });
    foreignDelta = false;
    badCursor = true;
    expect(await send()).toEqual({ ok: false, code: 'session_markdown_unavailable' });
    badCursor = false;
    badText = true;
    expect(await send()).toEqual({ ok: false, code: 'session_markdown_unavailable' });
    badText = false;
    deleted = true;
    expect(await send()).toEqual({ ok: false, code: 'session_markdown_unavailable' });
    deleted = false;
    expect(await send({ ...request, sessionId: 'foreign-row' })).toEqual({
      ok: false,
      code: 'session_markdown_unavailable',
    });
    closeDuringRead = true;
    expect(await send()).toEqual({ ok: false, code: 'native_sender_denied' });
    expect(copied).toHaveLength(1);
  } finally {
    dispose();
    await main.close();
  }
});
