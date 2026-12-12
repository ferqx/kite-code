import {
  Calendar03Icon,
  DropboxIcon,
  FigmaIcon,
  GithubIcon,
  GoogleDocIcon,
  GoogleDriveIcon,
  GoogleSheetIcon,
  Mail01Icon,
  NotionIcon,
  SlackIcon,
  SpotifyIcon,
  StripeIcon,
  ZoomIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

const marks = new Map([
  ['gmail', Mail01Icon],
  ['google-calendar', Calendar03Icon],
  ['google-drive', GoogleDriveIcon],
  ['google-docs', GoogleDocIcon],
  ['google-sheets', GoogleSheetIcon],
  ['github', GithubIcon],
  ['slack', SlackIcon],
  ['zoom', ZoomIcon],
  ['figma', FigmaIcon],
  ['notion', NotionIcon],
  ['dropbox', DropboxIcon],
  ['spotify', SpotifyIcon],
  ['stripe', StripeIcon],
]);

export function PluginIdentity({ id, name }: { id: string; name: string }) {
  const mark = id.startsWith('codex:') ? marks.get(id.slice(6)) : undefined;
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
    <span className="kite-plugin-identity" data-tone={tone} aria-hidden="true">
      {mark ? <HugeiconsIcon icon={mark} size={23} /> : initials}
    </span>
  );
}
