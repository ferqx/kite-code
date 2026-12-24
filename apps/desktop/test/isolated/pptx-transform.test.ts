import { expect, test } from 'bun:test';
import { EditHistory, emu, type Shape } from '../../electron/pptx-edit';
import { pictureCache } from '../../electron/pptx-picture';
import {
  bounds,
  insertionBox,
  intersectingShapes,
  resizeRotated,
  rotateAt,
  rotatedBounds,
  snap,
  transform,
} from '../../electron/pptx-transform';

test('picture collection protects undo, redo and clipboard and frees retired bytes', () => {
  const history = new EditHistory(['a']);
  const pictures = new Map<string, Uint8Array>();
  const item = { id: '2', text: [], image: 'img' };
  let clipboard: Shape[] = [];
  const cache = pictureCache(history, pictures, () => clipboard);
  pictures.set('img', new Uint8Array(1024));
  history.apply('a', new Map(), [item]);
  const full = 24 * 1024 * 1024;
  expect(() => cache.collect(full)).toThrow('budget');
  history.step(false);
  cache.collect();
  expect(pictures.has('img')).toBe(true);
  history.step(true);
  history.apply('a', new Map(), [], undefined, new Set(['2']));
  cache.collect();
  expect(pictures.has('img')).toBe(true);
  clipboard = [item];
  expect(() => cache.collect(full)).toThrow('budget');
  expect(history.canUndo).toBe(true);
  clipboard = [];
  cache.collect(full);
  expect(pictures.size).toBe(0);
  expect(history.canUndo).toBe(false);
  cache.dispose();
});

test('marquee selects any intersection but ignores empty corners outside the rotated shape', () => {
  const item = { id: '2', text: [], box: { x: 20, y: 40, w: 60, h: 20 }, angle: 90 };
  const items = [item, { id: '3', text: [] }];
  expect(intersectingShapes(items, item.box)).toEqual([item]);
  expect(intersectingShapes(items, { x: 59, y: 79, w: 4, h: 4 })).toEqual([item]);
  expect(intersectingShapes(items, { x: 50, y: 50, w: 1, h: 1 })).toEqual([item]);
  expect(intersectingShapes(items, { x: 61, y: 30, w: 4, h: 4 })).toEqual([]);
  expect(intersectingShapes([{ ...item, angle: 45 }], { x: 23, y: 73, w: 2, h: 2 })).toEqual([]);
});

test('rotation detents hold across zero, release past five degrees and allow free adjustment', () => {
  const shape = { id: '1', text: [], box: { x: -100, y: -100, w: 200, h: 200 } };
  const turn = (angle: number, previous?: number, free = false, lock = false) => {
    const radians = (angle * Math.PI) / 180;
    return rotateAt(
      shape,
      { x: 100, y: 0 },
      { x: 100 * Math.cos(radians), y: 100 * Math.sin(radians) },
      lock,
      previous,
      free,
    ).angle;
  };
  expect(turn(13)).toBe(15);
  expect(turn(19, 15)).toBe(15);
  expect(turn(20.2, 15)).toBe(20.2);
  expect(turn(19, 20.2)).toBe(19);
  expect(turn(-4, 0)).toBe(0);
  expect(turn(-4, 0, true)).toBe(356);
  expect(turn(7, 0, false, true)).toBe(0);
});

test('insertion prefers the centre and avoids a previous insertion when space permits', () => {
  const page = { x: 0, y: 0, w: 800 * emu, h: 400 * emu };
  const first = insertionBox(page, 200 * emu, 100 * emu, []);
  expect(first.x).toBe(300 * emu);
  expect(first.y).toBe(150 * emu);
  const next = insertionBox(page, 200 * emu, 100 * emu, [{ id: '2', box: first, text: [] }]);
  expect(Math.abs(next.x - first.x) >= first.w || Math.abs(next.y - first.y) >= first.h).toBe(true);
});

test('page fill and shape formatting have independent undo boundaries across saves', () => {
  const history = new EditHistory(['page']);
  const item = { ...shape('4', 10, 10), format: { bold: true, fill: 'FFF123' } };
  history.apply('page', original, [], 'E0E0E0');
  history.apply('page', original, [item]);
  history.markSaved();
  history.apply('page', original, [{ ...item, format: { ...item.format, bold: false } }]);
  expect(history.state.get('page')?.background).toBe('E0E0E0');
  history.step(false);
  expect(history.dirty).toBe(false);
  expect(history.state.get('page')?.get('4')?.format?.bold).toBe(true);
  history.step(false);
  expect(history.state.get('page')?.size).toBe(0);
  expect(history.state.get('page')?.background).toBe('E0E0E0');
  history.step(false);
  expect(history.state.size).toBe(0);
});

