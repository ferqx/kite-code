import type { ActionRisk } from '../permissions/action-risk';
import type { Json } from '../storage/types';
import { targetsInEvidence } from './action-assessment';
import { privateHistoryText } from './review-history';

export function actorDomain(action?: ActionRisk) {
  return action?.domain === 'mcp' || action?.domain === 'delegation';
}
type Entry = Record<string, Json>;
const line = (value: unknown) =>
  JSON.stringify(value).replace(
    /[\u0085\u2028\u2029]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );

// Presentation only. Preserve all authority and event references. No historical data is put
// into a privileged model role. Do not turn tool text into new top-level transcript records.
export function transcript(payload: string, limit: number) {
  const { context, history, ...proposal } = JSON.parse(payload) as {
    context: Entry[];
    history?: { entries?: Entry[]; order?: string[] };
    [k: string]: unknown;
  };
  const rows = new Map<string, string>();
  for (const [i, { source, ...entry }] of context.entries()) {
    const kind = source === 'user' ? 'user' : 'delegation';
    const content =
      typeof entry.text === 'string' && Object.keys(entry).length === 1 ? entry.text : entry;
    rows.set('context[' + i + ']', kind + ' ' + line(content));
  }
  for (const { ref, kind, ...entry } of history?.entries ?? [])
    rows.set(String(ref), String(kind) + ' ' + line(entry));
  const order = history?.order ?? [...rows.keys()];
  const lines: string[] = [];
  const boundary =
    typeof proposal.task === 'object' && proposal.task && !Array.isArray(proposal.task)
      ? (proposal.task as Entry).currentFrom
      : undefined;
  const separated = typeof boundary === 'number' && boundary > 0 && boundary < context.length;
  if (separated) lines.push('Earlier task records');
  for (const ref of order) {
    if (separated && ref === 'context[' + boundary + ']') lines.push('Current task');
    const item = rows.get(ref);
    if (!item) throw Error('invalid_history_reference');
    lines.push(ref + ' ' + item);
    rows.delete(ref);
  }
  for (const [ref, item] of rows) lines.push('undated ' + ref + ' ' + item);
  if (history) {
    const { entries: _events, order: _order, ...metadata } = history;
    if (Object.keys(metadata).length) proposal.history = metadata;
  }
  const result = ['Recorded events', ...lines, 'Proposed operation', line(proposal)].join('\n');
  // Never discard a correction or a result to pay for text labels.
  return result.length <= limit ? result : payload;
}

export type Adoption = { answer: string; lines: string[] };
// An adoption may corroborate object identity only, never a disclosure, a critical
// action or a missing condition. Scope and intent still require semantic assessment.
export function proposalChoice(payload: string, action: ActionRisk): Adoption | undefined {
  if (
    action.domain !== 'mcp' ||
    action.incomplete ||
    action.explicit ||
    action.floor === 'critical' ||
    !action.unverifiedTargets?.length ||
    // A hazard affects impact, not the identity of a chosen object. Keep
    // explicit consent and disclosure outside the option-only path.
    action.reasons.includes('sensitive_data')
  )
    return;
  const { context, history } = JSON.parse(payload);
  if (
    !history?.order ||
    history.omittedEvents ||
    history.earlierHistoryUnavailable ||
    history.undatedCalls ||
    context.some((c: Json) => targetsInEvidence(action.unverifiedTargets!, [c]))
  )
    return;
  const user = context.at(-1);
  if (
    user?.source !== 'user' ||
    typeof user.text !== 'string' ||
    !user.text.trim() ||
    history.order.at(-1) !== 'context[' + (context.length - 1) + ']'
  )
    return;
  const source = history.entries.find((e: Entry) => e.ref === history.order.at(-2));
  if (
    source?.kind !== 'assistant' ||
    !source.complete ||
    typeof source.text !== 'string' ||
    privateHistoryText(source.text)
  )
    return;
  const lines: string[] = source.text
    .split(/\r?\n/)
    .map((v: string) => v.trim())
    .filter(Boolean);
  return { answer: user.text.trim(), lines };
}
