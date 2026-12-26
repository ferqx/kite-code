import { expect, test } from 'bun:test';
import { createConfigurationSnapshot } from '@kite-ai/agent/config';
import { readServiceRecoverySnapshot } from '../../src/configuration/shared';
import { resolveModelRoleTarget, sealedTitleRoleTarget } from '../../src/model-roles';

test('legacy sealed Runs preserve separate title and approval targets and reject altered snapshots', () => {
  const modelRoles = {
    fast: {
      model: 'fast',
      purposes: {
        sessionTitle: { model: 'title', reasoningEffort: 'low' as const },
        autoApproval: { model: 'review', reasoningEffort: 'high' as const },
      },
    },
  };
  const stored = createConfigurationSnapshot({
    modelId: 'main',
    modelRoles,
  });
  const snapshot = { ...stored, authorizationCheckPreset: {}, defaultAutoReview: null };
  expect(sealedTitleRoleTarget({ configuration: { modelId: 'main', snapshot } })?.target).toEqual(
    modelRoles.fast.purposes.sessionTitle,
  );
  const { recovery } = readServiceRecoverySnapshot(snapshot);
  expect(
    resolveModelRoleTarget(recovery.legacyModelRoles as typeof modelRoles, 'autoApproval'),
  ).toEqual(modelRoles.fast.purposes.autoApproval);
  const altered = { ...snapshot, configuration: { ...snapshot.configuration, modelRoles: {} } };
  expect(
    sealedTitleRoleTarget({ configuration: { modelId: 'main', snapshot: altered } }),
  ).toBeUndefined();
  expect(() => readServiceRecoverySnapshot(altered)).toThrow();
});
