import type { Message } from '@kite-ai/client';
import {
  Attachment,
  AttachmentFileCard,
  AttachmentMedia,
  AttachmentTitle,
  Button,
  ConversationActivityContext,
  GeneratedImageGalleryContext,
  ImageGallery,
  type ImageGalleryItem,
  MessageAttachments,
  NativeButton,
  Spinner,
  useConversationReadActive,
  useConversationResourceRetention,
  useGeneratedImageThumbnail,
} from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { NativeBridge } from './native-bridge';
import { GeneratedImagePreviewSettled } from './native-generated-image';
import { nativeImageDisplaySourceByteLimit } from './native-image-display-bridge';
import {
  type NativeImageOriginalScope,
  type NativeImagePreviews,
  submissionThumbnailKey,
} from './native-image-previews';
import type { NativeLocalAttachmentTarget, NativeUploadTarget } from './native-output-files';

type Props = {
  submissionId?: string;
  references?: ReactNode;
  bridge: NativeBridge;
  generation: number;
  viewSelection: number;
  historyEpoch: number;
  message: Message;
  readAvailable: boolean;
  openFile?: (file: NativeUploadTarget | NativeLocalAttachmentTarget) => void;
  localFileReferences?: boolean;
  previews: NativeImagePreviews;
  images?: readonly ImageDescriptor[];
  childHandle?: string;
  originalScope?: () => NativeImageOriginalScope | undefined;
  onOriginalScopeRejected?: (scope: NativeImageOriginalScope | undefined) => void;
};
type ImageDescriptor = {
  name: string;
  reference: { id?: string; hash?: string; mediaType: string; size: string };
};
// These exact bridge codes prove that the admitted identity/authority was retired.
// Busy, transport and generic read failures remain retryable, not inferred revocations.
const rejectedImageScopes = new Set([
  'input_image_view_changed',
  'tool_images_invalid',
  'native_generation_changed',
  'native_selection_changed',
  'store_identity_mismatch',
  'artifact_scope_denied',
  'permission_denied',
  'artifact_reference_not_found',
  'artifact_reference_mismatch',
  'artifact_metadata_mismatch',
  'background_observation_changed',
  'background_identity_mismatch',
  'background_child_binding_changed',
  'background_child_history_mismatch',
]);
async function readImage(
  props: Props,
  index: number,
  image: ImageDescriptor,
  signal: AbortSignal,
  admitted: () => boolean = () => true,
) {
  let rejected = false;
  const check = () => {
    signal.throwIfAborted();
    if (rejected || !admitted() || (originalScope && props.originalScope?.() !== originalScope))
      throw Error('input_image_read_inactive');
  };
  const originalScope = props.originalScope?.();
  const rejectScope = (error: unknown) => {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (typeof code === 'string' && rejectedImageScopes.has(code)) {
      rejected = true;
      props.previews.retireOriginalScope(originalScope);
      props.onOriginalScopeRejected?.(originalScope);
    }
  };
  const readId = crypto.randomUUID(),
    { bridge, generation } = props;
  const close = () =>
    bridge
      .request(
        props.childHandle
          ? {
              method: 'background.child.image.close',
              surface: 'environment',
              generation,
              readId,
            }
          : { method: 'input.image.close', generation, readId },
      )
      .catch(rejectScope);
  signal.addEventListener('abort', close, { once: true });
  try {
    check();
    const opened = await bridge.request(
      props.childHandle
        ? {
            method: 'background.child.image.open',
            surface: 'environment',
            handle: props.childHandle,
            generation,
            readId,
            index,
          }
        : {
            method: 'input.image.open',
            generation,
            readId,
            messageId: props.message.id,
            index,
            viewSelection: props.viewSelection,
            historyEpoch: props.historyEpoch,
          },
    );
    check();
    if (
      !opened ||
      typeof opened !== 'object' ||
      !('kind' in opened) ||
      opened.kind !== 'input.image.open' ||
      !('hash' in opened) ||
      !('size' in opened) ||
      opened.readId !== readId ||
      !/^[a-f0-9]{64}$/.test(opened.hash) ||
      (image.reference.hash !== undefined && opened.hash !== image.reference.hash) ||
      opened.mediaType !== image.reference.mediaType ||
      opened.size !== Number(image.reference.size) ||
      !Number.isSafeInteger(opened.size) ||
      opened.size < 1 ||
      opened.size > nativeImageDisplaySourceByteLimit
    )
      throw Error('input_image_metadata_invalid');
    const identity = {
      key: JSON.stringify([props.message.id, index, image.reference]),
      hash: opened.hash,
      mediaType: opened.mediaType,
      size: opened.size,
    };
    const cached = props.previews.getOriginal(originalScope, identity);
    if (cached) {
      check();
      return { blob: cached, hash: opened.hash };
    }
    const bytes = new Uint8Array(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      check();
      const chunk = await bridge.request(
        props.childHandle
          ? {
              method: 'background.child.image.read',
              surface: 'environment',
              generation,
              readId,
              offset,
            }
          : {
              method: 'input.image.read',
              generation,
              readId,
              offset,
            },
      );
      check();
      if (
        !chunk ||
        typeof chunk !== 'object' ||
        !('kind' in chunk) ||
        chunk.kind !== 'input.image.chunk' ||
        !('data' in chunk) ||
        chunk.readId !== readId ||
        chunk.offset !== offset ||
        !chunk.data ||
        chunk.data.length > 87384
      )
        throw Error('input_image_chunk_invalid');
      const data = Uint8Array.from(atob(chunk.data), (char) => char.charCodeAt(0));
      if (
        chunk.nextOffset !== offset + data.length ||
        !data.length ||
        chunk.nextOffset > bytes.length ||
        chunk.done !== (chunk.nextOffset === bytes.length)
      )
        throw Error('input_image_chunk_invalid');
      bytes.set(data, offset);
      offset = chunk.nextOffset;
    }
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
    check();
    if (hash !== opened.hash) throw Error('input_image_hash_mismatch');
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: image.reference.mediaType });
    check();
    props.previews.rememberOriginal(originalScope, identity, blob);
    return { blob, hash };
  } catch (error) {
    rejectScope(error);
    throw error;
  } finally {
    signal.removeEventListener('abort', close);
    await close();
    check();
  }
}

