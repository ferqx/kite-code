import { z } from 'zod';

// A bounded editing surface, never a file path, command, raw XML or chat session.
const text = z
  .string()
  .max(8192)
  .regex(/^[^\p{Cc}\p{Cs}\uFFFE\uFFFF]*$/u);
const color = z.string().regex(/^[a-fA-F0-9]{6}$/);
const percent = z.number().min(0).max(100);
export const inlineGradient = z
  .strictObject({
    angle: z.union([z.number().min(0).max(360), z.enum(['radial'])]),
    stops: z
      .array(
        z.strictObject({
          position: percent,
          color,
          opacity: percent.optional(),
        }),
      )
      .min(2)
      .max(8),
  })
  .refine(
    ({ stops }) =>
      stops.length >= 2 &&
      stops.every((s, i) => !i || s.position >= stops[i - 1]!.position) &&
      stops[0]!.position < stops[stops.length - 1]!.position,
  );
export type InlineGradient = z.infer<typeof inlineGradient>;
export const inlineTextEffect = z.strictObject({
  color,
  width: z.number().min(0).max(32),
  opacity: percent,
});
export type InlineTextEffect = z.infer<typeof inlineTextEffect>;
const format = z.strictObject({
  font: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[\p{L}\p{N} ._-]+$/u)
    .optional(),
  size: z.number().min(6).max(200).optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  color: color.optional(),
  fill: color.optional(),
  textGradient: inlineGradient.optional(),
  fillGradient: inlineGradient.optional(),
  textOutline: inlineTextEffect.optional(),
  textGlow: inlineTextEffect.optional(),
  align: z.enum(['l', 'ctr', 'r', 'just']).optional(),
});
const fields = {
  id: z.string().min(1).max(80),
  text: z.array(text).max(100).optional(),
  format: format.optional(),
  rows: z.array(z.array(text).max(24)).max(500).optional(),
  options: z
    .strictObject({
      palette: z.array(color).min(1).max(6).optional(),
      labels: z.boolean().optional(),
      grid: z.boolean().optional(),
      legend: z.boolean().optional(),
    })
    .optional(),
  chart: z
    .enum(['bar', 'line', 'pie', 'area', 'scatter', 'histogram', 'waterfall', 'funnel', 'treemap'])
    .optional(),
  move: z.enum(['left', 'center', 'right', 'top', 'middle', 'bottom']).optional(),
};
export const inlineChanges = z.array(z.strictObject(fields)).min(1).max(64);
export const inlineBasicChanges = z
  .array(
    z.strictObject({
      ...fields,
      format: format
        .omit({ textGradient: true, fillGradient: true, textGlow: true, textOutline: true })
        .optional(),
    }),
  )
  .min(1)
  .max(64);
const excerpt = text.refine((value) => value.length <= 160);
const page = z.number().int().positive().max(100000);
// Reference material is deliberately separate from writable items. Bounds are
// [left, top, width, height] in percentages of the visible page.
const reference = z.strictObject({
  role: z.enum(['title', 'body', 'picture', 'shape', 'chart', 'table']),
  bounds: z.array(z.number().finite()).length(4).optional(),
  sample: excerpt.optional(),
  style: format.optional(),
});
export const inlineDocument = z
  .strictObject({
    page,
    pages: page,
    background: color.optional(),
    palette: z.array(color).max(8),
    terms: z.array(excerpt).max(8).optional(),
    title: format.optional(),
    body: format.optional(),
    targets: z.array(reference).max(64).optional(),
    nearby: z.array(reference).max(16).optional(),
    outline: z
      .array(z.strictObject({ page, title: excerpt, summary: excerpt.optional() }))
      .max(24)
      .optional(),
  })
  .refine((doc) => doc.page <= doc.pages && JSON.stringify(doc).length <= 4000);
export type InlineDocument = z.infer<typeof inlineDocument>;
export const inlineContext = z
  .strictObject({
    items: z.array(z.strictObject({ ...fields, kind: z.string().max(40) })).max(64),
    previous: z.array(z.string().max(2000)).max(4),
    document: inlineDocument.optional(),
  })
  .refine((v) => JSON.stringify(v).length <= 32000);
const replyText = z.string().trim().min(1).max(2000);
export const inlineReply = z.strictObject({
  kind: z.enum(['answer', 'clarify']),
  message: replyText,
});
const turn = z.strictObject({
  instruction: replyText,
  kind: z.enum(['answer', 'clarify', 'edit']),
  message: replyText,
});
export type InlineTurn = z.infer<typeof turn>;
export const inlineRequest = z.strictObject({
  // Ephemeral host routing identity. Never a session authority or model input.
  threadId: z.uuid().optional(),
  expectedStoreId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  instruction: z.string().trim().min(1).max(2000),
  context: inlineContext,
  // Trusted view history is separate from the document-supplied snapshot.
  turns: z.array(turn).max(4).optional(),
});
export type InlineChanges = z.infer<typeof inlineChanges>;
export type InlineResult = InlineChanges | z.infer<typeof inlineReply>;
export type InlineContext = z.infer<typeof inlineContext>;
export type InlineRequest = z.infer<typeof inlineRequest>;
export function validateInlineResult(context: InlineContext, raw: unknown): InlineResult {
  return Array.isArray(raw) ? validateInlineChanges(context, raw) : inlineReply.parse(raw);
}
export function validateInlineChanges(context: InlineContext, raw: unknown) {
  const edits = inlineChanges.parse(raw);
  const ids = new Set<string>();
  for (const edit of edits) {
    const item = context.items.find((v) => v.id === edit.id);
    if (
      !item ||
      ids.has(edit.id) ||
      (edit.format?.textGradient && (edit.format.color || !item.text?.length)) ||
      ((edit.format?.textOutline || edit.format?.textGlow) && !item.text?.length) ||
      (edit.format?.fillGradient && (edit.format.fill || item.rows || item.kind === 'picture')) ||
      (edit.text && edit.text.length !== item.text?.length) ||
      (edit.rows && !item.rows) ||
      ((edit.chart || edit.options) && (!item.rows || item.kind === 'table')) ||
      (edit.rows &&
        edit.rows.length >
          ((edit.chart ?? item.kind) === 'histogram' ? 500 : item.kind === 'table' ? 24 : 32))
    )
      throw Error('inline_invalid_change');
    ids.add(edit.id);
  }
  return edits;
}
