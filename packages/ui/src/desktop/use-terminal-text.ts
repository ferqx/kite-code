import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

function hasSelection(node: HTMLElement | null) {
  const selection = node?.ownerDocument.getSelection();
  return !!(
    node &&
    selection?.rangeCount &&
    !selection.isCollapsed &&
    selection.getRangeAt(0).intersectsNode(node)
  );
}

/** Render the latest output once the user finishes selecting text to copy. */
export function useTerminalText<T>(root: RefObject<HTMLElement | null>, value: T): T {
  const latest = useRef(value);
  const [visible, setVisible] = useState(() => value);

  useLayoutEffect(() => {
    latest.current = value;
    if (!hasSelection(root.current)) setVisible(() => value);
  }, [root, value]);

  useEffect(() => {
    const document = root.current?.ownerDocument ?? window.document;
    const release = () => {
      if (!hasSelection(root.current)) setVisible(() => latest.current);
    };
    document.addEventListener('selectionchange', release);
    return () => document.removeEventListener('selectionchange', release);
  }, [root]);

  return visible;
}
