import { afterAll, expect, test } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseBrowserUpload, chooseBrowserUploads } from '../../electron/browser-page-transfer';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-share-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const site = 'https://example.test:8443';
test('the exact 4 MiB boundary and approved binary formats preserve their original bytes', async () => {
  const jpg = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z',
    'base64',
  );
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
    'base64',
  );
  for (const [name, mediaType, bytes] of [
    ['limit.txt', 'text/plain', Buffer.alloc(4 * 1024 * 1024, 65)],
    ['sheet.csv', 'text/csv', Buffer.from('a,b\n1,2')],
    ['picture.png', 'image/png', png],
    ['photo.jpg', 'image/jpeg', jpg],
    ['photo.jpeg', 'image/jpeg', jpg],
    ['report.pdf', 'application/pdf', Buffer.from('%PDF-1.7\nexample\n%%EOF\n')],
  ] as const) {
    const { run } = fixture(file(name, bytes));
    const result = await run();
    expect(result.mediaType).toBe(mediaType);
    expect(result.bytes).toBe(bytes.length);
    expect(Buffer.from(result.data, 'base64').equals(bytes)).toBe(true);
  }
});
function file(name: string, content: string | Buffer = 'hello') {
  const path = join(root, name);
  writeFileSync(path, content);
  return path;
}
function fixture(path: string) {
  const parent = { isDestroyed: () => false } as Electron.BaseWindow;
  const state = {
    current: true,
    selected: [path],
    accept: 1,
    cancelled: false,
    open: [] as Electron.OpenDialogOptions[],
    confirm: [] as Electron.MessageBoxOptions[],
    duringOpen: async () => {},
    duringConfirm: async () => {},
  };
  const dialogs = {
    async showOpenDialog(owner: Electron.BaseWindow, options: Electron.OpenDialogOptions) {
      expect(owner).toBe(parent);
      state.open.push(options);
      await state.duringOpen();
      return { canceled: state.cancelled, filePaths: state.selected };
    },
    async showMessageBox(owner: Electron.BaseWindow, options: Electron.MessageBoxOptions) {
      expect(owner).toBe(parent);
      state.confirm.push(options);
      await state.duringConfirm();
      return { response: state.accept, checkboxChecked: false };
    },
  } as Pick<Electron.Dialog, 'showOpenDialog' | 'showMessageBox'>;
  return {
    state,
    batch: (accept = '') =>
      chooseBrowserUploads(parent, site, () => state.current, dialogs, { multiple: true, accept }),
    run: (origin = site) => chooseBrowserUpload(parent, origin, () => state.current, dialogs),
  };
}
test('native upload shares only the chosen snapshot after a separate site and filename confirmation', async () => {
  const content = Buffer.from('分享的内容\n');
  const { state, run } = fixture(file('报告.TXT', content));
  expect(await run()).toEqual({
    name: '报告.TXT',
    mediaType: 'text/plain',
    bytes: content.length,
    data: content.toString('base64'),
  });
  expect(state.open).toHaveLength(1);
  expect(state.open[0]!.title).toContain(site);
  expect(state.open[0]!.properties).not.toContain('multiSelections');
  expect(state.confirm).toHaveLength(1);
  expect(state.confirm[0]!.detail).toContain(site);
  expect(state.confirm[0]!.detail).toContain('报告.TXT');
  expect(state.confirm[0]!.detail).not.toContain(root);
  expect(state.confirm[0]).toMatchObject({ defaultId: 0, cancelId: 0 });
});

test('site, selection, cancellation, failure and stale page never yield a file', async () => {
  const path = file('selected.csv', 'a,b\n1,2');
  for (const origin of [
    'https://name:pw@example.test',
    'file:///tmp',
    `${site}/path`,
    `${site}?q=1`,
  ]) {
    const { state, run } = fixture(path);
    await expect(run(origin)).rejects.toThrow('browser_page_upload_invalid');
    expect(state.open).toHaveLength(0);
  }
  for (const mode of [
    'cancel',
    'multiple',
    'before',
    'after',
    'deny',
    'confirm',
    'dialog',
    'missing',
  ]) {
    const { state, run } = fixture(path);
    if (mode === 'cancel') state.cancelled = true;
    if (mode === 'multiple') state.selected.push(path);
    if (mode === 'before') state.current = false;
    if (mode === 'after')
      state.duringOpen = async () => {
        state.current = false;
      };
    if (mode === 'deny') state.accept = 0;
    if (mode === 'confirm')
      state.duringConfirm = async () => {
        state.current = false;
      };
    if (mode === 'dialog')
      state.duringConfirm = async () => {
        throw Error(`private ${path}`);
      };
    if (mode === 'missing') state.selected = [join(root, 'missing.txt')];
    const error = await run().catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(
      /^browser_page_(upload_(cancelled|invalid|dialog_failed)|read_stale)$/,
    );
    expect(error.message).not.toContain(root);
    expect(state.confirm.length).toBe(['deny', 'confirm', 'dialog'].includes(mode) ? 1 : 0);
  }
});

