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
import { appStatus, appVersionLabel, useAppInstall } from './native-app-catalogue';
import type { NativeSettingsRequestPort } from './native-bridge';
import { useMarketCatalogue } from './native-plugin-catalogue';
import { PluginContents, usePluginContentsState } from './native-plugin-contents';
import { NativePluginMcpSettings, type PluginSession } from './native-plugin-mcp-settings';
import { PluginExamples } from './native-plugin-reading';
import { StoreIcon } from './native-plugin-storefront';
import type { NativePluginDialogTarget, NativeSettingsState } from './native-settings-bridge';
import { pluginApp } from './plugin-apps';
import type { NativeInstalledPlugin } from './plugin-bridge';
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

export function AppConnectionPanel({
  plugin,
  profile,
  session,
  bridge,
  onReturnToSession,
  onConnectionChange,
  takeSignIn,
  needsSessionConnection,
  accountCheck,
  onUse,
}: {
  plugin: NativeInstalledPlugin;
  session?: PluginSession;
  profile?: Pick<PluginSession, 'generation' | 'expectedStoreId'>;
  bridge: NativeSettingsRequestPort;
  onReturnToSession(): void;
  onConnectionChange?: ReturnType<typeof usePluginContentsState>['onConnectionChange'];
  takeSignIn?(): HTMLElement | undefined;
  needsSessionConnection?: boolean;
  accountCheck?: number;
  onUse?(): void;
}) {
  const app = pluginApp(plugin.marketplaceEntryId);
  const status = appStatus(plugin);
  if (app && (status === 'disabled' || status === 'unavailable'))
    return (
      <p className="plugin-settings-detail-note">
        {status === 'disabled'
          ? '此插件已停用。请在插件设置中启用插件或对应的 MCP 服务。'
          : '当前版本的服务不可用，请在插件设置中检查更新。'}
      </p>
    );
  return (
    <NativePluginMcpSettings
      key={plugin.pluginId + plugin.revision}
      bridge={bridge}
      plugin={plugin}
      profile={profile}
      session={session}
      appName={app ? plugin.manifest.name : undefined}
      onUse={onUse}
      onConnectionChange={onConnectionChange}
      needsSessionConnection={needsSessionConnection}
      accountCheck={accountCheck}
      takeSignIn={takeSignIn}
      onReturnToSession={onReturnToSession}
    />
  );
}

