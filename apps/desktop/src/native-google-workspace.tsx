import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';

import '../../../packages/plugins/assets/styles/google-workspace.css';
import type { GoogleConnectionCapability } from '@kite-ai/plugins';
import { Button, PluginIdentity, Spinner } from '@kite-ai/ui/desktop';
import { useEffect, useRef, useState } from 'react';
import type {
  NativeGoogleWorkspaceRequest,
  NativeGoogleWorkspaceService as Service,
  NativeGoogleWorkspaceResult as Snapshot,
} from './google-workspace-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { NativeSettingsListRow } from './native-settings-list-row';

type WithoutGeneration<T> = T extends unknown ? Omit<T, 'generation'> : never;
type Request = WithoutGeneration<NativeGoogleWorkspaceRequest>;
const labels = {
  get not_connected() {
    return displayText('settings', 'disconnected');
  },
  get connecting() {
    return displayText('settings', 'connecting');
  },
  get connected() {
    return displayText('settings', 'connected');
  },
  get failed() {
    return displayText('settings', 'connectionFailed');
  },
};

function workspaceMessage(value: string | undefined) {
  switch (value) {
    case 'google_workspace_busy':
      return displayText('settings', 'waitForOtherGoogleConnection');
    case 'google_workspace_entry_conflict':
      return displayText('settings', 'existingMCPUnchangedCheckList');
    case 'google_workspace_outcome_unknown':
      return displayText('settings', 'resultUnknownCheckStatus');
    case 'google_workspace_client_already_configured':
      return displayText('settings', 'anotherClientImportedSettingsRetained');
    case 'google_workspace_operation_failed':
      return displayText('settings', 'authorizationOrToolLoadingIncompleteReconnect');
    default:
      return value?.startsWith('google_workspace_')
        ? displayText('settings', 'connectionIncompleteRetry')
        : value;
  }
}

async function readWorkspace(
  bridge: NativeSettingsRequestPort,
  generation: number,
  input: Request,
) {
  const result = await bridge.request({ ...input, generation });
  if (
    !result ||
    typeof result !== 'object' ||
    !('kind' in result) ||
    result.kind !== 'settings.googleWorkspace' ||
    !('configured' in result) ||
    !('services' in result)
  )
    throw Error('unexpected_reply');
  return result;
}

