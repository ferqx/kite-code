import { parseDecimal64 } from '@kite-ai/trajectory';
import { useEffect, useState } from 'react';
import { useTranslation } from '../i18n';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
function savedSize(value: unknown): string | undefined {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
  if (typeof value !== 'string') return;
  try {
    parseDecimal64(value);
    return value;
  } catch {
    return;
  }
}

/** Public descriptions only. Names and metadata never authorize a URI, path or image read. */
export function TrajectoryAttachments({ data }: { data: unknown }) {
  const localize = useTranslation('content');

  const body = object(data);
  if (!body) return null;
  const entries: unknown[] = [];
  let malformed = false;
  const append = (value: unknown) => {
    if (value === undefined) return;
    if (Array.isArray(value)) for (const entry of value) entries.push(entry);
    else malformed = true;
  };
  if (Object.hasOwn(body, 'attachments')) append(body.attachments);
  else {
    append(body.images);
    append(body.files);
  }
  if (!entries.length && !malformed) return null;
  return (
    <section className="trajectory-attachments" aria-label={localize('savedAttachments')}>
      <h4>{localize('attachments')}</h4>
      {malformed && <p role="status">{localize('unknownAttachmentDescriptionFormat')}</p>}
      {entries.length > 0 && (
        <ul>
          {entries.map((entry, index) => {
            const item = object(entry);
            if (!item || typeof item.name !== 'string')
              return (
                <li key={index}>
                  <p role="status">
                    {localize('attachments')} {index + 1} {localize('hasAnUnknownDescription')}
                  </p>
                </li>
              );
            const size = savedSize(item.size);
            const metadata = [
              typeof item.mediaType === 'string' ? item.mediaType : undefined,
              size !== undefined
                ? localize('bytesWithCount', { 0: String(size) })
                : item.size !== undefined
                  ? localize('invalidSize')
                  : undefined,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={index} className="trajectory-attachment-description">
                <span className="trajectory-attachment-name" title={item.name}>
                  {item.name || localize('untitledAttachment')}
                </span>
                {metadata && <span className="trajectory-attachment-metadata">{metadata}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const mediaTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
interface SavedImage {
  mediaType: string;
  data: string;
}
function savedImage(value: unknown): SavedImage | undefined {
  const item = object(value);
  if (
    !item ||
    Object.keys(item).sort().join(',') !== 'data,mediaType' ||
    typeof item.mediaType !== 'string' ||
    !mediaTypes.has(item.mediaType) ||
    typeof item.data !== 'string'
  )
    return;
  const data = item.data;
  if (!data.length || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return;
  // Reject non-canonical padding bits without decoding or copying the entire saved image.
  if (data.endsWith('==') && alphabet.indexOf(data.at(-3)!) % 16 !== 0) return;
  if (!data.endsWith('==') && data.endsWith('=') && alphabet.indexOf(data.at(-2)!) % 4 !== 0)
    return;
  return item as unknown as SavedImage;
}
function SavedImagePreview({ image, index }: { image: SavedImage; index: number }) {
  const localize = useTranslation('content');

  const [failed, setFailed] = useState<SavedImage | null>(null);
  useEffect(() => {
    setFailed((current) => (current === image ? current : null));
  }, [image]);
  return (
    <figure>
      {failed === image ? (
        <p role="status">
          {localize('outputFileFormatImage')} {index + 1} {localize('hiddenInvalidImageBytes')}
        </p>
      ) : (
        <img
          src={`data:${image.mediaType};base64,${image.data}`}
          alt={localize('savedRequestImage', { 0: String(index + 1) })}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(image)}
        />
      )}
      <figcaption>
        {localize('outputFileFormatImage')} {index + 1} · {image.mediaType}
      </figcaption>
    </figure>
  );
}

/** Exact authorized ModelMessage.images bytes only; never URLs, paths or attachment descriptions. */
export function TrajectoryMessageImages({ images }: { images: unknown }) {
  const localize = useTranslation('content');

  if (images === undefined) return null;
  if (!Array.isArray(images)) return <p role="status">{localize('invalidSavedImageList')}</p>;
  if (!images.length) return null;
  return (
    <section className="trajectory-message-images" aria-label={localize('savedRequestImages')}>
      {images.map((value, index) => {
        const image = savedImage(value);
        return image ? (
          <SavedImagePreview key={index} image={image} index={index} />
        ) : (
          <p key={index} role="status">
            {localize('outputFileFormatImage')} {index + 1}{' '}
            {localize('hiddenUnsupportedEncodingOrFormat')}
          </p>
        );
      })}
    </section>
  );
}
