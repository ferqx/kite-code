import { expect, test } from 'bun:test';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import {
  readServiceRecoverySnapshot,
  selectMcpHumanConnectionHandoff,
} from '../../src/configuration/shared';

test('only current Run bindings support human connection checks', () => {
  expect(selectMcpHumanConnectionHandoff(false, undefined)).toBe(true);
  expect(selectMcpHumanConnectionHandoff(false, 1)).toBe(true);
  expect(selectMcpHumanConnectionHandoff(false, undefined, false)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, undefined)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, true)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, '1')).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, 1)).toBe(true);
  expect(() =>
    readServiceRecoverySnapshot({
      ...createConfigurationSnapshot({}),
      authorizationCheckPreset: {},
      defaultAutoReview: null,
      mcpConnectionReviewHandoff: true,
    }),
  ).toThrow('recovery_configuration_unavailable');
});
