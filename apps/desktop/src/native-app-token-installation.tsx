import type { PluginApp } from '@kite-ai/plugins';
import {
  appConnectionConfig,
  memosCredential,
  memosEndpoint,
  obsidianCredential,
  obsidianEndpoint,
  obsidianMcpEndpoint,
  zoteroLocalGrant,
} from '@kite-ai/plugins/releases';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Input,
  Spinner,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { McpEndpointField } from './native-mcp-certificate';
import { mcpSettingsError } from './native-mcp-feedback';
import { createPluginActions } from './native-plugin-actions';
import { appConnectionError } from './native-storefront-mcp';
import type { NativeInstalledPlugin } from './plugin-bridge';

const setupKeys = new Map<string, 'memosSetup' | 'joplinSetup' | 'siyuanSetup' | 'zoteroSetup'>([
  ['kite-apps:memos', 'memosSetup'],
  ['kite-apps:joplin', 'joplinSetup'],
  ['kite-apps:siyuan', 'siyuanSetup'],
  ['kite-apps:zotero', 'zoteroSetup'],
] as const);
export function ObsidianAddress({ disabled }: { disabled: boolean }) {
  return <AppAddress disabled={disabled} obsidian />;
}
export function MemosAddress({ disabled }: { disabled: boolean }) {
  return <AppAddress disabled={disabled} obsidian={false} />;
}
function AppAddress({ disabled, obsidian }: { disabled: boolean; obsidian: boolean }) {
  const text = useTranslation('activity');
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  const [url, setUrl] = useState('');
  const parse = obsidian ? obsidianEndpoint : memosEndpoint;
  const error = text(obsidian ? 'obsidianInvalid' : 'memosSetup');
  return (
    <>
      <McpEndpointField
        id={id}
        disabled={disabled}
        endpoint={obsidian && !url ? obsidianMcpEndpoint : parse(url)}
        label={obsidian ? text('obsidianAddress') : 'Memos HTTPS URL'}
        name={obsidian ? 'obsidianEndpoint' : 'memosEndpoint'}
        type={obsidian ? 'text' : 'url'}
        required={!obsidian}
        placeholder={obsidian ? text('obsidianAuto') : 'https://notes.example.org/mcp'}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          const value = event.target.value.trim();
          setUrl(value);
          const bad = !!value && !parse(value);
          event.target.setCustomValidity(bad ? error : '');
          setInvalid(obsidian && bad);
        }}
        onBlur={() => setInvalid(!!url && !parse(url))}
      />
      {invalid && (
        <p role="alert" id={`${id}-error`}>
          {error}
        </p>
      )}
    </>
  );
}
export function appSecret(entryId: string | undefined, input: HTMLInputElement | null) {
  const config = appConnectionConfig(entryId);
  if (config?.adapter === 'zotero') return zoteroLocalGrant;
  if (!input) return;
  const cert = (input.form?.elements.namedItem('mcpCertificate') as HTMLInputElement | null)?.value;
  if (config?.adapter === 'obsidian') {
    const field = input.form?.elements.namedItem('obsidianEndpoint') as HTMLInputElement | null;
    if (!field) return;
    const address = field.value.trim();
    const endpoint = address ? obsidianEndpoint(address) : cert ? obsidianMcpEndpoint : 'auto';
    if (!endpoint) return;
    const value =
      (cert ? 'obsidian:tls:' + cert + '|' : '') + `obsidian:${endpoint}|${input.value}`;
    return obsidianCredential(value) ? value : undefined;
  }
  if (config?.adapter !== 'memos') return input.value;
  const address = input.form?.elements.namedItem('memosEndpoint') as HTMLInputElement | null;
  const endpoint = address && memosEndpoint(address.value);
  if (!endpoint) return;
  const combined = (cert ? 'tls:' + cert + '|' : '') + `${endpoint}|${input.value}`;
  return memosCredential(combined) ? combined : undefined;
}
const validToken = /^[!-~]{1,4096}$/u;
type Scope = { generation: number; expectedStoreId: string; workspaceId?: string };

export async function installTokenApp(
  bridge: NativeSettingsRequestPort,
  scope: Scope,
  plugin: NativeInstalledPlugin,
  secret: string,
  current: () => boolean,
  signal: AbortSignal,
) {
  if (plugin.installationComplete) return plugin;
  const service = plugin.mcp[0];
  const entryId = plugin.marketplaceEntryId;
  if (!entryId || !service?.serverId || !service.registryCredential || !validToken.test(secret))
    throw Error('plugin_mcp_scope_changed');
  const actions = createPluginActions(bridge, {
    generation: scope.generation,
    expectedStoreId: scope.expectedStoreId,
    pluginId: plugin.pluginId,
    revision: plugin.revision,
    serverId: service.serverId,
    app: true,
    token: true,
  });
  const facts = await actions.read(true);
  if (!current()) return;
  const attemptId = crypto.randomUUID();
  const cancel = () => {
    void bridge
      .request({
        method: 'settings.plugins.account',
        operation: 'cancelConnection',
        attemptId,
        generation: scope.generation,
        expectedStoreId: scope.expectedStoreId,
        pluginId: plugin.pluginId,
        revision: plugin.revision,
        serverId: service.serverId!,
      })
      .catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const saved = await actions.credential(
    facts.observationId,
    { operation: 'save', secret },
    attemptId,
  );
  if (signal.aborted) {
    // The cancellation may have arrived before the save reached the Service.
    cancel();
    return;
  }
  if (!saved) throw Error('registry_credential_result_unavailable');
  // Saving starts the host's Profile connection. Reconcile the same registered app
  // without issuing another install, another save, or a Session-dependent connect.
  for (let attempt = 0; current(); attempt++) {
    const result = await bridge.request({
      method: 'settings.plugins.marketplace.registration',
      ...scope,
      entryId,
    });
    if (!current()) return;
    if (
      !result ||
      !('kind' in result) ||
      result.kind !== 'settings.plugins.registration' ||
      !('state' in result)
    )
      throw Error('plugin_mcp_scope_changed');
    if (result.state === 'installed') {
      const row = result.plugin;
      if (
        row.pluginId !== plugin.pluginId ||
        row.revision !== plugin.revision ||
        row.marketplaceEntryId !== entryId ||
        !row.mcp.some((entry) => entry.serverId === service.serverId)
      )
        throw Error('plugin_mcp_scope_changed');
      if (row.installationComplete) return { ...row, account: 'authorized' as const };
    } else if (result.state !== 'pending') {
      throw Error('plugin_mcp_scope_changed');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(250 * 2 ** attempt, 1250)));
  }

  return undefined;
}

