import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  MessageContent,
  PluginIdentity,
  Spinner,
  useTextCopy,
} from '@kite-ai/ui/desktop';
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { StoreIcon } from './native-plugin-storefront';
import type { PluginApp } from './plugin-apps';
import type { NativePluginRequest, NativePluginTool } from './plugin-bridge';

function PromptSample({ app, text }: { app: PluginApp; text: string }) {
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
      <PluginIdentity name={app.name} id={app.entryId} />
      <span>
        <strong>{app.name}</strong> {text}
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
    <section className="plugin-examples" aria-label="试试这样问" data-brand={app.entryId}>
      {[app.example, ...app.examples].map((text) => (
        <PromptSample key={text} app={app} text={text} />
      ))}
    </section>
  );
}

function ReadingDialog({
  name,
  subtitle,
  mark,
  trigger,
  onClose,
  children,
}: {
  name: string;
  subtitle: string;
  mark: ReactNode;
  trigger: HTMLElement;
  onClose(): void;
  children: ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const dismiss = useEffectEvent(onClose);
  useLayoutEffect(() => {
    // Radix installs the top layer's document listener in a passive effect.
    // Escape on the opening frame otherwise closes the settings editor too.
    const owner = trigger.ownerDocument.defaultView;
    function closeOnEscape(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        close.current?.closest('[aria-hidden="true"]')
      )
        return;
      event.stopPropagation();
      if (event.isComposing) return;
      event.preventDefault();
      dismiss();
    }
    owner?.addEventListener('keydown', closeOnEscape, true);
    return () => owner?.removeEventListener('keydown', closeOnEscape, true);
  }, [trigger]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="kite-client plugin-reading-dialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          close.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (trigger.isConnected) trigger.focus({ preventScroll: true });
        }}
      >
        <header>
          {mark}
          <div>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>{subtitle}</DialogDescription>
          </div>
          <Button
            ref={close}
            variant="ghost"
            type="button"
            size="icon-sm"
            onClick={onClose}
            aria-label="关闭详情"
          >
            <StoreIcon name="X" size={17} />
          </Button>
        </header>
        {children}
      </DialogContent>
    </Dialog>
  );
}

const groups = [
  ['read', '只读'],
  ['write', '可写'],
  ['unknown', '未标注'],
] as const;
export function PluginToolReader({
  name,
  icon,
  tools,
  total,
  sample,
  trigger,
  onClose,
  onMore,
  loading,
  failed,
}: {
  name: string;
  icon: string;
  tools: readonly NativePluginTool[];
  total: number;
  sample: boolean;
  trigger: HTMLElement;
  onClose(): void;
  onMore?(): void;
  loading: boolean;
  failed: boolean;
}) {
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  const matches = tools.filter((tool) =>
    [tool.name, tool.description].some((value) => value?.toLowerCase().includes(filter)),
  );
  const paged = tools.length < total;
  const summary = sample
    ? '常用工具示例，实际可用工具以连接后的清单为准。'
    : paged
      ? `共 ${total} 个工具，已显示 ${tools.length} 个`
      : `共 ${total} 个工具，按服务声明的读写类型分组`;
  return (
    <ReadingDialog
      name={`${name} · MCP 工具`}
      subtitle={summary}
      mark={<PluginIdentity id={icon} name={name} />}
      trigger={trigger}
      onClose={onClose}
    >
      {(total > 6 || !!query) && (
        <Input
          type="search"
          aria-label="搜索工具"
          placeholder={paged ? '搜索已加载的工具' : '搜索工具名称和说明'}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div className="plugin-reading-scroll plugin-tool-list">
        {groups.map(([access, label]) => {
          const items = matches.filter((item) => item.access === access);
          if (!items.length) return null;
          return (
            <details key={access} open>
              <summary>
                {label} <span>{items.length}</span>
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
        {failed && <p role="alert">读取中断，请重新获取工具清单。</p>}
        {onMore && (
          <Button type="button" disabled={loading} onClick={onMore}>
            {loading ? '正在读取…' : failed ? '重新获取' : '加载更多工具'}
          </Button>
        )}
      </div>
    </ReadingDialog>
  );
}

export type SkillReadRequest = Extract<
  NativePluginRequest,
  { method: 'settings.plugins.skill.document' | 'settings.plugins.mcp.skill' }
>;
export type SkillPreview = {
  name: string;
  description: string;
  origin: string;
  trigger: HTMLElement;
  dynamic?: boolean;
  request?: SkillReadRequest;
};
export function PluginSkillReader({
  bridge,
  skill,
  onClose,
}: {
  bridge: NativeSettingsRequestPort;
  skill: SkillPreview;
  onClose(): void;
}) {
  const { request } = skill;
  const remote = request?.method === 'settings.plugins.mcp.skill';
  const [read, setRead] = useState(remote ? 0 : 1);
  const [document, setDocument] = useState<
    { body: string; verified: boolean } | { error: string }
  >();
  useEffect(() => {
    if (!request || !read) return;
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
    <ReadingDialog
      name={skill.name}
      subtitle={skill.origin}
      mark={
        <span className="plugin-skill-mark">
          <StoreIcon name="BookOpen" size={21} />
        </span>
      }
      trigger={skill.trigger}
      onClose={onClose}
    >
      <p className="plugin-skill-description" dir="auto">
        {skill.description || '未提供技能说明。'}
      </p>
      {request && (
        <section aria-label="技能正文" className="plugin-reading-scroll plugin-skill-body">
          {!read ? (
            <>
              <p>
                {skill.dynamic
                  ? '服务提供动态正文，没有固定的内容摘要。'
                  : '将从这项 MCP 服务读取并核对技能正文。'}
                仅供预览，不会安装或执行。
              </p>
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
      )}
    </ReadingDialog>
  );
}