// Thumbnails and the selected original share Main's existing per-window lease queue.
// Close acknowledgement finishes before the next original or thumbnail may open.
const previewReads = new WeakMap<NativeBridge, Promise<void>>();
function queueRead<T>(bridge: NativeBridge, run: () => Promise<T>) {
  const pending = (previewReads.get(bridge) ?? Promise.resolve()).then(run);
  const tail = pending.then(
    () => {},
    () => {},
  );
  previewReads.set(bridge, tail);
  void tail.then(() => {
    if (previewReads.get(bridge) === tail) previewReads.delete(bridge);
  });
  return pending;
}
function queueImage(
  props: Props,
  index: number,
  image: ImageDescriptor,
  signal: AbortSignal,
  admitted: () => boolean,
) {
  return queueRead(props.bridge, async () => {
    signal.throwIfAborted();
    const { blob, hash } = await readImage(props, index, image, signal, admitted);
    signal.throwIfAborted();
    if (!admitted()) throw Error('input_image_read_inactive');
    return props.previews.prepare(blob, hash, signal);
  });
}

// This is a non-interactive continuation of the local draft preview. The saved
// image reader must still verify the exact original before enabling the gallery.
function SubmittedThumbnail({
  previews,
  thumbnailKey,
  children,
}: {
  previews?: NativeImagePreviews;
  thumbnailKey?: string;
  children: ReactNode;
}) {
  const [thumbnail, setThumbnail] =
    useState<ReturnType<NativeImagePreviews['getDisplayPreview']>>();
  const t = useTranslation('activity');
  useLayoutEffect(() => {
    const entry = thumbnailKey ? previews?.getDisplayPreview(thumbnailKey, 0) : undefined;
    setThumbnail(entry);
    return entry?.release;
  }, [previews, thumbnailKey]);
  if (!thumbnail) return children;
  return (
    <>
      <img src={thumbnail.url} alt="" />
      {thumbnail.firstFrame && <span className="image-preview-frame-label">{t('firstFrame')}</span>}
    </>
  );
}

