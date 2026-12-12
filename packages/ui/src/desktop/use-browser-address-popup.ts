import { type RefObject, useLayoutEffect, useRef, useState } from 'react';

export type AddressPopup = (
  request:
    | { field: string }
    | {
        field: string;
        x: number;
        y: number;
        width: number;
        height: number;
        entries: readonly string[];
        active: number;
      },
) => Promise<number | null | 'unavailable'>;

/** Keep a single non-activating popup across input, selection and geometry
 * updates. Only the latest reply for this focused field may select a row. */
export function useBrowserAddressPopup(
  input: RefObject<HTMLInputElement | null>,
  field: string,
  host: AddressPopup | undefined,
  entries: readonly string[] | undefined,
  active: number,
  finish: (entry?: string) => void,
) {
  const [fallback, setFallback] = useState(false);
  const present = fallback ? undefined : host;
  const open = !!present && !!entries?.length;
  const done = useRef(finish);
  done.current = finish;

  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      void present({ field }).catch(() => {});
    };
  }, [field, open, present]);

  useLayoutEffect(() => {
    const node = input.current;
    if (!open || !node || node.ownerDocument.activeElement !== node) return;
    let revision = 0;
    let anchor = '';
    const update = () => {
      const { x, y, width, height } = node.getBoundingClientRect();
      if (node.ownerDocument.activeElement !== node || x < 0 || y < 0 || !width || !height) {
        done.current();
        return;
      }
      const key = [x, y, width, height].join(',');
      if (key === anchor) return;
      anchor = key;
      const request = ++revision;
      void present({ field, x, y, width, height, entries, active })
        .catch(() => 'unavailable' as const)
        .then((choice) => {
          if (request !== revision || node.ownerDocument.activeElement !== node) return;
          if (choice === 'unavailable') setFallback(true);
          else done.current(choice === null ? undefined : entries[choice]);
        });
    };
    const outside = (event: Event) => {
      if (event.target !== node) done.current();
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Element && event.target !== node && event.target.contains(node))
        update();
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    window.addEventListener('resize', update);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', scroll, true);
    return () => {
      revision++;
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [active, entries, field, input, open, present]);

  // A window can briefly lose native activation while the field still has
  // DOM focus. Retry the platform picker on the next focus, not mid-edit.
  return { native: !!present, open, reset: () => setFallback(false) };
}
