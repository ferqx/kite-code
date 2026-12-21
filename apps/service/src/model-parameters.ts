import {
  type ConfigurationEdit,
  ConfigurationError,
  type JsonObject,
  type ModelConfiguration,
} from '@kite-ai/agent/config';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  effectiveModelInputCapacity,
} from '@kite-ai/agent/context-estimate';
import type { Json } from '@kite-ai/agent/extensions';
import { reasoningEffortLevels } from '@kite-ai/ai';
import { parseModelPreset } from './model-options';
import { isSupportedModelProvider, providerConnectionId } from './model-providers';

export type ProviderEfforts = {
  connectionId: string;
  choices: (typeof reasoningEffortLevels)[number][] | null;
};
export type ProviderParameterSource = { inheritedWindow?: Json; alias?: string };

function orderedChoices(value: Json | undefined): ProviderEfforts['choices'] {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || !value.length || value.length > reasoningEffortLevels.length)
    throw new ConfigurationError('invalid_model_effort_choices');
  const ordered = reasoningEffortLevels.filter((choice) => value.includes(choice));
  if (ordered.length !== value.length) throw new ConfigurationError('invalid_model_effort_choices');
  return ordered;
}

// A connection owns one set of choices, including for local Codex and future model discoveries.
// Never use the display name, endpoint or the first model as the preference key.
export function providerEfforts(user: JsonObject): ProviderEfforts[] {
  const options = user.providerEfforts;
  if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options)))
    throw new ConfigurationError('invalid_model_effort_choices');
  const ids = new Set<string>();
  for (const entries of [user._providerConnections, user.models]) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries)
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        entry.remove !== true &&
        isSupportedModelProvider(entry.provider) &&
        typeof entry.baseURL === 'string'
      )
        ids.add(providerConnectionId(entry));
  }
  return Array.from(ids, (connectionId) => ({
    connectionId,
    choices: orderedChoices(options?.[connectionId]),
  }));
}

export function providerEffortEdit(
  user: JsonObject,
  { connectionId, choices }: ProviderEfforts,
): ConfigurationEdit {
  const current = providerEfforts(user).find(
    (preference) => preference.connectionId === connectionId,
  );
  if (!current) throw new ConfigurationError('provider_settings_override');
  const path = ['providerEfforts', connectionId];
  if (choices === null) return { kind: 'remove', path };
  return { kind: 'set', path, value: orderedChoices(choices)! };
}

export function verifyProviderEfforts(
  user: JsonObject,
  { connectionId, choices }: ProviderEfforts,
) {
  const current = providerEfforts(user).find(
    (preference) => preference.connectionId === connectionId,
  );
  if (!current || current.choices?.join() !== orderedChoices(choices)?.join())
    throw new ConfigurationError('provider_settings_override');
}

export function contextSettings(
  model: ModelConfiguration,
  explicit: JsonObject | undefined,
  source: ProviderParameterSource | undefined,
  hasLocalModel: boolean,
) {
  const editable = hasLocalModel && !Object.hasOwn(explicit ?? {}, 'modelCapabilities');
  const inherited = editable
    ? source?.inheritedWindow
    : model.modelCapabilities?.contextWindowTokens;
  return {
    contextWindowEditable: editable,
    contextWindowDefaultTokens:
      typeof inherited === 'number' && Number.isSafeInteger(inherited) && inherited > 0
        ? inherited
        : DEFAULT_CONTEXT_WINDOW_TOKENS,
  };
}

export function contextWindowEdit(
  model: ModelConfiguration,
  index: number,
  source: ProviderParameterSource | undefined,
  explicit: JsonObject | undefined,
  value: number | null,
): ConfigurationEdit {
  if (!contextSettings(model, explicit, source, index >= 0).contextWindowEditable)
    throw new ConfigurationError('model_settings_override');
  const path = source
    ? ['modelOptions', model.id, 'contextWindowTokens']
    : ['models', index, 'modelCapabilities', 'contextWindowTokens'];
  if (value === null) return { kind: 'remove', path };
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new ConfigurationError('invalid_model_options');
  return { kind: 'set', path, value };
}

export function verifyContextWindow(model: ModelConfiguration, value: number | null) {
  const window = model.modelCapabilities?.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
  if (value !== null && window !== value) throw new ConfigurationError('model_settings_override');
  const capacity = effectiveModelInputCapacity(
    { ...model.modelCapabilities, contextWindowTokens: window },
    parseModelPreset(model.options).maxOutputTokens,
  );
  if (capacity.usableInputTokens === 0) throw new ConfigurationError('model_input_budget_empty');
}
