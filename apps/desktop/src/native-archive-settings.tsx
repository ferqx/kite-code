import {
  Button,
  ButtonSpinner,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  SelectField,
  SettingsActionIcon,
} from '@kite-ai/ui/desktop';
import { useLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useMemo, useState } from 'react';
import type { ArchivedChat } from './native-bridge';
import { isProjectlessWorkspace } from './native-projectless';
import { NativeSettingsHeading } from './native-settings-heading';
import { type ArchiveScope, useNativeArchive } from './use-native-archive';
import './native-archive-settings.css';

type Group = { id: string; name: string; rows: ArchivedChat[] };
const allProjects = '*';
const unassigned = ':unassigned';

function projectGroups(rows: ArchivedChat[], noProject: string) {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const id = isProjectlessWorkspace(row.workspaceId) ? unassigned : row.workspaceId;
    const name = id === unassigned ? noProject : row.project;
    const group = groups.get(id) ?? { id, name, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.id === unassigned) - Number(b.id === unassigned) || a.name.localeCompare(b.name),
  );
}

function ProjectMenu({
  name,
  expanded,
  toggle,
  filter,
  filtered,
}: {
  name: string;
  expanded: boolean;
  toggle(): void;
  filter(): void;
  filtered: boolean;
}) {
  const copy = useTranslation('common');
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          ref={setTrigger}
          aria-label={copy('actions', { name })}
        >
          <SettingsActionIcon name="more" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" container={trigger?.closest<HTMLElement>('[role="dialog"]')}>
        <DropdownMenuItem onSelect={filter}>
          {copy(filtered ? 'allProjects' : 'archiveOnlyProject')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={toggle}>
          {copy(expanded ? 'collapseGroup' : 'expandGroup')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function NativeArchiveSettings({
  onOpen,
  ...scope
}: ArchiveScope & { onOpen?(sessionId: string): void }) {
  const copy = useTranslation('common');
  const language = useLanguage();
  const { snapshot, failed, slow, error, pending, change, reload } = useNativeArchive(scope);
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState('0');
  const [project, setProject] = useState(allProjects);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const noProject = copy('noProject');
  const groups = useMemo(
    () => projectGroups(snapshot?.rows ?? [], noProject),
    [snapshot, noProject],
  );
  const selected = groups.some(({ id }) => project === id) ? project : allProjects;
  const query = search.trim().toLocaleLowerCase();
  const since = Number(period) ? Date.now() - Number(period) * 86_400_000 : 0;
  const filtered = groups.flatMap(({ id, name, rows }) => {
    if (selected !== allProjects && selected !== id) return [];
    const matched = name.toLocaleLowerCase().includes(query);
    const visible = rows.filter(
      (row) =>
        (matched || row.title.toLocaleLowerCase().includes(query)) &&
        (!since || (row.updatedAt ?? 0) >= since),
    );
    return visible.length ? [{ id, name, rows: visible }] : [];
  });
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(language, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    [language],
  );
  const expand = () => setCollapsed(new Set());
  function selectProject(id: string) {
    setProject(id);
    expand();
  }
  return (
    <section
      className="settings-archive"
      aria-label={copy('archiveChat')}
      aria-busy={!snapshot && !failed}
    >
      <NativeSettingsHeading title={copy('archiveChat')} />
      <div className="archive-filters">
        <div className="archive-search">
          <SettingsActionIcon name="search" />
          <Input
            data-settings-search=""
            type="search"
            aria-label={copy('searchArchive')}
            placeholder={copy('searchArchive')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              expand();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search) {
                event.preventDefault();
                event.stopPropagation();
                setSearch('');
              }
            }}
          />
        </div>
        <div className="archive-filter">
          <SettingsActionIcon name="listFilter" />
          <SelectField
            value={period}
            aria-label={copy('archiveUpdated')}
            options={[
              { value: '0', label: copy('allChats') },
              { value: '7', label: copy('archiveWeek') },
              { value: '30', label: copy('archiveMonth') },
              { value: '365', label: copy('archiveYear') },
            ]}
            onValueChange={(value) => {
              setPeriod(value);
              expand();
            }}
          />
        </div>
        <div className="archive-filter">
          <SettingsActionIcon name="folder" />
          <SelectField
            aria-label={copy('allProjects')}
            value={selected}
            options={[
              { value: allProjects, label: copy('allProjects') },
              ...groups.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onValueChange={selectProject}
          />
        </div>
      </div>
      {failed ? (
        <div role="alert">
          {copy('archiveReadFailed')}
          {scope.storeId && (
            <Button variant="outline" size="sm" onClick={reload}>
              {copy('retryArchive')}
            </Button>
          )}
        </div>
      ) : !snapshot ? (
        slow && <p role="status">{copy('loading')}</p>
      ) : !filtered.length ? (
        <p role="status">{copy(snapshot.rows.length ? 'noMatchingChats' : 'noArchivedChats')}</p>
      ) : null}
      {filtered.map(({ id, name, rows }) => {
        const expanded = !collapsed.has(id);
        const toggle = () =>
          setCollapsed((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        return (
          <section key={id} className="archive-group" aria-label={name}>
            <header>
              <Button
                variant="plain"
                className="archive-group-heading"
                aria-expanded={expanded}
                onClick={toggle}
              >
                <SettingsActionIcon name={id === unassigned ? 'computer' : 'folder'} />
                <span>{name}</span>
              </Button>
              <small>{copy('archiveCount', { count: rows.length })}</small>
              <ProjectMenu
                name={name}
                expanded={expanded}
                toggle={toggle}
                filtered={selected === id}
                filter={() => selectProject(selected === id ? allProjects : id)}
              />
            </header>
            {expanded && (
              <ul>
                {rows.map((row) => {
                  const title = row.title.trim() || copy('newChat');
                  const time = row.updatedAt == null ? undefined : new Date(row.updatedAt);
                  const busy = pending?.id === row.id && pending.action;
                  return (
                    <li key={row.id}>
                      <div className="archive-row">
                        <Button
                          variant="plain"
                          className="archive-open"
                          title={title}
                          aria-label={title}
                          disabled={failed || !onOpen || !!busy}
                          onClick={() => onOpen?.(row.id)}
                        >
                          <span>{title}</span>
                          {time && Number.isFinite(time.getTime()) && (
                            <time dateTime={time.toISOString()} title={copy('archiveUpdated')}>
                              {language === 'zh-CN'
                                ? date.format(time).replace('日 ', '日，')
                                : date.format(time)}
                            </time>
                          )}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={failed || !!pending}
                          aria-label={`${copy('unarchive')} · ${title}`}
                          aria-busy={busy === 'restore'}
                          onClick={() => void change(row.id, 'restore')}
                        >
                          <ButtonSpinner active={busy === 'restore'} />
                          {copy('unarchive')}
                        </Button>
                        {snapshot?.canDelete && (
                          <Button
                            variant="destructive"
                            className="archive-delete"
                            size="sm"
                            disabled={failed || !!pending}
                            aria-label={`${copy('delete')} · ${title}`}
                            aria-busy={busy === 'delete'}
                            onClick={() => void change(row.id, 'delete')}
                          >
                            <ButtonSpinner active={busy === 'delete'} />
                            {copy('delete')}
                          </Button>
                        )}
                      </div>
                      {error?.id === row.id && <div role="alert">{error.message}</div>}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}
