import { expect, test } from 'bun:test';
import { windowsBrowser } from '../../../src/tools/windows-browser';

test('browser navigation uses the Windows protocol handler and a single URL argument', () => {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const open = windowsBrowser('default-browser', 'https://www.zhihu.com/hot', (scheme) => {
    expect(scheme).toBe('https');
    return chrome;
  });
  expect(open?.args).toEqual([
    '--app',
    chrome,
    '--arg=--new-window',
    '--arg=https://www.zhihu.com/hot',
  ]);
  expect(open?.processName).toBe('chrome');
  expect(
    windowsBrowser('浏览器', 'http://example.org', (scheme) => {
      expect(scheme).toBe('http');
      return 'D:\\firefox.exe';
    })?.args,
  ).toContain('--arg=-new-window');
  expect(
    windowsBrowser('Microsoft Edge', 'https://www.zhihu.com/hot', () => {
      throw Error('unexpected lookup');
    })?.processName,
  ).toBe('msedge');
  expect(windowsBrowser('msedge.exe', 'https://example.org/?a=x&b=2')?.args.at(-1)).toBe(
    '--arg=https://example.org/?a=x&b=2',
  );
});
test('unsupported associations and non-web destinations cannot select an arbitrary launcher', () => {
  for (const exe of ['C:\\Windows\\System32\\cmd.exe', 'chrome.exe', 'C:\\OpenWith.exe'])
    expect(() => windowsBrowser('default-browser', undefined, () => exe)).toThrow(
      'computer_default_browser_unsupported',
    );
  for (const url of [
    '--remote-debugging-port=1',
    'file:///a',
    'javascript:alert(1)',
    'https://user:secret@example.org',
    'https://example.org/\n--flag',
    null,
    {},
  ])
    expect(() => windowsBrowser('chrome', url)).toThrow('invalid_computer_url');
  expect(() => windowsBrowser('notepad', 'https://example.org')).toThrow(
    'invalid_computer_browser',
  );
  expect(windowsBrowser('CalculatorApp')).toBeUndefined();
});
