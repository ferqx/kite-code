import type { UserSkillCataloguePage } from '@kite-ai/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  NativeUserMcpFacts,
  NativeUserMcpOperation,
  NativeUserMcpSubmission,
} from './mcp-bridge';
import { agentPluginPreset, agentPluginPresets } from './native-agent-plugin-presets';
import type { NativeSettingsRequestPort } from './native-bridge';
import { nativeMarketCatalog } from './native-market-catalog';
import { mcpCatalogueSetup } from './native-mcp-catalogue-setup';
import { type McpLoginPrompt, NativeMcpLoginDialog } from './native-mcp-login-dialog';
import {
  checkPluginRegistration,
  pluginError,
  type RegistrationOutcome,
  useMarketCatalogue,
  usePluginProgress,
} from './native-plugin-catalogue';
import {
  type DescriptionLanguage,
  NativePluginStorefront,
  type PluginStoreDestination,
  type StorefrontEntry,
} from './native-plugin-storefront';
import type { NativeSettingsState } from './native-settings-bridge';
import { notifyNativeSkillMutation, watchNativeSkillMutations } from './native-skill-mutations';
import { readNativeSkillCatalogue } from './native-skills';
import {
  matchingMcp,
  mcpLoginRequired,
  mcpOperationFailure,
  pluginMcpLoginPrompts,
  waitForMcp,
} from './native-storefront-mcp';
import type { NativeInstalledPlugin } from './plugin-bridge';
import {
  installedSkillIdPrefix,
  isSkillMarketplaceUninstallSelection,
  type SkillMarketplaceSelection,
  type SkillMarketplaceUninstallSelection,
} from './skill-marketplace-contract';

type PluginPageState = Pick<
  NativeSettingsState,
  'generation' | 'storeId' | 'workspaceId' | 'pluginMcpSessionId'
>;

