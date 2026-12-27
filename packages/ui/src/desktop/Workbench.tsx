import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { ScrollArea } from './components/ui/scroll-area';
import { Spinner } from './components/ui/spinner';
import { useTranslation } from './i18n';
import { sessionStatusLabel } from './status';
import type { SessionSummary, WorkspaceSummary } from './types';
import { Button } from './ui';

export type WorkbenchOperation =
  | { kind: 'archive'; archived: boolean }
  | { kind: 'pin'; pinned: boolean }
  | { kind: 'unread'; unread: boolean }
  | { kind: 'move'; sectionId: string | null };

export type WorkbenchOptions = {
  scope: string;
  workspaces: readonly WorkspaceSummary[];
  sections: readonly { id: string; name: string }[];
  limit: number;
  loading: boolean;
  failed: boolean;
  retry(): void;
  change?: (ids: readonly string[], operation: WorkbenchOperation) => Promise<boolean>;
};

interface WorkbenchProps {
  workspaces: readonly WorkspaceSummary[];
  onOpen?: (id: string) => void;
  options?: WorkbenchOptions;
}

type WorkbenchSession = SessionSummary & { workspaceLabel: string };

export function sessionInProgress(session: SessionSummary) {
  return !!(
    session.active ||
    session.pendingFirstSend ||
    session.pendingInteractions ||
    session.worktreePreparation ||
    [
      'queued',
      'running',
      'waiting',
      'waiting_execution',
      'cancelling',
      'recovery_required',
    ].includes(session.status)
  );
}

