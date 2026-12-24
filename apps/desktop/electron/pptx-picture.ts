import type { EditHistory, Shape } from './pptx-edit';
export function pictureCache(
  history: EditHistory,
  pictures: Map<string, Uint8Array>,
  clipboard: () => Shape[],
) {
  const urls = new Map<string, string>();
  let state = history.state,
    pages = history.pages,
    copied = clipboard();
  function collect(incoming = 0) {
    if (!pictures.size && !incoming) return;
    if (!incoming && state === history.state && pages === history.pages && copied === clipboard())
      return;
    state = history.state;
    pages = history.pages;
    copied = clipboard();
    history.retainPictures(pictures, copied, incoming);
    for (const [id, url] of urls)
      if (!pictures.has(id)) {
        URL.revokeObjectURL(url);
        urls.delete(id);
      }
  }
  return {
    collect,
    pictureUrl(id: string) {
      const cached = urls.get(id);
      if (cached) return cached;
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(pictures.get(id)!)], { type: 'image/png' }),
      );
      urls.set(id, url);
      return url;
    },
    dispose() {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      pictures.clear();
      urls.clear();
    },
  };
}
// Re-encode pixels so neither the local path nor EXIF metadata enters the deck.
export async function decodePicture(file: File) {
  if (!file.size || file.size > 12 * 1024 * 1024) throw Error('picture_size');
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (
    !(header[0] === 255 && header[1] === 216 && header[2] === 255) &&
    header.join() !== '137,80,78,71,13,10,26,10'
  )
    throw Error('picture_type');
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (width * height > 16000000 || Math.max(width, height) > 8192) throw Error('picture_size');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(Error('picture_encode'))),
        'image/png',
      ),
    );
    return { bytes: new Uint8Array(await png.arrayBuffer()), width, height };
  } finally {
    bitmap.close();
  }
}
