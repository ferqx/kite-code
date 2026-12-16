import { useContext } from 'react';
import { useConversationReadActive } from '../conversation-activity';
import { ScrollArea } from './components/ui/scroll-area';
import { displayText, useTranslation } from './i18n';
import { WebLinkContext } from './MessageContent';
import { SiteMark } from './SiteMark';
import { type WebSearchDisplay, webSearchLabel, webSearchLinks } from './web-search-citations';

const statusText = {
  get running() {
    return displayText('activity', 'searching');
  },
  get completed() {
    return displayText('activity', 'searchComplete');
  },
  get failed() {
    return displayText('activity', 'searchFailed');
  },
  get incomplete() {
    return displayText('activity', 'searchIncomplete');
  },
  get cancelled() {
    return displayText('activity', 'searchCancelled');
  },
  get unknown() {
    return displayText('activity', 'searchResultUnknown');
  },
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
  const uiText = useTranslation('activity');

  const visit = useSourceClick();
  const links = webSearchLinks(evidence.sources);
  const query = webSearchLabel(evidence.query);
  const state =
    evidence.status === 'running' || evidence.status === 'completed'
      ? undefined
      : statusText[evidence.status];
  if (!state && !links.length) return null;
  return (
    <section className="web-search-sources web-search-receipt" aria-label={uiText('webSources')}>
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
          viewportProps={{ role: 'region', 'aria-label': uiText('sources'), tabIndex: 0 }}
        >
          <ul
            className="search-receipt-list"
            aria-label={uiText('webSearchSourcesSources', [links.length])}
          >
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
  const uiText = useTranslation('activity');

  if (toolReceipt) return <SearchReceipt evidence={evidence} headingQuery={headingQuery} />;
  const query = webSearchLabel(evidence.query);
  return (
    <section className="web-search-sources" aria-label={uiText('webSearch')}>
      <small role="status">
        {statusText[evidence.status]}
        {evidence.provider
          ? ` · ${evidence.route === 'native' ? uiText('nativeSearch') : uiText('searchService')}：${webSearchLabel(evidence.provider)}`
          : ''}
        {query ? `：${query}` : ''}
      </small>
      <SourceList
        links={webSearchLinks(evidence.citations)}
        label={evidence.route === 'provider' ? uiText('searchCitations') : uiText('textCitations')}
      />
      <SourceList links={webSearchLinks(evidence.sources)} label={uiText('sources')} />
    </section>
  );
}
