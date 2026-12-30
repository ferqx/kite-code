import { expect, test } from 'bun:test';
import { createConfigurationSnapshot, type JsonObject } from '@kite-ai/agent/config';
import { toolReviewContract } from '@kite-ai/agent/permissions';
import { selectProfile } from '@kite-ai/agent/profile';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { readServiceRecoverySnapshot } from '../../src/configuration/shared';

test('Service rejects retired model roles before recovering a sealed Run', () => {
  const snapshot = {
    ...createConfigurationSnapshot({ models: [], modelId: null }),
    authorizationCheckPreset: { kind: 'disabled' },
    mcpConnectionReviewHandoff: true,
    shellReviewEquivalence: 1,
    shellReviewWorktree: 1,
    defaultAutoReview: 'dangerous_shell',
    toolReview: toolReviewContract,
    browser: null,
    web: null,
    webSearch: { kind: 'none', reason: 'disabled' },
    projectSkillBindings: [],
    contextTokenModelBindingDigest: 'a'.repeat(64),
    modelTransport: { digest: 'b'.repeat(64) },
  };
  expect(readServiceRecoverySnapshot(snapshot).recovery.defaultAutoReview).toBe('dangerous_shell');
  const retired: JsonObject[] = [
    { modelRoles: { fast: { model: 'old' } } },
    { autoApproval: { timeoutMs: 200 } },
    { tools: [{ id: 'files.reinspect_images' }] },
  ];
  for (const legacy of retired) {
    const configuration = { ...snapshot.configuration, ...legacy };
    const saved = { ...snapshot, configuration };
    expect(() => readServiceRecoverySnapshot(saved)).toThrow('recovery_configuration_unavailable');
  }
});

test('untyped Service callers cannot inject the retired reviewer', () => {
  const profile = selectProfile({ dataRoot: process.cwd(), profile: 'test' });
  expect(() =>
    createDefaultProcessConfiguration({
      profile,
      // @ts-expect-error The entry point must reject JavaScript callers as well.
      authorizationCheck: { id: 'retired' },
    }),
  ).toThrow('authorization_check_unavailable');
});
