import type { NativeUserMcpFacts, NativeUserMcpOperation } from './mcp-bridge';
import type { NativeSettingsRequestPort } from './native-bridge';
import { mcpSettingsError } from './native-mcp-feedback';
import type { McpLoginPrompt } from './native-mcp-login-dialog';
import type { PluginSession } from './native-plugin-mcp-settings';
import type { NativeInstalledPlugin, NativePluginMcpOperation } from './plugin-bridge';

type Add = Extract<NativeUserMcpOperation, { kind: 'add' }>;
type Source = NativeUserMcpFacts['sources'][number];
type Receipt = { commandId: string; phase: string; error?: string };
export const mcpLoginRequired = (code?: string) =>
  code === 'mcp_oauth_login_required' || code === 'mcp_oauth_reauth_required';

export function matchingMcp(facts: NativeUserMcpFacts | undefined, operation: Add) {
  const { entry, name } = operation;
  return (
    facts?.sources.filter(
      (source) =>
        source.configured &&
        (entry.type === 'http'
          ? source.transport === 'http' &&
            source.address?.replace(/\/$/u, '') === entry.url.replace(/\/$/u, '')
          : source.transport === 'stdio' && source.name === name),
    ) ?? []
  );
}

export async function waitForMcp<R extends Receipt>(
  receipt: R,
  lookup: (commandId: string) => Promise<R>,
  current: () => boolean,
) {
  const deadline = Date.now() + 3 * 60_000;
  while (receipt.phase === 'pending' || receipt.phase === 'submitting') {
    if (!current()) return;
    if (Date.now() >= deadline) break;
    await new Promise<void>((resolve) => setTimeout(resolve, 500));
    if (!current()) return;
    receipt = await lookup(receipt.commandId);
  }
  return current() ? receipt : undefined;
}

export function mcpOperationFailure(
  receipt: Receipt,
  operation?: NativeUserMcpOperation,
  source?: Source,
) {
  if (receipt.error === 'mcp_command_not_found')
    return '找不到启动命令。请安装此 MCP 所需的程序后重试。';
  if (receipt.phase === 'failed') return mcpSettingsError(receipt.error, operation, source);
  if (receipt.phase === 'cancelled') return '操作已取消，可以重试。';
  return '暂时无法确认 MCP 操作结果，请在设置中查看原操作。';
}

export async function pluginMcpLoginPrompts(
  bridge: NativeSettingsRequestPort,
  session: PluginSession,
  plugin: NativeInstalledPlugin,
  origin: HTMLElement,
  current: () => boolean,
  options?: {
    probe?: boolean;
    reauthenticate?: boolean;
    onConnectionFailure?(message: string): void;
  },
): Promise<McpLoginPrompt[]> {
  const prompts: McpLoginPrompt[] = [];
  for (const item of plugin.mcp) {
    if (!current()) break;
    if (!item.available || item.transport !== 'streamable-http' || !item.serverId) continue;
    const scope = { ...session, pluginId: plugin.pluginId, serverId: item.serverId };
    const read = async () => {
      const response = await bridge.request({ method: 'settings.plugins.mcp.read', ...scope });
      if (
        current() &&
        response &&
        'kind' in response &&
        response.kind === 'settings.plugins.mcp' &&
        'serverId' in response &&
        response.serverId === scope.serverId &&
        'submissions' in response
      )
        return response;
      return undefined;
    };
    const run = async (operation: NativePluginMcpOperation, observationId: number) => {
      if (!current()) return;
      const receipt = (response: Awaited<ReturnType<typeof bridge.request>>, id?: string) => {
        if (
          !response ||
          !('kind' in response) ||
          response.kind !== 'settings.plugins.mcp.submission' ||
          !('submission' in response) ||
          response.submission.operation !== operation ||
          (id && response.submission.commandId !== id)
        )
          throw Error('暂时无法确认插件 MCP 操作结果，请在设置中查看原操作。');
        return response.submission;
      };
      return waitForMcp(
        receipt(
          await bridge.request({
            method: 'settings.plugins.mcp.submit',
            ...scope,
            observationId,
            operation,
          }),
        ),
        async (commandId) =>
          receipt(
            await bridge.request({ method: 'settings.plugins.mcp.lookup', ...scope, commandId }),
            commandId,
          ),
        current,
      );
    };
    try {
      let facts = await read();
      if (
        !facts?.admitted ||
        !facts.canWrite ||
        facts.reason === 'mcp_server_not_selected' ||
        facts.submissions.some(({ phase }) =>
          ['submitting', 'pending', 'outcome_unknown'].includes(phase),
        )
      )
        continue;
      let reauthenticate = options?.reauthenticate === true;
      if (!facts.loginAllowed || (facts.credentialPresent && !reauthenticate)) {
        if (options?.probe === false || !facts.canConnect) continue;
        const connected = await run('connect', facts.observationId);
        if (!mcpLoginRequired(connected?.error)) {
          if (
            connected &&
            connected.phase !== 'completed' &&
            connected.error !== 'mcp_connection_exists'
          )
            options?.onConnectionFailure?.(
              `${item.name}：${mcpOperationFailure(connected, { kind: 'connect', serverId: scope.serverId })}`,
            );
          continue;
        }
        reauthenticate = connected?.error === 'mcp_oauth_reauth_required';
        facts = await read();
      }
      if (!facts?.loginAllowed || (facts.credentialPresent && !reauthenticate)) continue;
      prompts.push({
        id: scope.serverId,
        name: item.name,
        origin,
        async login() {
          const latest = await read();
          if (!current()) return;
          if (
            !latest?.admitted ||
            !latest.canWrite ||
            latest.reason === 'mcp_server_not_selected' ||
            ((!latest.credentialPresent || reauthenticate) && !latest.loginAllowed)
          )
            throw Error('此 MCP 的登录状态已变化，请在设置中查看。');
          if (!latest.credentialPresent || reauthenticate) {
            const login = await run('login', latest.observationId);
            if (!login) return;
            if (login.phase !== 'completed')
              throw Error(mcpOperationFailure(login, { kind: 'login', serverId: scope.serverId }));
            reauthenticate = false;
          }
          const ready = await read();
          if (!current()) return;
          if (!ready?.canConnect)
            throw Error('已登录。当前会话暂时无法连接此 MCP，请在设置中查看。');
          const connected = await run('connect', ready.observationId);
          if (connected && connected.phase !== 'completed')
            throw Error(
              mcpOperationFailure(connected, { kind: 'connect', serverId: scope.serverId }),
            );
        },
      });
    } catch {
      if (current())
        options?.onConnectionFailure?.(`暂时无法确认 ${item.name} 的连接状态，请在设置中查看。`);
    }
  }
  return prompts;
}
