import {
  createConfigurationSnapshot,
  type EffectiveConfiguration,
  type JsonObject,
  type ModelConfiguration,
  type ModelRoleTargetConfiguration,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import type { RunRecord } from '@kite-ai/agent/storage';
import type { ReasoningEffort } from '@kite-ai/ai';

export type ModelRolePurpose = 'sessionTitle' | 'autoApproval';

function object(value: Json | undefined): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

/** Purpose override wins over the fast role base target. */
export function resolveModelRoleTarget(
  roles: EffectiveConfiguration['modelRoles'],
  purpose: ModelRolePurpose,
): ModelRoleTargetConfiguration | undefined {
  const fast = roles?.fast;
  if (!fast) return undefined;
  return (
    fast.purposes?.[purpose] ?? {
      model: fast.model,
      ...(fast.reasoningEffort === undefined ? {} : { reasoningEffort: fast.reasoningEffort }),
    }
  );
}

/** Model IDs referenced by the configured fast role, including purpose overrides. */
export function modelRoleModelIds(roles: EffectiveConfiguration['modelRoles']): string[] {
  const ids = new Set<string>();
  const add = (target: ModelRoleTargetConfiguration | undefined) => {
    if (target) ids.add(target.model);
  };
  add(roles?.fast);
  add(roles?.fast?.purposes?.sessionTitle);
  add(roles?.fast?.purposes?.autoApproval);
  return [...ids];
}

/** Apply a role-level effort override without mutating the effective model record. */
export function roleTargetModel(
  model: ModelConfiguration,
  reasoningEffort: ReasoningEffort | undefined,
): ModelConfiguration {
  if (reasoningEffort === undefined) return model;
  return { ...model, options: { ...(model.options ?? {}), reasoningEffort } };
}

/** Read the sealed fast-role title target from an original Run without trusting current settings. */
export function sealedTitleRoleTarget(
  run: Pick<RunRecord, 'configuration'>,
): { saved: JsonObject; target: ModelRoleTargetConfiguration; snapshot: JsonObject } | undefined {
  try {
    const manifest = object(run.configuration as Json | undefined);
    if (!manifest || typeof manifest.modelId !== 'string') return undefined;
    let saved = object(manifest.snapshot as Json | undefined);
    if (saved?.kind === 'human_input_processing') saved = object(saved.originalConfiguration);
    if (
      !saved ||
      saved.version !== 1 ||
      typeof saved.digest !== 'string' ||
      !object(saved.configuration)
    )
      return undefined;
    const snapshot = createConfigurationSnapshot(
      object(saved.configuration) as EffectiveConfiguration,
    );
    if (snapshot.digest !== saved.digest) return undefined;
    const fast = snapshot.configuration.modelRoles?.fast;
    if (!fast) return undefined;
    const target = fast.purposes?.sessionTitle ?? fast;
    return {
      saved,
      target: {
        model: target.model,
        ...(target.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: target.reasoningEffort }),
      },
      snapshot: saved,
    };
  } catch {
    return undefined;
  }
}

/** A sealed snapshot target record for the same role model, including its effective role effort. */
export function sealedRoleModel(
  saved: JsonObject,
  target: ModelRoleTargetConfiguration,
): ModelConfiguration | undefined {
  const configuration = object(saved.configuration);
  const models = configuration?.models;
  if (!Array.isArray(models)) return undefined;
  const matches = models.filter((entry) => object(entry)?.id === target.model);
  if (matches.length !== 1) return undefined;
  return matches[0] as unknown as ModelConfiguration;
}
