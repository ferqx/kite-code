import type { Execution, Interaction } from '@kite-ai/client';
import type { Message } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';

import type { NativeToolExecution } from './tool-messages-bridge';

const loginDefinition = 'builtin.mcp.sources/mcp.auth.login';
const dynamicTool = /^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/;
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const needsLogin = (code: unknown) =>
  code === 'mcp_oauth_login_required' || code === 'mcp_oauth_reauth_required';

export function nativeMcpToolLoginLive(
  tool: NativeToolExecution,
  questions: readonly Interaction[],
  jobs: readonly NativeToolExecution[],
  submitted: ReadonlySet<string>,
): Message['mcpLogin'] {
  if (
    tool.kind !== 'tool' ||
    !dynamicTool.test(tool.definitionId) ||
    !tool.runId ||
    !['dispatching', 'running'].includes(tool.status) ||
    tool.cancelRequestedAt !== null
  )
    return;
  const owned = jobs.filter(
    (job) =>
      job.kind === 'job' &&
      job.runId === null &&
      job.parentExecutionId === tool.id &&
      job.originStoreId === tool.originStoreId &&
      job.sessionId === tool.sessionId &&
      job.definitionId === loginDefinition &&
      job.definitionVersion === '1',
  );
  if (owned.length === 1) {
    const job = owned[0]!;
    if (job.cancelRequestedAt !== null) return;
    if (!['planned', 'dispatching', 'running'].includes(job.status)) return;
    if (job.status !== 'planned' && job.authorization?.dispatched === true) return 'authorizing';
    const waitingForHuman = questions.some(
      (card) =>
        card.kind === 'approval' &&
        card.state === 'pending' &&
        card.originStoreId === job.originStoreId &&
        card.sessionId === job.sessionId &&
        card.presentationSessionId === tool.sessionId &&
        card.runId === job.runId &&
        card.executionId === job.id &&
        card.definitionId === job.definitionId &&
        card.definitionVersion === job.definitionVersion &&
        !submitted.has(card.id),
    );
    return waitingForHuman ? 'approval' : 'preparing';
  }
  if (owned.length) return;
  const pending = questions.filter((card) => {
    const request = record(card.request);
    const failed = record(request?.failedTool);
    return (
      card.kind === 'question' &&
      card.state === 'pending' &&
      request?.kind === 'mcp_provider_action' &&
      request.originalStoreId === tool.originStoreId &&
      request.sessionId === tool.sessionId &&
      typeof request.serverId === 'string' &&
      needsLogin(request.sourceCode) &&
      card.originStoreId === tool.originStoreId &&
      card.sessionId === tool.sessionId &&
      card.presentationSessionId === tool.sessionId &&
      card.runId === tool.runId &&
      card.executionId === tool.id &&
      card.definitionId === tool.definitionId &&
      card.definitionVersion === tool.definitionVersion &&
      failed?.executionId === tool.id &&
      failed.definitionId === tool.definitionId &&
      failed.definitionVersion === tool.definitionVersion &&
      !submitted.has(card.id)
    );
  });
  return pending.length === 1 ? 'required' : undefined;
}

export function nativeMcpToolLoginReceipt(
  tool: Pick<Execution, 'kind' | 'definitionId' | 'status'>,
  content: string,
  details: Record<string, unknown> | undefined,
): 'authenticated' | 'later' | 'denied' | 'failed' | 'cancelled' | 'unknown' | undefined {
  // An MCP server's own tools/call result contains content; it cannot assert a local login.
  if (
    tool.kind !== 'tool' ||
    !dynamicTool.test(tool.definitionId) ||
    !['failed', 'outcome_unknown'].includes(tool.status) ||
    !details ||
    'content' in details ||
    details.providerAuthRequired !== true ||
    details.adapterAttempted !== true ||
    details.replayed !== false ||
    !needsLogin(details.sourceCode) ||
    content.split('\n', 1)[0] !== `provider_auth_required: ${details.sourceCode}`
  )
    return;
  if (details.choice === 'later' && details.authentication === null) return 'later';
  const login = record(details.authentication);
  if (details.choice !== 'login' || !login || typeof login.commandId !== 'string') return;
  if (login.status === 'outcome_unknown') return 'unknown';
  if (typeof login.executionId !== 'string') return;
  if (login.status === 'succeeded') return 'authenticated';
  if (login.status === 'cancelled') return 'cancelled';
  if (login.status === 'failed') return login.approvalDenied === true ? 'denied' : 'failed';
  return undefined;
}

/** Only host-confirmed failure outcomes are translated; provider text is never displayed. */
export function nativeMcpLoginFailureCopy(
  status: ReturnType<typeof nativeMcpToolLoginReceipt>,
  details: Record<string, unknown> | undefined,
) {
  if (status !== 'failed') return undefined;
  switch (record(details?.authentication)?.failureCode) {
    case 'mcp_oauth_timeout':
      return displayText('settings', 'authorizationTimedOut');
    case 'mcp_oauth_browser_unavailable':
      return displayText('settings', 'cannotOpenBrowser');
    case 'mcp_credential_store_locked':
      return displayText('settings', 'credentialStoreLocked');
    case 'mcp_credential_store_unavailable':
      return displayText('settings', 'credentialStoreInaccessible');
    case 'mcp_oauth_login_failed':
      return displayText('settings', 'authorizationIncomplete');
    default:
      return undefined;
  }
}

/** Translate the exact built-in login question for display only; answer values stay unchanged. */
export function nativeMcpLoginQuestionCopy(
  card: Interaction,
  storeId: string,
  sessionId: string,
): Interaction {
  const request = record(card.request);
  const failed = record(request?.failedTool);
  const schema = record(request?.schema);
  const properties = record(schema?.properties);
  const action = record(properties?.action);
  const choices = action?.oneOf;
  if (
    card.kind !== 'question' ||
    card.state !== 'pending' ||
    card.originStoreId !== storeId ||
    card.sessionId !== sessionId ||
    card.presentationSessionId !== sessionId ||
    !card.runId ||
    !dynamicTool.test(card.definitionId) ||
    request?.kind !== 'mcp_provider_action' ||
    request.originalStoreId !== storeId ||
    request.sessionId !== sessionId ||
    !needsLogin(request.sourceCode) ||
    typeof request.serverId !== 'string' ||
    failed?.executionId !== card.executionId ||
    failed.definitionId !== card.definitionId ||
    failed.definitionVersion !== card.definitionVersion ||
    schema?.type !== 'object' ||
    schema.additionalProperties !== false ||
    !Array.isArray(schema.required) ||
    schema.required.length !== 1 ||
    schema.required[0] !== 'action' ||
    !properties ||
    Object.keys(properties).length !== 1 ||
    !Array.isArray(choices) ||
    choices.length !== 2 ||
    record(choices[0])?.const !== 'login' ||
    record(choices[1])?.const !== 'later'
  )
    return card;
  const title = displayText('settings', 'mcpSigninRequired');
  return {
    ...card,
    request: {
      ...request,
      title,
      schema: {
        title,
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: {
            title: displayText('settings', 'signInToMCP'),
            oneOf: [
              {
                const: 'login',
                title: displayText('settings', 'mcpAuthStatusSignIn'),
                description: displayText('settings', 'authorizeInBrowserNoAutomaticRetry'),
              },
              {
                const: 'later',
                title: displayText('settings', 'later'),
                description: displayText('settings', 'continueChatWithoutSigningIn'),
              },
            ],
          },
        },
      },
    } as Interaction['request'],
  };
}
