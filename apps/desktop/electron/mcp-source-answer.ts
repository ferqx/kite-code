import {
  type AnswerInteractionRequest,
  ClientError,
  canonicalModelBody,
  type Interaction,
  validateMcpCommandRequest,
} from '@kite-ai/client';

import {
  nativeMcpRegistrationDefinition,
  nativeMcpRegistrationKind,
  nativeMcpRegistrationSubject,
} from '../src/native-mcp-registration-question';

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const closed = (value: unknown, keys: string[]) =>
  Object.keys(object(value)).sort().join(',') === keys.sort().join(',');
const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
/** Guard the nonsecret decision before the ordinary answer journal can durably save it. */
export function verifyNativeMcpSourceAnswer(
  card: Interaction,
  answer: AnswerInteractionRequest['answer'],
  storeId: string,
): void {
  const q = object(card.request);
  const answers = object(object(answer).answers);
  if (
    q.kind === nativeMcpRegistrationKind ||
    (card.kind === 'question' && card.definitionId === nativeMcpRegistrationDefinition)
  ) {
    if (
      !nativeMcpRegistrationSubject(card, storeId, card.sessionId) ||
      !closed(answer, ['kind', 'answers']) ||
      answer.kind !== 'question' ||
      !closed(answers, ['decision']) ||
      typeof answers.decision !== 'string' ||
      !['approved', 'rejected', 'cancel'].includes(answers.decision)
    )
      throw new ClientError('mcp_source_question_invalid');
    return;
  }
  if (
    q.kind !== 'mcp_credential_binding' &&
    (card.kind !== 'question' || card.definitionId !== 'builtin.mcp.sources/mcp.credential.bind')
  )
    return;
  const fail = (): never => {
    throw new ClientError('mcp_source_question_invalid');
  };
  const decisions = ['bind', 'revoke', 'cancel'];
  if (
    card.kind !== 'question' ||
    card.state !== 'pending' ||
    card.definitionVersion !== '1' ||
    card.definitionId !== `builtin.mcp.sources/mcp.credential.bind` ||
    card.originStoreId !== storeId ||
    q.originalStoreId !== storeId ||
    q.executionId !== card.executionId ||
    q.sessionId !== card.sessionId ||
    q.kind !== 'mcp_credential_binding' ||
    !closed(q, [
      'kind',
      'executionId',
      'originalStoreId',
      'sessionId',
      'server',
      'readSet',
      'choices',
      'instruction',
      'authProfileDigest',
      'credentialReferenceDigest',
      'expiresAt',
    ]) ||
    typeof q.instruction !== 'string' ||
    canonicalModelBody(q.choices) !== canonicalModelBody(decisions) ||
    !closed(answer, ['kind', 'answers']) ||
    answer.kind !== 'question' ||
    !closed(answers, ['decision']) ||
    typeof answers.decision !== 'string' ||
    !decisions.includes(answers.decision)
  )
    fail();
  const server = object(q.server),
    source = object(server.source),
    reads = object(q.readSet),
    read = object(reads[String(source.kind)]);
  if (
    !closed(server, [
      'id',
      'name',
      'source',
      'rawEntryDigest',
      'transportDigest',
      'transport',
      'enabled',
      'admitted',
      'reason',
    ]) ||
    typeof server.name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(server.name) ||
    !hash(server.rawEntryDigest) ||
    !hash(server.transportDigest) ||
    (server.transport !== 'http' && server.transport !== 'stdio') ||
    typeof server.enabled !== 'boolean' ||
    typeof server.admitted !== 'boolean' ||
    (server.reason !== null && typeof server.reason !== 'string') ||
    !['user', 'workspace'].includes(source.kind as string)
  )
    fail();
  if (canonicalModelBody(source) !== canonicalModelBody(read.identity)) fail();
  try {
    validateMcpCommandRequest({
      expectedStoreId: storeId,
      commandId: 'credential-binding',
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp.sources',
      actionId: 'mcp.credential.bind',
      definitionVersion: '1',
      input: {
        serverId: server.id,
        expectedReadSet: q.readSet,
        expiresAt: q.expiresAt,
      },
    });
  } catch {
    fail();
  }
  if (!hash(q.authProfileDigest) || !hash(q.credentialReferenceDigest)) fail();
}
