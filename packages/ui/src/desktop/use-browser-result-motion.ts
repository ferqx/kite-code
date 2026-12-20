import { useLayoutEffect, useRef } from 'react';

export function useBrowserResultMotion(preview: boolean, result: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  const start = useRef<{
    width: number;
    height: number;
    screenWidth: number;
    offset: number;
  } | null>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    const before = start.current;
    start.current = null;
    if (!preview && !(result && before)) return;
    const view = card?.ownerDocument.defaultView;
    const screen = card?.querySelector<HTMLElement>('.browser-task-screen');
    const details = card?.querySelector<HTMLElement>('.browser-task-details');
    if (
      !card ||
      !view?.ResizeObserver ||
      !screen ||
      !details ||
      !card.animate ||
      view.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return;

    // Only a laid-out preview can start a transition. Restored cards mount at their final size.
    if (preview) {
      const observer = new view.ResizeObserver(() => {
        const box = card.getBoundingClientRect();
        const image = screen.getBoundingClientRect();
        start.current =
          image.width && image.height
            ? {
                width: box.width,
                height: box.height,
                screenWidth: image.width,
                offset: image.top + image.height / 2 - box.top - box.height / 2,
              }
            : null;
      });
      observer.observe(card);
      return () => observer.disconnect();
    }
    if (!result || !before || card.ownerDocument.hidden) return;
    const box = card.getBoundingClientRect();
    const image = screen.getBoundingClientRect();
    if (!image.width || before.height <= box.height || before.screenWidth <= image.width) return;
    const scale = before.screenWidth / image.width;
    const timing = { duration: 260, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' };
    const animations = [
      card.animate(
        [
          {
            width: `${before.width}px`,
            height: `${before.height}px`,
            padding: '12px',
            borderRadius: '16px',
          },
          {
            width: `${box.width}px`,
            height: `${box.height}px`,
            padding: '8px',
            borderRadius: '10px',
          },
        ],
        timing,
      ),
      screen.animate(
        [
          {
            transform: `translateY(${before.offset}px) scale(${scale})`,
            borderRadius: `${12 / scale}px`,
          },
          { transform: 'none', borderRadius: '6px' },
        ],
        timing,
      ),
      details.animate(
        [
          { opacity: 0, transform: 'translateX(24px)' },
          { opacity: 1, transform: 'none' },
        ],
        { delay: 120, duration: 140, easing: 'ease-out', fill: 'backwards' },
      ),
    ];
    return () => {
      for (const animation of animations) animation.cancel();
    };
  }, [preview, result]);
  return ref;
}
