const selectableEfforts = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultar']);
export const modelEfforts: ReadonlySet<string> = new Set(['none', 'minimal', ...selectableEfforts]);

/** Only the exact model names added by this upsert can receive initial preferences. */
export function validInitialModelSettings(operation: Record<string, unknown>): boolean {
  const settings = operation.initialModelSettings;
  if (settings === undefined) return true;
  if (
    operation.kind === 'remove' ||
    operation.provider === 'codex' ||
    !Array.isArray(operation.modelNames) ||
    !Array.isArray(settings) ||
    !settings.length ||
    settings.length > operation.modelNames.length
  )
    return false;
  const available = new Set(operation.modelNames);
  return settings.every((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
    const { name, enabled, contextWindowTokens } = row;
    return (
      Object.keys(row).every((key) => ['name', 'enabled', 'contextWindowTokens'].includes(key)) &&
      typeof name === 'string' &&
      name.trim() === name &&
      !!name &&
      available.delete(name) &&
      typeof enabled === 'boolean' &&
      (contextWindowTokens === undefined ||
        (Number.isSafeInteger(contextWindowTokens) && contextWindowTokens > 0))
    );
  });
}

/** Existing connection routes removed by this upsert must be explicit, distinct and not re-added. */
export function validRemovedModelNames(operation: Record<string, unknown>): boolean {
  const removals = operation.removeModelNames;
  if (removals === undefined) return true;
  if (
    operation.kind === 'remove' ||
    operation.connectionId === null ||
    !Array.isArray(operation.modelNames) ||
    !Array.isArray(removals) ||
    !removals.length
  )
    return false;
  const seen = new Set<string>();
  for (const name of removals) {
    if (
      typeof name !== 'string' ||
      !name ||
      name.trim() !== name ||
      name.length > 256 ||
      /[\r\n]/.test(name) ||
      name.includes(String.fromCharCode(0)) ||
      seen.has(name)
    )
      return false;
    seen.add(name);
  }
  const added = new Set(
    operation.modelNames
      .filter((name): name is string => typeof name === 'string')
      .map((name) => name.trim()),
  );
  return ![...seen].some((name) => added.has(name));
}

/** Finite settings-only intents shared by the durable service journal and desktop backup. */
export function validUserModelSetting(operation: Record<string, unknown>): boolean {
  const keys = Object.keys(operation).sort().join(',');
  if (operation.kind === 'contextWindow') {
    const value = operation.contextWindowTokens;
    return (
      keys === 'contextWindowTokens,kind,modelId' &&
      typeof operation.modelId === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(operation.modelId) &&
      (value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0))
    );
  }
  const choices = operation.choices;
  return (
    operation.kind === 'providerEfforts' &&
    keys === 'choices,connectionId,kind' &&
    typeof operation.connectionId === 'string' &&
    /^[a-f0-9]{64}$/.test(operation.connectionId) &&
    (choices === null ||
      (Array.isArray(choices) &&
        choices.length > 0 &&
        choices.length <= selectableEfforts.size &&
        new Set(choices).size === choices.length &&
        choices.every((value) => typeof value === 'string' && selectableEfforts.has(value))))
  );
}

/** Fast-role settings operation with a closed target and purpose override shape. */
export function validModelRoleOperation(operation: Record<string, unknown>): boolean {
  if (operation.kind !== 'modelRole' || operation.role !== 'fast') return false;
  if (Object.keys(operation).sort().join(',') !== 'kind,role,value') return false;
  const modelId = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value);
  const effort = (value: unknown) =>
    value === undefined ||
    (typeof value === 'string' && value !== undefined && modelEfforts.has(value));
  const target = (value: unknown): boolean => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entry = value as Record<string, unknown>;
    const keys = Object.keys(entry).sort().join(',');
    return (
      (keys === 'model' || keys === 'model,reasoningEffort') &&
      modelId(entry.model) &&
      effort(entry.reasoningEffort)
    );
  };
  if (operation.value === null) return true;
  if (!operation.value || typeof operation.value !== 'object' || Array.isArray(operation.value))
    return false;
  const fast = operation.value as Record<string, unknown>;
  if (
    Object.keys(fast).some((key) => !['model', 'reasoningEffort', 'purposes'].includes(key)) ||
    !modelId(fast.model) ||
    !effort(fast.reasoningEffort)
  )
    return false;
  if (fast.purposes === undefined) return true;
  if (!fast.purposes || typeof fast.purposes !== 'object' || Array.isArray(fast.purposes))
    return false;
  const purposes = fast.purposes as Record<string, unknown>;
  return (
    Object.keys(purposes).every((key) => ['sessionTitle', 'autoApproval'].includes(key)) &&
    Object.values(purposes).every(target)
  );
}
