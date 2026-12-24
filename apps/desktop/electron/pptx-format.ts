import {
  type InlineGradient,
  type InlineTextEffect,
  inlineGradient,
  inlineTextEffect,
} from '@kite-ai/trajectory';
import type { Shape } from './pptx-edit';

const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
export type Preset =
  | 'text'
  | 'rect'
  | 'roundRect'
  | 'ellipse'
  | 'triangle'
  | 'diamond'
  | 'rightArrow'
  | 'star5';
export type Format = {
  font?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: 'l' | 'ctr' | 'r' | 'just';
  anchor?: 't' | 'ctr' | 'b';
  list?: 'none' | 'bullet' | 'number';
  spacing?: number;
  color?: string;
  textGradient?: InlineGradient;
  textGlow?: InlineTextEffect;
  textOutline?: InlineTextEffect;
  opacity?: number;
  fill?: string;
  fillGradient?: InlineGradient;
  fillOpacity?: number;
  radius?: number;
  border?: string;
  weight?: number;
  dash?: 'solid' | 'dash' | 'dot';
  shadow?: string;
  blur?: number;
  distance?: number;
  direction?: number;
  shadowOpacity?: number;
};
export function mergeFormat(base: Format | undefined, patch: Format = {}): Format {
  const next = { ...base, ...patch };
  if (patch.color) delete next.textGradient;
  if (patch.fill) delete next.fillGradient;
  if (patch.textGradient) {
    delete next.color;
    delete next.opacity;
  }
  if (patch.fillGradient) {
    delete next.fill;
    delete next.fillOpacity;
  }
  return next;
}
const fillNames = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'];
const sequence: Record<string, string[]> = {
  spPr: [
    'xfrm',
    'prstGeom',
    'custGeom',
    ...fillNames,
    'ln',
    'effectLst',
    'effectDag',
    'scene3d',
    'sp3d',
    'extLst',
  ],
  rPr: [
    'ln',
    ...fillNames,
    'effectLst',
    'effectDag',
    'highlight',
    'uLnTx',
    'uLn',
    'uFillTx',
    'uFill',
    'latin',
    'ea',
    'cs',
    'sym',
    'hlinkClick',
    'hlinkMouseOver',
    'rtl',
    'extLst',
  ],
  pPr: [
    'lnSpc',
    'spcBef',
    'spcAft',
    'buClrTx',
    'buClr',
    'buSzTx',
    'buSzPct',
    'buSzPts',
    'buFontTx',
    'buFont',
    'buNone',
    'buAutoNum',
    'buChar',
    'buBlip',
    'tabLst',
    'defRPr',
    'extLst',
  ],
  ln: [
    ...fillNames,
    'prstDash',
    'custDash',
    'round',
    'bevel',
    'miter',
    'headEnd',
    'tailEnd',
    'extLst',
  ],
  effectLst: [
    'blur',
    'fillOverlay',
    'glow',
    'innerShdw',
    'outerShdw',
    'prstShdw',
    'reflection',
    'softEdge',
  ],
  bgPr: [...fillNames, 'effectLst', 'effectDag', 'extLst'],
};
function get(parent: Element | undefined, name: string) {
  return (
    parent &&
    Array.from(parent.children).find(
      (el) => el.localName === name && (el.namespaceURI === a || el.namespaceURI === p),
    )
  );
}
function remove(parent: Element, names: string[]) {
  for (const name of names) get(parent, name)?.remove();
}
function ensure(parent: Element, name: string, ns = a): Element {
  const old = get(parent, name);
  if (old) return old;
  const el = parent.ownerDocument.createElementNS(ns, (ns === a ? 'a:' : 'p:') + name);
  const order = sequence[parent.localName];
  if (order) {
    const before = Array.from(parent.children).find(
      (c) => order.indexOf(c.localName) > order.indexOf(name),
    );
    parent.insertBefore(el, before ?? null);
  } else if (['rPr', 'pPr', 'bg'].includes(name)) parent.prepend(el);
  else parent.append(el);
  return el;
}
function solid(parent: Element, color: string, opacity = 100) {
  if (!/^[\da-f]{6}$/i.test(color) || !Number.isFinite(opacity) || opacity < 0 || opacity > 100)
    throw Error('pptx_color');
  const rgb = ensure(parent, 'srgbClr');
  rgb.setAttribute('val', color.toUpperCase());
  if (opacity !== 100) ensure(rgb, 'alpha').setAttribute('val', String(Math.round(opacity * 1000)));
}
function fill(node: Element, value: string, opacity = 100) {
  remove(node, fillNames);
  if (value === 'none') ensure(node, 'noFill');
  else solid(ensure(node, 'solidFill'), value, opacity);
}
function gradient(node: Element, paint: InlineGradient) {
  const { angle, stops } = inlineGradient.parse(paint);
  remove(node, fillNames);
  const grad = ensure(node, 'gradFill');
  grad.setAttribute('rotWithShape', '1');
  const list = ensure(grad, 'gsLst');
  for (const stop of stops) {
    const gs = node.ownerDocument.createElementNS(a, 'a:gs');
    gs.setAttribute('pos', String(Math.round(stop.position * 1000)));
    solid(gs, stop.color, stop.opacity);
    list.append(gs);
  }
  if (angle === 'radial') {
    const path = ensure(grad, 'path');
    path.setAttribute('path', 'circle');
    const rect = ensure(path, 'fillToRect');
    for (const edge of ['l', 't', 'r', 'b']) rect.setAttribute(edge, '50000');
  } else {
    const line = ensure(grad, 'lin');
    line.setAttribute('ang', String(Math.round(angle * 60000) % 21600000));
    line.setAttribute('scaled', '0');
  }
}
function gradientOf(node?: Element): InlineGradient | undefined {
  const grad = get(node, 'gradFill'),
    list = get(grad, 'gsLst');
  if (!list || list.children.length > 8) return;
  const linear = get(grad, 'lin');
  const parsed = inlineGradient.safeParse({
    angle: linear
      ? Number(linear.getAttribute('ang')) / 60000
      : get(grad, 'path')?.getAttribute('path') === 'circle'
        ? 'radial'
        : undefined,
    stops: Array.from(list.children, (stop) => {
      const rgb = get(stop, 'srgbClr');
      return {
        position: Number(stop.getAttribute('pos')) / 1000,
        color: rgb?.getAttribute('val'),
        opacity: alpha(rgb),
      };
    }),
  });
  return parsed.success ? parsed.data : undefined;
}
function colorOf(node?: Element) {
  if (get(node, 'noFill')) return 'none';
  return get(get(node, 'solidFill'), 'srgbClr')?.getAttribute('val') ?? undefined;
}
function alpha(rgb?: Element) {
  return Number(get(rgb, 'alpha')?.getAttribute('val') ?? 100000) / 1000;
}
function textEffectOf(node: Element | undefined, key: 'rad' | 'w') {
  const rgb = get(key === 'w' ? get(node, 'solidFill') : node, 'srgbClr');
  if (!node || !rgb) return;
  const effect = inlineTextEffect.safeParse({
    color: rgb.getAttribute('val'),
    opacity: alpha(rgb),
    width: Number(node.getAttribute(key)) / 12700,
  });
  return effect.success ? effect.data : undefined;
}
export function pageColor(doc: Document) {
  return colorOf(get(get(doc.getElementsByTagNameNS(p, 'cSld')[0], 'bg'), 'bgPr'));
}
export function setPageColor(doc: Document, color: string) {
  const slide = doc.getElementsByTagNameNS(p, 'cSld')[0]!;
  const bg = ensure(slide, 'bg', p);
  remove(bg, ['bgRef']);
  fill(ensure(bg, 'bgPr', p), color);
}
export function readFormat(node: Element): Format {
  const props = get(node, 'spPr'),
    body = get(node, 'txBody'),
    para = get(body, 'p'),
    run = get(get(para, 'r'), 'rPr'),
    paragraph = get(para, 'pPr');
  const line = get(props, 'ln'),
    shadow = get(get(props, 'effectLst'), 'outerShdw');
  const preset = get(props, 'prstGeom');
  const v = (el: Element | undefined, name: string) => el?.getAttribute(name) ?? undefined;
  const on = (key: string) => ['1', 'true'].includes(v(run, key) ?? '');
  return {
    font: v(get(run, 'latin'), 'typeface') ?? v(get(run, 'ea'), 'typeface'),
    size: run?.hasAttribute('sz') ? Number(v(run, 'sz')) / 100 : undefined,
    bold: on('b'),
    italic: on('i'),
    strike: !!v(run, 'strike') && v(run, 'strike') !== 'noStrike',
    underline: !!v(run, 'u') && v(run, 'u') !== 'none',
    align: v(paragraph, 'algn') as Format['align'],
    anchor: v(get(body, 'bodyPr'), 'anchor') as Format['anchor'],
    list: get(paragraph, 'buChar') ? 'bullet' : get(paragraph, 'buAutoNum') ? 'number' : 'none',
    spacing: get(get(paragraph, 'lnSpc'), 'spcPts')
      ? Number(v(get(get(paragraph, 'lnSpc'), 'spcPts'), 'val')) / 100
      : undefined,
    color: colorOf(run),
    textGradient: gradientOf(run),
    textGlow: textEffectOf(get(get(run, 'effectLst'), 'glow'), 'rad'),
    textOutline: textEffectOf(get(run, 'ln'), 'w'),
    opacity: alpha(get(get(run, 'solidFill'), 'srgbClr')),
    fill: colorOf(props),
    fillGradient: gradientOf(props),
    fillOpacity: alpha(get(get(props, 'solidFill'), 'srgbClr')),
    radius:
      v(preset, 'prst') === 'roundRect'
        ? Number(v(get(get(preset, 'avLst'), 'gd'), 'fmla')?.split(' ')[1] ?? 16667) / 1000
        : 0,
    border: colorOf(line),
    weight: line?.hasAttribute('w') ? Number(v(line, 'w')) / 12700 : undefined,
    dash: v(get(line, 'prstDash'), 'val') as Format['dash'],
    shadow: shadow ? (v(get(shadow, 'srgbClr'), 'val') ?? '000000') : 'none',
    shadowOpacity: alpha(get(shadow, 'srgbClr')),
    blur: Number(v(shadow, 'blurRad') ?? 0) / 12700,
    distance: Number(v(shadow, 'dist') ?? 0) / 12700,
    direction: Number(v(shadow, 'dir') ?? 0) / 60000,
  };
}

