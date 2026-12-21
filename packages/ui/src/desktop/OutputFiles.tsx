import { ArrowRight01Icon, MoreHorizontalIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { NativeButton } from './components/ui/button';
import { ButtonGroup } from './components/ui/button-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Spinner } from './components/ui/spinner';
import { FileTypeIcon } from './FileTypeIcon';
import { displayText, useTranslation } from './i18n';
import { outputFileFormat } from './output-file-format';
import type { SessionOutputFileTarget } from './SessionTabs';
import { Button } from './ui';

export interface OutputFileSummary extends SessionOutputFileTarget {
  readonly ownerRunId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: string;
  readonly publishedAt: string;
  readonly contentHash?: string;
  /** Presentation only; immutable file targets retain their original source scope. */
  readonly sourceLabel?: string;
}
export interface OutputFilesProps {
  items: readonly OutputFileSummary[];
  onOpen: (file: OutputFileSummary) => void;
  onOpenInApp?: (file: OutputFileSummary) => Promise<void>;
  onSave: (file: OutputFileSummary) => void;
  onReveal?: (file: OutputFileSummary) => Promise<void>;
}
function fileIdentity(file: OutputFileSummary) {
  return JSON.stringify([
    file.storeId,
    file.sessionId,
    file.fileId,
    file.locator.kind,
    file.locator.kind === 'legacy-operation' ? file.locator.executionId : file.locator.key,
  ]);
}
function duplicateNames(items: readonly { name: string }[]) {
  const counts = new Map<string, number>();
  for (const file of items) counts.set(file.name, (counts.get(file.name) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
}
function collectionTime(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return displayText('content', 'collectionTimeUnknown');
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return displayText('content', 'collected', {
    0: String(date.getFullYear()),
    1: String(pad(date.getMonth() + 1)),
    2: String(pad(date.getDate())),
    3: String(pad(date.getHours())),
    4: String(pad(date.getMinutes())),
    5: String(pad(date.getSeconds())),
    6: String(pad(date.getMilliseconds(), 3)),
  });
}
export function FileNameParts({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return <span>{name}</span>;
  return (
    <>
      <span>{name.slice(0, dot)}</span>
      <span className="output-file-extension">{name.slice(dot)}</span>
    </>
  );
}
function OutputFileMenu({
  file,
  onSave,
  onReveal,
  withOpenButton = false,
}: Partial<Pick<OutputFilesProps, 'onSave' | 'onReveal'>> & {
  file: OutputFileSummary;
  withOpenButton?: boolean;
}) {
  const localize = useTranslation('content');

  const [revealing, setRevealing] = useState(false);
  const label = localize('moreActionsFor', { 0: String(file.name) });
  async function reveal() {
    if (!onReveal || revealing) return;
    setRevealing(true);
    try {
      await onReveal(file);
    } finally {
      setRevealing(false);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={withOpenButton ? 'outline' : 'ghost'}
          size={withOpenButton ? 'icon' : 'icon-xs'}
          aria-label={label}
          aria-busy={revealing || undefined}
        >
          {revealing ? (
            <Spinner aria-hidden="true" />
          ) : (
            <HugeiconsIcon icon={MoreHorizontalIcon} aria-hidden="true" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={label}>
        <DropdownMenuGroup>
          {onSave && (
            <DropdownMenuItem onSelect={() => onSave(file)}>{localize('saveAs')}</DropdownMenuItem>
          )}
          {onReveal && (
            <DropdownMenuItem disabled={revealing} onSelect={() => void reveal()}>
              {localize('showInFileManager')}
            </DropdownMenuItem>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function FileRow({
  file,
  distinguish,
  onOpen,
  onOpenInApp,
  onSave,
  onReveal,
}: Omit<OutputFilesProps, 'items'> & { file: OutputFileSummary; distinguish: boolean }) {
  const localize = useTranslation('content');

  const id = useId();
  const titleId = `${id}-name`;
  const sourceId = `${id}-source`;
  const detailId = `${id}-detail`;
  const opening = useRef(false);
  const [busy, setBusy] = useState(false);
  const format = outputFileFormat(file.name, file.mediaType);
  const description =
    [file.sourceLabel ? sourceId : '', distinguish ? detailId : ''].filter(Boolean).join(' ') ||
    undefined;
  async function open() {
    if (!onOpenInApp) {
      onOpen(file);
      return;
    }
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    try {
      await onOpenInApp(file);
    } finally {
      opening.current = false;
      setBusy(false);
    }
  }
  return (
    <li className="output-file-card" aria-labelledby={titleId} aria-describedby={description}>
      <Button
        className="output-file-preview"
        variant="plain"
        onClick={() => onOpen(file)}
        aria-label={localize('outputFilesPreview', { 0: String(file.name) })}
        aria-describedby={description}
      >
        <FileTypeIcon format={format} className="output-file-icon size-6" />
        <span className="output-file-description">
          <span id={titleId} className="output-file-name" title={file.name}>
            <FileNameParts name={file.name} />
          </span>
          <small className="output-file-type">{format.label}</small>
          {file.sourceLabel && <small id={sourceId}>{file.sourceLabel}</small>}
          {distinguish && (
            <small id={detailId} className="output-file-distinction">
              {collectionTime(file.publishedAt)} ·{' '}
              <span className="whitespace-nowrap">
                {file.size} {localize('bytes')}
              </span>
            </small>
          )}
        </span>
      </Button>
      <ButtonGroup className="output-file-actions" aria-label={file.name}>
        <Button
          className="output-file-open"
          variant="outline"
          onClick={open}
          aria-label={localize('open', { 0: String(file.name) })}
          aria-describedby={description}
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
        >
          {localize('outputFilesOpen')}
        </Button>
        <OutputFileMenu file={file} onSave={onSave} onReveal={onReveal} withOpenButton />
      </ButtonGroup>
    </li>
  );
}
export const ConversationOutputLayoutContext = createContext<
  ((source?: 'stream') => void) | undefined
>(undefined);

export function OutputFiles({ items, ...actions }: OutputFilesProps) {
  const localize = useTranslation('content');

  const synchronizeScroll = useContext(ConversationOutputLayoutContext);
  const previousCount = useRef(0);
  const count = items.length;
  useLayoutEffect(() => {
    if (previousCount.current === count) return;
    previousCount.current = count;
    synchronizeScroll?.();
  }, [count, synchronizeScroll]);
  if (!items.length) return null;
  const repeated = duplicateNames(items);
  return (
    <section className="turn-output-files" aria-label={localize('outputsForThisTurn')}>
      <ul>
        {items.map((file) => (
          <FileRow
            {...actions}
            key={fileIdentity(file)}
            file={file}
            distinguish={repeated.has(file.name)}
          />
        ))}
      </ul>
    </section>
  );
}

export function OutputReferences({
  items,
  onOpen,
  onReveal,
  onMore,
  moreDisabled,
}: Pick<OutputFilesProps, 'items' | 'onOpen' | 'onReveal'> & {
  onMore?: () => void;
  moreDisabled?: boolean;
}) {
  const localize = useTranslation('content');

  const listEnd = useRef<HTMLDivElement>(null);
  const requested = useRef<typeof onMore>(undefined);
  useEffect(() => {
    const end = listEnd.current;
    const Observer = end?.ownerDocument.defaultView?.IntersectionObserver;
    if (!end || !Observer || !onMore || moreDisabled || requested.current === onMore) return;

    // The scrollable panel clips the list end until the reader reaches it.
    const observer = new Observer((entries) => {
      if (!entries.some((entry) => entry.isIntersecting) || requested.current === onMore) return;
      requested.current = onMore;
      observer.disconnect();
      onMore();
    });
    observer.observe(end);
    return () => {
      observer.disconnect();
      observer.takeRecords();
    };
  }, [onMore, moreDisabled]);
  if (!items.length && !onMore) return null;
  const repeated = duplicateNames(items);
  return (
    <section
      className="output-references background-execution-group"
      aria-label={localize('output')}
      aria-busy={(onMore && moreDisabled) || undefined}
    >
      <h3>{localize('output')}</h3>
      <ul>
        {items.map((file) => (
          <li key={fileIdentity(file)}>
            <NativeButton
              type="button"
              className="output-reference-link"
              title={[file.name, file.sourceLabel].filter(Boolean).join(' · ')}
              aria-label={localize('outputFilesOpenWithDetails', {
                0: file.name,
                1: file.sourceLabel ? ' · ' + file.sourceLabel : '',
                2: repeated.has(file.name)
                  ? localize('fileMetadataBytes', {
                      0: collectionTime(file.publishedAt),
                      1: file.size,
                    })
                  : '',
              })}
              onClick={() => onOpen(file)}
            >
              <FileTypeIcon format={outputFileFormat(file.name, file.mediaType)} />
              <span className="output-reference-name">
                <FileNameParts name={file.name} />
                {file.sourceLabel && (
                  <span className="output-reference-source"> · {file.sourceLabel}</span>
                )}
              </span>
              {!onReveal && <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />}
            </NativeButton>
            {onReveal && <OutputFileMenu file={file} onReveal={onReveal} />}
          </li>
        ))}
      </ul>
      {onMore && <div ref={listEnd} aria-hidden="true" />}
    </section>
  );
}
