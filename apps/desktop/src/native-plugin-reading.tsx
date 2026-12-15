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
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { StoreIcon } from './native-plugin-storefront';
import type { NativePluginRequest, NativePluginTool } from './plugin-bridge';

function PromptSample({ text, icon }: PluginApp['examples'][number]) {
  const { copyState, copyMessage } = useTextCopy(text);
  return (
    <button
      type="button"
      className="plugin-sample"
      data-slot="plugin-sample"
      onClick={() => void copyMessage()}
      title={copyState === 'copied' ? '已复制' : '复制示例'}
      aria-label={`复制示例 ${text}`}
    >
      <StoreIcon name={icon} size={17} />
      <span className="plugin-sample-text" dir="auto">
        {text}
      </span>
      <span className="plugin-sample-action">
        <StoreIcon name={copyState === 'copied' ? 'Check' : 'Copy'} size={15} />
        {copyState !== 'idle' && (
          <span role={copyState === 'copied' ? 'status' : 'alert'}>
            {copyState === 'copied' ? '已复制' : '复制失败，请重试'}
          </span>
        )}
      </span>
    </button>
  );
}

export function PluginExamples({ app }: { app: PluginApp }) {
  return (
    <section className="plugin-examples plugin-cover" aria-label="用法示例">
      <div className="plugin-prompts">
        {app.examples.map((example) => (
          <PromptSample key={example.text} {...example} />
        ))}
      </div>
    </section>
  );
}

const accessLabels = { read: '只读', write: '可写', unknown: '未标注' } as const;
export function PluginToolPreview({
  tools,
  loading,
}: {
  tools: readonly NativePluginTool[];
  loading: boolean;
}) {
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
            {tool.description || '服务未提供说明。'}
          </dd>
          <dd>{accessLabels[tool.access]}</dd>
        </div>
      ))}
    </dl>
  );
}
const filters = { all: '全部', ...accessLabels };
type ToolFilter = keyof typeof filters;
const filterKeys = Object.keys(filters) as ToolFilter[];

function ToolDescription({ tool }: { tool: NativePluginTool }) {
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
      <div dir="auto">{tool.description || '服务未提供说明。'}</div>
      <Button type="button" variant="ghost" size="sm" onClick={() => void copyMessage()}>
        <StoreIcon name={copyState === 'copied' ? 'Check' : 'Copy'} size={14} />
        <span aria-live="polite">
          {copyState === 'copied'
            ? '已复制'
            : copyState === 'failed'
              ? '复制失败，请重试'
              : '复制工具名'}
        </span>
      </Button>
    </div>
  );
}

function ToolRow({ tool }: { tool: NativePluginTool }) {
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
            {tool.description || '服务未提供说明。'}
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
            aria-label="搜索工具"
            placeholder={paged ? '搜索已加载的工具' : '搜索工具名称和说明'}
            value={query}
            onChange={(e) => select(access, e.currentTarget.value)}
          />
        </div>
        <fieldset aria-label="按读写权限筛选" className="plugin-tool-filters">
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
            <span role="status">{paged ? '已加载的工具中没有匹配项。' : '没有匹配的工具。'}</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => select('all', '')}>
              重置筛选
            </Button>
          </div>
        )}
      </ScrollArea>
      {failed && <p role="alert">读取中断，请重新获取工具清单。</p>}
      {onMore && (
        <div className="plugin-tool-more">
          <span>
            {tools.length} / {total}
          </span>
          <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={onMore}>
            <ButtonSpinner active={loading} />
            {failed ? '重新获取' : '加载更多工具'}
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
              ? '未能核实技能正文，请刷新服务的技能列表后重试。'
              : request.method === 'settings.plugins.skill.preview'
                ? '无法读取技能预览，请重新检查插件。'
                : '未能核实此版本的技能正文，请检查插件是否已变化。',
          });
      });
    return () => {
      current = false;
    };
  }, [request, read, bridge, remote, onBody]);
  return (
    <section aria-label="技能正文" className="plugin-reading-scroll plugin-skill-body">
      {!read ? (
        <>
          <p>{dynamic ? '动态正文，服务未提供固定摘要。' : ''}仅预览，不会安装或执行。</p>
          <Button type="button" className="primary" onClick={() => setRead(1)}>
            读取技能正文
          </Button>
        </>
      ) : !document ? (
        <Spinner aria-label="读取技能正文" />
      ) : 'error' in document ? (
        <>
          <p role="alert">{document.error}</p>
          <Button type="button" onClick={() => setRead((n) => n + 1)}>
            重试
          </Button>
        </>
      ) : (
        <>
          {!document.verified && (
            <p className="plugin-catalogue-note">动态正文，服务未提供固定摘要。</p>
          )}
          {document.body.trim() ? (
            <MessageContent text={document.body} />
          ) : (
            <p>此技能没有附加正文。</p>
          )}
        </>
      )}
    </section>
  );
}
