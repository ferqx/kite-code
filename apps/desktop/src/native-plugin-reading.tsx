import type { PluginApp } from '@kite-ai/plugins';
import {
  Button,
  ButtonSpinner,
  Input,
  MessageContent,
  ScrollArea,
  Spinner,
  useTextCopy,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { catalogueText } from './native-plugin-display';
import { StoreIcon } from './native-plugin-storefront';
import type { NativePluginRequest, NativePluginTool } from './plugin-bridge';

function PromptSample({ text, icon }: PluginApp['examples'][number]) {
  const settingsCopy = useTranslation('settings');

  const { copyState, copyMessage } = useTextCopy(text, undefined, false, 'inline');
  return (
    <button
      type="button"
      className="plugin-sample"
      data-slot="plugin-sample"
      onClick={() => void copyMessage()}
      title={copyState === 'copied' ? settingsCopy('copied') : settingsCopy('copyExample')}
      aria-label={settingsCopy('copyExample0', { 0: String(text) })}
    >
      <StoreIcon name={icon} size={17} />
      <span className="plugin-sample-text" dir="auto">
        {text}
      </span>
      <span className="plugin-sample-action">
        <StoreIcon name={copyState === 'copied' ? 'Check' : 'Copy'} size={15} />
        {copyState !== 'idle' && (
          <span role={copyState === 'copied' ? 'status' : 'alert'}>
            {copyState === 'copied' ? settingsCopy('copied') : settingsCopy('copyFailedRetry')}
          </span>
        )}
      </span>
    </button>
  );
}

export function PluginExamples({ app }: { app: PluginApp }) {
  const settingsCopy = useTranslation('settings');

  return (
    <section className="plugin-examples plugin-cover" aria-label={settingsCopy('usageExamples')}>
      <div className="plugin-prompts">
        {app.examples.map((example) => (
          <PromptSample key={example.text} {...example} text={catalogueText(example.text)} />
        ))}
      </div>
    </section>
  );
}

const accessLabels = {
  get read() {
    return displayText('settings', 'readOnly');
  },
  get write() {
    return displayText('settings', 'writable');
  },
  get unknown() {
    return displayText('settings', 'unspecified');
  },
} as const;
export function PluginToolPreview({
  tools,
  loading,
}: {
  tools: readonly NativePluginTool[];
  loading: boolean;
}) {
  const settingsCopy = useTranslation('settings');

  if (loading)
    return (
      <div className="plugin-tool-preview" aria-hidden="true">
        {[0, 1, 2].map((index) => (
          <div key={index}>
            <span />
            <span />
            <span />
          </div>
        ))}
      </div>
    );
  return (
    <dl className="plugin-tool-preview">
      {tools.slice(0, 3).map((tool) => (
        <div key={tool.name}>
          <dt dir="auto" title={tool.name}>
            {tool.name}
          </dt>
          <dd dir="auto" title={tool.description}>
            {tool.description || settingsCopy('noDescriptionProvided')}
          </dd>
          <dd>{accessLabels[tool.access]}</dd>
        </div>
      ))}
    </dl>
  );
}
const filters = {
  get all() {
    return displayText('settings', 'all');
  },
  ...accessLabels,
};
type ToolFilter = keyof typeof filters;
const filterKeys = Object.keys(filters) as ToolFilter[];

function ToolDescription({ tool }: { tool: NativePluginTool }) {
  const settingsCopy = useTranslation('settings');

  const { copyState, copyMessage } = useTextCopy(tool.name);
  const description = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = description.current?.parentElement;
    const viewport = row?.closest<HTMLElement>('.plugin-tool-viewport');
    if (!row || !viewport) return;
    const bounds = row.getBoundingClientRect();
    const frame = viewport.getBoundingClientRect();
    // Reveal the description without moving the surrounding plugin page.
    if (bounds.bottom > frame.bottom)
      viewport.scrollTop += Math.min(bounds.bottom - frame.bottom, bounds.top - frame.top);
  }, []);
  return (
    <div ref={description} className="plugin-tool-description">
      <div dir="auto">{tool.description || settingsCopy('noDescriptionProvided')}</div>
      <Button type="button" variant="ghost" size="sm" onClick={() => void copyMessage()}>
        <StoreIcon name={copyState === 'copied' ? 'Check' : 'Copy'} size={14} />
        <span aria-live="polite">
          {copyState === 'copied'
            ? settingsCopy('copied')
            : copyState === 'failed'
              ? settingsCopy('copyFailedRetry')
              : settingsCopy('copyToolName')}
        </span>
      </Button>
    </div>
  );
}

