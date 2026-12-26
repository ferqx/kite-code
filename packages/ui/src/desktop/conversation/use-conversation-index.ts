import { useLayoutEffect, useMemo, useRef } from 'react';
import type { Message } from '../types';
import { isVisibleTool } from './messages';

function indexConversation(messages: readonly Message[]) {
  const visibleToolIds = new Set<string>();
  const allToolIds = new Set<string>();
  const askToolIds = new Set<string>();
  const timingByTurn = new Map<string, Message>();
  const toolsByTurn = new Map<string, Message[]>();
  const terminalByTurn = new Map<string, Message>();
  const subagents: Message[] = [];
  const children = new Map<string, Message[]>();
  const childTools = new Map<string, Message[]>();
  const groupedTools = new Map<string, Message[]>();
  for (const message of messages) {
    if (message.systemKind === 'ask' && message.ask?.toolCallId)
      askToolIds.add(message.ask.toolCallId);
    if (message.turnId && message.systemKind === 'turn_timing')
      timingByTurn.set(message.turnId, message);
    if (message.turnId && message.systemKind === 'turn_terminal')
      terminalByTurn.set(message.turnId, message);
    if (message.role === 'subagent') subagents.push(message);
    if (message.role !== 'tool') continue;
    if (message.turnId && !message.presentationOwner && message.presentation !== 'hidden') {
      const tools = toolsByTurn.get(message.turnId) ?? [];
      tools.push(message);
      toolsByTurn.set(message.turnId, tools);
    }
    const id = message.id.slice(5);
    allToolIds.add(id);
    if (isVisibleTool(message)) visibleToolIds.add(id);
    if (!message.presentationOwner) continue;
    const owner = message.presentationOwner;
    const [index, key] =
      'subagentId' in owner ? [childTools, owner.subagentId] : [groupedTools, owner.toolGroupId];
    const group = index.get(key);
    if (group) group.push(message);
    else index.set(key, [message]);
  }
  for (const message of subagents) {
    if (
      message.role !== 'subagent' ||
      !message.parentToolCallId ||
      !allToolIds.has(message.parentToolCallId)
    )
      continue;
    const group = children.get(message.parentToolCallId) ?? [];
    group.push(message);
    children.set(message.parentToolCallId, group);
  }
  return {
    visibleToolIds,
    askToolIds,
    timingByTurn,
    toolsByTurn,
    terminalByTurn,
    children,
    childTools,
    groupedTools,
  };
}
function indexed(row: Message) {
  return (
    row.role === 'tool' ||
    row.role === 'subagent' ||
    row.systemKind === 'turn_timing' ||
    row.systemKind === 'turn_terminal' ||
    row.systemKind === 'ask'
  );
}
// Prose deltas and unrelated child activity must not rebuild tool ownership.
// Only reuse exact immutable rows, including the order of duplicate facts.
export function useConversationIndex(messages: readonly Message[]) {
  const previous = useRef<
    { rows: readonly Message[]; index: ReturnType<typeof indexConversation> } | undefined
  >(undefined);
  const snapshot = useMemo(() => {
    const old = previous.current;
    const rows = messages.filter(indexed);
    if (old && rows.length === old.rows.length && rows.every((row, i) => row === old.rows[i]))
      return old;
    return { rows, index: indexConversation(rows) };
  }, [messages]);
  useLayoutEffect(() => {
    previous.current = snapshot;
  }, [snapshot]);
  return snapshot.index;
}
