import {
  AiFolder01Icon,
  ArrowDown02Icon,
  Delete02Icon,
  Download04Icon,
  MoreHorizontalIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button as IconButton, NativeButton } from './components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { Spinner } from './components/ui/spinner';
import { FileTypeIcon } from './FileTypeIcon';
import { currentLanguage, displayText, useTranslation } from './i18n';
import { FileNameParts, type OutputFileSummary } from './OutputFiles';
import { outputFileFormat } from './output-file-format';
import { Button } from './ui';

const outputLibraryCategories = () =>
  [
    ['all', displayText('content', 'all')],
    ['documents', displayText('content', 'documents')],
    ['presentations', displayText('content', 'slides')],
    ['spreadsheets', displayText('content', 'spreadsheets')],
    ['images', displayText('content', 'outputFileFormatImage')],
    ['other', displayText('content', 'otherFiles')],
  ] as const;

export type OutputLibraryCategory = ReturnType<typeof outputLibraryCategories>[number][0];
export type OutputLibraryItem = OutputFileSummary & { rootSessionId: string; sessionTitle: string };

export function outputLibraryFileKey(file: OutputLibraryItem) {
  return JSON.stringify([file.storeId, file.sessionId, file.fileId, file.locator]);
}

const dateTime = () =>
  new Intl.DateTimeFormat(currentLanguage(), { dateStyle: 'medium', timeStyle: 'medium' });
const sizeUnits = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
const fileSize = () => new Intl.NumberFormat(currentLanguage(), { maximumFractionDigits: 1 });

