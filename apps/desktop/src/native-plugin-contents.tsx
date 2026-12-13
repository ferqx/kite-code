import { Button, Spinner } from '@kite-ai/ui/desktop';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import type { useMarketCatalogue } from './native-plugin-catalogue';
import type { PluginSession } from './native-plugin-mcp-settings';
import {
  PluginSkillBody,
  PluginToolPreview,
  PluginToolReader,
  type SkillReadRequest,
} from './native-plugin-reading';
import { StoreIcon } from './native-plugin-storefront';
import type { NativeSettingsState } from './native-settings-bridge';
import { type PluginApp, pluginApp } from './plugin-apps';
import type {
  NativeInstalledPlugin,
  NativePluginRemoteSkill,
  NativePluginToolsPage,
} from './plugin-bridge';
import './native-plugin-contents.css';

type Base = {
  bridge: NativeSettingsRequestPort;
  plugin?: NativeInstalledPlugin;
  app?: PluginApp;
  information?: { version?: string };
  session?: PluginSession;
  onLiveChange?(live: boolean): void;
  onAccountChange?(): void;
  scope: Pick<NativeSettingsState, 'generation' | 'storeId' | 'workspaceId'>;
};
type Service = NativeInstalledPlugin['mcp'][number];
type ServerScope = PluginSession & { pluginId: string; revision: string; serverId: string };
type AccountScope = Omit<ServerScope, 'workspaceId' | 'sessionId'>;

// An installed account can outlive the active session's MCP connection.
export function usePluginContentsState(
  plugin: NativeInstalledPlugin | undefined,
  session: PluginSession | undefined,
  catalogue: ReturnType<typeof useMarketCatalogue>,
) {
  const [missing, setMissing] = useState<string>();
  const [reload, setReload] = useState(0);
  const [accountCheck, setAccountCheck] = useState(0);
  const context = JSON.stringify([
    session,
    plugin?.pluginId,
    plugin?.revision,
    plugin?.enabled,
    plugin?.account,
    plugin?.disabledComponents,
    plugin?.mcp.map((server) => [server.serverId, server.ready, server.available]),
  ]);
  return {
    key: `${context}/${reload}`,
    accountCheck,
    onAccountChange: () => setAccountCheck((value) => value + 1),
    needsSessionConnection:
      missing === context ||
      (plugin?.account === 'authorized' && !plugin.sessionConnected && !!plugin.mcp[0]?.ready),
    onLiveChange(live: boolean) {
      setMissing(live ? undefined : context);
      const server = plugin?.mcp[0];
      if (plugin?.account === 'authorized' && server?.serverId)
        catalogue.observeConnection(plugin, server.serverId, server.ready, plugin.account, live);
    },
    onConnectionChange(
      ready: boolean | undefined,
      serverId: string,
      opened = false,
      account = plugin?.account,
    ) {
      if (opened) setReload((value) => value + 1);
      if (plugin) {
        catalogue.observeConnection(
          plugin,
          serverId,
          ready,
          account,
          account && (account === 'authorized' && ready ? plugin.sessionConnected : false),
        );
      }
    },
  };
}

