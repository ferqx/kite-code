import { expect, test } from 'bun:test';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import type { NativeCaller } from '../../electron/native-caller';
import { decodeNativeRequest, registerNativeIpc } from '../../electron/native-ipc';
import { NativeUploadedFilePreview } from '../../electron/uploaded-file-preview';
import { type NativeReply, nativeChannel } from '../../src/native-bridge';

test('real Main reselect retires old local handle and reopens stable same-inode message link under fresh scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-local-reopen-'));
  const file = join(root, 'same.txt');
  writeFileSync(file, 'first');
  const frame = { url: pathToFileURL(join(root, 'index.html')).href };
  const contents = { mainFrame: frame };
  const window = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  let selected = 'session-a',
    viewSelection = 1,
    checked = 0,
    allow = true;
  let handler!: (event: IpcMainInvokeEvent, payload: unknown) => Promise<NativeReply>;
  function scopeFor(generation: number, request: { viewSelection: number; historyEpoch: number }) {
    expect(generation).toBe(1);
    if (
      !allow ||
      selected !== 'session-a' ||
      request.viewSelection !== viewSelection ||
      request.historyEpoch !== 0
    )
      throw Error('native_selection_changed');
    return { storeId: 'store', sessionId: selected };
  }
  const caller = {
    assertGeneration(generation: number) {
      expect(generation).toBe(1);
    },
    checkOutputGeneration(generation: number) {
      expect(generation).toBe(1);
    },
    startsSelectionActivation(request: { sessionId: string }) {
      return request.sessionId !== selected;
    },
    async invoke(request: { method: string; sessionId: string }) {
      if (request.method === 'select') {
        selected = request.sessionId;
        viewSelection++;
      }
      return null;
    },
    messagePreviewScope: scopeFor,
    localInputFilePreview(
      request: { generation: number; viewSelection: number; historyEpoch: number },
      index: number,
    ) {
      const scope = scopeFor(request.generation, request);
      if (index !== 0) throw Error('local_preview_unavailable');
      return {
        scope,
        name: 'same.txt',
        authorize: async (consume: (path: string) => Promise<void>) => consume(file),
        check: () => scopeFor(request.generation, request),
      };
    },
    uploadedFilePreview(request: {
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      referenceId: string;
    }) {
      const scope = scopeFor(request.generation, request);
      const check = () => {
        scopeFor(request.generation, request);
      };
      return {
        scope,
        preview: new NativeUploadedFilePreview({
          key: JSON.stringify([
            request.generation,
            request.viewSelection,
            request.historyEpoch,
            request.referenceId,
          ]),
          name: 'same.txt',
          reference: {
            id: request.referenceId,
            storeId: scope.storeId,
            sessionId: scope.sessionId,
            hash: 'a'.repeat(64),
            size: '5',
            mediaType: 'text/plain',
          },
          check,
          verify: async () => check(),
          read: async () => Buffer.from('first'),
          renderPdf: async () => {
            throw Error('unused');
          },
          stream: async () => {
            throw Error('unused');
          },
        }),
      };
    },
    async openMessageFile(
      request: { messageId: string; path: string },
      perform: (editor: 'vscode', path: string) => Promise<void>,
    ) {
      if (request.messageId !== 'message-a' || request.path !== 'same.txt')
        throw Error('file_change_message_unavailable');
      checked++;
      await perform('vscode', file);
    },
  } as unknown as NativeCaller;
  const stop = registerNativeIpc({
    ipcMain: {
      handle(channel: string, value: typeof handler) {
        if (channel === nativeChannel) handler = value;
      },
      removeHandler() {},
    } as unknown as IpcMain,
    window: () => window,
    rendererUrl: frame.url,
    caller: async () => caller,
  });
  const select = (sessionId: string) =>
    handler(event, { method: 'select', generation: 1, sessionId });
  const open = (expectedSourceIdentity?: string, view = viewSelection) =>
    handler(event, {
      method: 'messageFile.open',
      generation: 1,
      viewSelection: view,
      historyEpoch: 0,
      messageId: 'message-a',
      path: 'same.txt',
      editor: 'vscode',
      ...(expectedSourceIdentity === undefined ? {} : { expectedSourceIdentity }),
    });
  const proof = (reply: NativeReply) => {
    expect(reply.ok).toBe(true);
    if (
      !reply.ok ||
      !reply.value ||
      !('kind' in reply.value) ||
      (reply.value.kind !== 'messageFile.preview' && reply.value.kind !== 'input.file.preview') ||
      !('handleId' in reply.value)
    )
      throw Error('fixture_invalid');
    const value = reply.value as typeof reply.value & { sourceIdentity?: string };
    return { handleId: String(value.handleId), sourceIdentity: value.sourceIdentity };
  };
  try {
    const first = proof(await open());
    expect(await select('session-b')).toMatchObject({ ok: true });
    expect(
      await handler(event, {
        method: 'localPreview.check',
        generation: 1,
        handleId: first.handleId,
      }),
    ).toEqual({ ok: false, code: 'local_preview_released' });
    expect(await select('session-a')).toMatchObject({ ok: true });
    expect(first.sourceIdentity).toMatch(/^[a-f0-9]{64}$/);
    const restored = proof(await open(first.sourceIdentity));
    expect(restored.handleId).not.toBe(first.handleId);
    expect(restored.sourceIdentity).toBe(first.sourceIdentity);
    expect(checked).toBe(2);
    expect(await open(first.sourceIdentity, 1)).toMatchObject({
      ok: false,
      code: 'native_selection_changed',
    });
    allow = false;
    expect(await open(first.sourceIdentity)).toMatchObject({
      ok: false,
      code: 'native_selection_changed',
    });
    allow = true;
    await select('session-b');
    await select('session-a');
    writeFileSync(file, 'changed content');
    const edited = proof(await open(first.sourceIdentity));
    expect(edited.sourceIdentity).toBe(first.sourceIdentity); // fresh authorized same inode; updated data is permitted
    await select('session-b');
    await select('session-a');
    const replacement = join(root, 'replacement.txt');
    writeFileSync(replacement, 'replacement');
    renameSync(replacement, file);
    expect(await open(first.sourceIdentity)).toEqual({ ok: false, code: 'local_preview_changed' });
    expect(proof(await open()).sourceIdentity).not.toBe(first.sourceIdentity); // deliberate fresh user click
    const openInput = (
      selector: { fileIndex: number } | { referenceId: string },
      expectedSourceIdentity?: string,
    ) =>
      handler(event, {
        method: 'input.file.preview',
        generation: 1,
        viewSelection,
        historyEpoch: 0,
        messageId: 'message-a',
        ...selector,
        ...(expectedSourceIdentity === undefined ? {} : { expectedSourceIdentity }),
      });
    const indexed = proof(await openInput({ fileIndex: 0 }));
    const uploaded = proof(await openInput({ referenceId: 'reference-a' }));
    expect(indexed.sourceIdentity).toMatch(/^[a-f0-9]{64}$/);
    expect(uploaded.sourceIdentity).toMatch(/^[a-f0-9]{64}$/);
    await select('session-b');
    await select('session-a');
    const freshIndexed = proof(await openInput({ fileIndex: 0 }, indexed.sourceIdentity));
    const freshUploaded = proof(
      await openInput({ referenceId: 'reference-a' }, uploaded.sourceIdentity),
    );
    expect(freshIndexed.sourceIdentity).toBe(indexed.sourceIdentity);
    expect(freshIndexed.handleId).not.toBe(indexed.handleId);
    expect(freshUploaded.sourceIdentity).toBe(uploaded.sourceIdentity);
    expect(freshUploaded.handleId).not.toBe(uploaded.handleId);
    const overlappingRestore = proof(
      await openInput({ referenceId: 'reference-a' }, uploaded.sourceIdentity),
    );
    expect(overlappingRestore.handleId).not.toBe(freshUploaded.handleId);
    expect(
      await handler(event, {
        method: 'localPreview.release',
        generation: 1,
        handleId: freshUploaded.handleId,
      }),
    ).toEqual({ ok: true, value: null });
    expect(
      await handler(event, {
        method: 'localPreview.check',
        generation: 1,
        handleId: overlappingRestore.handleId,
      }),
    ).toEqual({ ok: true, value: null });
    const clicked = proof(await openInput({ referenceId: 'reference-a' }));
    expect(clicked.handleId).not.toBe(overlappingRestore.handleId);
    expect(
      await handler(event, {
        method: 'localPreview.release',
        generation: 1,
        handleId: overlappingRestore.handleId,
      }),
    ).toEqual({ ok: true, value: null });
    expect(
      await handler(event, {
        method: 'localPreview.check',
        generation: 1,
        handleId: clicked.handleId,
      }),
    ).toEqual({ ok: true, value: null });
    // Ordinary initial duplicate opens continue sharing the same ordinary lease.
    expect(proof(await openInput({ referenceId: 'reference-a' })).handleId).toBe(clicked.handleId);

    expect(await openInput({ referenceId: 'reference-b' }, uploaded.sourceIdentity)).toEqual({
      ok: false,
      code: 'local_preview_changed',
    });
    expect(await openInput({ referenceId: 'reference-a' }, 'invalid')).toEqual({
      ok: false,
      code: 'invalid_native_request',
    });
    expect(() =>
      decodeNativeRequest({
        method: 'messageFile.open',
        generation: 1,
        viewSelection,
        historyEpoch: 0,
        messageId: 'message-a',
        path: 'same.txt',
        editor: 'vscode',
        expectedSourceIdentity: 'invalid',
      }),
    ).toThrow('invalid_native_request');
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});
