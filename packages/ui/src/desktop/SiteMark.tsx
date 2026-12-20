import { Globe02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useLayoutEffect, useRef } from 'react';
import { isSearchSiteIcon } from './web-search-citations';

export function SiteMark({ pixels, className }: { pixels?: string; className: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!isSearchSiteIcon(pixels) || !canvas.current) return;
    const ctx = canvas.current.getContext('2d');
    if (!ctx) return;
    const data = ctx.createImageData(16, 16);
    data.data.set(Uint8Array.from(atob(pixels), (c) => c.charCodeAt(0)));
    ctx.putImageData(data, 0, 0);
  }, [pixels]);
  return isSearchSiteIcon(pixels) ? (
    <span className={className} aria-hidden="true">
      <canvas ref={canvas} width={16} height={16} />
    </span>
  ) : (
    <HugeiconsIcon icon={Globe02Icon} aria-hidden="true" className={className} />
  );
}
