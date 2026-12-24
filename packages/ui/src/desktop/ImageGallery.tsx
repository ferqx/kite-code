import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowExpand01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowShrink01Icon,
  Cancel01Icon,
  Download04Icon,
  Image02Icon,
  Remove01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  type ComponentType,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useConversationActivity } from '../conversation-activity';
import { NativeButton } from './components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from './components/ui/dialog';
import { Spinner } from './components/ui/spinner';
import {
  ImageGalleryDetail,
  type ImageGalleryDetailValue,
  type ImageGalleryRegion,
} from './ImageGalleryDetail';
import { useTranslation } from './i18n';
import { useReadGate } from './ReadGate';
import { useImageGalleryViewport } from './use-image-gallery-viewport';

/** The host admits the image. The gallery never fetches paths or remote URLs. */
export type ImagePreviewSource =
  | { src: string; load?: never }
  | { load: (signal: AbortSignal) => Promise<Blob>; src?: never };

export interface ImageGalleryItem {
  id: string;
  name: string;
  /** Missing originals retain their place in the group and show an unavailable state. */
  source?: ImagePreviewSource;
}

export interface ImageGalleryProps {
  images: readonly ImageGalleryItem[];
  selectedId: string | null;
  onSelectedIdChange: (id: string | null) => void;
  /** Changes revoke this presentation, even if the next group reuses image IDs. */
  scopeKey?: string;
  disabled?: boolean;
}

const zoomPresets = [0.5, 0.75, 1, 1.25, 1.5, 2, 4, 8];
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const imageMime = /^image\/(?:png|jpeg|webp|gif)$/i;

