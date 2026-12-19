import nativeSelectCss from '@kite-ai/ui/desktop/native-select.css' with { type: 'text' };
import type { NativeImageDisplayEdge } from '../src/native-image-display-bridge';
import { imageDisplayToolbarHeight, imageDisplayViewportScript } from './image-display-viewport';
import { isolatedPreviewChromeCss } from './isolated-preview-chrome';
import { nativeText } from './native-copy';
import { nativeLocale } from './native-language-host';

export function imageDisplayReadingEdge(
  bounds: { width: number; height: number },
  scaleFactor: number,
): NativeImageDisplayEdge {
  const pixels = Math.max(bounds.width, bounds.height) * Math.min(4, Math.max(1, scaleFactor));
  return pixels <= 1024 ? 1024 : pixels <= 2048 ? 2048 : 4096;
}

export function imageDisplayDocument(
  image: {
    width: number;
    height: number;
    sourceWidth: number;
    sourceHeight: number;
    animated: boolean;
  },
  hosted = false,
  options?: {
    navigation?: string;
    overview?: string;
    allowRegions?: boolean;
    animateGif?: boolean;
  },
) {
  return `<!doctype html><html lang="${nativeLocale()}" class="kite-file-preview-chrome${hosted ? ' hosted-image' : ''}"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>
${isolatedPreviewChromeCss}
${nativeSelectCss}
body{margin:0;font:13px/1.4 var(--office-font);background:var(--office-background);overflow:auto}
#image-toolbar{position:fixed;inset:0 0 auto;height:${imageDisplayToolbarHeight}px;display:flex;align-items:center;justify-content:safe center;gap:12px;padding:6px 8px;box-sizing:border-box;background:var(--office-background);z-index:2;overflow:auto}
.image-controls{display:flex;flex:none;padding:1px 4px;border:1px solid color-mix(in srgb,var(--office-foreground) 8%,transparent);border-radius:999px;background:color-mix(in srgb,var(--office-foreground) var(--tool-fill),var(--office-background));--tool-fill:6%;--tool-hover:12%}
@media(prefers-color-scheme:dark){.image-controls{--tool-fill:9%;--tool-hover:16%}}
.image-zoom-control{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:54px;height:30px;border-radius:999px;font:510 12px/1 var(--office-font);font-variant-numeric:tabular-nums;white-space:nowrap}
.image-zoom-control:hover,.image-zoom-control:focus-within{background:color-mix(in srgb,var(--office-foreground) var(--tool-hover),var(--office-background))}
.image-zoom-control:has(:focus-visible){outline:1px solid var(--office-foreground);outline-offset:-2px}
.image-zoom-control svg{width:10px;height:10px}
#image-zoom{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;font:inherit;--border:var(--office-border);--card:var(--office-card);--foreground:var(--office-foreground);--scrollbar-thumb:color-mix(in srgb,var(--foreground) 10%,transparent);--scrollbar-thumb-hover:color-mix(in srgb,var(--foreground) 18%,transparent)}
.image-messages{display:grid;min-width:0;font-size:12px;line-height:16px;color:var(--office-muted)}
.image-messages:not(:has([role=note],[role=status]:not([hidden]))){display:none}
.image-document-navigation{display:flex;flex:none;align-items:center;gap:8px;font-size:12px;white-space:nowrap}
.image-document-navigation a{color:inherit;text-underline-offset:3px}
.image-document-navigation [aria-disabled="true"]{color:var(--office-muted)}
#image-region-retry{border:0;border-radius:6px;padding:1px 4px;min-height:22px;background:transparent;color:inherit;font:inherit;text-decoration:underline;cursor:pointer}
#image-region-retry:hover{background:var(--office-hover)}#image-region-retry:focus-visible{outline:1px solid var(--office-foreground)}
#image-animation-toggle{border:1px solid var(--office-border);border-radius:999px;color:inherit;background:var(--office-card);padding:2px 9px;min-height:24px;white-space:nowrap;font:inherit;cursor:pointer}
#image-animation-toggle:hover{background:var(--office-hover)}
.image-animation{position:absolute;inset:0;width:100%;height:100%}
#image-stage{position:relative;margin:${imageDisplayToolbarHeight}px auto 0}#image-overview{position:absolute;inset:0;width:100%;height:100%;max-width:none}.image-region{position:absolute;pointer-events:none;max-width:none}
/* The host owns zoom on deliveries. Reserve space in the image only for an actual note or retry. */
.hosted-image #image-toolbar{height:auto;min-height:0;padding:0;position:sticky;top:0;left:0;width:100vw}
.hosted-image #image-toolbar:has([role=note],[role=status]:not([hidden]),#image-animation-toggle){padding:2px 8px}
.hosted-image #image-stage{margin:0 auto}
</style>
<div id="image-toolbar">${
    hosted
      ? ''
      : `<div class="image-controls" role="group" aria-label="${nativeText('readingControls')}">
<label class="image-zoom-control"><span id="image-zoom-label" aria-hidden="true">${nativeText('fit')}</span><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>
<select id="image-zoom" data-slot="native-select" aria-label="${nativeText('imageZoom')}"><optgroup label=""><option value="fit">${nativeText('fitWidth')}</option><option value="out">${nativeText('zoomOut')}</option><option value="in">${nativeText('zoomIn')}</option>
${[0.5, 0.75, 1, 1.25, 1.5, 2].map((scale) => `<option value="${scale}">${scale === 1 ? nativeText('originalSize') : `${scale * 100}%`}</option>`).join('')}
<option value="current" hidden></option></optgroup></select></label></div>`
  }${options?.navigation ?? ''}${options?.animateGif ? `<button id="image-animation-toggle" type="button" aria-pressed="false">${nativeText('playAnimation')}</button>` : ''}<div class="image-messages">${image.animated && !options?.animateGif ? `<span role="note">${nativeText('animationFirstFrame')}</span>` : ''}<span id="image-region-status" role="status" hidden>${nativeText('highResolutionUnavailable')} <button id="image-region-retry" type="button">${nativeText('retry')}</button></span><span id="image-animation-error" role="status" hidden>${nativeText('couldNotPlayAnimation')}</span></div></div>
<div id="image-stage"><img id="image-overview" src="${options?.overview ?? 'image'}" width="${image.width}" height="${image.height}" data-source-width="${image.sourceWidth}" data-source-height="${image.sourceHeight}" alt="${nativeText('imagePreview')}"></div>${hosted ? '' : `<script>${imageDisplayViewportScript(image, false, options?.allowRegions)}</script>`}</html>`;
}
