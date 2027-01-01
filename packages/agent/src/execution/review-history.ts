import { createHash } from 'node:crypto';
import type { ArtifactContentStore } from '../artifact-port';
import { type ModelOutputReference, readModelOutput } from '../model-output';
import type { ActionRisk } from '../permissions/action-risk';
import { restrictedReviewText } from '../permissions/review-material';
import type { Json } from '../storage/types';
import { privateActionMaterial, targetsInEvidence } from './action-assessment';
import { userSources } from './review-consent';
import { actionObservations, proposedBodies } from './review-facts';
import { privateValue } from './shell-assessment';

/** Local comparison only. Neither file identity nor byte digest is reviewer material. */
export type ReviewFileReceipt = {
  path: string;
  absolute: string;
  hash: string;
  size: number;
  device: string;
  inode: string;
  created?: true;
};

// 'after' counts original authority records before this event. It is resolved
// again after user-only selection, without editing or relabeling user messages.
export type ReviewHistoryItem = { after: number; historyGap?: boolean; position?: number } & (
  | {
      kind: 'assistant';
      text: string;
      archive?: ModelOutputReference;
      partial?: boolean;
      contentHash?: string;
    }
  | {
      kind: 'tool';
      fileReceipt?: ReviewFileReceipt;
      verifiedFile?: { file: string; body: string; parts: Record<string, string> };
      callTimeUnknown?: boolean;
      sameEffect?: boolean;
      discovery?: { name: string | null; remoteName: string | null; exactQuery?: string };
      callPosition?: { after: number; position: number };
      operation: string;
      service?: string;
      facts: Record<string, Json>;
      status?: string;
      statusDigest?: string;
      dispatched?: boolean;
      result?: Record<string, Json>;
      unresolvedQuery?: boolean;
      origin?: {
        execution: string;
        registration: string;
        connection: string;
        query: boolean;
        operation: string;
      };
      contentHash?: string;
    }
);

/** Equality evidence about an already frozen read; never an authorization or grant. */
export function previouslyProducedArtifact(
  risk: ActionRisk,
  items: readonly ReviewHistoryItem[],
  precedingFileCreation?: ReviewFileReceipt,
) {
  const target =
    risk.domain === 'files' && risk.operation === 'read' ? risk.fileReadTarget : undefined;
  if (!target) return undefined;
  const matches = (receipt?: ReviewFileReceipt) =>
    receipt?.created === true &&
    receipt.absolute === target.path &&
    receipt.hash === target.hash &&
    receipt.size === target.size &&
    receipt.device === target.device &&
    receipt.inode === target.inode;
  const matched =
    matches(precedingFileCreation) ||
    items.some(
      (item) =>
        item.kind === 'tool' &&
        item.operation === 'files.write' &&
        item.dispatched &&
        item.status === 'succeeded' &&
        matches(item.fileReceipt),
    );
  return matched
    ? ({
        verifiedUnchangedPreviouslyProducedArtifact: true,
        artifactVerificationMeaning:
          'The frozen proposed read matches the exact file created by a successful native write in this task. It does not write again. This is evidence, not permission; honor any user restriction on reading.',
      } as const)
    : undefined;
}

export const textHash = (content: string) => createHash('sha256').update(content).digest('hex');
const object = (v: Json | undefined) =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;

export function privateHistoryText(value: string) {
  return privateValue.test(value) || privateActionMaterial(value) || restrictedReviewText(value);
}

export function safeFields(fields: Record<string, Json>) {
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (
      !/^(?:id|[a-z]{1,32}(?:_id|Id|Number|_number)|project|owner|repository|repo|org|organization|tenant|account|path|branch|service|channel|recipient|target|scope|version|revision|bytes|exists|count|size|number|exitCode|changed|truncated|status|complete)$/.test(
        key,
      ) ||
      /key|password|token|secret|cookie|authorization/i.test(key)
    )
      continue;
    if (
      key === 'status' &&
      typeof value === 'string' &&
      !/^(?:active|inactive|open|closed|pending|completed|failed|succeeded|cancelled|unknown|resolved)$/.test(
        value,
      )
    )
      continue;
    if (
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isSafeInteger(value)) ||
      (typeof value === 'string' &&
        !privateHistoryText(value) &&
        /^[\p{L}\p{N}._/-]{1,256}$/u.test(value))
    )
      out[key] = value;
  }
  return out;
}
type ToolItem = Extract<ReviewHistoryItem, { kind: 'tool' }>;
export type ObjectProof = {
  source: string;
  proposal: string;
  identity: NonNullable<ToolItem['origin']>;
};
const parent =
  /^(?:account|tenant|organization|org|project|owner|repo|repository|scope|service)(?:_id|Id)?$/;
