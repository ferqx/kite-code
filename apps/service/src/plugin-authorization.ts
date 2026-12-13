import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { McpOAuthSessionError } from './mcp-oauth-session';

// An interactive desktop credential setup. No Session command, MCP connection,
// tool invocation, approval decision or renderer-provided URL enters this port.
export const pluginAuthorizationPath = '/internal/desktop/plugin-authorization';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const commandId = z.string().regex(/^plugin-oauth-[a-f0-9-]{36}$/);
const scope = {
  expectedStoreId: id,
  workspaceId: id,
  sessionId: id,
  pluginId: z.string().regex(/^plugin-[0-9a-f]{64}$/),
  serverId: z.string().regex(/^mcp-[0-9a-f]{64}$/),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  installation: z.string().regex(/^[0-9a-f]{64}$/),
};
export const pluginAuthorizationRequest = z.discriminatedUnion('operation', [
  z.strictObject({ ...scope, operation: z.literal('status') }),
  z.strictObject({ ...scope, operation: z.literal('login') }),
  z.strictObject({ ...scope, operation: z.literal('lookup'), commandId }),
  z.strictObject({ ...scope, operation: z.literal('cancel'), commandId }),
]);
const failure = z.enum([
  'mcp_oauth_scope_changed',
  'mcp_oauth_login_unavailable',
  'mcp_oauth_serial_unavailable',
  'mcp_oauth_timeout',
  'mcp_oauth_browser_unavailable',
  'mcp_oauth_authorization_url_invalid',
  'mcp_oauth_discovery_failed',
  'mcp_oauth_registration_failed',
  'mcp_oauth_login_failed',
  'mcp_oauth_publication_unknown',
  'mcp_oauth_cleanup_unknown',
  'mcp_credential_store_locked',
  'mcp_credential_store_unavailable',
]);
export const pluginAuthorizationResult = z
  .strictObject({
    commandId,
    operation: z.literal('login'),
    phase: z.enum(['pending', 'completed', 'cancelled', 'failed', 'outcome_unknown']),
    browserOpened: z.boolean(),
    cancellable: z.literal(true).optional(),
    error: failure.optional(),
  })
  .nullable();
type Scope = Pick<z.infer<typeof pluginAuthorizationRequest>, keyof typeof scope>;
type Result = NonNullable<z.infer<typeof pluginAuthorizationResult>>;
export type PluginAuthorizationPort = (
  input: z.infer<typeof pluginAuthorizationRequest>,
) => Promise<Result | null>;
type Verify = () => Promise<void>;
type Login = (
  input: Scope,
  signal: AbortSignal,
  verify: Verify,
  opened: () => void,
) => Promise<void>;
type Attempt = {
  key: string;
  owner: string;
  controller: AbortController;
  result: Result;
  done: Promise<void>;
};
export function createPluginAuthorization(login: Login) {
  const attempts = new Map<string, Attempt>();
  let closing = false;
  async function run(attempt: Attempt, input: Scope, verify: Verify) {
    const { controller } = attempt;
    const finish = (phase: Result['phase'], error?: Result['error']) => {
      const { commandId, browserOpened } = attempt.result;
      attempt.result = {
        operation: 'login',
        commandId,
        browserOpened,
        phase,
        ...(error && { error }),
      };
    };
    try {
      await login(input, controller.signal, verify, () => {
        if (!controller.signal.aborted) attempt.result = { ...attempt.result, browserOpened: true };
      });
      finish('completed');
    } catch (cause) {
      const code =
        cause instanceof McpOAuthSessionError ? cause.code : (cause as { code?: unknown })?.code;
      if (code === 'mcp_oauth_publication_unknown' || code === 'mcp_oauth_cleanup_unknown') {
        finish('outcome_unknown', code);
      } else if (controller.signal.aborted || code === 'mcp_oauth_cancelled') {
        finish('cancelled');
      } else {
        const safe = failure.safeParse(code);
        finish('failed', safe.success ? safe.data : 'mcp_oauth_login_failed');
      }
    }
  }
  return {
    async handle(
      input: Parameters<PluginAuthorizationPort>[0],
      verify: Verify,
    ): ReturnType<PluginAuthorizationPort> {
      const { expectedStoreId, workspaceId, sessionId, pluginId, serverId, revision } = input;
      const owner = JSON.stringify([
        expectedStoreId,
        workspaceId,
        pluginId,
        serverId,
        input.installation,
      ]);
      const key = JSON.stringify([owner, sessionId, revision]);
      const prior = attempts.get(key);
      if (input.operation === 'status') return prior?.result ?? null;
      if (input.operation !== 'login') {
        if (!prior || prior.result.commandId !== input.commandId)
          throw new McpOAuthSessionError('mcp_oauth_scope_changed');
        if (input.operation === 'cancel' && prior.result.phase === 'pending') {
          prior.controller.abort();
          await prior.done;
        }
        return prior.result;
      }
      if (
        closing ||
        [...attempts.values()].some(
          (task) =>
            task.owner === owner &&
            (task.result.phase === 'pending' || task.result.phase === 'outcome_unknown'),
        )
      )
        throw new McpOAuthSessionError('mcp_operation_pending');
      if (attempts.size >= 64) {
        const oldest = [...attempts.values()].find(
          (task) => task.result.phase !== 'pending' && task.result.phase !== 'outcome_unknown',
        );
        if (!oldest) throw new McpOAuthSessionError('mcp_operation_pending');
        attempts.delete(oldest.key);
      }
      const attempt: Attempt = {
        key,
        owner,
        controller: new AbortController(),
        result: {
          operation: 'login',
          commandId: `plugin-oauth-${randomUUID()}`,
          phase: 'pending',
          browserOpened: false,
          cancellable: true,
        },
        done: Promise.resolve(),
      };
      attempts.set(key, attempt);
      attempt.done = run(attempt, input, verify);
      return attempt.result;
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