// Hosted in the native settings modal so the same dialog covers Browser and Office views.
export function NativePluginConnectionDialog({
  target,
  scope,
  bridge,
  onClose,
  onManage,
  onReturnToSession,
  onUse,
}: {
  target: NativePluginDialogTarget;
  scope: ConnectionScope;
  bridge: NativeSettingsRequestPort;
  onClose(): void;
  onManage(pluginId: string): void;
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
  const installation = useAppInstall(bridge, original);
  const signIn = useRef(target.kind === 'app' ? target.signIn : undefined);
  const fromPrompt = target.kind === 'connect';
  const plugin = catalogue.plugins?.find((item) =>
    target.kind === 'app' ? item.marketplaceEntryId === target.id : item.pluginId === target.id,
  );
  const app = pluginApp(target.kind === 'app' ? target.id : plugin?.marketplaceEntryId);
  const contents = usePluginContentsState(plugin, session, catalogue);
  const version = appVersionLabel(
    plugin?.manifest.version,
    app && catalogue.bundledVersions?.[app.entryId],
  );
  const name = plugin?.manifest.name ?? app?.name ?? (fromPrompt ? '连接插件' : '插件详情');
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);
  if (stale) return null;
  const readyToInstall = !fromPrompt && app && !plugin && catalogue.plugins && !catalogue.error;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={
          fromPrompt
            ? 'kite-client kite-connection-dialog'
            : 'kite-client kite-connection-dialog plugin-detail-page'
        }
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          close.current?.focus();
        }}
      >
        {!fromPrompt && (
          <div className="plugin-detail-nav">
            <button type="button" onClick={onClose} aria-label="返回插件">
              插件
            </button>
            <StoreIcon name="ChevronRight" size={14} />
            <span>{name}</span>
            <Button
              ref={close}
              variant="ghost"
              size="icon-sm"
              type="button"
              aria-label="关闭"
              onClick={onClose}
            >
              <StoreIcon name="X" size={17} />
            </Button>
          </div>
        )}
        <div className={fromPrompt ? 'plugin-connect-quick' : 'plugin-detail-body'}>
          <header className="kite-connection-heading">
            {(app || plugin) && (
              <PluginIdentity id={plugin?.marketplaceEntryId ?? target.id} name={name} />
            )}
            <div className="kite-connection-identity">
              <DialogTitle>{name}</DialogTitle>
              <div className="plugin-identity-meta">
                {app && !fromPrompt && <span>Kite 内置 · {app.category}</span>}
                {!app && plugin?.manifest.author?.name && (
                  <span>{plugin.manifest.author.name}</span>
                )}
                {version && <span>{version}</span>}
              </div>
            </div>
            {!fromPrompt && plugin && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onManage(plugin.pluginId)}
              >
                管理
              </Button>
            )}
            {readyToInstall && (
              <Button
                type="button"
                className="primary"
                size="sm"
                disabled={!!installation.busy}
                onClick={async () => {
                  const installed = await installation.install(target.id);
                  if (installed) {
                    signIn.current = installed.signIn;
                    catalogue.include(installed.plugin);
                  }
                }}
              >
                {!installation.busy && <StoreIcon name="Plus" size={16} />}
                {installation.busy
                  ? '安装中'
                  : installation.failure?.checkRevision
                    ? '核对安装结果'
                    : '安装插件'}
              </Button>
            )}
            {fromPrompt && (
              <Button
                ref={close}
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="关闭"
                onClick={onClose}
              >
                <StoreIcon name="X" size={16} />
              </Button>
            )}
          </header>
          {!fromPrompt && app && !plugin && <PluginExamples app={app} />}
          <DialogDescription className="plugin-detail-description">
            {app?.description ||
              plugin?.manifest.description ||
              (fromPrompt ? '管理当前工作区的插件连接。' : '查看此插件提供的工具和技能。')}
          </DialogDescription>
          {catalogue.error ? (
            <div role="alert">
              {catalogue.error}{' '}
              <Button variant="ghost" onClick={catalogue.refresh}>
                重试
              </Button>
            </div>
          ) : !catalogue.plugins ? (
            <Spinner aria-label="读取插件" />
          ) : readyToInstall ? (
            <p className="plugin-connection-hint">
              {app.bearer
                ? '安装后，使用 GitHub 个人访问令牌连接。请仅授予需要的仓库和权限。'
                : '点击「安装插件」后，将打开系统默认浏览器。授权适用于所有工作区。'}
            </p>
          ) : !plugin ||
            (fromPrompt &&
              (!plugin.enabled ||
                !plugin.mcp.some(
                  (server) =>
                    server.available &&
                    server.serverId &&
                    !plugin.disabledComponents?.mcp?.includes(server.name),
                ))) ? (
            <p role="status">此插件或服务已停用或移除。</p>
          ) : (
            <AppConnectionPanel
              plugin={plugin}
              profile={
                original.storeId
                  ? { generation: original.generation, expectedStoreId: original.storeId }
                  : undefined
              }
              session={session}
              bridge={bridge}
              // The quick dialog has no tool list to verify the active session.
              onConnectionChange={fromPrompt ? catalogue.refresh : contents.onConnectionChange}
              takeSignIn={
                signIn.current
                  ? () => {
                      const intent = signIn.current;
                      signIn.current = undefined;
                      return intent && plugin.revision === intent.revision
                        ? (close.current ?? undefined)
                        : undefined;
                    }
                  : undefined
              }
              needsSessionConnection={contents.needsSessionConnection}
              accountCheck={contents.accountCheck}
              onReturnToSession={() => session && onReturnToSession(session)}
              onUse={fromPrompt && onUse && session ? () => onUse(session) : undefined}
            />
          )}
          {installation.failure && !plugin && <p role="alert">{installation.failure.message}</p>}
          {!fromPrompt && app && plugin && <PluginExamples app={app} />}
          {!fromPrompt && (app || plugin) && catalogue.plugins && (
            <>
              <PluginContents
                key={contents.key}
                onLiveChange={contents.onLiveChange}
                onAccountChange={contents.onAccountChange}
                app={app}
                plugin={plugin}
                bridge={bridge}
                session={session}
                scope={original}
              />
              <section className="plugin-detail-info">
                <h3>信息</h3>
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
                  <dt>版本</dt>
                  <dd>
                    {plugin?.manifest.version ??
                      (app
                        ? catalogue.bundledVersions?.[app.entryId]
                        : plugin?.revision.slice(0, 8))}
                  </dd>
                </dl>
              </section>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
