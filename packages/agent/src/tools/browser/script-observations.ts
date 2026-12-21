import type { Json } from '../../extensions';
import { roleText, snapshotTextPrefix } from './snapshot-text';

export function scriptPageMetadata(page: { url: string; title: string }): Record<string, Json> {
  const finalUrl = snapshotTextPrefix(page.url, 512);
  const title = snapshotTextPrefix(page.title, 192);
  return {
    finalUrl,
    title,
    ...(finalUrl !== page.url || title !== page.title ? { truncated: true } : {}),
  };
}

// Allocate the logical report budget across the requested pages.
// Evaluate requirements against the full observation before clipping the copy.
// Do not expose historical element targets or coordinate bases as live handles.
export function scriptObservation(
  item: Record<string, Json>,
  count: number,
  view: { snapshot: string; truncated?: boolean; userAction?: string },
  visibleText: string | undefined,
  imageOnly: boolean,
  prior?: string,
) {
  const lines = roleText(view.snapshot, 'statictext');
  const text = lines.join('\n');
  if (view.userAction) item.userAction = view.userAction;
  const reason =
    prior ??
    (view.userAction
      ? 'user_action_required'
      : view.truncated
        ? 'observation_truncated'
        : visibleText && !text.includes(visibleText)
          ? 'expected_text_missing'
          : undefined);
  if (!imageOnly || reason) {
    const available =
      Math.floor((2 * 1024 * 1024) / count) - Buffer.byteLength(JSON.stringify(item)) - 180;
    item.text = snapshotTextPrefix(text, Math.min(64 * 1024, available));
  }
  if (view.truncated || (item.text !== undefined && item.text !== text)) item.truncated = true;
  return reason;
}