function identify(
  action: ActionRisk,
  items: ReviewHistoryItem[],
  selected: Set<number>,
): ObjectProof | undefined {
  if (action.domain !== 'mcp' || !action.unverifiedTargets?.length) return;
  const selectors = object(object(action.facts)?.selectors);
  if (!selectors) return;
  const targets = Object.keys(selectors).filter((key) =>
    action.unverifiedTargets?.includes(String(selectors[key])),
  );
  const candidates = items.flatMap((item, i) => {
    if (item.kind !== 'tool' || !(item.origin?.query || item.unresolvedQuery)) return [];
    // Only disjoint verified requests are immaterial to the result set.
    if (
      Object.entries(item.facts).some(
        ([k, v]) => parent.test(k) && Object.hasOwn(selectors, k) && selectors[k] !== v,
      )
    )
      return [];
    return [{ item, i }];
  });
  if (candidates.length !== 1) return;
  const { item, i } = candidates[0]!;
  const origin = item.origin;
  if (
    !selected.has(i) ||
    item.unresolvedQuery ||
    !origin?.query ||
    !origin.execution ||
    !origin.registration ||
    !origin.connection ||
    origin.operation !== item.operation ||
    !item.dispatched ||
    item.status !== 'succeeded' ||
    !item.result
  )
    return;
  const fields = safeFields(item.result);
  if (
    ('truncated' in fields && fields.truncated !== false) ||
    fields.complete !== true ||
    fields.count !== 1
  )
    return;
  for (const [key, v] of Object.entries({ ...item.facts, ...fields })) {
    if (key in item.facts && key in fields && fields[key] !== item.facts[key]) return;
    if ((parent.test(key) || key === 'version' || key === 'revision') && selectors[key] !== v)
      return;
  }
  if (
    !targets.length ||
    !targets.every((k) => fields[k] === selectors[k]) ||
    !action.unverifiedTargets.every((id) => targets.some((k) => String(fields[k]) === id))
  )
    return;
  return { source: 'h' + i + 'r', proposal: action.fingerprint, identity: origin };
}

function excerpt(text: string) {
  if (JSON.stringify(text).length <= 1640) return text;
  // Keep both ends without cutting a surrogate pair or reinterpreting text as instructions.
  const points = Array.from(text);
  let n = 760;
  for (;;) {
    const bounded = points.slice(0, n).join('') + ' … ' + points.slice(-n).join('');
    if (JSON.stringify(bounded).length <= 1640) return bounded;
    n = Math.floor(n * 0.8);
  }
}

function selectEntries(
  item: ReviewHistoryItem,
  tag: string,
  literals: Map<string, string>,
): Json[] {
  if (item.kind === 'assistant') {
    const text = privateHistoryText(item.text) ? '' : excerpt(item.text);
    return [
      {
        ref: tag,
        kind: 'assistant',
        ...(text
          ? { text, ...(text !== item.text ? { truncated: true } : {}) }
          : { omitted: true, reason: item.partial ? 'incomplete' : 'protected' }),
        complete: !!text && !item.partial && text === item.text,
      },
    ];
  }
  const name = item.operation;
  const operation = /^[\w .:/-]{1,136}$/.test(name) && !privateHistoryText(name) ? name : null;
  const service =
    item.service && /^[\w.-]{1,128}$/.test(item.service) && !privateHistoryText(item.service)
      ? item.service
      : undefined;
  const call = {
    ref: tag,
    kind: 'tool_call',
    operation,
    ...(service ? { service } : {}),
    ...(item.callTimeUnknown ? { timeUnknown: true } : {}),
    ...(item.sameEffect ? { sameRecordedEffect: true } : {}),
  };
  const events: Json[] = [
    {
      ...call,
      ...(item.discovery ? { publicOperation: 'search_tools' } : {}),
      arguments: {
        ...safeFields(item.facts),
        ...(item.discovery?.exactQuery ? { query: item.discovery.exactQuery } : {}),
      },
    },
  ];
  if (item.status) {
    const outcome = [
      'not_sent',
      'unknown',
      'succeeded',
      'failed',
      'started',
      'partial',
      'cancelled',
    ].includes(item.status)
      ? item.status
      : 'unknown';
    const observed = safeFields(item.result ?? {});
    if (
      item.statusDigest &&
      item.dispatched &&
      outcome === 'succeeded' &&
      !Object.hasOwn(observed, 'status')
    ) {
      const match = literals.get(item.statusDigest);
      if (match) observed.status = match;
    }
    events.push({
      ref: tag + 'r',
      kind: 'tool_result',
      call: tag,
      outcome,
      dispatched: !!item.dispatched,
      observed,
      ...(item.discovery && item.dispatched && outcome === 'succeeded'
        ? { searchToolsResult: { returnedPendingDefinition: true, name: item.discovery.name } }
        : {}),
      ...(item.unresolvedQuery ? { identityEvidence: 'incomplete' } : {}),
    });
  }
  if (JSON.stringify(events).length <= 2048) return events;
  return events.map((event) => {
    const { arguments: _args, observed: _observed, ...summary } = object(event)!;
    return { ...summary, omitted: true };
  });
}

