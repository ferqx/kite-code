import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

const observers = new WeakMap<
  Element,
  { observer: IntersectionObserver; pending: Map<Element, () => void> }
>();
function observeSection(node: HTMLDivElement, admit: () => void) {
  const root = node.closest('.conversation-viewport');
  const Observer = node.ownerDocument.defaultView?.IntersectionObserver;
  if (!root || !Observer) {
    admit();
    return;
  }
  let current = observers.get(root);
  if (!current) {
    const pending = new Map<Element, () => void>();
    const observer = new Observer(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting && entry.target.isConnected) pending.get(entry.target)?.();
      },
      { root, rootMargin: '240px 0px' },
    );
    current = { observer, pending };
    observers.set(root, current);
  }
  const { observer, pending } = current;
  pending.set(node, admit);
  observer.observe(node);
  return () => {
    pending.delete(node);
    observer.unobserve(node);
    if (!pending.size) {
      observer.disconnect();
      observers.delete(root);
    }
  };
}

// One turn can span hundreds of screens. Defer only its untouched, independent
// sections. Once a section has been mounted, scrolling never resets a disclosure.
export function HistorySection({ defer, render }: { defer: boolean; render: () => ReactNode }) {
  const marker = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState(!defer);
  if (!defer && !visited) setVisited(true);
  useLayoutEffect(() => {
    const node = marker.current;
    if (visited || !node) return;
    return observeSection(node, () => setVisited(true));
  }, [visited]);
  return visited ? (
    render()
  ) : (
    <div
      ref={marker}
      aria-hidden="true"
      data-history-section-pending=""
      style={{ height: '2rem' }}
    />
  );
}
