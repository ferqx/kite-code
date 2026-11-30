/** Private host inputs; only name and url come from the model. */
export type RegistrationOwner = Readonly<{
  storeId: string;
  sessionId: string;
  workspaceId: string;
  runId: string;
  executionId: string;
  subjectId: string;
}>;

export type RegistrationQuestion = Readonly<{
  kind: 'mcp_source_registration';
  owner: RegistrationOwner;
  scope: 'workspace';
  allowConnection: true;
  name: string;
  url: string;
  readSetDigest: string;
}>;

export type RegistrationAnswer = Readonly<{
  id: string;
  revision: string;
  question: RegistrationQuestion;
  decision: 'approved' | 'rejected' | 'cancel';
}>;

export function parseConversationMcpSource(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  const record = input as Record<string, unknown>;
  if (Object.keys(record).length !== 2) return;
  const { name, url } = record;
  if (
    typeof name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) ||
    typeof url !== 'string' ||
    url.length > 2048 ||
    !/^https:\/\//i.test(url) ||
    /[\s\\?#\p{Cc}\p{Cf}]/u.test(url)
  )
    return;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname)
      return;
    return { name, url: parsed.href };
  } catch {
    return;
  }
}

export type RegistrationConflict =
  | 'workspace_name_exists'
  | 'user_name_exists'
  | 'workspace_endpoint_exists';

/** Use names, not stable server IDs (ordinary user/workspace IDs share names).
 * Read valid workspace transports regardless of trust or enabled state. */
export function conversationMcpRegistrationConflict(
  proposed: { name: string; url: string },
  entries: readonly { name: string; source: 'user' | 'workspace'; url?: string }[],
): RegistrationConflict | undefined {
  if (entries.some((entry) => entry.name === proposed.name && entry.source === 'workspace'))
    return 'workspace_name_exists';
  if (entries.some((entry) => entry.name === proposed.name && entry.source === 'user'))
    return 'user_name_exists';
  if (
    entries.some(
      (entry) =>
        entry.source === 'workspace' &&
        entry.url &&
        parseConversationMcpSource({ name: proposed.name, url: entry.url })?.url === proposed.url,
    )
  )
    return 'workspace_endpoint_exists';
  return undefined;
}

function sameQuestion(a: RegistrationQuestion, b: RegistrationQuestion) {
  return (
    a.kind === b.kind &&
    a.scope === b.scope &&
    a.allowConnection === b.allowConnection &&
    a.name === b.name &&
    a.url === b.url &&
    a.readSetDigest === b.readSetDigest &&
    a.owner.storeId === b.owner.storeId &&
    a.owner.sessionId === b.owner.sessionId &&
    a.owner.workspaceId === b.owner.workspaceId &&
    a.owner.runId === b.owner.runId &&
    a.owner.executionId === b.owner.executionId &&
    a.owner.subjectId === b.owner.subjectId
  );
}

/** Trusted adapter must source answers from the durable interaction store and dispatch an
 * idempotent Host Action; it must never expose these ports directly as model tools. */
export async function prepareConversationMcpRegistration<ReadSet>(
  input: unknown,
  owner: RegistrationOwner,
  signal: AbortSignal,
  host: {
    observe(
      owner: RegistrationOwner,
      proposed: { name: string; url: string },
    ): Promise<{ readSet: ReadSet; digest: string; conflict?: RegistrationConflict }>;
    ask(question: RegistrationQuestion): Promise<{ id: string; revision: string }>;
    accepted(owner: RegistrationOwner, id: string): Promise<RegistrationAnswer | null>;
  },
) {
  const entry = parseConversationMcpSource(input);
  if (!entry) return { status: 'invalid_endpoint' } as const;
  const bound = Object.freeze({ ...owner });
  signal.throwIfAborted();
  const observed = await host.observe(bound, entry);
  signal.throwIfAborted();
  if (observed.conflict) return { status: 'conflict', conflict: observed.conflict } as const;
  const question = Object.freeze({
    kind: 'mcp_source_registration',
    owner: bound,
    scope: 'workspace',
    allowConnection: true,
    ...entry,
    readSetDigest: observed.digest,
  } satisfies RegistrationQuestion);
  const requested = await host.ask(question);
  signal.throwIfAborted();
  const answer = await host.accepted(bound, requested.id);
  signal.throwIfAborted();
  if (
    !answer ||
    answer.id !== requested.id ||
    answer.revision !== requested.revision ||
    !sameQuestion(answer.question, question)
  )
    return { status: 'unverified' } as const;
  if (answer.decision !== 'approved') return { status: 'not_approved' } as const;
  const fresh = await host.observe(bound, entry);
  signal.throwIfAborted();
  if (fresh.conflict || fresh.digest !== question.readSetDigest)
    return { status: 'stale' } as const;
  return {
    status: 'prepared',
    owner: bound,
    interactionId: answer.id,
    decisionRevision: answer.revision,
    action: {
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp.sources',
      actionId: 'mcp.source.add',
      definitionVersion: '1',
      input: {
        scope: 'workspace',
        name: entry.name,
        entry: { type: 'http', url: entry.url },
        expectedReadSet: fresh.readSet,
      },
    },
  } as const;
}
