import { Button, PluginIdentity, Spinner } from '@kite-ai/ui/desktop';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import type { useMarketCatalogue } from './native-plugin-catalogue';
import type { PluginSession } from './native-plugin-mcp-settings';
import { PluginSkillReader, PluginToolReader, type SkillPreview } from './native-plugin-reading';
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
  scope,
  session,
  onLiveChange,
  onAccountChange,
}: Base) {
  const servers: readonly Service[] =
    plugin?.mcp ?? (app ? [{ name: app.name, available: true, transport: 'streamable-http' }] : []);
  const [skill, setSkill] = useState<SkillPreview>();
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
            onSkill={setSkill}
            onLiveChange={app ? onLiveChange : undefined}
            onAccountChange={onAccountChange}
          />
        );
      })}
      {plugin && localSkills.length > 0 && (
        <section aria-label="插件自带技能">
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
                open={(trigger) =>
                  setSkill({
                    trigger,
                    name: item.name,
                    description: item.description,
                    origin: `${plugin.manifest.name} · 插件自带技能`,
                    request: scope.storeId
                      ? {
                          method: 'settings.plugins.skill.document',
                          generation: scope.generation,
                          expectedStoreId: scope.storeId,
                          workspaceId: scope.workspaceId,
                          pluginId: plugin.pluginId,
                          revision: plugin.revision,
                          name: item.name,
                        }
                      : undefined,
                  })
                }
              />
            );
          })}
        </section>
      )}
      {skill && (
        <PluginSkillReader bridge={bridge} skill={skill} onClose={() => setSkill(undefined)} />
      )}
    </div>
  );
}

function SkillRow({
  name,
  description,
  tag,
  open,
}: {
  name: string;
  description: string;
  tag?: string;
  open(trigger: HTMLElement): void;
}) {
  return (
    <button
      type="button"
      data-slot="plugin-content"
      className="plugin-content-row"
      onClick={(event) => open(event.currentTarget)}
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
  onSkill,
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
  onSkill(skill: SkillPreview | undefined): void;
}) {
  const name = app?.name ?? item.name;
  const [trigger, setTrigger] = useState<HTMLElement>();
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
      if (!result.snapshot) setTrigger(undefined);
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
          setTrigger(undefined);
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
    // A refresh or reconnect can retire the snapshot while the dialog is open.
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
      <section aria-label={`${name} 的 MCP 工具`}>
        <h3>
          MCP 工具 {multiple && <span>· {name}</span>}
          {!sample && <span>{total}</span>}
          {sample && tools.length > 0 && !noPage && <span>示例</span>}
          {loading && <Spinner aria-label="读取工具清单" />}
        </h3>
        {noPage && !loading ? (
          <div className="plugin-catalogue-note">
            {failed && <span role="alert">暂时无法读取工具清单。</span>}
            <Button variant="ghost" size="sm" type="button" onClick={() => void readTools()}>
              {failed ? '重试' : '查看工具'}
            </Button>
          </div>
        ) : waiting || tools.length ? (
          <button
            type="button"
            data-slot="plugin-content"
            className="plugin-content-row"
            disabled={waiting}
            aria-label={waiting ? undefined : `查看 ${name} 的 MCP 工具`}
            onClick={(event) => setTrigger(event.currentTarget)}
          >
            {app ? (
              <PluginIdentity id={app.entryId} name={name} />
            ) : (
              <span className="plugin-tool-mark">
                <StoreIcon name="Wrench" size={18} />
              </span>
            )}
            <span>
              <strong>{name}</strong>
              {waiting ? (
                <span className="plugin-tool-placeholder" aria-hidden="true" />
              ) : (
                <span>
                  {sample ? note : `已发现 ${total} 个工具`}{' '}
                  {tools
                    .slice(0, 3)
                    .map((tool) => tool.name)
                    .join(' · ')}
                </span>
              )}
            </span>
            {!waiting && <StoreIcon name="ChevronRight" size={16} />}
          </button>
        ) : (
          <p className="plugin-catalogue-note">
            {multiple ? '' : `${name} · `}
            {note ?? '服务尚未提供工具。'}
          </p>
        )}
        {trigger && (
          <PluginToolReader
            trigger={trigger}
            name={name}
            icon={app?.entryId ?? item.serverId ?? name}
            tools={tools}
            total={total}
            sample={sample}
            loading={loading}
            failed={failed}
            onMore={
              page?.next != null ? () => void readTools(failed ? undefined : page) : undefined
            }
            onClose={() => setTrigger(undefined)}
          />
        )}
      </section>
      {page?.supportsSkills && page.snapshot && target && (
        <section aria-label={`${name} 的 MCP 技能`}>
          <h3>
            MCP 技能 {remote && <span>{remote.skills.length}</span>}
            <span>· {name}</span>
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
          {!remote && skillState === 'idle' && (
            <p className="plugin-catalogue-note">
              从 {name} 读取技能名称和说明。正文在你选择后读取。
            </p>
          )}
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
                open={(origin) =>
                  onSkill({
                    name: entry.name,
                    description: entry.description,
                    trigger: origin,
                    dynamic: entry.dynamic,
                    origin: `${source} · MCP 技能`,
                    request: {
                      method: 'settings.plugins.mcp.skill',
                      ...target,
                      snapshot: page.snapshot!,
                      skillId: entry.id,
                    },
                  })
                }
              />
            );
          })}
        </section>
      )}
    </>
  );
}
