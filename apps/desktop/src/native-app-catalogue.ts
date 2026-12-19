import { pluginApp } from '@kite-ai/plugins';
import {
  addPromptReference,
  inlineCapabilityText,
  joinPromptReferences,
} from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { checkPluginRegistration, pluginError } from './native-plugin-catalogue';
import type { NativeInstalledPlugin } from './plugin-bridge';

export function appVersionLabel(installed?: string, bundled?: string) {
  if (installed && bundled && installed !== bundled)
    return displayText('activity', 'installedBuiltInVersion', [installed, bundled]);
  const version = installed ?? bundled;
  return version && `v${version}`;
}

export const appStatusLabels = {
  get disabled() {
    return displayText('activity', 'disabled');
  },
  get unavailable() {
    return displayText('activity', 'unavailable');
  },
  get installed() {
    return displayText('activity', 'installed');
  },
  get authorized() {
    return displayText('activity', 'authorized');
  },
  get token() {
    return displayText('activity', 'tokenSaved');
  },
  get reauth() {
    return displayText('activity', 'reauthorizationRequired');
  },
  get pending() {
    return displayText('activity', 'appCatalogueAuthorizing');
  },
  get unknown() {
    return displayText('activity', 'statusUnconfirmed');
  },
  get connected() {
    return displayText('activity', 'connected');
  },
  get disconnected() {
    return displayText('activity', 'awaitingConnection');
  },
} as const;

export type AppStatus = keyof typeof appStatusLabels;

export function appStatus(plugin: NativeInstalledPlugin): AppStatus {
  const service = plugin.mcp[0];
  if (!plugin.enabled || (service && plugin.disabledComponents?.mcp?.includes(service.name)))
    return 'disabled';
  if (!service?.available || !service.serverId) return 'unavailable';
  if (plugin.account === 'unavailable') return 'unknown';
  if (plugin.account === 'pending' || plugin.account === 'reauth') return plugin.account;
  if (plugin.account === 'missing') return 'disconnected';
  if (plugin.account === 'authorized' && !service.ready) {
    const mode = pluginApp(plugin.marketplaceEntryId)?.connectionForm?.mode;
    if (mode === 'none') return plugin.installationComplete ? 'installed' : 'disconnected';
    return service.registryCredential ? 'token' : 'authorized';
  }
  if (service.ready === undefined)
    return plugin.installationComplete ? 'installed' : 'disconnected';
  return service.ready ? 'connected' : 'disconnected';
}

export function appHasAccount(status: AppStatus | undefined) {
  return status === 'connected' || status === 'authorized' || status === 'token';
}

export function trialDraft(plugin: NativeInstalledPlugin) {
  const example = pluginApp(plugin.marketplaceEntryId)?.examples[0]?.text;
  // A draft can reference an authorized account without a selected workspace.
  if (!example || !plugin.installationComplete || !appHasAccount(appStatus(plugin))) return;
  const reference = { kind: 'plugin', id: plugin.pluginId, name: plugin.manifest.name } as const;
  const references = addPromptReference([], reference);
  if (!references) return;
  return joinPromptReferences(`${inlineCapabilityText(reference)} ${example}`, references);
}

type InstallScope = {
  generation: number;
  storeId?: string;
};
export function appSignIn(plugin: NativeInstalledPlugin) {
  const app = pluginApp(plugin.marketplaceEntryId);
  if (!app || app.personalToken || !plugin.enabled) return;
  return { revision: plugin.revision };
}
type Failure = { entryId: string; message: string; checkRevision?: string };

// Publication may outlive a view. Reconcile an uncertain write by its original identity.
export function useAppInstall(bridge: NativeSettingsRequestPort, context: InstallScope) {
  const { generation, storeId } = context;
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
  }, [generation, storeId]);
  async function install(entryId: string, signal?: AbortSignal) {
    const app = pluginApp(entryId);
    if (!storeId || !app || flight.current) return;
    const token = Symbol();
    flight.current = token;
    const current = () => flight.current === token;
    const scope = { generation, expectedStoreId: storeId };
    setBusy(entryId);
    setFailure(undefined);
    let revision = unresolved.current.get(entryId);
    const retire = () => {
      if (!current()) return;
      // A dispatched registration may have committed. Reconcile it before retrying.
      if (revision) unresolved.current.set(entryId, revision);
      flight.current = undefined;
      setBusy(undefined);
    };
    signal?.addEventListener('abort', retire, { once: true });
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
            !!preview.inspection.mcp[0]?.registryCredential !== !!app.personalToken ||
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
            if (installed) return { plugin: installed, signIn: appSignIn(installed) };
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
      signal?.removeEventListener('abort', retire);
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
