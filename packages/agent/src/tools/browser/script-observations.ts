import type { Json } from '../../extensions';
import { roleText, scopedSnapshotLines, snapshotTextPrefix } from './snapshot-text';

export type ObservationTree = {
  scope?: { role: string; name?: string };
  depth?: number;
  compact?: boolean;
};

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
  options: ObservationTree = {},
) {
  const rows = view.snapshot.split('\n');
  const { scope, depth, compact } = options;
  const scoped = scope ? scopedSnapshotLines(rows, scope.role, scope.name) : rows;
  const selected =
    typeof scoped === 'string'
      ? []
      : scoped.filter((line) => depth === undefined || line.search(/\S/) <= depth * 2);
  const visible = roleText(selected.join('\n'), 'statictext').join('\n');
  // Tree comparisons use the checked snapshot and discard all live element aliases.
  const text =
    compact !== undefined || depth !== undefined
      ? selected
          .filter((line) => !compact || line.includes('"') || line.includes('[ref='))
          .map((line) => line.replace(/ \[(?:ref|unavailable)=[^\]]+\]/g, ''))
          .join('\n')
      : visible;
  if (view.userAction) item.userAction = view.userAction;
  const reason =
    prior ??
    (view.userAction
      ? 'user_action_required'
      : view.truncated
        ? 'observation_truncated'
        : typeof scoped === 'string'
          ? 'browser_locator_' + scoped
          : visibleText && !visible.includes(visibleText)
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
