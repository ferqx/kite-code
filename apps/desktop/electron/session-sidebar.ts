import { randomUUID } from 'node:crypto';
import {
  isNativeSessionSectionChange,
  isNativeSessionSectionName,
  isNativeSessionSidebarChange,
  isNativeSessionSidebarId,
  type NativeSessionSectionChange,
  type NativeSessionSidebarChange,
  type NativeSessionSidebarLayout,
  type NativeSessionSidebarOperation,
} from '../src/native-session-sidebar-bridge';
import { nativeDisplayPreferences } from './model-preference';

const emptyLayout: NativeSessionSidebarLayout = { revision: 0, sections: [], entries: [] };

function isLayout(value: unknown): value is NativeSessionSidebarLayout {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const layout = value as NativeSessionSidebarLayout;
  if (
    !Number.isSafeInteger(layout.revision) ||
    (layout.revision ?? -1) < 0 ||
    !Array.isArray(layout.sections) ||
    !Array.isArray(layout.entries) ||
    !layout.sections.every(
      (section) =>
        section && isNativeSessionSidebarId(section.id) && isNativeSessionSectionName(section.name),
    )
  )
    return false;
  const sections = new Set(layout.sections.map((section) => section.id));
  const sessions = new Set<string>();
  return (
    sections.size === layout.sections.length &&
    layout.entries.every((entry) => {
      if (
        !entry ||
        !isNativeSessionSidebarId(entry.sessionId) ||
        sessions.has(entry.sessionId) ||
        (entry.pinned !== undefined && entry.pinned !== true) ||
        (entry.archived !== undefined && entry.archived !== true) ||
        (entry.sectionId !== undefined && !sections.has(entry.sectionId)) ||
        (entry.unread !== undefined && entry.unread !== true) ||
        (entry.readTurn !== undefined &&
          (typeof entry.readTurn !== 'string' ||
            !/^\["[A-Za-z0-9_-]{1,128}","(?:completed|failed|cancelled|interrupted)"\]$/.test(
              entry.readTurn,
            )))
      )
        return false;
      sessions.add(entry.sessionId);
      return true;
    })
  );
}

type Entry = NativeSessionSidebarLayout['entries'][number];

function hasPreference(entry: Entry) {
  return entry.pinned || entry.sectionId || entry.unread || entry.readTurn || entry.archived;
}

function updateEntry(entry: Entry, operation: NativeSessionSidebarOperation, turn?: string) {
  switch (operation.kind) {
    case 'pin':
      entry.pinned = operation.pinned ? true : undefined;
      break;
    case 'archive':
      entry.archived = operation.archived ? true : undefined;
      break;
    case 'move':
      entry.sectionId = operation.sectionId ?? undefined;
      break;
    case 'unread':
      entry.unread = operation.unread ? true : undefined;
      if (!operation.unread && turn) entry.readTurn = turn;
      break;
  }
}

