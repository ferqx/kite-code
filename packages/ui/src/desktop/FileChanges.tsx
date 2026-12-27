import {
  type CSSProperties,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { NativeButton } from './components/ui/button';
import { ButtonGroup } from './components/ui/button-group';
import { CodeBlockCopyButton } from './components/ui/code-block';
import { ScrollArea } from './components/ui/scroll-area';
import {
  clipDiffLine,
  type DiffLine,
  type DiffModel,
  fileDiffRows,
  parseFileDiff,
} from './file-diff-model';
import { useTranslation } from './i18n';
import type { Message } from './types';
import { Button } from './ui';

export const diffFileName = (path: string) => path.split(/[/\\]/).at(-1) || path;

type DiffFoldOptions = {
  initialFolds?: ReadonlySet<number>;
  onFoldsChange?: (expanded: ReadonlySet<number>) => void;
};

type DiffHeader = { title: ReactNode; action: ReactNode } | false;
type DiffSides = { before: string; after: string; beforeTitle?: string };

export function FileDiffCounts({
  added,
  removed,
  preview,
}: {
  added: number;
  removed: number;
  preview?: boolean;
}) {
  const localize = useTranslation('content');

  return (
    <span
      className="file-diff-counts"
      title={localize('previewAddedRemoved', { 0: String(added), 1: String(removed) })}
    >
      {preview && localize('preview')}
      <span className="file-diff-added-count">+{added}</span>{' '}
      <span className="file-diff-removed-count">-{removed}</span>
    </span>
  );
}

export function FileChanges({
  messages,
  openFile,
  renderDetail,
  loading,
}: {
  messages: readonly Message[];
  openFile?: (path: string) => void;
  renderDetail?: (message: Message) => ReactNode;
  loading?: boolean;
}) {
  const localize = useTranslation('content');

  const [expanded, setExpanded] = useState(new Set<string>());
  return (
    <div className="results" aria-busy={loading || undefined}>
      <p>{localize('operationCount', { count: messages.length })}</p>
      {!loading && !messages.length && <p>{localize('noConfirmedFileToolChangesInThis')}</p>}
      {messages.map((message) => (
        <details
          className="file-change"
          key={message.id}
          onToggle={
            renderDetail
              ? (event) => {
                  const open = event.currentTarget.open;
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (open) next.add(message.id);
                    else next.delete(message.id);
                    return next;
                  });
                }
              : undefined
          }
        >
          <summary title={message.changedFile}>
            {message.changedFile || localize('noFilePathInHistory')}
          </summary>
          {message.changedFile && openFile && (
            <Button className="file-link" onClick={() => openFile(message.changedFile!)}>
              {message.changedFile}
            </Button>
          )}
          {renderDetail ? (
            expanded.has(message.id) && renderDetail(message)
          ) : !message.toolResult ? (
            <p>{localize('noReadableFinalOutputCheckTheTool')}</p>
          ) : (
            <FileDiff message={message} />
          )}
        </details>
      ))}
      <details className="change-scope">
        <summary>{localize('recordScope')}</summary>
        <p>{localize('onlySavedDiffsOrWritesFromSuccessful')}</p>
        <p>{localize('changesWithoutPerFileRecordsIncludingShell')}</p>
      </details>
    </div>
  );
}

/** Render host-verified text only. Identity changes discard the old reader and folding state. */
export function FileDiff({
  message,
  path = message.changedFile,
  scope = 'operation',
  layout,
  onLayoutChange,
  showLayoutControl = true,
  inline = false,
  openFile,
  fileOpenBlocked,
  header,
  sides,
  initialFolds,
  onFoldsChange,
}: DiffFoldOptions & {
  message: Message;
  path?: string;
  scope?: 'operation' | 'workspace';
  layout?: 'split' | 'unified';
  onLayoutChange?: (layout: 'split' | 'unified') => void;
  showLayoutControl?: boolean;
  inline?: boolean;
  openFile?: (path: string) => void;
  fileOpenBlocked?: boolean;
  header?: DiffHeader;
  sides?: DiffSides;
}) {
  const localize = useTranslation('content');

  const source =
    message.toolResult?.stdout ||
    message.toolResult?.stderr ||
    localize('theToolReturnedNoReadableDiff');
  const model = useMemo(() => parseFileDiff(source, path), [source, path]);
  return (
    <DiffReader
      key={`${message.id}:${scope}:${path ?? ''}`}
      model={model}
      path={path}
      scope={scope}
      layout={layout}
      onLayoutChange={onLayoutChange}
      showLayoutControl={showLayoutControl}
      copyText={inline ? source : undefined}
      openFile={openFile}
      fileOpenBlocked={fileOpenBlocked}
      header={header}
      initialFolds={initialFolds}
      onFoldsChange={onFoldsChange}
      sides={sides}
    />
  );
}