export function PluginContents({
  bridge,
  plugin,
  app = pluginApp(plugin?.marketplaceEntryId),
  information,
  scope,
  session,
  onLiveChange,
  onAccountChange,
}: Base) {
  const servers: readonly Service[] =
    plugin?.mcp ?? (app ? [{ name: app.name, available: true, transport: 'streamable-http' }] : []);
  const disclosure = useContentDisclosure();
  const localSkills = plugin?.skills ?? [];
  const revision = plugin?.revision;
  return (
    <div className="plugin-contents">
      {servers.map((item, index) => {
        const disabled =
          !!plugin && (!plugin.enabled || !!plugin.disabledComponents?.mcp?.includes(item.name));
        const account =
          app &&
          plugin?.account === 'authorized' &&
          scope.storeId &&
          item.available &&
          !disabled &&
          item.serverId
            ? {
                generation: scope.generation,
                expectedStoreId: scope.storeId,
                serverId: item.serverId,
                pluginId: plugin.pluginId,
                revision: plugin.revision,
              }
            : undefined;
        const target =
          session &&
          plugin &&
          item.available &&
          !disabled &&
          item.serverId &&
          item.ready === true &&
          (!app || !plugin.account || account)
            ? {
                ...session,
                serverId: item.serverId,
                pluginId: plugin.pluginId,
                revision: plugin.revision,
              }
            : undefined;
        return (
          <ServerContents
            key={JSON.stringify([item.name, revision, item.ready, disabled, target, account])}
            account={account}
            app={app}
            item={item}
            target={target}
            bridge={bridge}
            disabled={disabled}
            autoRead={index < 4}
            installed={!!plugin}
            multiple={servers.length > 1}
            disclosure={disclosure}
            onLiveChange={app ? onLiveChange : undefined}
            onAccountChange={onAccountChange}
          />
        );
      })}
      {plugin && localSkills.length > 0 && (
        <section className="plugin-skill-section" aria-label="插件自带技能">
          <h3>
            技能 <span>{localSkills.length}</span>
          </h3>
          {localSkills.map((item) => {
            const disabled =
              !plugin.enabled || plugin.disabledComponents?.skill?.includes(item.name);
            return (
              <SkillRow
                key={item.name}
                name={item.name}
                description={item.description}
                tag={disabled ? '已停用' : undefined}
                bridge={bridge}
                disclosure={disclosure}
                request={
                  scope.storeId
                    ? {
                        method: 'settings.plugins.skill.document',
                        generation: scope.generation,
                        expectedStoreId: scope.storeId,
                        workspaceId: scope.workspaceId,
                        pluginId: plugin.pluginId,
                        revision: plugin.revision,
                        name: item.name,
                      }
                    : undefined
                }
              />
            );
          })}
        </section>
      )}
      {information && (
        <details className="plugin-detail-info">
          <summary className="plugin-disclosure-row">
            插件信息
            {information.version && <span>{information.version}</span>}
            <StoreIcon name="ChevronDown" size={14} />
          </summary>
          <dl>
            <dt>来源</dt>
            <dd dir="auto">{app ? 'Kite 内置' : plugin?.source}</dd>
            {app && (
              <>
                <dt>类别</dt>
                <dd>{app.category}</dd>
                <dt>授权方式</dt>
                <dd>{app.bearer ? '个人访问令牌' : '外部浏览器授权'}</dd>
              </>
            )}
            {plugin?.manifest.author?.name && (
              <>
                <dt>开发者</dt>
                <dd dir="auto">{plugin.manifest.author.name}</dd>
              </>
            )}
            {!information.version && plugin && (
              <>
                <dt>提交编号</dt>
                <dd>{plugin.revision.slice(0, 8)}</dd>
              </>
            )}
          </dl>
        </details>
      )}
    </div>
  );
}

// Only one reader expands at a time. Escape returns to its row before leaving the page.
function useContentDisclosure() {
  const [expanded, setExpanded] = useState<string>();
  const readingPosition = useRef<{ scroller: HTMLElement; top: number }>(undefined);
  useLayoutEffect(() => {
    if (!expanded) {
      const saved = readingPosition.current;
      if (saved) saved.scroller.scrollTop = saved.top;
      readingPosition.current = undefined;
      return;
    }
    const row = document.getElementById(expanded);
    const scroller = row?.closest<HTMLElement>('.plugin-entry');
    if (!row || !scroller) return;
    const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    readingPosition.current = { scroller, top: scroller.scrollTop };
    if (offset > scroller.clientHeight / 3) scroller.scrollTop += offset - 8;
  }, [expanded]);
  useEffect(() => {
    if (!expanded) return;
    function dismiss(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]',
        )
      )
        return;
      const trigger = expanded && document.getElementById(expanded);
      if (!trigger) return;
      event.preventDefault();
      setExpanded(undefined);
      trigger.focus({ preventScroll: true });
    }
    window.addEventListener('keydown', dismiss, true);
    return () => window.removeEventListener('keydown', dismiss, true);
  }, [expanded]);
  return {
    expanded,
    toggle: (id: string) => setExpanded((value) => (value === id ? undefined : id)),
    close: (id: string) => setExpanded((value) => (value === id ? undefined : value)),
  };
}
type Disclosure = ReturnType<typeof useContentDisclosure>;

function SkillRow({
  name,
  description,
  tag,
  bridge,
  disclosure,
  request,
  dynamic,
}: {
  name: string;
  description: string;
  tag?: string;
  bridge: NativeSettingsRequestPort;
  disclosure: Disclosure;
  request?: SkillReadRequest;
  dynamic?: boolean;
}) {
  const id = useId();
  const expanded = disclosure.expanded === id;
  return (
    <div className="plugin-skill-row">
      <button
        id={id}
        type="button"
        data-slot="plugin-content"
        className="plugin-content-row"
        onClick={() => disclosure.toggle(id)}
        aria-expanded={expanded}
        aria-label={`查看技能 ${name}${tag ? `，${tag}` : ''}`}
      >
        <span className="plugin-skill-mark">
          <StoreIcon name="BookOpen" size={18} />
        </span>
        <span>
          <strong dir="auto">{name}</strong>
          {tag && <small>{tag}</small>}
          <span dir="auto">{description || '未提供技能说明。'}</span>
        </span>
        <StoreIcon name="ChevronRight" size={15} />
      </button>
      {expanded && request && (
        <PluginSkillBody bridge={bridge} request={request} dynamic={dynamic} />
      )}
    </div>
  );
}

