import { expect, test } from 'bun:test';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import {
  readServiceRecoverySnapshot,
  selectMcpHumanConnectionHandoff,
} from '../../src/configuration/shared';

test('new and legacy Runs keep independent human connection checks; only an exact sealed marker is recognized', () => {
  expect(selectMcpHumanConnectionHandoff(false, undefined)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(false, 1)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, undefined)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, true)).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, '1')).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, 1)).toBe(true);
  const legacy = readServiceRecoverySnapshot({
    ...createConfigurationSnapshot({}),
    authorizationCheckPreset: {},
    defaultAutoReview: null,

    mcpConnectionReviewHandoff: true,
  }).recovery;
  expect(legacy.mcpConnectionReviewHandoff).toBe(true);
  expect(legacy.mcpHumanConnectionReviewHandoff).toBe(false);
  expect(selectMcpHumanConnectionHandoff(true, 1, legacy.mcpHumanConnectionReviewHandoff)).toBe(
    false,
  );
});
