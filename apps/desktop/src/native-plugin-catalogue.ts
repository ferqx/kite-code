import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import type { NativeSettingsState } from './native-settings-bridge';
import type { NativeInstalledPlugin, PluginProgress } from './plugin-bridge';

export type PluginMarketAction =
  | 'inspect'
  | 'install'
  | 'remove'
  | 'checkUpdate'
  | 'update'
  | 'rollback'
  | 'setEnabled';
type RegistrationScope = { generation: number; expectedStoreId: string; workspaceId?: string };

const componentIssueLabels: Readonly<Partial<Record<string, string>>> = {
  plugin_mcp_headers_unsupported: '此 MCP 的请求标头或认证配置暂不支持',
  plugin_mcp_oauth_unsupported: 'Kite 暂不支持导入插件自带的 OAuth 配置',
  plugin_mcp_transport_unsupported: '此 MCP 连接方式暂不支持',
  plugin_mcp_entry_invalid: 'MCP 服务配置无效',
  plugin_mcp_configuration_invalid: 'MCP 配置无效',
  plugin_mcp_configuration_limit: 'MCP 配置超出读取限制',
  plugin_skill_invalid: '技能文件无效',
  plugin_skills_invalid: '技能目录或声明无效',
  plugin_skill_duplicate: '技能名称重复',
  plugin_configuration_limit: '技能数量超出读取限制',
};

export function pluginComponentIssueLabel(code: string) {
  return Object.hasOwn(componentIssueLabels, code) ? componentIssueLabels[code] : undefined;
}

export function pluginComponentIssues(diagnostics: NativeInstalledPlugin['diagnostics']) {
  return diagnostics.flatMap(({ code, component }) => {
    const label = pluginComponentIssueLabel(code);
    return label
      ? [{ kind: code.startsWith('plugin_mcp_') ? 'mcp' : 'skill', component, label }]
      : [];
  });
}

export type RegistrationOutcome =
  | { state: 'installed'; plugin: NativeInstalledPlugin }
  | { state: 'failed' | 'unknown'; message: string };

export function usePluginProgress(
  bridge: NativeSettingsRequestPort,
  generation: number,
  storeId?: string,
  workspaceId?: string,
) {
  const scope = JSON.stringify([generation, storeId, workspaceId]);
  const operation = useRef<{ id: string; scope: string; acceptProgress: boolean }>(undefined);
  const [display, setDisplay] = useState<{ id: string; value: PluginProgress }>();
  useEffect(
    () =>
      bridge.watch?.((event) => {
        const current = operation.current;
        if (
          event.kind !== 'settings.plugins.progress' ||
          current?.scope !== scope ||
          event.progressId !== current.id ||
          !current.acceptProgress ||
          event.generation !== generation ||
          event.expectedStoreId !== storeId ||
          event.workspaceId !== workspaceId
        )
          return;
        setDisplay({ id: current.id, value: event.progress });
      }),
    [bridge, generation, scope, storeId, workspaceId],
  );
  return {
    progress:
      operation.current?.scope === scope && operation.current.id === display?.id
        ? display?.value
        : undefined,
    start(value: PluginProgress) {
      const id = crypto.randomUUID();
      operation.current = { id, scope, acceptProgress: true };
      setDisplay({ id, value });
      return id;
    },
    checking(id: string) {
      if (operation.current?.id !== id) return;
      operation.current.acceptProgress = false;
      setDisplay({ id, value: { phase: 'confirm' } });
    },
    finish(id: string) {
      if (operation.current?.id !== id) return;
      operation.current = undefined;
      setDisplay(undefined);
    },
  };
}

