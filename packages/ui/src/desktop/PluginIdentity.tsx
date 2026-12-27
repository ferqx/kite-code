import { SlackIcon, WpsOfficeIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { pluginBrandIdentity } from '@kite-ai/plugins/brand';

export function PluginIdentity({
  id,
  name,
  moving,
}: {
  id: string;
  name: string;
  moving?: boolean;
}) {
  const app = id.startsWith('kite-apps:') ? id.slice('kite-apps:'.length) : undefined;
  const brand = pluginBrandIdentity(id);
  const inline = brand === 'slack' ? SlackIcon : brand === 'wps-office' ? WpsOfficeIcon : undefined;
  const words = name
    .trim()
    .split(/[\s_./-]+/u)
    .filter(Boolean);
  const initials = (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((word) => Array.from(word)[0])
          .join('')
      : Array.from(words[0] ?? '?')
          .slice(0, 2)
          .join('')
  ).toUpperCase();
  const tone = Array.from(id).reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) >>> 0, 0) % 6;
  return (
    <span
      className="kite-plugin-identity"
      data-tone={tone}
      data-app={app}
      data-brand={brand}
      data-moving={moving || undefined}
      aria-hidden="true"
    >
      {inline ? (
        <HugeiconsIcon icon={inline} size={23} />
      ) : brand ? (
        <span className="kite-plugin-brand-icon" />
      ) : (
        initials
      )}
    </span>
  );
}
