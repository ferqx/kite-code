import { Button } from '@kite-ai/ui/desktop';
import { useEffect, useRef, useState } from 'react';
import type { NativeSettingsRequestPort } from './native-bridge';
import { mcpSettingsError } from './native-mcp-feedback';
import { type McpLoginPrompt, NativeMcpLoginDialog } from './native-mcp-login-dialog';
import { mcpLoginRequired, pluginMcpLoginPrompts, waitForMcp } from './native-storefront-mcp';
import type {
  NativeInstalledPlugin,
  NativePluginMcpResult,
  NativePluginMcpSubmission,
} from './plugin-bridge';

export type PluginSession = {
  generation: number;
  expectedStoreId: string;
  workspaceId: string;
  sessionId: string;
};
type Props = {
  bridge: NativeSettingsRequestPort;
  session?: PluginSession;
  plugin: NativeInstalledPlugin;
  serverId?: string;
  onReturnToSession(): void;
};

export function NativePluginMcpSettings({
  bridge,
  session,
  plugin,
  serverId,
  onReturnToSession,
}: Props) {
  const available = plugin.mcp.filter(
    (source) => source.available && source.serverId && (!serverId || source.serverId === serverId),
  );
  const [chosen, setChosen] = useState<string>();
  const active = available.find((source) => source.serverId === chosen) ?? available[0];
  if (!active?.serverId) return null;
  if (!plugin.enabled) return null;
  if (!session)
    return (
      <p className="plugin-settings-detail-note">
        {active.transport === 'stdio'
          ? '打开一条会话后，即可连接本地 STDIO 服务。'
          : '打开一条会话后，即可连接外部服务。'}
      </p>
    );
  return (
    <section className="plugin-settings-mcp" aria-label="配置插件 MCP">
      {!serverId && <h3>{available.length === 1 ? active.name : 'MCP 服务'}</h3>}
      {available.length > 1 && (
        <fieldset aria-label="选择 MCP 服务" className="plugin-settings-filters">
          {available.map((item) => (
            <Button
              key={item.serverId}
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={item.serverId === active.serverId}
              onClick={() => setChosen(item.serverId)}
            >
              {item.name}
            </Button>
          ))}
        </fieldset>
      )}
      <SourceControls
        key={JSON.stringify([
          session.generation,
          session.expectedStoreId,
          session.workspaceId,
          session.sessionId,
          plugin.pluginId,
          active.serverId,
        ])}
        bridge={bridge}
        generation={session.generation}
        expectedStoreId={session.expectedStoreId}
        workspaceId={session.workspaceId}
        sessionId={session.sessionId}
        pluginId={plugin.pluginId}
        plugin={plugin}
        serverId={active.serverId}
        onReturnToSession={onReturnToSession}
      />
    </section>
  );
}

type Operation = NativePluginMcpSubmission['operation'];
type NativePluginMcpFacts = Extract<NativePluginMcpResult, { kind: 'settings.plugins.mcp' }>;
const unresolved = (receipt: NativePluginMcpSubmission) =>
  ['submitting', 'pending', 'outcome_unknown'].includes(receipt.phase);
const requiresSourceApproval = (reason?: string | null) =>
  reason === 'mcp_project_approval_pending' || reason === 'mcp_project_approval_rejected';
const actionLabels: Record<Operation, string> = {
  approve: '确认来源',
  connect: '连接 MCP',
  login: '登录 MCP',
};