function DiffCode({ line }: { line: DiffLine }) {
  return (
    <span className="file-diff-code">
      {line.tokens.map((token, index) =>
        token.kind ? (
          <span key={index} className={`file-diff-token-${token.kind}`}>
            {token.text}
          </span>
        ) : (
          token.text
        ),
      )}
    </span>
  );
}

function DiffCell({
  line,
  change,
  side,
  showNumber = true,
  showSign = true,
}: {
  line?: DiffLine;
  change: boolean;
  side: 'before' | 'after';
  showNumber?: boolean;
  showSign?: boolean;
}) {
  const localize = useTranslation('content');

  if (!line) return <div className="file-diff-cell file-diff-empty" aria-hidden="true" />;
  const marker = !change ? ' ' : side === 'before' ? '-' : '+';
  return (
    <div
      className={`file-diff-cell${change ? (side === 'before' ? ' diff-removed' : ' diff-added') : ''}`}
    >
      <span
        className="file-diff-number"
        title={line.number === undefined ? localize('noLineNumberRecordedForThisSide') : undefined}
      >
        {showNumber ? (line.number ?? '') : ''}
      </span>{' '}
      <span
        className={showSign ? 'file-diff-sign' : 'sr-only'}
        role="img"
        aria-label={
          !change
            ? localize('unchangedLine')
            : side === 'before'
              ? localize('removedLine')
              : localize('addedLine')
        }
      >
        {marker}
      </span>
      <DiffCode line={line} />
    </div>
  );
}

