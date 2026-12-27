import { expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../tests/fixtures/test-filesystem';
import { decodeNativeRequest } from '../electron/native-ipc';
import { createNativeSessionSidebar } from '../electron/session-sidebar';

test('persists one Store layout for multiple windows and preserves section membership when pinning', () => {
  const root = temporaryDirectory('kite-session-sidebar-');
  try {
    const notifications: string[] = [];
    const sidebar = createNativeSessionSidebar(root, (storeId) => notifications.push(storeId));
    const created = sidebar.change('store', 'original', { kind: 'create', name: '发布准备' });
    const sectionId = created.sections[0]!.id;
    expect(created).toEqual({
      revision: 1,
      sections: [{ id: sectionId, name: '发布准备' }],
      entries: [{ sessionId: 'original', sectionId }],
    });
    sidebar.change('store', 'original', { kind: 'pin', pinned: true });
    sidebar.change('store', 'second', { kind: 'move', sectionId });
    sidebar.change('store', 'original', { kind: 'unread', unread: true });
    const beforeFailure = sidebar.read('store');
    expect(() => sidebar.change('store', 'original', { kind: 'create', name: '发布准备' })).toThrow(
      'session_section_name_exists',
    );
    expect(() =>
      sidebar.change('store', 'original', { kind: 'move', sectionId: 'foreign' }),
    ).toThrow('session_section_unavailable');
    expect(sidebar.read('store')).toBe(beforeFailure);
    expect(notifications).toEqual(['store', 'store', 'store', 'store']);
    const reopened = createNativeSessionSidebar(root, () => {});
    expect(reopened.read('store')).toEqual(beforeFailure);
    expect(reopened.read('other-store')).toEqual({ revision: 0, sections: [], entries: [] });

    reopened.change('store', 'original', { kind: 'pin', pinned: false });
    const readTurn = '["run-a","completed"]';
    reopened.change('store', 'original', { kind: 'unread', unread: false }, readTurn);
    expect(reopened.read('store').entries).toEqual([
      { sessionId: 'second', sectionId },
      { sessionId: 'original', sectionId, readTurn },
    ]);
    reopened.change('store', 'second', { kind: 'move', sectionId: null });
    expect(reopened.read('store').entries).toEqual([
      { sessionId: 'original', sectionId, readTurn },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a layout write advances no in-memory state on an inaccessible destination', () => {
  const root = temporaryDirectory('kite-session-sidebar-failure-');
  try {
    const notifications: string[] = [];
    const sidebar = createNativeSessionSidebar(join(root, 'sidebar'), (storeId) =>
      notifications.push(storeId),
    );
    const layout = sidebar.read('store');
    const namespace = join(root, 'sidebar');
    mkdirSync(namespace);
    const key = new Bun.CryptoHasher('sha256').update('store').digest('hex');
    mkdirSync(join(namespace, `${key}.json`));
    expect(() => sidebar.change('store', 'session', { kind: 'create', name: '未保存' })).toThrow();
    expect(sidebar.read('store')).toBe(layout);
    expect(notifications).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('section management atomically preserves pinned, unread and unrelated session state', () => {
  const root = temporaryDirectory('kite-session-sidebar-sections-');
  try {
    const sidebar = createNativeSessionSidebar(root, () => {});
    const { sections, entries } = sidebar.changeSection('store', {
      kind: 'create',
      name: '发布准备',
    });
    const sectionId = sections[0]!.id;
    expect(entries).toEqual([]);
    const otherSection = sidebar.changeSection('store', { kind: 'create', name: '其他' })
      .sections[1]!.id;
    for (const id of ['pinned', 'ordinary', 'missing']) {
      sidebar.change('store', id, { kind: 'move', sectionId });
      sidebar.change('store', id, { kind: 'unread', unread: true });
    }
    sidebar.change('store', 'pinned', { kind: 'pin', pinned: true });
    sidebar.change('store', 'other', { kind: 'move', sectionId: otherSection });
    sidebar.change('store', 'other', { kind: 'unread', unread: true });
    const renamed = sidebar.changeSection('store', { kind: 'rename', sectionId, name: '已复查' });
    expect(renamed.sections).toEqual([
      { id: sectionId, name: '已复查' },
      { id: otherSection, name: '其他' },
    ]);
    expect(() =>
      sidebar.changeSection('store', { kind: 'rename', sectionId, name: '其他' }),
    ).toThrow('session_section_name_exists');
    expect(() => sidebar.changeSection('other-store', { kind: 'remove', sectionId })).toThrow(
      'session_section_unavailable',
    );
    const turn = '["run-old","completed"]';
    const readTurns = new Map([
      ['pinned', turn],
      ['ordinary', undefined],
      ['other', turn],
    ]);
    const read = sidebar.changeSection('store', { kind: 'read', sectionId }, readTurns);
    expect(read.revision).toBe((renamed.revision ?? 0) + 1);
    expect(read.entries).toEqual([
      { sessionId: 'ordinary', sectionId },
      { sessionId: 'missing', sectionId, unread: true },
      { sessionId: 'pinned', sectionId, pinned: true, readTurn: turn },
      { sessionId: 'other', sectionId: otherSection, unread: true },
    ]);
    expect(sidebar.changeSection('store', { kind: 'read', sectionId }, readTurns)).toBe(read);
    const removed = sidebar.changeSection('store', { kind: 'remove', sectionId });
    expect(removed.sections).toEqual([{ id: otherSection, name: '其他' }]);
    expect(removed.entries).toEqual([
      { sessionId: 'missing', unread: true },
      { sessionId: 'pinned', pinned: true, readTurn: turn },
      { sessionId: 'other', sectionId: otherSection, unread: true },
    ]);
    expect(createNativeSessionSidebar(root, () => {}).read('store')).toEqual(removed);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('session sidebar IPC admits only typed operations and Store and session identifiers', () => {
  const request = {
    method: 'session.sidebar.change',
    generation: 5,
    expectedStoreId: 'store',
    sessionId: 'session',
    change: { kind: 'create', name: '分区' },
  } as const;
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const change of [
    { kind: 'create', name: '\n' },
    { kind: 'create', name: 'line\nbreak' },
    { kind: 'pin', pinned: 1 },
    { kind: 'move', sectionId: '../foreign' },
    { kind: 'unread', unread: true, readTurn: 'foreign' },
  ])
    expect(() => decodeNativeRequest({ ...request, change })).toThrow('invalid_native_request');
  const sectionRequest = {
    method: 'session.sidebar.section.change',
    generation: 5,
    expectedStoreId: 'store',
    change: { kind: 'read', sectionId: 'section' },
  } as const;
  expect(decodeNativeRequest(sectionRequest)).toEqual(sectionRequest);
  for (const change of [
    { kind: 'read', sectionId: 'section', readTurns: [] },
    { kind: 'read', sectionId: 'section', sessionIds: ['foreign'] },
    { kind: 'remove', sectionId: '../foreign' },
    { kind: 'rename', sectionId: 'section', name: '\n' },
    { kind: 'create', sessionId: 'foreign', name: '分区' },
  ]) {
    expect(() => decodeNativeRequest({ ...sectionRequest, change })).toThrow(
      'invalid_native_request',
    );
  }
  expect(() =>
    decodeNativeRequest({
      method: 'session.window.open',
      generation: 5,
      expectedStoreId: 'store',
      sessionId: 'session',
      url: 'file:///private',
    }),
  ).toThrow('invalid_native_request');
});

test('archiving preserves the original preferences and batch restoration is a single Store-local write', () => {
  const root = temporaryDirectory('kite-session-archive-');
  try {
    const notifications: string[] = [];
    const sidebar = createNativeSessionSidebar(root, (storeId) => notifications.push(storeId));
    const sectionId = sidebar.change('store', 'a', { kind: 'create', name: '项目' }).sections[0]!
      .id;
    sidebar.change('store', 'a', { kind: 'pin', pinned: true });
    sidebar.change('store', 'a', { kind: 'unread', unread: true });
    sidebar.change('store', 'b', { kind: 'move', sectionId });
    const before = sidebar.read('store');
    const batch = {
      kind: 'batch',
      revision: before.revision!,
      additionalIds: ['b'],
      operation: { kind: 'archive', archived: true },
    } as const;
    const turns = new Map([
      ['a', undefined],
      ['b', undefined],
    ]);
    expect(() =>
      sidebar.change('store', 'a', batch, undefined, new Map([['a', undefined]])),
    ).toThrow();
    expect(sidebar.read('store')).toBe(before);
    const archived = sidebar.change('store', 'a', batch, undefined, turns);
    expect(archived).toEqual({
      revision: before.revision! + 1,
      sections: before.sections,
      entries: [
        { sessionId: 'a', pinned: true, unread: true, archived: true, sectionId },
        { sessionId: 'b', archived: true, sectionId },
      ],
    });
    expect(notifications).toHaveLength(5);
    expect(() => sidebar.change('store', 'a', batch, undefined, turns)).toThrow(
      'session_sidebar_changed',
    );
    const reopened = createNativeSessionSidebar(root, () => {});
    expect(reopened.read('store')).toEqual(archived);
    expect(reopened.read('other').entries).toEqual([]);
    reopened.changeSection('store', { kind: 'remove', sectionId });
    expect(reopened.read('store').entries).toContainEqual({ sessionId: 'b', archived: true });
    reopened.change('store', 'a', { kind: 'archive', archived: false });
    reopened.change('store', 'b', { kind: 'archive', archived: false });
    expect(createNativeSessionSidebar(root, () => {}).read('store').entries).toEqual([
      { sessionId: 'a', pinned: true, unread: true },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('batch IPC rejects duplicate, oversized, malformed and nested operations', () => {
  const request = {
    method: 'session.sidebar.change',
    generation: 5,
    expectedStoreId: 'store',
    sessionId: 'a',
    change: {
      kind: 'batch',
      revision: 1,
      additionalIds: ['b', 'c'],
      operation: { kind: 'archive', archived: true },
    },
  } as const;
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const invalid of [
    { revision: -1 },
    { additionalIds: ['a'] },
    { additionalIds: ['b', 'b'] },
    { additionalIds: ['../foreign'] },
    { additionalIds: Array.from({ length: 100 }, (_, i) => `s-${i}`) },
    { operation: request.change },
    { operation: { kind: 'archive', archived: true, delete: true } },
    { operation: { kind: 'move', sectionId: 'dirty/section' } },
  ])
    expect(() =>
      decodeNativeRequest({ ...request, change: { ...request.change, ...invalid } }),
    ).toThrow('invalid_native_request');
});
