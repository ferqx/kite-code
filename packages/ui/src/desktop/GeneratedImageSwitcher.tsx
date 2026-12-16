import { AlertCircleIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { NativeButton } from './components/ui/button';
import { Spinner } from './components/ui/spinner';
import { ImageGallery, type ImageGalleryItem } from './ImageGallery';
import { displayText, useTranslation } from './i18n';
import { imageGenerationIssue } from './image-generation-issue';
import type { Message } from './types';

type Preview = { url: string; failed: boolean };
type Register = (messageId: string, preview: Preview) => () => void;
const PreviewContext = createContext<Register | undefined>(undefined);

type Gallery = {
  messageIds: string[];
  images: ImageGalleryItem[];
  selectedId: string;
};
export const GeneratedImageGalleryContext = createContext<
  | {
      register: (messageId: string, item: ImageGalleryItem) => () => void;
      open: (messageId: string) => void;
      revoke: (messageId: string) => void;
    }
  | undefined
>(undefined);

function revealThumbnail(button: HTMLButtonElement) {
  const rail = button.parentElement!;
  if (button.offsetTop < rail.scrollTop) rail.scrollTop = button.offsetTop;
  else if (button.offsetTop + button.offsetHeight > rail.scrollTop + rail.clientHeight)
    rail.scrollTop = button.offsetTop + button.offsetHeight - rail.clientHeight;
}

/** Borrow only the mounted thumbnail URL. The message reader owns its lifetime and all original reads. */
export function useGeneratedImageThumbnail(messageId: string, url: string, failed: boolean) {
  const register = useContext(PreviewContext);
  useLayoutEffect(() => {
    if (!register || (!url && !failed)) return;
    return register(messageId, { url, failed });
  }, [messageId, register, url, failed]);
}

function keyOf(row: Message) {
  return row.presentationKey ?? row.id;
}

function thumbnailState(row: Message, preview: Preview | undefined) {
  if (preview?.url) return { label: displayText('activity', 'generated'), url: preview.url };
  if (preview?.failed || (row.toolImageCount === 0 && row.imageGenerationObservedAt === undefined))
    return { label: displayText('activity', 'previewFailed'), issue: true };
  const issue = imageGenerationIssue(row);
  if (issue || (row.settled && row.status !== 'completed'))
    return { label: issue?.title ?? displayText('activity', 'noImageGenerated'), issue: true };
  if (row.toolStopping) return { label: displayText('activity', 'stopping'), waiting: true };
  if (row.executionUnconfirmed)
    return { label: displayText('activity', 'waitingForConfirmation'), waiting: true };
  if (row.status === 'queued')
    return { label: displayText('activity', 'waitingToGenerate'), waiting: true };
  return { label: displayText('activity', 'generating') };
}

export function GeneratedImageSwitcher({
  messages,
  render,
}: {
  messages: readonly Message[];
  render: (message: Message) => ReactNode;
}) {
  const uiText = useTranslation('activity');

  const [selection, setSelection] = useState<string>();
  const [previews, setPreviews] = useState<ReadonlyMap<string, Preview>>(() => new Map());
  const [gallery, setGallery] = useState<Gallery>();
  const originals = useRef(new Map<string, ImageGalleryItem>());
  const rail = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const multiple = messages.length > 1;
  const current = messages.find((message) => keyOf(message) === selection) ?? messages[0]!;
  const register = useCallback<Register>((messageId, preview) => {
    setPreviews((before) => new Map(before).set(messageId, preview));
    return () =>
      setPreviews((before) => {
        if (before.get(messageId) !== preview) return before;
        const next = new Map(before);
        next.delete(messageId);
        return next;
      });
  }, []);

  const revoke = useCallback((id: string) => {
    setGallery((before) => (before?.messageIds.includes(id) ? undefined : before));
  }, []);
  const registerOriginal = useCallback(
    (id: string, item: ImageGalleryItem) => {
      originals.current.set(id, item);
      return () => {
        if (originals.current.get(id) !== item) return;
        originals.current.delete(id);
        revoke(id);
      };
    },
    [revoke],
  );
  const group = useMemo(
    () => ({
      register: registerOriginal,
      revoke,
      open: (id: string) => {
        // A native viewer session has an immutable member list. New results join on the next open.
        const ready = messages.filter((row) => originals.current.has(row.id));
        const index = ready.findIndex((row) => row.id === id);
        if (index < 0) return;
        // The isolated viewer admits up to 64 items per presentation.
        const limit = 64;
        const start = Math.max(0, Math.min(index - limit / 2, ready.length - limit));
        const messageIds = ready.slice(start, start + limit).map((row) => row.id);
        setGallery({
          messageIds,
          images: messageIds.map((key, i) => ({ ...originals.current.get(key)!, id: String(i) })),
          selectedId: String(index - start),
        });
      },
    }),
    [messages, registerOriginal, revoke],
  );

  useLayoutEffect(() => {
    if (gallery || !restoreFocus.current) return;
    restoreFocus.current = false;
    const thumbnail = rail.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (thumbnail) revealThumbnail(thumbnail);
    const trigger = stage.current?.querySelector<HTMLButtonElement>(
      '.generated-image-slide:not([inert]) .image-gallery-trigger:enabled',
    );
    if (trigger && !trigger.ownerDocument.hidden && !trigger.closest('[hidden], [inert]'))
      trigger.focus({ preventScroll: true });
  }, [gallery]);

  function selectOriginal(id: string | null) {
    if (!gallery) return;
    if (id === null) {
      restoreFocus.current = true;
      setGallery(undefined);
      return;
    }
    const index = messages.findIndex((row) => row.id === gallery.messageIds[Number(id)]);
    if (index < 0) return;
    setGallery({ ...gallery, selectedId: id });
    setSelection(keyOf(messages[index]!));
    const button = rail.current?.children[index] as HTMLButtonElement | undefined;
    if (button) revealThumbnail(button);
  }

  return (
    <div className="agent-turn-body generated-images" data-multiple={multiple || undefined}>
      <div className="generated-image-stage" ref={stage}>
        <GeneratedImageGalleryContext.Provider value={group}>
          <PreviewContext.Provider value={multiple ? register : undefined}>
            {messages.map((message) => (
              <div
                key={keyOf(message)}
                className="generated-image-slide"
                aria-hidden={message !== current || undefined}
                inert={message !== current}
              >
                {render(message)}
              </div>
            ))}
          </PreviewContext.Provider>
        </GeneratedImageGalleryContext.Provider>
      </div>
      {multiple && (
        <fieldset aria-label={uiText('generatedImageThumbnails')} className="generated-image-rail">
          <div ref={rail} className="generated-image-thumbnails">
            {messages.map((message, index) => {
              const { label, url, issue, waiting } = thumbnailState(
                message,
                previews.get(message.id),
              );
              return (
                <NativeButton
                  type="button"
                  key={keyOf(message)}
                  aria-pressed={message === current}
                  aria-label={uiText('image', [index + 1, label])}
                  title={label}
                  tabIndex={message === current ? 0 : -1}
                  onClick={(event) => {
                    setSelection(keyOf(message));
                    revealThumbnail(event.currentTarget);
                  }}
                  onKeyDown={(event) => {
                    const next = new Map([
                      ['ArrowDown', index + 1],
                      ['ArrowUp', index - 1],
                      ['Home', 0],
                      ['End', messages.length - 1],
                    ]).get(event.key);
                    if (next === undefined) return;
                    event.preventDefault();
                    if (!messages[next]) return;
                    setSelection(keyOf(messages[next]));
                    const button = event.currentTarget.parentElement!.children[
                      next
                    ] as HTMLButtonElement;
                    button.focus({ preventScroll: true });
                    revealThumbnail(button);
                  }}
                >
                  {url ? (
                    <img src={url} alt="" draggable={false} />
                  ) : issue ? (
                    <HugeiconsIcon icon={AlertCircleIcon} size={18} aria-hidden="true" />
                  ) : waiting ? (
                    <span>{index + 1}</span>
                  ) : (
                    <Spinner aria-hidden="true" size={16} />
                  )}
                </NativeButton>
              );
            })}
          </div>
        </fieldset>
      )}
      {gallery && (
        <ImageGallery
          images={gallery.images}
          selectedId={gallery.selectedId}
          onSelectedIdChange={selectOriginal}
        />
      )}
    </div>
  );
}
