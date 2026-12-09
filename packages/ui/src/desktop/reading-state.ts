import type { ReadingState } from './Conversation';
import { traceKey } from './ConversationTrace';
import type { ConversationRowLayout } from './conversation-window';
import type { Message } from './types';

const MAX_ENTRIES = 32;
const MAX_BYTES = 256 * 1024;
const MAX_EXPANDED = 512;
const MAX_LAYOUT_BYTES = 512 * 1024;

/** Retain reading data only; readers and their DOM always belong to the current page. */
export class ReadingStateCache {
  private readonly entries = new Map<string, { state: ReadingState; bytes: number }>();
  private readonly layouts = new Map<string, { layout: ConversationRowLayout; bytes: number }>();
  private bytes = 0;
  private layoutBytes = 0;

  get(key: string): ReadingState | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    const layout = this.layouts.get(key);
    if (!layout) return entry.state;
    this.layouts.delete(key);
    this.layouts.set(key, layout);
    return { ...entry.state, rowLayout: layout.layout };
  }

  save(key: string, value: ReadingState): void {
    const previous = this.entries.get(key);
    if (previous) this.bytes -= previous.bytes;
    this.entries.delete(key);
    this.removeLayout(key);
    const { rowLayout, ...reading } = value;
    const state = {
      ...reading,
      expanded: Object.fromEntries(Object.entries(value.expanded).slice(-MAX_EXPANDED)),
    };
    const bytes = (key.length + JSON.stringify(state).length) * 2;
    if (bytes > MAX_BYTES) return;
    this.entries.set(key, { state, bytes });
    this.bytes += bytes;
    while (this.entries.size > MAX_ENTRIES || this.bytes > MAX_BYTES) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
      this.removeLayout(oldest);
    }
    if (rowLayout) {
      const bytes = 128 + rowLayout.keys.reduce((size, row) => size + 32 + row.length * 2, 0);
      if (bytes > MAX_LAYOUT_BYTES) return;
      this.layouts.set(key, { layout: rowLayout, bytes });
      this.layoutBytes += bytes;
      while (this.layoutBytes > MAX_LAYOUT_BYTES)
        this.removeLayout(this.layouts.keys().next().value!);
    }
  }

  private removeLayout(key: string) {
    this.layoutBytes -= this.layouts.get(key)?.bytes ?? 0;
    this.layouts.delete(key);
  }
}

export function pruneReadingState(
  state: ReadingState,
  messages: readonly Message[],
  activeTurnId?: string,
): ReadingState {
  const expanded = Object.entries(state.expanded);
  if (!expanded.length) return state;
  const remaining = new Set(expanded.map(([id]) => id));
  const keep = (id: string) => remaining.delete(id);
  const addTurn = (id: string) => {
    keep(`turn:${id}:complete`);
    keep(`turn:${id}:process`);
    keep(`trace-turn:turn:${id}`);
  };
  if (activeTurnId) addTurn(activeTurnId);
  for (const message of messages) {
    if (!remaining.size) break;
    keep(traceKey(message));
    if (message.systemKind === 'turn_timing' && message.presentationKey)
      keep(`trace-turn:turn:submission:${JSON.stringify(message.presentationKey)}`);
    keep(message.id);
    keep(`activity:${message.id}`);
    keep(`activity-group:${message.id}`);
    if (message.presentationKey) {
      keep(message.presentationKey);
      keep(`activity:${message.presentationKey}`);
      keep(`activity-group:${message.presentationKey}`);
    }
    if (message.presentationGroupId) keep(`activity-group:${message.presentationGroupId}`);
    if (message.turnId) addTurn(message.turnId);
    for (const step of message.steps ?? []) keep(`subagent-step:${step.id}`);
  }
  return {
    ...state,
    expanded: Object.fromEntries(
      expanded.filter(([id]) => !remaining.has(id)).slice(-MAX_EXPANDED),
    ),
  };
}
