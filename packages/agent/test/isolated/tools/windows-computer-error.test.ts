import { expect, test } from 'bun:test';
import { windowsComputerError } from '../../../src/tools/windows-computer-error';

test('Windows keeps foreground gate and withheld delivery route evidence without private native output', () => {
  const result = windowsComputerError({
    code: 'POLICY_DENIED',
    message: 'secret window title',
    suggestion: 'Use --headed',
    platform_detail: 'secret path',
    details: {
      check: 'foreground',
      foreground_effect: true,
      kind: 'shows_menu',
      effect: 'focus_steal',
      mechanisms: ['click', 'ValuePattern.SetValue', 'secret'],
      name: 'secret',
    },
    disposition: { delivery: 'not_delivered', retry: 'safe' },
  });
  expect(result).toStartWith('computer_native_POLICY_DENIED');
  expect(result).toContain('would affect the foreground');
  expect(result).toContain('"foreground_effect":true');
  expect(result).toContain('"mechanisms":["click","ValuePattern.SetValue"]');
  expect(result).toContain('"kind":"shows_menu"');
  expect(result).toContain('"effect":"focus_steal"');
  expect(result).toContain('"delivery":"not_delivered","retry":"safe"');
  expect(result).not.toMatch(/secret|--headed/);
});

test('Windows preserves native reason codes but never suggests replay for uncertain actions', () => {
  const message = windowsComputerError({
    code: 'ACTION_FAILED',
    details: { kind: 'post_action_verification', actual: 'private' },
    disposition: { delivery: 'delivery_uncertain', retry: 'safe' },
  });
  expect(message).toContain('computer_native_ACTION_FAILED');
  expect(message).toContain('post_action_verification');
  expect(message).toContain('"delivery":"delivery_uncertain","retry":"unknown"');
  expect(message).not.toContain('private');
  expect(
    windowsComputerError({
      code: 'STALE_REF',
      disposition: { delivery: 'delivered_unverified', retry: 'unsafe' },
    }),
  ).toContain('"retry":"unsafe"');
});

test('Windows diagnostic bounds unknown data including plausible identifier-shaped secrets', () => {
  const message = windowsComputerError({
    code: 'SECRET',
    details: { kind: 'secret', effect: 'secret', mechanisms: ['SECRET'] },
    disposition: { delivery: 'secret', retry: 'secret' },
  });
  expect(message).toStartWith('computer_native_failed');
  expect(message).not.toMatch(/secret/i);
  expect(
    windowsComputerError({
      code: 'POLICY_DENIED',
      details: { mechanisms: Array(1000).fill('LegacyIAccessible.DoDefaultAction') },
    }).length,
  ).toBeLessThan(512);
  expect(windowsComputerError(null)).toContain('"delivery":"unknown","retry":"unknown"');
});
