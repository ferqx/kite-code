import { useTranslation } from '@kite-ai/ui/desktop/messages';

import { useEffect, useRef, useState } from 'react';
import {
  type ImageZoomChoice,
  type ImageZoomControl,
  type ImageZoomState,
  imageZoomChoices,
} from './image-zoom';
import type { NativeBridge } from './native-bridge';
import { NativePreviewZoomSelect } from './native-office-toolbar';

/** The image viewport owns actual scale, scrolling, pixel mapping and ROI. The Root only presents its controls. */
export function NativeImageZoom({
  bridge,
  previewId,
  generation,
  onIssue,
}: {
  bridge?: NativeBridge;
  previewId?: string;
  generation: number;
  onIssue: (issue: '' | 'imageZoomFailedRetry') => void;
}) {
  const localize = useTranslation('content');

  const node = useRef<HTMLSpanElement>(null);
  const dispatch = useRef<((choice: ImageZoomChoice) => void) | undefined>(undefined);
  const [state, setState] = useState<ImageZoomState>();
  useEffect(() => {
    setState(undefined);
    if (!bridge || !previewId) return;
    let live = true,
      tail = Promise.resolve(),
      resizeTimer: ReturnType<typeof setTimeout>;
    const run = (value: ImageZoomControl['value']) => {
      tail = tail
        .then(async () => {
          if (!live) return;
          const result = await bridge.request({
            method: 'outputs.preview.control',
            generation,
            previewId,
            control: { kind: 'image-zoom', value },
          });
          if (!live) return;
          if (
            !result ||
            !('kind' in result) ||
            result.kind !== 'outputs.preview.imageZoom' ||
            !('zoom' in result)
          )
            throw Error('preview_control_invalid');
          setState(result.zoom);
          if (value !== 'state') onIssue('');
        })
        .catch(() => {
          if (live && value !== 'state') onIssue('imageZoomFailedRetry');
        });
    };
    dispatch.current = run;
    run('state');
    // Fit and the minimum can change when the native viewport resizes.
    const Observer = node.current?.ownerDocument.defaultView?.ResizeObserver;
    const panel = node.current?.closest('.native-file-preview');
    const observer = Observer
      ? new Observer(() => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => run('state'), 140);
        })
      : undefined;
    if (panel) observer?.observe(panel);
    return () => {
      live = false;
      dispatch.current = undefined;
      observer?.disconnect();
      clearTimeout(resizeTimer);
    };
  }, [bridge, previewId, generation, onIssue]);
  const percent = state
    ? `${state.scale < 0.01 ? (100 * state.scale).toFixed(1) : Math.round(100 * state.scale)}%`
    : '';
  const selected = !state || state.fit ? 'fit' : String(state.scale);
  const custom = !imageZoomChoices.includes(selected as ImageZoomChoice);
  return (
    <span ref={node}>
      <NativePreviewZoomSelect
        label={localize('imageZoom')}
        aboveNativeView
        className="w-32"
        title={
          state?.fit
            ? localize('fitWidth', { 0: String(percent) })
            : localize('imageZoomImageZoom', { 0: String(percent) })
        }
        disabled={!previewId}
        value={selected}
        customLabel={custom ? percent : undefined}
        onChange={(value) => dispatch.current?.(value as ImageZoomChoice)}
        options={[
          { value: 'fit', label: localize('fit') },
          {
            value: 'out',
            label: localize('zoomOut'),
            disabled: !!state && state.scale <= state.minimum,
          },
          { value: 'in', label: localize('zoomIn'), disabled: state?.scale === 8 },
          ...imageZoomChoices.slice(3).map((value) => ({
            value,
            label: value === '1' ? localize('100ActualSize') : `${Number(value) * 100}%`,
          })),
        ]}
      />
    </span>
  );
}
