import type { UserMcpSettingsView, UserMcpToolsPage } from '@kite-ai/client';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SettingsActionIcon,
  Spinner,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId, useState } from 'react';
import type { NativeUserMcpOperation } from './mcp-bridge';

export function McpSourceMenu({
  source,
  disabled,
  container,
  onAction,
  onBind,
  onCancel,
  cancelDisabled,
}: {
  source: UserMcpSettingsView['sources'][number];
  disabled: boolean;
  container: HTMLElement;
  onAction: (operation: NativeUserMcpOperation, confirm?: boolean) => void;
  onBind: () => void;
  onCancel?: () => void;
  cancelDisabled?: boolean;
}) {
  const settingsCopy = useTranslation('settings');

  const connected = source.connection.state === 'ready';
  const disconnect = connected || source.connection.state === 'connecting';
  const cleanup =
    source.connection.state === 'outcome_unknown' ||
    (source.connection.state === 'failed' &&
      (source.connection.generation !== null ||
        source.diagnostics.includes('mcp_source_conflict')));
  const authenticated = source.authentication.status === 'present';
  const item = (
    label: string,
    kind: 'refresh' | 'reconnect' | 'disconnect' | 'login' | 'authRefresh' | 'clear' | 'revoke',
    confirm = false,
  ) => (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() => onAction({ kind, serverId: source.id }, confirm)}
    >
      {label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          className="provider-button"
          size="icon-sm"
          data-mcp-more=""
          aria-label={settingsCopy('moreActions')}
          title={settingsCopy('moreActions')}
          disabled={disabled && !onCancel}
        >
          <SettingsActionIcon name="more" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent container={container} align="end">
        {onCancel ? (
          <DropdownMenuItem disabled={cancelDisabled} onSelect={onCancel}>
            {settingsCopy('cancelOperation')}
          </DropdownMenuItem>
        ) : (
          <>
            {connected && item(settingsCopy('refreshTools'), 'refresh')}
            {source.enabled && connected && item(settingsCopy('reconnect'), 'reconnect')}
            {disconnect && item(settingsCopy('disconnect'), 'disconnect')}
            {cleanup && item(settingsCopy('cleanUpConnection'), 'disconnect')}
            {authenticated && source.authentication.policy !== 'none' && (
              <>
                {source.authentication.loginAllowed && item(settingsCopy('signInAgain'), 'login')}
                {item(settingsCopy('refreshAuthorization'), 'authRefresh')}
                {item(settingsCopy('signOut'), 'clear', true)}
                {item(settingsCopy('revokeAccess'), 'revoke', true)}
              </>
            )}
            {source.authentication.policy === 'credential' && (
              <DropdownMenuItem disabled={disabled} onSelect={onBind}>
                {settingsCopy('renewCredentials')}
              </DropdownMenuItem>
            )}
            {(connected ||
              authenticated ||
              disconnect ||
              cleanup ||
              source.authentication.policy === 'credential') && <DropdownMenuSeparator />}
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              disabled={disabled}
              onSelect={() => onAction({ kind: 'remove', serverId: source.id }, true)}
            >
              {settingsCopy('deleteMCP')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const toolInfo = (value: unknown) => {
  const row =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    name: typeof row.name === 'string' ? row.name : displayText('settings', 'mcpComponentsTools'),
    description: typeof row.description === 'string' ? row.description : undefined,
    inputSchema: row.inputSchema,
    outputSchema: row.outputSchema,
  };
};

export function McpToolCatalogue({
  page,
  loading,
  failed,
  onRetry,
  onMore,
}: {
  page?: UserMcpToolsPage;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onMore: (after: number) => void;
}) {
  const settingsCopy = useTranslation('settings');

  const id = useId();
  const [expanded, setExpanded] = useState<number>();
  return (
    <section
      className="provider-form-section mcp-tool-catalogue"
      aria-label={settingsCopy('availableTools')}
    >
      <h4>
        {settingsCopy('mcpComponentsTools')}
        {page && <span className="mcp-tool-count">{page.entries.length}</span>}
      </h4>
      {failed && !page ? (
        <div className="catalogue-actions">
          <p className="provider-field-help">{settingsCopy('toolLoadingFailed')}</p>
          <Button className="provider-button" disabled={loading} onClick={onRetry}>
            {settingsCopy('retry')}
          </Button>
        </div>
      ) : !page ? (
        <p className="provider-field-help">
          <Spinner aria-label={settingsCopy('loadingTools')} />
        </p>
      ) : (
        <>
          <ul className="mcp-tool-list">
            {page.entries.map((entry) => {
              const info = toolInfo(entry.descriptor);
              const canExpand = info.inputSchema !== undefined || info.outputSchema !== undefined;
              const open = expanded === entry.index;
              const descriptionId = `${id}-description-${entry.index}`;
              const summary = (
                <span className="mcp-tool-summary">
                  <strong>{info.name}</strong>
                  {info.description && <span id={descriptionId}>{info.description}</span>}
                </span>
              );
              return (
                <li key={entry.index}>
                  {canExpand ? (
                    <Button
                      variant="plain"
                      className="mcp-tool-trigger"
                      aria-label={info.name}
                      aria-describedby={info.description ? descriptionId : undefined}
                      aria-expanded={open}
                      aria-controls={`${id}-${entry.index}`}
                      onClick={() => setExpanded(open ? undefined : entry.index)}
                    >
                      {summary}
                      <SettingsActionIcon name="expand" className={open ? 'rotate-180' : ''} />
                    </Button>
                  ) : (
                    summary
                  )}
                  {open && (
                    <div id={`${id}-${entry.index}`}>
                      {info.inputSchema !== undefined && (
                        <>
                          <h5>{settingsCopy('inputs')}</h5>
                          <pre data-mcp-schema="input">
                            {JSON.stringify(info.inputSchema, null, 2)}
                          </pre>
                        </>
                      )}
                      {info.outputSchema !== undefined && (
                        <>
                          <h5>{settingsCopy('output')}</h5>
                          <pre data-mcp-schema="output">
                            {JSON.stringify(info.outputSchema, null, 2)}
                          </pre>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {page.nextAfterIndex !== null && (
            <Button
              className="provider-button"
              disabled={loading}
              aria-busy={loading || undefined}
              onClick={() => onMore(page.nextAfterIndex!)}
            >
              {loading && <Spinner aria-hidden="true" />}
              {settingsCopy('loadMore')}
            </Button>
          )}
          {!page.entries.length && page.complete && (
            <p className="provider-field-help">{settingsCopy('noToolsProvided')}</p>
          )}
        </>
      )}
    </section>
  );
}
