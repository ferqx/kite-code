import type { PluginApp } from '@kite-ai/plugins';
import { memosCredential, memosEndpoint, zoteroLocalGrant } from '@kite-ai/plugins/releases';
import { Input } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { useId, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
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
export function MemosAddress({ disabled }: { disabled: boolean }) {
  const uiText = useTranslation('activity');
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <label htmlFor={id}>Memos HTTPS URL</label>
      <Input
        id={id}
        type="url"
        name="memosEndpoint"
        required
        disabled={disabled}
        placeholder="https://notes.example.org/mcp"
        autoComplete="off"
        onChange={(event) => {
          const bad = !!event.target.value && !memosEndpoint(event.target.value);
          event.target.setCustomValidity(bad ? uiText('memosSetup') : '');
          setInvalid(false);
        }}
        onBlur={(event) => setInvalid(!!event.target.value && !memosEndpoint(event.target.value))}
      />
      {invalid && <p role="alert">{uiText('memosSetup')}</p>}
    </>
  );
}
export function appSecret(entryId: string | undefined, input: HTMLInputElement | null) {
  if (entryId === 'kite-apps:zotero') return zoteroLocalGrant;
  if (!input) return;
  if (entryId !== 'kite-apps:memos') return input.value;
  const address = input.form?.elements.namedItem('memosEndpoint') as HTMLInputElement | null;
  const endpoint = address && memosEndpoint(address.value);
  if (!endpoint) return;
  const combined = `${endpoint}|${input.value}`;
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
  if (!(await actions.credential(facts.observationId, { operation: 'save', secret })))
    throw Error('registry_credential_result_unavailable');
  // Saving starts the host's Profile connection. Reconcile the same registered app
  // without issuing another install, another save, or a Session-dependent connect.
  const end = Date.now() + 15000;
  for (let attempt = 0; current() && Date.now() < end; attempt++) {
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
  if (current()) throw Error('mcp_connection_timeout');
  return undefined;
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
  const localGrant = app.entryId === 'kite-apps:zotero';
  const obsidian = app.entryId === 'kite-apps:obsidian';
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
              ? setup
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
      {setup && <p>{uiText(setup)}</p>}
      {app.entryId === 'kite-apps:memos' && <MemosAddress disabled={busy || !!disabled} />}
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