function NativeUserImage({
  image,
  index,
  onPreview,
  scopeKey,
  ...props
}: Props & { image: ImageDescriptor; index: number; onPreview: () => void; scopeKey: string }) {
  const uiText = useTranslation('activity');

  const readActive = useConversationReadActive();
  const previewSettled = useContext(GeneratedImagePreviewSettled);
  const retention = useConversationResourceRetention();
  const readAvailable = props.readAvailable && readActive;
  const [firstFrame, setFirstFrame] = useState(false);
  const [url, setUrl] = useState(''),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [nearby, setNearby] = useState<boolean>(),
    [visible, setVisible] = useState(typeof document === 'undefined' || !document.hidden);
  const card = useRef<HTMLDivElement>(null);
  const thumbnailKey =
    props.submissionId && image.reference.hash
      ? submissionThumbnailKey(
          props.message.sessionId,
          props.submissionId,
          image.reference.hash,
          image.reference.mediaType,
          Number(image.reference.size),
        )
      : undefined;
  useLayoutEffect(() => {
    if (thumbnailKey && (url || error)) props.previews.forgetDisplayPreviews(thumbnailKey);
  }, [thumbnailKey, url, error, props.previews]);
  useGeneratedImageThumbnail(props.message.id, url, !!error);
  useLayoutEffect(() => {
    if (error) previewSettled?.(false);
  }, [error, previewSettled]);
  const current = useRef({ props, image, index, readAvailable, scopeKey });
  useLayoutEffect(() => {
    current.current = { props, image, index, readAvailable, scopeKey };
  });
  const read = useRef<AbortController | undefined>(undefined),
    releasePreview = useRef<(() => void) | undefined>(undefined),
    unregister = useRef<(() => void) | undefined>(undefined);
  const stopRead = useCallback(() => {
    read.current?.abort();
    read.current = undefined;
    setLoading(false);
  }, []);
  const clear = useCallback(() => {
    stopRead();
    unregister.current?.();
    unregister.current = undefined;
    releasePreview.current?.();
    releasePreview.current = undefined;
    setUrl('');
  }, [stopRead]);
  const showPreview = useCallback(
    (preview: NonNullable<ReturnType<NativeImagePreviews['getDisplayPreview']>>) => {
      releasePreview.current = preview.release;
      unregister.current = retention?.retain({
        bytes: preview.cost,
        release: clear,
      });
      setError('');
      setFirstFrame(preview.firstFrame);
      setUrl(preview.url);
    },
    [retention, clear],
  );
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    const Observer = element.ownerDocument.defaultView?.IntersectionObserver;
    if (!Observer) {
      setNearby(true);
      return;
    }
    const observer = new Observer(
      (entries) => {
        // Hidden windows may report zero-sized intersections even though no
        // scroll or virtual-list movement occurred. Keep the last visible
        // proximity observation; the next visible observer update owns it.
        if (element.ownerDocument.hidden) return;
        const openingTool = element.closest(
          '.tool-image-activity > .tool-activity-content[data-state="open"]',
        );
        setNearby(
          entries.some(({ isIntersecting, boundingClientRect: card, rootBounds: viewport }) => {
            if (isIntersecting) return true;
            // A card can be inside the viewport while the opening disclosure clips it to zero.
            return (
              !!openingTool &&
              !!viewport &&
              card.width > 0 &&
              card.height > 0 &&
              card.left < viewport.right &&
              card.right > viewport.left &&
              card.top < viewport.bottom &&
              card.bottom > viewport.top
            );
          }),
        );
      },
      { root: element.closest('.conversation-viewport'), rootMargin: '160px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const document = card.current!.ownerDocument;
    const hide = () => {
      setVisible(!document.hidden);
      // Hide cancels new bytes, not already verified bounded thumbnails.
      // Full original image leases retire separately in NativeUserImages.
      if (document.hidden) stopRead();
    };
    setVisible(!document.hidden);
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      stopRead();
      if (!retention?.isPaused()) clear();
    };
  }, [clear, stopRead, retention]);
  const open = useCallback(
    async (scope = current.current.scopeKey) => {
      const owner = card.current?.ownerDocument;
      if (
        read.current ||
        releasePreview.current ||
        !current.current.readAvailable ||
        scope !== current.current.scopeKey ||
        !owner ||
        owner.hidden
      )
        return;
      const abort = new AbortController();
      read.current = abort;
      setLoading(true);
      try {
        const { props, image, index } = current.current;
        const preview = await queueImage(
          props,
          index,
          image,
          abort.signal,
          () =>
            current.current.readAvailable && current.current.scopeKey === scope && !owner.hidden,
        );
        if (
          read.current !== abort ||
          abort.signal.aborted ||
          !current.current.readAvailable ||
          current.current.scopeKey !== scope ||
          owner.hidden
        )
          return;
        showPreview(
          props.previews.rememberDisplayPreview(scope, index, preview, owner, thumbnailKey),
        );
      } catch {
        if (!abort.signal.aborted) setError(uiText('imagePreviewFailedTryAgain'));
      } finally {
        if (read.current === abort) {
          read.current = undefined;
          setLoading(false);
        }
      }
    },
    [uiText, showPreview, thumbnailKey],
  );
  useLayoutEffect(() => {
    // Clipping during the tool disclosure's exit animation is not a scroll-away.
    // Keep already verified pixels until Radix unmounts the closing body; pending
    // reads still stop below. Window hiding pauses reads without releasing
    // verified pixels; ordinary visible scroll-away still releases them.
    const closing = card.current?.closest('.tool-activity-content[data-state="closed"]');
    if (!visible || card.current?.ownerDocument.hidden) stopRead();
    else if (nearby === false && !closing) clear();
    else if (
      !closing &&
      readAvailable &&
      !releasePreview.current &&
      !card.current?.ownerDocument.hidden
    ) {
      const cached = props.previews.getDisplayPreview(scopeKey, index);
      // Reattaching the same keyed attachment restores its retry action.
      // Only a new image or an explicit retry should start another failed read.
      if (cached) showPreview(cached);
      else if (nearby && !error) void open(scopeKey);
    }
    // Scope changes and Activity deactivation stop pending bytes, retaining verified media.
    return stopRead;
  }, [
    nearby,
    error,
    visible,
    readAvailable,
    scopeKey,
    index,
    props.previews,
    clear,
    open,
    showPreview,
    stopRead,
  ]);
  return (
    <Attachment
      title={image.name}
      ref={card}
      orientation="vertical"
      className="composer-attachment native-user-image"
    >
      <AttachmentMedia
        variant="image"
        className="composer-attachment-preview"
        aria-busy={loading || undefined}
      >
        {url ? (
          <NativeButton
            type="button"
            className="image-gallery-trigger"
            disabled={!readAvailable}
            aria-label={uiText('userImagesPreviewImage', [
              image.name,
              firstFrame ? uiText('firstAnimationFrame') : '',
            ])}
            onClick={onPreview}
          >
            <img
              src={url}
              alt={image.name}
              decoding="async"
              onLoad={previewSettled && (() => previewSettled(true))}
              onError={
                previewSettled &&
                (() => {
                  props.previews.forgetDisplayPreviews(scopeKey);
                  clear();
                  setError(uiText('imagePreviewFailedTryAgain'));
                })
              }
            />
            {firstFrame && (
              <span className="image-preview-frame-label">{uiText('firstFrame')}</span>
            )}
          </NativeButton>
        ) : error ? (
          <Button
            variant="ghost"
            disabled={!readAvailable || loading}
            onClick={() => void open()}
            aria-label={uiText('retryLoadingImage', [image.name])}
            title={error}
          >
            {uiText('previewFailedRetry')}
          </Button>
        ) : (
          <SubmittedThumbnail
            previews={props.previews}
            thumbnailKey={nearby !== false ? thumbnailKey : undefined}
          >
            {loading ? <Spinner aria-label={uiText('loadImage')} /> : null}
          </SubmittedThumbnail>
        )}
      </AttachmentMedia>
      <AttachmentTitle className="composer-attachment-name" title={image.name}>
        {image.name}
      </AttachmentTitle>
    </Attachment>
  );
}
export function NativeUserImages(props: Props) {
  const uiText = useTranslation('activity');

  const images = props.images ?? props.message.images;
  // Keep original descriptor indices for IPC reads, including after hidden PDF crops.
  const visibleImages = images
    ?.map((image, index) => ({ image, index }))
    .filter(
      ({ image }) => !props.references || !image.reference.id?.startsWith('input-image-local-pdf-'),
    );
  const referenceFileIds = (props.message as Message & { referenceFileIds?: readonly string[] })
    .referenceFileIds;
  const visibleFiles = props.message.files
    ?.map((file, index) => ({ file, index }))
    .filter(
      ({ file }) =>
        !props.references || !file.reference || !referenceFileIds?.includes(file.reference.id),
    );
  const group = useContext(GeneratedImageGalleryContext);
  const generatedGroup = visibleImages?.length === 1 ? group : undefined;
  const registerOriginal = generatedGroup?.register;
  const revokeOriginal = generatedGroup?.revoke;
  const { readActive, retainGallery } = useContext(ConversationActivityContext);
  const readAvailable = props.readAvailable && readActive;
  const galleryAvailable = props.readAvailable && (readActive || !!retainGallery);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Displayed thumbnails may survive a read recalibration. Full originals may not.
  const scopeKey = JSON.stringify([
    props.generation,
    props.viewSelection,
    props.historyEpoch,
    props.childHandle,
    props.message.sessionId,
    props.message.id,
    images,
    !!props.references,
  ]);
  const original = useRef<{ key: string; scope: NativeImageOriginalScope } | undefined>(undefined);
  const originalScope = useCallback(
    () => (original.current?.key === scopeKey ? original.current.scope : undefined),
    [scopeKey],
  );
  const onOriginalScopeRejected = useCallback(
    (scope: NativeImageOriginalScope | undefined) => {
      if (!scope || original.current?.scope !== scope) return;
      props.previews.forgetDisplayPreviews(scopeKey);
      // Keep the retired identity for a later fresh-open refusal in this same
      // observation; it stays ineligible for both cache lookup and refill.
      setSelectedId(null);
      revokeOriginal?.(props.message.id);
    },
    [props.previews, props.message.id, scopeKey, revokeOriginal],
  );
  useLayoutEffect(() => {
    const owner = document;
    const retire = () => {
      const previous = original.current;
      original.current = undefined;
      props.previews.retireOriginalScope(previous?.scope);
    };
    const activate = () => {
      retire();
      if (readAvailable && !owner.hidden)
        original.current = { key: scopeKey, scope: props.previews.createOriginalScope(scopeKey) };
    };
    const visibility = () => {
      if (owner.hidden) retire();
      else activate();
    };
    activate();
    owner.addEventListener('visibilitychange', visibility);
    return () => {
      owner.removeEventListener('visibilitychange', visibility);
      retire();
    };
  }, [props.previews, scopeKey, readAvailable]);
  const current = useRef({ scopeKey, readAvailable });
  useLayoutEffect(() => {
    current.current = { scopeKey, readAvailable };
  });
  // scopeKey contains every read identity and the exact image references.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Repainting a message must not restart the active original.
  const galleryImages = useMemo<readonly ImageGalleryItem[]>(
    () =>
      visibleImages?.map(({ image, index }) => ({
        id: String(index),
        name: image.name,
        source: {
          load: (signal: AbortSignal) => {
            const admitted = () =>
              current.current.readAvailable &&
              current.current.scopeKey === scopeKey &&
              !document.hidden;
            return queueRead(props.bridge, async () => {
              signal.throwIfAborted();
              if (!admitted()) throw Error('input_image_read_inactive');
              const { blob } = await readImage(
                { ...props, originalScope, onOriginalScopeRejected },
                index,
                image,
                signal,
                admitted,
              );
              signal.throwIfAborted();
              if (!admitted()) throw Error('input_image_read_inactive');
              return blob;
            });
          },
        },
      })) ?? [],
    [props.bridge, props.previews, scopeKey, originalScope, onOriginalScopeRejected],
  );
  useLayoutEffect(() => {
    if (!registerOriginal || !galleryAvailable) return;
    return registerOriginal(props.message.id, galleryImages[0]!);
  }, [registerOriginal, props.message.id, galleryImages, galleryAvailable]);
  return (
    <>
      <MessageAttachments
        count={
          (props.references ? 1 : 0) + (visibleFiles?.length ?? 0) + (visibleImages?.length ?? 0)
        }
        className="native-user-images"
      >
        {props.references}
        {visibleFiles?.map(({ file, index }) => {
          const reference = file.reference;
          const openFile = props.message.status === 'complete' ? props.openFile : undefined;
          return (
            <AttachmentFileCard
              compact={props.message.role === 'user'}
              name={file.name}
              key={`${index}/${file.uri}`}
              preview={
                openFile &&
                (reference || (props.localFileReferences && file.uri.startsWith('file://')))
                  ? {
                      label: uiText('preview', [file.name]),
                      disabled: !readAvailable,
                      open: () =>
                        openFile(
                          reference
                            ? {
                                key: JSON.stringify(['upload', reference.id]),
                                messageId: props.message.id,
                                referenceId: reference.id,
                                name: file.name,
                                mediaType: reference.mediaType,
                              }
                            : {
                                key: JSON.stringify(['attachment', props.message.id, index]),
                                messageId: props.message.id,
                                fileIndex: index,
                                name: file.name,
                              },
                        ),
                    }
                  : undefined
              }
            />
          );
        })}
        {visibleImages?.map(({ image, index }) => (
          <NativeUserImage
            {...props}
            originalScope={originalScope}
            onOriginalScopeRejected={onOriginalScopeRejected}
            scopeKey={scopeKey}
            image={image}
            index={index}
            onPreview={() => {
              if (generatedGroup) generatedGroup.open(props.message.id);
              else setSelectedId(String(index));
            }}
            key={JSON.stringify([
              props.generation,
              props.message.sessionId,
              index,
              props.message.id,
              image.reference,
            ])}
          />
        ))}
      </MessageAttachments>
      {!generatedGroup && (
        <ImageGallery
          images={galleryImages}
          selectedId={selectedId}
          onSelectedIdChange={setSelectedId}
          scopeKey={scopeKey}
          disabled={!galleryAvailable}
        />
      )}
    </>
  );
}

