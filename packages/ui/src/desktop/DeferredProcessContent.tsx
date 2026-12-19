import {
  type ComponentProps,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

const PREHEAT_DWELL_MS = 150;
const preheatIntents = new WeakMap<
  HTMLButtonElement,
  { pointer: boolean; focus: boolean; timer: ReturnType<typeof setTimeout> }
>();

/** Speculate on pure presentation work without creating the detail's component or DOM. */
export function deferredProcessPreheat(prepare: (() => void) | undefined) {
  if (!prepare) return;
  const update = (button: HTMLButtonElement, kind: 'pointer' | 'focus', active: boolean) => {
    const intent = preheatIntents.get(button);
    if (intent) {
      intent[kind] = active;
      if (!intent.pointer && !intent.focus) {
        clearTimeout(intent.timer);
        preheatIntents.delete(button);
      }
      return;
    }
    if (!active) return;
    preheatIntents.set(button, {
      pointer: kind === 'pointer',
      focus: kind === 'focus',
      timer: setTimeout(() => {
        preheatIntents.delete(button);
        if (
          button.isConnected &&
          button.getAttribute('aria-expanded') === 'false' &&
          !button.closest('[inert], [hidden]')
        )
          prepare();
      }, PREHEAT_DWELL_MS),
    });
  };
  return {
    onPointerEnter: ({ currentTarget, pointerType }: PointerEvent<HTMLButtonElement>) => {
      if (pointerType !== 'touch') update(currentTarget, 'pointer', true);
    },
    onPointerLeave: ({ currentTarget }: PointerEvent<HTMLButtonElement>) =>
      update(currentTarget, 'pointer', false),
    onFocus: ({ currentTarget }: FocusEvent<HTMLButtonElement>) => {
      if (currentTarget.matches(':focus-visible')) update(currentTarget, 'focus', true);
    },
    onBlur: ({ currentTarget }: FocusEvent<HTMLButtonElement>) =>
      update(currentTarget, 'focus', false),
  };
}

function DeferredProcessBody({ render }: { render: () => ReactNode }) {
  return render();
}

/** Do not project cold closed details; keep current facts through the normal exit lifecycle. */
export function DeferredProcessContent({
  open,
  render,
  trace,
  staticLayout = false,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children' | 'ref'> & {
  /** Inline content is visible before a separate group disclosure exists. */
  open: boolean | 'inline';
  render: () => ReactNode;
  trace?: true;
  /** Project current content at its natural size, without enter/exit height motion. */
  staticLayout?: boolean;
}) {
  const expanded = open !== false;
  const panel = useRef<HTMLDivElement>(null);
  // An inline step can become a closed group. Only an opened disclosure
  // should retain its details for the exit animation.
  const [visited, setVisited] = useState(open === true);
  const [showBody, setShowBody] = useState(expanded);
  if (open === true && !visited) setVisited(true);
  if (expanded && !showBody) setShowBody(true);
  useLayoutEffect(() => {
    if (staticLayout || expanded || !visited || !showBody) return;
    // Opening and restoring do not need a style or size read. Only an actual
    // exit animation can keep the closing descendants mounted.
    const exits = panel.current
      ?.getAnimations?.()
      .filter(
        (animation) =>
          'animationName' in animation && animation.animationName === 'collapsible-motion-collapse',
      );
    if (!exits?.length) {
      setShowBody(false);
      return;
    }
    let closing = true;
    void Promise.allSettled(exits.map((animation) => animation.finished)).then(() => {
      if (closing) setShowBody(false);
    });
    return () => {
      closing = false;
    };
  }, [expanded, staticLayout, visited, showBody]);
  if (open === false && !visited) return null;
  const visibleBody = staticLayout ? expanded : showBody;
  return (
    <div
      {...props}
      ref={panel}
      data-slot={trace ? 'trace-collapsible-content' : undefined}
      data-state={expanded ? 'open' : 'closed'}
      data-static-disclosure={staticLayout || undefined}
      className={['collapsible-motion-content', trace && 'min-w-0', className]
        .filter(Boolean)
        .join(' ')}
      hidden={!visibleBody}
      inert={!expanded || undefined}
    >
      {visibleBody && (
        <div className="collapsible-motion-reveal">
          <div className="collapsible-motion-reveal-inner">
            <DeferredProcessBody render={render} />
          </div>
        </div>
      )}
    </div>
  );
}
