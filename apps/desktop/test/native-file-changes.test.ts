import { expect, test } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentClient, Execution, Json, Message } from '@kite-ai/client';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { directoryLink } from '../../../tests/fixtures/test-filesystem';
import { DesktopFileApplications } from '../electron/desktop-file-applications';
import { editorFileTarget, openEditor } from '../electron/editor';
import { NativeFileChanges, nativeFileReceiptFacts } from '../electron/file-changes';
import { openPreviewFile, type PreviewFileHost } from '../electron/file-preview-actions';
import type { NativeCaller } from '../electron/native-caller';
import { decodeNativeRequest, registerNativeIpc } from '../electron/native-ipc';
import { NativeProcessOwner } from '../electron/native-processes';
import { openFromWindowsDesktop } from '../electron/windows-desktop-shell';
import type { NativeFileChangeScope } from '../src/file-changes-bridge';
import { type NativeReply, nativeChannel } from '../src/native-bridge';
import { nativePreviewLayoutChannel } from '../src/native-preview-layout-bridge';

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-native-files-'))),
    workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const path = 'nested/space name 雪.txt',
    text = 'confirmed old bytes\r\n';
  mkdirSync(dirname(join(workspace, path)));
  writeFileSync(join(workspace, path), text);
  const stat = statSync(join(workspace, path), { bigint: true });
  const baseline = {
    hash: createHash('sha256').update(text).digest('hex'),
    size: Buffer.byteLength(text),
    device: String(stat.dev),
    inode: String(stat.ino),
  };
  let scope: NativeFileChangeScope = {
    generation: 1,
    viewSelection: 1,
    historyEpoch: 0,
    storeId: 'store',
    sessionId: 's',
    workspaceId: 'w',
  };
  const messages = new Map<string, Message>(),
    executions = new Map<string, Execution>(),
    reads: string[] = [];
  function add(
    id: string,
    definitionId = 'files.write',
    status: Execution['status'] = 'succeeded',
    saved = true,
    version = '2',
  ) {
    const content = JSON.stringify({ path, baseline });
    messages.set(id, {
      id,
      sessionId: 's',
      runId: `run-${id}`,
      seq: String(messages.size + 1),
      status: 'complete',
      role: 'tool',
      content,
      toolCallId: 'repeated-call',
      sourceIds: [`execution-${id}`],
    });
    executions.set(`execution-${id}`, {
      id: `execution-${id}`,
      originStoreId: 'store',
      sessionId: 's',
      runId: `run-${id}`,
      kind: 'tool',
      definitionId,
      definitionVersion: version,
      status,
      resultRevision: '1',
      cancelRequestedAt: null,
      result: {
        outcome: status,
        content,
        ...(saved
          ? {
              details: {
                fileChange: {
                  version: 1,
                  format: 'file_content',
                  path,
                  before: null,
                  after: baseline,
                  text: 'SAVED_ORIGINAL_TOOL_PREVIEW',
                  truncated: false,
                },
              },
            }
          : {}),
      },
    });
  }
  for (const id of ['first', 'second']) add(id);
  add('mcp', 'mcp.other.write');
  add('unknown', 'files.write', 'outcome_unknown');
  add('old', 'files.edit', 'succeeded', false);
  add('unsupported', 'files.write', 'succeeded', true, 'future');
  const registered = { id: 'w', name: 'owned', rootUri: pathToFileURL(workspace).href };
  const client = {
    serverInfo: { storeId: 'store' },
    verifyConnection: async () => {},
    getWorkspace: async () => registered,
    getView: async (id: string) => ({ storeId: 'store', session: { id, workspaceId: 'w' } }),
    getRun: async (id: string) => {
      const execution = [...executions.values()].find((entry) => entry.runId === id);
      const message = [...messages.values()].find(
        (entry) => (entry.originMessage?.runId ?? entry.runId) === id,
      );
      return {
        id,
        sessionId: execution?.sessionId ?? message?.originMessage?.sessionId ?? message?.sessionId,
        originStoreId: 'store',
        originCommandId: `command-${id}`,
      };
    },
    getExecution: async (id: string) => {
      reads.push(id);
      return executions.get(id)!;
    },
  } as unknown as AgentClient;
  const manager = new NativeFileChanges(
    client,
    () => scope,
    (id) => messages.get(id),
    () => registered,
    [join(workspace, 'protected')],
  );
  return {
    root,
    workspace,
    path,
    client,
    manager,
    messages,
    executions,
    reads,
    add,
    get scope() {
      return scope;
    },
    set scope(value) {
      scope = value;
    },
    async list(ids = ['first', 'second', 'mcp', 'unknown', 'old', 'unsupported']) {
      return manager.list({
        readId: crypto.randomUUID(),
        messageIds: ids,
        viewSelection: scope.viewSelection,
        historyEpoch: scope.historyEpoch,
      });
    },
    close() {
      manager.release();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('only a unique exact delivery path in the observed assistant Run can redirect a click', async () => {
  const f = fixture();
  const key = (path: string) =>
    createHash('sha256')
      .update(JSON.stringify(['store', 's', path]))
      .digest('hex');
  const path = '/removed/job/out/预览 #1.svg';
  const file = {
    storeId: 'store',
    sessionId: 's',
    ownerRunId: 'run',
    fileId: 'file',
    locator: { kind: 'delivery' as const, key: 'delivery/key' },
    name: '预览 #1.svg',
    mediaType: 'image/svg+xml',
    size: '42',
    publishedAt: '',
    stagingKey: key(path),
    replyKeys: [key('slides/预览 #1.svg'), key('/project/slides/预览 #1.svg')],
  };
  const input = { messageId: 'reply', viewSelection: 1, historyEpoch: 0, path };
  const message: Message = {
    id: 'reply',
    sessionId: 's',
    runId: 'run',
    role: 'assistant',
    seq: '7',
    status: 'complete',
    content: `[预览](<${path}>)`,
  };
  try {
    f.messages.set('reply', message);
    let ambiguous = false;
    let revision = '1';
    f.client.queryOutputFiles = async ({ scope, runId, beforeKey }, options) => {
      expect(scope).toEqual({ storeId: 'store', sessionId: 's' });
      expect(runId).toBe('run');
      expect(options?.includeStagingKey).toBe(true);
      return {
        scope,
        collections: [],
        revision: beforeKey ? revision : '1',
        items: beforeKey
          ? [file]
          : [
              {
                ...file,
                fileId: 'other',
                replyKeys: undefined,
                stagingKey: ambiguous ? key(path) : key('/other/job/out/预览 #1.svg'),
              },
            ],
        nextCursor: beforeKey ? undefined : 'page-2',
      };
    };
    const lookup = (path: string) => f.manager.replyDelivery({ ...input, path });
    // A historical reply must still resolve the exact target used by its card
    // after the workspace bytes have changed or disappeared.
    const relativePath = 'slides/' + file.name;
    const original = join(f.workspace, relativePath);
    mkdirSync(dirname(original));
    writeFileSync(original, 'original');
    const card = await lookup(relativePath);
    expect(card).toEqual(file);
    writeFileSync(original, 'replacement');
    expect(await lookup(relativePath)).toEqual(card);
    rmSync(original);
    expect(await lookup(relativePath)).toEqual(card);
    for (const value of [path, './slides/预览 #1.svg', '/project/slides/预览 #1.svg'])
      expect(await lookup(value)).toEqual(file);
    for (const value of ['预览 #1.svg', '/unknown/预览 #1.svg', './../slides/预览 #1.svg'])
      expect(await lookup(value)).toBeUndefined();
    const alias = 'slides/预览 #1.SVG';
    const verified = {
      ...file,
      replyTargetKeys: [
        createHash('sha256')
          .update(JSON.stringify(['store', 's', message.id, alias]))
          .digest('hex'),
      ],
    };
    const query = f.client.queryOutputFiles;
    f.client.queryOutputFiles = async ({ scope }) => ({
      scope,
      items: [verified],
      collections: [],
      revision: '1',
    });
    expect(await lookup(alias)).toEqual(verified);
    expect(await lookup(relativePath)).toBeUndefined();
    f.messages.set('other', { ...message, id: 'other' });
    expect(
      await f.manager.replyDelivery({ ...input, messageId: 'other', path: alias }),
    ).toBeUndefined();
    f.client.queryOutputFiles = query;
    ambiguous = true;
    await expect(lookup(path)).rejects.toMatchObject({ code: 'file_editor_target_unavailable' });
    ambiguous = false;
    revision = '2';
    await expect(lookup(path)).rejects.toMatchObject({ code: 'output_source_observation_changed' });
    f.messages.set('reply', { ...message, role: 'user' });
    expect(await lookup(path)).toBeUndefined();
    f.messages.set('reply', message);
    f.client.queryOutputFiles = async ({ scope }) => {
      f.scope = { ...f.scope, viewSelection: 2 };
      return { scope, items: [file], collections: [], revision: '1' };
    };
    await expect(lookup(path)).rejects.toMatchObject({ code: 'native_selection_changed' });
  } finally {
    f.close();
  }
});

for (const version of ['2', '3'])
  test(`historical output reads the exact immutable receipt in UTF-8 pages after the current file changes (version=${version})`, async () => {
    const f = fixture();
    try {
      const execution = f.executions.get('execution-first')!;
      execution.definitionVersion = version;
      const text = 'a'.repeat(65535) + '中文🙂 historical tail';
      const bytes = Buffer.from(text);
      const old = JSON.parse((execution.result as { content: string }).content);
      const baseline = {
        ...old.baseline,
        hash: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      };
      const ref = {
        id: 'snapshot-original',
        size: String(bytes.length),
        mediaType: 'text/plain',
        scope: { kind: 'execution', id: execution.id },
      };
      const content = JSON.stringify({ path: f.path, baseline });
      execution.result = {
        outcome: 'succeeded',
        content,
        artifactRefs: [ref],
        details: { fileOutput: { path: f.path, snapshot: ref } },
      };
      f.messages.get('first')!.content = content;
      f.client.readArtifact = async (sessionId, input, options) => {
        expect(sessionId).toBe('s');
        expect(input).toMatchObject({ expectedStoreId: 'store', refId: ref.id, scope: ref.scope });
        expect(options?.expectedReference?.hash).toBe(baseline.hash);
        return {
          content: bytes,
          reference: {
            ...ref,
            storeId: 'store',
            hash: baseline.hash,
            scope: { kind: 'execution', id: execution.id },
          },
        };
      };
      writeFileSync(join(f.workspace, f.path), 'later editable content');
      const page = await f.list(['first']);
      expect(page.entries[0]).toMatchObject({ snapshot: true, preview: 'available' });
      const first = await f.manager.detail(page.entries[0]!.changeId, 'snapshot-1');
      expect(first.text).toBe('a'.repeat(65535));
      expect(first.nextOffset).toBe(65535);
      const last = await f.manager.detail(
        page.entries[0]!.changeId,
        'snapshot-2',
        first.nextOffset!,
      );
      expect(last.text).toBe('中文🙂 historical tail');
      expect(last.nextOffset).toBeNull();
      expect(first.text! + last.text!).toBe(text);
    } finally {
      f.close();
    }
  });

test('PC file list accepts exact succeeded file receipts, retains repeated calls independently, and explicitly leaves old/unknown formats unavailable', async () => {
  const f = fixture();
  try {
    const page = await f.list();
    expect(page.entries.map((entry) => entry.messageId)).toEqual([
      'first',
      'second',
      'old',
      'unsupported',
    ]);
    expect(page.entries[0]!.changeId).not.toBe(page.entries[1]!.changeId);
    expect(page.entries.map((entry) => entry.preview)).toEqual([
      'available',
      'available',
      'unavailable',
      'unavailable',
    ]);
    expect(page.entries[3]!.path).toBeUndefined();
    expect(page.entries[3]!.openable).toBe(false);
    writeFileSync(join(f.workspace, f.path), 'external current contents');
    const detail = await f.manager.detail(page.entries[0]!.changeId, 'body');
    expect(detail.text).toBe('SAVED_ORIGINAL_TOOL_PREVIEW');
    expect(await f.manager.detail(page.entries[2]!.changeId, 'old-body')).toEqual({
      kind: 'fileChanges.detail',
      changeId: page.entries[2]!.changeId,
    });
    const opened: [string, string][] = [];
    await f.manager.open(page.entries[0]!.changeId, 'zed', async (editor, target) => {
      opened.push([editor, target]);
    });
    expect(opened).toEqual([['zed', join(f.workspace, f.path)]]);
    expect(f.reads).toContain('execution-first');
    expect(f.reads).toContain('execution-second');
    f.scope = { ...f.scope, historyEpoch: 1 };
    const before = f.reads.length;
    await expect(
      f.manager.open(page.entries[0]!.changeId, 'vscode', async () => {
        throw Error('must not launch');
      }),
    ).rejects.toMatchObject({ code: 'file_change_observation_unavailable' });
    expect(f.reads.length).toBe(before);
  } finally {
    f.close();
  }
});

test('history opens the original execution checkout and never substitutes a same-named project file', async () => {
  const f = fixture();
  try {
    const execution = f.executions.get('execution-first')!;
    execution.executionRootEpoch = '3';
    const checkout = join(f.root, 'checkout');
    mkdirSync(dirname(join(checkout, f.path)), { recursive: true });
    renameSync(join(f.workspace, f.path), join(checkout, f.path));
    writeFileSync(join(f.workspace, f.path), 'unrelated project file');
    let epoch = '3';
    f.client.getSessionExecutionRoot = async (sessionId, options) => {
      expect(options.executionId).toBe(execution.id);
      return {
        storeId: options.storeId,
        sessionId,
        workspaceId: options.workspaceId,
        rootUri: pathToFileURL(checkout).href,
        revision: 'a'.repeat(64),
        epoch,
      };
    };
    const opened: string[] = [];
    const perform = async (_editor: string, target: string) => {
      opened.push(target);
    };
    const item = (await f.list(['first'])).entries[0]!;
    await f.manager.open(item.changeId, 'zed', perform);
    epoch = '4';
    await expect(f.manager.open(item.changeId, 'zed', perform)).rejects.toMatchObject({
      code: 'workspace_directory_unavailable',
    });
    delete execution.executionRootEpoch;
    const legacy = (await f.list(['first'])).entries[0]!;
    await expect(f.manager.open(legacy.changeId, 'zed', perform)).rejects.toMatchObject({
      code: 'file_editor_target_unavailable',
    });
    expect(opened).toEqual([join(checkout, f.path)]);
  } finally {
    f.close();
  }
});

test('editor opening rechecks actual registered root identity, confines symlinks and protected files, and keeps same-Workspace Fork history readable', async () => {
  const f = fixture();
  let opened = 0;
  const perform = async () => {
    opened++;
  };
  try {
    const message = f.messages.get('first')!;
    f.messages.set('copy', {
      ...message,
      id: 'copy',
      runId: null,
      originMessage: {
        storeId: 'store',
        sessionId: 'original',
        messageId: 'first',
        runId: message.runId,
      },
    });
    f.executions.get('execution-first')!.sessionId = 'original';
    const copied = (await f.list(['copy'])).entries[0]!;
    expect(copied.openable).toBe(true);
    expect((await f.manager.detail(copied.changeId, 'copy-body')).text).toBe(
      'SAVED_ORIGINAL_TOOL_PREVIEW',
    );
    await f.manager.open(copied.changeId, 'textedit', perform);
    expect(opened).toBe(1);
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    const outsideFile = join(outside, 'space name 雪.txt');
    writeFileSync(outsideFile, 'outside');
    // Both paths resolve to a real regular file outside the registered Workspace.
    // Windows traverses a junction in the parent; POSIX traverses the file symlink.
    const alias =
      process.platform === 'win32' ? dirname(join(f.workspace, f.path)) : join(f.workspace, f.path);
    rmSync(alias, { recursive: true });
    if (process.platform === 'win32') directoryLink(outside, alias);
    else symlinkSync(outsideFile, alias);
    expect(realpathSync(join(f.workspace, f.path))).toBe(outsideFile);
    await expect(f.manager.open(copied.changeId, 'vscode', perform)).rejects.toMatchObject({
      code: 'file_editor_target_unavailable',
    });
    expect(opened).toBe(1);
    rmSync(alias, { recursive: true });
    if (process.platform === 'win32') mkdirSync(alias);
    writeFileSync(join(f.workspace, f.path), 'current ordinary file');
    renameSync(f.workspace, `${f.workspace}-old`);
    mkdirSync(f.workspace);
    mkdirSync(dirname(join(f.workspace, f.path)));
    writeFileSync(join(f.workspace, f.path), 'replacement root');
    await expect(f.manager.open(copied.changeId, 'vscode', perform)).rejects.toMatchObject({
      code: 'workspace_directory_unavailable',
    });
    expect(opened).toBe(1);
    expect(() => editorFileTarget(f.workspace, '../outside')).toThrow();
    expect(() => editorFileTarget(f.workspace, 'bad\nname')).toThrow();
    const foreign = (await f.list(['copy'])).entries[0]!;
    f.client.getView = (async (id: string) => ({
      storeId: 'store',
      session: { id, workspaceId: 'other' },
    })) as unknown as AgentClient['getView'];
    await expect(f.manager.open(foreign.changeId, 'vscode', perform)).rejects.toMatchObject({
      code: 'file_editor_target_unavailable',
    });
    expect(opened).toBe(1);
    const result = f.executions.get('execution-second')!.result as Record<string, unknown>;
    mkdirSync(join(f.workspace, 'protected'));
    writeFileSync(join(f.workspace, 'protected/file'), 'protected');
    result.content = JSON.stringify({
      path: 'protected/file',
      baseline: JSON.parse(String(result.content)).baseline,
    });
    f.messages.get('second')!.content = String(result.content);
    const protectedEntry = (await f.list(['second'])).entries[0]!;
    await expect(f.manager.open(protectedEntry.changeId, 'vscode', perform)).rejects.toMatchObject({
      code: 'file_editor_target_unavailable',
    });
    expect(opened).toBe(1);
  } finally {
    f.close();
  }
});

test('closing a file read aborts only its GET and rejects a late result; mismatched original Run cannot supply a preview', async () => {
  const f = fixture();
  try {
    const entry = (await f.list(['first'])).entries[0]!;
    let release!: (execution: Execution) => void,
      signal: AbortSignal | undefined,
      started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.client.getExecution = async (_id, options) => {
      signal = options?.signal;
      started();
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const reading = f.manager.detail(entry.changeId, 'held');
    await ready;
    f.manager.close('held');
    expect(signal!.aborted).toBe(true);
    release(f.executions.get('execution-first')!);
    await expect(reading).rejects.toMatchObject({ code: 'native_selection_changed' });
    f.client.getExecution = async (id) => f.executions.get(id)!;
    f.executions.get('execution-first')!.runId = 'another-run';
    await expect(f.manager.detail(entry.changeId, 'wrong-run')).rejects.toMatchObject({
      code: 'file_change_identity_mismatch',
    });
  } finally {
    f.close();
  }
});

test('finite editor IPC confines receipt and clicked Markdown targets and rechecks a replaced frame immediately before launch', async () => {
  const valid = {
    method: 'fileChanges.open',
    generation: 1,
    changeId: 'observed',
    editor: 'vscode',
  } as const;
  const clicked = {
    method: 'messageFile.open',
    generation: 1,
    viewSelection: 1,
    historyEpoch: 0,
    messageId: 'message',
    path: 'space 雪.ts',
    line: 94,
    editor: 'vscode',
  } as const;
  expect(decodeNativeRequest(valid)).toEqual(valid);
  expect(decodeNativeRequest(clicked)).toEqual(clicked);
  for (const path of ['C:/Project/新品 #1 终稿.pptx', 'C:\\Project\\新品 #1 终稿.pptx']) {
    const absolute = { ...clicked, path };
    if (process.platform === 'win32') expect(decodeNativeRequest(absolute)).toEqual(absolute);
    else expect(() => decodeNativeRequest(absolute)).toThrow();
  }
  for (const invalid of [
    { ...valid, path: '/arbitrary' },
    { ...valid, editor: '/bin/sh' },
    { ...valid, workspaceId: 'w' },
    { ...clicked, root: '/arbitrary' },
    { ...clicked, path: 'file:///outside' },
    { ...clicked, path: 'C:relative.pptx' },
    { ...clicked, path: 'x://server/shared.pptx' },
    { ...clicked, path: 'line\nfile' },
    { ...clicked, line: 0 },
    { ...clicked, line: 2.5 },
    { ...clicked, line: '94' },
    { ...clicked, line: Number.MAX_SAFE_INTEGER + 1 },
    { ...clicked, editor: '/bin/sh' },
    { ...clicked, viewSelection: 0 },
    {
      method: 'fileChanges.list',
      generation: 1,
      readId: 'r',
      viewSelection: 1,
      historyEpoch: 0,
      messageIds: Array.from({ length: 33 }, (_, index) => `m${index}`),
    },
  ])
    expect(() => decodeNativeRequest(invalid)).toThrow();
  const frame = { url: pathToFileURL(join(tmpdir(), 'owned', 'index.html')).href },
    contents = { mainFrame: frame };
  const window = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  let handler!: (event: IpcMainInvokeEvent, payload: unknown) => Promise<NativeReply>,
    launches = 0,
    replace = false;
  const caller = {
    async openChangedFile(
      _request: unknown,
      perform: Parameters<NativeCaller['openChangedFile']>[1],
    ) {
      if (replace) contents.mainFrame = { url: frame.url };
      await perform('vscode', '/qualified/file', undefined, () => {});
    },
    async openMessageFile(
      request: typeof clicked,
      perform: Parameters<NativeCaller['openMessageFile']>[1],
    ) {
      if (replace) contents.mainFrame = { url: frame.url };
      await perform('vscode', '/qualified/file', request.line, () => {});
    },
  } as unknown as NativeCaller;
  const remove = registerNativeIpc({
    ipcMain: {
      handle(channel: string, value: typeof handler) {
        expect([nativeChannel, nativePreviewLayoutChannel]).toContain(channel);
        if (channel !== nativeChannel) return;
        handler = value;
      },
      removeHandler() {},
    } as unknown as IpcMain,
    window: () => window,
    rendererUrl: frame.url,
    caller: async () => caller,
    openEditor: async (editor, target, line) => {
      expect(editor).toBe('vscode');
      expect(target).toBe('/qualified/file');
      expect(line).toBe(launches === 0 ? undefined : 94);
      launches++;
    },
  });
  try {
    expect(await handler(event, valid)).toEqual({ ok: true, value: null });
    expect(launches).toBe(1);
    expect(await handler(event, clicked)).toEqual({ ok: true, value: null });
    expect(launches).toBe(2);
    replace = true;
    expect(await handler(event, clicked)).toEqual({ ok: false, code: 'native_sender_denied' });
    contents.mainFrame = frame;
    expect(await handler(event, valid)).toEqual({ ok: false, code: 'native_sender_denied' });
    expect(launches).toBe(2);
  } finally {
    remove();
  }
});

test.skipIf(process.platform !== 'darwin')(
  'installed file applications keep identities private and recheck the app and file scope before handoff',
  async () => {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-file-applications-')));
    const editorPath = join(directory, 'Local Editor.app');
    const terminalPath = join(directory, 'Local Terminal.app');
    const target = join(directory, 'space 雪.txt');
    mkdirSync(editorPath);
    mkdirSync(terminalPath);
    writeFileSync(target, 'text');
    const launches: Array<{ command: string; args: readonly string[] }> = [];
    const owner = new NativeProcessOwner((command, args) => {
      launches.push({ command, args });
      const child = new EventEmitter() as ChildProcess;
      queueMicrotask(() => child.emit('close', 0));
      return child;
    });
    const catalog = new DesktopFileApplications(owner, async () => [
      { identity: 'local.editor', path: editorPath, label: 'Local Editor' },
      { identity: 'local.editor', path: editorPath, label: 'Duplicate' },
      { identity: 'com.googlecode.iterm2', path: terminalPath, label: 'Local Terminal' },
      { identity: 'local.missing', path: join(directory, 'Missing.app'), label: 'Missing' },
    ]);
    const host = {
      icon: async () => undefined,
      reveal: () => {},
      openPath: async () => '',
    };
    try {
      const result = await catalog.list(host);
      expect(JSON.stringify(result)).not.toContain(directory);
      expect(result.preferred).toBe('system-default');
      expect(result.applications.map(({ label }) => label)).toEqual([
        '系统默认应用',
        'Finder',
        'Local Editor',
        'iTerm2',
      ]);
      const editor = result.applications.find(({ label }) => label === 'Local Editor')!.id;
      const terminal = result.applications.find(({ label }) => label === 'iTerm2')!.id;
      const check = () => {};
      await expect(
        catalog.open('app:00000000000000000000000000000000', target, undefined, host, check),
      ).rejects.toThrow('file_application_unavailable');
      await expect(
        catalog.open('system-default', join(directory, 'program.command'), undefined, host, check),
      ).rejects.toThrow('file_application_target_unsupported');
      await expect(
        catalog.open(editor, target, undefined, host, () => {
          throw Error('stale_file_scope');
        }),
      ).rejects.toThrow('stale_file_scope');
      expect(launches).toEqual([]);
      await catalog.open(editor, target, undefined, host, check);
      await catalog.open(terminal, target, undefined, host, check);
      expect(launches).toEqual([
        { command: '/usr/bin/open', args: ['-a', editorPath, '--', target] },
        { command: '/usr/bin/open', args: ['-a', terminalPath, '--', directory] },
      ]);
      renameSync(editorPath, join(directory, 'Removed.app'));
      mkdirSync(editorPath);
      await expect(catalog.open(editor, target, undefined, host, check)).rejects.toThrow(
        'file_application_unavailable',
      );
      expect(launches).toHaveLength(2);
    } finally {
      await owner.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'preview app associations use the exact file extension before external handoff',
  async () => {
    const f = fixture();
    const reader = join(f.root, 'PDF App.app');
    const spreadsheet = join(f.root, 'Spreadsheet App.app');
    mkdirSync(reader);
    mkdirSync(spreadsheet);
    const pdf = join(f.root, 'report 雪.PDF');
    const workbook = join(f.root, 'report.xlsx');
    writeFileSync(pdf, '%PDF-1.4');
    writeFileSync(workbook, 'workbook');
    const lookups: Array<string | undefined> = [];
    const launches: string[][] = [];
    const owner = new NativeProcessOwner((_command, args) => {
      launches.push([...args]);
      const child = new EventEmitter() as ChildProcess;
      queueMicrotask(() => child.emit('close', 0));
      return child;
    });
    const catalog = new DesktopFileApplications(owner, async (_processes, extension) => {
      lookups.push(extension);
      if (extension === 'pdf') return [{ identity: 'pdf.app', label: 'PDF App', path: reader }];
      if (extension === 'xlsx')
        return [{ identity: 'sheet.app', label: 'Spreadsheet App', path: spreadsheet }];
      return [];
    });
    const host = { icon: async () => undefined };
    try {
      const pdfApps = (await catalog.listForPreview(pdf, host))!;
      const excelApps = (await catalog.listForPreview(workbook, host))!;
      expect(pdfApps.map(({ label }) => label)).toEqual(['PDF App']);
      expect(excelApps.map(({ label }) => label)).toEqual(['Spreadsheet App']);
      expect(JSON.stringify([pdfApps, excelApps])).not.toContain(f.root);
      expect(await catalog.listForPreview('installer.exe', host)).toBeUndefined();
      const pdfId = pdfApps[0]!.id;
      await expect(catalog.openForPreview(pdfId, workbook, () => {})).rejects.toThrow(
        'preview_application_unavailable',
      );
      await expect(catalog.openForPreview(pdfId, 'installer.exe', () => {})).rejects.toThrow(
        'output_open_in_app_unsupported',
      );
      expect(launches).toEqual([]);
      await catalog.openForPreview(pdfId, pdf, () => {});
      expect(lookups).toEqual(['pdf', 'xlsx']);
      expect(launches).toEqual([['-a', reader, '--', pdf]]);
    } finally {
      await owner.close();
      f.close();
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'Windows asks Explorer to open VS Code on every click including after a failed handoff',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'kite-vscode-handoff-'));
    const registered = join(directory, 'Code.exe');
    const target = 'D:\\repo\\space #%雪.ts';
    const launched: { file?: string; argumentsLine?: string; directory?: string }[] = [];
    const longTarget = join('D:/repo', '雪'.repeat(235) + '.ts');
    writeFileSync(registered, 'This fixture is not an executable.');
    let exitCode = 0;
    const processes = new NativeProcessOwner((executable, args, options) => {
      expect(executable).toBe(
        join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      );
      expect(options.windowsHide).toBe(true);
      expect(args.at(-1)).toContain('$shell.Windows().Item([uint32]8)');
      expect(args.at(-1)).toContain('$desktop.Document.Application.ShellExecute(');
      launched.push({
        file: options.env?.KITE_DESKTOP_OPEN_FILE,
        argumentsLine: options.env?.KITE_DESKTOP_OPEN_ARGS,
        directory: options.env?.KITE_DESKTOP_OPEN_DIRECTORY,
      });
      const child = new EventEmitter() as ChildProcess;
      queueMicrotask(() => child.emit('close', exitCode));
      return child;
    });
    const handoff = {
      vscodeExecutable: registered,
      async openUrl() {
        throw Error('unexpected direct protocol handoff');
      },
    };
    try {
      await openEditor('vscode', target, processes, undefined, handoff);
      await openEditor('vscode', target, processes, 94, handoff);
      exitCode = 1;
      await expect(openEditor('vscode', target, processes, 94, handoff)).rejects.toThrow(
        'windows_desktop_open_failed',
      );
      exitCode = 0;
      await openEditor('vscode', target, processes, 94, handoff);
      await openEditor('vscode', longTarget, processes, undefined, handoff);
      await openEditor('vscode', longTarget, processes, 94, handoff);
      const url = 'vscode://file/D:/repo/space%20%23%25%E9%9B%AA.ts';
      expect(launched).toEqual([
        { file: url, argumentsLine: '', directory: '' },
        { file: `${url}:94:1`, argumentsLine: '', directory: '' },
        { file: `${url}:94:1`, argumentsLine: '', directory: '' },
        { file: `${url}:94:1`, argumentsLine: '', directory: '' },
        {
          file: realpathSync.native(registered),
          argumentsLine: `--reuse-window -- "${longTarget}"`,
          directory: realpathSync.native(directory),
        },
        {
          file: realpathSync.native(registered),
          argumentsLine: `--reuse-window --goto -- "${longTarget}:94:1"`,
          directory: realpathSync.native(directory),
        },
      ]);
      await expect(
        openEditor('vscode', target, processes, 94, {
          ...handoff,
          vscodeExecutable: join(directory, 'Other.exe'),
        }),
      ).rejects.toThrow('文件编辑器不可用');
      expect(launched).toHaveLength(6);
    } finally {
      rmSync(registered);
      rmdirSync(directory);
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'Windows desktop handoff reports a missing local path before asking Explorer to open it',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'kite-missing-desktop-target-'));
    let stderr = '';
    const processes = new NativeProcessOwner((executable, args, options) => {
      const child = spawn(executable, [...args], {
        ...options,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      return child;
    });
    try {
      await expect(
        openFromWindowsDesktop(processes, join(directory, '[missing].txt')),
      ).rejects.toThrow('windows_desktop_open_failed');
      expect(stderr).toContain('Windows desktop target unavailable');
    } finally {
      await processes.close();
      rmdirSync(directory);
    }
  },
  15_000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows preview terminals start in the verified file directory through Explorer',
  async () => {
    const system = join(process.env.SystemRoot!, 'System32');
    const directory = 'D:\\project with spaces';
    const file = join(directory, 'readme.txt');
    const launched: (string | undefined)[][] = [];
    let defaultDistro = false;
    let rejectScope = false;
    const processes = new NativeProcessOwner((executable, args, options) => {
      const registry = executable === join(system, 'reg.exe');
      if (registry) {
        expect(args.slice(-2)).toEqual(['/v', 'DefaultDistribution']);
      } else {
        expect(executable).toBe(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
        expect(args.at(-1)).toContain('$desktop.Document.Application.ShellExecute(');
        launched.push([
          options.env?.KITE_DESKTOP_OPEN_FILE,
          options.env?.KITE_DESKTOP_OPEN_ARGS,
          options.env?.KITE_DESKTOP_OPEN_DIRECTORY,
        ]);
      }
      const child = new EventEmitter() as ChildProcess;
      queueMicrotask(() => child.emit('close', registry && !defaultDistro ? 1 : 0));
      return child;
    });
    const unused = () => {
      throw Error('unexpected preview host action');
    };
    const host: PreviewFileHost = {
      downloadsDirectory: unused,
      openExternal: unused,
      openPath: unused,
      showItemInFolder: unused,
      vscodeExecutable: unused,
    };
    const check = () => {
      if (rejectScope) throw Error('stale_preview');
    };
    await openPreviewFile('terminal', file, host, processes, check);
    await expect(openPreviewFile('wsl', file, host, processes, check)).rejects.toThrow(
      'preview_application_unavailable',
    );
    defaultDistro = true;
    const stale = openPreviewFile('wsl', file, host, processes, check);
    rejectScope = true;
    await expect(stale).rejects.toThrow('stale_preview');
    rejectScope = false;
    await openPreviewFile('wsl', file, host, processes, check);
    expect(launched).toEqual([
      [join(system, 'cmd.exe'), '/d', directory],
      [join(system, 'wsl.exe'), '', directory],
    ]);
    await processes.close();
  },
);

test.skipIf(process.platform !== 'darwin')(
  'macOS VS Code encodes a line location as one file URL',
  async () => {
    const opened: string[] = [];
    const processes = new NativeProcessOwner(() => {
      throw new Error('unexpected child process');
    });
    await openEditor('vscode', '/repo/space #雪.ts', processes, 94, {
      async openUrl(url) {
        opened.push(url);
      },
    });
    expect(opened).toEqual(['vscode://file/repo/space%20%23%E9%9B%AA.ts:94:1']);
  },
);

test('message paths can open local files outside the project under the original reading scope; tool receipts retain their range', async () => {
  const f = fixture(),
    opened: string[] = [];
  const perform = async (editor: string, path: string, line?: number) => {
    opened.push(`${editor}:${path}${line === undefined ? '' : `:${line}`}`);
  };
  try {
    f.add('read', 'files.read', 'succeeded', true, '3');
    const first = (await f.list(['first'])).entries[0]!;
    const targets = await f.manager.list(
      { readId: 'inline', viewSelection: 1, historyEpoch: 0, messageIds: ['first', 'read'] },
      true,
    );
    expect(targets.kind).toBe('fileTargets.page');
    expect(targets.entries.map((entry) => entry.operation)).toEqual(['write', 'read']);
    expect(targets.entries[0]!.changeId).toBe(first.changeId);
    await f.manager.open(first.changeId, 'vscode', perform);
    await f.manager.open(targets.entries[1]!.changeId, 'textedit', perform);
    const message: Message = {
      id: 'answer',
      sessionId: 's',
      runId: 'run',
      seq: '7',
      role: 'assistant',
      status: 'complete',
      content: `[file](${f.path})`,
    };
    f.messages.set(message.id, message);
    const input = {
      messageId: message.id,
      path: f.path,
      line: 94,
      editor: 'zed' as const,
      viewSelection: 1,
      historyEpoch: 0,
    };
    await f.manager.openMessageFile(input, perform);
    expect(opened).toEqual([
      `vscode:${join(f.workspace, f.path)}`,
      `textedit:${join(f.workspace, f.path)}`,
      `zed:${join(f.workspace, f.path)}:94`,
    ]);
    for (const invalid of [
      { ...input, messageId: 'unobserved' },
      { ...input, historyEpoch: 1 },
      { ...input, path: '../missing.txt' },
      { ...input, path: 'protected/file' },
    ])
      await expect(f.manager.openMessageFile(invalid, perform)).rejects.toThrow();
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    const outsideFile = join(outside, '精修 终稿.png');
    writeFileSync(outsideFile, 'outside');
    const linkedPath = process.platform === 'win32' ? 'outside-link/精修 终稿.png' : 'outside-link';
    for (const path of [outsideFile, '../outside/精修 终稿.png']) {
      await f.manager.openMessageFile({ ...input, path, line: undefined }, perform);
      expect(opened.at(-1)).toBe(`zed:${outsideFile}`);
    }
    await expect(
      f.manager.openMessageFile({ ...input, path: outside }, perform),
    ).rejects.toMatchObject({ code: 'file_editor_target_unavailable' });
    expect(() => editorFileTarget(f.workspace, outsideFile)).toThrow();
    if (process.platform === 'win32') directoryLink(outside, join(f.workspace, 'outside-link'));
    else symlinkSync(outsideFile, join(f.workspace, 'outside-link'));
    expect(realpathSync(join(f.workspace, linkedPath))).toBe(outsideFile);
    await f.manager.openMessageFile({ ...input, path: linkedPath, line: undefined }, perform);
    expect(opened.at(-1)).toBe(`zed:${outsideFile}`);
    const protectedDir = join(f.workspace, 'protected');
    const protectedFile = join(protectedDir, 'private.txt');
    mkdirSync(protectedDir);
    writeFileSync(protectedFile, 'private');
    const protectedAlias =
      process.platform === 'win32'
        ? '../outside/private-link/private.txt'
        : '../outside/private-link';
    const alias = join(outside, 'private-link');
    if (process.platform === 'win32') directoryLink(protectedDir, alias);
    else symlinkSync(protectedFile, alias);
    for (const path of [protectedFile, protectedAlias]) {
      await expect(f.manager.openMessageFile({ ...input, path }, perform)).rejects.toMatchObject({
        code: 'file_editor_target_unavailable',
      });
    }
    message.originMessage = {
      storeId: 'store',
      sessionId: 'other',
      messageId: 'source',
      runId: 'original',
    };
    f.client.getView = (async () => ({
      storeId: 'store',
      session: { id: 'other', workspaceId: 'foreign' },
    })) as unknown as AgentClient['getView'];
    await expect(f.manager.openMessageFile(input, perform)).rejects.toMatchObject({
      code: 'file_editor_target_unavailable',
    });
    message.originMessage = undefined;
    const verify = f.client.verifyConnection;
    f.client.verifyConnection = async (options) => {
      const result = await verify(options);
      f.scope = { ...f.scope, viewSelection: 2 };
      return result;
    };
    await expect(f.manager.openMessageFile(input, perform)).rejects.toMatchObject({
      code: 'native_selection_changed',
    });
    expect(opened).toHaveLength(6);
  } finally {
    f.close();
  }
});

test('restored Files receipts and sealed paths retain original provenance without borrowing current disk diff', async () => {
  const f = fixture(),
    opened: string[] = [];
  const perform = async (_editor: string, path: string) => {
    opened.push(path);
  };
  try {
    f.scope = { ...f.scope, storeId: 'restored' };
    f.client.getView = (async (id: string) => ({
      storeId: 'restored',
      session: { id, workspaceId: 'w' },
    })) as unknown as AgentClient['getView'];
    writeFileSync(join(f.workspace, f.path), 'independently changed current bytes');
    f.add('restored-edit', 'files.edit');
    f.add('restored-read', 'files.read', 'succeeded', true, '3');
    const targets = await f.manager.list(
      {
        readId: 'restored-targets',
        messageIds: ['first', 'restored-edit', 'restored-read'],
        viewSelection: 1,
        historyEpoch: 0,
      },
      true,
    );
    expect(targets.entries.map((entry) => entry.operation)).toEqual(['write', 'edit', 'read']);
    expect(targets.entries.every((entry) => entry.openable)).toBe(true);
    const plain = (await f.list(['first'])).entries[0]!;
    expect(plain.openable).toBe(true);
    expect((await f.manager.detail(plain.changeId, 'restored-plain')).text).toBe(
      'SAVED_ORIGINAL_TOOL_PREVIEW',
    );
    const message = f.messages.get('first')!;
    f.messages.set('sealed', {
      ...message,
      id: 'sealed',
      runId: null,
      originMessage: {
        storeId: 'store',
        sessionId: 's',
        messageId: message.id,
        runId: message.runId,
      },
    });
    const sealed = (await f.list(['sealed'])).entries[0]!;
    expect((await f.manager.detail(sealed.changeId, 'restored-sealed')).text).toBe(
      'SAVED_ORIGINAL_TOOL_PREVIEW',
    );
    await f.manager.open(sealed.changeId, 'vscode', perform);
    expect(opened).toEqual([join(f.workspace, f.path)]);
    f.messages.set('sealed-path', {
      id: 'sealed-path',
      sessionId: 's',
      runId: null,
      seq: '20',
      role: 'user',
      status: 'complete',
      content: `[original path](${f.path})`,
      originMessage: { storeId: 'store', sessionId: 's', messageId: 'original-user', runId: null },
    });
    await f.manager.openMessageFile(
      { messageId: 'sealed-path', path: f.path, editor: 'zed', viewSelection: 1, historyEpoch: 0 },
      perform,
    );
    expect(opened).toHaveLength(2);
    f.client.getView = (async (id: string) => ({
      storeId: 'restored',
      session: { id, workspaceId: 'foreign' },
    })) as unknown as AgentClient['getView'];
    const foreign = (await f.list(['sealed'])).entries[0]!;
    expect(foreign.openable).toBe(false);
    expect((await f.manager.detail(foreign.changeId, 'foreign-history')).text).toBe(
      'SAVED_ORIGINAL_TOOL_PREVIEW',
    );
    await expect(f.manager.open(foreign.changeId, 'vscode', perform)).rejects.toMatchObject({
      code: 'file_editor_target_unavailable',
    });
    expect(opened).toHaveLength(2);
  } finally {
    f.close();
  }
});

test('restored Files observation rejects wrong Run provenance and later immutable source rebinding', async () => {
  const f = fixture();
  try {
    f.scope = { ...f.scope, storeId: 'restored' };
    const getRun = f.client.getRun.bind(f.client);
    f.client.getRun = (async (id: string) => ({
      ...(await getRun(id)),
      originStoreId: 'foreign',
    })) as AgentClient['getRun'];
    await expect(f.list(['first'])).rejects.toMatchObject({
      code: 'file_change_identity_mismatch',
    });
    f.client.getRun = getRun;
    const item = (await f.list(['first'])).entries[0]!;
    f.executions.get('execution-first')!.definitionVersion = '3';
    await expect(f.manager.detail(item.changeId, 'rebound')).rejects.toMatchObject({
      code: 'file_change_observation_unavailable',
    });
    f.executions.get('execution-first')!.definitionVersion = '2';
    const result = f.executions.get('execution-first')!.result as {
      details: { fileChange: { text: string } };
    };
    result.details.fileChange.text = 'CHANGED_SAVED_PREVIEW_SAME_REVISION';
    await expect(f.manager.detail(item.changeId, 'result-rebound')).rejects.toMatchObject({
      code: 'file_change_observation_unavailable',
    });
    let opened = 0;
    await expect(
      f.manager.open(item.changeId, 'vscode', async () => {
        opened++;
      }),
    ).rejects.toMatchObject({
      code: 'file_change_observation_unavailable',
    });
    expect(opened).toBe(0);
  } finally {
    f.close();
  }
});

test('paged files.read v4 retains the original baseline-based file target while v3 history stays readable', async () => {
  const f = fixture();
  try {
    f.add('historical-read', 'files.read', 'succeeded', true, '3');
    f.add('paged-read', 'files.read', 'succeeded', true, '4');
    f.add('session-read', 'files.read', 'succeeded', true, '5');
    const targets = await f.manager.list(
      {
        readId: 'paged-targets',
        viewSelection: 1,
        historyEpoch: 0,
        messageIds: ['historical-read', 'paged-read', 'session-read'],
      },
      true,
    );
    expect(targets.entries.map((entry) => entry.operation)).toEqual(['read', 'read', 'read']);
    expect(targets.entries.every((entry) => entry.openable)).toBe(true);
    const opened: string[] = [];
    await f.manager.open(targets.entries[1]!.changeId, 'vscode', async (_editor, path) => {
      opened.push(path);
    });
    expect(opened).toEqual([join(f.workspace, f.path)]);
  } finally {
    f.close();
  }
});

test.each([
  'report.md',
  '优化方案.md',
  '优化 方案.md',
])('managed file editor entry requires the current Session exact registration on every opening: %s', async (name) => {
  const f = fixture();
  try {
    const path = join(
      f.workspace,
      'protected',
      'files',
      'a'.repeat(64),
      'b'.repeat(64),
      'outputs',
      name,
    );
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'confirmed old bytes\r\n');
    const execution = f.executions.get('execution-first')!;
    const result = execution.result as {
      content: string;
      details: { fileChange: { path: string } };
    };
    result.content = JSON.stringify({ ...JSON.parse(result.content), path });
    result.details.fileChange.path = path;
    f.messages.get('first')!.content = result.content;
    let registered = true;
    f.client.queryExtension = async (_session, extension, _query, input) =>
      extension === 'builtin.files' && registered && (input as { path?: string }).path === path
        ? [
            {
              extensionId: 'builtin.files',
              contentType: 'builtin.files.output',
              contentVersion: 1,
              summary: 'Current file',
              payload: [{ path }],
              artifactRefs: [],
              actions: [],
            },
          ]
        : [];
    const entry = (await f.list(['first'])).entries[0]!;
    expect(entry.openable).toBe(true);
    const opened: string[] = [];
    await f.manager.open(entry.changeId, 'vscode', async (_editor, actual) => {
      opened.push(actual);
    });
    expect(opened).toEqual([path]);
    registered = false;
    let rejected: unknown;
    try {
      await f.manager.open(entry.changeId, 'vscode', async (_editor, actual) => {
        opened.push(actual);
      });
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeDefined();
    expect(opened).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('explicit per-operation diff wins over simultaneous snapshot, while historical content stays separately readable and bounded', async () => {
  const f = fixture();
  try {
    const execution = f.executions.get('execution-first')!;
    const original = execution.result as { content: string; details: { fileChange: Json } };
    const baseline = JSON.parse(original.content).baseline;
    const ref = {
      id: 'exact-snapshot',
      size: String(baseline.size),
      mediaType: 'text/plain',
      scope: { kind: 'execution', id: execution.id },
    };
    execution.result = {
      outcome: 'succeeded',
      content: original.content,
      artifactRefs: [ref],
      details: { ...original.details, fileOutput: { path: f.path, snapshot: ref } },
    };
    let reads = 0;
    f.client.readArtifact = async () => {
      reads++;
      return {
        content: Buffer.from('snapshot body'),
        reference: {
          ...ref,
          storeId: 'store',
          hash: baseline.hash,
          scope: { kind: 'execution', id: execution.id },
        },
      };
    };
    let page = await f.list(['first']);
    expect(page.entries[0]).toMatchObject({ diff: true, snapshot: true });
    const diff = await f.manager.detail(page.entries[0]!.changeId, 'only-diff', 0, 'diff');
    expect(diff).toMatchObject({ text: 'SAVED_ORIGINAL_TOOL_PREVIEW', format: 'file_content' });
    expect(diff.snapshot).toBeUndefined();
    expect(reads).toBe(0);
    const snapshot = await f.manager.detail(
      page.entries[0]!.changeId,
      'only-snapshot',
      0,
      'snapshot',
    );
    expect(snapshot).toMatchObject({ text: 'snapshot body', snapshot: true });
    expect(reads).toBe(1);
    // Large Artifact metadata must prevent any full-body read, not fetch then slice.
    const huge = { ...baseline, size: 1024 * 1024 + 1 };
    const content = JSON.stringify({ path: f.path, baseline: huge });
    const hugeRef = { ...ref, size: String(huge.size) };
    execution.result = {
      outcome: 'succeeded',
      content,
      artifactRefs: [hugeRef],
      details: { fileOutput: { path: f.path, snapshot: hugeRef } },
    };
    f.messages.get('first')!.content = content;
    page = await f.list(['first']);
    const omitted = await f.manager.detail(
      page.entries[0]!.changeId,
      'large-snapshot',
      0,
      'snapshot',
    );
    expect(omitted.unavailableReason).toBe('snapshot_too_large');
    expect(omitted.text).toBeUndefined();
    expect(reads).toBe(1);
    const absent = await f.manager.detail(page.entries[0]!.changeId, 'no-diff', 0, 'diff');
    expect(absent.text).toBeUndefined();
    expect(reads).toBe(1);
  } finally {
    f.close();
  }
});

test('verified edit summaries count saved preview rows without sending the diff body', async () => {
  const f = fixture();
  try {
    const execution = f.executions.get('execution-old')!;
    const original = execution.result as { content: string };
    const after = JSON.parse(original.content).baseline;
    const text = [
      'Line diff (bounded alignment; unchanged gaps omitted)',
      ' 1 -old',
      ' 1 +new',
      ' 2 +added',
      '... unchanged lines omitted ...',
      '20  context',
    ].join('\n');
    execution.result = {
      ...original,
      details: {
        fileChange: {
          version: 1,
          format: 'line_diff',
          path: f.path,
          before: after,
          after,
          text,
          truncated: true,
        },
      },
    };
    const page = await f.list(['old']);
    expect(page.entries[0]?.diffCounts).toEqual({ added: 2, removed: 1 });
    expect(page.entries[0]).not.toHaveProperty('text');
    expect((await f.manager.detail(page.entries[0]!.changeId, 'read-counts', 0, 'diff')).text).toBe(
      text,
    );
  } finally {
    f.close();
  }
});

test('clicked txt returns a local handle and explicit actions recheck its original', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-txt-preview-'));
  const path = join(root, 'space 雪.txt');
  writeFileSync(path, 'plain text');
  const frame = { url: pathToFileURL(join(root, 'index.html')).href },
    contents = { mainFrame: frame };
  const window = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  let handler!: (event: IpcMainInvokeEvent, payload: unknown) => Promise<NativeReply>,
    launches = 0;
  const revealed: string[] = [];
  const caller = {
    messagePreviewScope: () => ({ storeId: 'store', sessionId: 'session' }),
    checkOutputGeneration: (generation: number) => expect(generation).toBe(1),
    async openPreviewApplication(
      action: string,
      path: string,
      host: { showItemInFolder(path: string): void },
      check: () => void,
    ) {
      expect(action).toBe('reveal');
      check();
      host.showItemInFolder(path);
    },
    openMessageFile: async (
      _request: unknown,
      perform: (editor: 'vscode', path: string) => Promise<void>,
    ) => perform('vscode', path),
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
    openEditor: async () => {
      launches++;
    },
    previewFiles: {
      downloadsDirectory: () => root,
      showItemInFolder: (target) => revealed.push(target),
      async openPath() {
        throw Error('unexpected_default_app');
      },
      async openExternal() {
        throw Error('unexpected_external_url');
      },
      async vscodeExecutable() {
        throw Error('unexpected_application_lookup');
      },
    },
  });
  try {
    const reply = await handler(event, {
      method: 'messageFile.open',
      generation: 1,
      viewSelection: 1,
      historyEpoch: 0,
      messageId: 'message',
      path: 'space 雪.txt',
      editor: 'vscode',
    });
    expect(reply).toMatchObject({
      ok: true,
      value: {
        kind: 'messageFile.preview',
        name: 'space 雪.txt',
        storeId: 'store',
        sessionId: 'session',
      },
    });
    expect(reply.ok && reply.value).toHaveProperty('handleId');
    expect(reply.ok && reply.value).not.toHaveProperty('path');
    expect(launches).toBe(0);
    if (!reply.ok || !reply.value || !('handleId' in reply.value)) throw Error('missing preview');
    const action = {
      method: 'localPreview.action',
      generation: 1,
      handleId: reply.value.handleId,
      action: 'reveal',
    };
    expect(await handler(event, action)).toEqual({ ok: true, value: null });
    expect(revealed).toEqual([path]);
    writeFileSync(path, 'replacement text');
    expect(await handler(event, action)).toEqual({ ok: false, code: 'local_preview_changed' });
    expect(revealed).toEqual([path]);
  } finally {
    stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test('retired file receipts keep original records but gain no file preview or opening capability', async () => {
  const f = fixture();
  try {
    const execution = f.executions.get('execution-first')!;
    const result = execution.result;
    const message = structuredClone(f.messages.get('first'));
    for (const definitionId of ['files.read_path', 'files.write_path', 'files.edit_path']) {
      for (const definitionVersion of ['1', '2', 'future']) {
        Object.assign(execution, { definitionId, definitionVersion });
        expect(nativeFileReceiptFacts(execution)).toEqual({
          path: undefined,
          preview: undefined,
          snapshot: undefined,
        });
        expect((await f.list(['first'])).entries).toEqual([]);
        expect(execution.result).toBe(result);
        expect(f.messages.get('first')).toEqual(message);
      }
    }
  } finally {
    f.close();
  }
});

test('turn diff uses only original preimage and final snapshot across a continuation, ignores disk and detects drift', async () => {
  const f = fixture();
  try {
    const baseline = (text: string) => ({
      hash: createHash('sha256').update(text).digest('hex'),
      size: Buffer.byteLength(text),
      device: '1',
      inode: '2',
    });
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}\n`);
    const before = lines.join('');
    lines[1] = 'first change\n';
    const middle = lines.join('');
    lines[98] = 'last change\n';
    const after = lines.join('');
    const originalRun = f.client.getRun.bind(f.client);
    f.client.getRun = async (id, options) => ({
      ...(await originalRun(id, options)),
      conversationTurnId: 'run-first',
    });
    function set(id: string, from: string | null, to: string) {
      const execution = f.executions.get(`execution-${id}`)!;
      const ref = {
        id: `snapshot-${id}`,
        scope: { kind: 'execution', id: execution.id },
        mediaType: 'text/plain',
        size: String(Buffer.byteLength(to)),
      };
      const content = JSON.stringify({ path: f.path, baseline: baseline(to) });
      f.messages.get(id)!.content = content;
      execution.result = {
        outcome: 'succeeded',
        content,
        artifactRefs: [ref],
        details: {
          fileOutput: { path: f.path, snapshot: ref },
          fileChange: {
            version: 1,
            format: 'line_diff',
            path: f.path,
            before: from === null ? null : baseline(from),
            after: baseline(to),
            text: 'truncated',
            truncated: true,
          },
        },
      };
    }
    const reads: string[] = [];
    f.client.readArtifact = async (_session, input, options) => {
      const text = input.scope.id === 'execution-first' ? before : after;
      reads.push(input.scope.id);
      expect(options?.expectedReference?.hash).toBe(baseline(text).hash);
      return {
        content: Buffer.from(text),
        reference: {
          id: input.refId,
          hash: baseline(text).hash,
          size: String(Buffer.byteLength(text)),
          mediaType: options!.expectedReference!.mediaType,
          storeId: 'store',
          scope: input.scope,
        },
      };
    };
    set('first', before, middle);
    set('second', middle, after);
    writeFileSync(join(f.workspace, f.path), 'unrelated edit');
    async function diff() {
      const page = await f.list(['second', 'first']);
      expect(page.entries[0]?.turnOwner).toBe('run-first');
      return (await f.manager.detail(page.entries[0]!.changeId, 'summary', 0, 'turn')).turn;
    }
    expect(await diff()).toMatchObject({
      status: 'changed',
      added: 2,
      removed: 2,
      truncated: true,
    });
    expect(reads).toEqual(['execution-first', 'execution-second']);
    reads.length = 0;
    set('second', middle, before);
    expect(await diff()).toEqual({ status: 'unchanged' });
    set('second', 'foreign', after);
    expect(await diff()).toEqual({ status: 'incomplete' });
    expect(reads).toEqual([]);
    set('first', null, middle);
    set('second', middle, after);
    expect(await diff()).toMatchObject({ created: true, added: 100, removed: 0 });
    expect(reads).toEqual(['execution-second']);
  } finally {
    f.close();
  }
});
