import type { NativeInstalledPlugin } from './plugin-bridge';

const nameKey = (plugin: NativeInstalledPlugin) => plugin.manifest.name.trim().toLowerCase();

/** Ordinarily the manifest name is enough. Forks can publish the same name. */
export function nativeMarketSourceLabels(plugins: readonly NativeInstalledPlugin[] = []) {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const plugin of plugins) {
    const name = nameKey(plugin);
    if (seen.has(name)) shared.add(name);
    seen.add(name);
  }
  const repository = (plugin: NativeInstalledPlugin) =>
    shared.has(nameKey(plugin))
      ? plugin.source.replace(/^https:\/\/github\.com\//i, '')
      : undefined;
  const label = (plugin: NativeInstalledPlugin) => {
    const source = repository(plugin);
    return source ? `${plugin.manifest.name} · ${source}` : plugin.manifest.name;
  };
  return { repository, label };
}