function ToolRow({ tool }: { tool: NativePluginTool }) {
  const settingsCopy = useTranslation('settings');

  const [open, setOpen] = useState(false);
  return (
    <li>
      <Button
        type="button"
        variant="ghost"
        className="plugin-tool-toggle"
        aria-expanded={open}
        aria-label={`${tool.name}，${accessLabels[tool.access]}`}
        onClick={() => setOpen(!open)}
      >
        <span className="plugin-tool-name" dir="auto">
          {tool.name}
        </span>
        {!open && (
          <span className="plugin-tool-summary" dir="auto">
            {tool.description || settingsCopy('noDescriptionProvided')}
          </span>
        )}
        <span className="plugin-tool-access">{accessLabels[tool.access]}</span>
        <StoreIcon name="ChevronDown" size={14} />
      </Button>
      {open && <ToolDescription tool={tool} />}
    </li>
  );
}

export function PluginToolReader({
  tools,
  total,
  onMore,
  loading,
  failed,
}: {
  tools: readonly NativePluginTool[];
  total: number;
  onMore?(): void;
  loading: boolean;
  failed: boolean;
}) {
  const settingsCopy = useTranslation('settings');

  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const [access, setAccess] = useState<ToolFilter>('all');
  const [readingHeight, setReadingHeight] = useState<number>();
  function select(value: ToolFilter, text = query) {
    const filtering = value !== 'all' || !!text.trim();
    setReadingHeight(filtering ? (readingHeight ?? list.current?.clientHeight) : undefined);
    setAccess(value);
    setQuery(text);
    if (list.current) list.current.scrollTop = 0;
  }
  const filter = query.trim().toLowerCase();
  const matches = filter
    ? tools.filter((tool) =>
        [tool.name, tool.description].some((value) => value?.toLowerCase().includes(filter)),
      )
    : tools;
  const counts = { all: matches.length, read: 0, write: 0, unknown: 0 };
  for (const tool of matches) counts[tool.access]++;
  const visible = access === 'all' ? matches : matches.filter((tool) => tool.access === access);
  const paged = tools.length < total;
  return (
    <div className="plugin-tool-reader">
      <div className="plugin-tool-toolbar">
        <div className="plugin-settings-search">
          <StoreIcon name="Search" size={15} />
          <Input
            type="search"
            aria-label={settingsCopy('searchTools')}
            placeholder={
              paged
                ? settingsCopy('searchLoadedTools')
                : settingsCopy('searchToolNamesAndDescriptions')
            }
            value={query}
            onChange={(e) => select(access, e.currentTarget.value)}
          />
        </div>
        <fieldset aria-label={settingsCopy('filterByAccess')} className="plugin-tool-filters">
          {filterKeys.map((key) =>
            key === 'all' || tools.some((tool) => tool.access === key) ? (
              <Button
                key={key}
                type="button"
                size="sm"
                variant="ghost"
                aria-pressed={access === key}
                onClick={() => select(key)}
              >
                {filters[key]} <span>{counts[key]}</span>
              </Button>
            ) : null,
          )}
        </fieldset>
      </div>
      <ScrollArea
        viewportRef={list}
        className="plugin-tool-list"
        viewportClassName="plugin-tool-viewport"
        viewportProps={{
          style: { minHeight: readingHeight ? `min(${readingHeight}px, 46dvh, 27rem)` : undefined },
        }}
      >
        {visible.length ? (
          <ul key={JSON.stringify([filter, access])}>
            {visible.map((tool) => (
              <ToolRow key={tool.name} tool={tool} />
            ))}
          </ul>
        ) : (
          <div className="plugin-tool-empty">
            <span role="status">
              {paged ? settingsCopy('noMatchingLoadedTools') : settingsCopy('noMatchingTools')}
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={() => select('all', '')}>
              {settingsCopy('resetFilters')}
            </Button>
          </div>
        )}
      </ScrollArea>
      {failed && <p role="alert">{settingsCopy('loadingInterruptedReloadTools')}</p>}
      {onMore && (
        <div className="plugin-tool-more">
          <span>
            {tools.length} / {total}
          </span>
          <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={onMore}>
            <ButtonSpinner active={loading} />
            {failed ? settingsCopy('reload') : settingsCopy('loadMoreTools')}
          </Button>
        </div>
      )}
    </div>
  );
}

