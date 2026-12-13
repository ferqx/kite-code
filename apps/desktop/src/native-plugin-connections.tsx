import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  PluginIdentity,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useLayoutEffect, useRef } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { useMarketCatalogue } from './native-plugin-catalogue';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { StoreIcon } from './native-plugin-storefront';
import type { NativePluginDialogTarget, NativeSettingsState } from './native-settings-bridge';
import { pluginApp } from './plugin-apps';
import './native-plugin-connections.css';

type ConnectionScope = Pick<
  NativeSettingsState,
  'generation' | 'storeId' | 'workspaceId' | 'pluginMcpSessionId'
>;
export type PluginConnectionRequest = {
  pluginId: string;
  insert(): boolean;
  scope: ConnectionScope;
};

export function pluginSession({
  generation,
  storeId,
  workspaceId,
  pluginMcpSessionId,
}: ConnectionScope): PluginSession | undefined {
  return storeId && workspaceId && pluginMcpSessionId
    ? { generation, expectedStoreId: storeId, workspaceId, sessionId: pluginMcpSessionId }
    : undefined;
}

// Hosted in the native settings modal so the same dialog covers Browser and Office views.
export function NativePluginConnectionDialog({
  target,
  scope,
  bridge,
  onClose,
  onReturnToSession,
  onUse,
}: {
  target: NativePluginDialogTarget;
  scope: ConnectionScope;
  bridge: NativeSettingsRequestPort;
  onClose(): void;
  onReturnToSession(session: PluginSession): void;
  onUse?(session: PluginSession): void;
}) {
  const original = useRef(scope).current;
  const stale =
    scope.generation !== original.generation ||
    scope.storeId !== original.storeId ||
    scope.workspaceId !== original.workspaceId ||
    scope.pluginMcpSessionId !== original.pluginMcpSessionId;
  const session = pluginSession(original);
  const catalogue = useMarketCatalogue(bridge, original, stale);
  const plugin = catalogue.plugins?.find((item) => item.pluginId === target.id);
  const app = pluginApp(plugin?.marketplaceEntryId);
  const name = plugin?.manifest.name ?? '连接插件';
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);
  if (stale) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="kite-client kite-connection-dialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          close.current?.focus();
        }}
      >
        <header className="kite-connection-heading">
          {(app || plugin) && (
            <PluginIdentity id={plugin?.marketplaceEntryId ?? target.id} name={name} />
          )}
          <div className="kite-connection-identity">
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription className="plugin-detail-description">
              {app?.description || plugin?.manifest.description || '插件详情'}
            </DialogDescription>
          </div>
          <Button
            ref={close}
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="关闭"
            onClick={onClose}
          >
            <StoreIcon name="X" size={17} />
          </Button>
        </header>
        <div className="plugin-connect-quick">
          {catalogue.error ? (
            <div role="alert">
              {catalogue.error}{' '}
              <Button variant="ghost" onClick={catalogue.refresh}>
                重试
              </Button>
            </div>
          ) : !catalogue.plugins ? (
            <Spinner aria-label="读取插件" />
          ) : !plugin?.enabled ||
            !plugin.mcp.some(
              (server) =>
                server.available &&
                server.serverId &&
                !plugin.disabledComponents?.mcp?.includes(server.name),
            ) ? (
            <p role="status">此插件或服务已停用或移除。</p>
          ) : (
            <NativePluginMcpSettings
              key={plugin.pluginId + plugin.revision}
              plugin={plugin}
              appName={app?.name}
              profile={
                original.storeId
                  ? { generation: original.generation, expectedStoreId: original.storeId }
                  : undefined
              }
              session={session}
              bridge={bridge}
              onConnectionChange={catalogue.refresh}
              needsSessionConnection={plugin.sessionConnected === false && !!plugin.mcp[0]?.ready}
              onReturnToSession={() => session && onReturnToSession(session)}
              onUse={onUse && session ? () => onUse(session) : undefined}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