function displaySize(bytes: string) {
  let size = Number(bytes);
  let unit = 0;
  while (size >= 1000 && unit < sizeUnits.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${fileSize().format(size)} ${sizeUnits[unit]}`;
}

// Published times use UTC. Show seconds only where the same minute would be ambiguous.
function minuteKey(file: OutputLibraryItem) {
  return `${file.publishedAt.slice(0, 16)}:${file.name}`;
}

function fileTime(value: string, seconds: boolean, today: Date) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()))
    return <span title={displayText('content', 'collectionTimeUnknown')}>—</span>;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const day =
    date.toDateString() === today.toDateString()
      ? displayText('content', 'today')
      : date.toDateString() === yesterday.toDateString()
        ? displayText('content', 'yesterday')
        : date.getFullYear() === today.getFullYear()
          ? displayText('content', '', {
              0: String(date.getMonth() + 1),
              1: String(date.getDate()),
            })
          : `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  return (
    <time dateTime={value} title={dateTime().format(date)}>
      {day} {date.toTimeString().slice(0, seconds ? 8 : 5)}
    </time>
  );
}

const emptyItems: readonly OutputLibraryItem[] = [];

export function OutputLibrary(props: {
  search: string;
  category: OutputLibraryCategory;
  results?: { items: readonly OutputLibraryItem[]; filtered: boolean; stale: boolean };
  activeFile?: OutputLibraryItem;
  busy: boolean;
  notice?: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  onSearch: (value: string) => void;
  onCategory: (value: OutputLibraryCategory) => void;
  onClearFilters: () => void;
  onOpen: (file: OutputLibraryItem) => void;
  pendingActions: ReadonlySet<string>;
  onFileAction: (file: OutputLibraryItem, action: 'save' | 'remove') => void;
  renderThumbnail?: (file: OutputLibraryItem) => ReactNode;
}) {
  const localize = useTranslation('content');

  const { scrollRef } = props;
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const { items: files = emptyItems, filtered, stale } = props.results ?? {};
  const [oldestFirst, setOldestFirst] = useState(false);
  const items = useMemo(
    () =>
      oldestFirst
        ? [...files].sort((a, b) => {
            if (!a.publishedAt || !b.publishedAt)
              return Number(!a.publishedAt) - Number(!b.publishedAt);
            return Date.parse(a.publishedAt) - Date.parse(b.publishedAt);
          })
        : files,
    [files, oldestFirst],
  );
  const repeatedMinutes = useMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const file of files) {
      const minute = minuteKey(file);
      if (seen.has(minute)) repeated.add(minute);
      seen.add(minute);
    }
    return repeated;
  }, [files]);
  const today = new Date();
  const keys = useMemo(() => items.map(outputLibraryFileKey), [items]);
  const getItemKey = useCallback((index: number) => keys[index]!, [keys]);
  const [focusedKey, setFocusedKey] = useState<string>();
  const [menuKey, setMenuKey] = useState<string>();
  const retainedIndexes = useMemo(
    () => [focusedKey, menuKey].map((key) => (key === undefined ? -1 : keys.indexOf(key))),
    [focusedKey, menuKey, keys],
  );
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = new Set(defaultRangeExtractor(range));
      // Keep the focused row and its adjacent Tab stops mounted at range boundaries.
      for (const index of retainedIndexes) {
        if (index < 0) continue;
        indexes.add(index);
        if (index > 0) indexes.add(index - 1);
        if (index + 1 < range.count) indexes.add(index + 1);
      }
      return [...indexes].sort((a, b) => a - b);
    },
    [retainedIndexes],
  );
  const virtual = items.length > 24;
  const list = useVirtualizer({
    enabled: virtual,
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: () => 56,
    overscan: 6,
    // Keep the reading position when scrolled. At the top, show new publications first.
    anchorTo: scrollRef.current?.scrollTop ? 'end' : 'start',
    rangeExtractor,
  });
  const rows = virtual
    ? list.getVirtualItems().map(({ index, start }) => ({ index, start }))
    : items.map((_, index) => ({ index, start: undefined }));
  const activeKey = props.activeFile && outputLibraryFileKey(props.activeFile);
  return (
    <div className="output-library">
      <header className="output-library-header utility-page-scrollbar utility-page-top">
        <div className="utility-page-content">
          <div className="utility-page-heading output-library-heading">
            <h1>{localize('allFiles')}</h1>
            {items.length > 0 && (
              <span className="output-library-count">
                {localize('libraryFileCount', { count: items.length })}
              </span>
            )}
            {stale && (
              <span className="output-library-updating">
                <Spinner size={14} aria-label={localize('updatingLibrary')} />
              </span>
            )}
          </div>
          <div className="utility-page-toolbar output-library-toolbar">
            <fieldset className="output-library-filters utility-page-filters">
              <legend className="sr-only">{localize('categories')}</legend>
              {outputLibraryCategories().map(([value, label]) => (
                <Button
                  key={value}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={props.category === value}
                  onClick={() => props.onCategory(value)}
                >
                  {label}
                </Button>
              ))}
            </fieldset>
            <label className="utility-page-search output-library-search" htmlFor={searchId}>
              <HugeiconsIcon icon={Search01Icon} aria-hidden="true" />
              <Input
                ref={searchRef}
                id={searchId}
                type="search"
                aria-label={localize('searchLibrary')}
                placeholder={localize('searchFilesOrChats')}
                value={props.search}
                maxLength={200}
                onChange={(event) => props.onSearch(event.currentTarget.value)}
              />
            </label>
          </div>
          <div className="output-library-columns">
            <span className="output-library-name-label">{localize('fileName')}</span>
            <span className="output-library-source">{localize('sourceChat')}</span>
            <span className="output-library-size">{localize('size')}</span>
            <NativeButton
              type="button"
              className="output-library-sort"
              aria-disabled={stale || undefined}
              aria-label={
                oldestFirst ? localize('collectedOldestFirst') : localize('collectedNewestFirst')
              }
              title={oldestFirst ? localize('newestFirst') : localize('oldestFirst')}
              onClick={() => {
                if (stale) return;
                if (scrollRef.current) scrollRef.current.scrollTop = 0;
                setOldestFirst((oldest) => !oldest);
              }}
            >
              {localize('outputLibraryCollected')}
              <HugeiconsIcon
                icon={ArrowDown02Icon}
                aria-hidden="true"
                data-ascending={oldestFirst}
              />
            </NativeButton>
          </div>
        </div>
      </header>
      <div className="output-library-scroll utility-page-scrollbar" ref={scrollRef}>
        <div
          className="utility-page-content output-library-results"
          aria-busy={props.busy || undefined}
          inert={stale || undefined}
        >
          {items.length > 0 && (
            <ul
              className="output-library-files"
              aria-label={localize('outputFiles')}
              data-virtual={virtual || undefined}
              style={virtual ? { height: list.getTotalSize() } : undefined}
            >
              {rows.map(({ index, start }) => {
                const file = items[index]!;
                const key = keys[index]!;
                const sameFile = activeKey === key;
                const pending = props.pendingActions.has(key);
                const source = file.sessionTitle.trim() || localize('untitledChat');
                const labelId = `${searchId}-file-${index}`;
                return (
                  <li
                    key={key}
                    className="utility-page-row"
                    ref={virtual ? list.measureElement : undefined}
                    data-index={index}
                    data-output-library-file={key}
                    data-current={sameFile || undefined}
                    aria-posinset={index + 1}
                    aria-setsize={items.length}
                    style={
                      start === undefined ? undefined : { transform: `translateY(${start}px)` }
                    }
                    onFocusCapture={() => setFocusedKey(key)}
                    onBlurCapture={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget))
                        setFocusedKey((current) => (current === key ? undefined : current));
                    }}
                  >
                    <NativeButton
                      id={labelId}
                      type="button"
                      className="output-library-file"
                      aria-current={sameFile || undefined}
                      onClick={() => !stale && props.onOpen(file)}
                    >
                      <span className="output-library-file-icon">
                        <FileTypeIcon format={outputFileFormat(file.name, file.mediaType)} />
                        {props.renderThumbnail?.(file)}
                      </span>
                      <strong className="output-library-name" title={file.name}>
                        <FileNameParts name={file.name} />
                      </strong>
                      <span className="output-library-source" title={source}>
                        {source}
                      </span>
                      <span
                        className="output-library-size"
                        title={localize('bytesWithCount', { 0: String(file.size) })}
                      >
                        {displaySize(file.size)}
                      </span>
                      <span className="output-library-time">
                        {fileTime(file.publishedAt, repeatedMinutes.has(minuteKey(file)), today)}
                      </span>
                    </NativeButton>
                    <DropdownMenu
                      modal={false}
                      onOpenChange={(open) =>
                        setMenuKey((current) =>
                          open ? key : current === key ? undefined : current,
                        )
                      }
                    >
                      <DropdownMenuTrigger asChild>
                        <IconButton
                          type="button"
                          variant="plain"
                          size="icon"
                          className="output-library-row-menu"
                          aria-label={localize('moreActionsFor', { 0: String(file.name) })}
                          aria-describedby={labelId}
                          aria-busy={pending || undefined}
                        >
                          <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="output-library-row-actions">
                        <DropdownMenuItem
                          disabled={pending || stale}
                          onSelect={() => props.onFileAction(file, 'save')}
                        >
                          <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
                          {localize('saveAs')}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="output-library-remove"
                          disabled={pending || stale}
                          onSelect={() => props.onFileAction(file, 'remove')}
                        >
                          <HugeiconsIcon icon={Delete02Icon} aria-hidden="true" />
                          {localize('delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                );
              })}
            </ul>
          )}
          {props.notice && <div className="output-library-notice">{props.notice}</div>}
          {props.results && !items.length && !props.busy && !props.notice && (
            <div className="output-library-notice output-library-empty">
              <HugeiconsIcon icon={filtered ? Search01Icon : AiFolder01Icon} aria-hidden="true" />
              <p role="status">
                {filtered
                  ? localize('noMatchingFiles')
                  : localize('filesAndImagesCreatedInChatsAppear')}
              </p>
              {filtered && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    props.onClearFilters();
                    searchRef.current?.focus();
                  }}
                >
                  {localize('clearFilters')}
                </Button>
              )}
            </div>
          )}
          {props.busy && !props.results && !props.notice && (
            <div className="output-library-notice">
              <Spinner aria-label={localize('loadingLibrary')} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