export type SkillReadRequest = Extract<
  NativePluginRequest,
  {
    method:
      | 'settings.plugins.skill.preview'
      | 'settings.plugins.skill.document'
      | 'settings.plugins.mcp.skill';
  }
>;
type SkillBodyProps = {
  bridge: NativeSettingsRequestPort;
  request: SkillReadRequest;
  dynamic?: boolean;
  onBody?(body: string): void;
};
export function PluginSkillBody(props: SkillBodyProps) {
  // A changed source, revision or MCP snapshot requires a fresh explicit read.
  return <SkillBody key={JSON.stringify(props.request)} {...props} />;
}
function SkillBody({ bridge, request: initialRequest, dynamic, onBody }: SkillBodyProps) {
  const settingsCopy = useTranslation('settings');

  const [request] = useState(initialRequest);
  const remote = request.method === 'settings.plugins.mcp.skill';
  const [read, setRead] = useState(remote ? 0 : 1);
  const [document, setDocument] = useState<
    { body: string; verified: boolean } | { error: string }
  >();
  useEffect(() => {
    if (!read) return;
    let current = true;
    setDocument(undefined);
    void bridge
      .request(request)
      .then((result) => {
        if (!current) return;
        if (
          result &&
          'kind' in result &&
          'body' in result &&
          ((result.kind === 'settings.plugins.skill.document' &&
            request.method === 'settings.plugins.skill.document' &&
            result.pluginId === request.pluginId) ||
            (result.kind === 'settings.plugins.skill.preview' &&
              request.method === 'settings.plugins.skill.preview' &&
              result.inspectionId === request.inspectionId)) &&
          result.revision === request.revision &&
          result.name === request.name
        ) {
          setDocument({ body: result.body, verified: true });
          onBody?.(result.body);
          return;
        }
        if (
          result &&
          'kind' in result &&
          result.kind === 'settings.plugins.mcp.skill' &&
          'verified' in result &&
          request.method === 'settings.plugins.mcp.skill' &&
          result.revision === request.revision &&
          result.serverId === request.serverId &&
          result.snapshot === request.snapshot &&
          result.skillId === request.skillId
        ) {
          setDocument({ body: result.body, verified: result.verified });
          onBody?.(result.body);
          return;
        }
        throw Error('plugin_skill_unavailable');
      })
      .catch(() => {
        if (current)
          setDocument({
            error: remote
              ? displayText('settings', 'cannotVerifySkillContentRefreshSkills')
              : request.method === 'settings.plugins.skill.preview'
                ? displayText('settings', 'cannotPreviewSkillRecheckPlugin')
                : displayText('settings', 'cannotVerifySkillVersionCheckFor'),
          });
      });
    return () => {
      current = false;
    };
  }, [request, read, bridge, remote, onBody]);
  return (
    <section
      aria-label={settingsCopy('skillContent')}
      className="plugin-reading-scroll plugin-skill-body"
    >
      {!read ? (
        <>
          <p>
            {dynamic ? settingsCopy('dynamicContentWithoutAFixedSummary') : ''}
            {settingsCopy('previewOnlyNoInstallationOrExecution')}
          </p>
          <Button type="button" className="primary" onClick={() => setRead(1)}>
            {settingsCopy('loadSkillContent')}
          </Button>
        </>
      ) : !document ? (
        <Spinner aria-label={settingsCopy('loadSkillContent')} />
      ) : 'error' in document ? (
        <>
          <p role="alert">{document.error}</p>
          <Button type="button" onClick={() => setRead((n) => n + 1)}>
            {settingsCopy('retry')}
          </Button>
        </>
      ) : (
        <>
          {!document.verified && (
            <p className="plugin-catalogue-note">
              {settingsCopy('dynamicContentWithoutAFixedSummary')}
            </p>
          )}
          {document.body.trim() ? (
            <MessageContent text={document.body} />
          ) : (
            <p>{settingsCopy('noAdditionalSkillContent')}</p>
          )}
        </>
      )}
    </section>
  );
}