export function insertShape(doc: Document, s: Shape) {
  const tree = doc.getElementsByTagNameNS(p, 'spTree')[0]!;
  const shape = doc.createElementNS(p, 'p:sp');
  tree.insertBefore(shape, get(tree, 'extLst') ?? null);
  const nv = ensure(shape, 'nvSpPr', p),
    id = ensure(nv, 'cNvPr', p);
  id.setAttribute('id', s.id);
  id.setAttribute('name', s.name ?? 'Shape');
  const sp = ensure(nv, 'cNvSpPr', p);
  if (s.insert === 'text') sp.setAttribute('txBox', '1');
  ensure(nv, 'nvPr', p);
  const props = ensure(shape, 'spPr', p),
    xf = ensure(props, 'xfrm');
  const offset = ensure(xf, 'off'),
    extent = ensure(xf, 'ext');
  offset.setAttribute('x', '0');
  offset.setAttribute('y', '0');
  extent.setAttribute('cx', '9525');
  extent.setAttribute('cy', '9525');
  const geom = ensure(props, 'prstGeom');
  geom.setAttribute('prst', s.insert === 'text' ? 'rect' : s.insert!);
  ensure(geom, 'avLst');
  const body = ensure(shape, 'txBody', p),
    settings = ensure(body, 'bodyPr');
  settings.setAttribute('wrap', 'square');
  ensure(settings, 'noAutofit');
  ensure(body, 'lstStyle');
  for (const [i] of s.text.entries()) {
    if (i && s.rich && s.rich[i]!.source === s.rich[i - 1]!.source) continue;
    const para = doc.createElementNS(a, 'a:p');
    body.append(para);
    ensure(ensure(para, 'r'), 't').textContent = '';
  }
}