export async function checkPluginRegistration(
  bridge: NativeSettingsRequestPort,
  scope: RegistrationScope,
  repository: string,
  options?: { revision?: string; error?: unknown; update?: boolean; marketplaceEntryId?: string },
): Promise<RegistrationOutcome> {
  try {
    const entryId = options?.marketplaceEntryId;
    const source = nativeMarketRepositoryUrl(repository)?.slice('https://github.com/'.length);
    if (!source && !entryId) throw Error('plugin_repository_invalid');
    const result = await bridge.request(
      entryId
        ? { method: 'settings.plugins.marketplace.registration', ...scope, entryId }
        : { method: 'settings.plugins.registration', ...scope, repository: source! },
    );
    if (
      result &&
      'kind' in result &&
      result.kind === 'settings.plugins.registration' &&
      'state' in result
    ) {
      if (result.state === 'installed') {
        const installed = nativeMarketRepositoryUrl(result.plugin.source)?.slice(
          'https://github.com/'.length,
        );
        if (
          entryId
            ? result.plugin.marketplaceEntryId !== entryId
            : installed?.toLowerCase() !== source?.toLowerCase()
        )
          throw Error('plugin_result_unavailable');
        if (!options?.revision || options.revision === result.plugin.revision)
          return { state: 'installed', plugin: result.plugin };
      }
      if (result.state === 'damaged' || result.state === 'unsupported')
        return {
          state: 'unknown',
          message: pluginError({ code: `plugin_store_current_${result.state}` }, 'install'),
        };
      if (result.state === 'pending')
        return { state: 'unknown', message: '原注册仍在进行，请稍后核对。' };
      if (result.state !== 'absent' && result.state !== 'installed')
        throw Error('plugin_result_unavailable');
      const message = pluginError(options?.error, options?.update ? 'update' : 'install');
      return {
        state: 'failed',
        message: isUnconfirmedPluginError(options?.error)
          ? options?.update
            ? '未找到新版的注册记录，可以重新检查更新。'
            : '未找到注册记录，可以重新安装。'
          : message,
      };
    }
  } catch {
    /* A failed read cannot establish whether the original write applied. */
  }
  return {
    state: 'unknown',
    message: isUnconfirmedPluginError(options?.error)
      ? '暂时无法确认注册结果，请核对原操作。'
      : pluginError(options?.error, options?.update ? 'update' : 'install'),
  };
}

function isUnconfirmedPluginError(cause: unknown) {
  const shown = pluginError(cause, 'install');
  return shown === pluginError(undefined, 'install');
}

export function pluginError(cause: unknown, action: PluginMarketAction | 'list') {
  const code =
    (cause as { code?: string; message?: string })?.code ??
    (cause as { message?: string })?.message;
  switch (code) {
    case 'plugin_github_source_invalid':
    case 'plugin_repository_invalid':
    case 'invalid_plugin_repository':
      return '请输入公开 GitHub 仓库地址，例如 GoogleChrome/modern-web-guidance。';
    case 'plugin_github_ref_invalid':
      return '版本无效，请检查分支、标签或提交编号。';
    case 'plugin_github_not_found':
      return '没有找到公开仓库或指定版本，请检查地址和版本。';
    case 'plugin_git_clone_failed':
      return 'Git 未能拉取仓库，请检查 GitHub 连接和指定版本后重试。';
    case 'plugin_github_download_failed':
      return '未能下载 GitHub 压缩包，请检查网络后重试。';
    case 'plugin_archive_invalid':
      return '无法验证仓库归档，请检查仓库内容和指定版本。';
    case 'plugin_store_limit':
      return '插件清单超出当前配置可容纳的条目范围。';
    case 'plugin_disk_full':
    case 'ENOSPC':
      return '磁盘空间不足，请释放空间后重试。';
    case 'plugin_store_write_denied':
      return '无法写入插件目录，请检查当前配置目录的权限或文件占用。';
    case 'plugin_repository_conflict':
      return '已有同名仓库目录，请腾出该目录后重试。';
    case 'plugin_files_in_use':
      return '插件文件仍被占用。请结束正在访问该目录的任务后重试。';
    case 'plugin_data_location_conflict':
      return '旧版目录和当前配置中均有插件运行数据。本次移除未执行。请先核对这两份数据。';
    case 'plugin_removed_files_pending':
      return '插件已移除，部分文件仍被占用。再次安装时，Kite 会尝试清理这些文件。';
    case 'plugin_removed_data_pending':
      return action === 'remove'
        ? '插件已移除，部分运行数据未能清理。请检查文件占用或目录权限。再次安装前，Kite 会先清理这些数据。'
        : '上次移除留下的运行数据仍无法清理。请检查文件占用或目录权限后重试。';
    case 'plugin_update_active_work':
      if (action === 'remove' || action === 'setEnabled')
        return '当前有任务或 MCP 连接操作尚未结束。请在结束后重试。';
      return action === 'rollback'
        ? '当前有任务或 MCP 连接尚未结束。请在结束后恢复上一版本。'
        : '当前有任务或 MCP 连接尚未结束。请在结束后重新检查更新。';
    case 'plugin_change_connection_unconfirmed':
      return '插件连接的关闭结果尚未确认。请稍后重试。';
    case 'plugin_disabled_connection_unconfirmed':
      return '已停用。原 MCP 连接的关闭结果尚未确认。';
    case 'plugin_update_busy':
      return '当前配置正在保存其他操作。请稍后重试。';
    case 'plugin_update_unavailable':
      if (action === 'remove' || action === 'setEnabled')
        return '暂时无法更改此插件。请重新打开 Kite 后再试。';
      return '暂时无法切换插件版本。请重新打开 Kite 后再试。';
    case 'plugin_rollback_unavailable':
      return '找不到可恢复的上一版本，请查看当前版本。';
    case 'marketplace_entry_missing':
      return '原安装来源已不可用，当前版本仍可管理。';
    case 'plugin_app_connection_changed':
      return '新版的服务地址或授权方式已变化，无法直接升级。已保留当前版本。';
    case 'marketplace_option_unavailable':
      return action === 'checkUpdate'
        ? '新版中找不到可唯一确认的原安装方式。当前版本已保留。'
        : '安装方式已变化，请重新检查此插件。';
    case 'plugin_install_pending':
      return '已有插件操作正在进行，请稍后重试。';
    case 'plugin_github_unavailable':
      return '暂时无法读取这个 GitHub 版本，请稍后重试。也可以在「指定版本」填写完整提交编号。';
    case 'plugin_manifest_missing':
      return '这个仓库没有可安装的 Agent Plugins 1.0 插件。';
    case 'plugin_manifest_invalid':
      return '插件清单不符合 Agent Plugins 1.0。';
    case 'plugin_schema_unsupported':
    case 'unsupported_plugin_schema':
      return '此插件使用的标准版本暂不支持。';
    case 'plugin_inspection_changed':
    case 'plugin_inspection_expired':
    case 'plugin_inspection_unavailable':
      return '检查结果已失效，请重新检查。';
    case 'plugin_update_requires_confirmation':
      return '此插件已安装，请在插件详情的「更多操作」里检查更新。';
    case 'plugin_store_current_damaged':
      return '此插件的本地记录无法读取。原数据已保留，请从备份恢复后重试。';
    case 'plugin_store_current_unsupported':
      return '此插件的本地记录需要更新版本的 Kite，原数据未改动。';
    case 'plugin_component_unavailable':
    case 'plugin_update_changed':
      if (action === 'remove' || action === 'setEnabled')
        return '插件状态已变化，请查看刷新后的插件。';
      return '此插件的版本已变化，请重新检查更新。';
    default:
      return {
        list: '暂时无法读取插件列表，请重试。',
        inspect: '无法检查此插件。请确认仓库为公开仓库，且地址和版本正确。',
        install: '未能确认注册结果，请先查看插件列表。',
        remove: '未能确认插件是否已移除，请查看刷新后的列表。',
        checkUpdate: '暂时无法检查更新，当前版本未变。',
        update: '未能确认更新结果，请查看刷新后的版本。',
        rollback: '未能确认恢复结果，请查看刷新后的版本。',
        setEnabled: '未能确认启用状态，请查看刷新后的插件。',
      }[action];
  }
}

