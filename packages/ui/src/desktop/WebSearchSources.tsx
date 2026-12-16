import { useContext } from 'react';
import { useConversationReadActive } from '../conversation-activity';
import { ScrollArea } from './components/ui/scroll-area';
import { WebLinkContext } from './MessageContent';
import { SiteMark } from './SiteMark';
import { type WebSearchDisplay, webSearchLabel, webSearchLinks } from './web-search-citations';

const statusText = {
  running: '正在搜索',
  completed: '搜索完成',
  failed: '搜索失败',
  incomplete: '搜索未完成',
  cancelled: '搜索已取消',
  unknown: '搜索结果未知',
};
function useSourceClick() {
  const open = useContext(WebLinkContext),
    active = useConversationReadActive();
  return (event: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    if (event.type === 'auxclick' && event.button !== 1) return;
    if (open || !active) event.preventDefault();
    if (active) open?.(url);
  };
}
/** Secondary sources in model output stay separate from the ordinary tool receipt. */
function SourceList({ links, label }: { links: ReturnType<typeof webSearchLinks>; label: string }) {
  const visit = useSourceClick();
  if (!links.length) return null;
  return (
    <details>
      <summary>
        {label}（{links.length}）
      </summary>
      <ul aria-label={label}>
        {links.map(({ url, title }) => (
          <li key={url}>
            <a
              href={url}
              rel="noopener noreferrer"
              target="_blank"
              onClick={(e) => visit(e, url)}
              onAuxClick={(e) => visit(e, url)}
            >
              {title}
            </a>{' '}
            <small>{new URL(url).hostname}</small>
          </li>
        ))}
      </ul>
    </details>
  );
}
function SearchReceipt({
  evidence,
  headingQuery,
}: {
  evidence: WebSearchDisplay;
  headingQuery?: string;
}) {
  const visit = useSourceClick();
  const links = webSearchLinks(evidence.sources);
  const query = webSearchLabel(evidence.query);
  const state =
    evidence.status === 'running' || evidence.status === 'completed'
      ? undefined
      : statusText[evidence.status];
  if (!state && !links.length) return null;
  return (
    <section className="web-search-sources web-search-receipt" aria-label="网页搜索来源">
      {query && query !== webSearchLabel(headingQuery) && (
        <p className="search-receipt-query">{query}</p>
      )}
      {state && (
        <span role="status" className="search-receipt-status">
          {state}
        </span>
      )}
      {links.length > 0 && (
        <ScrollArea
          nativeScrollbars
          chainScroll
          viewportClassName="search-receipt-viewport"
          viewportProps={{ role: 'region', 'aria-label': '检索来源', tabIndex: 0 }}
        >
          <ul className="search-receipt-list" aria-label={`检索来源（${links.length} 个来源）`}>
            {links.map(({ url, title, siteIconPixels }) => {
              const domain = new URL(url).hostname;
              return (
                <li key={url}>
                  <a
                    className="search-source-link"
                    href={url}
                    rel="noopener noreferrer"
                    target="_blank"
                    onClick={(e) => visit(e, url)}
                    onAuxClick={(e) => visit(e, url)}
                    title={`${title} · ${domain}`}
                    aria-label={title === domain ? title : `${title}，${domain}`}
                  >
                    <SiteMark pixels={siteIconPixels} className="search-source-mark" />
                    <span className="search-source-title">{title}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
    </section>
  );
}
export function WebSearchSources({
  evidence,
  toolReceipt = false,
  headingQuery,
}: {
  evidence: WebSearchDisplay;
  toolReceipt?: boolean;
  headingQuery?: string;
}) {
  if (toolReceipt) return <SearchReceipt evidence={evidence} headingQuery={headingQuery} />;
  const query = webSearchLabel(evidence.query);
  return (
    <section className="web-search-sources" aria-label="网页搜索">
      <small role="status">
        {statusText[evidence.status]}
        {evidence.provider
          ? ` · ${evidence.route === 'native' ? '原生搜索' : '搜索服务'}：${webSearchLabel(evidence.provider)}`
          : ''}
        {query ? `：${query}` : ''}
      </small>
      <SourceList
        links={webSearchLinks(evidence.citations)}
        label={evidence.route === 'provider' ? '搜索服务引用' : '正文引用'}
      />
      <SourceList links={webSearchLinks(evidence.sources)} label="检索来源" />
    </section>
  );
}
