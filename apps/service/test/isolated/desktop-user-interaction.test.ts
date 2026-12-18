import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runInNewContext } from 'node:vm';

// Replay the exact embedded worker with a simulated AX app. No desktop access.
const source = readFileSync(
  new URL('../../../../packages/agent/src/jobs/desktop-app-worker.mjs', import.meta.url),
  'utf8',
).replace(/^import [^;]*;$/gm, '');
function simulate(
  options: {
    state?: string;
    watching?: boolean;
    incomplete?: boolean;
    secure?: boolean;
    denied?: boolean;
    delayedEdit?: 'title' | 'content';
    extraGroup?: boolean;
    edit?: boolean;
    buttonName?: string;
    nativeClose?: boolean;
    failure?: string;
    value?: string;
    selected?: boolean;
    dialog?: boolean;
    instance?: string;
  } = {},
) {
  const win = {
    id: 'w-123',
    title: options.edit ? 'same.txt' : 'Document',
    pid: 42,
    process_instance: options.instance ?? 'original',
    is_focused: options.watching,
  };
  const command = {
    computer: !!options.incomplete,
    bundle: '/App',
    cli: 'cli',
    app: 'App',
    identity: '1:2:3',
    action: options.state ? (options.edit ? 'set-value' : 'click') : 'snapshot',
    ...(options.edit ? { workspace: '/workspace', file: 'same.txt', text: 'hello' } : {}),
    windowId: win.id,
    name: options.buttonName ?? 'Next',
    state: options.state,
  };
  let clicks = 0,
    readsAfterEdit = 0;
  let result: { reason?: string; state?: string; attempted?: boolean } = {};
  function execFileSync(program: string, args: string[]) {
    if (program === '/bin/ps') return '/App/Contents/MacOS/App';
    if (program === '/usr/bin/osascript' && options.edit && !options.delayedEdit)
      return 'document_mismatch';
    if (program === '/usr/bin/osascript')
      return options.nativeClose ? 'window_close_denied' : 'ready';
    const action = args[0];
    if (action === 'status')
      return JSON.stringify({
        ok: true,
        command: action,
        data: { permissions: { accessibility: { state: options.denied ? 'denied' : 'granted' } } },
      });
    if (options.failure)
      return JSON.stringify({
        command: action,
        ok: false,
        error: {
          code: options.failure,
          message: 'private-body',
          disposition: { delivery: 'not_delivered', retry: 'safe' },
        },
      });
    if (clicks && options.delayedEdit && action === 'snapshot') readsAfterEdit++;
    const button = {
      role: 'button',
      name: options.buttonName ?? 'Next',
      available_actions: ['Click'],
      ref_id: '@s123:e2',
      states: [...(options.watching ? ['focused'] : []), ...(options.selected ? ['selected'] : [])],
    };
    const tree = {
      role: 'window',
      children: [
        ...(options.extraGroup ? [{ role: 'group' }] : []),
        button,
        {
          role: 'textfield',
          name: 'Body',
          ref_id: '@s123:e3',
          available_actions: ['SetValue'],
          value: readsAfterEdit
            ? readsAfterEdit > 1 && options.delayedEdit === 'content'
              ? 'user edit'
              : 'hello'
            : options.edit
              ? ''
              : (options.value ?? 'original'),
        },
        ...(readsAfterEdit > 1 ? [{ role: 'statictext', name: 'Edited' }] : []),
        ...(options.secure ? [{ role: 'securetextfield' }] : []),
        ...(options.dialog ? [{ role: 'sheet' }] : []),
      ],
    };
    if (action === 'click' || action === 'set-value') clicks++;
    const data =
      action === 'list-windows'
        ? [win]
        : action === 'snapshot'
          ? { complete: !options.incomplete, window: win, tree }
          : { disposition: { delivery: 'delivered_verified' } };
    return JSON.stringify({ ok: true, command: action, data });
  }
  runInNewContext(source, {
    process: { argv: ['worker', JSON.stringify(command)], cwd: () => '/private' },
    Atomics: { wait: () => {} },
    console: {
      log: (out: string) => {
        result = JSON.parse(out);
      },
    },
    execFileSync,
    createHash,
    join,
    basename,
    realpathSync: (x: string) => x,
    statSync: () => ({ dev: 1, ino: 2, ctimeNs: 3, isFile: () => true, nlink: 1, size: 0 }),
  });
  return { result, clicks };
}
test('incomplete AX never dispatches a named click and protected fields stop capture', () => {
  const result = simulate({ incomplete: true }).result;
  expect(result).toMatchObject({ incomplete: true, visualNeeded: true });
  expect(result).not.toHaveProperty('buttons');
  expect(simulate({ incomplete: true, state: result.state })).toMatchObject({
    clicks: 0,
    result: { reason: 'incomplete_snapshot' },
  });
  expect(simulate({ incomplete: true, secure: true }).result.reason).toBe('protected_window');
});
test('watching the same window leaves the action valid but changed user state blocks dispatch', () => {
  const state = simulate().result.state!;
  expect(state).toMatch(/^[a-f0-9]{12}$/);
  expect(simulate({ state, watching: true, extraGroup: true }).clicks).toBe(1);
  for (const change of [
    { selected: true },
    { dialog: true },
    { value: '用户输入' },
    { instance: 'replacement' },
  ]) {
    expect(simulate({ state, ...change })).toMatchObject({
      clicks: 0,
      result: { reason: 'interface_changed', attempted: false },
    });
  }
});

