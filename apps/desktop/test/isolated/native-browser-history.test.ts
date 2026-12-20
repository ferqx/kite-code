import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { nativeBrowserHistory } from '../../electron/browser-history';
import { browserAddress, nativeBrowserHistoryLimit } from '../../src/native-browser-bridge';

test('address history persists original queries, deduplicates destinations and bounds retention', () => {
  const root = temporaryDirectory('kite-browser-history-');
  try {
    const history = nativeBrowserHistory(root);
    const save = (value: string) => history.remember(value, browserAddress(value));
    expect(history.read()).toEqual([]);
    save('  文档格式  ');
    save('example.test');
    save('https://example.test/');
    expect(nativeBrowserHistory(root).read()).toEqual(['https://example.test/', '文档格式']);

    for (let index = 0; index < nativeBrowserHistoryLimit + 12; index++) save(`搜索 ${index}`);
    const saved = nativeBrowserHistory(root).read();
    expect(saved).toHaveLength(nativeBrowserHistoryLimit);
    expect(saved[0]).toBe(`搜索 ${nativeBrowserHistoryLimit + 11}`);
    expect(saved).not.toContain('文档格式');
  } finally {
    for (const path of readdirSync(root)) unlinkSync(join(root, path));
    rmdirSync(root);
  }
});

test('invalid stored history keeps its bytes and suggestions continue in memory', () => {
  const root = temporaryDirectory('kite-browser-history-corrupt-');
  try {
    const first = 'https://example.test/';
    nativeBrowserHistory(root).remember(first, first);
    const path = join(root, readdirSync(root)[0]!);
    writeFileSync(path, '[invalid history');
    const history = nativeBrowserHistory(root);
    expect(history.read()).toEqual([]);
    history.remember(first, first);
    expect(history.read()).toEqual([first]);
    expect(readFileSync(path, 'utf8')).toBe('[invalid history');
  } finally {
    for (const path of readdirSync(root)) unlinkSync(join(root, path));
    rmdirSync(root);
  }
});
