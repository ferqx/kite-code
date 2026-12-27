import { Button, ButtonSpinner, Input, SelectField, SettingsActionIcon } from '@kite-ai/ui/desktop';
import { useLanguage, useTranslation } from '@kite-ai/ui/desktop/messages';
import { useMemo, useState } from 'react';
import type { ArchivedChat } from './native-bridge';
import { isProjectlessWorkspace } from './native-projectless';
import { NativeSettingsHeading } from './native-settings-heading';
import { NativeSettingsListRow } from './native-settings-list-row';
import { type ArchiveScope, useNativeArchive } from './use-native-archive';
import './native-archive-settings.css';

const allProjects = '*';
const unassigned = ':unassigned';

function archiveProjects(rows: ArchivedChat[], noProject: string) {
  const names = new Map<string, string>();
  const chats = rows.map((row) => {
    const projectId = isProjectlessWorkspace(row.workspaceId) ? unassigned : row.workspaceId;
    const name = projectId === unassigned ? noProject : row.project;
    names.set(projectId, name);
    return { ...row, projectId, project: name };
  });
  const options = [...names]
    .map(([value, label]) => ({ value, label }))
    .sort(
      (a, b) =>
        Number(a.value === unassigned) - Number(b.value === unassigned) ||
        a.label.localeCompare(b.label),
    );
  return { chats, options };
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
  const noProject = copy('noProject');
  const { chats, options } = useMemo(
    () => archiveProjects(snapshot?.rows ?? [], noProject),
    [snapshot, noProject],
  );
  const selected = options.some(({ value }) => value === project) ? project : allProjects;
  const query = search.trim().toLocaleLowerCase();
  const since = Number(period) ? Date.now() - Number(period) * 86_400_000 : 0;
  const filtered = chats.filter(
    (row) =>
      (selected === allProjects || row.projectId === selected) &&
      (!query ||
        row.project.toLocaleLowerCase().includes(query) ||
        row.title.toLocaleLowerCase().includes(query)) &&
      (!since || (row.updatedAt ?? 0) >= since),
  );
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
  return (
    <section
      className="catalogue-settings settings-archive"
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
            onChange={(event) => setSearch(event.target.value)}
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
            onValueChange={setPeriod}
          />
        </div>
        <div className="archive-filter">
          <SettingsActionIcon name="folder" />
          <SelectField
            aria-label={copy('allProjects')}
            value={selected}
            options={[{ value: allProjects, label: copy('allProjects') }, ...options]}
            onValueChange={setProject}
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
      {!!filtered.length && (
        <ul className="provider-instance-list" aria-label={copy('archivedChats')}>
          {filtered.map((row) => {
            const title = row.title.trim() || copy('newChat');
            const time = row.updatedAt == null ? undefined : new Date(row.updatedAt);
            const busy = pending?.id === row.id && pending.action;
            return (
              <NativeSettingsListRow
                key={row.id}
                label={title}
                title={title}
                selected={false}
                status={null}
                disabled={failed || !onOpen || !!busy}
                onOpen={() => onOpen?.(row.id)}
                metadata={
                  <>
                    {row.project}
                    {time && Number.isFinite(time.getTime()) && (
                      <>
                        {' · '}
                        <time dateTime={time.toISOString()} title={copy('archiveUpdated')}>
                          {language === 'zh-CN'
                            ? date.format(time).replace('日 ', '日，')
                            : date.format(time)}
                        </time>
                      </>
                    )}
                    {error?.id === row.id && <span role="alert">{error.message}</span>}
                  </>
                }
                actions={
                  <div className="provider-instance-actions">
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
                }
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}
