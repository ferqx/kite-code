import { useEffect, useState } from 'react';
import type { NativeUserMcpFacts } from './mcp-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { nativeMarketCatalog } from './native-market-catalog';
import { nativeMcpMarketPicks } from './native-mcp-market-picks';
import {
  curatedPluginEntries,
  type DescriptionLanguage,
  NativePluginStorefront,
  type PluginStoreDestination,
  type StorefrontEntry,
} from './native-plugin-storefront';
import type { NativeSettingsState } from './native-settings-bridge';

type PluginPageState = Pick<NativeSettingsState, 'generation' | 'storeId'>;

export function NativePluginsPage({
  bridge,
  state,
  settingsOpen,
  onOpenSettings,
  onTryExample,
  language,
}: {
  bridge: NativeSettingsRequestPort;
  state: PluginPageState;
  settingsOpen: boolean;
  onOpenSettings(destination: PluginStoreDestination, origin: HTMLElement): void;
  onTryExample?(text: string): void;
  language?: DescriptionLanguage;
}) {
  const { generation, storeId } = state;
  const [facts, setFacts] = useState<NativeUserMcpFacts>();
  useEffect(() => {
    if (!storeId || settingsOpen) return;
    let live = true;
    void bridge
      .request({ method: 'settings.userMcp.read', generation })
      .then((result) => {
        if (!live) return;
        setFacts(
          result &&
            'kind' in result &&
            result.kind === 'settings.userMcp' &&
            'storeId' in result &&
            'sources' in result &&
            result.storeId === storeId
            ? result
            : undefined,
        );
      })
      .catch(() => {
        if (live) setFacts(undefined);
      });
    return () => {
      live = false;
    };
  }, [bridge, generation, settingsOpen, storeId]);
  const matchesAt = (url?: string) =>
    facts?.sources.filter(
      (row) =>
        !!url &&
        row.configured &&
        row.transport === 'http' &&
        (row.address === url || row.address === url.replace(/\/$/, '')),
    );
  const catalogue = nativeMarketCatalog.map((entry): StorefrontEntry => {
    const endpoint = entry.action?.kind === 'http' ? entry.action.url : undefined;
    const key =
      entry.id === 'cline:mcp:context7'
        ? 'Context7'
        : entry.id === 'cline:mcp:microsoft-learn'
          ? 'Microsoft-Learn'
          : undefined;
    const pinned = nativeMcpMarketPicks.find(({ id }) => id === key);
    const matches = matchesAt(endpoint ?? pinned?.url);
    return {
      ...entry,
      description: pinned?.description ?? entry.description,
      example: pinned?.example,
      preset: pinned?.id,
      featured: !!pinned || (entry.featured && !!entry.action),
      catalogInstall: entry.action?.kind,
      sourceId: matches?.length === 1 ? matches[0]?.id : undefined,
      sourceAmbiguous: (matches?.length ?? 0) > 1,
    };
  });
  const used = new Set(catalogue.flatMap((entry) => (entry.preset ? [entry.preset] : [])));
  const entries = [
    ...curatedPluginEntries.filter((entry) => !entry.preset || !used.has(entry.preset)),
    ...catalogue.filter((entry) => entry.preset),
    ...catalogue.filter((entry) => !entry.preset),
  ];
  return (
    <NativePluginStorefront
      entries={entries}
      descriptionLanguage={language}
      available={!!storeId}
      onOpenSettings={onOpenSettings}
      onTryExample={onTryExample}
    />
  );
}
