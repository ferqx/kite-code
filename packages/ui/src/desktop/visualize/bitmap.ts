// Measure a clean, scriptless copy rather than the live trial. Expanding the
// plot and page here never moves the user's scrollbar or reveals their input.
function previewSize(doc: Document, viewport: HTMLElement) {
  const probe = document.createElement('iframe');
  probe.setAttribute('sandbox', 'allow-same-origin');
  probe.setAttribute('aria-hidden', 'true');
  probe.tabIndex = -1;
  probe.style.cssText = 'position:fixed;inset:0;border:0;visibility:hidden;pointer-events:none';
  probe.style.width = `${Math.max(320, viewport.clientWidth)}px`;
  probe.style.height = `${Math.max(240, viewport.clientHeight)}px`;
  document.body.append(probe);
  try {
    const host = probe.contentDocument;
    if (!host) throw Error('visual_measure_unavailable');
    host.replaceChild(host.importNode(doc.documentElement, true), host.documentElement);
    const root = host.documentElement;
    const plot = host.querySelector('.plot');
    const extra = plot ? plot.scrollWidth - plot.clientWidth : 0;
    const width = Math.max(root.scrollWidth, root.clientWidth + extra);
    probe.style.width = `${width}px`;
    return { width, height: root.scrollHeight };
  } finally {
    probe.remove();
  }
}

// Chromium lays out the same fixed preview markup in an isolated image. No
// scripts, external resources, conversation DOM or window pixels are included.
export async function visualBitmap(doc: Document, viewport: HTMLElement) {
  const root = doc.documentElement;
  root.style.overflow = 'hidden';
  root.style.scrollbarGutter = 'auto';
  const size = previewSize(doc, viewport);
  const scale = Math.min(
    2,
    8192 / Math.max(size.width, size.height),
    Math.sqrt((8 * 1024 * 1024) / (size.width * size.height)),
  );
  const width = Math.floor(size.width * scale);
  const height = Math.floor(size.height * scale);
  if (!width || !height) throw Error('visual_measure_unavailable');
  const markup = new XMLSerializer().serializeToString(root);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${size.width} ${size.height}" preserveAspectRatio="none"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw Error('visual_bitmap_unavailable');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height).data;
  // Electron's native bitmap uses BGRA. The canvas is opaque.
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i]!;
    pixels[i] = pixels[i + 2]!;
    pixels[i + 2] = red;
  }
  return { width, height, bgra: new Uint8Array(pixels.buffer) };
}
