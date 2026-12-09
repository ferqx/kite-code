import {
  type ComponentProps,
  type ComponentType,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  useState,
} from 'react';
import { AnimatedCollapsibleContent } from './components/ui/collapsible';

type ContentProps = ComponentProps<typeof AnimatedCollapsibleContent>;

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
  component: Content = AnimatedCollapsibleContent,
  ...props
}: Omit<ContentProps, 'children' | 'forceMount'> & {
  /** Inline content is visible before a separate group disclosure exists. */
  open: boolean | 'inline';
  render: () => ReactNode;
  component?: ComponentType<ContentProps>;
}) {
  const [visited, setVisited] = useState(open === true);
  if (open === true && !visited) setVisited(true);
  if (open === 'inline' && visited) setVisited(false);
  if (open === false && !visited) return null;
  return (
    <Content {...props}>
      <DeferredProcessBody render={render} />
    </Content>
  );
}
