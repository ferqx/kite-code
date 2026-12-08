import { randomUUID } from 'node:crypto';
import {
  isNativeSessionSectionChange,
  isNativeSessionSectionName,
  isNativeSessionSidebarChange,
  isNativeSessionSidebarId,
  type NativeSessionSectionChange,
  type NativeSessionSidebarChange,
  type NativeSessionSidebarLayout,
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
  ) => {
    if (!isNativeSessionSidebarId(sessionId) || !isNativeSessionSidebarChange(operation))
      throw Error('session_sidebar_invalid');
    const previous = read(storeId);
    const entries = previous.entries.filter((entry) => entry.sessionId !== sessionId);
    const entry = {
      ...(previous.entries.find((entry) => entry.sessionId === sessionId) ?? { sessionId }),
    };
    let sections = previous.sections;
    switch (operation.kind) {
      case 'pin':
        entry.pinned = operation.pinned ? true : undefined;
        break;
      case 'unread':
        entry.unread = operation.unread ? true : undefined;
        if (!operation.unread && currentTurn) entry.readTurn = currentTurn;
        break;
      case 'move':
        if (
          operation.sectionId !== null &&
          !sections.some((section) => section.id === operation.sectionId)
        )
          throw Error('session_section_unavailable');
        entry.sectionId = operation.sectionId ?? undefined;
        break;
      case 'create': {
        if (sections.some((section) => section.name === operation.name))
          throw Error('session_section_name_exists');
        const section = { id: randomUUID(), name: operation.name };
        sections = [...sections, section];
        entry.sectionId = section.id;
        break;
      }
    }
    if (entry.pinned || entry.sectionId || entry.unread || entry.readTurn) entries.push(entry);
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
          return remaining.pinned || remaining.unread || remaining.readTurn ? [remaining] : [];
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
