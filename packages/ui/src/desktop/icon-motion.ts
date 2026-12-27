import { useLayoutEffect, useRef } from 'react';

export const tau = 2 * Math.PI;
export function ramp(t: number, from: number, to: number) {
  const v = Math.min(1, Math.max(0, (t - from) / (to - from)));
  return v * v * (3 - 2 * v);
}
export const pulse = (t: number, start: number, peak: number, end: number) =>
  ramp(t, start, peak) - ramp(t, peak, end);
export const move = (x: number, y: number) => ({ transform: `translate(${x}px,${y}px)` });
export function pose(cx: number, cy: number, angle: number, scale = 1, x = 0, y = 0) {
  return {
    transform: `translate(${cx + x}px,${cy + y}px) rotate(${angle}deg) scale(${scale}) translate(${-cx}px,${-cy}px)`,
  };
}
export const path = (d: string) => ({ d: `path("${d}")` });
export const radius = (r: number) => ({ r: `${r}px` });

// Each pose returns one frame per data-part in the corresponding SVG.
// Sample once per glyph, then let the renderer interpolate on its own timeline.
export type IconPose = (t: number, sine: number, cosine: number) => Keyframe[];
const tracks = new WeakMap<IconPose, Keyframe[][]>();
export function iconMotion(duration: number, sample: IconPose) {
  let parts = tracks.get(sample);
  if (!parts) {
    parts = [];
    const samples = 60;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const frame = sample(t, Math.sin(tau * t), Math.cos(tau * t));
      for (const [index, part] of frame.entries()) {
        parts[index] ??= [];
        parts[index].push(part);
      }
    }
    tracks.set(sample, parts);
  }
  return { duration, parts };
}

export function useIconMotion(motion?: ReturnType<typeof iconMotion>, phase = 0) {
  const { duration, parts } = motion ?? {};
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!parts || !duration || !svg) return;
    const view = svg.ownerDocument.defaultView;
    if (!view?.matchMedia || !svg.animate) return;
    const quiet = view.matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
    const animations: Animation[] = [];
    function stop() {
      for (const animation of animations) animation.cancel();
      animations.length = 0;
    }
    const update = () => {
      stop();
      if (quiet.matches) return;
      svg.querySelectorAll<SVGElement>('[data-part]').forEach((node, index) => {
        const frames = parts[index];
        if (!frames) return;
        const animation = node.animate(frames, { duration, iterations: Infinity });
        // Opening the trace midway must reveal the same frame as its summary.
        animation.startTime = -phase * duration;
        animations.push(animation);
      });
    };
    update();
    quiet.addEventListener('change', update);
    return () => {
      quiet.removeEventListener('change', update);
      stop();
    };
  }, [duration, parts, phase]);
  return ref;
}