function SourceControls({
  bridge,
  generation,
  expectedStoreId,
  workspaceId,
  sessionId,
  pluginId,
  plugin,
  serverId,
  onReturnToSession,
}: PluginSession & {
  bridge: NativeSettingsRequestPort;
  pluginId: string;
  plugin: NativeInstalledPlugin;
  serverId: string;
  onReturnToSession(): void;
}) {
  const [facts, setFacts] = useState<NativePluginMcpFacts>();
  const [recent, setRecent] = useState<NativePluginMcpSubmission>();
  const [reading, setReading] = useState(true);
  const [busy, setBusy] = useState<Operation | 'lookup'>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loginPrompt, setLoginPrompt] = useState<McpLoginPrompt>();
  const active = useRef(false);
  const inFlight = useRef(false);
  const newestReturn = useRef(onReturnToSession);
  newestReturn.current = onReturnToSession;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh is an explicit observation token.
  useEffect(() => {
    let current = true;
    setReading(true);
    void bridge
      .request({
        method: 'settings.plugins.mcp.read',
        generation,
        expectedStoreId,
        workspaceId,
        sessionId,
        pluginId,
        serverId,
      })
      .then((result) => {
        if (!current) return;
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'settings.plugins.mcp' ||
          !('observationId' in result) ||
          !('serverId' in result) ||
          result.serverId !== serverId ||
          !('admitted' in result) ||
          !('submissions' in result)
        )
          throw Error('plugin_mcp_scope_changed');
        setFacts(result);
      })
      .catch(() => {
        if (!current) return;
        setFacts(undefined);
        setError('暂时无法读取此 MCP 的状态。');
      })
      .finally(() => {
        if (current) setReading(false);
      });
    return () => {
      current = false;
    };
  }, [bridge, generation, expectedStoreId, workspaceId, sessionId, pluginId, serverId, refresh]);

  const receipts = facts?.submissions ?? [];
  const existing = receipts.slice().reverse().find(unresolved);
  const receipt =
    existing && existing.commandId !== recent?.commandId
      ? existing
      : recent
        ? (receipts.find((item) => item.commandId === recent.commandId && !unresolved(item)) ??
          recent)
        : (existing ?? receipts.at(-1));
  const pending = Boolean(receipt && unresolved(receipt));
  const writable = facts?.canWrite === true && !reading && !busy && !pending;
  const canApprove = facts && !facts.admitted && requiresSourceApproval(facts.reason);
  const notSelected = facts?.reason === 'mcp_server_not_selected';
  const canConnect = facts?.admitted === true && !notSelected && facts.canConnect;
  const canLogin =
    facts?.admitted === true && !notSelected && facts.loginAllowed && !facts.credentialPresent;

  async function attempt(action: Operation | 'lookup', origin?: HTMLElement) {
    if (inFlight.current || !facts || reading) return;
    if (action === 'lookup') {
      if (!receipt || !unresolved(receipt)) return;
    } else if (
      !writable ||
      (action === 'approve' && !canApprove) ||
      (action === 'connect' && !canConnect) ||
      (action === 'login' && !canLogin)
    )
      return;
    const scope = { generation, expectedStoreId, workspaceId, sessionId, pluginId, serverId };
    const promptForLogin = async (reauthenticate = false) => {
      if (!origin) return;
      const [prompt] = await pluginMcpLoginPrompts(
        bridge,
        scope,
        { ...plugin, mcp: plugin.mcp.filter((item) => item.serverId === serverId) },
        origin,
        () => active.current,
        { probe: false, reauthenticate },
      );
      if (active.current && prompt) setLoginPrompt(prompt);
      if (active.current && !prompt && action === 'login') {
        setError('暂时无法确认此 MCP 的登录状态，请刷新后重试。');
        setRefresh((value) => value + 1);
      }
    };
    const request =
      action === 'lookup' && receipt
        ? { method: 'settings.plugins.mcp.lookup' as const, ...scope, commandId: receipt.commandId }
        : action !== 'lookup'
          ? {
              method: 'settings.plugins.mcp.submit' as const,
              ...scope,
              observationId: facts.observationId,
              operation: action,
            }
          : undefined;
    if (!request) return;
    inFlight.current = true;
    setBusy(action);
    setError('');
    if (action !== 'lookup') setRecent(undefined);
    try {
      if (action === 'login') {
        await promptForLogin();
        return;
      }
      const result = await bridge.request(request);
      if (!active.current) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'settings.plugins.mcp.submission' ||
        !('submission' in result) ||
        (action === 'lookup'
          ? result.submission.commandId !== receipt?.commandId ||
            result.submission.operation !== receipt.operation
          : result.submission.operation !== action)
      )
        throw Error('plugin_mcp_scope_changed');
      let returned = result.submission;
      if (action === 'connect') {
        const settled = await waitForMcp(
          returned,
          async (commandId) => {
            const reply = await bridge.request({
              method: 'settings.plugins.mcp.lookup',
              ...scope,
              commandId,
            });
            if (
              !reply ||
              !('kind' in reply) ||
              reply.kind !== 'settings.plugins.mcp.submission' ||
              !('submission' in reply) ||
              reply.submission.commandId !== commandId ||
              reply.submission.operation !== 'connect'
            )
              throw Error('plugin_mcp_scope_changed');
            return reply.submission;
          },
          () => active.current,
        );
        if (!settled) return;
        returned = settled;
        if (returned.phase === 'failed' && mcpLoginRequired(returned.error))
          await promptForLogin(returned.error === 'mcp_oauth_reauth_required');
      }
      setRecent(returned);
      if (!unresolved(returned)) {
        setRefresh((value) => value + 1);
        return;
      }
      if (action === 'approve' && returned.phase !== 'outcome_unknown') newestReturn.current();
    } catch (cause) {
      if (!active.current) return;
      const code = (cause as Error)?.message;
      setError(mcpSettingsError(code));
      if (action !== 'lookup') {
        // Re-read the existing state and durable originals rather than guessing that the action was never sent.
        setRefresh((value) => value + 1);
      }
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(undefined);
    }
  }

  const button = (operation: Operation) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={!writable}
      onClick={(event) => void attempt(operation, event.currentTarget)}
    >
      {busy === operation ? '提交中…' : actionLabels[operation]}
    </Button>
  );
  return (
    <div className="plugin-settings-mcp-controls" aria-busy={reading || !!busy}>
      {loginPrompt && (
        <NativeMcpLoginDialog
          prompt={loginPrompt}
          onClose={() => {
            setLoginPrompt(undefined);
            setRecent(undefined);
            setRefresh((value) => value + 1);
          }}
        />
      )}
      {error && (
        <p className="provider-notice" role="alert">
          {error}
        </p>
      )}
      {(!facts || facts.reason === 'plugin_mcp_stdio_unavailable') && !reading && !pending && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setError('');
            setRefresh((value) => value + 1);
          }}
        >
          刷新 MCP 状态
        </Button>
      )}
      {facts && !pending && (
        <>
          {facts.launch && (
            <p>
              启动命令与参数 <code>{facts.launch}</code>
            </p>
          )}
          {canApprove ? (
            <p>请在当前会话确认服务来源。</p>
          ) : facts.reason === 'plugin_mcp_stdio_unavailable' ? (
            <p>无法使用此插件的本地启动配置。请检查启动命令或所需运行时，再刷新状态。</p>
          ) : notSelected ? (
            <p>当前配置未选择此服务。</p>
          ) : !facts.admitted || (!canConnect && !canLogin) ? (
            <p>此会话暂时无法使用此 MCP。请检查插件与工作区设置。</p>
          ) : null}
          {receipt?.phase === 'failed' && (
            <p className="provider-notice" role="alert">
              {mcpSettingsError(receipt.error)}
            </p>
          )}
          {receipt?.phase === 'cancelled' && <p>操作已取消。</p>}
          {receipt?.phase === 'completed' && receipt.operation === 'connect' && (
            <p>此会话的连接请求已完成。</p>
          )}
          <div className="plugin-settings-mcp-actions">
            {canApprove && button('approve')}
            {canConnect && button('connect')}
            {canLogin && button('login')}
          </div>
        </>
      )}
      {pending && (
        <>
          <p>
            {receipt?.phase === 'outcome_unknown'
              ? '尚未确认结果。请核对原操作，不要重复提交。'
              : '操作尚未完成。'}
          </p>
          <div className="plugin-settings-mcp-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!!busy || reading}
              onClick={() => void attempt('lookup')}
            >
              核对原操作
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onReturnToSession}>
              返回会话
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
