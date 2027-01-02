import { type CSSProperties, type PointerEvent, useEffect, useRef, useState } from 'react';
import { Slider } from './components/ui/slider';
import { displayText, useTranslation } from './i18n';
import { kiteMark } from './kite-mark';

export const effortNames = () => [
  displayText('activity', 'low'),
  displayText('activity', 'medium'),
  displayText('activity', 'high'),
  displayText('activity', 'extraHigh'),
  'Max',
  'Ultar',
];
const allPositions = [0, 1, 2, 3, 4, 5];
const particleCount = 10;

// Hold near the tick, then blend back to the pointer before the next midpoint.
function magnetize(fraction: number, tick: number, distance: number) {
  if (distance >= 1) return fraction;
  const t = Math.max(0, (distance - 0.4) / 0.6);
  return tick + (fraction - tick) * t * t * (3 - 2 * t);
}

// Interleave the stars so each phase covers the rail. Only the seven layers animate.
const glints = (
  <span className="gem-glints" aria-hidden="true">
    {Array.from({ length: 7 }, (_, phase) => (
      <span key={phase} style={{ '--pause': `${-((phase * 13) % 23) * 300}ms` } as CSSProperties}>
        {Array.from({ length: 6 }, (_, row) => {
          const index = phase + row * 7;
          const star = index % 8 === 0;
          return (
            <i
              key={index}
              data-star={star || undefined}
              style={
                {
                  left: `${3 + ((index * 37 + 8) % 94)}%`,
                  top: `${13 + ((index * 31 + 9) % 74)}%`,
                  '--size': `${star ? 4 : 0.72 + (index % 4) * 0.31}px`,
                } as CSSProperties
              }
            />
          );
        })}
      </span>
    ))}
  </span>
);