function ServerContents({
  bridge,
  app,
  item,
  disabled,
  installed,
  multiple,
  target,
  account,
  autoRead,
  disclosure,
  onLiveChange,
  onAccountChange,
}: {
  bridge: NativeSettingsRequestPort;
  app?: PluginApp;
  item: Service;
  disabled: boolean;
  installed: boolean;
  multiple: boolean;
  target?: ServerScope;
  account?: AccountScope;
  autoRead: boolean;
  onLiveChange?(live: boolean): void;
  onAccountChange?(): void;
  disclosure: Disclosure;
}) {
  const name = app?.name ?? item.name;
  const toolRow = useId();
  const expanded = disclosure.expanded === toolRow;
  const [page, setPage] = useState<NativePluginToolsPage>();
  const source = target ?? account;
  const [loading, setLoading] = useState(!!source && autoRead);
  const [failed, setFailed] = useState(false);
  const [remote, setRemote] = useState<{
    skills: readonly NativePluginRemoteSkill[];
    invalid: number;
  }>();
  const [skillState, setSkillState] = useState<'idle' | 'reading' | 'failed'>('idle');
  const toolsEpoch = useRef(0);
  const skillsEpoch = useRef(0);
  async function readTools(append?: NativePluginToolsPage) {
    if (!source) return;
    const id = ++toolsEpoch.current;
    setLoading(true);
    setFailed(false);
    let readingAccount = false;
    try {
      let result = target
        ? await bridge.request({
            method: 'settings.plugins.mcp.tools',
            ...target,
            ...(append?.snapshot &&
              append.next !== null && { snapshot: append.snapshot, start: append.next }),
          })
        : undefined;
      if (toolsEpoch.current !== id) return;
      if (
        target &&
        !append &&
        result &&
        'kind' in result &&
        result.kind === 'settings.plugins.mcp.tools' &&
        'snapshot' in result &&
        result.revision === target.revision &&
        result.serverId === target.serverId
      ) {
        onLiveChange?.(!!result.snapshot);
        if (result.snapshot === null && account) result = undefined;
      }
      if (account && !append && result === undefined) {
        readingAccount = true;
        result = await bridge.request({
          method: 'settings.plugins.account',
          ...account,
          operation: 'tools',
        });
      }
      if (toolsEpoch.current !== id) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.tools' ||
        !('tools' in result) ||
        result.serverId !== source.serverId ||
        result.revision !== source.revision ||
        (account && !result.snapshot) ||
        (append && (result.snapshot !== append.snapshot || result.total !== append.total))
      )
        throw Error('plugin_mcp_scope_changed');
      if (readingAccount && result.credentialRefreshed) onAccountChange?.();
      if (!append && result.snapshot !== page?.snapshot) {
        skillsEpoch.current++;
        setRemote(undefined);
        setSkillState('idle');
      }
      if (!result.snapshot) disclosure.close(toolRow);
      if (append || failed || result.snapshot !== page?.snapshot)
        setPage({ ...result, tools: append ? [...append.tools, ...result.tools] : result.tools });
      return result;
    } catch {
      if (toolsEpoch.current === id) {
        setFailed(true);
        if (readingAccount) onAccountChange?.();
        if (!append) {
          skillsEpoch.current++;
          setSkillState('idle');
          disclosure.close(toolRow);
          setPage(undefined);
          setRemote(undefined);
        }
      }
      return undefined;
    } finally {
      if (toolsEpoch.current === id) setLoading(false);
    }
  }
  const readInitial = useEffectEvent(() => {
    void readTools();
  });
  // A different server, release, selection or session owns a different component.
  useEffect(() => {
    if (autoRead) readInitial();
    return () => {
      toolsEpoch.current++;
      skillsEpoch.current++;
    };
  }, [autoRead]);

  async function listSkills() {
    if (!target || !page?.snapshot || !page.supportsSkills || loading || skillState === 'reading')
      return;
    // A refresh or reconnect can retire the snapshot while the page is open.
    // Retry against the current local catalogue, never the failed selection.
    const current = skillState === 'failed' ? await readTools() : page;
    if (!current?.snapshot || !current.supportsSkills) return;
    const id = ++skillsEpoch.current;
    setSkillState('reading');
    try {
      const result = await bridge.request({
        method: 'settings.plugins.mcp.skills',
        ...target,
        snapshot: current.snapshot,
      });
      if (skillsEpoch.current !== id) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.skills' ||
        !('skills' in result) ||
        result.serverId !== target.serverId ||
        result.revision !== target.revision ||
        result.snapshot !== current.snapshot
      )
        throw Error('plugin_mcp_scope_changed');
      setRemote(result);
      setSkillState('idle');
    } catch {
      if (skillsEpoch.current === id) {
        setRemote(undefined);
        setSkillState('failed');
      }
    }
  }
  const sample = !page?.snapshot;
  const tools = sample ? (app?.samples ?? []) : page!.tools;
  const total = sample ? tools.length : page!.total;
  const noPage = source && !page;
  const waiting = !!noPage && loading;
  const note = disabled
    ? '已停用'
    : !item.available
      ? '当前服务不可用'
      : !installed
        ? '安装并连接后可查看实际工具。'
        : page?.snapshot === null
          ? '当前会话没有可用的工具清单。'
          : !source
            ? '连接此服务后可查看实际工具。'
            : undefined;
  return (
    <>
      <section className="plugin-tools" aria-label={`${name} 的 MCP 工具`}>
        {noPage && !loading ? (
          <div className="plugin-tools-empty">
            <h3>MCP 工具{multiple && ` · ${name}`}</h3>
            {failed && <span role="alert">暂时无法读取工具清单。</span>}
            <Button variant="ghost" size="sm" type="button" onClick={() => void readTools()}>
              {failed ? '重试' : '查看工具'}
            </Button>
          </div>
        ) : waiting || tools.length ? (
          <>
            <h3 className="plugin-tools-heading">
              MCP 工具{multiple && ` · ${name}`}
              {!waiting && <span>{sample ? '示例' : total}</span>}
              {waiting ? (
                <Spinner aria-label="读取工具清单" />
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  className="plugin-tools-open"
                  id={toolRow}
                  aria-expanded={expanded}
                  aria-label={`查看 ${name} 的 MCP 工具`}
                  onClick={() => disclosure.toggle(toolRow)}
                >
                  {expanded ? '收起' : total > 3 ? '查看全部' : '查看详情'}
                  <StoreIcon name="ChevronDown" size={14} />
                </Button>
              )}
            </h3>
            {sample && (disabled || !item.available) && (
              <p className="plugin-catalogue-note">{note}</p>
            )}
            {!expanded && <PluginToolPreview loading={waiting} tools={tools} />}
          </>
        ) : (
          <div className="plugin-tools-empty">
            <h3>MCP 工具{multiple && ` · ${name}`}</h3>
            <span className="plugin-catalogue-note">{note ?? '服务尚未提供工具。'}</span>
          </div>
        )}
        {expanded && tools.length > 0 && (
          <PluginToolReader
            tools={tools}
            total={total}
            sample={sample}
            loading={loading}
            failed={failed}
            onMore={
              page?.next != null ? () => void readTools(failed ? undefined : page) : undefined
            }
          />
        )}
      </section>
      {page?.supportsSkills && page.snapshot && target && (
        <section className="plugin-skill-section" aria-label={`${name} 的 MCP 技能`}>
          <h3>
            MCP 技能 {remote && <span>{remote.skills.length}</span>}
            {multiple && <span>· {name}</span>}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={skillState === 'reading' || loading}
              onClick={() => void listSkills()}
            >
              {skillState === 'reading'
                ? '正在读取…'
                : skillState === 'failed'
                  ? '重试'
                  : remote
                    ? '刷新技能'
                    : '查看服务技能'}
            </Button>
          </h3>
          {skillState === 'failed' && <p role="alert">服务技能读取失败，请检查连接后重试。</p>}
          {remote?.skills.length === 0 && !remote.invalid && (
            <p className="plugin-catalogue-note">服务未发布技能。</p>
          )}
          {!!remote?.invalid && (
            <p className="plugin-catalogue-note">{remote.invalid} 项技能未通过校验。</p>
          )}
          {remote?.skills.map((entry) => {
            const duplicate = remote.skills.some(
              (other) => other.name === entry.name && other.id !== entry.id,
            );
            const source = duplicate ? `${name} · ${entry.id.slice(0, 8)}` : name;
            return (
              <SkillRow
                key={entry.id}
                name={entry.name}
                description={entry.description}
                tag={duplicate ? source : entry.dynamic ? '动态' : undefined}
                bridge={bridge}
                disclosure={disclosure}
                dynamic={entry.dynamic}
                request={{
                  method: 'settings.plugins.mcp.skill',
                  ...target,
                  snapshot: page.snapshot!,
                  skillId: entry.id,
                }}
              />
            );
          })}
        </section>
      )}
    </>
  );
}
