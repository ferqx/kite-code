import { officeBlock } from '../src/content-references';
import type { OfficeSelection, PdfSelection } from '../src/output-files-bridge';

/** Bounded, per-view command ownership; a lost reply never authorizes another dispatch. */
export class LocalPreviewSubmissions<T> {
  private readonly entries = new Map<string, { commandId: string; result: Promise<T> }>();
  run(key: string, commandId: string, perform: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.commandId !== commandId) throw Error('local_preview_request_submitted');
      return existing.result;
    }
    if (this.entries.size >= 128) throw Error('local_preview_request_limit');
    const result = Promise.resolve().then(perform);
    this.entries.set(key, { commandId, result });
    return result;
  }
  clear() {
    this.entries.clear();
  }
}
export function localPreviewRequestContent(
  prompt: string,
  source: { path?: string; name: string; sourceHash: string },
  selection: OfficeSelection,
  hasSelectionImage = false,
): string {
  return officeBlock(
    source.path ?? source.name,
    selection,
    prompt,
    hasSelectionImage ? 1 : undefined,
  );
}

export function localPdfRegionPixels(
  selection: PdfSelection,
  size: { width: number; height: number },
) {
  const [rect] = selection.rects;
  if (!rect || selection.rects.length !== 1) throw Error('local_preview_selection_unavailable');
  // Round inwards so a crop cannot include pixels outside the user's selection.
  const x = Math.ceil(rect.x * size.width);
  const y = Math.ceil(rect.y * size.height);
  const right = Math.min(size.width, Math.floor((rect.x + rect.width) * size.width));
  const bottom = Math.min(size.height, Math.floor((rect.y + rect.height) * size.height));
  if (x < 0 || y < 0 || right <= x || bottom <= y)
    throw Error('local_preview_selection_unavailable');
  return { x, y, width: right - x, height: bottom - y };
}
