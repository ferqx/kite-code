import { describe, expect, test } from 'bun:test';
import { promptShortcutToken } from '../src/desktop/prompt-shortcuts';

describe('desktop prompt shortcuts', () => {
  const read = (text: string) => promptShortcutToken(text, text.length, text.length);
  test('recognizes a standalone mention at the current caret', () => {
    expect(read('请用 @cold')).toEqual({ start: 3, end: 8, trigger: '@', query: 'cold' });
    expect(read('邮箱 x@y')).toBeUndefined();
    expect(promptShortcutToken('@cold', 0, 5)).toBeUndefined();
  });
  test('commands start a line, not a prose token or file path', () => {
    expect(read('说明\n  /pl')?.query).toBe('pl');
    expect(read('说明 /pl')).toBeUndefined();
    expect(read('/tmp/file')).toBeUndefined();
  });
});
