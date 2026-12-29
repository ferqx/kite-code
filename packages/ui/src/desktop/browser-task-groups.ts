import { isVisibleTool } from './conversation/messages';
import type { Message } from './types';

export type BrowserTaskRoute = { turnId: string; steps: string[] };
type Segment = {
  steps: string[];
  receipt?: Message['browserTask'];
  pages: Set<string>;
  interrupted: boolean;
  dialogue: boolean;
  pending: boolean;
  key: string;
};
type Source = { sequence: number; pageIdentity?: string; archived?: string; control: string };
type Routed<T> = T & { route?: BrowserTaskRoute; relatedPages?: readonly string[] };

function browserStep(message: Message) {
  return (
    message.role === 'tool' &&
    message.toolName === 'browser_execute' &&
    !message.presentationOwner &&
    message.turnId
  );
}

function interruptsBrowserWork(message: Message): boolean {
  if (message.delivery || message.tracePending || message.role === 'thinking') return false;
  if (message.role === 'tool') return isVisibleTool(message);
  if (message.presentation === 'hidden') return false;
  if (message.role === 'assistant') return !!message.text.trim() || !!message.hasOutputBody;
  if (message.role === 'subagent') return !message.parentToolCallId;
  if (message.role === 'system')
    return (
      message.systemKind !== 'turn_timing' &&
      message.systemKind !== 'turn_terminal' &&
      message.systemKind !== 'model_connection' &&
      (message.systemKind === 'ask' || message.settled || !!message.status)
    );
  return true;
}

function taskPage<T extends Source>(segment: Segment, pages: readonly T[]) {
  const latest = pages[0];
  const handoff = segment.receipt?.handoffPage;
  if (!handoff || latest?.control !== 'released') return latest;
  // A closed verification page must not silently open a different retained
  // tab, even one from the same task or with the same title.
  return pages.find((page) => page.pageIdentity === handoff);
}

/** Keep independent execution receipts. Consecutive browser tasks share the
 * same visible card until other work separates them in the conversation. */
export function browserTaskGroups<T extends Source>(
  messages: readonly Message[],
  latest: Map<string, T>,
  siblings: Map<string, T[]>,
  missing: () => T,
  displayed?: ReadonlyMap<string, number>,
): Map<string, Routed<T>> {
  const turns = new Map<string, Segment[]>();
  for (const step of messages) {
    const turn = browserStep(step);
    if (!turn) {
      const current = step.turnId && turns.get(step.turnId)?.at(-1);
      if (current && interruptsBrowserWork(step)) {
        current.interrupted = true;
        current.dialogue ||= step.role === 'assistant' || step.role === 'user';
      }
      continue;
    }
    const segments = turns.get(turn) ?? [];
    let segment = segments.at(-1);
    if (segment && step.browserNoPage) {
      // Listing tabs or rejecting a stale handle doesn't start another
      // task or consume an intervening break. Errors keep their own rows.
      segment.steps.push(step.id);
      continue;
    }
    const previous = segment?.receipt;
    if (
      !segment ||
      (!previous && !step.browserTask && segment.dialogue && !segment.pending) ||
      (segment.interrupted &&
        previous &&
        (previous.phase !== 'active' || (step.browserTask && previous.id !== step.browserTask.id)))
    ) {
      // Live and saved rows have different IDs for the same execution.
      const key = segments.length
        ? JSON.stringify(['browser-task', turn, step.presentationKey ?? step.id])
        : turn;
      segment = {
        steps: [],
        key,
        pages: new Set(),
        interrupted: false,
        dialogue: false,
        pending: false,
      };
      segments.push(segment);
    }
    segment.steps.push(step.id);
    segment.interrupted = false;
    segment.dialogue = false;
    segment.pending = !step.browserTask && !step.settled;
    if (step.browserTask) {
      segment.receipt = step.browserTask;
      for (const page of step.browserTask.pages) segment.pages.add(page);
    }
    turns.set(turn, segments);
  }
  // The first tool row can arrive after a live page. Plain turns keep their
  // existing turn-based mapping. A list-only call cannot create another card.
  const result = new Map<string, Routed<T>>(latest);
  for (const [turnId, segments] of turns) {
    if (!segments.some((s) => s.receipt)) {
      // Ordinary tools lack per-task page identities. Only the latest
      // activity may reveal the turn's page, even after history restore.
      const page = latest.get(turnId);
      if (page && segments.length > 1) {
        for (const segment of segments) {
          result.set(segment.key, {
            ...(segment === segments.at(-1) ? page : missing()),
            route: { turnId, steps: segment.steps },
          });
        }
      }
      continue;
    }
    const candidates = siblings.get(turnId) ?? [];
    if (segments.length === 1) {
      result.set(turnId, taskPage(segments[0]!, candidates) ?? missing());
      continue;
    }
    const observed = new Set(segments.flatMap((s) => [...s.pages]));
    const claimed = new Set<T>();
    const sources = new Map<Segment, Routed<T>>();
    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i]!;
      const { receipt } = segment;
      const newest = candidates[0];
      // A short lease can be released before the tool row is persisted.
      // Keep the new page visible through this gap without assigning a
      // previous task's released page to a list-only call.
      const live =
        i === segments.length - 1 &&
        newest &&
        (newest.control === 'active' ||
          displayed?.get(segment.key) === newest.sequence ||
          (newest.pageIdentity && !observed.has(newest.pageIdentity)))
          ? newest
          : undefined;
      if (!receipt && !live) continue;
      const related = candidates.filter(
        (p) =>
          !claimed.has(p) &&
          ((p === live && (!receipt || receipt.phase === 'active' || segment.pending)) ||
            (p.pageIdentity && segment.pages.has(p.pageIdentity))),
      );
      for (const page of related) claimed.add(page);
      const source = taskPage(segment, related);
      sources.set(
        segment,
        source
          ? {
              ...source,
              relatedPages: related.flatMap((p) => (p.pageIdentity ? [p.pageIdentity] : [])),
            }
          : missing(),
      );
    }
    for (const segment of segments) {
      const source = sources.get(segment);
      if (!source) continue;
      result.set(segment.key, { ...source, route: { turnId, steps: segment.steps } });
    }
  }
  return result;
}