function formatText(body: Element, style: Format) {
  if (style.anchor) ensure(body, 'bodyPr').setAttribute('anchor', style.anchor);
  for (const para of Array.from(body.children).filter((el) => el.localName === 'p')) {
    if (style.align || style.list || style.spacing !== undefined) {
      const pp = ensure(para, 'pPr');
      if (style.align) pp.setAttribute('algn', style.align);
      if (style.spacing !== undefined) {
        const line = ensure(pp, 'lnSpc');
        line.replaceChildren();
        ensure(line, style.spacing ? 'spcPts' : 'spcPct').setAttribute(
          'val',
          String(style.spacing ? Math.round(style.spacing * 100) : 100000),
        );
      }
      if (style.list) {
        remove(pp, ['buNone', 'buAutoNum', 'buBlip', 'buChar', 'buFont', 'buFontTx']);
        if (style.list === 'bullet') ensure(pp, 'buChar').setAttribute('char', '•');
        else if (style.list === 'number')
          ensure(pp, 'buAutoNum').setAttribute('type', 'arabicPeriod');
        else ensure(pp, 'buNone');
        pp.setAttribute('marL', style.list === 'none' ? '0' : '342900');
        pp.setAttribute('indent', style.list === 'none' ? '0' : '-285750');
      }
    }
    if (
      ![
        'font',
        'size',
        'bold',
        'italic',
        'strike',
        'underline',
        'color',
        'opacity',
        'textGradient',
        'textGlow',
        'textOutline',
      ].some((key) => Object.hasOwn(style, key))
    )
      continue;
    for (const run of Array.from(para.children).filter((el) => el.localName === 'r')) {
      formatRun(run, style);
    }
  }
}

