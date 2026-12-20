import { type RefObject, useLayoutEffect, useState } from 'react';

/** Resume resizing when the section transitions settle, including cancelled transitions. */
export function useDockSectionMotion(container: RefObject<HTMLElement | null>) {
  const [revision, setRevision] = useState(0);
  useLayoutEffect(() => {
    if (!revision) return;
    let current = true;
    const frame = requestAnimationFrame(() => {
      const transitions = (container.current?.getAnimations?.({ subtree: true }) ?? []).filter(
        (animation) =>
          'transitionProperty' in animation &&
          (animation.transitionProperty === 'flex-grow' ||
            animation.transitionProperty === 'flex-basis' ||
            animation.transitionProperty === 'opacity'),
      );
      void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
        if (current) setRevision(0);
      });
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [container, revision]);
  return {
    animating: revision !== 0,
    start: () => setRevision((previous) => previous + 1),
  };
}