type Card = { key: string; turnId: string; steps: Message[]; history: Message[]; ended: boolean };

// Keep the projection independent of preview frames and page titles.
export function indexBrowserTasks(
  descriptors: [string, boolean, BrowserTaskRoute | null][],
  messages: readonly Message[],
  activeTurn?: string,
) {
  const byTurn = new Map<string, Set<Card>>();
  const owner = new Map<string, Card>();
  const fallback = new Map<string, Card>();
  const attach = (card: Card) => {
    const cards = byTurn.get(card.turnId) ?? new Set<Card>();
    cards.add(card);
    byTurn.set(card.turnId, cards);
  };
  for (const [key, archived, route] of descriptors) {
    const card: Card = { key, turnId: route?.turnId ?? key, steps: [], history: [], ended: false };
    if (route) for (const id of route.steps) owner.set(id, card);
    else fallback.set(key, card);
    if (!archived) attach(card);
  }
  const latestTask = new Map<string, Card>();
  const commands = new Map<string, Message[]>();
  let lastTurn: string | undefined;
  let latestTiming: Message | undefined;
  for (const message of messages) {
    if (message.turnId && !message.delivery && !message.inputKind) {
      if (message.role !== 'system') lastTurn = message.turnId;
      if (
        message.systemKind === 'turn_timing' &&
        message.turnStartedAtMs !== undefined &&
        message.turnStartedAtMs >= (latestTiming?.turnStartedAtMs ?? 0)
      )
        latestTiming = message;
    }
    const turn = browserStep(message);
    if (!turn) {
      const id = message.turnId;
      if (id && latestTask.has(id) && interruptsBrowserWork(message)) {
        if (
          message.toolName === 'shell_execute' &&
          message.status === 'completed' &&
          !message.executionUnconfirmed &&
          message.dispatchCommitted !== false &&
          !message.presentationOwner
        ) {
          const list = commands.get(id) ?? [];
          list.push(message);
          commands.set(id, list);
        } else commands.delete(id);
      }
      continue;
    }
    const card = owner.get(message.id) ?? fallback.get(turn);
    if (!card || card.turnId !== turn) continue;
    owner.set(message.id, card);
    // A preliminary list or rejected stale handle cannot anchor a card.
    // Failed tools still render separately at the point of failure.
    if (message.browserNoPage) continue;
    if (latestTask.get(turn) === card) card.history.push(...(commands.get(turn) ?? []));
    commands.delete(turn);
    card.history.push(message);
    card.steps.push(message);
    latestTask.set(turn, card);
    attach(card);
  }
  const latest = activeTurn ?? latestTiming?.turnId ?? lastTurn;
  for (const [turn, cards] of byTurn) {
    const last = latestTask.get(turn);
    for (const card of cards) {
      if (card.steps.at(-1)?.browserTask || cards.size > 1)
        card.ended = (!!latest && latest !== turn) || card !== last;
    }
  }
  return { byTurn, owner };
}
