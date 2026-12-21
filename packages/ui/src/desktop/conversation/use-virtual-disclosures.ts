import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';

const scroller = '[data-slot="scroll-area-viewport"], .reasoning-text, .tool-detail';
const layoutRow = '[data-conversation-layout-row]';
type Offset = { top: number; left: number };

// Number repeated viewports inside their own disclosure. Cache the key so
// scrolling a long tool result does not walk its siblings on every event.
function indexViewports(row: HTMLElement, ids: WeakMap<HTMLElement, string>) {
  const counts = new Map<string, number>();
  const nodes = row.querySelectorAll<HTMLElement>(scroller);
  for (const node of nodes) {
    const owner = node.closest<HTMLElement>('[data-disclosure-id]');
    const key = JSON.stringify([owner?.dataset.disclosureId, node.className]);
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    ids.set(node, `${key}:${index}`);
  }
  return nodes;
}

export function useVirtualDisclosures(
  viewport: RefObject<HTMLElement | null>,
  enabled: boolean,
  keys: readonly string[],
) {
  const ids = useRef(new WeakMap<HTMLElement, string>());
  const saved = useRef(new Map<string, Map<string, Offset>>());
  const [moving, setMoving] = useState<readonly string[]>([]);
  useLayoutEffect(() => {
    if (!enabled || !saved.current.size) return;
    const retained = new Set(keys);
    for (const key of saved.current.keys()) if (!retained.has(key)) saved.current.delete(key);
  }, [keys, enabled]);
  useLayoutEffect(() => {
    const root = viewport.current;
    if (!enabled || !root) return;

    const pending = new Map<string, number>();
    let active = true;
    const remember = (event: Event) => {
      const node = event.target as HTMLElement;
      if (node === root || !node.matches?.(scroller)) return;
      const row = node.closest<HTMLElement>(layoutRow);
      const key = row?.dataset.conversationLayoutRow;
      if (!key || !row) return;
      const positions = saved.current.get(key) ?? new Map<string, Offset>();
      if (!ids.current.has(node)) indexViewports(row, ids.current);
      const id = ids.current.get(node)!;
      positions.set(id, { top: node.scrollTop, left: node.scrollLeft });
      saved.current.set(key, positions);
    };
    const transition = (event: TransitionEvent) => {
      const node = event.target as HTMLElement;
      if (
        event.propertyName !== 'grid-template-rows' ||
        !node.classList.contains('collapsible-motion-reveal')
      )
        return;
      const key = node.closest<HTMLElement>(layoutRow)?.dataset.conversationLayoutRow;
      const motion = node
        .getAnimations?.()
        .find((a) => 'transitionProperty' in a && a.transitionProperty === event.propertyName);
      if (!key || !motion) return;
      pending.set(key, (pending.get(key) ?? 0) + 1);
      if (pending.get(key) === 1) setMoving([...pending.keys()]);
      // Cancellation (including removal during a rescan) can skip the bubbling end event.
      const finish = () => {
        if (!active) return;
        const count = pending.get(key)!;
        if (count > 1) pending.set(key, count - 1);
        else {
          pending.delete(key);
          setMoving([...pending.keys()]);
        }
      };
      void motion.finished.then(finish, finish);
    };
    root.addEventListener('scroll', remember, true);
    root.addEventListener('transitionrun', transition);
    return () => {
      active = false;
      root.removeEventListener('scroll', remember, true);
      root.removeEventListener('transitionrun', transition);
      if (pending.size) setMoving([]);
    };
  }, [enabled, viewport]);
  const restore = useCallback((row: HTMLElement) => {
    const key = row.dataset.conversationLayoutRow;
    const positions = key && saved.current.get(key);
    if (!positions) return;
    // Reasoning or a Shell body can arrive after its row mounts. Watch only
    // this row while a previously scrolled detail is still missing.
    const remaining = new Map(positions);
    const apply = () => {
      for (const node of indexViewports(row, ids.current)) {
        const id = ids.current.get(node)!;
        const offset = remaining.get(id);
        if (!offset) continue;
        if (positions.get(id) === offset) {
          node.scrollLeft = offset.left;
          node.scrollTop = offset.top;
          if (node.scrollTop !== offset.top || node.scrollLeft !== offset.left) continue;
        }
        remaining.delete(id);
      }
    };
    apply();
    const Observer = row.ownerDocument.defaultView?.MutationObserver;
    if (!remaining.size || !Observer) return;
    const observer = new Observer(() => {
      apply();
      if (!remaining.size) observer.disconnect();
    });
    observer.observe(row, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  return { moving, restore };
}
