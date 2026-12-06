import { expect, test } from 'bun:test';
import { nativeShellOutput } from '../src/native-shell-output';

const stdout = (content: string, droppedBytes = '0') => ({
  stream: 'stdout' as const,
  content,
  droppedBytes,
});
const stderr = (content: string) => ({ stream: 'stderr' as const, content, droppedBytes: '0' });

test('Shell logs retain arrival order and independent renditions across chunks and gaps', () => {
  const runs = nativeShellOutput([
    stdout('\u001b[3'),
    stderr('诊断 '),
    stdout('2m启动 '),
    stderr('\u001b[31m警告 '),
    stdout('完成'),
    stdout('', '12'),
    stdout('普通'),
    stderr('仍是警告\u001b[39m。'),
  ]);
  expect(runs.map(({ text, style }) => [text, style?.color])).toEqual([
    ['诊断 ', undefined],
    ['启动 ', 'var(--shell-ansi-2)'],
    ['警告 ', 'var(--shell-ansi-1)'],
    ['完成', 'var(--shell-ansi-2)'],
    ['\nOutput bytes unavailable: 12 (stdout).\n普通', undefined],
    ['仍是警告', 'var(--shell-ansi-1)'],
    ['。', undefined],
  ]);
});

test('Shell logs render indexed and RGB colors while dropping non-display controls', () => {
  const runs = nativeShellOutput([
    stdout('\u001b]8;;https://example.test\u001b'),
    stdout('\\\u001b[38;5;208mindexed\u001b]8;;\u0007'),
    stdout('\u001b[1;3;4;38:2::12:34:56;48;2;7;8;9mRGB'),
    stdout('\u001b[0m\u001b[2J<svg>plain</svg>\u001b[38:5m.'),
  ]);
  expect(runs.map(({ text, style }) => [text, style])).toEqual([
    ['indexed', { color: 'rgb(255 135 0)' }],
    [
      'RGB',
      {
        color: 'rgb(12 34 56)',
        backgroundColor: 'rgb(7 8 9)',
        fontWeight: 700,
        fontStyle: 'italic',
        textDecorationLine: 'underline',
      },
    ],
    ['<svg>plain</svg>.', undefined],
  ]);
});

test('Shell log rendering caps styled spans without losing the retained text', () => {
  const runs = nativeShellOutput([stdout('\u001b[32ma\u001b[31mb'.repeat(3000))]);
  expect(runs.length).toBeLessThan(4100);
  expect(runs.at(-1)?.style).toBeUndefined();
  expect(runs.map(({ text }) => text).join('')).toBe('ab'.repeat(3000));
});
