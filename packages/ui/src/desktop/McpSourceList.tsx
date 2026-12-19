import type { ReactNode } from 'react';
import { useTranslation } from './i18n';

type Source = { name: string; connected: boolean; transport?: string };

function readPage(text: string): { items: Source[]; total: number } | undefined {
  if (text.length > 1024 * 1024) return;
  try {
    const page = JSON.parse(text);
    if (
      page?.source !== 'local_mcp_metadata' ||
      !Array.isArray(page.items) ||
      page.items.length !== page.returned_count ||
      !Number.isSafeInteger(page.total_matches) ||
      page.total_matches < page.items.length ||
      !page.items.every(
        (item: Source) =>
          typeof item?.name === 'string' &&
          item.name.trim() &&
          typeof item.connected === 'boolean' &&
          (item.transport == null || typeof item.transport === 'string'),
      )
    )
      return;
    return { items: page.items, total: page.total_matches };
  } catch {
    return;
  }
}

export function McpSourceList({ text, fallback }: { text: string; fallback: ReactNode }) {
  const ui = useTranslation('activity');
  const settings = useTranslation('settings');
  const page = readPage(text);
  if (!page) return fallback;
  if (!page.items.length) return <p className="tool-detail-status">{ui('toolSourceNotFound')}</p>;
  return (
    <>
      <ul className="tool-mcp-source-list" aria-label={ui('mcpSourcesListed')}>
        {page.items.map((item, index) => (
          <li key={index}>
            <bdi>{item.name}</bdi>
            <span>
              {' '}
              · {settings(item.connected ? 'connected' : 'disconnected')}
              {item.transport && ` · ${item.transport.toUpperCase()}`}
            </span>
          </li>
        ))}
      </ul>
      {page.total > page.items.length && (
        <p className="tool-detail-status">
          {ui('mcpSourcePage', [String(page.items.length), String(page.total)])}
        </p>
      )}
    </>
  );
}
