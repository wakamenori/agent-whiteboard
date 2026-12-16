import { nanoid } from 'nanoid';
import {
  getAncestorSectionIds, getDescendantIds, getElement, isBox, type BoardElement, type BoardElements,
  type BoardOperation, type BoxElement, type Point,
} from '../../shared';
import { center, sectionAt, type Rect } from './geometry';
import type { Layout } from './Toolbar';

export function expanded(elements: BoardElements, items: BoardElement[]) {
  const ids = new Set(items.flatMap(e => e.type === 'section' ? [e.id, ...getDescendantIds(elements, e.id)] : [e.id]));
  return Object.values(elements).filter(e => ids.has(e.id));
}

export function duplicate(elements: BoardElements, items: BoardElement[]) {
  const originals = expanded(elements, items);
  const copies = new Map(originals.map(e => [e.id, e.type + '_' + nanoid(10)]));
  for (const e of Object.values(elements)) {
    if (e.type === 'connector' && copies.has(e.fromId) && copies.has(e.toId) && !copies.has(e.id)) {
      originals.push(e);
      copies.set(e.id, 'connector_' + nanoid(10));
    }
  }
  const order = (e: BoardElement) => e.type === 'connector' ? Infinity : getAncestorSectionIds(elements, e.id).length;
  const operations = originals.sort((a, b) => order(a) - order(b)).map((e): BoardOperation => {
    const id = copies.get(e.id)!;
    const sectionId = e.sectionId ? copies.get(e.sectionId) ?? e.sectionId : null;
    const common = { id, sectionId, zIndex: undefined };
    return { op: 'upsert', element: e.type === 'connector'
      ? { ...e, ...common, fromId: copies.get(e.fromId) ?? e.fromId, toId: copies.get(e.toId) ?? e.toId }
      : { ...e, ...common, x: e.x + 28, y: e.y + 28 } };
  });
  return { operations, ids: items.map(item => copies.get(item.id)!) };
}

export function arrange(elements: BoardElements, items: BoardElement[], mode: Layout): BoardOperation[] {
  const op = mode === 'grid' ? { op: 'layout', mode } as const : { op: 'layout', mode: 'flow', direction: mode } as const;
  if (!items.length) return [op];
  if (items.length === 1 && items[0]?.type === 'section') return [{ ...op, sectionId: items[0].id }];
  const ids = new Set(items.map(e => e.id));
  const groups = new Map<string | null, string[]>();
  for (const e of items.filter(isBox)) {
    if (getAncestorSectionIds(elements, e.id).some(id => ids.has(id))) continue;
    const key = e.sectionId ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e.id);
  }
  return Array.from(groups.values(), elementIds => ({ ...op, elementIds }));
}

export function resize(box: BoxElement, handle: string, delta: Point): BoxElement {
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');
  const width = west || east ? Math.max(32, box.width + (west ? -delta.x : delta.x)) : box.width;
  const height = north || south ? Math.max(28, box.height + (north ? -delta.y : delta.y)) : box.height;
  return {
    ...box,
    width,
    height,
    x: box.x + (west ? box.width - width : 0),
    y: box.y + (north ? box.height - height : 0),
  };
}

export function moveOperations(elements: BoardElements, moved: BoardElements, resizing: boolean): BoardOperation[] {
  const moving = new Set(Object.keys(moved));
  const operations: BoardOperation[] = [];
  for (const e of Object.values(moved).filter(isBox)) {
    const current = getElement(elements, e.id);
    if (!current || !isBox(current)) continue;
    const { x, y, width, height } = e;
    const patch: Partial<Rect> & { sectionId?: string | null } = resizing ? { x, y, width, height } : { x, y };
    if (!resizing && !(e.sectionId && moving.has(e.sectionId))) {
      const sectionId = sectionAt(elements, center(e), moving);
      if (sectionId !== (e.sectionId ?? null)) patch.sectionId = sectionId;
    }
    operations.push({ op: 'update', id: e.id, patch });
  }
  return operations;
}
