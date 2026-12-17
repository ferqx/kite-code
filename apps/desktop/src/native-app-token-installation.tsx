import type { PluginApp } from '@kite-ai/plugins';
import { appMcpAddress, appMcpMaterial } from '@kite-ai/plugins/releases';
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
import { mcpSettingsError } from './native-mcp-feedback';
import { createPluginActions } from './native-plugin-actions';
import { appConnectionError } from './native-storefront-mcp';
import type { NativeInstalledPlugin } from './plugin-bridge';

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

type ConnectionForm = NonNullable<PluginApp['connectionForm']>;
export function connectionSecret(
  form: ConnectionForm,
  address: HTMLInputElement | null,
  token: string,
) {
  const url = appMcpAddress(address?.value.trim() ?? '');
  if (!url) return;
  const material = `${url}|${token}`;
  return appMcpMaterial(material, form.mode) ? material : undefined;
}
export function AppAddress({
  form,
  field,
  disabled,
}: {
  form: ConnectionForm;
  field: import('react').RefObject<HTMLInputElement | null>;
  disabled?: boolean;
}) {
  const uiText = useTranslation('activity');
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  return (
    <label htmlFor={id}>
      {uiText('serviceUrl')}
      <Input
        ref={field}
        id={id}
        name="appEndpoint"
        autoComplete="off"
        spellCheck={false}
        type="url"
        required
        maxLength={2048}
        defaultValue={form.defaultUrl}
        placeholder="https://example.org/mcp"
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          const input = event.currentTarget;
          const bad = !!input.value && !appMcpAddress(input.value.trim());
          input.setCustomValidity(bad ? uiText('appAddressInvalid') : '');
          setInvalid(false);
        }}
        onBlur={(event) =>
          setInvalid(!!event.currentTarget.value && !event.currentTarget.validity.valid)
        }
      />
      {invalid && (
        <span id={`${id}-error`} role="alert">
          {uiText('appAddressInvalid')}
        </span>
      )}
    </label>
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

  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const form = app.connectionForm;
  const needsKey = form?.mode !== 'none';
  const read = () =>
    form
      ? connectionSecret(form, address.current, input.current?.value ?? '')
      : input.current?.value;
  useLayoutEffect(() => {
    if (form?.mode === 'none') onValidityChange(!!connectionSecret(form, address.current, ''));
  }, [form, onValidityChange]);
  const [error, setError] = useState('');
  return (
    <form
      id={formId}
      className="plugin-settings-mcp-controls"
      onChange={() => {
        onValidityChange(validToken.test(read() ?? ''));
        setError('');
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const secret = read();
        if (busy || disabled || !secret || !validToken.test(secret)) return;
        setError('');
        void onSubmit(secret).catch((cause: unknown) => {
          const code = (cause as Error)?.message;
          if (code === 'mcp_http_not_found' && form?.defaultUrl && address.current) {
            const current = new URL(address.current.value);
            const path = new URL(form.defaultUrl).pathname;
            if (current.pathname === '/' && path !== '/') {
              setError(
                `${mcpSettingsError(code)} ${uiText('serviceUrl')} ${current.origin}${path}`,
              );
              return;
            }
          }
          setError(
            code === 'mcp_connection_timeout'
              ? uiText('connectionUnconfirmedCheckYourTokenAndNetwork')
              : code === 'mcp_credential_store_unavailable' ||
                  code === 'mcp_credential_store_locked'
                ? mcpSettingsError(code)
                : appConnectionError(code),
          );
        });
      }}
    >
      {form && <AppAddress form={form} field={address} disabled={busy || disabled} />}
      {needsKey && (
        <>
          <label htmlFor={id}>
            {form?.mode === 'apiKey'
              ? 'API Key'
              : (app.credentialGuide?.label ?? uiText('personalAccessToken'))}
          </label>
          <Input
            id={id}
            ref={input}
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={4096}
            required
            aria-describedby={`${id}-hint`}
            aria-invalid={!!error || undefined}
            disabled={busy || disabled}
          />
        </>
      )}
      <p id={`${id}-hint`} className="plugin-connection-hint">
        {uiText('installationCompletesOnlyAfterASuccessfulConnection')}
        {needsKey && app.credentialGuide && form?.mode !== 'apiKey' && (
          <a href={app.credentialGuide.url} target="_blank" rel="noopener noreferrer">
            {uiText('getToken')}
          </a>
        )}
      </p>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
