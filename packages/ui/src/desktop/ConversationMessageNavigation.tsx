import { type KeyboardEvent, memo, useLayoutEffect, useRef } from 'react';
import { NativeButton } from './components/ui/button';
import { ScrollArea } from './components/ui/scroll-area';
import { useTranslation } from './i18n';

export type ConversationMessageMarker = { key: string; preview: string };

export function conversationMessageNavigationTop(viewport: HTMLElement) {
  const padding = viewport.ownerDocument.defaultView?.getComputedStyle(viewport).scrollPaddingTop;
  return viewport.getBoundingClientRect().top + (Number.parseFloat(padding ?? '') || 0) + 12;
}

export function currentConversationMessage(
  targets: readonly HTMLElement[],
  viewport: HTMLElement,
  following: boolean,
) {
  if (!targets.length) return undefined;
  if (following) return targets.at(-1)?.dataset.conversationMessageMarker;
  const top = conversationMessageNavigationTop(viewport);
  let start = 0;
  let end = targets.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (targets[middle]!.getBoundingClientRect().top <= top + 1) start = middle + 1;
    else end = middle;
  }
  return targets[Math.max(0, start - 1)]?.dataset.conversationMessageMarker;
}

function revealMarker(list: HTMLElement, marker: HTMLElement) {
  const top = marker.offsetTop;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + marker.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = top + marker.offsetHeight - list.clientHeight;
}

function navigateMarkers(event: KeyboardEvent<HTMLButtonElement>) {
  const button = event.currentTarget;
  const list = button.parentElement;
  if (!list) return;
  const target =
    event.key === 'ArrowUp'
      ? button.previousElementSibling
      : event.key === 'ArrowDown'
        ? button.nextElementSibling
        : event.key === 'Home'
          ? list.firstElementChild
          : event.key === 'End'
            ? list.lastElementChild
            : null;
  if (!(target instanceof HTMLButtonElement)) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  revealMarker(list, target);
}

export const ConversationMessageNavigation = memo(function ConversationMessageNavigation({
  markers,
  activeKey,
  onJump,
}: {
  markers: readonly ConversationMessageMarker[];
  activeKey?: string;
  onJump: (key: string) => void;
}) {
  const uiText = useTranslation('activity');

  const listRef = useRef<HTMLDivElement>(null);
  const activeIndex = markers.findIndex(({ key }) => key === activeKey);
  const markerCount = markers.length;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || markerCount === 0) return;
    const reveal = () => {
      const marker = list.children[activeIndex];
      const focus = list.ownerDocument.activeElement;
      const visibleMarker =
        focus?.parentElement === list && focus.matches(':focus-visible') ? focus : marker;
      if (visibleMarker instanceof HTMLElement && list.clientHeight > 0)
        revealMarker(list, visibleMarker);
    };
    if (typeof ResizeObserver === 'undefined') {
      reveal();
      return;
    }
    let previousHeight: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry?.contentRect.height;
      if (height === previousHeight) return;
      previousHeight = height;
      reveal();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeIndex, markerCount]);
  return (
    <nav className="conversation-message-navigation" aria-label={uiText('messageNavigation')}>
      <ScrollArea
        nativeScrollbars
        fade="y"
        className="conversation-marker-scroll-area"
        viewportRef={listRef}
        viewportClassName="conversation-marker-list"
      >
        {markers.map(({ key, preview }, index) => {
          const active = index === activeIndex;
          const label = uiText('loadedUserMessage', [index + 1, preview ? ` · ${preview}` : '']);
          return (
            <NativeButton
              key={key}
              type="button"
              aria-label={label}
              aria-current={active ? 'location' : undefined}
              tabIndex={index === Math.max(0, activeIndex) ? 0 : -1}
              title={label}
              onKeyDown={navigateMarkers}
              onClick={() => onJump(key)}
            />
          );
        })}
      </ScrollArea>
    </nav>
  );
});
