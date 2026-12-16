import { currentLanguage } from './i18n';

const capacityNumberFormat = () =>
  new Intl.NumberFormat(currentLanguage(), { maximumFractionDigits: 1 });

export function formatTokenQuantity(tokens: number): string {
  if (tokens >= 1024 * 1024) return `${capacityNumberFormat().format(tokens / (1024 * 1024))}M`;
  if (tokens >= 1024) return `${capacityNumberFormat().format(tokens / 1024)}K`;
  return capacityNumberFormat().format(tokens);
}
