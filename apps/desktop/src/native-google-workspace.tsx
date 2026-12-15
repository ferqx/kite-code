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
  not_connected: '未连接',
  connecting: '连接中',
  connected: '已连接',
  failed: '连接失败',
};

function workspaceMessage(value: string | undefined) {
  switch (value) {
    case 'google_workspace_busy':
      return '另一项 Google 服务正在连接，请等当前操作结束。';
    case 'google_workspace_entry_conflict':
      return '已有同名的 MCP 配置，未修改该配置。请先在 MCP 列表核对。';
    case 'google_workspace_outcome_unknown':
      return '暂时无法确认结果，请先检查状态。';
    case 'google_workspace_client_already_configured':
      return '已导入另一个客户端，本次没有覆盖原配置。';
    case 'google_workspace_operation_failed':
      return '授权或工具清单读取未完成，请重新连接。';
    default:
      return value?.startsWith('google_workspace_') ? '连接未完成，请重试。' : value;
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
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Partial<Record<Service | 'configuration', string>>>({});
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
          if (epoch.current === current)
            setErrors({ configuration: '暂时无法读取连接状态，请重试。' });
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
                ? '暂时无法读取连接状态，请重试。'
                : '未能更新客户端配置，请检查文件后重试。'
              : '暂时无法确认操作结果，请检查状态后再试。',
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
      ? '此版本尚未开放 Kite 的 Google 连接，无需自行创建或导入 OAuth 客户端。'
      : clientMode === 'conflict'
        ? '此资料使用另一份 Google 配置，Kite 没有覆盖它。请在独立资料中连接。'
        : clientMode === 'kite'
          ? '选择要连接的服务，然后用你的 Google 账号授权。'
          : snapshot?.configured
            ? '各项服务单独授权，可分别断开。'
            : canImport
              ? '仅开发调试：可导入 Google Cloud 桌面应用的 OAuth JSON。'
              : snapshot
                ? '此版本尚未提供 Google 连接。'
                : errors.configuration
                  ? undefined
                  : '正在读取 Google 连接状态。';
  return (
    <section
      className="plugin-settings catalogue-settings google-workspace-settings"
      aria-label={`${name} 连接`}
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
              导入客户端配置
            </Button>
          )}
          {showStatusCheck && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending.size > 0}
              onClick={() => void act({ method: 'settings.googleWorkspace.read' }, 'configuration')}
            >
              检查状态
            </Button>
          )}
        </div>
      )}
      {errors.configuration && <p role="alert">{errors.configuration}</p>}
      {hasConnectionRows && (
        <ul className="provider-instance-list plugin-settings-installed" aria-label="Google 服务">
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
                      <span>{row.toolCount} 个工具</span>
                    )}
                    {(errors[service] || row?.message) && (
                      <span role="alert">{errors[service] || workspaceMessage(row?.message)}</span>
                    )}
                  </>
                }
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`${connected ? '断开' : '连接'} ${name}`}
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
                    {connected ? '断开连接' : busy ? '连接中' : '连接'}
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