export function GemSlider({
  value,
  valueText,
  onValueChange,
  allowedValues = allPositions,
  disabled,
}: {
  value?: number;
  valueText: string;
  onValueChange: (value: number) => void;
  allowedValues?: readonly number[];
  disabled?: boolean;
}) {
  const uiText = useTranslation('activity');

  const hasSelection = value !== undefined && allowedValues.includes(value);
  const displayValue = hasSelection ? value : allowedValues[0]!;
  const position = allowedValues.indexOf(displayValue);
  const steps = allowedValues.length - 1;
  const drag = useRef<{
    id: number;
    origin: number;
    travel: number;
    index?: number;
    snapped?: number;
    thumb: HTMLElement;
  } | null>(null);
  const rebound = useRef<Animation | undefined>(undefined);
  const [release, setRelease] = useState(0);
  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!motion) return;
    const stopRelease = () => {
      rebound.current?.cancel();
      setRelease(0);
    };
    motion.addEventListener('change', stopRelease);
    return () => motion.removeEventListener('change', stopRelease);
  }, []);

  function playRebound(thumb: HTMLElement) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    rebound.current?.cancel();
    // Scale independently of hover and drag transforms, keeping the center on the tick.
    rebound.current = thumb.animate?.(
      [
        { scale: '1', easing: 'ease-out' },
        { scale: '0.89 1.065', offset: 0.32, easing: 'ease-in-out' },
        { scale: '1.085 0.95', offset: 0.65, easing: 'ease-in-out' },
        { scale: '1' },
      ],
      { duration: 180 },
    );
  }

  function followPointer(event: PointerEvent<HTMLSpanElement>) {
    // Radix rounds pointer input across the full rail. Use the distance between
    // the end ticks instead, and only update the model when crossing a midpoint.
    event.preventDefault();
    const active = drag.current;
    if (active?.id !== event.pointerId || disabled) return;
    const offset = Math.max(0, Math.min(active.travel, event.clientX - active.origin));
    const fraction = offset / active.travel;
    const next = Math.round(fraction * steps);
    const tick = next / Math.max(1, steps);
    const radius = Math.min(10, active.travel / steps / 4);
    const distance = Math.abs(offset - tick * active.travel) / radius;
    const visual = magnetize(fraction, tick, distance);
    event.currentTarget.style.setProperty('--gem-drag', String(visual));
    // Re-arm only after leaving the attraction zone, not on small movements at its center.
    if (distance >= 1 || active.snapped !== next) active.snapped = undefined;
    if ((visual === tick || event.type === 'pointerup') && active.snapped !== next) {
      active.snapped = next;
      playRebound(active.thumb);
    }
    if (next !== (active.index ?? 0)) {
      active.index = next;
      onValueChange(allowedValues[next]!);
    }
  }

  function endDrag(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.id !== event.pointerId) return;
    if (event.type !== 'pointerup') rebound.current?.cancel();
    drag.current = null;
    event.currentTarget.style.removeProperty('--gem-drag');
  }

  return (
    <Slider
      className="gem-slider"
      disabled={disabled}
      style={
        {
          '--gem-stop': position / Math.max(1, steps),
          '--gem-twinkle-time': `${3500 - displayValue * 420}ms`,
        } as CSSProperties
      }
      data-maximum={hasSelection && position === steps}
      data-unselected={!hasSelection || undefined}
      value={[position]}
      onValueChange={([next]) => {
        if (next === undefined || allowedValues[next] === undefined) return;
        // A keyboard step supersedes the previous drag's snap and particle animation.
        if (release) {
          rebound.current?.cancel();
          setRelease(0);
        }
        onValueChange(allowedValues[next]);
      }}
      onKeyDown={(event) => {
        // Radix omits changes that stay at the first position; an explicit choice
        // must still replace a legacy configured value outside the six positions.
        if (
          !disabled &&
          !hasSelection &&
          ['Home', 'ArrowLeft', 'ArrowDown', 'PageDown'].includes(event.key)
        )
          onValueChange(displayValue);
      }}
      onPointerDown={(event) => {
        event.preventDefault();
        if (disabled || event.button !== 0 || drag.current) return;
        const rail = event.currentTarget;
        const thumb = rail.querySelector<HTMLElement>('[role="slider"]')!;
        const { left, width } = rail.getBoundingClientRect();
        const size = thumb.offsetWidth;
        const travel = width - size;
        if (travel <= 0) return;
        // Preserve the grab point, including when catching a thumb still snapping into place.
        let origin = left + size / 2;
        if (event.target === thumb) {
          const bounds = thumb.getBoundingClientRect();
          origin += event.clientX - (bounds.left + bounds.width / 2);
        }
        rebound.current?.cancel();
        drag.current = {
          id: event.pointerId,
          thumb,
          snapped: hasSelection ? position : undefined,
          origin,
          travel,
          index: hasSelection ? position : undefined,
        };
        rail.setPointerCapture(event.pointerId);
        thumb.focus({ preventScroll: true });
        setRelease(0);
        followPointer(event);
      }}
      onPointerMove={followPointer}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        followPointer(event);
        if (!disabled && drag.current.index === undefined) onValueChange(displayValue);
        endDrag(event);
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
          setRelease((previous) => previous + 1);
      }}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      min={0}
      max={steps}
      step={1}
      aria-label={uiText('reasoningEffort')}
      aria-valuetext={valueText}
      rangeContent={
        <>
          <svg
            className="gem-facets"
            viewBox="0 0 308 24"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              fill="#effbff"
              opacity=".08"
              d="M0 0H46L29 24H0ZM85 0H126L109 24H68ZM175 0H221L204 24H158ZM269 0H308V24H252Z"
            />
            <path
              fill="#001676"
              opacity=".135"
              d="M0 0H13L30 24H0ZM29 24 46 0H57L40 24ZM109 24 126 0H138L121 24ZM204 24 221 0H232L215 24ZM292 24 308 1V24Z"
            />
            <path
              fill="#efffff"
              opacity=".13"
              d="M13 0H46L29 24ZM57 0H85L68 24ZM85 0H126L114 17ZM138 0H175L165 14ZM175 0H221L204 24ZM232 0H269L252 24ZM269 0H308L295 19Z"
            />
            <path
              fill="#021875"
              opacity=".15"
              d="M0 24 19 9 29 24ZM40 24 57 0 75 24ZM68 24 78 10 109 24ZM121 24 138 0 156 24ZM158 24 165 14 204 24ZM215 24 232 0 249 24ZM252 24 260 13 292 24Z"
            />
            <path
              fill="#edfcff"
              opacity=".115"
              d="M19 9 29 24H2ZM57 0 68 24H75ZM78 10 109 24H84ZM138 0 149 24H156ZM165 14 204 24H172ZM232 0 243 24H249ZM260 13 292 24H268Z"
            />
          </svg>
          {glints}
        </>
      }
      trackContent={
        <span className="gem-ticks" aria-hidden="true">
          {allowedValues.map((value, index) => (
            <i
              key={value}
              data-passed={hasSelection && index <= position}
              data-current={hasSelection && index === position}
            />
          ))}
        </span>
      }
      thumbContent={
        <>
          {hasSelection && (
            <svg className="gem-kite" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path className="gem-kite-wing" d={kiteMark.wing} fillOpacity=".74" />
              <path className="gem-kite-fold" d={kiteMark.fold} fillOpacity=".57" />
              <path className="gem-kite-base" d={kiteMark.base} fillOpacity=".97" />
              <path className="gem-kite-diagonal" d={kiteMark.diagonal} />
            </svg>
          )}
          {release > 0 && (
            <span key={release} className="gem-release" aria-hidden="true">
              {Array.from({ length: particleCount }, (_, index) => {
                const angle = ((index + 0.12) / particleCount) * Math.PI * 2;
                return (
                  <i
                    key={index}
                    className="gem-release-particle"
                    style={
                      {
                        '--x': Math.cos(angle),
                        '--y': Math.sin(angle),
                        '--distance': `${32 + (index % 4) * 3}px`,
                        '--delay': `${index * 4}ms`,
                      } as CSSProperties
                    }
                    onAnimationEnd={index === particleCount - 1 ? () => setRelease(0) : undefined}
                  />
                );
              })}
            </span>
          )}
        </>
      }
    />
  );
}
