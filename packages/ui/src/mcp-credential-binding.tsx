import type { Interaction } from '@kite-ai/client';
import { useRef, useState } from 'react';
import { displayText, useTranslation } from './desktop/i18n';

import { Button } from './desktop/ui';
import type { InteractionAnswer } from './interactions';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const closed = (value: unknown, keys: string[]) => {
  const row = object(value);
  return row &&
    Object.keys(row).length === keys.length &&
    keys.every((key) => Object.hasOwn(row, key))
    ? row
    : undefined;
};
const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function source(value: unknown, kind?: string) {
  const row = closed(value, ['kind', 'pathDigest', 'rootIdentity']);
  return (
    !!row &&
    typeof row.kind === 'string' &&
    ['user', 'workspace'].includes(row.kind) &&
    (!kind || row.kind === kind) &&
    hash(row.pathDigest) &&
    hash(row.rootIdentity)
  );
}
function readSet(value: unknown) {
  const row = closed(value, [
    'scopeDigest',
    'user',
    'workspace',
    'approvalEtag',
    'bindingEtag',
    'variablesDigest',
  ]);
  const read = (value: unknown, kind: string) => {
    const row = closed(value, ['identity', 'etag', 'error']);
    return (
      !!row &&
      source(row.identity, kind) &&
      (row.etag === null || hash(row.etag)) &&
      row.error === null
    );
  };
  return (
    !!row &&
    hash(row.scopeDigest) &&
    hash(row.variablesDigest) &&
    read(row.user, 'user') &&
    (row.workspace === null || read(row.workspace, 'workspace')) &&
    [row.approvalEtag, row.bindingEtag].every((value) => value === null || hash(value))
  );
}
export function isMcpCredentialBinding(interaction: Interaction) {
  return (
    object(interaction.request)?.kind === 'mcp_credential_binding' ||
    (interaction.kind === 'question' &&
      interaction.definitionId === 'builtin.mcp.sources/mcp.credential.bind')
  );
}
function sourceAnswerError(cause: unknown) {
  const failure = cause as { code?: unknown; message?: unknown } | undefined;
  const code = failure?.code ?? failure?.message;
  if (
    code === 'interaction_observation_changed' ||
    code === 'interaction_scope_mismatch' ||
    code === 'native_selection_changed' ||
    code === 'view_not_ready'
  )
    return displayText('interaction', 'waitForSessionAndBinding');
  return displayText('interaction', 'credentialBindingUnavailableCheckOriginalSubmission');
}

export function mcpCredentialDecisions(interaction: Interaction) {
  const request = object(interaction.request);
  const decisions = ['bind', 'revoke', 'cancel'] as const;
  const keys = [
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
  ];
  if (
    !closed(request, keys) ||
    interaction.kind !== 'question' ||
    interaction.definitionVersion !== '1' ||
    interaction.definitionId !== `builtin.mcp.sources/mcp.credential.bind` ||
    request!.kind !== 'mcp_credential_binding' ||
    request!.executionId !== interaction.executionId ||
    request!.originalStoreId !== interaction.originStoreId ||
    request!.sessionId !== interaction.sessionId ||
    typeof request!.instruction !== 'string' ||
    !readSet(request!.readSet) ||
    JSON.stringify(request!.choices) !== JSON.stringify(decisions)
  )
    return;
  const server = closed(request!.server, [
    'id',
    'name',
    'source',
    'rawEntryDigest',
    'transportDigest',
    'transport',
    'enabled',
    'admitted',
    'reason',
  ]);
  if (
    !server ||
    typeof server.id !== 'string' ||
    !/^mcp-[a-f0-9]{64}$/.test(server.id) ||
    typeof server.name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(server.name) ||
    !source(server.source) ||
    !hash(server.rawEntryDigest) ||
    !hash(server.transportDigest) ||
    typeof server.transport !== 'string' ||
    !['http', 'stdio'].includes(server.transport) ||
    typeof server.enabled !== 'boolean' ||
    typeof server.admitted !== 'boolean' ||
    !(server.reason === null || typeof server.reason === 'string')
  )
    return;
  const sourceIdentity = object(server.source);
  const reads = object(request!.readSet);
  const observed =
    typeof sourceIdentity?.kind === 'string' ? object(reads?.[sourceIdentity.kind]) : undefined;
  const configuredIdentity = object(observed?.identity);
  if (
    !['kind', 'pathDigest', 'rootIdentity'].every(
      (key) => sourceIdentity?.[key] === configuredIdentity?.[key],
    ) ||
    !hash(request!.authProfileDigest) ||
    !hash(request!.credentialReferenceDigest) ||
    !Number.isSafeInteger(request!.expiresAt) ||
    Number(request!.expiresAt) <= 0
  )
    return;
  return decisions;
}

export function McpCredentialBinding({
  interaction,
  disabled,
  onAnswer,
}: {
  interaction: Interaction;
  disabled: boolean;
  onAnswer?: (interaction: Interaction, answer: InteractionAnswer) => void | Promise<void>;
}) {
  const localize = useTranslation('interaction');

  const decisions = mcpCredentialDecisions(interaction);
  const flight = useRef(false);
  const [answerState, setAnswerState] = useState<'idle' | 'submitting' | 'sent'>('idle');
  const [error, setError] = useState('');
  if (!decisions)
    return <p role="alert">{localize('exactMCPCredentialBindingUnavailableCannotAnswer')}</p>;
  const answerDisabled = disabled || answerState !== 'idle';
  return (
    <section aria-label={localize('mcpCredentialBinding')}>
      <p>{localize('reviewThisSourceFingerprintThisDoesNot')}</p>
      <pre>{JSON.stringify(interaction.request, null, 2)}</pre>
      <div className="actions" aria-busy={answerState === 'submitting' || undefined}>
        {decisions.map((decision) => (
          <Button
            key={decision}
            type="button"
            disabled={answerDisabled}
            onClick={async () => {
              if (answerDisabled || flight.current || !onAnswer) return;
              flight.current = true;
              setAnswerState('submitting');
              setError('');
              try {
                await onAnswer(interaction, { kind: 'question', answers: { decision } });
                setAnswerState('sent');
              } catch (cause) {
                setAnswerState('idle');
                setError(sourceAnswerError(cause));
              } finally {
                flight.current = false;
              }
            }}
          >
            {decision}
          </Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