export function formatRun(run: Element, style: Format) {
  const rp = ensure(run, 'rPr');
  if (style.font) {
    if (style.font.length > 100 || /[\p{Cc}\p{Cs}]/u.test(style.font)) throw Error('pptx_font');
    for (const name of ['latin', 'ea', 'cs']) ensure(rp, name).setAttribute('typeface', style.font);
  }
  if (style.size) rp.setAttribute('sz', String(Math.round(style.size * 100)));
  if (style.bold !== undefined) rp.setAttribute('b', style.bold ? '1' : '0');
  if (style.italic !== undefined) rp.setAttribute('i', style.italic ? '1' : '0');
  if (style.strike !== undefined)
    rp.setAttribute('strike', style.strike ? 'sngStrike' : 'noStrike');
  if (style.underline !== undefined) rp.setAttribute('u', style.underline ? 'sng' : 'none');
  if (style.textGradient) gradient(rp, style.textGradient);
  else if (style.color) fill(rp, style.color, style.opacity);
  if (style.textOutline) {
    const { color, width, opacity } = inlineTextEffect.parse(style.textOutline);
    const line = ensure(rp, 'ln');
    line.setAttribute('w', String(Math.round(width * 12700)));
    fill(line, width ? color : 'none', opacity);
  }
  if (style.textGlow) {
    if (get(rp, 'effectDag')) throw Error('pptx_complex_effect');
    const { color, width, opacity } = inlineTextEffect.parse(style.textGlow);
    const effects = ensure(rp, 'effectLst');
    remove(effects, ['glow']);
    if (width) {
      const glow = ensure(effects, 'glow');
      glow.setAttribute('rad', String(Math.round(width * 12700)));
      solid(glow, color, opacity);
    }
  }
}
export function applyFormat(node: Element, style: Format) {
  const body = get(node, 'txBody');
  if (body) formatText(body, style);
  const props = get(node, 'spPr');
  if (!props) return;
  if (style.fillGradient) gradient(props, style.fillGradient);
  else if (style.fill) fill(props, style.fill, style.fillOpacity);
  if (style.radius !== undefined) {
    const geom = get(props, 'prstGeom');
    if (geom && ['rect', 'roundRect'].includes(geom.getAttribute('prst') ?? '')) {
      geom.setAttribute('prst', style.radius ? 'roundRect' : 'rect');
      const args = ensure(geom, 'avLst');
      args.replaceChildren();
      if (style.radius) {
        const gd = ensure(args, 'gd');
        gd.setAttribute('name', 'adj');
        gd.setAttribute('fmla', 'val ' + Math.round(style.radius * 1000));
      }
    }
  }
  if (style.border || style.dash || style.weight !== undefined) {
    const line = ensure(props, 'ln');
    if (style.weight !== undefined)
      line.setAttribute('w', String(Math.round(style.weight * 12700)));
    if (style.border) fill(line, style.border);
    if (style.dash) {
      remove(line, ['custDash']);
      ensure(line, 'prstDash').setAttribute('val', style.dash);
    }
  }
  if (style.shadow) {
    if (get(props, 'effectDag')) throw Error('pptx_complex_effect');
    const effects = ensure(props, 'effectLst');
    remove(effects, ['outerShdw', 'prstShdw']);
    if (style.shadow !== 'none') {
      const shadow = ensure(effects, 'outerShdw');
      for (const [name, value] of [
        ['dist', (style.distance ?? 3) * 12700],
        ['blurRad', (style.blur ?? 5) * 12700],
        ['dir', ((style.direction ?? 45) % 360) * 60000],
      ] as const)
        shadow.setAttribute(name, String(Math.round(value)));
      shadow.setAttribute('rotWithShape', '0');
      shadow.setAttribute('algn', 'ctr');
      solid(shadow, style.shadow, style.shadowOpacity ?? 35);
    }
  }
}
