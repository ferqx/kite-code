import { useEffect, useRef } from 'react';
import type { NativeBridge } from './native-bridge';
import type { OfficePreviewInteraction, OfficeReferenceControl } from './output-files-bridge';
export type OfficeMarks = OfficeReferenceControl & {
  revision?: number;
  onEdit?: (number: number, anchor: DOMRect) => void;
};
export function officeMarkAnchor(
  view: HTMLElement,
  point: NonNullable<OfficePreviewInteraction['markPoint']>,
) {
  const preview = view.querySelector('iframe') ?? view;
  const rect = preview.getBoundingClientRect();
  return Object.assign(
    new DOMRect(
      rect.left + Math.max(0, Math.min(point.x, rect.width)),
      rect.top + Math.max(0, Math.min(point.y, rect.height)),
      22,
      22,
    ),
    { preview, tracking: point.tracking, hidden: point.hidden },
  );
}
export function useOfficeMarks(
  bridge: NativeBridge | undefined,
  generation: number,
  previewId: string | undefined,
  hash: string | undefined,
  requestOpen: boolean | undefined,
  marks: OfficeMarks | undefined,
  failed: () => void,
) {
  const last = useRef<{ key: string; revision?: number } | undefined>(undefined);
  const failure = useRef(failed);
  failure.current = failed;
  useEffect(() => {
    if (!previewId || !bridge || !hash || requestOpen) return;
    const next = marks?.sourceHash === hash ? marks : undefined;
    if (!next && !last.current) return;
    const key = JSON.stringify([previewId, next]);
    if (key === last.current?.key) return;
    const focus = next?.revision !== last.current?.revision ? next?.focus : undefined;
    const entry = { key, revision: next?.revision };
    last.current = entry;
    if (marks?.focus && !next) failure.current();
    void bridge
      .request({
        method: 'outputs.preview.control',
        generation,
        previewId,
        control: {
          kind: 'reference-marks',
          sourceHash: hash,
          items: next?.items ?? [],
          ...(focus ? { focus } : {}),
        },
      })
      .catch(() => {
        if (last.current === entry) {
          last.current = undefined;
          failure.current();
        }
      });
  }, [bridge, generation, previewId, hash, requestOpen, marks]);
}
