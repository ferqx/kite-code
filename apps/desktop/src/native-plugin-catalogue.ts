import { pluginApp } from '@kite-ai/plugins';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import type { NativeSettingsState } from './native-settings-bridge';
import type { NativeInstalledPlugin, NativePluginMcpChange, PluginProgress } from './plugin-bridge';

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
  get plugin_mcp_headers_unsupported() {
    return displayText('settings', 'unsupportedMCPHeadersOrAuthentication');
  },
  get plugin_mcp_oauth_unsupported() {
    return displayText('settings', 'kiteCannotImportBundledOAuthSettings');
  },
  get plugin_mcp_transport_unsupported() {
    return displayText('settings', 'unsupportedMCPTransport');
  },
  get plugin_mcp_entry_invalid() {
    return displayText('settings', 'invalidMCPServiceSettings');
  },
  get plugin_mcp_configuration_invalid() {
    return displayText('settings', 'invalidMCPSettings');
  },
  get plugin_mcp_configuration_limit() {
    return displayText('settings', 'mcpSettingsExceedReadLimit');
  },
  get plugin_skill_invalid() {
    return displayText('settings', 'invalidSkillFile');
  },
  get plugin_skills_invalid() {
    return displayText('settings', 'invalidSkillDirectoryOrDeclaration');
  },
  get plugin_skill_duplicate() {
    return displayText('settings', 'duplicateSkillName');
  },
  get plugin_configuration_limit() {
    return displayText('settings', 'skillCountExceedsLimit');
  },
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
          get message() {
            return pluginError({ code: `plugin_store_current_${result.state}` }, 'install');
          },
        };
      if (result.state === 'pending')
        return {
          state: 'unknown',
          get message() {
            return displayText('settings', 'registrationInProgressCheckLater');
          },
        };
      if (result.state !== 'absent' && result.state !== 'installed')
        throw Error('plugin_result_unavailable');

      return {
        state: 'failed',
        get message() {
          return isUnconfirmedPluginError(options?.error)
            ? options?.update
              ? displayText('settings', 'newVersionNotRegisteredCheckFor')
              : displayText('settings', 'registrationNotFoundReinstallToRetry')
            : pluginError(options?.error, options?.update ? 'update' : 'install');
        },
      };
    }
  } catch {
    /* A failed read cannot establish whether the original write applied. */
  }
  return {
    state: 'unknown',
    get message() {
      return isUnconfirmedPluginError(options?.error)
        ? displayText('settings', 'registrationUnconfirmedCheckTheOriginalAction')
        : pluginError(options?.error, options?.update ? 'update' : 'install');
    },
  };
}

function isUnconfirmedPluginError(cause: unknown) {
  const shown = pluginError(cause, 'install');
  return shown === pluginError(undefined, 'install');
}

type CatalogueFailureKey = 'cannotLoadPlugins' | 'pluginSkillsUnavailable' | 'pluginMcpUnavailable';
function pluginErrorCode(cause: unknown) {
  const failure = cause as { code?: string; message?: string } | undefined;
  return failure?.code ?? failure?.message;
}

export function pluginSourceField(cause: unknown) {
  switch (pluginErrorCode(cause)) {
    case 'plugin_github_source_invalid':
    case 'plugin_repository_invalid':
    case 'invalid_plugin_repository':
      return 'repo';
    case 'plugin_github_ref_invalid':
      return 'ref';
    default:
      return undefined;
  }
}