/** Only names and display cache keys are carried across the draft handoff. */
export type NativePendingAttachmentNames = {
  files?: readonly { name: string }[];
  images?: readonly { name: string; thumbnailKey?: string }[];
};

export function NativePendingAttachments({
  previews,
  references,
  files,
  images,
  failed,
}: NativePendingAttachmentNames & {
  previews?: NativeImagePreviews;
  references?: ReactNode;
  failed?: boolean;
}) {
  const uiText = useTranslation('activity');

  return (
    <MessageAttachments count={(references ? 1 : 0) + (files?.length ?? 0) + (images?.length ?? 0)}>
      {references}
      {files?.map((file, index) => (
        <AttachmentFileCard compact name={file.name} key={`file:${index}`} />
      ))}
      {images?.map((image, index) => (
        <Attachment
          orientation="vertical"
          className="composer-attachment native-user-image"
          title={image.name}
          key={`image:${index}`}
        >
          <AttachmentMedia
            variant="image"
            className="composer-attachment-preview"
            role="img"
            aria-label={failed ? uiText('imageNotSaved') : uiText('previewAwaitingMessageSave')}
            aria-busy={!failed || undefined}
          >
            {failed ? (
              uiText('imageNotSaved')
            ) : (
              <SubmittedThumbnail previews={previews} thumbnailKey={image.thumbnailKey}>
                <Spinner aria-hidden="true" />
              </SubmittedThumbnail>
            )}
          </AttachmentMedia>
          <AttachmentTitle className="composer-attachment-name" title={image.name}>
            {image.name}
          </AttachmentTitle>
        </Attachment>
      ))}
    </MessageAttachments>
  );
}
