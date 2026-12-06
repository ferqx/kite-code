import {
  Delete02Icon,
  Download04Icon,
  MoreHorizontalIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual';
import { type ReactNode, type RefObject, useCallback, useId, useMemo, useState } from 'react';
import { NativeButton } from './components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Input } from './components/ui/input';
import { Spinner } from './components/ui/spinner';
import { FileTypeIcon } from './FileTypeIcon';
import type { OutputFileSummary } from './OutputFiles';
import { outputFileFormat } from './output-file-format';
import { Button } from './ui';

export const outputLibraryCategories = [
  ['all', '全部'],
  ['documents', '文档'],
  ['presentations', '幻灯片'],
  ['spreadsheets', '电子表格'],
  ['images', '图片'],
  ['other', '其他文件'],
] as const;

export type OutputLibraryCategory = (typeof outputLibraryCategories)[number][0];
export type OutputLibraryItem = OutputFileSummary & { rootSessionId: string };

export function outputLibraryFileKey(file: OutputLibraryItem) {
  return JSON.stringify([file.storeId, file.sessionId, file.fileId, file.locator]);
}

const relativeTime = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
function fileTime(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  const label =
    minutes < 1
      ? '刚刚'
      : minutes < 60
        ? relativeTime.format(-minutes, 'minute')
        : minutes < 1440
          ? relativeTime.format(-Math.floor(minutes / 60), 'hour')
          : minutes < 10080
            ? relativeTime.format(-Math.floor(minutes / 1440), 'day')
            : dateTime.format(timestamp);
  return (
    <time dateTime={value} title={dateTime.format(timestamp)}>
      {label}
    </time>
  );
}

export function OutputLibrary(props: {
  search: string;
  category: OutputLibraryCategory;
  items: readonly OutputLibraryItem[];
  activeFile?: OutputLibraryItem;
  busy: boolean;
  notice?: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  onSearch: (value: string) => void;
  onCategory: (value: OutputLibraryCategory) => void;
  onOpen: (file: OutputLibraryItem) => void;
  pendingActions: ReadonlySet<string>;
  onFileAction: (file: OutputLibraryItem, action: 'save' | 'remove') => void;
  renderThumbnail?: (file: OutputLibraryItem) => ReactNode;
}) {
  const { items, scrollRef } = props;
  const searchId = useId();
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
    estimateSize: () => 63,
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
          <div className="utility-page-heading">
            <h1>全部资料</h1>
          </div>
          <div className="utility-page-toolbar output-library-toolbar">
            <fieldset className="output-library-filters utility-page-filters">
              <legend className="sr-only">资料分类</legend>
              {outputLibraryCategories.map(([value, label]) => (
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
                id={searchId}
                type="search"
                aria-label="搜索资料"
                placeholder="搜索文件或会话"
                value={props.search}
                maxLength={200}
                onChange={(event) => props.onSearch(event.currentTarget.value)}
              />
            </label>
          </div>
        </div>
      </header>
      <div className="output-library-scroll utility-page-scrollbar" ref={scrollRef}>
        <div
          className="utility-page-content output-library-results"
          aria-busy={props.busy || undefined}
        >
          {props.items.length > 0 && (
            <ul
              className="output-library-files"
              aria-label="产出文件"
              data-virtual={virtual || undefined}
              style={virtual ? { height: list.getTotalSize() } : undefined}
            >
              {rows.map(({ index, start }) => {
                const file = items[index]!;
                const key = keys[index]!;
                const sameFile = activeKey === key;
                const pending = props.pendingActions.has(key);
                return (
                  <li
                    key={key}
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
                      type="button"
                      className="output-library-file"
                      aria-current={sameFile || undefined}
                      onClick={() => props.onOpen(file)}
                    >
                      <span className="output-library-file-icon">
                        <FileTypeIcon format={outputFileFormat(file.name, file.mediaType)} />
                        {props.renderThumbnail?.(file)}
                      </span>
                      <span className="output-library-file-copy">
                        <strong title={file.name}>{file.name}</strong>
                        {fileTime(file.publishedAt)}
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
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="output-library-row-menu"
                          aria-label={`${file.name} 的更多操作`}
                          aria-busy={pending || undefined}
                        >
                          <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="output-library-row-actions">
                        <DropdownMenuItem
                          disabled={pending}
                          onSelect={() => props.onFileAction(file, 'save')}
                        >
                          <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
                          另存为
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="output-library-remove"
                          disabled={pending}
                          onSelect={() => props.onFileAction(file, 'remove')}
                        >
                          <HugeiconsIcon icon={Delete02Icon} aria-hidden="true" />
                          删除
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                );
              })}
            </ul>
          )}
          {props.notice && <div className="output-library-notice">{props.notice}</div>}
          {props.busy && props.items.length === 0 && !props.notice && (
            <div className="output-library-notice">
              <Spinner aria-label="正在读取资料" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