function documentJob(
  change:
    | 'none'
    | 'indicator'
    | 'other_window'
    | 'existing'
    | 'typing'
    | 'metadata'
    | 'front'
    | 'replaced'
    | 'closed'
    | 'wrong_url'
    | 'disk'
    | 'transient'
    | 'never_ready'
    | 'later_replace',
) {
  const target = { id: 'w-7', title: 'new.txt', pid: 1, process_instance: 'original' };
  const command = {
    bundle: '/App',
    cli: 'cli',
    app: 'App',
    identity: '1:2:3',
    action: 'open',
    file: target.title,
    workspace: '/workspace',
    text: change === 'transient' || change === 'never_ready' ? '' : '本次正文',
  };
  const effects: string[] = [];
  let opened = false;
  let observations = 0;
  let typed = false;
  let result: { reason?: string; editorValue?: string } = {};
  const time = Date.now();
  const stamp = Buffer.alloc(16);
  stamp.writeBigInt64LE(BigInt(Math.floor(time / 1000)));
  function execFileSync(program: string, args: string[]) {
    if (program === '/bin/ps') return '/App/Contents/MacOS/Editor';
    if (program === '/usr/bin/xattr') {
      if (!opened) return '';
      return args[0] === '-s' ? 'com.apple.lastuseddate#PS\n' : stamp.toString('hex');
    }
    if (program === '/usr/bin/open') {
      effects.push('open');
      opened = true;
      return '';
    }
    if (program === '/usr/bin/osascript') {
      if (change === 'wrong_url') return 'document_mismatch';
      if (args.at(-2) === 'check') return 'ready';
      effects.push('close');
      return 'requested';
    }
    const action = args[0];
    let data: unknown;
    if (action === 'status') data = { permissions: { accessibility: { state: 'granted' } } };
    else if (action === 'list-windows') {
      if (change === 'never_ready' || (change === 'transient' && observations++ === 0))
        return JSON.stringify({ ok: true, command: action, data: [{ ...target, title: '' }] });
      const present = (opened || change === 'existing') && !(typed && change === 'closed');
      data = present ? [{ ...target, is_focused: typed && change === 'front' }] : [];
      if (present && (change === 'indicator' || change === 'other_window')) {
        data = [
          {
            ...target,
            id: 'w-654',
            title: 'Editor',
            app_name: 'Editor',
            accessible: false,
            visible: true,
            is_focused: false,
            bounds: { width: 66, height: 20, x: change === 'indicator' ? 106 : 320, y: 106 },
          },
          {
            ...target,
            accessible: true,
            visible: true,
            is_focused: false,
            bounds: { width: 640, height: 400, x: 100, y: 100 },
          },
        ];
      }
    } else if (action === 'snapshot') {
      if (args.includes('w-654')) throw Error('unexpected_window');
      if (change === 'transient' || change === 'never_ready')
        return JSON.stringify({ ok: false, command: action, error: { code: 'WINDOW_NOT_FOUND' } });
      const value = typed ? (change === 'typing' ? '用户输入' : command.text) : '';
      data = {
        complete: true,
        window: target,
        tree: {
          role: 'window',
          children: [
            { role: 'textfield', ref_id: '@s1:e2', available_actions: ['SetValue'], value },
          ],
        },
      };
    } else if (action === 'set-value') {
      effects.push('type');
      typed = true;
      data = { disposition: { delivery: 'delivered_verified' } };
    } else throw Error('unexpected action');
    return JSON.stringify({ ok: true, command: action, data });
  }
  runInNewContext(source, {
    process: { argv: ['worker', JSON.stringify(command)], cwd: () => '/private' },
    Atomics: { wait: () => {} },
    constants: { O_RDONLY: 0, O_NOFOLLOW: 1, O_NONBLOCK: 2 },
    openSync: () => 1,
    closeSync: () => {},
    fstatSync: () => ({
      dev: 1,
      ino: change === 'later_replace' ? 3 : 2,
      isFile: () => true,
      nlink: 1,
      size: 12,
      ctimeMs: time,
    }),
    readSync: (_fd: number, buf: Buffer) =>
      Buffer.from(change === 'disk' ? '同长异文' : command.text).copy(buf),

    console: {
      log: (out: string) => {
        result = JSON.parse(out);
      },
    },
    execFileSync,
    createHash,
    join,
    basename,
    Buffer,
    realpathSync: (x: string) => x,
    statSync: () => ({
      dev: 1,
      ino: typed && change === 'replaced' ? 4 : 2,
      ctimeNs: 3,
      nlink: 1,
      isFile: () => true,
      size: effects.includes('close') ? 12 : 0,
      ctimeMs: opened ? time + (typed && change === 'metadata' ? 1 : 0) : time - 10000,
    }),
  });
  return { result, effects };
}
test('only the sharing indicator at the host corner is excluded from AX queries', () => {
  expect(documentJob('indicator')).toMatchObject({
    effects: ['open', 'type', 'close'],
    result: { diskVerified: true },
  });
  expect(documentJob('other_window').effects).toEqual(['open']);
});

