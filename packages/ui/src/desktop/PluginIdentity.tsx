import { GithubIcon, NotionIcon, SendIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

const marks = new Map([
  ['github', GithubIcon],
  ['notion', NotionIcon],
  ['feishu', SendIcon],
]);

export function PluginIdentity({ id, name }: { id: string; name: string }) {
  const app = id.startsWith('kite-apps:') ? id.slice('kite-apps:'.length) : undefined;
  const mark = app ? marks.get(app) : undefined;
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
    <span className="kite-plugin-identity" data-tone={tone} data-app={app} aria-hidden="true">
      {app === 'linear' ? (
        <span className="kite-linear-mark" />
      ) : mark ? (
        <HugeiconsIcon icon={mark} size={23} />
      ) : (
        initials
      )}
    </span>
  );
}
