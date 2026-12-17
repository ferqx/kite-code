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
import { useTranslation } from '@kite-ai/ui/desktop/messages';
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
  automatic,
  localGrant,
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
  automatic?: boolean;
  localGrant?: boolean;
  credentialGuide?: { label: string; url: string };
  credentialFields: ReactNode;
  credentialId: string;
  credentialError?: string;
  credentialWritable: boolean;
  onDismissCredentialError(): void;
  onCredential(operation: 'save' | 'clear'): Promise<boolean>;
}) {
  const uiText = useTranslation('activity');
  const settingsCopy = useTranslation('settings');

  const [confirm, setConfirm] = useState<'revoke' | 'token'>();
  const [editing, setEditing] = useState(false);
  const blocked = reading || !!busy || pending || !facts?.canWrite;
  const token = facts?.registryCredential;
  const configured = facts?.credentialPresent || facts?.anonymousReady;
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
    ? uiText('completingAuthorizationFor', [name])
    : receipt?.browserOpened
      ? uiText('completeAuthorizationForInYourDefaultBrowser', [name])
      : uiText('openingDefaultBrowser');
  const prompt = receipt?.phase === 'failed' && mcpLoginRequired(receipt.error);
  const lookup = pending && !busy && !cancelling;
  const loginFailed =
    !ready && !configured && receipt?.operation === 'login' && receipt.phase === 'failed';
  const observed =
    loginFailed || (recent && receipt?.commandId === recent.commandId) ? receipt : undefined;
  const failed = observed?.phase === 'failed' && !prompt && !error && !busy;
  const message =
    next === 'login' && !automatic
      ? configured || receipt?.error === 'mcp_oauth_reauth_required'
        ? uiText('reauthorizeInExternalBrowser')
        : uiText('authorizeInExternalBrowser')
      : next === 'approve'
        ? uiText('confirmSource')
        : configured || (failed && observed.operation === 'connect')
          ? uiText('reconnect', [name])
          : uiText('connect', [name]);
  if (!facts && reading) return <Spinner aria-label={uiText('readConnectionStatus')} />;
  return (
    <div className="kite-app-controls" aria-busy={reading || !!busy || cancelling}>
      {origin && (
        <div className="kite-app-destination">
          <StoreIcon name="Lock" size={14} />
          <span title={uiText('serviceUrl')} dir="ltr">
            {origin}
          </span>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {transition && (
        <p className="kite-app-transition" role="status">
          {automatic && !recent?.browserOpened
            ? settingsCopy('pluginStorefrontConnecting')
            : starting
              ? uiText('openingDefaultBrowser')
              : facts.canConnect && facts.ready !== undefined
                ? uiText('connectingTo', [
                    token && !localGrant ? uiText('tokenSaved') : uiText('authorized'),
                    name,
                  ])
                : uiText('appControlsAuthorized', [name])}
        </p>
      )}
      {!transition && !pending && facts && (
        <>
          {!confirm && (ready || (configured && !failed && !showForm && next !== 'login')) && (
            <div className="kite-app-summary">
              <p className="kite-app-ready" role="status">
                {ready
                  ? uiText('connectedTo', [name])
                  : token && !localGrant
                    ? uiText('tokenSaved')
                    : uiText('appControlsAuthorized', [name])}
              </p>
              {facts.credentialPresent && !showForm && next !== 'login' && !failed && (
                <span className="plugin-settings-detail-note">
                  {token && !localGrant ? uiText('thisToken') : uiText('thisAuthorization')}
                  {uiText('appliesToAllWorkspaces')}
                </span>
              )}
            </div>
          )}
          {facts.canWrite && token && !token.canWrite && (
            <p role="alert">{uiText('systemCredentialStoreUnavailableUnlockItAnd')}</p>
          )}
          {facts.ready === undefined &&
            observed?.phase === 'completed' &&
            observed.operation === 'connect' && (
              <p role="status">{uiText('connectionRequestCompletedRefreshToCheckAvailability')}</p>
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
                {localGrant
                  ? uiText('zoteroSetup')
                  : credentialGuide
                    ? uiText('enterOnlyCredentialsAreStoredInThe', [credentialGuide.label])
                    : uiText('enterOnlyTheTokenItIsStored')}
                {credentialGuide && (
                  <>
                    {' '}
                    <a
                      className="underline"
                      href={credentialGuide.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {localGrant ? uiText('mcpPresetGuide') : uiText('howToObtainIt')}
                    </a>
                  </>
                )}
              </p>
              <div className="plugin-settings-mcp-actions dialog-footer">
                <Button type="submit" className="primary" disabled={!credentialWritable} size="sm">
                  <ButtonSpinner active={busy === 'credential-save'} />
                  {localGrant ? settingsCopy('connect') : uiText('saveToken')}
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
                    {uiText('cancel')}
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
              {uiText('localAuthorizationCleared')}
              {name} {uiText('remoteRevocationIsNotSupportedRemoveKite')}
            </p>
          )}
          {!error && observed?.phase === 'cancelled' && (
            <p role="status">{uiText('appControlsActionCancelled')}</p>
          )}
          {confirm && configured ? (
            <>
              <p>
                {confirm === 'token' && !localGrant
                  ? uiText('allWorkspacesWillRequireYouToEnter', [name])
                  : uiText('revokingRequiresSigningInAgainInAll', [name])}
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
                  {confirm === 'revoke' ? uiText('confirmRevocation') : uiText('confirmRemoval')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirm(undefined)}
                >
                  {uiText('cancel')}
                </Button>
              </div>
            </>
          ) : (
            !showForm && (
              <>
                {configured && facts.reason === 'mcp_server_not_selected' && (
                  <p>{uiText('thisServiceIsNotSelectedForThis')}</p>
                )}
                {next === 'login' && !automatic && !failed && !error && (
                  <p>
                    {uiText('kiteWillOpenYourDefaultBrowser')}
                    {name} {uiText('authorizationAppliesToAllWorkspaces')}
                  </p>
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
                      {uiText('referenceInChat')}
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
                      {uiText('revokeAuthorization')}
                    </Button>
                  )}
                  {configured && token && localGrant && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!credentialWritable}
                      onClick={() => setConfirm('token')}
                    >
                      {uiText('revokeAuthorization')}
                    </Button>
                  )}
                  {(!ready || !onUse) && configured && token && !localGrant && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={!credentialWritable}
                        >
                          {uiText('manageToken')}
                          <SettingsActionIcon name="expand" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setEditing(true)}>
                          {uiText('replaceToken')}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setConfirm('token')}>
                          {uiText('clearToken')}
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
              ? uiText('resultUnconfirmedCheckTheOriginalAction')
              : receipt.operation === 'login'
                ? automatic && !receipt.browserOpened
                  ? settingsCopy('pluginStorefrontConnecting')
                  : browserLogin
                    ? browserPrompt
                    : uiText('requestingAuthorizationReturnToTheChatIf')
                : receipt.operation === 'connect'
                  ? loginDuringConnect
                    ? uiText('theConnectionRequestIsStillPendingYou')
                    : uiText('connectingToCheckTheChatForPending', [
                        configured && !token ? uiText('appControlsAuthorizedLabel') : '',
                        name,
                      ])
                  : receipt.operation === 'clear'
                    ? uiText('clearingLocalAuthorization')
                    : receipt.operation === 'revoke'
                      ? uiText('revokingAuthorization')
                      : uiText('actionIncompleteCheckTheOriginalAction')}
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
                {uiText('authorizeInExternalBrowser')}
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
                {uiText('verifyOriginalAction')}
              </Button>
            )}
            {hasSession &&
              !browserLogin &&
              receipt.operation !== 'clear' &&
              receipt.operation !== 'revoke' && (
                <Button type="button" variant="outline" size="sm" onClick={onReturnToSession}>
                  {uiText('returnToChat')}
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
                {receipt.operation === 'login'
                  ? uiText('cancelAuthorization')
                  : uiText('cancelConnection')}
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
            {uiText('refreshConnectionStatus')}
          </Button>
        )}
    </div>
  );
}
