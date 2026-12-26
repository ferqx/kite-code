import {
  ConversationTurnElementContext,
  FileDiff,
  FileTreeFileIcon,
  type Message,
  OpenWorkspaceChangeContext,
  useConversationReadActive,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import type { NativeFileChange, NativeFileChangeDetail } from './file-changes-bridge';
import type { NativeBridge } from './native-bridge';
import { nativeOutputRunId } from './native-output-files';
import { nativeReadDeadline } from './native-read-deadline';
import './native-turn-diff.css';

type Source = {
  bridge: NativeBridge;
  generation: number;
  storeId: string;
  sessionId: string;
  viewSelection: number;
  messages: readonly Message[];
  entries: readonly NativeFileChange[];
  pendingRuns?: ReadonlySet<string>;
  refreshing?: boolean;
  loading: boolean;
};
type Result = NonNullable<NativeFileChangeDetail['turn']>;
type FileRow = { id: string; path: string; result: Result | { status: 'error' } };
type Group = { ids: string[]; receipts: string[]; files: Map<string, NativeFileChange> };
const TurnSource = createContext<
  { disclosureKey: string; source: Source; groups: Map<string, Group> } | undefined
>(undefined);

export function TurnDiffSource({ value, children }: { value?: Source; children: ReactNode }) {
  const entries = value?.entries;
  const messages = value?.messages;
  const pendingRuns = value?.pendingRuns;
  const storeId = value?.storeId;
  const sessionId = value?.sessionId;
  const pendingMessages = pendingRuns?.size ? messages : undefined;
  const groups = useMemo(() => {
    const owners = new Map<string, Group>();
    for (const entry of entries ?? []) {
      if (!entry.turnOwner || !entry.path || !entry.turnSeq) continue;
      let group = owners.get(entry.turnOwner);
      if (!group) {
        group = { ids: [], receipts: [], files: new Map() };
        owners.set(entry.turnOwner, group);
      }
      group.ids.push(entry.changeId);
      group.receipts.push(entry.messageId);
      const previous = group.files.get(entry.path);
      if (!previous?.turnSeq || BigInt(entry.turnSeq) > BigInt(previous.turnSeq))
        group.files.set(entry.path, entry);
    }
    // A continuation can contribute another write to an earlier turn.
    if (pendingRuns?.size) {
      for (const run of pendingRuns) owners.delete(run);
      for (const row of pendingMessages ?? []) {
        if (!row.turnId || !row.conversationTurnId) continue;
        const run = nativeOutputRunId(row.turnId, storeId, sessionId);
        if (run && pendingRuns.has(run)) owners.delete(row.conversationTurnId);
      }
    }
    return owners;
  }, [entries, pendingRuns, pendingMessages, storeId, sessionId]);
  // Older history pages and refreshed receipts must not reset a manual expansion.
  const latestEnd = useMemo(() => {
    let latest: Message | undefined;
    for (const row of messages ?? []) {
      if (row.systemKind !== 'turn_timing' || row.turnFinishedAtMs === undefined) continue;
      if (row.turnFinishedAtMs > (latest?.turnFinishedAtMs ?? -1)) latest = row;
    }
    return latest && [latest.turnId, latest.turnFinishedAtMs];
  }, [messages]);
  const context = useMemo(
    () =>
      value && {
        source: value,
        groups,
        disclosureKey: JSON.stringify([value.viewSelection, latestEnd]),
      },
    [value, groups, latestEnd],
  );
  return <TurnSource value={context}>{children}</TurnSource>;
}

// Only the collapsed totals survive a selection change. Main issues new change
// handles on every list read, including for the same immutable receipts.
type Totals = { count: number; added: number; removed: number; complete: boolean };
type SavedTotals = { turn: string; scope: string; receipts: string; view: number; totals: Totals };

function PendingTotals({ totals }: { totals: Totals }) {
  const uiText = useTranslation('activity');
  return (
    <section className="turn-diff" aria-label={uiText('filesChangedThisTurn')}>
      <button type="button" className="turn-diff-toggle" disabled aria-expanded={false}>
        <SummaryLabel {...totals} />
        <Chevron />
      </button>
    </section>
  );
}

export function NativeTurnDiff({
  turnId,
  owner,
  snapshotOnly,
}: {
  turnId: string;
  owner?: string;
  snapshotOnly?: boolean;
}) {
  const context = useContext(TurnSource);
  const active = useConversationReadActive();
  const [saved, setSaved] = useState<SavedTotals>();
  const turn = JSON.stringify([turnId, owner]);
  const prior = saved?.turn === turn ? saved : undefined;
  const source = context?.source;
  const run = source && nativeOutputRunId(turnId, source.storeId, source.sessionId);
  const group = context?.groups.get(owner ?? run ?? turnId);
  const scope = source && JSON.stringify([source.generation, source.storeId, source.sessionId]);
  // A completed list without this group (including a failed verification) ends
  // display reuse. A later selection must not resurrect those totals.
  const invalidated = active && !group && !source?.refreshing && !source?.loading;
  useLayoutEffect(() => {
    if (invalidated) setSaved(undefined);
  }, [invalidated]);
  if (!context || !source || !scope)
    return !active && prior ? <PendingTotals totals={prior.totals} /> : null;
  if (!group)
    return prior?.scope === scope && prior.view !== source.viewSelection && source.refreshing ? (
      <PendingTotals totals={prior.totals} />
    ) : null;
  const receipts = JSON.stringify(group.receipts);
  return (
    <Summary
      key={JSON.stringify(group.ids)}
      previous={prior?.scope === scope && prior.receipts === receipts ? prior.totals : undefined}
      onSettled={(totals) =>
        setSaved(totals ? { turn, scope, receipts, view: source.viewSelection, totals } : undefined)
      }
      disclosureKey={context.disclosureKey}
      source={source}
      files={Array.from(group.files.values())}
      snapshotOnly={snapshotOnly}
    />
  );
}

type Reader = Pick<Source, 'bridge' | 'generation'>;
async function request(source: Reader, changeId: string, readId: string) {
  const value = await nativeReadDeadline(
    source.bridge.request({
      method: 'fileChanges.detail',
      generation: source.generation,
      readId,
      changeId,
      view: 'turn',
    }),
  );
  if (
    !value ||
    !('changeId' in value) ||
    !('kind' in value) ||
    value.kind !== 'fileChanges.detail' ||
    value.changeId !== changeId ||
    !value.turn
  )
    throw Error('file_change_identity_mismatch');
  return value.turn;
}
function close(source: Reader, readId: string) {
  void source.bridge
    .request({ method: 'fileChanges.close', generation: source.generation, readId })
    .catch(() => {});
}
function Chevron() {
  return (
    <svg
      className="turn-diff-chevron"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function FileLabel({ path }: { path: string }) {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return (
    <>
      <FileTreeFileIcon path={path} />
      <span className="turn-diff-basename">{path.slice(separator + 1)}</span>
      {separator > 0 && <span className="turn-diff-directory">{path.slice(0, separator)}</span>}
    </>
  );
}

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="turn-diff-counts">
      {(added > 0 || removed === 0) && <span data-delta="added">+{added}</span>}
      {removed > 0 && <span data-delta="removed">−{removed}</span>}
    </span>
  );
}
function SummaryLabel({ count, added, removed, complete }: Totals) {
  const uiText = useTranslation('activity');
  return (
    <>
      {uiText('workspaceChangePanelsFiles', [count])}
      {complete ? (
        <Counts added={added} removed={removed} />
      ) : (
        <small>{uiText('incompleteDiff')}</small>
      )}
    </>
  );
}
function Summary({
  previous,
  onSettled,
  source,
  files,
  disclosureKey,
  snapshotOnly,
}: {
  previous?: Totals;
  onSettled: (value: Totals | undefined) => void;
  source: Source;
  files: NativeFileChange[];
  disclosureKey: string;
  snapshotOnly?: boolean;
}) {
  const uiText = useTranslation('activity');

  const turn = useContext(ConversationTurnElementContext);
  const activeConversation = useConversationReadActive();
  const [visited, setVisited] = useState(false);
  useEffect(() => {
    if (!activeConversation || visited) return;
    const target = turn?.current;
    const Observer = target?.ownerDocument.defaultView?.IntersectionObserver;
    if (!target || !Observer) {
      setVisited(true);
      return;
    }
    const observer = new Observer(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisited(true);
      },
      { root: target.closest('.conversation-viewport'), rootMargin: '300px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [turn, activeConversation, visited]);
  const [results, setResults] = useState(() => new Map<string, FileRow>());
  const [retry, setRetry] = useState(0);
  const [openedAt, setOpenedAt] = useState<string>();
  const open = openedAt === disclosureKey;
  const [loaded, setLoaded] = useState(-1);
  const busy = loaded !== retry;
  // biome-ignore lint/correctness/useExhaustiveDependencies: The parent keys this reader by the complete set of immutable observation IDs.
  useEffect(() => {
    if (!visited || !activeConversation || source.loading || !busy) return;
    let active = true;
    const inFlight = new Set<string>();
    const next = new Map(results);
    const pending = files.filter(({ changeId }) => {
      const row = next.get(changeId);
      return !row || row.result.status === 'error';
    });
    let cursor = 0;
    const read = async () => {
      while (active && cursor < pending.length) {
        const file = pending[cursor++]!;
        const readId = crypto.randomUUID();
        inFlight.add(readId);
        const result = await request(source, file.changeId, readId).catch(
          () => ({ status: 'error' }) as const,
        );
        if (!active) return;
        inFlight.delete(readId);
        if (result.status === 'error') close(source, readId);
        next.set(file.changeId, { id: file.changeId, path: file.path!, result });
        setResults(new Map(next));
      }
    };
    void Promise.all(Array.from({ length: Math.min(3, pending.length) }, read)).then(() => {
      if (active) setLoaded(retry);
    });
    return () => {
      active = false;
      for (const readId of inFlight) close(source, readId);
    };
  }, [source.loading, retry, visited, activeConversation, busy]);
  const rows = files.flatMap(({ changeId }) => {
    const row = results.get(changeId);
    return row && row.result.status !== 'unchanged' ? [row] : [];
  });

  let added = 0,
    removed = 0,
    complete = true;
  for (const { result } of rows) {
    if (result.status !== 'changed') {
      complete = false;
      continue;
    }
    added += result.added;
    removed += result.removed;
  }
  const count = rows.length;
  const ready = results.size === files.length;
  const remember = useEffectEvent(onSettled);
  useLayoutEffect(() => {
    if (ready) remember(count ? { count, added, removed, complete } : undefined);
  }, [ready, count, added, removed, complete]);
  if (!ready && previous) return <PendingTotals totals={previous} />;
  if (!count) return null;
  return (
    <section className="turn-diff" aria-label={uiText('filesChangedThisTurn')}>
      <button
        type="button"
        className="turn-diff-toggle"
        aria-expanded={open}
        onClick={() => setOpenedAt(open ? undefined : disclosureKey)}
      >
        {results.size < files.length ? (
          <small>{uiText('readingDiff')}</small>
        ) : (
          <SummaryLabel count={count} added={added} removed={removed} complete={complete} />
        )}
        <Chevron />
      </button>
      {open && (
        <div className="turn-diff-list">
          {rows.map((row) => (
            <File key={row.id} row={row} source={source} snapshotOnly={snapshotOnly} />
          ))}
          {rows.some((row) => row.result.status === 'error') && (
            <button type="button" disabled={busy} onClick={() => setRetry(retry + 1)}>
              {uiText('reloadDiff')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
function File({
  row: { id, path, result },
  source,
  snapshotOnly,
}: {
  row: FileRow;
  source: Source;
  snapshotOnly?: boolean;
}) {
  const uiText = useTranslation('activity');

  const openChanges = useContext(OpenWorkspaceChangeContext);
  const [open, setOpen] = useState(false);
  // A bounded patch may contain only a hunk header and unchanged context.
  const hasChanges = result.status === 'changed' && /^[+-]/m.test(result.text);
  return (
    <div className="turn-diff-file">
      <div className="turn-diff-heading">
        <button
          type="button"
          aria-label={uiText('turnDiffPreview', [
            open ? uiText('collapse') : uiText('expand'),
            path,
          ])}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Chevron />
        </button>
        <button
          type="button"
          className="turn-diff-name"
          title={path}
          aria-label={path}
          disabled={source.loading || (!snapshotOnly && !openChanges)}
          onClick={() => (snapshotOnly ? setOpen(!open) : openChanges?.(path))}
        >
          <FileLabel path={path} />
        </button>
        {result.status === 'changed' && <Counts {...result} />}
      </div>
      {open &&
        (result.status === 'changed' ? (
          hasChanges ? (
            <FileDiff
              inline
              path={path}
              message={{
                id,
                role: 'tool',
                settled: true,
                text: '',
                toolResult: { ok: true, status: 'success', stdout: result.text },
              }}
            />
          ) : (
            <small>{result.truncated ? uiText('diffTooLongToPreview') : uiText('emptyFile')}</small>
          )
        ) : (
          <small>
            {result.status === 'error'
              ? uiText('cannotLoadHistoricalSnapshot')
              : result.status === 'large'
                ? uiText('fileOrDiffTooLargeForStatistics')
                : uiText('missingOrDiscontinuousHistoryNetDiffUnknown')}
          </small>
        ))}
    </div>
  );
}