function localImageSource(src: string) {
  if (/^blob:/i.test(src)) return true;
  if (src.length > 64 + Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return false;
  const data = /^data:image\/(?:png|jpeg|webp|gif);base64,([a-z\d+/]*={0,2})$/i.exec(src);
  if (!data?.[1] || data[1].length % 4 !== 0) return false;
  const padding = data[1].endsWith('==') ? 2 : data[1].endsWith('=') ? 1 : 0;
  return (data[1].length * 3) / 4 - padding <= MAX_IMAGE_BYTES;
}

type LoadedImage = {
  id: string;
  load: ImagePreviewSource['load'];
  src: string | undefined;
  url?: string;
  blob?: Blob;
  failed?: boolean;
};

export interface ImageGalleryPresentationProps {
  images: readonly Pick<ImageGalleryItem, 'id' | 'name'>[];
  selectedId: string;
  onSelectedIdChange: (id: string | null) => void;
  status: 'loading' | 'error' | 'ready';
  /** Explicit retry may re-decode the same admitted local URL. */
  sourceKey?: number;
  /** Renderer-local admitted URL, never a filesystem or remote URL. */
  src?: string;
  /** Hosts receive admitted source bytes and must derive display pixels before rendering. */
  blob?: Blob;
  onRetry: () => void;
  canRestoreFocus?: () => boolean;
  /** Restricted Native renderers cannot initiate browser downloads. */
  allowDownload?: boolean;
  /** Runs after the decoded image and its caption commit together. */
  onImageCommit?: (src: string) => void;
  /** Native derivative metadata; stable key preserves zoom/pan across quality upgrades. */
  display?: {
    key: string;
    sourceWidth: number;
    sourceHeight: number;
    frame: 'first' | 'static';
    edge?: number;
  };
  detail?: ImageGalleryDetailValue;
  onDetailDemand?: (region: ImageGalleryRegion | null) => void;
  onDetailCommit?: (requestId: string) => void;
  onDetailError?: (requestId: string) => void;
  onDetailRetry?: () => void;
  onDisplayDemand?: (id: string, pixels: number) => void;
  animation?: 'available' | 'loading' | 'playing' | 'error';
  animationSrc?: string;
  onAnimationChange?: (play: boolean) => void;
}

/** Native may supply its existing full-window transparent presentation host. */
export const ImageGalleryHostContext =
  createContext<ComponentType<ImageGalleryPresentationProps> | null>(null);

type GroupImageIdentity = {
  id: string;
  name: string;
  load: ImagePreviewSource['load'];
  src: string | undefined;
};
function groupIdentity(images: readonly ImageGalleryItem[]): GroupImageIdentity[] {
  return images.map(({ id, name, source }) => ({ id, name, load: source?.load, src: source?.src }));
}
function sameGroup(before: readonly GroupImageIdentity[], images: readonly ImageGalleryItem[]) {
  return (
    before.length === images.length &&
    before.every((prior, index) => {
      const image = images[index]!;
      return (
        prior.id === image.id &&
        prior.name === image.name &&
        prior.load === image.source?.load &&
        prior.src === image.source?.src
      );
    })
  );
}

/** One controlled gallery belongs to one draft, user message or tool-result group. */
export function ImageGallery(props: ImageGalleryProps) {
  const { readActive, retainGallery } = useConversationActivity();
  const gated = useReadGate();
  const previousScope = useRef(props.scopeKey);
  const previousGroup = useRef(groupIdentity(props.images));
  const groupChanged = !sameGroup(previousGroup.current, props.images);
  const scopeChanged = previousScope.current !== props.scopeKey;
  const index = props.images.findIndex((image) => image.id === props.selectedId);
  const permitted = !props.disabled && (readActive || !!retainGallery) && !gated;
  const visible = permitted && !scopeChanged && !groupChanged && index >= 0;
  const current = useRef({ scope: props.scopeKey, permitted });
  current.current = { scope: props.scopeKey, permitted };
  useLayoutEffect(() => {
    previousScope.current = props.scopeKey;
    previousGroup.current = groupIdentity(props.images);
    if (props.selectedId !== null && (!permitted || scopeChanged || groupChanged || index < 0))
      props.onSelectedIdChange(null);
  }, [
    props.scopeKey,
    props.selectedId,
    props.onSelectedIdChange,
    permitted,
    scopeChanged,
    groupChanged,
    index,
    props.images,
  ]);
  if (!visible) return null;
  return (
    <GalleryPresentation
      key={props.scopeKey}
      {...props}
      index={index}
      paused={!readActive}
      canRestoreFocus={() => current.current.permitted && current.current.scope === props.scopeKey}
    />
  );
}

function GalleryPresentation({
  images,
  index,
  paused,
  onSelectedIdChange,
  canRestoreFocus,
}: ImageGalleryProps & { index: number; paused: boolean; canRestoreFocus: () => boolean }) {
  const image = images[index]!;
  const load = image.source?.load;
  const src = image.source?.src;
  const [loaded, setLoaded] = useState<LoadedImage>();
  const [retry, setRetry] = useState(0);
  const Host = useContext(ImageGalleryHostContext);
  const matching = loaded?.id === image.id && loaded?.load === load && loaded?.src === src;
  const url = matching ? loaded?.url : undefined;
  const nativePresentation = Host !== null;
  const status =
    matching && loaded?.failed ? 'error' : matching && (loaded?.blob || url) ? 'ready' : 'loading';

  // Keep an already displayed URL alive. Pending reads and navigation wait for readmission.
  const waiting = paused && status === 'loading';
  // biome-ignore lint/correctness/useExhaustiveDependencies: Selection and retry must reset even for shared source primitives.
  useLayoutEffect(() => {
    if (waiting) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setLoaded({ id: image.id, load, src });
    if (load) {
      void Promise.resolve()
        .then(() => (controller.signal.aborted ? undefined : load(controller.signal)))
        .then((blob) => {
          if (controller.signal.aborted || !blob) return;
          if (
            !blob.size ||
            (!nativePresentation && blob.size > MAX_IMAGE_BYTES) ||
            !imageMime.test(blob.type)
          )
            throw Error('image_preview_unavailable');
          if (!nativePresentation) objectUrl = URL.createObjectURL(blob);
          setLoaded({ id: image.id, load, src, url: objectUrl, blob });
        })
        .catch(() => {
          if (!controller.signal.aborted) setLoaded({ id: image.id, load, src, failed: true });
        });
    } else if (src && localImageSource(src)) {
      setLoaded({ id: image.id, load, src, url: src });
    } else {
      setLoaded({ id: image.id, load, src, failed: true });
    }
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [image.id, load, src, retry, nativePresentation, waiting]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onSelectedIdChange(null);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [onSelectedIdChange]);

  const Surface = Host ?? ImageGallerySurface;
  return (
    <Surface
      images={images}
      selectedId={image.id}
      onSelectedIdChange={onSelectedIdChange}
      status={status}
      sourceKey={retry}
      src={url}
      blob={matching ? loaded?.blob : undefined}
      onRetry={() => {
        if (!paused) setRetry((value) => value + 1);
      }}
      canRestoreFocus={canRestoreFocus}
    />
  );
}

type GalleryBuffer = {
  token: number;
  id: string;
  name: string;
  index: number;
  total: number;
  src: string;
  sourceKey: number | undefined;
  width?: number;
  height?: number;
  display?: ImageGalleryPresentationProps['display'];
};

function GalleryZoom({
  canvas,
  interactive,
}: {
  canvas: ReturnType<typeof useImageGalleryViewport>;
  interactive: boolean;
}) {
  const localize = useTranslation('content');

  const { scale } = canvas;
  const percent = `${Number((scale * 100).toFixed(scale < 0.01 ? 1 : 0))}%`;
  const preset = zoomPresets.includes(scale);
  return (
    <fieldset className="image-gallery-zoom" aria-label={localize('imageZoom')}>
      <div className="image-gallery-scale">
        <NativeButton
          className="image-gallery-control"
          type="button"
          disabled={!canvas.canZoomOut}
          onClick={() => canvas.zoomTo('out')}
          aria-label={localize('zoomOutImage')}
          title={localize('zoomOut')}
        >
          <HugeiconsIcon icon={Remove01Icon} aria-hidden="true" />
        </NativeButton>
        <span className="image-gallery-presets">
          <span className="image-gallery-scale-label" aria-hidden="true">
            {canvas.fitting ? localize('fitToWindow') : percent}
          </span>
          <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" />
          <select
            data-slot="native-select"
            aria-label={localize('chooseImageZoom')}
            title={
              canvas.fitting
                ? localize('imageGalleryFitToWindow', { 0: String(percent) })
                : localize('chooseImageZoom')
            }
            disabled={!interactive}
            value={canvas.fitting ? 'fit' : preset ? String(canvas.scale) : 'current'}
            onChange={(event) => {
              const next = event.currentTarget.value;
              canvas.zoomTo(next === 'fit' ? 'fit' : next === '1' ? 'original' : Number(next));
            }}
          >
            <optgroup label="">
              <option value="fit">{localize('fitToWindow')}</option>
              {!canvas.fitting && !preset && (
                <option value="current" hidden>
                  {percent}
                </option>
              )}
              {zoomPresets.map((level) => (
                <option key={level} value={level}>
                  {level === 1 ? localize('100ActualSize') : `${level * 100}%`}
                </option>
              ))}
            </optgroup>
          </select>
        </span>
        <NativeButton
          className="image-gallery-control"
          type="button"
          disabled={!canvas.canZoomIn}
          onClick={() => canvas.zoomTo('in')}
          aria-label={localize('zoomInImage')}
          title={localize('zoomIn')}
        >
          <HugeiconsIcon icon={Add01Icon} aria-hidden="true" />
        </NativeButton>
      </div>
      <NativeButton
        type="button"
        className="image-gallery-control image-gallery-fit-toggle"
        aria-label={canvas.fitting ? localize('actualSize') : localize('resetImageZoom')}
        title={canvas.fitting ? localize('actualSize100') : localize('fitToWindow')}
        disabled={!interactive}
        onClick={() => canvas.zoomTo(canvas.fitting ? 'original' : 'fit')}
      >
        <HugeiconsIcon
          icon={canvas.fitting ? ArrowExpand01Icon : ArrowShrink01Icon}
          aria-hidden="true"
        />
      </NativeButton>
    </fieldset>
  );
}

/** Presentation-only surface reused by the isolated Native viewer renderer. */
export function ImageGallerySurface({
  images,
  selectedId,
  onSelectedIdChange,
  status,
  sourceKey,
  src,
  onRetry,
  canRestoreFocus = () => true,
  allowDownload = true,
  onImageCommit,
  display,
  onDisplayDemand,
  detail,
  onDetailDemand,
  onDetailCommit,
  onDetailError,
  onDetailRetry,
  animation,
  animationSrc,
  onAnimationChange,
}: ImageGalleryPresentationProps) {
  const localize = useTranslation('content');

  const index = images.findIndex((image) => image.id === selectedId);
  const image = images[index];
  const url = src && localImageSource(src) ? src : undefined;
  const [committed, setCommitted] = useState<GalleryBuffer>();
  const committedRef = useRef<GalleryBuffer | undefined>(undefined);
  const [failedToken, setFailedToken] = useState<number>();
  const [decodedAnimation, setDecodedAnimation] = useState<string>();
  const content = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const restoreTarget = useRef<HTMLElement | null>(null);
  const focusAllowed = useRef(canRestoreFocus);
  focusAllowed.current = canRestoreFocus;
  const commitCallback = useRef(onImageCommit);
  commitCallback.current = onImageCommit;
  const mounted = useRef(true);
  const request = useRef({ selectedId, sourceKey, url, status, token: 0 });
  if (
    request.current.selectedId !== selectedId ||
    request.current.sourceKey !== sourceKey ||
    request.current.url !== url ||
    request.current.status !== status
  ) {
    request.current = { selectedId, sourceKey, url, status, token: request.current.token + 1 };
  }
  const token = request.current.token;
  const failed = status === 'error' || (status === 'ready' && (!url || failedToken === token));
  const ready =
    status === 'ready' &&
    !failed &&
    !!committed &&
    committed.id === selectedId &&
    committed.src === url &&
    committed.sourceKey === sourceKey;
  const candidate: GalleryBuffer | undefined =
    !ready && !failed && status === 'ready' && url && image
      ? {
          token,
          id: selectedId,
          name: image.name,
          index,
          total: images.length,
          src: url,
          sourceKey,
          display,
        }
      : undefined;
  const candidateRef = useRef<GalleryBuffer | undefined>(undefined);
  const activeRequest = useRef(request.current);
  const requested = request.current;
  useLayoutEffect(() => {
    candidateRef.current = candidate;
    activeRequest.current = requested;
  });

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      candidateRef.current = undefined;
      committedRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    // Radix listens on document capture. Give the open native picker its own
    // Escape first, without cancelling the browser's default close action.
    const dismissPicker = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (
        event.key === 'Escape' &&
        target?.nodeName === 'OPTION' &&
        content.current?.contains(target)
      )
        event.stopPropagation();
    };
    window.addEventListener('keydown', dismissPicker, true);
    return () => window.removeEventListener('keydown', dismissPicker, true);
  }, []);

  const qualityPending =
    !!candidate?.display?.key &&
    candidate.id === committed?.id &&
    candidate.display.key === committed.display?.key;
  const interactive = ready || qualityPending;
  const canvas = useImageGalleryViewport(
    committed?.width ?? 0,
    committed?.height ?? 0,
    interactive,
  );
  const { scale, size: viewportSize } = canvas;

  useLayoutEffect(() => {
    if (committed) commitCallback.current?.(committed.src);
  }, [committed]);

  const demandCallback = useRef(onDisplayDemand);
  demandCallback.current = onDisplayDemand;
  useEffect(() => {
    if (!committed?.width || !committed.height || committed.id !== selectedId) return;
    if (viewportSize.width && viewportSize.height)
      demandCallback.current?.(
        committed.id,
        Math.max(committed.width, committed.height) * scale * (window.devicePixelRatio || 1),
      );
  }, [committed, selectedId, viewportSize, scale]);

  if (!image) return null;

  const select = (next: number) => {
    if (next >= 0 && next < images.length) onSelectedIdChange(images[next]!.id);
  };
  const currentCandidate = (buffer: GalleryBuffer) =>
    mounted.current &&
    candidateRef.current?.token === buffer.token &&
    activeRequest.current.token === buffer.token;
  const commit = (buffer: GalleryBuffer, element: HTMLImageElement) => {
    const publish = () => {
      if (!currentCandidate(buffer)) return;
      if (!element.naturalWidth || !element.naturalHeight) {
        setFailedToken(buffer.token);
        return;
      }
      const next = {
        ...buffer,
        width: buffer.display?.sourceWidth ?? element.naturalWidth,
        height: buffer.display?.sourceHeight ?? element.naturalHeight,
      };
      const previous = committedRef.current;
      const qualityUpgrade =
        previous?.id === next.id &&
        previous.display?.key &&
        previous.display.key === next.display?.key;
      committedRef.current = next;
      setCommitted(next);
      if (!qualityUpgrade) canvas.reset();
    };
    if (typeof element.decode === 'function') {
      void element
        .decode()
        .then(publish)
        .catch(() => {
          if (currentCandidate(buffer)) setFailedToken(buffer.token);
        });
    } else publish();
  };
  const fail = (buffer: GalleryBuffer) => {
    const current = activeRequest.current;
    if (
      !mounted.current ||
      current.status !== 'ready' ||
      current.selectedId !== buffer.id ||
      current.url !== buffer.src ||
      current.sourceKey !== buffer.sourceKey
    )
      return;
    if (currentCandidate(buffer) || committedRef.current?.token === buffer.token)
      setFailedToken(current.token);
  };
  const caption = committed ?? {
    name: image.name,
    index,
    total: images.length,
    display: undefined,
  };
  const buffers = [...(committed ? [committed] : []), ...(candidate ? [candidate] : [])];

  return (
    <Dialog open onOpenChange={(open) => !open && onSelectedIdChange(null)}>
      <DialogContent
        ref={content}
        className="image-gallery-dialog translate-x-0 translate-y-0"
        data-group={images.length > 1 || undefined}
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const active = content.current?.ownerDocument.activeElement;
          restoreTarget.current = active instanceof HTMLElement ? active : null;
          close.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = restoreTarget.current;
          if (focusAllowed.current() && target?.isConnected && !target.closest('[hidden], [inert]'))
            target.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            (event.target as HTMLElement).closest('select')
          )
            return;
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            event.stopPropagation();
            select(index + (event.key === 'ArrowLeft' ? -1 : 1));
          }
        }}
      >
        <DialogTitle className="sr-only">
          {localize('imagePreview')}
          {caption.name}
        </DialogTitle>
        <div className="image-gallery-toolbar">
          <span className="image-gallery-picker">
            <HugeiconsIcon icon={Image02Icon} aria-hidden="true" />
            <span>{localize('image')}</span>
            {images.length > 1 && (
              <>
                <HugeiconsIcon icon={ArrowDown01Icon} aria-hidden="true" />
                <select
                  data-slot="native-select"
                  aria-label={localize('switchImage')}
                  title={localize('switchImage')}
                  value={selectedId}
                  onChange={(event) => onSelectedIdChange(event.currentTarget.value)}
                >
                  <optgroup label="">
                    {images.map((item, position) => (
                      <option key={item.id} value={item.id}>
                        {position + 1} · {item.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </>
            )}
          </span>
          <span className="image-gallery-caption" aria-live="polite">
            <span title={caption.name}>{caption.name}</span>
            {caption.display?.frame === 'first' && !animation && (
              <span>{localize('firstAnimationFrame')}</span>
            )}
            {animation === 'error' && <span>{localize('unableToPlayAnimation')}</span>}
            <span className="image-gallery-position">
              {caption.index + 1} / {caption.total}
              {committed && !interactive && !failed && (
                <Spinner
                  className="image-gallery-switching"
                  aria-label={localize('loadingImage', {
                    0: String(index + 1),
                    1: String(image.name),
                  })}
                />
              )}
            </span>
          </span>
          {animation && onAnimationChange && (
            <NativeButton
              className="image-gallery-control image-gallery-animation-control"
              type="button"
              disabled={committed?.id !== selectedId}
              aria-busy={animation === 'loading' || undefined}
              aria-pressed={animation === 'playing'}
              onClick={() => onAnimationChange(animation !== 'loading' && animation !== 'playing')}
            >
              {animation === 'loading'
                ? localize('cancelPlayback')
                : animation === 'playing'
                  ? localize('stopAnimation')
                  : localize('playAnimation')}
            </NativeButton>
          )}
          <GalleryZoom canvas={canvas} interactive={interactive} />
          {allowDownload &&
            (ready ? (
              <a
                className="image-gallery-control"
                href={committed?.src}
                download={caption.name}
                aria-label={localize('downloadImage')}
                title={localize('downloadImage')}
              >
                <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
              </a>
            ) : (
              <NativeButton
                className="image-gallery-control"
                type="button"
                disabled
                aria-label={localize('downloadImage')}
                title={localize('downloadImage')}
              >
                <HugeiconsIcon icon={Download04Icon} aria-hidden="true" />
              </NativeButton>
            ))}
          <DialogClose asChild>
            <NativeButton
              ref={close}
              className="image-gallery-control"
              type="button"
              aria-label={localize('closePreview')}
              title={localize('close')}
            >
              <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
            </NativeButton>
          </DialogClose>
        </div>
        {images.length > 1 && (
          <NativeButton
            className="image-gallery-control image-gallery-previous"
            type="button"
            disabled={index === 0}
            onClick={() => select(index - 1)}
            aria-label={localize('previousImage')}
            title={localize('previousImage')}
          >
            <HugeiconsIcon icon={ArrowLeft01Icon} aria-hidden="true" />
          </NativeButton>
        )}
        <section
          className="image-gallery-viewport"
          ref={canvas.attach}
          aria-label={localize('imageCanvas')}
          aria-busy={!interactive && !failed}
          data-pannable={canvas.pannable || undefined}
          tabIndex={canvas.pannable ? 0 : undefined}
        >
          {buffers.map((buffer) => {
            const displayed = buffer === committed;
            const motion =
              displayed &&
              ready &&
              animation === 'playing' &&
              animationSrc &&
              localImageSource(animationSrc)
                ? animationSrc
                : undefined;
            const motionReady = !!motion && decodedAnimation === motion;
            const size =
              displayed &&
              buffer.width &&
              buffer.height &&
              viewportSize.width &&
              viewportSize.height
                ? { width: buffer.width * scale, height: buffer.height * scale }
                : undefined;
            return (
              <div
                key={buffer.token}
                className={`image-gallery-stage${displayed ? '' : ' image-gallery-candidate'}`}
                style={size}
                aria-hidden={!displayed || undefined}
              >
                <img
                  className="image-gallery-image"
                  src={buffer.src}
                  alt={buffer.name}
                  style={motionReady ? { visibility: 'hidden' } : undefined}
                  draggable={false}
                  decoding="async"
                  onLoad={(event) => commit(buffer, event.currentTarget)}
                  onError={() => fail(buffer)}
                />
                {motion && (
                  <img
                    key={motion}
                    className="image-gallery-animation"
                    src={motion}
                    alt={buffer.name}
                    draggable={false}
                    style={motionReady ? undefined : { visibility: 'hidden' }}
                    onLoad={() => setDecodedAnimation(motion)}
                    onError={() => onAnimationChange?.(false)}
                  />
                )}
                {displayed &&
                  status === 'ready' &&
                  buffer.id === selectedId &&
                  buffer.display?.key === display?.key &&
                  display &&
                  onDetailDemand && (
                    <ImageGalleryDetail
                      key={`${buffer.id}/${display.key}`}
                      sourceKey={display.key}
                      sourceWidth={display.sourceWidth}
                      sourceHeight={display.sourceHeight}
                      overviewEdge={display.edge ?? 4096}
                      viewport={canvas.viewport}
                      geometryKey={`${scale}/${viewportSize.width}/${viewportSize.height}`}
                      value={detail}
                      demand={onDetailDemand}
                      commit={onDetailCommit ?? (() => {})}
                      fail={onDetailError ?? (() => {})}
                    />
                  )}
              </div>
            );
          })}
        </section>
        {failed ? (
          <div
            className={`image-gallery-status${committed ? ' image-gallery-switch-error' : ''}`}
            role="alert"
          >
            <div className="image-gallery-error-description">
              {localize('imagePreviewUnavailable')}
              <div className="image-gallery-error-target">
                <span title={image.name}>{image.name}</span>
                <span>
                  {' '}
                  · {index + 1} / {images.length}
                </span>
              </div>
            </div>
            <NativeButton className="image-gallery-retry" type="button" onClick={onRetry}>
              {localize('retry')}
            </NativeButton>
          </div>
        ) : !committed ? (
          <div className="image-gallery-status">
            <Spinner aria-label={localize('loadImage')} />
          </div>
        ) : null}
        {images.length > 1 && (
          <NativeButton
            className="image-gallery-control image-gallery-next"
            type="button"
            disabled={index === images.length - 1}
            onClick={() => select(index + 1)}
            aria-label={localize('nextImage')}
            title={localize('nextImage')}
          >
            <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
          </NativeButton>
        )}
        {detail?.status === 'error' && (
          <div role="alert" className="image-gallery-detail-error">
            {localize('hdPreviewUnavailable')}{' '}
            <NativeButton type="button" onClick={onDetailRetry}>
              {localize('retryHDPreview')}
            </NativeButton>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