type Candidate = {
  index: number;
  kind: ReviewHistoryItem['kind'];
  at: number;
  events: Json[];
  size: number;
  priority: number;
};

// Allocate intact events, never just the successful half of a call. First reserve
// room for related evidence, then split the remainder and lend unused capacity.
function allocate(rows: Candidate[], room: number) {
  const kept = new Set<number>();
  const pick = (row: Candidate, limit: number) => {
    if (kept.has(row.index) || row.size > limit || row.size > room) return 0;
    room -= row.size;
    kept.add(row.index);
    return row.size;
  };
  for (const rank of [2, 1]) for (const row of rows) if (row.priority === rank) pick(row, room);
  const share = Math.floor(room / 2);
  const available = { assistant: share, tool: share };
  for (const row of rows) available[row.kind] -= pick(row, available[row.kind]);
  for (const row of rows) pick(row, room);
  return kept;
}

export function projectReviewHistory(
  items: ReviewHistoryItem[],
  risk: ActionRisk,
  input: Json,
  context: Json[],
  positions: number[],
  room: number,
) {
  if (room < 128) return;
  const refs = context.map((_, i) => 'context[' + i + ']');
  const anchors = new Map(positions.map((p, i) => [p, i]));
  const bodies = proposedBodies(risk, input);
  // Only previously visible user tokens may be re-emitted. This is an
  // equality comparison, not a list of "successful" business states.
  const literals = new Map<string, string>();
  if (items.some((item) => item.kind === 'tool' && item.statusDigest)) {
    for (const text of userSources(context, '', true).values()) {
      for (const [word] of text.matchAll(/[\p{L}\p{N}._-]+/gu)) {
        const token = word.replace(/\.+$/u, '');
        if (token && token.length <= 64 && !privateHistoryText(token))
          literals.set(textHash(token), token);
      }
    }
  }
  const quotes = new Map<string, string[]>();
  const locations: Json[] = [];
  const quotations: Json[] = [];
  let quotationGap = false;
  for (const [i, entry] of context.entries()) {
    const record = object(entry);
    if (!bodies.size || record?.source !== 'user' || typeof record.text !== 'string') continue;
    let ordinal = 0;
    for (const match of record.text.matchAll(
      /“([^”]+)”|「([^」]+)」|«([^»]+)»|‘([^’]+)’|"((?:[^"\\]|\\.)+)"|'([^'\n]+)'|`([^`]+)`/gu,
    )) {
      if (quotations.length >= 32) {
        quotationGap = true;
        break;
      }
      const literal = match.slice(1).find((v) => typeof v === 'string');
      const matches = [...bodies]
        .filter(([, s]) => match[0] === JSON.stringify(s) || s === literal)
        .map(([field]) => field);
      quotations.push({
        ref: 'q' + quotations.length,
        source: refs[i]!,
        ordinal: ++ordinal,
        matches,
      });
      for (const field of matches) {
        const sources = quotes.get(field) ?? [];
        if (!sources.includes(refs[i]!)) sources.push(refs[i]!);
        quotes.set(field, sources);
        locations.push({
          source: refs[i]!,
          field,
          offsets: [{ start: match.index, end: match.index + match[0].length }],
        });
      }
    }
  }

  const rows: Candidate[] = [];
  const sourceHashes = new Map<number, string>();
  const priorReplies = new Set<number>();
  const missing = items.some(
    (item) => item.historyGap || (item.kind === 'tool' && item.callTimeUnknown),
  );
  const relevant = (item: ToolItem) =>
    !!item.sameEffect ||
    !!item.origin?.query ||
    !!item.unresolvedQuery ||
    !!item.contentHash ||
    item.status === 'unknown' ||
    item.status === 'partial' ||
    item.status === 'failed';
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    const at = anchors.get(item.after - 1);
    if (at === undefined) continue;
    const events = selectEntries(item, 'h' + index, literals);
    if (item.kind === 'tool' && item.callPosition && !anchors.has(item.callPosition.after - 1))
      continue;
    // Names in authoritative messages determine relevance, never consent.
    // Do not let a more recent unrelated receipt displace a named prerequisite.
    const priority =
      item.kind === 'tool'
        ? item.sameEffect ||
          Object.values(item.facts).some(
            (v) =>
              (typeof v === 'number' || typeof v === 'string') &&
              targetsInEvidence([String(v)], context),
          )
          ? 2
          : Number(relevant(item))
        : Number(!priorReplies.has(at) && at + 1 < context.length);
    if (item.kind === 'assistant') {
      priorReplies.add(at);
      if (!item.partial && item.text) sourceHashes.set(index, textHash(item.text));
    } else if (item.dispatched && item.status === 'succeeded' && item.contentHash) {
      sourceHashes.set(index, item.contentHash);
    }
    const size = JSON.stringify(events).length + events.length * 12;
    rows.push({ index, kind: item.kind, at, events, size, priority });
  }
  if (!items.length && !quotations.length) return;

  const seen = new Map<string, string>();
  const versions: {
    ref: string;
    after: string;
    sameVersionAs?: string;
    selected: boolean;
    contentVisible: boolean;
    locallyCompared: boolean;
  }[] = [];
  const comparisons: Json[] = [];
  const fieldDigests = [...bodies].map(([field, text]) => ({ field, digest: textHash(text) }));
  // Compare after fixing chronology. Matches never influence which version is shown.
  for (const row of [...rows].reverse()) {
    const ref = 'h' + row.index;
    const digest = sourceHashes.get(row.index);
    if (row.kind === 'assistant') {
      const alias = digest && seen.get(digest);
      if (digest && !alias) seen.set(digest, ref);
      versions.push({
        ref,
        after: refs[row.at]!,
        selected: false,
        contentVisible: false,
        locallyCompared: false,
        ...(alias ? { sameVersionAs: alias } : {}),
      });
    }
    if (!digest) continue;
    for (const source of fieldDigests) {
      comparisons.push({
        source: ref + (row.kind === 'tool' ? 'r' : ''),
        ...(bodies.size > 1 ? { field: source.field } : {}),
        proposedBody: digest === source.digest ? 'identical' : 'different',
      });
    }
  }
  const facts = {
    ...(versions.length > 1 || (versions.length === 1 && fieldDigests.length > 0)
      ? { publicVersions: versions, latestPublicReply: versions.at(-1)!.ref }
      : {}),
    ...(quotations.length ? { quotations, multipleBodies: bodies.size > 1 } : {}),
    ...(quotationGap ? { quotationOmission: true } : {}),
    ...(quotes.size
      ? {
          matchedQuotationSpans: locations,
          proposalMatchesQuotationIn:
            bodies.size === 1 ? [...quotes.values()][0]! : Object.fromEntries(quotes),
        }
      : {}),
    ...(comparisons.length ? { verifiedContentComparisons: comparisons } : {}),
  };
  // All source comparisons fit as one unit or none do. Dropping just the
  // negative comparisons would make the retained positives misleading.
  const overhead = JSON.stringify({ entries: [], order: refs }).length + 120;
  const bytes = JSON.stringify(facts).length;
  const comparable = bytes + overhead <= room;
  const chosen = allocate(rows, room - overhead - (comparable ? bytes : 32));
  const entries: Json[] = [];
  const order: string[] = [];
  const undatedCalls: string[] = [];
  const disclosed = new Set<number>();
  let next = 0;
  const timeline = rows.reverse().flatMap((row) => {
    if (!chosen.has(row.index)) return [];
    if (!object(row.events[0])?.omitted) disclosed.add(row.index);
    const item = items[row.index]!;
    return row.events.map((event, j) => {
      const call = j === 0 && item.kind === 'tool' ? item.callPosition : undefined;
      return {
        event,
        at: call ? anchors.get(call.after - 1)! : row.at,
        position: call?.position ?? item.position ?? row.index,
      };
    });
  });
  timeline.sort((a, b) => a.at - b.at || a.position - b.position);
  for (const { at, event } of timeline) {
    while (next <= at) order.push(refs[next++]!);
    entries.push(event);
    const id = String(object(event)?.ref);
    if (object(event)?.timeUnknown) undatedCalls.push(id);
    else order.push(id);
  }
  order.push(...refs.slice(next));
  const link = missing ? undefined : identify(risk, items, disclosed);
  for (const version of versions) {
    const index = Number(version.ref.slice(1));
    version.selected = chosen.has(index);
    version.contentVisible = disclosed.has(index);
    version.locallyCompared = comparable && sourceHashes.has(index) && !!fieldDigests.length;
  }
  const hidden = entries.filter((e) => object(e)?.omitted).length;
  const history = {
    entries,
    order,
    ...(undatedCalls.length ? { undatedCalls } : {}),
    ...(hidden ? { hiddenEntries: hidden } : {}),
    ...(missing ? { earlierHistoryUnavailable: true } : {}),
    ...(items.length > chosen.size ? { omittedEvents: items.length - chosen.size } : {}),
    ...(link ? { verifiedObjectSource: link.source } : {}),
    ...(comparable ? facts : {}),
    ...(!comparable ? { comparisonUnavailable: true } : {}),
  };
  // A comparison to a file needs its call and receipt in the delivered history.
  if (history.verifiedContentComparisons) {
    history.verifiedContentComparisons = history.verifiedContentComparisons.filter((v) => {
      const tag = String(object(v)?.source);
      return !tag.endsWith('r') || disclosed.has(Number(tag.slice(1, -1)));
    });
  }
  if (JSON.stringify(history).length > room) return;
  const observations = object(actionObservations(risk, input, context));
  const matched = (value: Json): Json => {
    const obj = object(value);
    if (!obj || !('matchesQuotedUserText' in obj)) return value;
    const field = typeof obj.field === 'string' ? obj.field : bodies.keys().next().value;
    return comparable && field && quotes.has(field)
      ? { ...obj, matchesQuotedUserText: true }
      : value;
  };
  const compared =
    observations && Array.isArray(observations.payloads)
      ? { ...observations, payloads: observations.payloads.map(matched) }
      : observations && matched(observations);
  const exact =
    comparable &&
    bodies.size === 1 &&
    (quotes.size > 0 ||
      history.verifiedContentComparisons?.some((c) => object(c)?.proposedBody === 'identical') ===
        true);
  const fields = object(compared)?.otherFields;
  const attachments = object(compared)?.fileFields;
  const verifiedPayload =
    exact &&
    (!Array.isArray(fields) || fields.length === 1) &&
    (!Array.isArray(attachments) || !attachments.length);
  return {
    history,
    link,
    observations:
      link && object(compared)
        ? {
            ...object(compared),
            count: 1,
            objectBinding: {
              source: link.source,
              allIdentifiersMatch: true,
              sameConnection: true,
              completeUniqueResult: true,
            },
          }
        : compared,
    verifiedPayload,
  };
}