function DiffReader({
  model,
  path,
  scope,
  layout: controlledLayout,
  onLayoutChange,
  showLayoutControl,
  copyText,
  openFile,
  fileOpenBlocked,
  header,
  sides,
  initialFolds,
  onFoldsChange,
}: DiffFoldOptions & {
  model: DiffModel;
  path?: string;
  scope: 'operation' | 'workspace';
  layout?: 'split' | 'unified';
  onLayoutChange?: (layout: 'split' | 'unified') => void;
  showLayoutControl: boolean;
  copyText?: string;
  openFile?: (path: string) => void;
  fileOpenBlocked?: boolean;
  header?: DiffHeader;
  sides?: DiffSides;
}) {
  const localize = useTranslation('content');

  const inline = copyText !== undefined;
  const singleUnifiedGutter = inline || scope === 'workspace';
  const workspaceGit = scope === 'workspace' && model.format === 'git';
  const compactMetadata = inline || workspaceGit;
  const [localLayout, setLayout] = useState<'split' | 'unified'>('split');
  const layout = inline ? 'unified' : (controlledLayout ?? localLayout);
  const [folds, setFolds] = useState({
    model,
    layout,
    expanded: initialFolds ?? new Set<number>(),
  });
  // Clear invalid folds before rendering a changed body or layout.
  const foldsCurrent = folds.model === model && folds.layout === layout;
  if (!foldsCurrent) setFolds({ model, layout, expanded: new Set() });
  const expanded = foldsCurrent ? folds.expanded : new Set<number>();
  const keepFoldControls = header === false;
  const rows = useMemo(() => {
    const result = fileDiffRows(model[layout], expanded, keepFoldControls);
    if (!compactMetadata || model.format === 'plain') return result;
    let seenHunk = false;
    return result.filter((row) => {
      if (row.kind !== 'meta') return true;
      if (row.text === '\\ No newline at end of file') return true;
      if (!row.text.startsWith('@@ '))
        return workspaceGit && /^(old|new) mode [0-7]{6}$/.test(row.text);
      if (seenHunk) return true;
      seenHunk = true;
      return false;
    });
  }, [model, layout, expanded, compactMetadata, workspaceGit, keepFoldControls]);
  const viewport = useRef<HTMLDivElement>(null);
  const previousLayout = useRef(layout);
  useLayoutEffect(() => {
    if (previousLayout.current === layout) return;
    previousLayout.current = layout;
    if (viewport.current) viewport.current.scrollLeft = 0;
  }, [layout]);
  const bodyId = useId();
  const hasContext = model.split.some(
    (row, index, all) =>
      row.kind === 'context' &&
      all[index + 8]?.kind === 'context' &&
      all.slice(index, index + 9).every((next) => next.kind === 'context'),
  );
  const metrics = useMemo(() => {
    let max = 24;
    let metadata = 0;
    let digits = 4;
    const width = (text: string) => {
      let columns = 0;
      // Conservative monospace width: keep CJK/emoji inside its own half too.
      for (const char of text) columns += char === '\t' ? 4 : char.codePointAt(0)! > 127 ? 2 : 1;
      return columns;
    };
    for (const row of model[layout]) {
      if (row.kind !== 'context' && row.kind !== 'change') {
        if (!(workspaceGit && row.kind === 'meta')) metadata = Math.max(metadata, width(row.text));
        continue;
      }
      for (const line of [row.before, row.after]) {
        if (!line) continue;
        max = Math.max(max, width(line.text));
        digits = Math.max(digits, String(line.number ?? '').length);
      }
    }
    const gutter = digits + 2;
    return {
      gutter,
      columns: Math.max(
        metadata + 2,
        layout === 'split'
          ? (max + gutter + 4) * 2
          : max + (singleUnifiedGutter ? gutter : gutter * 2) + 4,
      ),
    };
  }, [model, layout, singleUnifiedGutter, workspaceGit]);
  const chooseLayout = (next: 'split' | 'unified') => {
    if (next === layout) return;
    setLayout(next);
    onLayoutChange?.(next);
  };
  return (
    <div
      className="file-diff"
      data-layout={layout}
      data-scope={scope}
      data-format={model.format}
      data-inline={inline || undefined}
    >
      {header !== false && (
        <div className="file-diff-toolbar">
          {header ? (
            header.title
          ) : inline && path && openFile ? (
            <Button
              className="file-diff-path file-link"
              title={path}
              readOnly={fileOpenBlocked}
              onClick={() => openFile(path)}
            >
              {clipDiffLine(diffFileName(path))}
            </Button>
          ) : (
            <span className="file-diff-path" title={path ? clipDiffLine(path) : undefined}>
              {path
                ? clipDiffLine(inline ? diffFileName(path) : path)
                : scope === 'workspace'
                  ? localize('fileDiff')
                  : localize('operationDiff')}
            </span>
          )}
          {model.format !== 'plain' && (
            <FileDiffCounts
              added={model.added}
              removed={model.removed}
              preview={!inline && scope !== 'workspace'}
            />
          )}
          {inline ? (
            <CodeBlockCopyButton value={copyText} contentLabel={localize('diff')} />
          ) : showLayoutControl ? (
            <ButtonGroup className="file-diff-layout" aria-label={localize('diffLayout')}>
              <Button
                variant="ghost"
                size="xs"
                aria-pressed={layout === 'split'}
                onClick={() => chooseLayout('split')}
              >
                {localize('split')}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                aria-pressed={layout === 'unified'}
                onClick={() => chooseLayout('unified')}
              >
                {localize('unified')}
              </Button>
            </ButtonGroup>
          ) : null}
          {!inline && hasContext && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="file-diff-collapse"
              disabled={!expanded.size}
              onClick={() => {
                setFolds({ model, layout, expanded: new Set() });
                viewport.current?.focus({ preventScroll: true });
              }}
              aria-label={localize('collapseUnchangedLines')}
              title={localize('collapseUnchangedLines')}
            >
              ↥
            </Button>
          )}
          {header?.action}
        </div>
      )}
      {model.truncated && (
        <p className="file-diff-notice" role="status">
          {localize('previewLimitedTo64KiB400Lines')}
        </p>
      )}
      {model.format === 'plain' ? (
        <p className="file-diff-notice">{localize('rawOutputUnknownDiffFormatNoInferred')}</p>
      ) : (
        !inline &&
        (layout === 'split' || scope !== 'workspace') && (
          <div className="file-diff-sides">
            {layout === 'unified' ? (
              <span>{localize('unifiedDiffOldNewBeforeAfter')}</span>
            ) : scope === 'workspace' ? (
              <>
                <span title={sides?.beforeTitle}>{sides?.before ?? 'HEAD'}</span>
                <span>{sides?.after ?? localize('currentFile')}</span>
              </>
            ) : (
              <>
                <span>
                  {localize('before')} {sides?.before ?? localize('beforeOperation')}
                </span>
                <span>
                  {localize('after')} {sides?.after ?? localize('afterOperation')}
                </span>
              </>
            )}
          </div>
        )
      )}
      {(inline || (workspaceGit && rows.length === 0)) &&
        model.format !== 'plain' &&
        model.added === 0 &&
        model.removed === 0 &&
        !model.truncated && (
          <p className="file-diff-notice">
            {inline ? localize('unchanged') : localize('noTextDifferencesToShow')}
          </p>
        )}
      <ScrollArea
        orientation="both"
        fade="y"
        className="tool-diff-scroll"
        chainScroll
        viewportRef={viewport}
        viewportClassName="tool-diff-viewport"
        viewportProps={{ role: 'region', 'aria-label': localize('fileDiff'), tabIndex: 0 }}
      >
        <div
          id={bodyId}
          className="diff-output"
          style={
            {
              '--file-diff-columns': metrics.columns,
              '--file-diff-gutter': metrics.gutter,
            } as CSSProperties
          }
        >
          {rows.map((row, index) => {
            if (row.kind === 'fold') {
              const open = expanded.has(row.id);
              return (
                <NativeButton
                  key={`fold-${row.id}`}
                  type="button"
                  className="file-diff-fold"
                  aria-expanded={open}
                  aria-controls={bodyId}
                  onClick={() => {
                    const next = new Set(expanded);
                    if (open) next.delete(row.id);
                    else next.add(row.id);
                    setFolds({ model, layout, expanded: next });
                    onFoldsChange?.(next);
                    if (!keepFoldControls) viewport.current?.focus({ preventScroll: true });
                  }}
                >
                  {scope === 'workspace' || keepFoldControls ? (
                    <>
                      <svg
                        aria-hidden="true"
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d={open ? 'm3 10 5-5 5 5' : 'm3 6 5 5 5-5'} />
                      </svg>
                      <span>
                        {localize(open ? 'collapseDiffLines' : 'expandDiffLines', {
                          count: row.count,
                        })}
                      </span>
                    </>
                  ) : (
                    <>
                      <span aria-hidden="true">⌄</span> {row.count}{' '}
                      {localize('unchangedLinesExpandSavedContext')}
                    </>
                  )}
                </NativeButton>
              );
            }
            if (compactMetadata && row.kind === 'meta' && row.text.startsWith('@@ '))
              return <div key={index} className="file-diff-hunk-separator" aria-hidden="true" />;
            if (inline && row.kind === 'omitted')
              return (
                <div key={index} className="file-diff-hunk-separator" title={row.text}>
                  <span className="sr-only">{row.text}</span>
                </div>
              );
            if (row.kind !== 'context' && row.kind !== 'change')
              return (
                <div key={index} className={`file-diff-row file-diff-${row.kind}`}>
                  {compactMetadata && row.text === '\\ No newline at end of file'
                    ? localize('noNewlineAtEndOfFile')
                    : workspaceGit && row.text.startsWith('old mode ')
                      ? localize('originalFileMode', { 0: String(row.text.slice(9)) })
                      : workspaceGit && row.text.startsWith('new mode ')
                        ? localize('currentFileMode', { 0: String(row.text.slice(9)) })
                        : row.text}
                </div>
              );
            if (layout === 'unified')
              return (
                <div key={index} className="file-diff-row file-diff-unified-row">
                  {!singleUnifiedGutter && (
                    <span className="file-diff-old-number">{row.before?.number ?? ''}</span>
                  )}
                  <DiffCell
                    line={row.after ?? row.before}
                    side={row.after ? 'after' : 'before'}
                    showNumber={singleUnifiedGutter || !!row.after}
                    showSign={!inline}
                    change={row.kind === 'change'}
                  />
                </div>
              );
            return (
              <div key={index} className="file-diff-row file-diff-split-row">
                <DiffCell line={row.before} side="before" change={row.kind === 'change'} />
                <DiffCell line={row.after} side="after" change={row.kind === 'change'} />
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </div>
  );
}
