import { randomUUID } from 'node:crypto';
import { McpOAuthSessionError } from './mcp-oauth-session';
import { createPluginAccounts } from './plugin-accounts';
import {
  type AppAccountInput,
  type PluginAuthorizationPort,
  pluginAuthorizationError,
  type PluginAuthorizationReceipt as Receipt,
} from './plugin-authorization';

type Verify = () => Promise<void>;
type Attempt = { controller: AbortController; result: Receipt; done: Promise<void> };
const unresolved = (task: Attempt) =>
  task.result.phase === 'pending' || task.result.phase === 'outcome_unknown';

export function createPluginAuthorization(...settings: Parameters<typeof createPluginAccounts>) {
  const accounts = createPluginAccounts(...settings);
  const attempts = new Map<string, Attempt>();
  const reads = new Map<AbortController, { key: string; done: Promise<unknown> }>();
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
    async handle(
      input: AppAccountInput,
      verify: Verify,
      signal: AbortSignal,
    ): ReturnType<PluginAuthorizationPort> {
      if (closing) throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      const account = accounts(input, verify);
      const key = account.identity;
      const prior = attempts.get(key);
      if ('commandId' in input) {
        if (!prior || prior.result.commandId !== input.commandId)
          throw new McpOAuthSessionError('mcp_oauth_scope_changed');
        if (input.operation === 'cancel' && prior.result.cancellable) {
          prior.controller.abort();
          await prior.done;
        }
        return { kind: 'submission', submission: prior.result };
      }
      if (input.operation === 'status') {
        const status = await account.read(signal);
        const latest = attempts.get(key)?.result;
        return {
          kind: 'status',
          ...status,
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
        return {
          kind: 'status',
          ...(await account.write(
            input.operation === 'save' ? input : { ...input, operation: 'clear' },
            signal,
          )),
        };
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
      task.done = run(task, () =>
        account.authorize(input, task.controller.signal, (stage) => {
          if (!task.controller.signal.aborted)
            task.result = {
              ...task.result,
              browserOpened: true,
              ...(stage === 'callback' && { callbackReceived: true }),
            };
        }),
      );
      return { kind: 'submission', submission: task.result };
    },
    async close() {
      closing = true;
      for (const reader of reads.keys()) reader.abort();
      await Promise.allSettled([...reads.values()].map(({ done }) => done));
      for (const task of attempts.values())
        if (task.result.phase === 'pending') task.controller.abort();
      await Promise.all([...attempts.values()].map((task) => task.done));
      attempts.clear();
    },
  };
}
