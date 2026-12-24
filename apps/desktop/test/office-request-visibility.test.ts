import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { runInlineEdit } from '../electron/inline-ai';

const source = readFileSync(new URL('../electron/office-request-view.ts', import.meta.url), 'utf8');
const emitted = ts
  .transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })
  .outputText.replace(/^import[\s\S]*?;\n/gm, '')
  .replace(/^export /gm, '');
const Request = new Function(
  'inlineConversationHeight',
  `${emitted}\nreturn NativeOfficeRequestView;`,
)(244);
test('inline cache is bounded to whole turns and paired provider receipts for this view', () => {
  const view = new Request({}, { x: 0, y: 0, width: 1, height: 1 });
  view.inline = true;
  assert.equal(view.inlineCacheRatio, undefined);
  view.recordInlineCache(100, 50);
  view.recordInlineCache(400, 0);
  assert.equal(view.inlineCacheRatio, 0.1);
  for (let n = 0; n < 1000; n++)
    view.rememberInline({ kind: 'answer', instruction: String(n), message: 'ok' });
  assert.deepEqual(
    view.inlineHistory().map((turn: { instruction: string }) => turn.instruction),
    ['996', '997', '998', '999'],
  );
  for (const c of ['a', 'b', 'c'])
    view.rememberInline({ kind: 'answer', instruction: c.repeat(2000), message: c.repeat(2000) });
  assert.deepEqual(
    view.inlineHistory().map((turn: { instruction: string }) => turn.instruction[0]),
    ['b', 'c'],
  );
  view.close();
  view.recordInlineCache(100, 100);
  assert.equal(view.inlineCacheRatio, undefined);
  assert.deepEqual(view.inlineHistory(), []);
});
test('closing an Inline AI view clears its thread, including when undo restores an earlier canvas', async () => {
  const create = () => {
    const view = new Request({}, { x: 0, y: 0, width: 1, height: 1 });
    view.inline = true;
    view.claim = async () => true;
    view.settle = async () => {};
    return view;
  };
  const scripts: string[] = [];
  const ask = async (
    view: InstanceType<typeof Request>,
    instruction: string,
    expected: string[],
  ) => {
    await runInlineEdit({
      threadId: crypto.randomUUID(),
      view,
      instruction,
      serial: 1,
      signal: new AbortController().signal,
      cn: true,
      current: () => true,
      evaluate: async <T>(code: string) => {
        scripts.push(code);
        return (
          code.includes('inlineSnapshot')
            ? {
                token: 'same',
                context: { items: [{ id: '1', kind: 'shape' }], previous: ['stale'] },
              }
            : true
        ) as T;
      },
      edit: async (ctx, _prompt, _signal, turns) => {
        assert.deepEqual(ctx.previous, []);
        assert.deepEqual(
          turns.map((t) => t.instruction),
          expected,
        );
        return [{ id: '1', format: { bold: true } }];
      },
    });
    assert.equal(view.inlineHistory().at(-1)?.instruction, instruction);
  };
  const first = create();
  await ask(first, 'private-1', []);
  await ask(first, 'private-2', ['private-1']);
  first.close();
  first.rememberInline({ kind: 'answer', instruction: 'late', message: 'late' });
  assert.deepEqual(first.inlineHistory(), []);
  await ask(create(), 'private-3', []);
  assert.ok(scripts.every((code) => !code.includes('private-')));
});
test('PPT keeps the same anchor side and resizes only once for a conversation', () => {
  for (const [y, expectedTop, expectedHeight] of [
    [40, 66, 244],
    [350, 100, 244],
    [235, 261, 239],
  ] as const) {
    const request = new Request({}, { x: 15, y, width: 30, height: 20 });
    const frames: { y: number; height: number }[] = [];
    request.view = {
      getBounds: () => frames.at(-1),
      setBounds: (frame: { y: number; height: number }) => frames.push(frame),
    };
    request.inline = true;
    request.height = 85;
    const bounds = { x: 0, y: 0, width: 460, height: 500 };
    request.bounds(bounds);
    request.fitHeight(244);
    request.fitHeight(85);
    request.bounds(bounds);
    request.fitHeight(244);
    assert.equal(frames.length, 2);
    assert.equal(frames[1]?.height, expectedHeight);
    assert.equal(frames[1]?.y, expectedTop);
    assert.equal(frames[0]?.y, y === 350 ? y - 6 - 85 : expectedTop);
    request.bounds({ ...bounds, height: 720 });
    assert.equal(frames.at(-1)?.height, 244);
  }
});
test('request visibility waits for ready and hides without retiring pending input', () => {
  const request = new Request({}, { x: 0, y: 0, width: 1, height: 1 });
  const calls: boolean[] = [];
  request.view = {
    setVisible: (value: boolean) => calls.push(value),
    webContents: { isDestroyed: () => false },
  };
  request.visible(true);
  assert.deepEqual(calls, [false]);
  request.visible(false);
  request.ready = true;
  request.visible(request.shown);
  assert.equal(calls.at(-1), false);
  assert.equal(request.closed, false);
  request.visible(true);
  assert.equal(calls.at(-1), true);
  request.closed = true;
  const length = calls.length;
  request.visible(false);
  assert.equal(calls.length, length);
  request.closed = false;
  request.view.webContents.isDestroyed = () => true;
  request.visible(true);
  assert.equal(calls.length, length);
  assert.match(source, /this.ready = true;\s*this.visible\(this.shown\)/);
});
