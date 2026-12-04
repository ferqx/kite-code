import type { UserSkillCataloguePage } from '@kite-ai/client';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type {
  NativeUserMcpFacts,
  NativeUserMcpOperation,
  NativeUserMcpSubmission,
} from './mcp-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { useNativeErrorFeedback } from './native-error-feedback';
import { nativeMarketCatalog } from './native-market-catalog';
import { mcpCatalogueSetup } from './native-mcp-catalogue-setup';
import { type McpLoginPrompt, NativeMcpLoginDialog } from './native-mcp-login-dialog';
import { NativeToast } from './native-message';
import { pluginError, removePluginAndData, useMarketCatalogue } from './native-plugin-catalogue';
import {
  type NativeMarketplaceBrowseState,
  NativePluginMarketplace,
} from './native-plugin-marketplace';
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
  waitForMcp,
} from './native-storefront-mcp';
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
  registrationRevision,
  onOpenSettings,
  onTryExample,
  language,
  marketplaceBrowse,
  focusSearchOnBrowse,
}: {
  bridge: NativeSettingsRequestPort;
  state: PluginPageState;
  settingsOpen: boolean;
  registrationRevision?: number;
  onOpenSettings(destination: PluginStoreDestination, origin: HTMLElement): void;
  onTryExample?(text: string): void;
  language?: DescriptionLanguage;
  marketplaceBrowse?: RefObject<NativeMarketplaceBrowseState | undefined>;
  focusSearchOnBrowse?: RefObject<boolean>;
}) {
  const { generation, storeId, workspaceId, pluginMcpSessionId } = state;
  const [legacyMarketplace, setLegacyMarketplace] = useState(false);
  const [removingPluginId, setRemovingPluginId] = useState<string>();
  const registered = useMarketCatalogue(
    bridge,
    generation,
    storeId,
    workspaceId,
    settingsOpen || legacyMarketplace || !!removingPluginId,
    registrationRevision,
  );
  const removalFeedback = useNativeErrorFeedback(registered.identity);
  const removalFlight = useRef(false);
  const localMarketplaceBrowse = useRef<NativeMarketplaceBrowseState>(undefined);
  const noMarketplace = useCallback(() => setLegacyMarketplace(true), []);
  const [facts, setFacts] = useState<NativeUserMcpFacts>();
  const [skills, setSkills] = useState<UserSkillCataloguePage>();
  const [login, setLogin] = useState<{ scope: string; prompts: McpLoginPrompt[] }>();
  const skillsRead = useRef<AbortController>(undefined);
  const identity = useRef(registered.identity);
  identity.current = registered.identity;
  const profileIdentity = JSON.stringify([generation, storeId]);
  const activeProfile = useRef(profileIdentity);
  activeProfile.current = profileIdentity;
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
  async function removePlugin(pluginId: string) {
    if (
      !storeId ||
      settingsOpen ||
      removalFlight.current ||
      !registered.plugins?.some((plugin) => plugin.pluginId === pluginId)
    )
      return;
    removalFlight.current = true;
    removalFeedback.report();
    setRemovingPluginId(pluginId);
    const scope = { generation, expectedStoreId: storeId, workspaceId };
    const current = () => mounted.current && identity.current === registered.identity;
    try {
      const result = await removePluginAndData(bridge, scope, pluginId);
      if (current()) registered.replace(result.plugins);
    } catch (error) {
      if (current()) {
        registered.refresh();
        removalFeedback.report(pluginError(error, 'remove'));
      }
    } finally {
      removalFlight.current = false;
      if (mounted.current) setRemovingPluginId(undefined);
    }
  }
  const readMcp = useCallback(
    async (publish = true) => {
      const result = await bridge.request({ method: 'settings.userMcp.read', generation });
      if (!mounted.current || activeProfile.current !== profileIdentity) return;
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
    [bridge, generation, profileIdentity, storeId],
  );
  useEffect(() => {
    if (!storeId || settingsOpen || !legacyMarketplace) return;
    let live = true;
    void readMcp().catch(() => {
      if (live) setFacts(undefined);
    });
    return () => {
      live = false;
    };
  }, [legacyMarketplace, readMcp, settingsOpen, storeId]);
  const refreshSkills = useCallback(async () => {
    if (!storeId) return;
    const scope = { generation, storeId };
    skillsRead.current?.abort();
    const request = new AbortController();
    skillsRead.current = request;
    const { signal } = request;
    const isCurrent = () =>
      !signal.aborted && mounted.current && activeProfile.current === profileIdentity;
    try {
      const page = await readNativeSkillCatalogue({ bridge, scope, signal, isCurrent });
      if (isCurrent()) setSkills(page);
    } catch {
      if (isCurrent()) setSkills(undefined);
    }
  }, [bridge, generation, profileIdentity, storeId]);
  useEffect(() => {
    if (!storeId || settingsOpen || !legacyMarketplace) return;
    void refreshSkills();
    const unwatch = watchNativeSkillMutations(bridge, { generation, storeId }, () => {
      void refreshSkills();
    });
    return () => {
      skillsRead.current?.abort();
      unwatch();
    };
  }, [bridge, generation, legacyMarketplace, refreshSkills, settingsOpen, storeId]);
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
  const entries = nativeMarketCatalog.flatMap((entry): StorefrontEntry[] => {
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
          remove: source && !ambiguous && facts?.canWrite ? () => removeMcp(source.id) : undefined,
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
  });
  const prompt = login?.scope === loginScope ? login.prompts[0] : undefined;
  const storefrontProps = {
    descriptionLanguage: language,
    available: !!storeId,
    onOpenSettings,
    onTryExample,
  };
  return (
    <>
      {!storeId || legacyMarketplace ? (
        <NativePluginStorefront
          entries={entries}
          paused={settingsOpen}
          focusSearchOnBrowse={focusSearchOnBrowse}
          {...storefrontProps}
        />
      ) : (
        <NativePluginMarketplace
          key={JSON.stringify([generation, storeId])}
          bridge={bridge}
          generation={generation}
          storeId={storeId}
          workspaceId={workspaceId}
          scopeIdentity={registered.identity}
          paused={settingsOpen}
          installed={registered.plugins}
          installedError={registered.error}
          onRetryInstalled={registered.refresh}
          onInstalled={registered.include}
          removingPluginId={removingPluginId}
          onRemovePlugin={removePlugin}
          onOpenSettings={onOpenSettings}
          onTryExample={onTryExample}
          browse={marketplaceBrowse ?? localMarketplaceBrowse}
          focusSearchOnBrowse={focusSearchOnBrowse}
          onUnavailable={noMarketplace}
        />
      )}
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
      <NativeToast message={removalFeedback.message} onDismiss={removalFeedback.dismiss} />
    </>
  );
}
