import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useConversationResourceRetention } from '../conversation-activity';
import { browserControlIcon } from './browser-control-icon';
import type { SessionBrowserPreview } from './SessionTabs';

type ReadFrame = () => Promise<SessionBrowserPreview | null>;
type PreviewFrame = SessionBrowserPreview & { focusY: number };

export function BrowserTaskPreview({
  readFrame,
  active,
  live,
  released,
  archived,
}: {
  readFrame?: ReadFrame;
  active: boolean;
  live: boolean;
  released: boolean;
  archived?: boolean;
}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const [sample, setSample] = useState<PreviewFrame>();
  const finalFrame = useRef(false);
  const retention = useConversationResourceRetention();
  const unregister = useRef<(() => void) | undefined>(undefined);
  const hasFrame = !!sample;
  // Charge one decoded surface and its bounded JPEG to the conversation's
  // existing budget. Pausing an Activity disconnects effects but keeps the DOM.
  useLayoutEffect(() => {
    if (!hasFrame || !retention) return;
    unregister.current ??= retention.retain({
      bytes: 768 * 432 * 4 + 96 * 1024 * 2,
      release() {
        finalFrame.current = false;
        setSample(undefined);
      },
    });
    return () => {
      if (retention.isPaused()) return;
      unregister.current?.();
      unregister.current = undefined;
    };
  }, [hasFrame, retention]);
  // Keep fast image changes inside this viewport. Neither the tab inventory nor
  // the conversation should be rebuilt for each frame.
  useEffect(() => {
    const element = viewport.current;
    if (!released) finalFrame.current = false;
    if (!element || !active || !readFrame || finalFrame.current) return;
    const doc = element.ownerDocument;
    const Observer = doc.defaultView?.IntersectionObserver;
    let visible = !Observer;
    let disposed = false;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => !disposed && visible && !doc.hidden && element.isConnected;
    const refresh = async () => {
      clearTimeout(timer);
      if (pending || finalFrame.current || !current()) return;
      pending = true;
      try {
        const frame = await readFrame();
        if (!current() || !frame) return;
        if (released) finalFrame.current = true;
        setSample((old) => {
          if (
            old?.jpeg === frame.jpeg &&
            old.cursor?.x === frame.cursor?.x &&
            old.cursor?.y === frame.cursor?.y &&
            old.cursor?.phase === frame.cursor?.phase
          )
            return old;
          // A released frame has no pointer. Keep the last framing for this
          // document so removing the pointer does not move the page.
          return { ...frame, focusY: frame.cursor?.y ?? old?.focusY ?? 0.5 };
        });
      } catch {
        // A missing surface or retired selection does not change the tool result.
      } finally {
        pending = false;
        if (live && current()) timer = setTimeout(refresh, 280);
      }
    };
    const observer =
      Observer &&
      new Observer(([entry]) => {
        visible = !!entry?.isIntersecting;
        void refresh();
      });
    observer?.observe(element);
    doc.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', refresh);
    };
  }, [active, readFrame, live, released]);

  // The component key owns the task and document. A fresh IPC reader belongs
  // to the new selection and does not invalidate these already-displayed pixels.
  const frame = readFrame || archived ? sample : undefined;
  if (archived && !frame) return <BrowserTaskPlaceholder />;
  const cursor = live && frame?.cursor;
  // Align the same point in the full frame and the space between the bars.
  // The pointer moves with the original pixels, even in a narrow column.
  const focus = `${(frame?.focusY ?? 0.5) * 100}%`;
  return (
    <span
      ref={viewport}
      className="browser-task-viewport"
      aria-hidden="true"
      style={{ top: focus, transform: `translateY(-${focus})` }}
    >
      {frame ? (
        <img src={`data:image/jpeg;base64,${frame.jpeg}`} alt="" draggable={false} />
      ) : (
        <HugeiconsIcon icon={browserControlIcon} size={36} />
      )}
      {cursor && (
        <span
          className="browser-task-pointer"
          data-phase={cursor.phase}
          style={{ left: `${cursor.x * 100}%`, top: `${cursor.y * 100}%` }}
        >
          <svg
            className="browser-task-pointer-shape"
            aria-hidden="true"
            width="18"
            height="22"
            viewBox="0 0 18 22"
            fill="currentColor"
            stroke="white"
            strokeWidth="1.5"
            strokeLinejoin="round"
          >
            {cursor.phase === 'type' ? (
              <path d="M5 2h8M9 2v18M5 20h8" fill="none" stroke="currentColor" strokeWidth="2.5" />
            ) : (
              <path d="M1 1 16.5 12.5 9.5 13.6 6.4 20Z" />
            )}
          </svg>
        </span>
      )}
    </span>
  );
}

/** Decorative scenery for history without any page pixels or network requests. */
function BrowserTaskPlaceholder() {
  return (
    <svg
      className="browser-task-placeholder"
      aria-hidden="true"
      viewBox="0 0 340 132"
      preserveAspectRatio="xMidYMid slice"
    >
      <circle cx="208" cy="49" r="14" fill="var(--sun)" />
      <g fill="currentColor">
        <path
          opacity=".23"
          d="M0 72 35 55 66 63 112 39Q117 36 123 39L158 58 171 54 201 67 250 49 278 55 320 33 340 40V89H0Z"
        />
        <path
          opacity=".38"
          d="M0 48C33 44 61 69 86 65S119 53 139 58L197 78Q237 61 276 57L340 30V89H0Z"
        />
        <path
          opacity=".65"
          d="M0 48Q24 52 55 65T128 78L160 86H0ZM340 49Q308 48 271 68T191 86H340Z"
        />
      </g>
      <path fill="var(--water)" d="M0 86H340V132H0Z" />
      <g fill="none" stroke="var(--sun)" strokeLinecap="round">
        <path d="M186 88h38m-26 3h18m-25 4h26m-15 4h8" />
        <path
          opacity=".52"
          d="M144 91h20m67 3h10m-55 8h31m-20 5h7m-94-7h28m22 13h20m-83 8h56m71-6h13"
        />
      </g>
      <g fill="currentColor">
        <path d="M0 73C47 77 56 90 99 93L127 97H0ZM340 73Q297 79 277 90L247 95H340Z" />
        <path d="M39 52 34 65H37L30 75H34L27 85H51L44 75H48L41 65H44ZM57 66 51 78H54L48 88H66L60 78H63ZM304 60 299 71H302L295 83H313L306 71H309Z" />
        <path
          opacity=".8"
          d="M0 117Q23 114 51 119T136 132H0ZM340 104Q312 105 276 114L232 121 194 132H340Z"
        />
      </g>
      <path
        d="M136 29q5 0 7 4 2-4 7-4m6-6q3 0 5 3 1-3 5-3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />
    </svg>
  );
}
