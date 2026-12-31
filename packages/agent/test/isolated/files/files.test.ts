import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createPrivateText,
  directoryLink,
  privateDirectory,
  recordReparseEntry,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import type { ToolContext } from '../../../src/extensions';
import { fileEditBatchPlans } from '../../../src/file-edit-batch-plan';
import { createFileTools, createWorkspaceFiles, type WorkspaceFiles } from '../../../src/files';
import { semanticDigest } from '../../../src/json';

const roots: string[] = [];
const handles: WorkspaceFiles[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
  for (const root of roots.splice(0)) removeTemporaryDirectory(root);
});
function fixture(maxFileBytes?: number) {
  const root = temporaryDirectory('kite-files-');
  roots.push(root);
  const files = createWorkspaceFiles({ root, maxFileBytes });
  handles.push(files);
  return { root, files };
}
async function code(work: Promise<unknown>, expected: string) {
  let actual = '';
  try {
    await work;
  } catch (error) {
    actual = (error as { code?: string }).code ?? '';
  }
  expect(actual).toBe(expected);
}
test('complete UTF-8 baseline CAS, exact edits, create-only and atomic replace', async () => {
  const { root, files } = fixture();
  const first = await files.write({ path: 'text', content: '你好\nhello hello\n', base: null });
  expect(first.content).toBe('你好\nhello hello\n');
  expect(first.baseline.size).toBe(Buffer.byteLength(first.content));
  expect(first.baseline.hash).toHaveLength(64);
  await code(files.write({ path: 'text', content: 'bad', base: null }), 'file_baseline_conflict');
  const edited = await files.edit({
    path: 'text',
    base: first.baseline,
    find: 'hello',
    replace: 'world',
    occurrences: 2,
  });
  expect(edited.content).toBe('你好\nworld world\n');
  await code(
    files.edit({
      path: 'text',
      base: edited.baseline,
      find: 'world',
      replace: 'x',
      occurrences: 1,
    }),
    'file_edit_match_conflict',
  );
  writeFileSync(join(root, 'text'), 'same external');
  await code(
    files.write({ path: 'text', content: 'bad', base: edited.baseline }),
    'file_baseline_conflict',
  );
  expect(readFileSync(join(root, 'text'), 'utf8')).toBe('same external');
  const current = await files.read('text');
  unlinkSync(join(root, 'text'));
  writeFileSync(join(root, 'text'), current.content);
  await code(
    files.write({ path: 'text', content: 'bad', base: current.baseline }),
    'file_baseline_conflict',
  );
  expect(readdirSync(root)).toEqual(['text']);
});
test('trusted same-file batch edits match the original bytes and publish together', async () => {
  const { root, files } = fixture(128);
  const original = '你好 first\r\nsecond second\r\n';
  const { baseline } = await files.write({ path: 'text', content: original, base: null });
  const edit = (find: string, replace: string, replaceAll = false) => ({
    find,
    replace,
    occurrences: 1,
    replaceAll,
  });
  const batch = (replacements: ReturnType<typeof edit>[]) =>
    files.editBatch({ path: 'text', base: baseline, replacements });
  const unchanged = async () => {
    expect((await files.read('text')).baseline).toEqual(baseline);
    expect(readFileSync(join(root, 'text'), 'utf8')).toBe(original);
  };
  for (const invalid of [
    [edit('你好', 'first'), edit('first', 'bar')],
    [edit('你好', 'first'), edit('first', 'bar', true)],
    [edit('first', 'ok'), edit('missing', 'no')],
    [edit('first', 'ok'), edit('first\r\nsecond', 'overlap')],
    [edit('first', 'new text'), edit('new text', 'old-snapshot-only')],
    [edit('second', 'once'), edit('first', 'ok')],
  ]) {
    await code(batch(invalid), 'file_edit_match_conflict');
    await unchanged();
  }
  await code(batch([]), 'file_edit_invalid');
  await code(batch([edit('first', 'ok'), edit('second', 'x'.repeat(65), true)]), 'file_too_large');
  await unchanged();
  const result = await batch([edit('second', 'third', true), edit('first', 'second')]);
  expect(result.content).toBe('你好 second\r\nthird third\r\n');
  expect(result.change?.before).toEqual(baseline);
  expect(result.change?.after).toEqual(result.baseline);
  await code(batch([edit('first', 'stale'), edit('second', 'stale')]), 'file_baseline_conflict');
  expect(readFileSync(join(root, 'text'), 'utf8')).toBe(result.content);
  expect(readdirSync(root)).toEqual(['text']);
});
test('the exact Files adapter binds the sealed batch to its owned baseline and one capture', async () => {
  const { root, files } = fixture();
  const original = 'one\r\ntwo\r\n';
  const { baseline } = await files.write({ path: 'code.ts', content: original, base: null });
  const one = { path: 'code.ts', find: 'one', replace: 'first' };
  const two = { path: 'code.ts', find: 'two', replace: 'second' };
  const calls = [one, two].map((input, index) => ({
    name: 'files.edit',
    id: String(index),
    arguments: JSON.stringify(input),
  }));
  const target = {
    slot: 'verified-native-test-slot',
    baseline: await semanticDigest({ ...baseline }),
  };
  const [batch] = await fileEditBatchPlans('original-model', calls, async () => target);
  const writes: string[] = [];
  const tool = createFileTools(files, {
    capture: {
      async before() {
        writes.push('before');
        return 'token';
      },
      async after(token, result) {
        expect(token).toBe('token');
        writes.push(result.content);
      },
      async failed() {
        writes.push('failed');
      },
    },
  }).find(({ id }) => id === 'files.edit')!;
  const context = {
    signal: new AbortController().signal,
    executionId: 'original-edit',
    fileEditBatch: batch,
    dispatchAuthorization: { allowed: true, revision: 'trusted-test' },
    readDecisionToolResults: async () => [
      {
        execution: {
          status: 'succeeded',
          definitionId: 'files.read',
          definitionVersion: '4',
          result: { content: JSON.stringify({ path: 'code.ts', baseline }) },
        },
      },
    ],
  } as unknown as ToolContext;
  expect((await tool.execute({ ...one, replace: 'different' }, context)).details).toEqual({
    code: 'file_edit_batch_binding_changed',
    path: 'code.ts',
  });
  expect(writes).toEqual([]);
  expect(readFileSync(join(root, 'code.ts'), 'utf8')).toBe(original);
  expect((await tool.execute(one, context)).outcome).toBe('succeeded');
  expect(writes).toEqual(['before', 'first\r\nsecond\r\n']);
  expect(readFileSync(join(root, 'code.ts'), 'utf8')).toBe('first\r\nsecond\r\n');
});
test('a fresh missing read resets the earlier baseline without overwriting a concurrent recreation', async () => {
  const { root, files } = fixture();
  const path = 'restored.txt';
  const { baseline } = await files.write({ path, content: 'earlier', base: null });
  unlinkSync(join(root, path));
  const tools = createFileTools(files, { snapshot: false });
  const read = tools.find(({ id }) => id === 'files.read')!;
  const write = tools.find(({ id }) => id === 'files.write')!;
  const context = {
    signal: new AbortController().signal,
    executionId: 'recreate',
    dispatchAuthorization: { allowed: true, revision: 'trusted-test' },
  } as unknown as ToolContext;
  const absence = await read.execute({ path }, context);
  expect(absence.details).toEqual({ path, exists: false });
  const decision = {
    ...context,
    readDecisionToolResults: async () => [
      {
        execution: {
          status: 'succeeded',
          definitionId: 'files.read',
          definitionVersion: '5',
          result: absence,
        },
      },
      {
        execution: {
          status: 'succeeded',
          definitionId: 'files.read',
          definitionVersion: '5',
          result: { content: JSON.stringify({ path, baseline }) },
        },
      },
    ],
  } as unknown as ToolContext;

  await files.write({ path, content: 'concurrent', base: null });
  expect(await write.execute({ path, content: 'new' }, decision)).toMatchObject({
    outcome: 'failed',
    details: { code: 'file_baseline_conflict' },
  });
  expect(readFileSync(join(root, path), 'utf8')).toBe('concurrent');
  unlinkSync(join(root, path));
  expect((await write.execute({ path, content: 'new' }, decision)).outcome).toBe('succeeded');
  expect(readFileSync(join(root, path), 'utf8')).toBe('new');
});

