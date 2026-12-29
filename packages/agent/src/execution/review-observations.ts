import type { Json } from '../storage/types';
import { identifiersInText } from './action-assessment';
import { type ReviewHistoryItem, textHash } from './review-history';
import type { Adoption } from './review-transcript';

type Event = Record<string, Json>;
type Catalog = { answer: string; refs: string[] };
type Span = { ref: string; text: string };
function publicChoices(
  history: { entries: Event[]; order: string[] },
  choice: Adoption,
  binding: string,
) {
  const answer = history.order.at(-1)!,
    reply = history.order.at(-2)!;
  const source = history.entries.filter((e) => e.ref === reply);
  if (
    source.length !== 1 ||
    history.order.filter((r) => r === reply || r === answer).length !== 2 ||
    !choice.lines.length ||
    choice.lines.length > 32
  )
    return;
  const prefix = textHash(
    JSON.stringify([binding, answer, choice.answer, reply, source[0]!.text]),
  ).slice(0, 12);
  const options: Span[] = choice.lines.map((text, i) => ({
    ref: 'p' + prefix + '.' + (i + 1),
    text,
  }));
  return { answer, reply, options };
}
export type ChoiceCatalog = NonNullable<ReturnType<typeof publicChoices>>;
export function referenceSchema(catalog: ChoiceCatalog): Catalog {
  return { answer: catalog.answer, refs: catalog.options.map((o) => o.ref) };
}

// A reference resolves only within the immutable, immediate pair of original events.
// Never recover a selection from the proposed target or by matching a substring.
export function referencedLine(catalog: ChoiceCatalog, selection: Json | undefined) {
  if (selection === null) return;
  if (
    !selection ||
    typeof selection !== 'object' ||
    Array.isArray(selection) ||
    Object.keys(selection).length !== 2 ||
    selection.answer !== catalog.answer
  )
    throw Error('invalid_adoption');
  const option = catalog.options.find((o) => o.ref === selection.option);
  if (!option) throw Error('invalid_adoption');
  return catalog.options.filter((o) => o.text.normalize() === option.text.normalize()).length === 1
    ? option.text
    : undefined;
}
export function referenceTarget(
  catalog: ChoiceCatalog,
  selection: Json | undefined,
  targets: string[],
) {
  const selected = referencedLine(catalog, selection);
  return !!selected && !!targets.length && identifiersInText(targets, [selected.normalize()]);
}

function describe(events: Event[], items: ReviewHistoryItem[]) {
  for (const e of events) {
    if (e.kind === 'tool_result' && typeof e.call === 'string' && !e.omitted) {
      const item = items.find((_v, i) => e.call === 'h' + i);
      if (item?.kind === 'tool' && (item.origin?.query || item.unresolvedQuery)) {
        const origin = item.origin;
        const registered = !!(
          origin?.query &&
          origin.operation === item.operation &&
          origin.connection &&
          origin.execution &&
          origin.registration
        );
        const observed =
          registered && item.dispatched && item.status === 'succeeded' && item.result;
        const unique =
          observed &&
          !item.unresolvedQuery &&
          observed.count === 1 &&
          observed.complete === true &&
          (observed.truncated === undefined || observed.truncated === false);
        delete e.identityEvidence;
        e.queryEvidence = {
          source: registered ? 'registered_connection' : 'unverified',
          uniqueResult: unique ? 'established' : 'not_established',
        };
      }
    }
  }
}

// Supplement only what survived the original projection. A tight context budget
// must never displace an original instruction or a countervailing receipt.
export function observationMaterial(
  payload: string,
  items: ReviewHistoryItem[],
  limit: number,
  choice?: Adoption,
  binding = payload,
) {
  const packet = JSON.parse(payload);
  describe(packet.history?.entries ?? [], items);
  const enriched = JSON.stringify(packet);
  const basic = enriched.length <= limit ? enriched : payload;
  const catalog =
    choice && packet.history ? publicChoices(packet.history, choice, binding) : undefined;
  if (catalog) {
    const withOptions = JSON.stringify({ ...packet, adoption: catalog });
    if (withOptions.length <= limit) return { payload: withOptions, catalog };
  }
  return { payload: basic, catalog: undefined };
}
