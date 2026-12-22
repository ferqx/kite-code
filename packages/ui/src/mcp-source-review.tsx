import type { Interaction } from '@kite-ai/client';
import { useEffect, useRef, useState } from 'react';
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
export function isMcpSourceReview(interaction: Interaction) {
  const kind = object(interaction.request)?.kind;
  return (
    kind === 'mcp_source_approval' ||
    kind === 'mcp_credential_binding' ||
    (interaction.kind === 'question' &&
      [
        'builtin.mcp.sources/mcp.source.approve',
        'builtin.mcp.sources/mcp.credential.bind',
      ].includes(interaction.definitionId))
  );
}
type ManagedProof = {
  pluginId: string;
  revision: string;
  name: string;
  id: string;
  pathDigest: string;
  local: boolean;
};
type ReviewFacts = { decisions: readonly string[]; managed?: ManagedProof; workspaceName?: string };

function sourceAnswerError(cause: unknown, managed: boolean) {
  const failure = cause as { code?: unknown; message?: unknown } | undefined;
  const code = failure?.code ?? failure?.message;
  if (
    code === 'interaction_observation_changed' ||
    code === 'interaction_scope_mismatch' ||
    code === 'native_selection_changed' ||
    code === 'view_not_ready'
  )
    return managed
      ? displayText('interaction', 'waitForChatSyncAndRetryWhen')
      : displayText('interaction', 'waitForTheCurrentSessionAndSource');
  return managed
    ? displayText('interaction', 'approvalUnconfirmedCheckOriginalSubmission')
    : displayText('interaction', 'sourceReviewUnavailableCheckOriginalSubmission');
}

function sourceReviewFacts(interaction: Interaction): ReviewFacts | undefined {
  const request = object(interaction.request),
    binding = request?.kind === 'mcp_credential_binding',
    declaredManaged = request !== undefined && Object.hasOwn(request, 'managedPlugin');
  const decisions = binding ? ['bind', 'revoke', 'cancel'] : ['approved', 'rejected', 'cancel'];
  const keys = [
    'kind',
    'executionId',
    'originalStoreId',
    'sessionId',
    'server',
    'readSet',
    'choices',
    'instruction',
    ...(binding ? ['authProfileDigest', 'credentialReferenceDigest', 'expiresAt'] : ['schema']),
    ...(declaredManaged && !binding ? ['managedPlugin'] : []),
  ];
  if (
    !closed(request, keys) ||
    interaction.kind !== 'question' ||
    interaction.definitionVersion !== '1' ||
    interaction.definitionId !==
      `builtin.mcp.sources/${binding ? 'mcp.credential.bind' : 'mcp.source.approve'}` ||
    request!.kind !== (binding ? 'mcp_credential_binding' : 'mcp_source_approval') ||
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
  let managed: ManagedProof | undefined;
  if (declaredManaged) {
    const marker = closed(request!.managedPlugin, ['pluginId', 'revision']);
    if (
      binding ||
      !marker ||
      typeof marker.pluginId !== 'string' ||
      !/^plugin-[a-f0-9]{64}$/.test(marker.pluginId) ||
      typeof marker.revision !== 'string' ||
      !/^[a-f0-9]{40}:[a-f0-9]{64}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        marker.revision,
      ) ||
      sourceIdentity?.kind !== 'workspace' ||
      configuredIdentity?.kind !== 'workspace' ||
      sourceIdentity.rootIdentity !== configuredIdentity.rootIdentity ||
      typeof sourceIdentity.pathDigest !== 'string'
    )
      return;
    managed = {
      pluginId: marker.pluginId,
      revision: marker.revision,
      name: server.name,
      id: server.id,
      pathDigest: sourceIdentity.pathDigest,
      local: server.transport === 'stdio',
    };
  } else if (
    !['kind', 'pathDigest', 'rootIdentity'].every(
      (key) => sourceIdentity?.[key] === configuredIdentity?.[key],
    ) ||
    (!binding && sourceIdentity?.kind !== 'workspace')
  )
    return;
  if (binding) {
    if (
      !hash(request!.authProfileDigest) ||
      !hash(request!.credentialReferenceDigest) ||
      !Number.isSafeInteger(request!.expiresAt) ||
      Number(request!.expiresAt) <= 0
    )
      return;
  } else {
    const schema = closed(request!.schema, [
      'type',
      'additionalProperties',
      'required',
      'properties',
    ]);
    const properties = closed(schema?.properties, ['decision']),
      decision = closed(properties?.decision, ['type', 'enum']);
    if (
      schema?.type !== 'object' ||
      schema.additionalProperties !== false ||
      JSON.stringify(schema.required) !== '["decision"]' ||
      decision?.type !== 'string' ||
      JSON.stringify(decision.enum) !== JSON.stringify(decisions)
    )
      return;
  }
  return {
    decisions,
    ...(managed ? { managed } : !binding ? { workspaceName: server.name } : {}),
  };
}