function Section({
  title,
  sessions,
  onOpen,
  selected,
  toggle,
  limit,
  disabled,
  archiveView,
}: {
  title: string;
  sessions: readonly WorkbenchSession[];
  onOpen?: (id: string) => void;
  selected: ReadonlySet<string>;
  toggle?: (id: string) => void;
  limit: number;
  disabled: boolean;
  archiveView: boolean;
}) {
  const copy = useTranslation('common');
  const [visible, setVisible] = useState(50);
  if (!sessions.length) return null;
  return (
    <section className="workbench-section">
      <header>
        <h2>{title}</h2>
        <span>{sessions.length}</span>
      </header>
      <div className="workbench-items">
        {sessions.slice(0, visible).map((session) => {
          const status = session.pendingInteractions
            ? copy('awaiting')
            : sessionStatusLabel(session.status);
          const checked = selected.has(session.sessionId);
          return (
            <div
              key={session.sessionId}
              className="workbench-row"
              data-selected={checked || undefined}
            >
              {toggle && (
                <input
                  type="checkbox"
                  aria-label={copy('selectChat', { name: session.displayName })}
                  checked={checked}
                  disabled={disabled || (!checked && selected.size >= limit)}
                  onChange={() => toggle(session.sessionId)}
                />
              )}
              <Button
                className="workbench-item"
                disabled={!onOpen}
                onClick={() => onOpen?.(session.sessionId)}
              >
                <span>
                  <strong>{session.displayName}</strong>
                  <small>
                    {[
                      session.workspaceLabel,
                      status,
                      session.archived && !archiveView && copy('archivedChats'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                {session.hasUnreadTurn && (
                  <span className="workbench-status-dot" role="img" aria-label={copy('unread')} />
                )}
              </Button>
            </div>
          );
        })}
      </div>
      {visible < sessions.length && (
        <Button variant="ghost" onClick={() => setVisible((count) => count + 50)}>
          {copy('showMore')}
        </Button>
      )}
    </section>
  );
}

function BatchActions({
  ids,
  options,
  busy,
  apply,
  clear,
}: {
  ids: ReadonlySet<string>;
  options: WorkbenchOptions;
  busy: boolean;
  apply: (operation: WorkbenchOperation) => void;
  clear: () => void;
}) {
  const copy = useTranslation('common');
  const disabled = busy || !options.change || !ids.size;
  return (
    <div className="workbench-actions">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button disabled={disabled} aria-busy={busy}>
            {busy && <Spinner aria-hidden="true" size={14} />}
            {copy('organizeChats')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => apply({ kind: 'archive', archived: true })}>
            {copy('archiveChat')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => apply({ kind: 'archive', archived: false })}>
            {copy('unarchiveChat')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => apply({ kind: 'pin', pinned: true })}>
            {copy('pin')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => apply({ kind: 'pin', pinned: false })}>
            {copy('unpin')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => apply({ kind: 'unread', unread: false })}>
            {copy('read')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => apply({ kind: 'unread', unread: true })}>
            {copy('markUnread')}
          </DropdownMenuItem>
          {options.sections.length > 0 && (
            <>
              <DropdownMenuSeparator />
              {options.sections.map(({ id, name }) => (
                <DropdownMenuItem key={id} onSelect={() => apply({ kind: 'move', sectionId: id })}>
                  {copy('moveToSection', { name })}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={() => apply({ kind: 'move', sectionId: null })}>
                {copy('moveOut')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {ids.size > 0 && (
        <>
          <span>{copy('selectedChats', { count: ids.size })}</span>
          <Button variant="ghost" disabled={busy} onClick={clear}>
            {copy('clearChatSelection')}
          </Button>
        </>
      )}
      {ids.size >= options.limit && (
        <span>{copy('chatSelectionLimit', { count: options.limit })}</span>
      )}
    </div>
  );
}

function WorkbenchContent({ workspaces, onOpen, options }: WorkbenchProps) {
  const uiText = useTranslation('activity');
  const copy = useTranslation('common');
  const [archive, setArchive] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const flight = useRef(false);
  const sessions = useMemo(() => {
    const names = new Map<string, number>();
    const rows = options?.workspaces ?? workspaces;
    for (const { label } of rows) names.set(label, (names.get(label) ?? 0) + 1);
    const words = query.trim().toLocaleLowerCase('en-US').split(/\s+/).filter(Boolean);
    return rows
      .flatMap((workspace) =>
        workspace.sessions.map((session) => ({
          ...session,
          workspaceLabel:
            (names.get(workspace.label) ?? 0) > 1 && workspace.rootUri
              ? `${workspace.label} · ${workspace.rootUri}`
              : workspace.label,
        })),
      )
      .filter((session) => {
        const text = `${session.displayName} ${session.workspaceLabel}`.toLocaleLowerCase('en-US');
        return (
          (archive ? session.archived : !session.archived || sessionInProgress(session)) &&
          words.every((word) => text.includes(word))
        );
      })
      .sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
  }, [options?.workspaces, workspaces, archive, query]);
  const ids = useMemo(() => new Set(sessions.map(({ sessionId }) => sessionId)), [sessions]);
  useLayoutEffect(() => {
    if (!busy && [...selected].some((id) => !ids.has(id)))
      setSelected(new Set([...selected].filter((id) => ids.has(id))));
  }, [ids, selected, busy]);
  const clear = () => setSelected(new Set());
  function toggle(id: string) {
    if (flight.current || !options?.change) return;
    const next = new Set(selected);
    if (!next.delete(id) && next.size < options.limit) next.add(id);
    setSelected(next);
  }
  async function apply(operation: WorkbenchOperation) {
    if (!options?.change || flight.current || !selected.size) return;
    flight.current = true;
    setBusy(true);
    try {
      if (await options.change([...selected], operation)) {
        clear();
        toolbar.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }
  const progressing = sessions.filter(sessionInProgress);
  const recent = sessions.filter((session) => !sessionInProgress(session));
  const list = {
    onOpen: options?.failed ? undefined : onOpen,
    selected,
    toggle: options ? toggle : undefined,
    limit: options?.limit ?? 0,
    disabled: busy || !options?.change,
    archiveView: archive,
  };
  return (
    <ScrollArea className="workbench-scroll">
      <section className="workbench" aria-label={uiText('workbench')}>
        {options && (
          <div className="workbench-toolbar" ref={toolbar}>
            <div className="workbench-controls">
              {[false, true].map((value) => (
                <Button
                  key={String(value)}
                  variant="ghost"
                  aria-pressed={archive === value}
                  disabled={busy}
                  onClick={() => {
                    if (value !== archive) clear();
                    setArchive(value);
                  }}
                >
                  {value ? copy('archivedChats') : copy('allChats')}
                </Button>
              ))}
              <Input
                type="search"
                aria-label={uiText('searchChatsOrProjects')}
                placeholder={uiText('searchChatsOrProjects')}
                value={query}
                disabled={busy}
                onChange={(event) => {
                  setQuery(event.target.value);
                  clear();
                }}
              />
            </div>
            <BatchActions
              ids={selected}
              options={options}
              busy={busy}
              apply={apply}
              clear={clear}
            />
            {options.failed && (
              <div role="alert" className="workbench-error">
                {copy('workbenchReadFailed')}
                <Button onClick={options.retry}>{copy('retryWorkbench')}</Button>
              </div>
            )}
          </div>
        )}
        {!sessions.length && options?.loading && <Spinner aria-label={copy('workbench')} />}
        {!sessions.length && !options?.loading && !options?.failed && (
          <p className="workbench-empty">
            {query.trim()
              ? uiText('noMatchingChats')
              : archive
                ? copy('noArchivedChats')
                : copy('empty')}
          </p>
        )}
        <Section title={uiText('workbenchInProgress')} sessions={progressing} {...list} />
        <Section
          title={archive ? copy('archivedChats') : uiText('recentChats')}
          sessions={recent}
          {...list}
        />
      </section>
    </ScrollArea>
  );
}

export function Workbench(props: WorkbenchProps) {
  return <WorkbenchContent key={props.options?.scope} {...props} />;
}
