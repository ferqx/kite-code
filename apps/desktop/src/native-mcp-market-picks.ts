import type { MarketCatalogEntry } from './native-cline-catalog';

type NativeMcpMarketPick = Readonly<{
  id: string;
  name: string;
  work: MarketCatalogEntry['work'];
  title: string;
  description: string;
  example: string;
  trialPrompt?: string;
  publisher: string;
  url: string;
  documentation: string;
}>;

export const nativeMcpMarketPicks: readonly NativeMcpMarketPick[] = [];

export type NativeMcpMarketPreset = Readonly<{ name: string; url: string }>;

export type NativeMcpMarketId = NativeMcpMarketPick['id'];
export function nativeMcpMarketPreset(id: string): NativeMcpMarketPreset | undefined {
  const pick = nativeMcpMarketPicks.find((item) => item.id === id);
  return pick && { name: pick.id, url: pick.url };
}