test('guides snap near an edge, stay off at a distance and account for rotation', () => {
  const item = shape('7', 31, 20);
  const other = shape('8', 30, 100);
  const aligned = snap([item], [other.box!], 4 * emu);
  expect(aligned.guides).toEqual({ x: 30 * emu });
  expect(aligned.items[0]!.box!.x).toBe(30 * emu);
  expect(snap([item], [other.box!], emu / 2).guides).toEqual({});
  const turn = rotateAt(item, { x: 81 * emu, y: 20 * emu }, { x: 106 * emu, y: 45 * emu }, true);
  expect(turn.angle).toBe(90);
  expect(rotatedBounds(turn).w / emu).toBeCloseTo(50);
  const grown = resizeRotated(turn, 'e', 0, 10 * emu, false);
  expect(grown.box!.w / emu).toBe(110);
  expect(rotatedBounds(grown).y).toBeCloseTo(rotatedBounds(turn).y);
});

test('undo and redo restore page order, destination and the saved revision', () => {
  const h = new EditHistory(['a', 'b']);
  h.reorder(['a', 'new', 'b'], 'a', 'new');
  h.reorder(['new', 'a', 'b'], 'new', 'new');
  h.markSaved();
  h.reorder(['new', 'b'], 'a', 'b');
  expect(h.step(false)).toBe('a');
  expect(h.dirty).toBe(false);
  expect(h.step(false)).toBe('new');
  expect(h.pages).toEqual(['a', 'new', 'b']);
  expect(h.step(false)).toBe('a');
  expect(h.pages).toEqual(['a', 'b']);
  expect(h.step(true)).toBe('new');
  expect(h.pages).toEqual(['a', 'new', 'b']);
});

const shape = (id: string, x: number, y: number): Shape => ({
  id,
  text: [id],
  box: { x: x * emu, y: y * emu, w: 100 * emu, h: 50 * emu },
});
const group = [shape('2', 30, 20), shape('3', 230, 120)];
const original = new Map(group.map((item) => [item.id, item]));

test('eight grips hold the opposite edge, respect minimum size and keep the source immutable', () => {
  const start = bounds(group);
  for (const grip of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const next = transform(group, grip, 12 * emu, 6 * emu);
    const end = bounds(next);
    expect(end.x).toBe(start.x + (grip.includes('w') ? 12 * emu : 0));
    expect(end.y).toBe(start.y + (grip.includes('n') ? 6 * emu : 0));
    expect(end.x + end.w).toBe(start.x + start.w + (grip.includes('e') ? 12 * emu : 0));
    expect(end.y + end.h).toBe(start.y + start.h + (grip.includes('s') ? 6 * emu : 0));
    const small = transform(group, grip, -900 * emu, -900 * emu);
    expect(small.every((item) => item.box!.w >= emu && item.box!.h >= emu)).toBe(true);
  }
  const locked = bounds(transform(group, 'se', 30 * emu, 0, true));
  expect(locked.w).toBe(locked.h * 2);
  expect(bounds(group)).toEqual(start);
});

test('multi-object gestures are one step and identical IDs on separate slides have independent snapshots', () => {
  const h = new EditHistory();
  expect(h.apply('a', original, group)).toBe(false);
  h.apply('a', original, transform(group, '', 10 * emu, -5 * emu));
  h.apply('b', original, [{ ...group[0]!, text: ['changed'] }]);
  h.markSaved();
  expect(h.dirty).toBe(false);
  expect(h.step(false)).toBe('b');
  expect(h.state.has('b')).toBe(false);
  expect(h.state.get('a')?.size).toBe(2);
  expect(h.dirty).toBe(true);
  expect(h.step(true)).toBe('b');
  expect(h.dirty).toBe(false);
  h.step(false);
  expect(h.step(false)).toBe('a');
  expect(h.state.size).toBe(0);
  expect(h.dirty).toBe(true);
  h.apply('a', original, transform(group, 'se', 5 * emu, 10 * emu));
  expect(h.canRedo).toBe(false);
  expect(h.state.has('b')).toBe(false);
  h.apply('a', original, group);
  expect(h.state.size).toBe(0);
});
