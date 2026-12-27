import {
  type InlineChanges,
  type InlineContext,
  inlineContext,
  validateInlineChanges,
} from '@kite-ai/trajectory';
import { sameTableDimensions, validData } from './pptx-data';
import { type Box, type Shape, validBox } from './pptx-edit';
import { mergeFormat } from './pptx-format';
import { rotatedBounds } from './pptx-transform';

export function describeItems(items: Shape[]): InlineContext {
  const context = {
    previous: [],
    items: items.map((s) => {
      const {
        font,
        size,
        bold,
        italic,
        underline,
        color,
        fill,
        align,
        textGradient,
        fillGradient,
        textOutline,
        textGlow,
      } = mergeFormat(s.sourceFormat, s.format);
      return {
        id: s.id,
        kind:
          s.data?.kind ?? (s.image || s.picture ? 'picture' : (s.geometry ?? s.insert ?? 'shape')),
        ...(s.data
          ? {
              rows: s.data.rows,
              ...(s.data.kind !== 'table' && s.data.options ? { options: s.data.options } : {}),
            }
          : s.text.length
            ? { text: s.text }
            : {}),
        format: {
          font: font && /^[\p{L}\p{N} ._-]{1,100}$/u.test(font) ? font : undefined,
          size: size && size >= 6 && size <= 200 ? size : undefined,
          bold,
          italic,
          underline,
          textGradient,
          fillGradient,
          textOutline,
          textGlow,
          color: color && /^[a-f0-9]{6}$/i.test(color) ? color : undefined,
          fill: fill && /^[a-f0-9]{6}$/i.test(fill) ? fill : undefined,
          align,
        },
      };
    }),
  };
  // Keep all editable targets even when many multi-stop fills exceed the reference budget.
  if (JSON.stringify(context).length > 32000) {
    for (const { format } of context.items) {
      format.textGradient = undefined;
      format.fillGradient = undefined;
      format.textGlow = undefined;
      format.textOutline = undefined;
    }
  }
  return inlineContext.parse(context);
}
export function patchItems(items: Shape[], slide: Box, changes: InlineChanges) {
  const edits = validateInlineChanges(describeItems(items), changes);
  return edits.map((edit) => {
    const original = items.find((s) => s.id === edit.id)!;
    const next = { ...original };
    if (edit.text) next.text = edit.text;
    if (edit.format) {
      if (
        !original.text.length &&
        Object.keys(edit.format).some((k) => k !== 'fill' && k !== 'fillGradient')
      )
        throw Error('unsupported_format');
      if (original.picture || original.image || original.data?.kind === 'table')
        throw Error('unsupported_format');
      next.format = mergeFormat(original.format, edit.format);
      if (original.rich)
        next.rich = original.rich.map((run) => ({
          ...run,
          style: Object.fromEntries(
            Object.entries(run.style).filter(
              ([k]) =>
                !Object.hasOwn(edit.format!, k) &&
                !(edit.format?.textGradient && (k === 'color' || k === 'opacity')),
            ),
          ),
        }));
    }
    if (edit.rows || edit.chart || edit.options) {
      const data = original.data!;
      next.data = { ...data, rows: edit.rows ?? data.rows, kind: edit.chart ?? data.kind };
      if (edit.options) next.data.options = { ...data.options, ...edit.options };
      if (!validData(next.data) || !sameTableDimensions(data, next.data))
        throw Error('invalid_data');
    }
    if (edit.move) {
      if (!next.box) throw Error('no_position');
      const rect = rotatedBounds(next);
      const i = ['left', 'center', 'right', 'top', 'middle', 'bottom'].indexOf(edit.move);
      const f = (i % 3) / 2;
      next.box = {
        ...next.box,
        x: i < 3 ? Math.round(next.box.x + (slide.w - rect.w) * f - rect.x) : next.box.x,
        y: i >= 3 ? Math.round(next.box.y + (slide.h - rect.h) * f - rect.y) : next.box.y,
      };
      if (!validBox(next.box)) throw Error('invalid_position');
    }
    return next;
  });
}
