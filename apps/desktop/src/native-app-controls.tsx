import {
  Button,
  ButtonSpinner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SettingsActionIcon,
  Spinner,
} from '@kite-ai/ui/desktop';
import { type ReactNode, useState } from 'react';
import { StoreIcon } from './native-plugin-storefront';
import { appConnectionError, mcpLoginRequired } from './native-storefront-mcp';
import type {
  NativePluginMcpOperation,
  NativePluginMcpResult,
  NativePluginMcpSubmission,
} from './plugin-bridge';

type Facts = Extract<NativePluginMcpResult, { kind: 'settings.plugins.mcp' }>;

export function NativeAppControls({
  name,
  hasSession,
  loginDuringConnect,
  origin,
  facts,
  reading,
  busy,
  error,
  pending,
  receipt,
  recent,
  recovery,
  next,
  onUse,
  onAction,
  onCancel,
  cancelling,
  onRefresh,
  onReturnToSession,
  credentialGuide,
  credentialFields,
  credentialId,
  credentialError,
  credentialWritable,
  onCredential,
  onDismissCredentialError,
}: {
  name: string;
  hasSession: boolean;
  loginDuringConnect?: boolean;
  onUse?(): void;
  origin?: string;
  facts?: Facts;
  reading: boolean;
  busy?: string;
  error: string;
  pending: boolean;
  receipt?: NativePluginMcpSubmission;
  recovery?: ReactNode;
  recent?: NativePluginMcpSubmission;
  next?: NativePluginMcpOperation;
  onAction(operation: NativePluginMcpOperation | 'lookup', trigger: HTMLElement): void;
  onCancel(): void;
  cancelling: boolean;
  onRefresh(): void;
  onReturnToSession(): void;
  credentialGuide?: { label: string; url: string };
  credentialFields: ReactNode;
  credentialId: string;
  credentialError?: string;
  credentialWritable: boolean;
  onDismissCredentialError(): void;
  onCredential(operation: 'save' | 'clear'): Promise<boolean>;
}) {
  const [confirm, setConfirm] = useState<'revoke' | 'token'>();
  const [editing, setEditing] = useState(false);
  const blocked = reading || !!busy || pending || !facts?.canWrite;
  const token = facts?.registryCredential;
  const configured = facts?.credentialPresent;
  const showForm = token && (!configured || editing);
  const ready = facts?.ready === true;
  // Keep the hand-off stable while the credential read and connection submit are in flight.
  const starting = busy === 'login' && !recent;
  const connecting =
    recent?.phase === 'completed' &&
    ((recent.operation === 'login' && busy === 'login') ||
      (recent.operation === 'connect' && (reading || busy === 'login')));
  const transition =
    facts &&
    ((facts.directLogin && !ready && (starting || connecting)) ||
      (configured &&
        (busy === 'connect' ||
          (reading && recent?.operation === 'connect' && recent.phase === 'completed')))) &&
    !error &&
    (!pending || (receipt?.operation === 'connect' && loginDuringConnect));
  // An earlier Session login may still be awaiting approval after an upgrade.
  const browserLogin = receipt?.operation === 'login' && receipt.browserOpened !== undefined;
  const browserPrompt = receipt?.callbackReceived
    ? `正在完成 ${name} 授权…`
    : receipt?.browserOpened
      ? `请在系统默认浏览器中完成 ${name} 授权。`
      : '正在打开系统默认浏览器…';
  const prompt = receipt?.phase === 'failed' && mcpLoginRequired(receipt.error);
  const lookup = pending && !busy && !cancelling;
  const loginFailed =
    !ready && !configured && receipt?.operation === 'login' && receipt.phase === 'failed';
  const observed =
    loginFailed || (recent && receipt?.commandId === recent.commandId) ? receipt : undefined;
  const failed = observed?.phase === 'failed' && !prompt && !error && !busy;
  const message =
    next === 'login'
      ? configured || receipt?.error === 'mcp_oauth_reauth_required'
        ? '在外部浏览器重新授权'
        : '在外部浏览器授权'
      : next === 'approve'
        ? '确认来源'
        : configured || (failed && observed.operation === 'connect')
          ? `重新连接 ${name}`
          : `连接 ${name}`;
  if (!facts && reading) return <Spinner aria-label="读取连接状态" />;
  return (
    <div className="kite-app-controls" aria-busy={reading || !!busy || cancelling}>
      {origin && (
        <div className="kite-app-destination">
          <StoreIcon name="Lock" size={14} />
          <span title="服务地址" dir="ltr">
            {origin}
          </span>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {transition && (
        <p className="kite-app-transition" role="status">
          {starting
            ? '正在打开系统默认浏览器…'
            : facts.canConnect && facts.ready !== undefined
              ? `${token ? '已保存令牌' : '已授权'}。正在连接 ${name}…`
              : `已授权 ${name}`}
        </p>
      )}
      {!transition && !pending && facts && (
        <>
          {!confirm && (ready || (configured && !failed && !showForm && next !== 'login')) && (
            <div className="kite-app-summary">
              <p className="kite-app-ready" role="status">
                {ready ? `已连接 ${name}` : token ? '已保存令牌' : `已授权 ${name}`}
              </p>
              {configured && !showForm && next !== 'login' && !failed && (
                <span className="plugin-settings-detail-note">
                  {token ? '此令牌' : '此授权'}适用于所有工作区。
                </span>
              )}
            </div>
          )}
          {facts.canWrite && token && !token.canWrite && (
            <p role="alert">系统凭据库暂不可用，请解锁后重试。</p>
          )}
          {facts.ready === undefined &&
            observed?.phase === 'completed' &&
            observed.operation === 'connect' && (
              <p role="status">连接请求已完成，请刷新确认当前会话是否可用。</p>
            )}
          {token && showForm && !confirm && (
            <form
              className="kite-token-form"
              onSubmit={async (event) => {
                event.preventDefault();
                if (await onCredential('save')) setEditing(false);
              }}
            >
              {credentialFields}
              <p id={`${credentialId}-hint`}>
                {credentialGuide
                  ? `只填写 ${credentialGuide.label} 本身。凭据保存在系统凭据库，仅用于上方服务。`
                  : '只填写令牌本身。令牌保存在系统凭据库，仅用于上方服务。'}
                {credentialGuide && (
                  <>
                    {' '}
                    <a
                      className="underline"
                      href={credentialGuide.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      查看获取方式
                    </a>
                  </>
                )}
              </p>
              <div className="plugin-settings-mcp-actions">
                <Button type="submit" className="primary" disabled={!credentialWritable} size="sm">
                  <ButtonSpinner active={busy === 'credential-save'} />
                  保存令牌
                </Button>
                {configured && (
                  <Button
                    variant="ghost"
                    type="button"
                    size="sm"
                    disabled={!!busy}
                    onClick={() => {
                      onDismissCredentialError();
                      setEditing(false);
                    }}
                  >
                    取消
                  </Button>
                )}
              </div>
            </form>
          )}
          {credentialError && (
            <p role="alert" id={`${credentialId}-error`}>
              {credentialError}
            </p>
          )}
          {failed && (
            <>
              <p role="alert">{appConnectionError(observed.error, observed.operation)}</p>
              {recovery}
            </>
          )}
          {!error && observed?.revocationUnsupported && (
            <p role="alert">
              已清除本机授权。{name} 不支持远程撤销，请到其账号设置中取消 Kite 的访问权限。
            </p>
          )}
          {!error && observed?.phase === 'cancelled' && <p role="status">操作已取消。</p>}
          {confirm && configured ? (
            <>
              <p>
                {confirm === 'token'
                  ? `清除后，所有工作区都需要重新填写凭据。此操作不会在 ${name} 撤销凭据。`
                  : `解除 ${name} 授权后，所有工作区都需要重新登录。如果服务商不支持远程撤销，Kite 只会清除本机授权。`}
              </p>
              <div className="plugin-settings-mcp-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={blocked}
                  onClick={(event) => {
                    setConfirm(undefined);
                    if (confirm === 'token') void onCredential('clear');
                    else onAction(confirm, event.currentTarget);
                  }}
                >
                  {confirm === 'revoke' ? '确认解除' : '确认清除'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirm(undefined)}
                >
                  取消
                </Button>
              </div>
            </>
          ) : (
            !showForm && (
              <>
                {configured && facts.reason === 'mcp_server_not_selected' && (
                  <p>当前会话未选择此服务，请检查插件设置。</p>
                )}
                {next === 'login' && !failed && !error && (
                  <p>Kite 将打开系统默认浏览器。{name} 授权适用于所有工作区。</p>
                )}
                <div className="plugin-settings-mcp-actions">
                  {ready && onUse && (
                    <Button
                      className="primary"
                      type="button"
                      size="sm"
                      onClick={onUse}
                      disabled={reading || !!busy}
                    >
                      引用到对话
                    </Button>
                  )}
                  {next && !ready && (
                    <Button
                      className="primary"
                      type="button"
                      size="sm"
                      disabled={blocked}
                      onClick={(event) => onAction(next, event.currentTarget)}
                    >
                      <ButtonSpinner active={busy === next} />
                      {message}
                    </Button>
                  )}
                  {(!ready || !onUse) && facts.canClearAuthorization && !token && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={blocked}
                      onClick={() => setConfirm('revoke')}
                    >
                      解除授权
                    </Button>
                  )}
                  {(!ready || !onUse) && configured && token && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={!credentialWritable}
                        >
                          管理令牌
                          <SettingsActionIcon name="expand" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setEditing(true)}>
                          更换令牌
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setConfirm('token')}>
                          清除令牌
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </>
            )
          )}
        </>
      )}
      {!transition && pending && receipt && (
        <>
          <p role="status">
            {receipt.phase === 'outcome_unknown'
              ? '暂时无法确认结果，请核对原操作。'
              : receipt.operation === 'login'
                ? browserLogin
                  ? browserPrompt
                  : '正在申请授权，如需审批请返回会话。'
                : receipt.operation === 'connect'
                  ? loginDuringConnect
                    ? '连接申请仍在等待处理。可以先在浏览器中授权。'
                    : `${configured && !token ? '已授权。' : ''}正在连接 ${name}，请在会话中查看是否有待审批的请求。`
                  : receipt.operation === 'clear'
                    ? '正在清除本机授权…'
                    : receipt.operation === 'revoke'
                      ? '正在解除授权…'
                      : '操作尚未完成，请核对原操作。'}
          </p>
          <div className="plugin-settings-mcp-actions">
            {loginDuringConnect && (
              <Button
                className="primary"
                type="button"
                size="sm"
                disabled={reading || !!busy || cancelling}
                onClick={(event) => onAction('login', event.currentTarget)}
              >
                在外部浏览器授权
              </Button>
            )}
            {lookup && (
              <Button
                type="button"
                variant="outline"
                disabled={reading}
                size="sm"
                onClick={(event) => onAction('lookup', event.currentTarget)}
              >
                核对原操作
              </Button>
            )}
            {hasSession &&
              !browserLogin &&
              receipt.operation !== 'clear' &&
              receipt.operation !== 'revoke' && (
                <Button type="button" variant="outline" size="sm" onClick={onReturnToSession}>
                  返回会话
                </Button>
              )}
            {receipt.cancellable && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={cancelling || reading}
                onClick={onCancel}
              >
                <ButtonSpinner active={cancelling} />
                {receipt.operation === 'login' ? '取消授权' : '取消连接'}
              </Button>
            )}
          </div>
        </>
      )}
      {!transition &&
        !pending &&
        (!facts ||
          (token && !token.canWrite) ||
          (hasSession &&
            !next &&
            !showForm &&
            (facts.ready === false ||
              (configured && facts.ready === undefined && facts.canConnect))) ||
          error ||
          (hasSession &&
            facts.ready === undefined &&
            observed?.operation === 'connect' &&
            observed.phase === 'completed')) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={reading || !!busy}
            onClick={onRefresh}
          >
            刷新连接状态
          </Button>
        )}
    </div>
  );
}