export function pluginError(
  cause: unknown,
  action: PluginMarketAction | 'list',
  listFailure: CatalogueFailureKey = 'cannotLoadPlugins',
) {
  switch (pluginSourceField(cause)) {
    case 'repo':
      return displayText('settings', 'enterAPublicGitHubRepositoryEg');
    case 'ref':
      return displayText('settings', 'invalidVersionCheckBranchTagOr');
  }
  switch (pluginErrorCode(cause)) {
    case 'plugin_github_not_found':
      return displayText('settings', 'publicRepositoryOrVersionNotFound');
    case 'plugin_git_clone_failed':
      return displayText('settings', 'gitFetchFailedCheckGitHubConnection');
    case 'plugin_github_download_failed':
      return displayText('settings', 'githubArchiveDownloadFailedCheckNetwork');
    case 'plugin_archive_invalid':
      return displayText('settings', 'cannotVerifyArchiveCheckRepositoryContents');
    case 'plugin_store_limit':
      return displayText('settings', 'pluginManifestExceedsTheProfileEntry');
    case 'plugin_disk_full':
    case 'ENOSPC':
      return displayText('settings', 'freeUpDiskSpaceAndRetry');
    case 'plugin_store_write_denied':
      return displayText('settings', 'cannotWritePluginFolderCheckPermissions');
    case 'plugin_repository_conflict':
      return displayText('settings', 'repositoryFolderExistsFreeItUp');
    case 'plugin_files_in_use':
      return displayText('settings', 'pluginFilesBusyEndTasksUsing');
    case 'plugin_data_location_conflict':
      return displayText('settings', 'removalSkippedCheckPluginDataIn');
    case 'plugin_removed_files_pending':
      return displayText('settings', 'removedKiteWillRetryCleanupOf');
    case 'plugin_removed_data_pending':
      return action === 'remove'
        ? displayText('settings', 'removedSomeDataRemainsCheckLocks')
        : displayText('settings', 'cannotCleanUpOldDataCheck');
    case 'plugin_update_active_work':
      if (action === 'remove' || action === 'setEnabled')
        return displayText('settings', 'waitForTasksOrMCPOperations');
      return action === 'rollback'
        ? displayText('settings', 'finishTasksOrMCPConnectionsBefore')
        : displayText('settings', 'pluginCatalogueFinishTasksOrMCPConnectionsBefore');
    case 'plugin_change_connection_unconfirmed':
      return displayText('settings', 'pluginDisconnectionUnconfirmedRetryLater');
    case 'plugin_disabled_connection_unconfirmed':
      return displayText('settings', 'disabledPreviousMCPDisconnectionUnconfirmed');
    case 'plugin_update_busy':
      return displayText('settings', 'savingAnotherChangeRetryLater');
    case 'plugin_update_unavailable':
      if (action === 'remove' || action === 'setEnabled')
        return displayText('settings', 'cannotChangePluginRestartKiteAnd');
      return displayText('settings', 'cannotSwitchVersionsRestartKiteAnd');
    case 'plugin_rollback_unavailable':
      return displayText('settings', 'noVersionToRestoreCheckCurrent');
    case 'marketplace_entry_missing':
      return displayText('settings', 'installSourceUnavailableCurrentVersionStill');
    case 'plugin_app_connection_changed':
      return displayText('settings', 'serviceURLOrAuthorizationChangedUpgrade');
    case 'marketplace_option_unavailable':
      return action === 'checkUpdate'
        ? displayText('settings', 'cannotIdentifyOriginalInstallMethodUniquely')
        : displayText('settings', 'installMethodChangedCheckAgain');
    case 'plugin_install_pending':
      return displayText('settings', 'pluginOperationInProgressRetryLater');
    case 'plugin_github_unavailable':
      return displayText('settings', 'cannotLoadGitHubVersionRetryLater');
    case 'plugin_manifest_missing':
      return displayText('settings', 'noInstallableAgentPlugins10Plugins');
    case 'plugin_manifest_invalid':
      return displayText('settings', 'manifestDoesNotConformToAgent');
    case 'plugin_schema_unsupported':
    case 'unsupported_plugin_schema':
      return displayText('settings', 'unsupportedPluginStandardVersion');
    case 'plugin_inspection_changed':
    case 'plugin_inspection_expired':
    case 'plugin_inspection_unavailable':
      return displayText('settings', 'checkExpiredCheckAgain');
    case 'plugin_update_requires_confirmation':
      return displayText('settings', 'alreadyInstalledCheckForUpdatesUnder');
    case 'plugin_store_current_damaged':
      return displayText('settings', 'localRecordUnreadableOriginalRetainedRestore');
    case 'plugin_store_current_unsupported':
      return displayText('settings', 'recordRequiresNewerKiteOriginalUnchanged');
    case 'plugin_component_unavailable':
    case 'plugin_update_changed':
      if (action === 'remove' || action === 'setEnabled')
        return displayText('settings', 'pluginStateChangedReviewTheRefreshed');
      return displayText('settings', 'pluginVersionChangedCheckAgain');
    default:
      return {
        list: displayText('settings', listFailure),
        inspect: displayText('settings', 'checkFailedVerifyRepositoryIsPublic'),
        install: displayText('settings', 'registrationUnconfirmedCheckPluginList'),
        remove: displayText('settings', 'removalUnconfirmedCheckRefreshedList'),
        checkUpdate: displayText('settings', 'updateCheckFailedCurrentVersionUnchanged'),
        update: displayText('settings', 'updateUnconfirmedCheckRefreshedVersion'),
        rollback: displayText('settings', 'restoreUnconfirmedCheckRefreshedVersion'),
        setEnabled: displayText('settings', 'enablementUnconfirmedCheckRefreshedPlugin'),
      }[action];
  }
}

type MarketSnapshot = {
  identity: string;
  plugins?: readonly NativeInstalledPlugin[];
  bundledVersions?: Readonly<Record<string, string>>;
  failure?: { cause: unknown; revision: number };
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
  listFailure?: CatalogueFailureKey,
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
                ...(ready &&
                  pluginApp(plugin.marketplaceEntryId)?.automatic && {
                    installationComplete: true,
                  }),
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
          failure: { cause, revision },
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
    if (paused || active?.failure || !active?.plugins) return;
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
    error: active?.failure && pluginError(active.failure.cause, 'list', listFailure),
    retrying: !!active?.failure && active.failure.revision !== revision,
    plugins: active?.plugins,
    bundledVersions: active?.bundledVersions,
    replace,
    applyToggle,
    include,
    refresh,
  };
}

export function mcpChangeLabel({ before, after }: NativePluginMcpChange) {
  const mode = {
    stdio: displayText('settings', 'localProcess'),
    'streamable-http': displayText('settings', 'remoteConnection'),
    sse: displayText('settings', 'remoteConnection'),
  };
  if (!after)
    return before
      ? displayText('settings', 'remove0', { 0: String(mode[before]) })
      : displayText('settings', 'runtimeSettingsChanged');
  if (before === after)
    return displayText('settings', 'item0SettingsChanged', { 0: String(mode[after]) });
  const transition = before
    ? displayText('settings', 'item0ChangedTo1', {
        0: String(mode[before]),
        1: String(mode[after]),
      })
    : displayText('settings', 'add0', { 0: String(mode[after]) });
  return after === 'stdio'
    ? displayText('settings', 'item0RunsAsYourLocalAccount', { 0: String(transition) })
    : transition;
}
