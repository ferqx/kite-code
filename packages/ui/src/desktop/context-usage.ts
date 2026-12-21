import type { ContextEstimate } from '@kite-ai/client';
import { currentLanguage, displayText } from './i18n';
import { formatTokenQuantity } from './token-quantity';

export type ContextUsage = Readonly<
  Partial<Pick<ContextEstimate, 'totalInputTokens' | 'contextWindowTokens' | 'breakdown'>> & {
    reportedBaseline?: true;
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
  const input = usage?.totalInputTokens;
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
  const usedLabel =
    used === undefined ? displayText('activity', 'unknown') : formatTokenQuantity(used);
  const capacityLabel =
    capacity === undefined ? displayText('activity', 'unknown') : formatTokenQuantity(capacity);

  return {
    capacity,
    meterValue,
    fillPercentage,
    percentage,
    label:
      percentage ??
      (loading ? displayText('activity', 'loading') : displayText('activity', 'unknown')),
    details: displayText(
      'activity',
      usage?.reportedBaseline ? 'reportedTotalTokens' : 'estimatedTotalTokens',
      [usedLabel, capacityLabel],
    ),
    exactTokens: `${used ?? displayText('activity', 'unknown')} / ${capacity ?? displayText('activity', 'unknown')} tokens`,
  };
}
