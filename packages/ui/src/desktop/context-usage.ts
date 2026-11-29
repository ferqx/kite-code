import type { ContextEstimate } from '@kite-ai/client';
import { formatTokenQuantity } from './token-quantity';

export type ContextUsage = Readonly<
  Partial<Pick<ContextEstimate, 'totalInputTokens' | 'contextWindowTokens' | 'breakdown'>>
>;

const percentFormat = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 1,
  style: 'percent',
});

export function formatContextPercentage(fraction: number): string {
  return percentFormat.format(fraction);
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
      ? `约 ${formatContextPercentage(used / capacity)}`
      : undefined;
  const meterValue =
    used !== undefined && capacity !== undefined ? Math.min(used, capacity) : undefined;
  const fillPercentage =
    meterValue !== undefined && capacity !== undefined ? (meterValue / capacity) * 100 : undefined;
  const usedLabel = used === undefined ? '未知' : formatTokenQuantity(used);
  const capacityLabel = capacity === undefined ? '未知' : formatTokenQuantity(capacity);

  return {
    capacity,
    meterValue,
    fillPercentage,
    percentage,
    label: percentage ?? (loading ? '读取中' : '未知'),
    details: `估算 ${usedLabel} / 总量 ${capacityLabel} tokens`,
    exactTokens: `${used ?? '未知'} / ${capacity ?? '未知'} tokens`,
  };
}
