import { expect, test } from 'bun:test';
import { minimumWindowsVersion, verifyWindowsBaseline } from '../../../src/jobs/windows-baseline';

test('Windows shell preflight requires the declared native floor and a supported host', () => {
  expect(minimumWindowsVersion).toBe('10.0.19045');
  for (const host of ['10.0.19045', '10.0.22000', '10.0.26100'])
    verifyWindowsBaseline(minimumWindowsVersion, host);
  for (const host of [
    '10.0.19044',
    '6.3.26100',
    '10.0.',
    '10.0.19045abc',
    '',
    '10.0.9999999999999999999999999',
  ])
    expect(() => verifyWindowsBaseline(minimumWindowsVersion, host)).toThrow(
      'unsupported_windows_version',
    );
  for (const declared of [undefined, null, 19045, '10.0.19044', '10.0.22000'])
    expect(() => verifyWindowsBaseline(declared, '10.0.26100')).toThrow(
      'windows_shell_asset_invalid',
    );
});
