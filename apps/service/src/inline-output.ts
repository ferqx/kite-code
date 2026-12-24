import type { Json, ModelAdapter, ModelTool } from '@kite-ai/ai';
import { inlineBasicChanges, inlineChanges, inlineReply } from '@kite-ai/trajectory';
import { z } from 'zod';

export type InlineMode = ReturnType<NonNullable<ModelAdapter['structuredMode']>>;
const proposal = z.strictObject({ changes: inlineChanges });
const basic = z.strictObject({ changes: inlineBasicChanges });
const envelope = z.strictObject({ result: z.union([inlineReply, proposal]) });

// These hints describe the wire format, independently of editorial guidance.
const hints: Record<string, string> = {
  id: 'Original selected item ID, once per changed item.',
  text: 'One string per original run, same order and count, no line breaks.',
  size: 'Font size in points, 6–200.',
  color: 'Six hexadecimal digits (RRGGBB).',
  fill: 'Solid background, RRGGBB.',
  textGradient: 'Replaces solid text color.',
  fillGradient: 'Replaces solid shape fill. Not for pictures, tables or charts.',
  stops: '2–8 stops ordered by position. Position and opacity are percentages.',
  angle: 'Degrees clockwise from right (0–360), or radial.',
  width: 'Effect width in points (0–32). Zero removes the effect.',
  opacity: 'Percent, 0–100.',
  move: 'Align to the slide.',
  palette: '1–6 RRGGBB colors.',
  rows: 'Table or chart data. Supply only when changing data.',
  message: 'Plain text, up to 2000 characters.',
};

export function inlineOutputGuide(mode: InlineMode, hasRows: boolean) {
  const reply =
    'For conversation use {"kind":"answer","message":"…"} or {"kind":"clarify","message":"…"} (plain text, up to 2000 characters).';
  const sparse = 'Use null for unchanged required fields.';
  if (mode === 'schema') return ['Return one reply or one batch of changes in result.', sparse];
  if (mode)
    return [
      reply,
      'For edits, send one tool call covering the selection, without separate prose.',
      ...(mode === 'strict-tool' ? [sparse] : []),
    ];
  // Text-only connections have no tool or response schema to read.
  return [
    reply,
    'For edits return a JSON array with each changed item’s original string id and changed fields only.',
    'Fields: text (same runs and order, no newlines), move (left|center|right|top|middle|bottom), format {font,size (6–200 pt),bold,italic,underline,color,fill,align (l|ctr|r|just)}. Colors use RRGGBB.',
    'format.textGradient replaces color; format.fillGradient replaces shape fill. Each uses {angle (0–360 clockwise from right or "radial"),stops (2–8 ordered {position,color,opacity?})}. format.textOutline and format.textGlow use {color,width (0–32 pt, zero removes),opacity}. Positions and opacity are percentages.',
    ...(hasRows
      ? [
          'Tables and charts accept rows (string[][]) for data edits. Charts support chart (bar|line|pie|area|scatter|histogram|waterfall|funnel|treemap), format.fill and options {palette (1–6 colors),labels,grid,legend} with boolean switches.',
        ]
      : []),
  ];
}

// Project the same edit contract onto the common provider schema subset.
// Limits and text constraints are always checked locally, including on strict calls.
function schemaFor(schema: typeof proposal | typeof basic | typeof envelope, strict: boolean) {
  const schemaJson = z.toJSONSchema(schema, {
    override({ jsonSchema: node }) {
      for (const key of [
        'minLength',
        'maxLength',
        'pattern',
        'minItems',
        'maxItems',
        'minimum',
        'maximum',
      ] as const)
        delete node[key];
      if (!node.properties) return;
      const keys = Object.keys(node.properties);
      for (const key of keys) {
        const field = node.properties[key];
        if (typeof field !== 'object') continue;
        if (Object.hasOwn(hints, key)) field.description = hints[key];
        if (strict && !node.required?.includes(key))
          node.properties[key] = { anyOf: [field, { type: 'null' }] };
      }
      if (strict) node.required = keys;
    },
  });
  delete schemaJson.$schema;
  return schemaJson as Record<string, Json>;
}

const responseSchema = schemaFor(envelope, true);
function proposalTools(strict: boolean): ModelTool[] {
  return [
    {
      id: 'propose_changes',
      definitionVersion: '1',
      description: 'Propose one batch of ordinary edits to selected items.',
      inputSchema: schemaFor(basic, strict),
      ...(strict ? { strict } : {}),
    },
    {
      id: 'propose_design',
      definitionVersion: '1',
      description:
        'Propose native text or shape gradients, text outlines or glow. Include accompanying ordinary edits in this same batch.',
      inputSchema: schemaFor(proposal, strict),
      ...(strict ? { strict } : {}),
    },
  ];
}
const tools = proposalTools(false);
const strictTools = proposalTools(true);

export function inlineOutput(mode: InlineMode) {
  if (mode === 'schema') return { tools: [], responseSchema };
  return { tools: mode === 'strict-tool' ? strictTools : mode ? tools : [] };
}

// Null placeholders are allowed only for known optional fields. Never drop
// unrecognized keys or array entries, even if their values are null.
function compact(raw: unknown, properties: Record<string, unknown>): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return Object.fromEntries(
    Object.entries(raw).filter(([key, value]) => value !== null || !Object.hasOwn(properties, key)),
  );
}

function sparseChange(raw: unknown) {
  const fields = inlineChanges.element.shape;
  const obj = compact(raw, fields);
  if (!obj || typeof obj !== 'object') return obj;
  if ('format' in obj) {
    obj.format = compact(obj.format, fields.format.unwrap().shape);
    for (const key of ['textGradient', 'fillGradient']) {
      const paint = (obj.format as Record<string, unknown> | undefined)?.[key];
      if (paint && typeof paint === 'object' && 'stops' in paint && Array.isArray(paint.stops))
        paint.stops = paint.stops.map((stop) => compact(stop, { opacity: true }));
    }
  }
  if ('options' in obj) obj.options = compact(obj.options, fields.options.unwrap().shape);
  return obj;
}

export function parseStructured(mode: InlineMode, content: string, called: boolean) {
  try {
    if (mode !== 'schema' && !called) {
      const text = content.trim();
      if (!text.startsWith('{') && !text.startsWith('['))
        return inlineReply.parse({ kind: 'answer', message: text });
      return inlineReply.parse(JSON.parse(text));
    }
    let raw = JSON.parse(content);
    if (mode === 'schema') {
      raw = z.strictObject({ result: z.unknown() }).parse(raw).result;
      const reply = inlineReply.safeParse(raw);
      if (reply.success) return reply.data;
    }
    const batch = z.strictObject({ changes: z.array(z.unknown()).max(64) }).parse(raw);
    return mode === 'tool' ? batch.changes : batch.changes.map(sparseChange);
  } catch {
    throw Error('inline_invalid_result');
  }
}
