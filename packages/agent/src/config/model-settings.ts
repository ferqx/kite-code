const selectableEfforts = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultar']);
export const modelEfforts: ReadonlySet<string> = new Set(['none', 'minimal', ...selectableEfforts]);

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
