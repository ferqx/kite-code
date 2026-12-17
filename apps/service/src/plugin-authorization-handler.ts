import { createHash, randomUUID } from 'node:crypto';
import { publicAppEndpoint } from './agent-marketplace-apps';
import { McpOAuthSessionError } from './mcp-oauth-session';
import { readAppTools } from './plugin-account-tools';
import { type AccountPublication, createPluginAccounts } from './plugin-accounts';
import {
  appConnectionErrorCode,
  type PluginAuthorizationPort,
  pluginAuthorizationError,
  type PluginAuthorizationReceipt as Receipt,
} from './plugin-authorization';
import { createProfileAppConnections } from './profile-app-connections';

type Verify = () => Promise<void>;
type Attempt = {
  publication?: AccountPublication;
  checking?: Promise<void>;
  controller: AbortController;
  result: Receipt;
  done: Promise<void>;
};
const unresolved = (task: Attempt) =>
  task.result.phase === 'pending' || task.result.phase === 'outcome_unknown';

export function createPluginAuthorization(...settings: Parameters<typeof createPluginAccounts>) {
  const accounts = createPluginAccounts(...settings);
  const connections = createProfileAppConnections(settings[0].options, accounts);
  const attempts = new Map<string, Attempt>();
  const connecting = new Map<string, AbortController>();
  const reads = new Map<AbortController, { key: string; done: Promise<unknown> }>();
  const lifetime = new AbortController();
  let closing = false;
  async function run(attempt: Attempt, action: () => Promise<'completed' | 'not_supported'>) {
    const { controller } = attempt;
    const finish = (phase: Receipt['phase'], extras: Partial<Receipt> = {}) => {
      const { operation, commandId, browserOpened } = attempt.result;
      attempt.result = { operation, commandId, browserOpened, phase, ...extras };
    };
    try {
      const result = await action();
      finish('completed', result === 'not_supported' ? { revocationUnsupported: true } : {});
    } catch (cause) {
      const code = (cause as { code?: unknown })?.code;
      if (
        code === 'mcp_oauth_publication_unknown' ||
        code === 'mcp_oauth_cleanup_unknown' ||
        code === 'mcp_oauth_revocation_unknown'
      ) {
        finish('outcome_unknown', { error: code });
      } else if (controller.signal.aborted || code === 'mcp_oauth_cancelled') {
        finish('cancelled');
      } else {
        const safe = pluginAuthorizationError.safeParse(code);
        finish('failed', { error: safe.success ? safe.data : 'mcp_oauth_login_failed' });
      }
    }
  }
  return {
    connections,
    async handle(
      input: Parameters<PluginAuthorizationPort>[0],
      verify: Verify,
      signal: AbortSignal,
    ): ReturnType<PluginAuthorizationPort> {
      if (closing) throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      if (input.operation === 'publicTools') {
        const url = publicAppEndpoint(input.entryId);
        if (!url || reads.size >= 8)
          throw new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');
        // A public read has no installation or account. Bind the short-lived
        // transport to the trusted release only, outside any credential scope.
        const key = createHash('sha256')
          .update(JSON.stringify(['public', input.entryId, url]))
          .digest('hex');
        const controller = new AbortController();
        const reader = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(15000)]);
        let denied = false;
        const done = readAppTools(
          { expectedStoreId: input.expectedStoreId, pluginId: `plugin-${key}`, installation: key },
          { id: `mcp-${key}`, url },
          settings[0].options.http,
          verify,
          () => reader.throwIfAborted(),
          reader,
          () => {
            denied = true;
          },
        );
        reads.set(controller, { key, done });
        try {
          const result = await done;
          reader.throwIfAborted();
          return result;
        } catch {
          if (denied && !reader.aborted) return { kind: 'authorizationRequired' };
          throw new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');
        } finally {
          reads.delete(controller);
        }
      }
      const account = accounts(input, verify);
      const key = account.identity;
      if (input.operation === 'cancelConnection') {
        connecting.get(JSON.stringify([key, input.attemptId]))?.abort();
        return { kind: 'connectionCancelled' };
      }
      const prior = attempts.get(key);
      if ('commandId' in input) {
        if (!prior || prior.result.commandId !== input.commandId)
          throw new McpOAuthSessionError('mcp_oauth_scope_changed');
        if (input.operation === 'cancel' && prior.result.cancellable) {
          prior.controller.abort();
          await prior.done;
        }
        const publication = prior.publication;
        if (
          input.operation === 'lookup' &&
          !account.bearer &&
          publication &&
          prior.result.phase === 'outcome_unknown' &&
          prior.result.error === 'mcp_oauth_publication_unknown'
        ) {
          // A remote revocation or cleanup cannot be proved by a local vault read.
          const reconcile = async () => {
            const checking = AbortSignal.any([signal, lifetime.signal]);
            if (!(await account.confirmPublication(publication, checking)) || closing) return;
            if (prior.result.operation !== 'login') await connections.invalidate(input.serverId);
            else void connections.changed(input.serverId).catch(() => {});
            prior.publication = undefined;
            prior.result = {
              commandId: prior.result.commandId,
              operation: prior.result.operation,
              browserOpened: prior.result.browserOpened,
              phase: 'completed',
              ...(publication.unsupported && { revocationUnsupported: true }),
            };
          };
          prior.checking ??= reconcile().finally(() => {
            prior.checking = undefined;
          });
          await prior.checking;
        }
        return { kind: 'submission', submission: prior.result };
      }
      if (input.operation === 'status') {
        const status = await account.read(signal);
        const latest = attempts.get(key)?.result;
        return {
          kind: 'status',
          ...status,
          ...(!account.bearer &&
            account.automatic &&
            !status.credentialPresent &&
            connections.ready(input.expectedStoreId, input.pluginId, input.serverId) && {
              anonymousReady: true as const,
              requiresLogin: false,
            }),
          ...(latest && latest.phase !== 'completed' && { submission: latest }),
        };
      }
      if (prior && unresolved(prior)) throw new McpOAuthSessionError('mcp_operation_pending');
      if (input.operation === 'tools') {
        if (reads.size >= 8) throw new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');
        const controller = new AbortController();
        const reader = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(15000)]);
        const done = account.tools(reader);
        reads.set(controller, { key, done });
        try {
          const result = await done;
          reader.throwIfAborted();
          if (result.credentialRefreshed) void connections.changed(input.serverId).catch(() => {});
          return result;
        } catch {
          throw new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');
        } finally {
          reads.delete(controller);
        }
      }
      for (const [controller, read] of reads) if (read.key === key) controller.abort();
      if (account.bearer) {
        if (input.operation !== 'save' && input.operation !== 'clear')
          throw new McpOAuthSessionError('mcp_oauth_scope_changed');
        if (input.operation === 'save' && input.attemptId) {
          const id = JSON.stringify([key, input.attemptId]);
          if (connecting.has(id)) throw new McpOAuthSessionError('mcp_operation_pending');
          const controller = new AbortController();
          connecting.set(id, controller);
          const opening = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
          try {
            const saved = await account.write(input, AbortSignal.any([signal, opening]));
            // A vault write and a successful MCP handshake are separate outcomes.
            try {
              await connections.changed(input.serverId, opening);
            } catch (error) {
              if (controller.signal.aborted) return { kind: 'status', ...saved };
              const parsed = appConnectionErrorCode.safeParse(
                error instanceof Error && 'code' in error ? error.code : undefined,
              );
              const connectionError = opening.aborted
                ? ('mcp_connection_timeout' as const)
                : parsed.success
                  ? parsed.data
                  : ('mcp_connection_failed' as const);
              return { kind: 'status', ...saved, connectionError };
            }
            return { kind: 'status', ...saved };
          } finally {
            connecting.delete(id);
          }
        }
        const saved = await account.write(
          input.operation === 'save' ? input : { ...input, operation: 'clear' },
          signal,
        );
        if (input.operation === 'save') void connections.changed(input.serverId).catch(() => {});
        else await connections.invalidate(input.serverId);
        return { kind: 'status', ...saved };
      }
      if (input.operation === 'save') throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      if (attempts.size >= 64 && !prior) {
        const completed = [...attempts].find(([, task]) => !unresolved(task));
        if (!completed) throw new McpOAuthSessionError('mcp_operation_pending');
        attempts.delete(completed[0]);
      }
      const task: Attempt = {
        controller: new AbortController(),
        result: {
          operation: input.operation,
          commandId: `plugin-oauth-${randomUUID()}`,
          phase: 'pending',
          ...(input.operation === 'login' && { browserOpened: false, cancellable: true as const }),
        },
        done: Promise.resolve(),
      };
      attempts.set(key, task);
      task.done = run(task, async () => {
        // Only an explicit connect may turn a live challenge into browser login.
        // A failed transport or malformed catalogue must never launch OAuth.
        if (account.automatic && input.operation === 'login') {
          const signal = task.controller.signal;
          const status = await account.read(signal);
          if (status.observation !== input.observation)
            throw new McpOAuthSessionError('mcp_oauth_scope_changed');
          if (!status.credentialPresent && !account.challenged()) {
            await verify();
            signal.throwIfAborted();
            const cancel = () => void connections.invalidate(input.serverId).catch(() => {});
            signal.addEventListener('abort', cancel, { once: true });
            try {
              await connections.changed(input.serverId);
              signal.throwIfAborted();
              if (connections.ready(input.expectedStoreId, input.pluginId, input.serverId))
                return 'completed';
            } catch {
              signal.throwIfAborted();
              if (!account.challenged())
                throw new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');
            } finally {
              signal.removeEventListener('abort', cancel);
            }
            if (!account.challenged())
              throw new McpOAuthSessionError('mcp_plugin_catalogue_unavailable');
          }
        }
        const outcome = await account.authorize(
          input,
          task.controller.signal,
          (stage) => {
            if (!task.controller.signal.aborted)
              task.result = {
                ...task.result,
                browserOpened: true,
                ...(stage === 'callback' && { callbackReceived: true }),
              };
          },
          (publication) => {
            task.publication = publication;
          },
        );
        if (input.operation === 'login' && account.automatic)
          await connections.changed(input.serverId);
        else if (input.operation === 'login')
          void connections.changed(input.serverId).catch(() => {});
        else await connections.invalidate(input.serverId);
        return outcome;
      });
      return { kind: 'submission', submission: task.result };
    },
    async close() {
      closing = true;
      lifetime.abort();
      for (const controller of connecting.values()) controller.abort();
      for (const reader of reads.keys()) reader.abort();
      await Promise.allSettled([...reads.values()].map(({ done }) => done));
      for (const task of attempts.values())
        if (task.result.phase === 'pending') task.controller.abort();
      await Promise.all([...attempts.values()].map((task) => task.done));
      await Promise.allSettled([...attempts.values()].map((task) => task.checking));
      attempts.clear();
      await connections.close();
    },
  };
}