/** Credentials and OAuth live in Native; the renderer receives only connection facts. */
export function NativeGoogleWorkspace({
  bridge,
  generation,
  capabilities,
  name,
}: {
  bridge: NativeSettingsRequestPort;
  generation: number;
  capabilities: readonly GoogleConnectionCapability[];
  name: string;
}) {
  const settingsCopy = useTranslation('settings');

  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<
    Partial<
      Record<
        Service | 'configuration',
        | 'statusUnavailableRetry'
        | 'clientUpdateFailedCheckFile'
        | 'resultUnknownCheckStatusAndRetry'
      >
    >
  >({});
  const flights = useRef(new Set<string>());
  const epoch = useRef(0);

  useEffect(() => {
    const current = ++epoch.current;
    flights.current.clear();
    flights.current.add('configuration');
    setPending(new Set(flights.current));
    setSnapshot(undefined);
    setErrors({});
    void readWorkspace(bridge, generation, { method: 'settings.googleWorkspace.read' })
      .then(
        (result) => {
          if (epoch.current === current) setSnapshot(result);
        },
        () => {
          if (epoch.current === current) setErrors({ configuration: 'statusUnavailableRetry' });
        },
      )
      .finally(() => {
        if (epoch.current === current) {
          flights.current.delete('configuration');
          setPending(new Set(flights.current));
        }
      });
    return () => {
      epoch.current++;
    };
  }, [bridge, generation]);

  async function act(input: Request, key: Service | 'configuration') {
    if (
      flights.current.has(key) ||
      flights.current.has('configuration') ||
      (key === 'configuration' && flights.current.size > 0)
    )
      return;
    const current = epoch.current;
    flights.current.add(key);
    setPending(new Set(flights.current));
    setErrors((prior) => ({ ...prior, [key]: undefined }));
    try {
      const result = await readWorkspace(bridge, generation, input);
      if (epoch.current !== current) return;
      if (key === 'configuration') {
        setSnapshot(result);
        setErrors({});
      } else {
        const row = result.services.find((item) => item.service === key);
        if (!row) throw Error('missing_service');
        // Concurrent services can finish out of order. Never replay unrelated snapshot rows.
        setSnapshot(
          (prior) =>
            prior && {
              ...prior,
              services: [...prior.services.filter((item) => item.service !== key), row],
            },
        );
      }
    } catch {
      if (epoch.current === current)
        setErrors((prior) => ({
          ...prior,
          [key]:
            key === 'configuration'
              ? input.method === 'settings.googleWorkspace.read'
                ? 'statusUnavailableRetry'
                : 'clientUpdateFailedCheckFile'
              : 'resultUnknownCheckStatusAndRetry',
        }));
    } finally {
      if (epoch.current === current) {
        flights.current.delete(key);
        setPending(new Set(flights.current));
      }
    }
  }

  const clientMode = snapshot?.clientMode;
  const canImport = snapshot?.configured === false && snapshot.canImportClient === true;
  const showStatusCheck =
    Object.values(errors).some(Boolean) ||
    capabilities.some(({ service }) =>
      snapshot?.services.some(
        (row) => row.service === service && row.message === 'google_workspace_outcome_unknown',
      ),
    );
  const hasConnectionRows = !!snapshot?.configured;
  const instructions =
    clientMode === 'unavailable'
      ? settingsCopy('googleUnavailableNoNeedToCreate')
      : clientMode === 'conflict'
        ? settingsCopy('otherGoogleSettingsRetainedUseAnother')
        : clientMode === 'kite'
          ? settingsCopy('selectAServiceAndAuthorizeWith')
          : snapshot?.configured
            ? settingsCopy('authorizeAndDisconnectSeparately')
            : canImport
              ? settingsCopy('developmentOnlyImportGoogleCloudDesktop')
              : snapshot
                ? settingsCopy('googleUnavailableInThisVersion')
                : errors.configuration
                  ? undefined
                  : settingsCopy('checkingGoogleConnection');
  return (
    <section
      className="plugin-settings catalogue-settings google-workspace-settings"
      aria-label={settingsCopy('item0Connection', { 0: String(name) })}
    >
      {instructions && <p>{instructions}</p>}
      {(canImport || showStatusCheck) && (
        <div className="plugin-settings-mcp-actions google-workspace-actions">
          {canImport && (
            <Button
              type="button"
              variant="outline"
              disabled={pending.size > 0}
              onClick={() =>
                void act({ method: 'settings.googleWorkspace.import' }, 'configuration')
              }
            >
              {pending.has('configuration') && <Spinner />}
              {settingsCopy('importClientSettings')}
            </Button>
          )}
          {showStatusCheck && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending.size > 0}
              onClick={() => void act({ method: 'settings.googleWorkspace.read' }, 'configuration')}
            >
              {settingsCopy('checkStatus')}
            </Button>
          )}
        </div>
      )}
      {errors.configuration && <p role="alert">{settingsCopy(errors.configuration)}</p>}
      {hasConnectionRows && (
        <ul
          className="provider-instance-list plugin-settings-installed"
          aria-label={settingsCopy('googleServices')}
        >
          {capabilities.map(({ service, name, description }) => {
            const row = snapshot?.services.find((item) => item.service === service);
            const busy = pending.has(service) || row?.state === 'connecting';
            const connected = row?.state === 'connected';
            return (
              <NativeSettingsListRow
                key={service}
                label={name}
                title={name}
                description={description}
                selected={false}
                mark={
                  <PluginIdentity
                    id={service === 'gmail' ? 'guide:gmail' : `guide:google-${service}`}
                    name={name}
                  />
                }
                status={
                  pending.has(service) ? (
                    <Spinner />
                  ) : snapshot ? (
                    labels[row?.state ?? 'not_connected']
                  ) : (
                    '—'
                  )
                }
                metadata={
                  <>
                    {connected && row.toolCount !== undefined && (
                      <span>
                        {row.toolCount} {settingsCopy('tools')}
                      </span>
                    )}
                    {(errors[service] || row?.message) && (
                      <span role="alert">
                        {errors[service]
                          ? settingsCopy(errors[service])
                          : workspaceMessage(row?.message)}
                      </span>
                    )}
                  </>
                }
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`${connected ? settingsCopy('googleWorkspaceDisconnect') : settingsCopy('connect')} ${name}`}
                    disabled={
                      !snapshot?.configured ||
                      pending.has('configuration') ||
                      busy ||
                      row?.message === 'google_workspace_outcome_unknown' ||
                      !!errors[service]
                    }
                    onClick={() =>
                      void act(
                        {
                          method: connected
                            ? 'settings.googleWorkspace.disconnect'
                            : 'settings.googleWorkspace.connect',
                          service,
                        },
                        service,
                      )
                    }
                  >
                    {connected
                      ? settingsCopy('disconnect')
                      : busy
                        ? settingsCopy('connecting')
                        : settingsCopy('connect')}
                  </Button>
                }
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}