test('symlinks, hard links, indirect directories, unsafe names, devices and network shares fail before confirmation', async () => {
  const path = file('linked.txt');
  const alias = join(root, 'alias.txt');
  linkSync(path, alias);
  const dir = join(root, 'nested');
  mkdirSync(dir);
  writeFileSync(join(dir, 'file.txt'), 'safe');
  const linked = join(root, 'shortcut');
  symlinkSync(dir, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const list = [
    path,
    alias,
    join(linked, 'file.txt'),
    dir,
    'relative.txt',
    '//invalid.invalid/share/report.txt',
    '\\\\invalid.invalid\\share\\report.txt',
    file('run.exe.txt'),
    file('personal.credentials.json', '{}'),
    file('.env.txt'),
    file('note\u202etxt.txt'),
    file('note.bin'),
  ];
  if (process.platform !== 'win32') {
    const link = join(root, 'linked-file.txt');
    symlinkSync(join(dir, 'file.txt'), link);
    list.push(link);
  }
  for (const entry of list) {
    const { run, state } = fixture(entry);
    await expect(run()).rejects.toThrow('browser_page_upload_');
    expect(state.confirm).toHaveLength(0);
  }
});

test('content validation rejects oversized, mislabeled, malformed and obvious credential data', async () => {
  for (const [name, data] of [
    ['too-large.txt', Buffer.alloc(4194305, 65)],
    ['empty.txt', ''],
    ['bad.txt', Buffer.from([0xff, 0xfe])],
    ['bad.csv', 'a\0b'],
    ['bad.json', 'not json'],
    ['bad.pdf', 'hello'],
    ['bad.png', 'hello'],
    ['bad.jpg', 'hello'],
    ['report.json', '{"api_key":"example-only"}'],
    ['report.txt', 'Authorization: Bearer mock-example'],
    ['key.txt', '-----BEGIN PRIVATE KEY-----'],
    ['active.pdf', '%PDF-1.7\n/JavaScript\n%%EOF'],
  ] as const) {
    const { run, state } = fixture(file(name, data));
    await expect(run()).rejects.toThrow('browser_page_upload_');
    expect(state.confirm).toHaveLength(0);
  }
});

test('changing contents or replacing the selected file during review invalidates approval', async () => {
  for (const replace of [false, true]) {
    const path = file('changing.txt', 'first');
    const { state, run } = fixture(path);
    state.duringConfirm = async () => {
      if (replace) renameSync(path, join(root, 'old.txt'));
      writeFileSync(path, 'other');
    };
    await expect(run()).rejects.toThrow('browser_page_upload_invalid');
    expect(state.confirm).toHaveLength(1);
  }
});

test('a window owns one selection until refusal or completion', async () => {
  const { state, run } = fixture(file('choice.json', '{"x":1}'));
  const ready = Promise.withResolvers<void>();
  state.duringOpen = () => ready.promise;
  const pending = run();
  await expect(run()).rejects.toThrow('browser_page_upload_dialog_failed');
  ready.resolve();
  expect((await pending).mediaType).toBe('application/json');
  expect((await run()).name).toBe('choice.json');
});

test('multiple selection retains all four snapshots at the combined limit and confirms every name exactly once', async () => {
  const paths = [
    file('one.txt', 'A'),
    file('two.csv', 'B'),
    file('three.json', '3'),
    file('four.txt', Buffer.alloc(4194301, 65)),
  ];
  const f = fixture(paths[0]!);
  f.state.selected = paths;
  const chosen = await f.batch('text/*, .json');
  expect(chosen.map((item) => item.name)).toEqual(['one.txt', 'two.csv', 'three.json', 'four.txt']);
  expect(chosen.reduce((sum, item) => sum + item.bytes, 0)).toBe(4194304);
  expect(f.state.open).toHaveLength(1);
  expect(f.state.open[0]?.properties).toContain('multiSelections');
  expect(f.state.confirm).toHaveLength(1);
  const message = f.state.confirm[0]!;
  expect(message).toMatchObject({ defaultId: 0, cancelId: 0 });
  expect(message.detail).toContain(site);
  expect(message.detail).not.toContain(root);
  for (const item of chosen) expect(message.detail).toContain(item.name);
});

test('a conflict, type mismatch, sensitive item, mutation or denial invalidates the complete selection', async () => {
  const first = file('first.txt', 'A'),
    second = file('second.txt', 'B');
  const sub = join(root, 'duplicates');
  mkdirSync(sub);
  const duplicate = join(sub, 'FIRST.txt');
  writeFileSync(duplicate, 'different');
  for (const paths of [
    [first, first],
    [first, duplicate],
    [first, file('oversized.txt', Buffer.alloc(4194304, 65))],
    [first, file('too-large-single.txt', Buffer.alloc(4194305, 65))],
    [first, file('unsafe.txt', 'password=fixture-only')],
    [first, file('rejected.csv', 'a,b')],
    [first, second, first, second, first],
    [],
  ]) {
    const f = fixture(first);
    f.state.selected = paths;
    await expect(f.batch('.txt')).rejects.toThrow('browser_page_upload_');
    expect(f.state.confirm).toHaveLength(0);
  }
  for (const choice of ['cancel', 'stale', 'modified', 'replaced']) {
    const f = fixture(first);
    f.state.selected = [first, second];
    f.state.duringConfirm = async () => {
      if (choice === 'cancel') f.state.accept = 0;
      if (choice === 'stale') f.state.current = false;
      if (choice === 'modified') writeFileSync(second, 'X');
      if (choice === 'replaced') {
        renameSync(first, join(root, 'former.txt'));
        writeFileSync(first, 'A');
      }
    };
    await expect(f.batch()).rejects.toThrow('browser_page_');
    expect(f.state.confirm).toHaveLength(1);
  }
});
