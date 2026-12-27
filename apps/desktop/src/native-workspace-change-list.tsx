import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FileTreeFileIcon,
  useTextCopy,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { NativeBridge } from './native-bridge';
import {
  createWorkspaceDetailQueue,
  WorkspaceChangeDetail,
  type WorkspaceDetailCache,
} from './native-workspace-change-detail';
import { workspaceChangeStatus, workspacePathLabel } from './native-workspace-change-tree';
import type { WorkspaceChangePresentation } from './native-workspace-changes';
import type {
  NativeWorkspaceChange,
  NativeWorkspaceChangePage,
  NativeWorkspaceLineCounts,
} from './workspace-changes-bridge';

export function lineCountDescription({ added, removed }: NativeWorkspaceLineCounts) {
  return displayText('activity', 'linesAddedRemoved', [added, removed]);
}

function WorkspaceLineCounts({ counts }: { counts: NativeWorkspaceLineCounts }) {
  return (
    <span className="workspace-change-line-counts" aria-hidden="true">
      {(counts.added > 0 || !counts.removed) && <span data-delta="added">+{counts.added}</span>}
      {counts.removed > 0 && <span data-delta="removed">−{counts.removed}</span>}
    </span>
  );
}

function WorkspaceFileBar({
  entry,
  open,
  shared,
  onToggle,
  onRevealTree,
}: {
  entry: NativeWorkspaceChange;
  open: boolean;
  shared?: boolean;
  onToggle: (path: string, reveal: boolean) => void;
  onRevealTree: (path: string) => void;
}) {
  const uiText = useTranslation('activity');
  const content = useTranslation('content');
  const { path, oldPath, lineCounts } = entry;
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const directory = slash < 0 ? '' : path.slice(0, slash);
  const hint = oldPath ? uiText('originalPath', [path, oldPath]) : path;
  const status =
    entry.comparisonStatus ??
    (entry.untracked ? 'A' : entry.worktreeStatus.trim() || entry.indexStatus.trim());
  const copyPath = useTextCopy(path, window.kiteNative?.writeClipboardText);
  const copyName = useTextCopy(name, window.kiteNative?.writeClipboardText);
  return (
    <div className="workspace-change-file-bar">
      <Button
        variant="plain"
        className="workspace-change-toggle"
        aria-expanded={open}
        aria-label={hint}
        aria-description={[
          workspaceChangeStatus(entry),
          shared && uiText('modifiedOnBothSides'),
          lineCounts && lineCountDescription(lineCounts),
        ]
          .filter(Boolean)
          .join('，')}
        onClick={(event) => {
          const button = event.currentTarget;
          const list = button.closest('.workspace-change-list');
          const remaining = list
            ? list.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom
            : 0;
          onToggle(path, !open && remaining < 100);
        }}
      >
        <svg
          className="workspace-change-chevron"
          aria-hidden="true"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 3 5 5-5 5" />
        </svg>
        <span className="workspace-change-file-heading" title={hint} data-status={status}>
          <FileTreeFileIcon path={path} />
          <strong>{workspacePathLabel(name)}</strong>
          {directory && (
            <span className="workspace-change-directory">
              <bdi dir="ltr">{workspacePathLabel(directory)}</bdi>
            </span>
          )}
        </span>
        {shared && <span className="workspace-change-shared">{uiText('modifiedOnBothSides')}</span>}
        {lineCounts && <WorkspaceLineCounts counts={lineCounts} />}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        className="workspace-change-locate"
        title={uiText('locateInTree')}
        aria-label={uiText('locateInTreeFor', [path])}
        onClick={() => onRevealTree(path)}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 16 16 4M6 4h10v10" />
        </svg>
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label={content('moreActionsFor', [path])}>
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor">
              <circle cx="4" cy="10" r="1.6" />
              <circle cx="10" cy="10" r="1.6" />
              <circle cx="16" cy="10" r="1.6" />
            </svg>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void copyPath.copyMessage()}>
            {uiText('copyRelativePath')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copyName.copyMessage()}>
            {uiText('copyFileName')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const ROW_HEIGHT = 32;

export function WorkspaceChangeList({
  page,
  bridge,
  generation,
  selectedPath,
  expanded,
  onToggle,
  onRevealTree,
  reveal,
  layout,
  refreshing,
  listFailed,
  detailCache,
  presentation,
  sharedPaths,
}: {
  page: NativeWorkspaceChangePage;
  bridge: NativeBridge;
  generation: number;
  selectedPath?: string;
  expanded?: ReadonlySet<string>;
  onToggle: (path: string, reveal: boolean) => void;
  onRevealTree: (path: string) => void;
  reveal?: { path: string };
  layout: 'split' | 'unified';
  refreshing: boolean;
  listFailed: boolean;
  detailCache?: WorkspaceDetailCache;
  presentation?: WorkspaceChangePresentation;
  sharedPaths?: ReadonlySet<string>;
}) {
  const [enqueue] = useState(createWorkspaceDetailQueue);
  const scroll = useRef<HTMLDivElement>(null);
  const { entries } = page;
  // Keep only fold IDs for expanded files. The host reuses a change ID only
  // when it has verified the file is unchanged, even after body eviction.
  const [contextFolds] = useState(() => new Map<string, ReadonlySet<number>>());
  useLayoutEffect(() => {
    if (!contextFolds.size) return;
    const keep = new Set(
      entries.filter((entry) => expanded?.has(entry.path)).map((entry) => entry.changeId),
    );
    for (const id of contextFolds.keys()) if (!keep.has(id)) contextFolds.delete(id);
  }, [contextFolds, entries, expanded]);
  const previousLayout = useRef(layout);
  useLayoutEffect(() => {
    if (previousLayout.current !== layout) contextFolds.clear();
    previousLayout.current = layout;
  }, [contextFolds, layout]);
  const virtual = entries.length >= 96;
  const [focused, setFocused] = useState<string>();
  const indexes = useMemo(
    () => new Map(entries.map(({ path }, index) => [path, index])),
    [entries],
  );
  const anchor = useRef(presentation?.listAnchor);
  const getItemKey = useCallback((index: number) => entries[index]!.path, [entries]);
  const list = useVirtualizer({
    enabled: virtual,
    count: entries.length,
    getScrollElement: () => scroll.current,
    getItemKey,
    estimateSize: () => ROW_HEIGHT,
    overscan: 6,
    initialOffset: () => {
      const saved = anchor.current;
      return saved ? (indexes.get(saved.path) ?? 0) * ROW_HEIGHT + saved.offset : 0;
    },
    rangeExtractor(range) {
      const result = defaultRangeExtractor(range);
      const index = focused && indexes.get(focused);
      if (typeof index === 'number' && !result.includes(index)) result.push(index);
      return result.sort((a, b) => a - b);
    },
  });
  const lastReveal = useRef<typeof reveal>(undefined);
  const previousIndexes = useRef<typeof indexes>(undefined);
  useLayoutEffect(() => {
    const element = scroll.current;
    const content = element?.firstElementChild;
    const previous = previousIndexes.current;
    previousIndexes.current = indexes;
    const requested = reveal && reveal !== lastReveal.current;
    lastReveal.current = reveal;
    const target = requested ? { path: reveal.path, offset: 0 } : anchor.current;
    if (!element || !content || !target) return;
    const index = indexes.get(target.path);
    if (index === undefined || (!requested && previous?.get(target.path) === index)) return;

    // At the end of a virtual list the estimated height can initially clamp
    // scrollTop. Keep the same file in view as its measured preview arrives.
    if (virtual) list.scrollToIndex(index, { align: 'start' });
    let applied: number | undefined;
    const observer = new ResizeObserver(align);
    function align() {
      const row = content?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      if (!row || !element || !target) return;
      if (applied !== undefined && Math.abs(element.scrollTop - applied) > 1) {
        observer.disconnect();
        return;
      }
      const top = row.offsetTop + Math.min(target.offset, Math.max(0, row.offsetHeight - 1));
      element.scrollTop = top;
      applied = element.scrollTop;
      if (Math.abs(top - applied) < 1) observer.disconnect();
    }
    observer.observe(content);
    align();
    return () => observer.disconnect();
  }, [indexes, list, reveal, virtual]);

  function rememberPosition(element: HTMLDivElement) {
    const top = element.scrollTop;
    const item = virtual ? list.getVirtualItemForOffset(top) : undefined;
    const row = item
      ? undefined
      : Array.from(element.querySelectorAll<HTMLElement>('li[data-index]')).find(
          (node) => node.offsetTop + node.offsetHeight > top,
        );
    const entry = entries[item?.index ?? Number(row?.dataset.index)];
    if (!entry) return;
    anchor.current = { path: entry.path, offset: top - (item?.start ?? row?.offsetTop ?? 0) };
    if (presentation) presentation.listAnchor = anchor.current;
  }

  const rows = virtual
    ? list.getVirtualItems().map(({ index, start }) => ({ index, start }))
    : entries.map((_, index) => ({ index, start: undefined }));
  return (
    <div
      ref={scroll}
      className="workspace-change-list"
      data-virtual={virtual || undefined}
      onScroll={(event) => rememberPosition(event.currentTarget)}
    >
      <ul style={virtual ? { height: list.getTotalSize() } : undefined}>
        {rows.map(({ index, start }) => {
          const entry = entries[index]!;
          const open = !!expanded?.has(entry.path);
          return (
            <li
              key={entry.path}
              data-index={index}
              ref={virtual ? list.measureElement : undefined}
              aria-setsize={entries.length}
              aria-posinset={index + 1}
              data-current={selectedPath === entry.path || undefined}
              onFocus={() => setFocused(entry.path)}
              onBlur={() => setFocused(undefined)}
              style={
                start === undefined
                  ? undefined
                  : { position: 'absolute', insetInline: 0, top: start }
              }
            >
              <WorkspaceFileBar
                entry={entry}
                open={open}
                onToggle={onToggle}
                onRevealTree={onRevealTree}
                shared={sharedPaths?.has(entry.path)}
              />
              {open && (
                <div className="workspace-change-preview">
                  <WorkspaceChangeDetail
                    bridge={bridge}
                    generation={generation}
                    entry={entry}
                    layout={layout}
                    observationId={page.readId}
                    observationBinding={page.observationBinding}
                    side={page.side}
                    retainedReadId={page.reusedReadId ?? page.retainedReadId}
                    detailCache={detailCache}
                    comparison={page.review?.comparison}
                    refreshing={refreshing}
                    listFailed={listFailed}
                    contextFolds={contextFolds}
                    enqueue={enqueue}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
