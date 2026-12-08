export type NativeSessionSidebarLayout = {
  readonly revision?: number;
  readonly sections: readonly { id: string; name: string }[];
  readonly entries: readonly {
    sessionId: string;
    pinned?: true;
    sectionId?: string;
    unread?: true;
    readTurn?: string;
  }[];
};

export type NativeSessionSidebarChange =
  | { kind: 'pin'; pinned: boolean }
  | { kind: 'unread'; unread: boolean }
  | { kind: 'move'; sectionId: string | null }
  | { kind: 'create'; name: string };

export type NativeSessionSectionChange =
  | { kind: 'create'; name: string }
  | { kind: 'rename'; sectionId: string; name: string }
  | { kind: 'read' | 'remove'; sectionId: string };

export function isNativeSessionSidebarId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function isNativeSessionSectionName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value &&
    value === value.trim() &&
    new TextEncoder().encode(value).byteLength <= 256 &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
  );
}

export function isNativeSessionSidebarChange(value: unknown): value is NativeSessionSidebarChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input).sort().join(',');
  switch (input.kind) {
    case 'pin':
      return keys === 'kind,pinned' && typeof input.pinned === 'boolean';
    case 'unread':
      return keys === 'kind,unread' && typeof input.unread === 'boolean';
    case 'move':
      return (
        keys === 'kind,sectionId' &&
        (input.sectionId === null || isNativeSessionSidebarId(input.sectionId))
      );
    case 'create':
      return keys === 'kind,name' && isNativeSessionSectionName(input.name);
    default:
      return false;
  }
}

export function isNativeSessionSectionChange(value: unknown): value is NativeSessionSectionChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input).sort().join(',');
  if (input.kind === 'create')
    return keys === 'kind,name' && isNativeSessionSectionName(input.name);
  if (!isNativeSessionSidebarId(input.sectionId)) return false;
  if (input.kind === 'rename')
    return keys === 'kind,name,sectionId' && isNativeSessionSectionName(input.name);
  return (input.kind === 'read' || input.kind === 'remove') && keys === 'kind,sectionId';
}

export function sessionSidebarTerminalTurn(
  run: { id: string; status: string; isActive: boolean } | null | undefined,
): string | undefined {
  return run &&
    !run.isActive &&
    ['completed', 'failed', 'cancelled', 'interrupted'].includes(run.status)
    ? JSON.stringify([run.id, run.status])
    : undefined;
}
