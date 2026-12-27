import type { OutputFilesPage } from '@kite-ai/client';
import { parseDesktopMarkdown } from '@kite-ai/ui/desktop/markdown';
import { useLayoutEffect, useMemo, useState } from 'react';

type Page = Pick<OutputFilesPage, 'items' | 'nextCursor'>;
type Files = Page['items'];
type Scope = { storeId: string; sessionId: string; runId: string };
type Node = { type: string; children?: Node[]; url?: string };

// Only inline Markdown links in prose are display hints. This code cannot
// resolve a path, open a file, create an output, or change a click target.
function destination(url: string) {
  if (url.length > 4096) return;
  try {
    const decoded = decodeURIComponent(url);
    const path = /^[a-z]:[\\/]/i.test(decoded) ? decoded.replaceAll('\\', '/') : decoded;
    if (!path || path.includes('//') || /[\\?*\p{Cc}\p{Cf}]|#L\d/iu.test(path)) return;
    const target = path.startsWith('./') ? path.slice(2) : path;
    if (target.replace(/^[a-z]:\//i, '').includes(':') || target.split('/').includes('..')) return;
    return target;
  } catch {
    return;
  }
}

function destinations(text: string) {
  const paths = new Set<string>();
  const stack: Node[] = [parseDesktopMarkdown(text)];
  while (stack.length) {
    const node = stack.pop()!;
    if (
      ['blockquote', 'html', 'delete', 'code', 'inlineCode', 'image', 'definition'].includes(
        node.type,
      )
    )
      continue;
    if (node.type === 'link' && node.url) {
      const path = destination(node.url);
      if (path) paths.add(path);
      if (paths.size > 100) return [];
    } else if (node.children) {
      for (let i = node.children.length - 1; i >= 0; --i) stack.push(node.children[i]!);
    }
  }
  return [...paths];
}

async function replyKey(scope: Scope, path: string) {
  const source = JSON.stringify([scope.storeId, scope.sessionId, path]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function eligible(scope: Scope, text: string, page: Page) {
  return (
    !page.nextCursor &&
    text.length <= 65536 &&
    text.includes('](') &&
    page.items.every(
      (file) =>
        file.storeId === scope.storeId &&
        file.sessionId === scope.sessionId &&
        file.ownerRunId === scope.runId,
    ) &&
    page.items.some((file) => file.locator.kind === 'delivery' && file.replyKeys?.length === 2)
  );
}

async function replyDestinations(scope: Scope, text: string) {
  try {
    return await Promise.all(destinations(text).map((path) => replyKey(scope, path)));
  } catch {
    return [];
  }
}

function order(items: Files, keys: string[]) {
  const unique = new Map<string, Files[number] | null>();
  for (const file of items) {
    if (file.locator.kind !== 'delivery' || file.replyKeys?.length !== 2) continue;
    for (const key of file.replyKeys) unique.set(key, unique.has(key) ? null : file);
  }
  const matched = new Set<Files[number]>();
  for (const key of keys) {
    const file = unique.get(key);
    if (file) matched.add(file);
  }
  if (!matched.size) return items;
  return [...matched, ...items.filter((file) => !matched.has(file))];
}

/** Order an entire Run page only. Paginated data cannot prove uniqueness. */
export async function replyFiles(scope: Scope, text: string, page: Page): Promise<Files> {
  if (!eligible(scope, text, page)) return page.items;
  return order(page.items, await replyDestinations(scope, text));
}

export function useReplyFiles(
  { storeId, sessionId, runId, finalReplyText }: Partial<Scope> & { finalReplyText?: string },
  page: Page | undefined,
) {
  // Retain only the link order, never an earlier page of files. A new collector
  // revision, a removal or a permission change takes effect on this render.
  const [saved, save] = useState<Scope & { text: string; keys: string[] }>();
  const linked = !!(
    page &&
    storeId &&
    sessionId &&
    runId &&
    finalReplyText &&
    eligible({ storeId, sessionId, runId }, finalReplyText, page)
  );
  const keys =
    saved &&
    saved.storeId === storeId &&
    saved.sessionId === sessionId &&
    saved.runId === runId &&
    saved.text === finalReplyText
      ? saved.keys
      : undefined;
  useLayoutEffect(() => {
    if (!linked || keys || !storeId || !sessionId || !runId || !finalReplyText) return;
    let active = true;
    const scope = { storeId, sessionId, runId };
    void replyDestinations(scope, finalReplyText).then((keys) => {
      if (active) save({ ...scope, text: finalReplyText, keys });
    });
    return () => {
      active = false;
    };
  }, [linked, keys, storeId, sessionId, runId, finalReplyText]);
  // Do not paint the collection order for a frame before the hashes resolve.
  return useMemo(
    () =>
      !page
        ? []
        : !linked || page.items.length < 2
          ? page.items
          : keys
            ? order(page.items, keys)
            : [],
    [linked, page, keys],
  );
}