const connectionLimit = 60_000;

export function useTokenConnection() {
  const flight = useRef<AbortController | undefined>(undefined);
  const [deadline, setDeadline] = useState<number>();
  const [timedOut, setTimedOut] = useState(false);
  useLayoutEffect(() => () => flight.current?.abort(), []);
  function cancel() {
    flight.current?.abort();
    flight.current = undefined;
    setDeadline(undefined);
    setTimedOut(false);
  }
  async function run(connect: (signal: AbortSignal) => Promise<boolean>) {
    if (flight.current) return false;
    const controller = new AbortController();
    flight.current = controller;
    setDeadline(Date.now() + connectionLimit);
    const timer = setTimeout(() => {
      if (flight.current !== controller) return;
      cancel();
      setTimedOut(true);
    }, connectionLimit);
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    try {
      return await connect(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) throw cause;
      return false;
    } finally {
      clearTimeout(timer);
      if (flight.current === controller && !controller.signal.aborted) {
        flight.current = undefined;
        setDeadline(undefined);
      }
    }
  }
  return { deadline, run, cancel, timedOut, setTimedOut };
}

export function ConnectionCountdown({ deadline }: { deadline: number }) {
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  useLayoutEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(interval);
  }, []);
  return (
    <>
      <Spinner aria-hidden="true" size={14} />
      <span role="timer" className="tabular-nums">
        {seconds}s
      </span>
    </>
  );
}

export function ConnectionTimeoutDialog({ onClose }: { onClose(): void }) {
  const copy = useTranslation('settings');
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy('connectionFailed')}</AlertDialogTitle>
          <AlertDialogDescription>{copy('appConnectionTimedOut')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{copy('close')}</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function AppTokenInstallation({
  app,
  formId,
  busy,
  disabled,
  onSubmit,
  onValidityChange,
}: {
  app: PluginApp;
  formId: string;
  busy: boolean;
  disabled?: boolean;
  onSubmit(secret: string): Promise<boolean>;
  onValidityChange(valid: boolean): void;
}) {
  const uiText = useTranslation('activity');

  const setup = setupKeys.get(app.entryId);
  const config = appConnectionConfig(app.entryId);
  const localGrant = config?.authentication === 'none';
  const obsidian = config?.adapter === 'obsidian';
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  return (
    <form
      id={formId}
      className="plugin-settings-mcp-controls"
      onChange={() => {
        onValidityChange(validToken.test(appSecret(app.entryId, input.current) ?? ''));
        setError('');
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const secret = appSecret(app.entryId, input.current);
        if (busy || disabled || !secret || !validToken.test(secret)) return;
        setError('');
        void onSubmit(secret).catch((cause: unknown) => {
          const code = (cause as Error)?.message;
          setError(
            code === 'mcp_connection_timeout'
              ? obsidian
                ? uiText('obsidianFailed')
                : setup
                  ? uiText('knowledgeTimeout')
                  : uiText('connectionUnconfirmedCheckYourTokenAndNetwork')
              : code === 'mcp_credential_store_unavailable' ||
                  code === 'mcp_credential_store_locked'
                ? mcpSettingsError(code)
                : appConnectionError(code),
          );
        });
      }}
    >
      {obsidian && (
        <ol id={`${id}-setup`} className="plugin-setup-steps">
          <li>{uiText('obsidianCommunityPlugins')}</li>
          <li>{uiText('obsidianInstallPlugin')}</li>
          <li>{uiText('obsidianCopyKey')}</li>
        </ol>
      )}
      {obsidian && config.editable && <ObsidianAddress disabled={busy || !!disabled} />}
      {setup && <p>{uiText(setup)}</p>}
      {config?.adapter === 'memos' && config.editable && (
        <MemosAddress disabled={busy || !!disabled} />
      )}
      {!localGrant && (
        <>
          <label htmlFor={id}>{app.credentialGuide?.label ?? uiText('personalAccessToken')}</label>
          <Input
            id={id}
            ref={input}
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={4096}
            required
            aria-describedby={obsidian ? `${id}-setup ${id}-hint` : `${id}-hint`}
            aria-invalid={!!error || undefined}
            disabled={busy || disabled}
          />
        </>
      )}
      <p id={`${id}-hint`} className="plugin-connection-hint">
        {uiText('installationCompletesOnlyAfterASuccessfulConnection')}
        {app.credentialGuide && (
          <a href={app.credentialGuide.url} target="_blank" rel="noopener noreferrer">
            {obsidian
              ? uiText('obsidianSetupGuide')
              : setup
                ? uiText('mcpPresetGuide')
                : uiText('getToken')}
          </a>
        )}
      </p>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