test('same-line batch edits have individual counts but the file total only counts that line once', async () => {
  const { files } = fixture();
  const { baseline } = await files.write({
    path: 'code.ts',
    content: 'a = 1; b = 2;\n',
    base: null,
  });
  expect(
    await files.countEditBatch({
      path: 'code.ts',
      base: baseline,
      replacements: [
        { find: 'a = 1', replace: 'a = 3', occurrences: 1 },
        { find: 'b = 2', replace: 'b = 4', occurrences: 1 },
      ],
    }),
  ).toEqual({
    added: 1,
    removed: 1,
    members: [
      { added: 1, removed: 1 },
      { added: 1, removed: 1 },
    ],
  });
});
test('no-follow path chain, non-regular/encoding/size and traversal reject without writes', async () => {
  const { root, files } = fixture(32);
  const other = temporaryDirectory('kite-files-external-');
  roots.push(other);
  writeFileSync(join(other, 'outside'), 'unchanged');
  directoryLink(other, join(root, 'escape'));
  const target = join(other, 'outside');
  const link = join(root, 'link');
  try {
    symlinkSync(target, link, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM')
      throw error;
    // Non-elevated Windows may only permit a junction at the final component.
    recordReparseEntry(target, link);
  }
  for (const path of ['../outside', '/absolute', 'x/../outside', 'escape/outside', 'link']) {
    let failed = false;
    try {
      await files.write({ path, base: null, content: 'bad' });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
  }
  expect(readFileSync(join(other, 'outside'), 'utf8')).toBe('unchanged');
  createPrivateText(join(root, 'large'), 'x'.repeat(33));
  await code(files.read('large'), 'file_too_large');
  createPrivateText(join(root, 'invalid'), Buffer.from([0xff]));
  await code(files.read('invalid'), 'file_encoding_invalid');
  createPrivateText(join(root, 'binary'), Buffer.alloc(20));
  await code(files.read('binary'), 'file_binary');
  await code(
    files.write({ path: 'binary-write', content: '\0'.repeat(20), base: null }),
    'file_binary',
  );
  createPrivateText(join(root, 'bom'), Buffer.from([0xef, 0xbb, 0xbf, 0x61]));
  expect((await files.read('bom')).content).toBe('\ufeffa');
  await code(
    files.write({ path: 'surrogate', content: '\ud800', base: null }),
    'file_encoding_invalid',
  );
  await code(
    files.write({ path: 'oversized', content: 'x'.repeat(33), base: null }),
    'file_too_large',
  );
  await files.close();
  await code(files.read('bom'), 'file_closed');
});
test('bounded list/search keysets include root files and never traverse symlinks', async () => {
  const { root, files } = fixture();
  privateDirectory(join(root, 'nested'));
  createPrivateText(join(root, 'a'), 'needle\nnone\nneedle');
  createPrivateText(join(root, 'nested', 'b'), 'needle');
  directoryLink(join(root, 'nested'), join(root, 'alias'));
  const p1 = await files.list({ limit: 2 });
  expect(p1.entries.map((e) => e.name)).toEqual(['a', 'alias']);
  expect(p1.entries[1]?.kind).toBe('symlink');
  expect((await files.list({ limit: 2, afterName: p1.next! })).entries.map((e) => e.name)).toEqual([
    'nested',
  ]);
  const s1 = await files.search({ text: 'needle', limit: 2 });
  expect(s1.matches.map((m) => [m.path, m.line])).toEqual([
    ['a', 1],
    ['a', 3],
  ]);
  const s2 = await files.search({ text: 'needle', limit: 2, after: s1.next! });
  expect(s2.matches.map((m) => m.path)).toEqual(['nested/b']);
  expect(s2.next).toBeNull();
  createPrivateText(join(root, 'huge-line'), `needle${'x'.repeat(32768)}`);
  const complete = await files.search({ text: 'needle' });
  expect(complete.matches).toHaveLength(4);
  expect(
    complete.matches.find((match) => match.path === 'huge-line')?.content.length,
  ).toBeGreaterThan(32768);
  await code(files.list({ limit: 201 }), 'file_page_invalid');
});

test('large Tool body requires Artifact capability while the file leaf retains complete text', async () => {
  const { files } = fixture();
  const tools = createFileTools(files);
  const context = { signal: new AbortController().signal } as ToolContext;
  const write = await tools
    .find((t) => t.id === 'files.write')!
    .execute({ path: 'large.tsv', base: null, content: 'x'.repeat(2 * 1024 * 1024) }, context);
  expect(write.outcome).toBe('succeeded');
  expect(JSON.parse(write.content).baseline.size).toBe(2 * 1024 * 1024);
  expect(JSON.parse(write.content).content).toBeUndefined();
  const read = await tools
    .find((t) => t.id === 'files.read')!
    .execute({ path: 'large.tsv' }, context);
  expect(read.outcome).toBe('failed');
  expect(read.details).toEqual({ code: 'artifact_publication_unavailable' });
  expect((await files.read('large.tsv')).content).toHaveLength(2 * 1024 * 1024);
});

test('UTF-8 filenames preserve BOM and unpaired path input is never silently replaced', async () => {
  const { root, files } = fixture();
  createPrivateText(join(root, '\ufeff你好'), 'bytes');
  expect((await files.list()).entries.map((entry) => entry.name)).toEqual(['\ufeff你好']);
  await code(files.read('\ud800'), 'file_path_invalid');
});

test('read tool defaults to 200-line pages and preserves explicit ranges and full-byte baseline', async () => {
  const { root, files } = fixture();
  const lines = Array.from(
    { length: 451 },
    (_, index) => `${index === 0 ? '\ufeff' : ''}line ${index + 1}\r\n`,
  );
  const text = lines.join('');
  createPrivateText(join(root, 'paged.csv'), text);
  const read = createFileTools(files).find((tool) => tool.id === 'files.read')!;
  const context = { signal: new AbortController().signal } as ToolContext;
  const page = async (input: Record<string, string | number>) => {
    const result = await read.execute({ path: 'paged.csv', ...input }, context);
    expect(result.outcome).toBe('succeeded');
    return JSON.parse(result.content);
  };
  expect(read.version).toBe('4');
  expect(read.description).toContain('200 lines');
  const first = await page({});
  expect(first.content).toBe(lines.slice(0, 200).join(''));
  expect(first.selection).toEqual({ fromLine: 1, toLine: 200, totalLines: 451, nextOffset: 201 });
  expect(first.baseline.hash).toBe(createHash('sha256').update(text).digest('hex'));
  expect(first.baseline.size).toBe(Buffer.byteLength(text));
  const second = await page({ offset: first.selection.nextOffset });
  expect(second.content).toBe(lines.slice(200, 400).join(''));
  expect(second.selection).toEqual({
    fromLine: 201,
    toLine: 400,
    totalLines: 451,
    nextOffset: 401,
  });
  const last = await page({ offset: second.selection.nextOffset });
  expect(last.selection).toEqual({ fromLine: 401, toLine: 451, totalLines: 451, nextOffset: null });
  expect(first.content + second.content + last.content).toBe(text);
  for (const result of [second, last]) expect(result.baseline).toEqual(first.baseline);
  const explicit = await page({ offset: 2, limit: 300 });
  expect(explicit.content).toBe(lines.slice(1, 301).join(''));
  expect(explicit.selection).toEqual({
    fromLine: 2,
    toLine: 301,
    totalLines: 451,
    nextOffset: 302,
  });
  expect(explicit.baseline).toEqual(first.baseline);
  const full = await page({ limit: 1000 });
  expect(full.content).toBe(text);
  expect(full.selection.nextOffset).toBeNull();
  expect((await files.read('paged.csv')).content).toBe(text);
});

test('literal edits match the current content without a previous read, preserving independent changes', async () => {
  const { root, files } = fixture();
  const path = 'source.txt';
  const tools = createFileTools(files, { snapshot: false });
  const edit = tools.find((t) => t.id === 'files.edit')!;
  const write = tools.find((t) => t.id === 'files.write')!;
  const context = {
    signal: new AbortController().signal,
    executionId: 'edit',
    dispatchAuthorization: { allowed: true, revision: 'test' },
    readDecisionToolResults: async () => [],
  } as unknown as ToolContext;
  const apply = (find: string, replace: string, replaceAll = false) =>
    edit.execute({ path, find, replace, replaceAll }, context);
  createPrivateText(join(root, path), 'a b a');
  expect((await write.execute({ path, content: 'replace' }, context)).outcome).toBe('failed');
  expect((await apply('a', 'x')).outcome).toBe('failed');
  expect((await apply('absent', 'x')).outcome).toBe('failed');
  expect((await apply('b', 'B')).outcome).toBe('succeeded');
  writeFileSync(join(root, path), 'a B a user');
  expect((await apply('B', 'done')).outcome).toBe('succeeded');
  expect((await apply('a', 'A', true)).outcome).toBe('succeeded');
  expect(readFileSync(join(root, path), 'utf8')).toBe('A done A user');
  writeFileSync(join(root, path), 'aaa');
  expect((await apply('aa', 'X')).outcome).toBe('failed');
  expect(readFileSync(join(root, path), 'utf8')).toBe('aaa');
});

test('an edit never replays against a concurrent update even if the literal still matches', async () => {
  const { root, files } = fixture();
  const path = 'record.txt';
  createPrivateText(join(root, path), 'original token');
  let attempts = 0;
  const edit = createFileTools({
    ...files,
    async edit(input) {
      if (++attempts === 1) writeFileSync(join(root, path), 'concurrent token');
      return files.edit(input);
    },
  }).find((tool) => tool.id === 'files.edit')!;
  const context = {
    signal: new AbortController().signal,
    readDecisionToolResults: async () => {
      throw Error('unexpected history lookup');
    },
  } as unknown as ToolContext;
  const input = { path, find: 'token', replace: 'updated' };
  expect(await edit.execute(input, context)).toMatchObject({
    outcome: 'failed',
    details: { code: 'file_baseline_conflict' },
  });
  expect(attempts).toBe(1);
  expect(readFileSync(join(root, path), 'utf8')).toBe('concurrent token');
  expect((await edit.execute(input, context)).outcome).toBe('succeeded');
  expect(readFileSync(join(root, path), 'utf8')).toBe('concurrent updated');
});