export function NativePluginsPage({
  bridge,
  state,
  settingsOpen,
  onOpenSettings,
  onTryExample,
  language,
}: {
  bridge: NativeSettingsRequestPort;
  state: PluginPageState;
  settingsOpen: boolean;
  onOpenSettings(destination: PluginStoreDestination, origin: HTMLElement): void;
  onTryExample?(text: string): void;
  language?: DescriptionLanguage;
}) {
  const { generation, storeId, workspaceId, pluginMcpSessionId } = state;
  const registered = useMarketCatalogue(bridge, generation, storeId, workspaceId, settingsOpen);
  const installation = usePluginProgress(bridge, generation, storeId, workspaceId);
  const [facts, setFacts] = useState<NativeUserMcpFacts>();
  const [skills, setSkills] = useState<UserSkillCataloguePage>();
  const [login, setLogin] = useState<{ scope: string; prompts: McpLoginPrompt[] }>();
  const skillsRead = useRef<AbortController>(undefined);
  const identity = useRef(registered.identity);
  identity.current = registered.identity;
  const loginScope = JSON.stringify([registered.identity, pluginMcpSessionId, settingsOpen]);
  const activeScope = useRef(loginScope);
  const mounted = useRef(false);
  activeScope.current = loginScope;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const readMcp = useCallback(
    async (publish = true) => {
      const original = identity.current;
      const result = await bridge.request({ method: 'settings.userMcp.read', generation });
      if (identity.current !== original) return;
      const observed =
        result &&
        'kind' in result &&
        result.kind === 'settings.userMcp' &&
        'storeId' in result &&
        'sources' in result &&
        result.storeId === storeId
          ? result
          : undefined;
      if (publish) setFacts(observed);
      return observed;
    },
    [bridge, generation, storeId],
  );
  useEffect(() => {
    if (!storeId || settingsOpen) return;
    let live = true;
    void readMcp().catch(() => {
      if (live) setFacts(undefined);
    });
    return () => {
      live = false;
    };
  }, [readMcp, settingsOpen, storeId]);
  const refreshSkills = useCallback(async () => {
    if (!storeId) return;
    const scope = { generation, storeId };
    const original = identity.current;
    skillsRead.current?.abort();
    const request = new AbortController();
    skillsRead.current = request;
    const { signal } = request;
    const isCurrent = () => !signal.aborted && original === identity.current;
    try {
      const page = await readNativeSkillCatalogue({ bridge, scope, signal, isCurrent });
      if (isCurrent()) setSkills(page);
    } catch {
      if (isCurrent()) setSkills(undefined);
    }
  }, [bridge, generation, storeId]);
  useEffect(() => {
    if (!storeId || settingsOpen) return;
    void refreshSkills();
    const unwatch = watchNativeSkillMutations(bridge, { generation, storeId }, () => {
      void refreshSkills();
    });
    return () => {
      skillsRead.current?.abort();
      unwatch();
    };
  }, [bridge, generation, refreshSkills, settingsOpen, storeId]);
  const isCurrent = () => mounted.current && activeScope.current === loginScope;
  function enqueueLogin(prompts: McpLoginPrompt[]) {
    if (!prompts.length || !isCurrent()) return;
    setLogin((prior) => {
      const queued = prior?.scope === loginScope ? prior.prompts : [];
      return {
        scope: loginScope,
        prompts: [
          ...queued,
          ...prompts.filter((prompt) => !queued.some(({ id }) => id === prompt.id)),
        ],
      };
    });
  }
  async function changeMcp(observed: NativeUserMcpFacts, operation: NativeUserMcpOperation) {
    if (!isCurrent()) return;
    const receipt = (
      result: Awaited<ReturnType<typeof bridge.request>>,
      id?: string,
    ): NativeUserMcpSubmission => {
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.userMcp.submission' ||
        !('commandId' in result) ||
        result.storeId !== storeId ||
        result.association !== 'current' ||
        result.operation.kind !== operation.kind ||
        (id && result.commandId !== id)
      )
        throw Error('暂时无法确认 MCP 配置操作。');
      return result;
    };
    return waitForMcp(
      receipt(
        await bridge.request({
          method: 'settings.userMcp.submit',
          generation,
          observationId: observed.observationId,
          operation,
        }),
      ),
      async (commandId) =>
        receipt(
          await bridge.request({ method: 'settings.userMcp.lookup', generation, commandId }),
          commandId,
        ),
      isCurrent,
    );
  }
  async function writableMcp() {
    const fresh = await readMcp(false);
    if (!isCurrent()) return;
    if (!fresh?.canWrite) throw Error('暂时无法读取当前 MCP 配置，请重试。');
    return fresh;
  }
  async function setUpMcp(
    add: NonNullable<ReturnType<typeof mcpCatalogueSetup>>,
    name: string,
    origin: HTMLElement,
  ) {
    try {
      await installMcp(add, name, origin);
    } finally {
      if (isCurrent()) await readMcp().catch(() => undefined);
    }
  }
  async function installMcp(
    add: NonNullable<ReturnType<typeof mcpCatalogueSetup>>,
    name: string,
    origin: HTMLElement,
  ) {
    let fresh = await writableMcp();
    if (!fresh) return;
    let [source, ambiguous] = matchingMcp(fresh, add);
    if (ambiguous) throw Error('此 MCP 有多条配置，请在设置中选择。');
    if (source?.transport === 'stdio') return;
    if (!source) {
      const result = await changeMcp(fresh, add);
      if (!result) return;
      fresh = await writableMcp();
      if (!fresh) return;
      [source] = matchingMcp(fresh, add);
      if (add.entry.type === 'stdio' && result.phase !== 'completed')
        throw Error(mcpOperationFailure(result, add));
      if (!source && result.phase !== 'completed') throw Error(mcpOperationFailure(result, add));
      if (!source) throw Error('暂时无法确认已添加的 MCP，请刷新后重试。');
    }
    if (!source.enabled || source.connection.state === 'ready') return;
    const serverId = source.id;
    const connect = { kind: 'connect', serverId } as const;
    const connectAndRead = async (observed: NativeUserMcpFacts) => {
      const result = await changeMcp(observed, connect);
      const current = isCurrent() ? await writableMcp() : undefined;
      return { result, current, source: current?.sources.find(({ id }) => id === serverId) };
    };
    let reauthenticate = false;
    const needsLogin = (item: typeof source | undefined) =>
      item?.transport === 'http' &&
      item.authentication.loginAllowed &&
      (reauthenticate || item.authentication.status !== 'present');
    if (!needsLogin(source)) {
      const connected = await connectAndRead(fresh);
      if (!connected.result || connected.result.phase === 'completed') return;
      reauthenticate = connected.result.error === 'mcp_oauth_reauth_required';
      if (!mcpLoginRequired(connected.result.error) || !needsLogin(connected.source))
        throw Error(
          `已添加 MCP。${mcpOperationFailure(connected.result, connect, connected.source)}`,
        );
    }
    if (!isCurrent()) return;
    enqueueLogin([
      {
        id: serverId,
        name,
        origin:
          origin
            .closest('.kite-storefront-row')
            ?.querySelector<HTMLElement>('.kite-storefront-entry') ?? origin,
        async login() {
          const observed = await writableMcp();
          if (!observed) return;
          const item = observed.sources.find(({ id }) => id === serverId);
          if (!item || (!needsLogin(item) && item.authentication.status !== 'present'))
            throw Error('此 MCP 的登录状态已变化，请在设置中查看。');
          if (needsLogin(item)) {
            const operation = { kind: 'login', serverId } as const;
            const reply = await changeMcp(observed, operation);
            if (!reply) return;
            if (reply.phase !== 'completed')
              throw Error(mcpOperationFailure(reply, operation, item));
            reauthenticate = false;
          }
          const latest = await writableMcp();
          if (!latest) return;
          const connected = await connectAndRead(latest);
          if (connected.result && connected.result.phase !== 'completed')
            throw Error(mcpOperationFailure(connected.result, connect, connected.source));
          if (isCurrent()) setFacts(connected.current);
        },
      },
    ]);
  }
  async function removeMcp(serverId: string) {
    const fresh = await writableMcp();
    if (!fresh?.sources.some(({ id }) => id === serverId)) return;
    const operation = { kind: 'remove', serverId } as const;
    try {
      const result = await changeMcp(fresh, operation);
      if (result && result.phase !== 'completed')
        throw Error(mcpOperationFailure(result, operation));
    } finally {
      if (isCurrent()) await readMcp().catch(() => undefined);
    }
  }
  async function changeSkill(
    operation:
      | { kind: 'install'; selection: SkillMarketplaceSelection }
      | { kind: 'uninstall'; selection: SkillMarketplaceUninstallSelection },
  ) {
    if (!storeId) throw Error('暂时无法读取当前技能配置。');
    try {
      const result =
        operation.kind === 'install'
          ? await bridge.request({
              method: 'settings.skills.install',
              generation,
              selection: operation.selection,
            })
          : await bridge.request({
              method: 'settings.skills.uninstall',
              generation,
              selection: operation.selection,
            });
      if (
        !result ||
        !('kind' in result) ||
        !('result' in result) ||
        (operation.kind === 'install'
          ? result.kind !== 'settings.skills.install' ||
            result.result.name !== operation.selection.skillId
          : result.kind !== 'settings.skills.uninstall' ||
            result.result.skillId !== operation.selection.skillId)
      )
        throw Error('skill_result_unavailable');
    } catch (error) {
      const reason = (error as Error)?.message;
      if (reason === 'skill_marketplace_snapshot_unavailable')
        throw Error('下载源没有提供此技能的完整安装包。');
      if (reason === 'skill_marketplace_version_changed')
        throw Error('技能内容已变更，请重新打开菜单后再删除。');
      throw Error(
        operation.kind === 'install'
          ? '无法安装技能，请检查网络后重试。'
          : '无法删除技能，请重试。',
      );
    } finally {
      await refreshSkills();
      notifyNativeSkillMutation(bridge, { generation, storeId });
    }
  }
  const entries = [
    ...agentPluginPresets.map(
      (preset): StorefrontEntry => ({
        id: `agent-plugin:${preset.id}`,
        kind: 'plugin',
        work: preset.category,
        name: preset.name,
        description: preset.description,
        source: { name: preset.repository, url: `https://github.com/${preset.repository}` },
        setupNote: preset.setup,
        agentPluginPreset: preset.id,
      }),
    ),
    ...nativeMarketCatalog.flatMap((entry): StorefrontEntry[] => {
      const action = entry.action;
      if (entry.kind === 'mcp') {
        const add = mcpCatalogueSetup(entry);
        if (!add) return [];
        const [source, ambiguous] = matchingMcp(facts, add);
        const resume =
          source?.transport === 'http' && source.enabled && source.connection.state !== 'ready';
        return [
          {
            ...entry,
            remove:
              source && !ambiguous && facts?.canWrite ? () => removeMcp(source.id) : undefined,
            install:
              !ambiguous && facts?.canWrite && (!source || resume)
                ? (origin) => setUpMcp(add, entry.name, origin)
                : undefined,
            sourceId: ambiguous ? undefined : source?.id,
            installLabel: resume
              ? source.authentication.loginAllowed && source.authentication.status !== 'present'
                ? '登录 MCP'
                : '连接 MCP'
              : undefined,
          },
        ];
      }
      if (entry.kind === 'plugin') return [entry];
      if (action?.kind !== 'skill') return [];
      if (skills?.availability !== 'available') return [entry];
      const installed = skills.entries.find(
        ({ id }) => id === installedSkillIdPrefix + action.selection.skillId,
      );
      const selection = { skillId: installed?.id, skillVersion: installed?.version };
      return [
        {
          ...entry,
          remove:
            installed?.source?.scope === 'user' &&
            installed.source.origin === '.kite-code' &&
            isSkillMarketplaceUninstallSelection(selection)
              ? () => changeSkill({ kind: 'uninstall', selection })
              : undefined,
          install: !installed
            ? () => changeSkill({ kind: 'install', selection: action.selection })
            : undefined,
        },
      ];
    }),
  ];
  const installPreset = async (
    presetId: string,
    checkOnly: boolean,
  ): Promise<RegistrationOutcome> => {
    const preset = agentPluginPreset(presetId);
    if (!storeId || !preset) return { state: 'failed', message: '暂时无法安装此插件。' };
    const scope = { generation, expectedStoreId: storeId, workspaceId };
    const confirm = async (error?: unknown) => {
      const result = await checkPluginRegistration(bridge, scope, preset.repository, { error });
      if (result.state === 'installed') registered.include(result.plugin);
      return result;
    };
    if (checkOnly) return confirm();
    const progressId = installation.start({ phase: 'fetch' });
    try {
      const result = await bridge.request({
        method: 'settings.plugins.installPreset',
        ...scope,
        presetId,
        progressId,
      });
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.list' ||
        !('plugins' in result)
      )
        throw Error('plugin_install_result_unavailable');
      const plugin = result.plugins.find(
        ({ source }) => source.toLowerCase() === preset.repository.toLowerCase(),
      );
      if (!plugin) throw Error('plugin_install_result_unavailable');
      registered.replace(result.plugins);
      return { state: 'installed', plugin };
    } catch (error) {
      installation.checking(progressId);
      return await confirm(error);
    } finally {
      installation.finish(progressId);
    }
  };
  async function checkPluginLogin(
    plugin: NativeInstalledPlugin,
    origin: HTMLElement,
    onConnectionFailure: (message: string) => void,
  ) {
    if (!storeId || !workspaceId || !pluginMcpSessionId || !isCurrent()) return;
    const prompts = await pluginMcpLoginPrompts(
      bridge,
      { generation, expectedStoreId: storeId, workspaceId, sessionId: pluginMcpSessionId },
      plugin,
      origin,
      isCurrent,
      { onConnectionFailure },
    );
    enqueueLogin(prompts);
  }
  async function removePlugin(plugin: NativeInstalledPlugin) {
    if (!storeId) throw Error('暂时无法读取当前插件配置。');
    try {
      const result = await bridge.request({
        method: 'settings.plugins.remove',
        generation,
        expectedStoreId: storeId,
        workspaceId,
        pluginId: plugin.pluginId,
      });
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.list' ||
        !('plugins' in result) ||
        result.plugins.some(({ pluginId }) => pluginId === plugin.pluginId)
      )
        throw Error('plugin_remove_result_unavailable');
      registered.replace(result.plugins);
    } catch (error) {
      registered.refresh();
      throw Error(pluginError(error, 'remove'));
    }
  }
  const prompt = login?.scope === loginScope ? login.prompts[0] : undefined;
  return (
    <>
      <NativePluginStorefront
        entries={entries}
        registeredPlugins={registered.plugins}
        registeredError={registered.error}
        onRetryRegistered={registered.refresh}
        onInstallPreset={installPreset}
        onCheckPluginLogin={checkPluginLogin}
        onRemoveRegistered={removePlugin}
        installationProgress={installation.progress}
        catalogueScope={registered.identity}
        descriptionLanguage={language}
        available={!!storeId}
        onOpenSettings={onOpenSettings}
        onTryExample={onTryExample}
      />
      {prompt && (
        <NativeMcpLoginDialog
          key={prompt.id}
          prompt={prompt}
          onClose={() =>
            setLogin((prior) =>
              prior?.scope === loginScope && prior.prompts[0] === prompt
                ? { scope: loginScope, prompts: prior.prompts.slice(1) }
                : prior,
            )
          }
        />
      )}
    </>
  );
}
