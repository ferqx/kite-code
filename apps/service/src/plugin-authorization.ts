import { z } from 'zod';
import { pluginToolSummary } from './plugin-catalogue';

// Electron Main bundles this contract. Account and configuration code runs in the Service.
export const pluginAuthorizationPath = '/internal/desktop/plugin-authorization';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const commandId = z.string().regex(/^plugin-oauth-[a-f0-9-]{36}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
// A paired desktop account action never accepts a workspace, URL, MCP tool or approval decision.
const scope = {
  expectedStoreId: id,
  pluginId: z.string().regex(/^plugin-[0-9a-f]{64}$/),
  serverId: z.string().regex(/^mcp-[0-9a-f]{64}$/),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  installation: digest,
};
export const pluginAuthorizationRequest = z.discriminatedUnion('operation', [
  z.strictObject({
    expectedStoreId: id,
    operation: z.literal('publicTools'),
    entryId: z.string().regex(/^kite-apps:[a-z][a-z0-9-]{0,63}$/),
  }),
  z.strictObject({ ...scope, operation: z.literal('status') }),
  z.strictObject({ ...scope, operation: z.literal('tools') }),
  z.strictObject({
    ...scope,
    operation: z.enum(['login', 'clear', 'revoke']),
    observation: digest,
  }),
  z.strictObject({
    ...scope,
    operation: z.literal('save'),
    attemptId: z.string().uuid().optional(),
    observation: digest,
    secret: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[!-~]+$/u),
  }),
  z.strictObject({
    ...scope,
    operation: z.literal('cancelConnection'),
    attemptId: z.string().uuid(),
  }),
  z.strictObject({ ...scope, operation: z.enum(['lookup', 'cancel']), commandId }),
]);
export const pluginAuthorizationError = z.enum([
  'mcp_operation_pending',
  'mcp_plugin_catalogue_unavailable',
  'mcp_oauth_scope_changed',
  'mcp_oauth_serial_unavailable',
  'mcp_oauth_timeout',
  'mcp_oauth_issuer_mismatch',
  'mcp_oauth_browser_unavailable',
  'mcp_oauth_authorization_url_invalid',
  'mcp_oauth_discovery_failed',
  'mcp_oauth_registration_failed',
  'mcp_oauth_login_failed',
  'mcp_oauth_token_exchange_failed',
  'mcp_oauth_material_invalid',
  'mcp_oauth_credential_unavailable',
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
// Safe transport categories only. Responses and provider exception text stay in Service.
export const appConnectionErrorCode = z.enum([
  'mcp_app_credentials_unverified',
  'mcp_connection_failed',
  'mcp_connection_timeout',
  'mcp_registry_credential_rejected',
  'mcp_http_not_found',
  'mcp_http_endpoint_unsupported',
  'mcp_http_unauthorized',
  'mcp_http_forbidden',
  'mcp_http_rate_limited',
  'mcp_http_server_error',
  'mcp_http_response_failed',
  'mcp_http_request_failed',
  'mcp_http_connection_refused',
  'mcp_http_timeout',
  'mcp_http_destination_denied',
  'mcp_http_dns_unavailable',
  'mcp_http_proxy_connect_failed',
  'mcp_http_proxy_requires_https',
  'mcp_http_network_policy_unavailable',
  'mcp_http_redirect_denied',
  'mcp_http_configuration_invalid',
  'mcp_certificate_invalid',
  'mcp_credential_store_locked',
  'mcp_credential_store_unavailable',
]);
const submission = z.strictObject({
  commandId,
  operation: z.enum(['login', 'clear', 'revoke']),
  phase: z.enum(['pending', 'completed', 'cancelled', 'failed', 'outcome_unknown']),
  browserOpened: z.boolean().optional(),
  callbackReceived: z.literal(true).optional(),
  cancellable: z.literal(true).optional(),
  revocationUnsupported: z.literal(true).optional(),
  error: pluginAuthorizationError.optional(),
});
export const pluginAuthorizationResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('connectionCancelled') }),
  z.strictObject({ kind: z.literal('authorizationRequired') }),
  z.strictObject({
    kind: z.literal('status'),
    connectionError: appConnectionErrorCode.optional(),
    anonymousReady: z.literal(true).optional(),
    credentialPresent: z.boolean(),
    requiresLogin: z.boolean(),
    observation: digest,
    submission: submission.optional(),
  }),
  z.strictObject({ kind: z.literal('submission'), submission }),
  z.strictObject({
    kind: z.literal('tools'),
    snapshot: digest,
    protocol: z.string().max(32),
    tools: z.array(pluginToolSummary).max(1024),
    credentialRefreshed: z.literal(true).optional(),
  }),
]);
export type AppAccountInput = Exclude<
  z.infer<typeof pluginAuthorizationRequest>,
  { operation: 'publicTools' }
>;
export type PluginAuthorizationReceipt = z.infer<typeof submission>;
export type PluginAuthorizationPort = (
  input: z.infer<typeof pluginAuthorizationRequest>,
  signal?: AbortSignal,
) => Promise<z.infer<typeof pluginAuthorizationResult>>;