test('only a fresh unchanged background document can be closed by its creating job', () => {
  expect(documentJob('none')).toMatchObject({
    effects: ['open', 'type', 'close'],
    result: { editorValue: '本次正文' },
  });
  expect(documentJob('existing').effects).toEqual([]);
  expect(documentJob('wrong_url').effects).toEqual(['open']);
  for (const event of ['typing', 'metadata', 'front', 'replaced', 'closed'] as const) {
    const job = documentJob(event);
    expect(job.effects).toEqual(['open', 'type']);
    expect(job.result.reason).toBeDefined();
  }
});

test('ordinary clicks cannot close existing or foreground windows, including localized native controls', () => {
  for (const buttonName of ['Close', '关闭', 'Fermer']) {
    const options = { buttonName, nativeClose: buttonName === 'Fermer', watching: true };
    const state = simulate(options).result.state!;
    expect(simulate({ ...options, state })).toMatchObject({
      clicks: 0,
      result: { attempted: false, reason: 'window_close_denied' },
    });
  }
});
test('saved bytes and descriptor identity must match even with equal length', () => {
  expect(documentJob('none').result).toMatchObject({ diskVerified: true });
  expect(documentJob('disk').result.reason).toBe('saved_content_mismatch');
  expect(documentJob('later_replace').result.reason).toBe('file_identity_changed');
});
test('only finite native failure codes and dispositions are returned', () => {
  for (const [failure, reason] of [
    ['STALE_REF', 'stale_reference'],
    ['WINDOW_NOT_FOUND', 'window_not_found'],
    ['POLICY_DENIED', 'policy_denied'],
    ['PERMISSION_DENIED', 'permission_denied'],
    ['TIMEOUT', 'timeout'],
    ['private-body', 'desktop_request_failed'],
  ] as const) {
    const r = simulate({ failure }).result;
    expect(r).toMatchObject({
      reason,
      retry: 'safe',
      delivery: 'not_delivered',
      operation: 'list-windows',
      attempted: false,
    });
    expect(JSON.stringify(r)).not.toContain('private-body');
  }
});

test('standalone entry rejects a same-title document with a different AXDocument URL', () => {
  const options = { edit: true, buttonName: 'Body' };
  const state = simulate(options).result.state!;
  expect(simulate({ ...options, state })).toMatchObject({
    clicks: 0,
    result: { reason: 'document_mismatch', attempted: false },
  });
});

test('a denied grant in the GUI job prevents actions even after a successful observation', () => {
  const state = simulate().result.state!;
  expect(simulate({ state, denied: true })).toMatchObject({
    clicks: 0,
    result: { reason: 'computer_access_required', attempted: false },
  });
});

test('opening a document observes replacement windows without reopening or typing', () => {
  expect(documentJob('transient')).toMatchObject({
    effects: ['open'],
    result: { windows: [{ id: 'w-7', title: 'new.txt' }] },
  });
  expect(documentJob('never_ready')).toMatchObject({
    effects: ['open'],
    result: { attempted: true, reason: 'new_window_unconfirmed' },
  });
});

test('document input observes the delayed edited title and retains any intervening user edit', () => {
  const edit = { edit: true, watching: true, buttonName: 'Body' };
  const state = simulate(edit).result.state!;
  expect(simulate({ ...edit, state, delayedEdit: 'title' })).toMatchObject({
    clicks: 1,
    result: { values: ['hello', 'Edited'] },
  });
  expect(simulate({ ...edit, state, delayedEdit: 'content' })).toMatchObject({
    clicks: 1,
    result: { reason: 'editor_content_changed', attempted: true },
  });
});
