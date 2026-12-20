import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { searchPromptFiles } from '../../electron/prompt-reference-files';

test('prompt file search is relative, bounded, and skips links, metadata and protected roots', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'kite-prompt-references-'));
  try {
    const workspace = join(tmp, 'workspace');
    const outside = join(tmp, 'outside');
    const privateDir = join(workspace, 'private');
    for (const dir of [join(workspace, 'docs'), join(workspace, '.git'), outside, privateDir])
      await mkdir(dir, { recursive: true });
    await writeFile(join(workspace, 'docs', 'My notes.md'), 'content must not be returned');
    await writeFile(join(workspace, '.git', 'hidden.md'), '');
    await writeFile(join(privateDir, 'secret.md'), '');
    await writeFile(join(outside, 'outside.md'), '');
    if (process.platform !== 'win32') {
      await symlink(outside, join(workspace, 'alias'));
      await symlink(join(outside, 'outside.md'), join(workspace, 'linked.md'));
    }
    const root = pathToFileURL(workspace).href;
    const signal = new AbortController().signal;
    const all = await searchPromptFiles(root, '', [privateDir], signal);
    expect(all).toEqual([
      {
        kind: 'file',
        id: 'docs/My notes.md',
        name: 'My notes.md',
        detail: 'docs/My notes.md',
        uri: pathToFileURL(await realpath(join(workspace, 'docs', 'My notes.md'))).href,
      },
    ]);
    expect(await searchPromptFiles(root, 'DOCS/my', [], signal)).toEqual(all);
    expect(await searchPromptFiles(root, 'absent', [], signal)).toEqual([]);
    expect(await searchPromptFiles(root, '', [tmp], signal)).toEqual([]);
    await expect(searchPromptFiles(root, '', [], AbortSignal.abort())).rejects.toThrow();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('native reference query requires an exact bounded search request', () => {
  const input = {
    method: 'input.references.search' as const,
    generation: 2,
    expectedStoreId: 'store',
    workspaceId: 'workspace',
    sessionId: 'new-conversation',
    query: 'docs/',
  };
  expect(decodeNativeRequest(input)).toEqual(input);
  for (const bad of [
    { path: '/tmp' },
    { sessionId: null },
    { query: 'x'.repeat(193) },
    { query: 'a\nb' },
  ])
    expect(() => decodeNativeRequest({ ...input, ...bad })).toThrow('invalid_native_request');
});

test('Skill reconciliation accepts only a bounded exact identity batch', () => {
  const input = {
    method: 'input.references.resolve' as const,
    generation: 2,
    expectedStoreId: 'store',
    workspaceId: 'workspace',
    sessionId: 'new-conversation',
    ids: ['skill:personal:first', 'plugin:second'],
  };
  expect(decodeNativeRequest(input)).toEqual(input);
  for (const ids of [
    undefined,
    [],
    ['first', 'first'],
    ['a\nb'],
    ['x'.repeat(193)],
    Array(13).fill('x'),
  ])
    expect(() => decodeNativeRequest({ ...input, ids })).toThrow('invalid_native_request');
  expect(() => decodeNativeRequest({ ...input, query: 'Format' })).toThrow(
    'invalid_native_request',
  );
});