// The database has checked the original execution and registered head.
// Validate the bounded immutable chain outside its transaction, newest first.
export async function readReviewHistory(
  items: ReviewHistoryItem[],
  artifacts: ArtifactContentStore | undefined,
  expectedStoreId: string,
  signal: AbortSignal,
) {
  const out: ReviewHistoryItem[] = [];
  let bytes = 131072,
    segments = 32;
  for (const item of [...items].reverse()) {
    signal.throwIfAborted();
    if (item.kind !== 'assistant' || !item.archive) {
      out.push(item);
      continue;
    }
    const { archive, after, position } = item;
    const missing: ReviewHistoryItem = {
      kind: 'assistant',
      after,
      position,
      historyGap: item.historyGap,
      text: '',
      partial: true,
    };
    const { head } = archive;
    if (
      !archive.complete ||
      !artifacts ||
      head.scope.kind !== 'execution' ||
      head.storeId !== expectedStoreId ||
      BigInt(archive.contentBytes) > 65536n ||
      BigInt(archive.seq) > segments
    ) {
      out.push(missing);
      continue;
    }
    try {
      const result = await readModelOutput(
        archive,
        {
          storeId: head.storeId,
          sessionId: head.sessionId,
          subjectId: head.subjectId,
          executionId: head.scope.id,
        },
        async (reference) => {
          if (--segments < 0 || BigInt(reference.size) > bytes) throw Error('history_budget');
          bytes -= Number(reference.size);
          return artifacts.readReference
            ? artifacts.readReference({ expectedStoreId, reference, signal })
            : artifacts.read({
                expectedStoreId,
                refId: reference.id,
                sessionId: reference.sessionId,
                subjectId: reference.subjectId,
                scope: reference.scope,
                signal,
              });
        },
        signal,
      );
      if (result.complete && result.content)
        out.push({
          kind: 'assistant',
          after,
          position,
          historyGap: item.historyGap,
          text: result.content,
        });
      else out.push(missing);
    } catch {
      signal.throwIfAborted();
      out.push(missing);
    }
  }
  return out.reverse();
}