export function mcpSourceDecisions(interaction: Interaction): readonly string[] | undefined {
  const facts = sourceReviewFacts(interaction);
  return facts?.managed ? undefined : facts?.decisions;
}

async function validManagedProof(proof: ManagedProof): Promise<boolean> {
  const digest = async (body: Record<string, string>) => {
    const raw = new TextEncoder().encode(JSON.stringify(body));
    const bytes = await crypto.subtle.digest('SHA-256', raw);
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  };
  // Fixed key order matches the canonical managed-source owner inputs.
  const [server, path] = await Promise.all([
    digest({
      domain: 'kite-managed-plugin-mcp-server-v1',
      name: proof.name,
      pluginId: proof.pluginId,
    }),
    digest({
      domain: 'kite-managed-plugin-mcp-source-v1',
      pluginId: proof.pluginId,
      revision: proof.revision,
    }),
  ]);
  return `mcp-${server}` === proof.id && path === proof.pathDigest;
}
export function McpSourceReview({
  interaction,
  disabled,
  onAnswer,
}: {
  interaction: Interaction;
  disabled: boolean;
  onAnswer?: (interaction: Interaction, answer: InteractionAnswer) => void | Promise<void>;
}) {
  const localize = useTranslation('interaction');

  const facts = sourceReviewFacts(interaction);
  const managed = facts?.managed;
  const sourceName = managed?.name ?? facts?.workspaceName;
  const [verification, setVerification] = useState<{ interaction: Interaction; ok: boolean }>();
  const flight = useRef(false);
  const [answerState, setAnswerState] = useState<'idle' | 'submitting' | 'sent'>('idle');
  const [error, setError] = useState('');
  const verified = verification?.interaction === interaction ? verification.ok : undefined;
  useEffect(() => {
    const current = sourceReviewFacts(interaction)?.managed;
    if (!current) return;
    let retired = false;
    void validManagedProof(current).then(
      (ok) => {
        if (!retired) setVerification({ interaction, ok });
      },
      () => {
        if (!retired) setVerification({ interaction, ok: false });
      },
    );
    return () => {
      retired = true;
    };
  }, [interaction]);
  const decisions = facts?.decisions;
  if (!decisions || (managed && verified === false))
    return managed ? (
      <p role="alert">{localize('cannotVerifyThisMCPSourceRequest')}</p>
    ) : (
      <p role="alert">{localize('exactMCPSourceReviewUnavailableCannotAnswer')}</p>
    );
  const waiting = !!managed && verified !== true;
  const answerDisabled = disabled || waiting || answerState !== 'idle';
  return (
    <section aria-label={localize('mcpSourceReview')}>
      {sourceName ? (
        <>
          <p>
            {localize('allowMCP')}
            {sourceName}
            {localize('asASourceForThisWorkspace')}
          </p>
          <p>
            {managed?.local
              ? localize('whenConnectedKiteStartsThePluginS')
              : localize('allowingThisSourceDoesNotConnectOr')}
          </p>
        </>
      ) : (
        <>
          <p>{localize('reviewThisSourceFingerprintThisDoesNot')}</p>
          <pre>{JSON.stringify(interaction.request, null, 2)}</pre>
        </>
      )}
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
                setError(sourceAnswerError(cause, !!managed));
              } finally {
                flight.current = false;
              }
            }}
          >
            {managed
              ? decision === 'approved'
                ? localize('allowSource')
                : decision === 'rejected'
                  ? localize('deny')
                  : localize('cancel')
              : decision}
          </Button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