/** All roots in Main apply narrow updates to the latest confirmed Store-scoped layout. */
export function createNativeSessionSidebar(directory: string, updated: (storeId: string) => void) {
  const storage = nativeDisplayPreferences(directory, isLayout, 8 * 1024 * 1024, 'session_sidebar');
  const layouts = new Map<string, NativeSessionSidebarLayout>();
  const read = (storeId: string) => {
    if (!isNativeSessionSidebarId(storeId)) throw Error('session_sidebar_unavailable');
    const previous = layouts.get(storeId);
    if (previous) return previous;
    const layout = storage.read(storeId) ?? emptyLayout;
    layouts.set(storeId, layout);
    return layout;
  };
  const save = (
    storeId: string,
    previous: NativeSessionSidebarLayout,
    sections: NativeSessionSidebarLayout['sections'],
    entries: NativeSessionSidebarLayout['entries'],
  ) => {
    const layout = { revision: (previous.revision ?? 0) + 1, sections, entries };
    storage.remember(storeId, layout);
    layouts.set(storeId, layout);
    updated(storeId);
    return layout;
  };
  const change = (
    storeId: string,
    sessionId: string,
    operation: NativeSessionSidebarChange,
    currentTurn?: string,
    batchTurns?: ReadonlyMap<string, string | undefined>,
  ) => {
    if (!isNativeSessionSidebarId(sessionId) || !isNativeSessionSidebarChange(operation))
      throw Error('session_sidebar_invalid');
    const previous = read(storeId);
    const ids = operation.kind === 'batch' ? [sessionId, ...operation.additionalIds] : [sessionId];
    if (operation.kind === 'batch') {
      if (
        operation.revision !== previous.revision ||
        operation.additionalIds.includes(sessionId) ||
        !batchTurns ||
        batchTurns.size !== ids.length ||
        !ids.every((id) => batchTurns.has(id))
      )
        throw Error('session_sidebar_changed');
    }
    const selected = new Set(ids);
    const entries = previous.entries.filter((entry) => !selected.has(entry.sessionId));
    const original = new Map(previous.entries.map((entry) => [entry.sessionId, entry]));
    let sections = previous.sections;
    let action = operation.kind === 'batch' ? operation.operation : operation;
    if (action.kind === 'create') {
      const name = action.name;
      if (sections.some((section) => section.name === name))
        throw Error('session_section_name_exists');
      const section = { id: randomUUID(), name };
      sections = [...sections, section];
      action = { kind: 'move', sectionId: section.id };
    }
    if (action.kind === 'move' && action.sectionId !== null) {
      const sectionId = action.sectionId;
      if (!sections.some((section) => section.id === sectionId))
        throw Error('session_section_unavailable');
    }
    for (const id of ids) {
      const entry = { ...(original.get(id) ?? { sessionId: id }) };
      updateEntry(entry, action, operation.kind === 'batch' ? batchTurns?.get(id) : currentTurn);
      if (hasPreference(entry)) entries.push(entry);
    }
    return save(storeId, previous, sections, entries);
  };
  const changeSection = (
    storeId: string,
    operation: NativeSessionSectionChange,
    readTurns?: ReadonlyMap<string, string | undefined>,
  ) => {
    if (!isNativeSessionSectionChange(operation)) throw Error('session_sidebar_invalid');
    const previous = read(storeId);
    const { sections, entries } = previous;
    if (operation.kind === 'create') {
      if (sections.some((section) => section.name === operation.name))
        throw Error('session_section_name_exists');
      return save(
        storeId,
        previous,
        [...sections, { id: randomUUID(), name: operation.name }],
        entries,
      );
    }
    const target = sections.find((section) => section.id === operation.sectionId);
    if (!target) throw Error('session_section_unavailable');
    if (operation.kind === 'rename') {
      if (target.name === operation.name) return previous;
      if (sections.some((section) => section.name === operation.name))
        throw Error('session_section_name_exists');
      return save(
        storeId,
        previous,
        sections.map((section) =>
          section === target ? { ...section, name: operation.name } : section,
        ),
        entries,
      );
    }
    if (operation.kind === 'remove') {
      return save(
        storeId,
        previous,
        sections.filter((section) => section !== target),
        entries.flatMap((entry) => {
          if (entry.sectionId !== target.id) return [entry];
          const { sectionId: _sectionId, ...remaining } = entry;
          return hasPreference(remaining) ? [remaining] : [];
        }),
      );
    }
    let changed = false;
    const readEntries = entries.map((entry) => {
      if (entry.sectionId !== target.id || !readTurns?.has(entry.sessionId)) return entry;
      const readTurn = readTurns.get(entry.sessionId) ?? entry.readTurn;
      if (!entry.unread && readTurn === entry.readTurn) return entry;
      changed = true;
      const { unread: _unread, ...remaining } = entry;
      return readTurn ? { ...remaining, readTurn } : remaining;
    });
    return changed ? save(storeId, previous, sections, readEntries) : previous;
  };
  return { read, change, changeSection, notify: updated };
}
