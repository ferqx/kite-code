import { expect, test } from 'bun:test';
import {
  createTextWindow,
  fileReadRange,
  selectTextWindow,
} from '../../../src/tools/files/text-window';

test('decoded chunks and complete text have identical physical lines and continuation', () => {
  const lines = ['开头\r\n', '\n', '末尾🙂'];
  for (const text of ['', ...lines, lines.join(''), lines.join('') + '\n']) {
    const expected = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    for (const offset of [1, 2, 3, 4])
      for (const limit of [1, 2, 200]) {
        const range = { offset, limit };
        const window = createTextWindow(range);
        for (const character of text) window.accept(character);
        window.accept('');
        const end = Math.min(expected.length, offset - 1 + limit);
        const snapshot = {
          content: expected.slice(offset - 1, end).join(''),
          selection: {
            fromLine: offset,
            toLine: offset > expected.length ? null : end,
            totalLines: expected.length,
            nextOffset: end < expected.length ? end + 1 : null,
          },
        };
        expect(window.finish()).toEqual(snapshot);
        expect(selectTextWindow(text, range)).toEqual(snapshot);
      }
  }
});

test('read_file defaults to 200 lines and requires positive safe integers', () => {
  const range = fileReadRange({});
  expect(selectTextWindow('x\n'.repeat(201), range).selection?.nextOffset).toBe(201);
  for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
    expect(() => fileReadRange({ limit: value })).toThrow('file_read_range_invalid');
    expect(() => fileReadRange({ offset: value })).toThrow('file_read_range_invalid');
  }
});
