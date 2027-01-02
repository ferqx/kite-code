import type { NativeSettingsRequestPort } from './native-bridge';
import type {
  NativePluginMcpOperation,
  NativePluginMcpResult,
  NativePluginMcpSubmission,
  NativeRegistryCredentialUpdate,
} from './plugin-bridge';

type Facts = Extract<NativePluginMcpResult, { kind: 'settings.plugins.mcp' }>;
type Result = Awaited<ReturnType<NativeSettingsRequestPort['request']>>;
type Scope = {
  generation: number;
  expectedStoreId: string;
  pluginId: string;
  serverId: string;
  revision: string;
  workspaceId?: string;
  sessionId?: string;
  app: boolean;
  token: boolean;
};

function receipt(
  result: Result,
  operation?: NativePluginMcpOperation,
  commandId?: string,
): NativePluginMcpSubmission {
  if (
    !result ||
    !('kind' in result) ||
    result.kind !== 'settings.plugins.mcp.submission' ||
    !('submission' in result) ||
    (operation && operation !== result.submission.operation) ||
    (commandId && commandId !== result.submission.commandId)
  )
    throw Error('plugin_mcp_scope_changed');
  return result.submission;
}

export type PluginActions = ReturnType<typeof createPluginActions>;

// Credentials belong to the installed app. A connection has a separate, optional
// session observation, which is never sent to the account endpoint.
export function createPluginActions(bridge: NativeSettingsRequestPort, scope: Scope) {
  const {
    generation,
    expectedStoreId,
    pluginId,
    serverId,
    revision,
    workspaceId,
    sessionId,
    app,
    token,
  } = scope;
  const profile = { generation, expectedStoreId, pluginId, serverId };
  const account = { method: 'settings.plugins.account' as const, ...profile, revision };
  function session() {
    if (!workspaceId || !sessionId) throw Error('plugin_mcp_session_unavailable');
    return { ...profile, workspaceId, sessionId };
  }
  let connection: { account: number; source: number } | undefined;
  function accountStatus(value: Result) {
    if (
      !value ||
      !('kind' in value) ||
      value.kind !== 'settings.plugins.account' ||
      !('serverId' in value) ||
      value.serverId !== serverId ||
      !Number.isSafeInteger(value.observationId) ||
      value.observationId < 1 ||
      typeof value.credentialPresent !== 'boolean' ||
      typeof value.requiresLogin !== 'boolean'
    )
      throw Error('plugin_mcp_scope_changed');
    return value;
  }
  async function readSession(refresh = false): Promise<Facts> {
    const value = await bridge.request({
      method: 'settings.plugins.mcp.read',
      ...session(),
      ...(refresh && { refresh: true as const }),
    });
    if (
      !value ||
      !('kind' in value) ||
      value.kind !== 'settings.plugins.mcp' ||
      !('serverId' in value) ||
      value.serverId !== serverId ||
      !Number.isSafeInteger(value.observationId) ||
      value.observationId < 1 ||
      typeof value.admitted !== 'boolean' ||
      !Array.isArray(value.submissions)
    )
      throw Error('plugin_mcp_scope_changed');
    return value;
  }
  async function read(skipSession = false, refresh = false): Promise<Facts> {
    if (!app) return readSession(refresh);
    const { observationId, credentialPresent, requiresLogin, submission, anonymousReady } =
      accountStatus(await bridge.request({ ...account, operation: 'status' }));
    const usable = (credentialPresent || !!anonymousReady) && !requiresLogin;
    // Preserve older pending connection requests, but never make a successful
    // sign-in depend on access to the current project or its MCP directory.
    const source =
      sessionId && workspaceId && (!skipSession || usable)
        ? await readSession().catch(() => undefined)
        : undefined;
    connection = source ? { account: observationId, source: source.observationId } : undefined;
    const submissions = [...(source?.submissions ?? [])];
    if (submission) submissions.push(submission);
    return {
      kind: 'settings.plugins.mcp',
      serverId,
      observationId,
      credentialPresent,
      ...(anonymousReady && { anonymousReady }),
      canWrite: true,
      admitted: usable && source ? source.admitted : true,
      canConnect: !!(usable && source?.canWrite && source.canConnect),
      ready: sessionId && workspaceId ? (usable ? source?.ready : false) : anonymousReady,
      loginAllowed: requiresLogin,
      canClearAuthorization: !token && credentialPresent,
      ...(token
        ? { registryCredential: { header: 'authorization' as const, canWrite: true } }
        : { directLogin: true as const }),
      ...(usable && source?.reason && { reason: source.reason }),
      submissions,
    };
  }
  async function submit(operation: NativePluginMcpOperation, observationId: number) {
    if (app && (operation === 'login' || operation === 'clear' || operation === 'revoke')) {
      return receipt(await bridge.request({ ...account, operation, observationId }), operation);
    }
    if (app) {
      if (!connection || connection.account !== observationId)
        throw Error('plugin_mcp_observation_changed');
      observationId = connection.source;
      connection = undefined;
    }
    return receipt(
      await bridge.request({
        method: 'settings.plugins.mcp.submit',
        ...session(),
        observationId,
        operation,
      }),
      operation,
    );
  }
  async function original(
    operation: 'lookup' | 'cancel',
    commandId: string,
    expected: NativePluginMcpOperation,
  ) {
    const result =
      app && commandId.startsWith('plugin-oauth-')
        ? await bridge.request({ ...account, operation, commandId })
        : await bridge.request({
            method:
              operation === 'lookup'
                ? 'settings.plugins.mcp.lookup'
                : 'settings.plugins.mcp.cancel',
            ...session(),
            commandId,
          });
    return receipt(result, expected, commandId);
  }
  async function credential(
    observationId: number,
    update: NativeRegistryCredentialUpdate,
    attemptId?: string,
  ) {
    if (app) {
      if (!token || (update.operation === 'save' && typeof update.secret !== 'string'))
        throw Error('plugin_mcp_scope_changed');
      const reply = await bridge.request(
        update.operation === 'clear'
          ? { ...account, operation: 'clear', observationId }
          : {
              ...account,
              operation: 'save',
              observationId,
              secret: update.secret!,
              ...(attemptId && { attemptId }),
            },
      );
      const status = accountStatus(reply);
      if (status.connectionError) throw Error(status.connectionError);
      return status.credentialPresent;
    }
    const reply = await bridge.request({
      method: 'settings.plugins.mcp.credential',
      ...session(),
      observationId,
      ...update,
    });
    if (
      !reply ||
      !('kind' in reply) ||
      reply.kind !== 'settings.plugins.mcp.credential' ||
      !('credentialPresent' in reply)
    )
      throw Error('registry_credential_result_unavailable');
    return reply.credentialPresent;
  }
  return {
    read,
    submit,
    original,
    credential,
    serverId,
    session,
    hasSession: !!sessionId && !!workspaceId,
  };
}
