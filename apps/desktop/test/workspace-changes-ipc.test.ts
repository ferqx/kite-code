import { expect, test } from 'bun:test';
import { decodeNativeRequest } from '../electron/native-ipc';
import { decodeNativeEvent } from '../src/native-bridge';

test('workspace Git IPC accepts only IDs and current generation/selection, never paths', () => {
  const list = {
    method: 'workspaceChanges.list',
    generation: 1,
    viewSelection: 1,
    readId: 'read',
  } as const;
  const detail = {
    method: 'workspaceChanges.detail',
    generation: 1,
    readId: 'read',
    changeId: 'change',
  } as const;
  const lineStats = {
    method: 'workspaceChanges.lineStats',
    generation: 1,
    readId: 'read',
  } as const;
  const worktrees = {
    method: 'workspaceChanges.worktrees',
    generation: 1,
    viewSelection: 1,
  } as const;
  for (const request of [
    list,
    { ...list, review: { comparison: { kind: 'worktree' }, historyLimit: 100 } },
    {
      ...list,
      review: {
        comparison: { kind: 'branch', ref: 'refs/remotes/origin/main' },
        historyLimit: 200,
      },
    },
    { ...list, review: { comparison: { kind: 'commit', id: 'a'.repeat(40) }, historyLimit: 100 } },
    detail,
    { ...list, knownReadId: 'verified-read' },
    { ...detail, listReadId: 'verified-read' },
    lineStats,
    worktrees,
    { ...list, side: 'source' },
    { ...detail, side: 'worktree' },
    { ...lineStats, side: 'source' },
    { method: 'workspaceChanges.close', generation: 1, readId: 'read' },
  ] as const)
    expect(decodeNativeRequest(request)).toEqual(request);
  for (const request of [
    { ...list, root: '/tmp' },
    { ...worktrees, sessionId: 'other-session' },
    { ...worktrees, viewSelection: 0 },
    { ...list, side: '/tmp' },
    { ...detail, side: 'primary' },
    { ...list, workspaceId: 'other' },
    { ...list, viewSelection: 0 },
    { ...list, readId: '../path' },
    { ...list, knownReadId: '../path' },
    { ...detail, listReadId: '../path' },
    { ...detail, changeId: '/tmp/file' },
    { ...detail, path: '/tmp/file' },
    { ...detail, generation: 0 },
    { ...lineStats, readId: '../path' },
    { ...lineStats, path: '/tmp/file' },
    { ...lineStats, generation: 0 },
    {
      ...list,
      review: { comparison: { kind: 'branch', ref: '--output=/private' }, historyLimit: 100 },
    },
    { ...list, review: { comparison: { kind: 'commit', id: 'HEAD~1' }, historyLimit: 100 } },
    { ...list, review: { comparison: { kind: 'worktree', cwd: '/other' }, historyLimit: 100 } },
    { ...list, review: { comparison: { kind: 'worktree' }, historyLimit: 1100 } },
    { ...list, review: { comparison: { kind: 'worktree' }, historyLimit: 0 } },
  ])
    expect(() => decodeNativeRequest(request)).toThrow();
});

test('workspace changes reject retired Git writes on every checkout', () => {
  const token = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  for (const side of [undefined, 'worktree', 'source']) {
    for (const action of [
      { kind: 'stage', changeId: 'change' },
      { kind: 'unstage', changeId: 'change' },
      { kind: 'discard', changeId: 'change' },
      { kind: 'commit' },
      { kind: 'push' },
      { kind: 'confirm', token },
      { kind: 'cancel', token },
    ]) {
      expect(() =>
        decodeNativeRequest({
          method: 'workspaceChanges.action',
          generation: 1,
          viewSelection: 1,
          readId: 'read',
          ...(side && { side }),
          action,
        }),
      ).toThrow('invalid_native_request');
    }
  }
});

test('file snapshot detail accepts explicit diff or snapshot but no unknown view', () => {
  const detail = {
    method: 'fileChanges.detail',
    generation: 1,
    readId: 'read',
    changeId: 'change',
  } as const;
  for (const view of ['diff', 'snapshot'] as const)
    expect(decodeNativeRequest({ ...detail, view })).toEqual({ ...detail, view });
  expect(() => decodeNativeRequest({ ...detail, view: 'raw' })).toThrow();
});

test('workspace invalidation events are scoped and reject malformed or extra payload', () => {
  const event = {
    kind: 'workspaceChanges.changed',
    generation: 1,
    readId: 'read',
    scope: {
      generation: 1,
      viewSelection: 1,
      storeId: 'store',
      sessionId: 'session',
      workspaceId: 'workspace',
    },
  } as const;
  expect(decodeNativeEvent(event)).toEqual(event);
  expect(decodeNativeEvent({ ...event, reset: true })).toEqual({ ...event, reset: true });
  for (const invalid of [
    { ...event, reset: false },
    { ...event, reset: 'true' },
    { ...event, readId: '../file' },
    { ...event, root: '/private' },
    { ...event, generation: 2 },
    { ...event, scope: null },
    { ...event, scope: { ...event.scope, viewSelection: 0 } },
    { ...event, scope: { ...event.scope, sessionId: '' } },
    { ...event, scope: { ...event.scope, root: '/private' } },
  ])
    expect(decodeNativeEvent(invalid)).toBeUndefined();
});
