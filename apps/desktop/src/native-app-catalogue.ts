import {
  addPromptReference,
  inlineCapabilityText,
  joinPromptReferences,
} from '@kite-ai/ui/desktop';
import { useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { checkPluginRegistration, pluginError } from './native-plugin-catalogue';
import { pluginApp } from './plugin-apps';
import type { NativeInstalledPlugin } from './plugin-bridge';

export function appVersionLabel(installed?: string, bundled?: string) {
  if (installed && bundled && installed !== bundled)
    return `已安装 ${installed} · 内置版本 ${bundled}`;
  const version = installed ?? bundled;
  return version && `插件版本 ${version}`;
}

export const appStatusLabels = {
  disabled: '已停用',
  unavailable: '暂不可用',
  installed: '已安装',
  connected: '已连接',
  disconnected: '待连接',
} as const;

export type AppStatus = keyof typeof appStatusLabels;

export function appStatus(plugin: NativeInstalledPlugin): AppStatus {
  const service = plugin.mcp[0];
  if (!plugin.enabled || (service && plugin.disabledComponents?.mcp?.includes(service.name)))
    return 'disabled';
  if (!service?.available || !service.serverId) return 'unavailable';
  if (service.ready === undefined) return 'installed';
  return service.ready ? 'connected' : 'disconnected';
}

export function trialDraft(plugin: NativeInstalledPlugin) {
  const example = pluginApp(plugin.marketplaceEntryId)?.example;
  if (!example || appStatus(plugin) !== 'connected') return;
  const reference = { kind: 'plugin', id: plugin.pluginId, name: plugin.manifest.name } as const;
  const references = addPromptReference([], reference);
  if (!references) return;
  return joinPromptReferences(`${inlineCapabilityText(reference)} ${example}`, references);
}

type InstallScope = {
  generation: number;
  storeId?: string;
  workspaceId?: string;
  pluginMcpSessionId?: string;
};
export function appSignIn(plugin: NativeInstalledPlugin, scope: InstallScope) {
  const app = pluginApp(plugin.marketplaceEntryId);
  if (!app || app.bearer || !scope.pluginMcpSessionId || !scope.workspaceId || !plugin.enabled)
    return;
  return { sessionId: scope.pluginMcpSessionId, revision: plugin.revision };
}
type Failure = { entryId: string; message: string; checkRevision?: string };

// Publication may outlive a view. Reconcile an uncertain write by its original identity.
export function useAppInstall(bridge: NativeSettingsRequestPort, context: InstallScope) {
  const { generation, storeId, workspaceId, pluginMcpSessionId } = context;
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<Failure>();
  const flight = useRef<symbol | undefined>(undefined);
  const unresolved = useRef(new Map<string, string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: Scope changes retire the previous installation and its check tokens.
  useLayoutEffect(() => {
    setFailure(undefined);
    unresolved.current.clear();
    setBusy(undefined);
    return () => {
      flight.current = undefined;
    };
  }, [generation, storeId, workspaceId, pluginMcpSessionId]);
  async function install(entryId: string) {
    const app = pluginApp(entryId);
    if (!storeId || !app || flight.current) return;
    const token = Symbol();
    flight.current = token;
    const current = () => flight.current === token;
    const scope = { generation, expectedStoreId: storeId, workspaceId };
    setBusy(entryId);
    setFailure(undefined);
    let revision = unresolved.current.get(entryId);
    let cause: unknown;
    try {
      if (!revision) {
        try {
          const preview = await bridge.request({
            method: 'settings.plugins.marketplace.inspect',
            ...scope,
            entryId,
          });
          if (!current()) return;
          if (
            !preview ||
            !('inspection' in preview) ||
            preview.kind !== 'settings.plugins.inspection' ||
            !preview.inspection.manifest.version ||
            preview.inspection.mcp.length !== 1 ||
            `kite-apps:${preview.inspection.mcp[0]?.name}` !== app.entryId ||
            !!preview.inspection.mcp[0]?.registryCredential !== !!app.bearer ||
            !preview.inspection.marketplaceInstallable
          )
            throw Error('plugin_inspection_expired');
          revision = preview.inspection.revision;
          const reply = await bridge.request({
            method: 'settings.plugins.install',
            ...scope,
            inspectionId: preview.inspection.inspectionId,
          });
          if (!current()) return;
          if (reply && 'plugins' in reply && reply.kind === 'settings.plugins.list') {
            const installed = reply.plugins.find(
              (item) => item.marketplaceEntryId === entryId && item.revision === revision,
            );
            if (installed) return { plugin: installed, signIn: appSignIn(installed, context) };
          }
        } catch (error) {
          cause = error;
        }
      }
      if (!current()) return;
      if (!revision) {
        setFailure({ entryId, message: pluginError(cause, 'install') });
        return;
      }
      const result = await checkPluginRegistration(bridge, scope, '', {
        marketplaceEntryId: entryId,
        revision,
        error: cause,
      });
      if (!current()) return;
      if (result.state !== 'unknown') unresolved.current.delete(entryId);
      else unresolved.current.set(entryId, revision);
      // Checking an uncertain publication never grants a new login intent.
      if (result.state === 'installed') return { plugin: result.plugin, signIn: undefined };
      setFailure({
        entryId,
        message: result.message,
        checkRevision: result.state === 'unknown' ? revision : undefined,
      });
      return undefined;
    } finally {
      if (current()) {
        flight.current = undefined;
        setBusy(undefined);
      }
    }
  }
  return {
    busy,
    failure,
    install,
    needsCheck: (entryId: string) => unresolved.current.has(entryId),
  };
}