type MarketSnapshot = {
  identity: string;
  plugins?: readonly NativeInstalledPlugin[];
  bundledVersions?: Readonly<Record<string, string>>;
  error?: string;
};

export async function removePluginAndData(
  bridge: NativeSettingsRequestPort,
  scope: RegistrationScope,
  pluginId: string,
) {
  const result = await bridge.request({
    method: 'settings.plugins.remove',
    ...scope,
    pluginId,
    keepData: false,
  });
  if (
    !result ||
    !('kind' in result) ||
    result.kind !== 'settings.plugins.list' ||
    !('plugins' in result) ||
    result.plugins.some((plugin) => plugin.pluginId === pluginId)
  )
    throw Error('plugin_remove_result_unavailable');
  return result;
}

// The native settings view has a separate renderer. Revalidate on return
// without remounting the open form, dropping a draft or changing focus.
export function useRefreshAfterSettings(covered: boolean, refresh: () => void) {
  const previous = useRef(covered);
  const resume = useEffectEvent(refresh);
  useEffect(() => {
    if (previous.current && !covered) resume();
    previous.current = covered;
  }, [covered]);
}

export function useMarketCatalogue(
  bridge: NativeSettingsRequestPort,
  {
    generation,
    storeId,
    workspaceId,
  }: Pick<NativeSettingsState, 'generation' | 'storeId' | 'workspaceId'>,
  paused = false,
  registrationRevision?: number,
) {
  const scope = JSON.stringify([generation, storeId, workspaceId]);
  const selection = useRef({ scope, revision: 0 });
  if (selection.current.scope !== scope)
    selection.current = { scope, revision: selection.current.revision + 1 };
  const identity = `${selection.current.revision}/${scope}`;
  const current = useRef(identity);
  current.current = identity;
  const epoch = useRef(0);
  const [snapshot, setSnapshot] = useState<MarketSnapshot>();
  const [revision, setRevision] = useState(0);
  const active = snapshot?.identity === identity ? snapshot : undefined;
  const observeConnection = (
    plugin: NativeInstalledPlugin,
    serverId: string,
    ready: boolean | undefined,
    account: NativeInstalledPlugin['account'],
  ) => {
    if (current.current !== identity) return;
    const server = plugin.mcp.find((item) => item.serverId === serverId);
    if (!server || (plugin.account === account && server.ready === ready)) return;
    epoch.current++;
    setSnapshot((prior) => {
      if (prior?.identity !== identity || !prior.plugins) return prior;
      return {
        ...prior,
        plugins: prior.plugins.map((row) =>
          row.pluginId !== plugin.pluginId || row.revision !== plugin.revision
            ? row
            : {
                ...row,
                account,
                mcp: row.mcp.map((item) =>
                  item.serverId === serverId ? { ...item, ready } : item,
                ),
              },
        ),
      };
    });
  };
  const replace = (plugins: readonly NativeInstalledPlugin[]) => {
    if (current.current !== identity) return;
    epoch.current++;
    setSnapshot((prior) => ({
      identity,
      plugins,
      bundledVersions: prior?.identity === identity ? prior.bundledVersions : undefined,
    }));
  };
  const applyToggle = (plugin: NativeInstalledPlugin) => {
    if (current.current !== identity) return;
    epoch.current++;
    setSnapshot((prior) => {
      const plugins = prior?.identity === identity ? prior.plugins : undefined;
      if (
        !plugins?.some(
          (row) => row.pluginId === plugin.pluginId && row.revision === plugin.revision,
        )
      )
        return prior;
      return {
        ...prior,
        identity,
        plugins: plugins.map((row) =>
          row.pluginId === plugin.pluginId
            ? {
                ...plugin,
                account: plugin.account ?? row.account,
                installationComplete: plugin.installationComplete ?? row.installationComplete,
              }
            : row,
        ),
      };
    });
  };
  const refresh = () => {
    if (current.current !== identity) return;
    epoch.current++;
    setRevision((value) => value + 1);
  };
  const include = (plugin: NativeInstalledPlugin) => {
    if (current.current !== identity) return;
    epoch.current++;
    setSnapshot((prior) => ({
      identity,
      bundledVersions: prior?.identity === identity ? prior.bundledVersions : undefined,
      plugins: [
        ...(prior?.identity === identity ? (prior.plugins ?? []) : []).filter(
          ({ pluginId }) => pluginId !== plugin.pluginId,
        ),
        plugin,
      ],
    }));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revisions explicitly trigger a new read.
  useLayoutEffect(() => {
    if (!storeId || paused) return;
    const read = ++epoch.current;
    const live = () => epoch.current === read && current.current === identity;
    const fail = (cause: unknown) => {
      if (live())
        setSnapshot((value) => ({
          identity,
          plugins: value?.identity === identity ? value.plugins : undefined,
          bundledVersions: value?.identity === identity ? value.bundledVersions : undefined,
          error: pluginError(cause, 'list'),
        }));
    };
    void bridge
      .request({
        method: 'settings.plugins.list',
        generation,
        expectedStoreId: storeId,
        workspaceId,
      })
      .then((result) => {
        if (!live()) return;
        if (
          result &&
          'kind' in result &&
          result.kind === 'settings.plugins.list' &&
          'plugins' in result
        )
          setSnapshot({
            identity,
            plugins: result.plugins,
            bundledVersions: result.bundledVersions,
          });
        else fail(undefined);
      })
      .catch(fail);
    return () => {
      // Cleanup may run after an explicit mutation has already retired this read.
      if (epoch.current === read) epoch.current++;
    };
  }, [bridge, generation, identity, paused, registrationRevision, revision, storeId, workspaceId]);
  const connectionWatch = useRef({ identity, attempts: 0 });
  // Authorization can finish before the Service confirms its first authenticated handshake.
  useEffect(() => {
    if (connectionWatch.current.identity !== identity)
      connectionWatch.current = { identity, attempts: 0 };
    if (paused || active?.error || !active?.plugins) return;
    const pending = active.plugins.some((plugin) => plugin.account === 'pending');
    const connecting = active.plugins.some(
      (plugin) => plugin.account === 'authorized' && plugin.installationComplete === false,
    );
    if (!connecting) connectionWatch.current.attempts = 0;
    if (!pending && (!connecting || connectionWatch.current.attempts >= 25)) return;
    const timer = setTimeout(() => {
      if (connecting) connectionWatch.current.attempts++;
      setRevision((value) => value + 1);
    }, 1200);
    return () => clearTimeout(timer);
  }, [active, identity, paused]);
  return {
    identity,
    observeConnection,
    error: active?.error,
    plugins: active?.plugins,
    bundledVersions: active?.bundledVersions,
    replace,
    applyToggle,
    include,
    refresh,
  };
}
