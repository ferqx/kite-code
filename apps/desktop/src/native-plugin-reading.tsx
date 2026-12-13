import {
  Button,
  ButtonSpinner,
  Input,
  MessageContent,
  Spinner,
  useTextCopy,
} from '@kite-ai/ui/desktop';
import { useEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { StoreIcon } from './native-plugin-storefront';
import type { PluginApp } from './plugin-apps';
import type { NativePluginRequest, NativePluginTool } from './plugin-bridge';

function PromptSample({ text, icon, title }: PluginApp['examples'][number]) {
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
      <span className="plugin-sample-title">
        <StoreIcon name={icon} size={17} />
        <span>{title}</span>
      </span>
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
    <section className="plugin-examples" aria-label="用法示例">
      <h3>用法示例</h3>
      <div className="plugin-prompts">
        {app.examples.map((example) => (
          <PromptSample key={example.title} {...example} />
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
const groups = Object.entries(accessLabels);
export function PluginToolReader({
  tools,
  total,
  sample,
  onMore,
  loading,
  failed,
}: {
  tools: readonly NativePluginTool[];
  total: number;
  sample: boolean;
  onMore?(): void;
  loading: boolean;
  failed: boolean;
}) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const filter = query.trim().toLowerCase();
  const matches = filter
    ? tools.filter((tool) =>
        [tool.name, tool.description].some((value) => value?.toLowerCase().includes(filter)),
      )
    : tools;
  const paged = tools.length < total;
  return (
    <div className="plugin-tool-reader">
      {sample && <p className="plugin-catalogue-note">授权后显示实际可用的工具。</p>}
      {(total > 6 || !!query) && (
        <div className="plugin-settings-search">
          <StoreIcon name="Search" size={15} />
          <Input
            type="search"
            aria-label="搜索工具"
            placeholder={paged ? '搜索已加载的工具' : '搜索工具名称和说明'}
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              if (list.current) list.current.scrollTop = 0;
            }}
          />
        </div>
      )}
      <div ref={list} className="plugin-reading-scroll plugin-tool-list">
        {groups.map(([access, label]) => {
          const items = matches.filter((item) => item.access === access);
          if (!items.length) return null;
          return (
            <details key={filter ? `${access}-results` : access} open>
              <summary>
                {label}
                <span>{items.length}</span>
                <StoreIcon name="ChevronDown" size={15} />
              </summary>
              <dl>
                {items.map((tool) => (
                  <div key={tool.name}>
                    <dt dir="auto">{tool.name}</dt>
                    <dd dir="auto">{tool.description || '服务未提供说明。'}</dd>
                  </div>
                ))}
              </dl>
            </details>
          );
        })}
        {!matches.length && (
          <p className="plugin-catalogue-note">
            {paged ? '已加载的工具中没有匹配项。' : '没有匹配的工具。'}
          </p>
        )}
      </div>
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
  { method: 'settings.plugins.skill.document' | 'settings.plugins.mcp.skill' }
>;
type SkillBodyProps = {
  bridge: NativeSettingsRequestPort;
  request: SkillReadRequest;
  dynamic?: boolean;
};
export function PluginSkillBody(props: SkillBodyProps) {
  // A changed source, revision or MCP snapshot requires a fresh explicit read.
  return <SkillBody key={JSON.stringify(props.request)} {...props} />;
}
function SkillBody({ bridge, request: initialRequest, dynamic }: SkillBodyProps) {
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
          result.kind === 'settings.plugins.skill.document' &&
          'body' in result &&
          request.method === 'settings.plugins.skill.document' &&
          result.revision === request.revision &&
          result.pluginId === request.pluginId &&
          result.name === request.name
        ) {
          setDocument({ body: result.body, verified: true });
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
          return;
        }
        throw Error('plugin_skill_unavailable');
      })
      .catch(() => {
        if (current)
          setDocument({
            error: remote
              ? '未能核实技能正文，请刷新服务的技能列表后重试。'
              : '未能核实此版本的技能正文，请检查插件是否已变化。',
          });
      });
    return () => {
      current = false;
    };
  }, [request, read, bridge, remote]);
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
