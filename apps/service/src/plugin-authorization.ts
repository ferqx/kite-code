import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { McpOAuthSessionError } from './mcp-oauth-session';
import { createPluginAccounts } from './plugin-accounts';

// A paired desktop account action never accepts a workspace, URL, MCP tool or approval decision.
export const pluginAuthorizationPath = '/internal/desktop/plugin-authorization';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const commandId = z.string().regex(/^plugin-oauth-[a-f0-9-]{36}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const scope = {
  expectedStoreId: id,
  pluginId: z.string().regex(/^plugin-[0-9a-f]{64}$/),
  serverId: z.string().regex(/^mcp-[0-9a-f]{64}$/),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  installation: digest,
};
export const pluginAuthorizationRequest = z.discriminatedUnion('operation', [
  z.strictObject({ ...scope, operation: z.literal('status') }),
  z.strictObject({
    ...scope,
    operation: z.enum(['login', 'clear', 'revoke']),
    observation: digest,
  }),
  z.strictObject({
    ...scope,
    operation: z.literal('save'),
    observation: digest,
    secret: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[!-~]+$/u),
  }),
  z.strictObject({ ...scope, operation: z.enum(['lookup', 'cancel']), commandId }),
]);
export const pluginAuthorizationError = z.enum([
  'mcp_operation_pending',
  'mcp_oauth_scope_changed',
  'mcp_oauth_serial_unavailable',
  'mcp_oauth_timeout',
  'mcp_oauth_browser_unavailable',
  'mcp_oauth_authorization_url_invalid',
  'mcp_oauth_discovery_failed',
  'mcp_oauth_registration_failed',
  'mcp_oauth_login_failed',
  'mcp_oauth_revocation_unknown',
  'mcp_oauth_publication_unknown',
  'mcp_oauth_cleanup_unknown',
  'mcp_registry_credential_scope_changed',
  'mcp_registry_credential_observation_changed',
  'mcp_registry_credential_busy',
  'mcp_registry_credential_outcome_unknown',
  'mcp_credential_store_locked',
  'mcp_credential_store_unavailable',
]);
const submission = z.strictObject({
  commandId,
  operation: z.enum(['login', 'clear', 'revoke']),
  phase: z.enum(['pending', 'completed', 'cancelled', 'failed', 'outcome_unknown']),
  browserOpened: z.boolean().optional(),
  cancellable: z.literal(true).optional(),
  revocationUnsupported: z.literal(true).optional(),
  error: pluginAuthorizationError.optional(),
});
export const pluginAuthorizationResult = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('status'),
    credentialPresent: z.boolean(),
    requiresLogin: z.boolean(),
    observation: digest,
    submission: submission.optional(),
  }),
  z.strictObject({ kind: z.literal('submission'), submission }),
]);
export type AppAccountInput = z.infer<typeof pluginAuthorizationRequest>;
type Receipt = z.infer<typeof submission>;
export type PluginAuthorizationPort = (
  input: AppAccountInput,
) => Promise<z.infer<typeof pluginAuthorizationResult>>;
type Verify = () => Promise<void>;
type Attempt = { controller: AbortController; result: Receipt; done: Promise<void> };
const unresolved = (task: Attempt) =>
  task.result.phase === 'pending' || task.result.phase === 'outcome_unknown';

export function createPluginAuthorization(...settings: Parameters<typeof createPluginAccounts>) {
  const accounts = createPluginAccounts(...settings);
  const attempts = new Map<string, Attempt>();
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
        account.authorize(input, task.controller.signal, () => {
          if (!task.controller.signal.aborted)
            task.result = { ...task.result, browserOpened: true };
        }),
      );
      return { kind: 'submission', submission: task.result };
    },
    async close() {
      closing = true;
      for (const task of attempts.values())
        if (task.result.phase === 'pending') task.controller.abort();
      await Promise.all([...attempts.values()].map((task) => task.done));
      attempts.clear();
    },
  };
}
