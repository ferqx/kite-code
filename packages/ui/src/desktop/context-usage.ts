import type { ContextEstimate } from '@kite-ai/client';
import { currentLanguage, displayText } from './i18n';
import { formatTokenQuantity } from './token-quantity';

export type ContextUsage = Readonly<
  Partial<
    Pick<
      ContextEstimate,
      | 'totalInputTokens'
      | 'contextWindowTokens'
      | 'usableInputTokens'
      | 'breakdown'
      | 'forecastUnavailable'
      | 'lastActualInput'
    >
  > & {
    reportedBaseline?: true;
    /** Visible previous projection while a newer exact scope is being read. */
    previousEstimate?: true;
  }
>;

const percentFormat = () =>
  new Intl.NumberFormat(currentLanguage(), {
    maximumFractionDigits: 1,
    style: 'percent',
  });

export function formatContextPercentage(fraction: number): string {
  return percentFormat().format(fraction);
}

export function describeContextUsage(usage?: ContextUsage, loading?: boolean) {
  const forecastUnavailable = usage?.forecastUnavailable === true;
  const input = forecastUnavailable ? usage?.lastActualInput?.inputTokens : usage?.totalInputTokens;
  const modelWindow = usage?.contextWindowTokens;
  const used = input !== undefined && Number.isSafeInteger(input) && input >= 0 ? input : undefined;
  const capacity =
    modelWindow !== undefined && Number.isSafeInteger(modelWindow) && modelWindow > 0
      ? modelWindow
      : undefined;
  const percentage =
    used !== undefined && capacity !== undefined
      ? displayText('activity', 'about', [formatContextPercentage(used / capacity)])
      : undefined;
  const meterValue =
    used !== undefined && capacity !== undefined ? Math.min(used, capacity) : undefined;
  const fillPercentage =
    meterValue !== undefined && capacity !== undefined ? (meterValue / capacity) * 100 : undefined;
  const previousEstimate =
    !forecastUnavailable && usage?.previousEstimate === true && used !== undefined;
  const lastActual = usage?.lastActualInput?.inputTokens;
  const lastActualDescription =
    lastActual !== undefined &&
    Number.isSafeInteger(lastActual) &&
    lastActual >= 0 &&
    !forecastUnavailable
      ? displayText('activity', 'lastActualInputTokens', [formatTokenQuantity(lastActual)])
      : undefined;
  const usableInputTokens = usage?.usableInputTokens;
  const budgetPercentage =
    !forecastUnavailable &&
    !previousEstimate &&
    used !== undefined &&
    usableInputTokens !== undefined &&
    Number.isSafeInteger(usableInputTokens) &&
    usableInputTokens > 0
      ? formatContextPercentage(used / usableInputTokens)
      : undefined;

  const usedLabel =
    used === undefined ? displayText('activity', 'unknown') : formatTokenQuantity(used);
  const capacityLabel =
    capacity === undefined ? displayText('activity', 'unknown') : formatTokenQuantity(capacity);

  return {
    capacity,
    meterValue,
    fillPercentage,
    percentage,
    previousEstimate,
    forecastUnavailable,
    lastActualDescription,
    budgetDescription:
      budgetPercentage === undefined
        ? undefined
        : displayText('activity', 'contextInputBudgetUsage', [budgetPercentage]),
    label:
      (forecastUnavailable
        ? displayText('activity', 'lastActualContext', [percentage ?? usedLabel])
        : previousEstimate
          ? displayText('activity', 'previousContextEstimate', [percentage ?? usedLabel])
          : percentage) ??
      (loading ? displayText('activity', 'loading') : displayText('activity', 'unknown')),
    details: displayText(
      'activity',
      forecastUnavailable
        ? 'lastActualTotalTokens'
        : previousEstimate
          ? 'previousEstimatedTotalTokens'
          : usage?.reportedBaseline
            ? 'reportedTotalTokens'
            : 'estimatedTotalTokens',
      [usedLabel, capacityLabel],
    ),
    exactTokens: `${used ?? displayText('activity', 'unknown')} / ${capacity ?? displayText('activity', 'unknown')} tokens`,
  };
}
