import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  BoardOperationSchema,
  type BoardDocument,
  type ElementPatch,
  type Point,
} from '../../src/shared';
import { boardWith, sticky, connector, element, section } from '../shared/helpers';
import {
  currentWire,
  linePanel,
  moveWire,
  snapPort,
  startWire,
  wireUpdate,
  type WireEdit,
} from '../../src/web/board/canvas/connector';
import { connection, portPoint } from '../../src/web/board/canvas/geometry';
import { restore } from '../../src/web/board/state/undo';

const card = (id: string, x: number, y: number) => sticky(id, { x, y, width: 192, height: 176 });
const original = boardWith(
  card('a', 0, 0),
  card('b', 390, 110),
  card('c', -270, 250),
  connector('l', 'a', 'b', {
    label: 'original',
    color: 'blue',
    startHead: 'arrow',
    endHead: 'none',
  }),
);
const bottom = { x: -174, y: 426 };
const line = (board: BoardDocument) => element(board, 'l', 'connector');
function route(board: BoardDocument) {
  const result = connection(board.elements, line(board));
  if (!result) throw Error('no route');
  return result;
}
function update(board: BoardDocument, patch: ElementPatch) {
  return applyOperations(board, [{ op: 'update', id: 'l', patch }]).board;
}
function drag(board: BoardDocument, field: WireEdit['field'], p: Point) {
  const edit = startWire(board.elements, 'l', field);
  if (!edit) throw Error('no handle');
  return { ...edit, draft: moveWire(board.elements, edit, p, 1) };
}
function commit(board: BoardDocument, edit: WireEdit) {
  const op = wireUpdate(board.elements, edit);
  if (!op) throw Error('missing update');
  return applyOperations(board, [BoardOperationSchema.parse(op)]).board;
}
function undo(before: BoardDocument, after: BoardDocument, live = after) {
  return applyOperations(live, restore(after, before, live)).board;
}
describe('connector gestures', () => {
  it('pins the ungrabbed legacy end and saves the preview without touching concurrent text', () => {
    const edit = drag(original, 'toId', bottom);
    const during = update(original, { label: 'external' });
    const saved = commit(during, edit);
    const preview = connection(during.elements, { ...line(during), ...edit.draft?.patch });
    const loaded = BoardDocumentSchema.parse(JSON.parse(JSON.stringify(saved)));
    expect(route(loaded).start).toEqual({ x: 192, y: 88 });
    expect(route(loaded).end).toEqual(bottom);
    expect(route(loaded).path).toEqual(preview?.path);
    expect(line(loaded)).toEqual({
      ...line(during),
      fromAnchor: { side: 'e', offset: 0.5 },
      toId: 'c',
      toAnchor: { side: 's', offset: 0.5 },
    });
    expect(line(undo(during, saved))).toEqual(line(during));
  });
  it('routes around both boxes when their ports point away from each other', () => {
    const r = route(commit(original, drag(original, 'toId', bottom)));
    for (const t of Array.from({ length: 99 }, (_, i) => (i + 1) / 100)) {
      const p = r.at(t);
      for (const id of ['a', 'c']) {
        const b = element(original, id, 'sticky');
        expect(p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height).toBe(false);
      }
    }
  });
  it('can move the start along the same card and tracks resizing proportionally', () => {
    const board = commit(original, drag(original, 'fromId', { x: 48, y: 0 }));
    expect(route(board).end).toEqual(route(original).end);
    expect(line(board).fromAnchor).toEqual({ side: 'n', offset: 0.25 });
    const moved = applyOperations(board, [
      { op: 'update', id: 'a', patch: { x: 20, width: 400 } },
    ]).board;
    expect(route(moved).start).toEqual({ x: 120, y: 0 });
  });
  it('does not write on click, return to the origin or drop on the fixed card', () => {
    const edit = startWire(original.elements, 'l', 'toId');
    if (!edit) throw Error('missing line');
    expect(wireUpdate(original.elements, edit)).toBeUndefined();
    for (const p of [route(original).end, { x: 40, y: 90 }]) {
      expect(wireUpdate(original.elements, drag(original, 'toId', p))).toBeUndefined();
    }
  });
  it('rejects stale targets, deleted lines and concurrent rewiring', () => {
    const edit = drag(original, 'toId', bottom);
    for (const id of ['c', 'l']) {
      const live = applyOperations(original, [{ op: 'delete', id }]).board;
      expect(wireUpdate(live.elements, edit)).toBeUndefined();
    }
    expect(
      currentWire(update(original, { fromAnchor: { side: 'w', offset: 0.5 } }).elements, edit),
    ).toBeUndefined();
  });
  it('undo does not combine an external target id with a previous anchor', () => {
    const saved = commit(original, drag(original, 'toId', bottom));
    const live = update(saved, {
      toId: 'b',
      toAnchor: { side: 'w', offset: 0.2 },
      label: 'external',
    });
    expect(line(undo(original, saved, live))).toMatchObject({
      toId: 'b',
      toAnchor: { side: 'w', offset: 0.2 },
      label: 'external',
    });
  });
  it('supports two free ends, a manual bend, and reattachment', () => {
    const a = { x: -600, y: -100 },
      b = { x: 700, y: 100 };
    const first = commit(original, drag(original, 'toId', b));
    const free = commit(first, drag(first, 'fromId', a));
    const manual = commit(free, drag(free, 'waypoint', { x: 90, y: 500 }));
    expect(route(manual)).toMatchObject({ start: a, end: b });
    expect(route(manual).path).toContain('L90,500');
    expect(route(undo(free, manual)).path).toEqual(route(free).path);
    expect(line(undo(original, first))).toEqual(line(original));
    const attached = commit(manual, drag(manual, 'fromId', bottom));
    expect(route(attached).start).toEqual(bottom);
    expect(route(attached).end).toEqual(b);
    expect(line(undo(manual, attached))).toEqual(line(manual));
  });
  it('undo restores implicit defaults for stroke and weight', () => {
    const styled = update(original, { lineStyle: 'dotted', strokeWidth: 4 });
    expect(line(undo(original, styled))).toEqual(line(original));
  });
  it.each([0.25, 1, 2])('keeps snap hysteresis in screen pixels at zoom %s', (zoom) => {
    const elements = original.elements;
    const near = (d: number) => ({ x: bottom.x, y: bottom.y + d / zoom });
    const snap = snapPort(elements, 'a', near(31), zoom);
    expect(snap?.port.side).toBe('s');
    expect(snapPort(elements, 'a', near(36), zoom)).toBeUndefined();
    expect(snapPort(elements, 'a', near(36), zoom, snap)?.box.id).toBe('c');
    expect(snapPort(elements, 'a', near(43), zoom, snap)).toBeUndefined();
  });
  it('keeps the previous side through small movements near a corner', () => {
    const box = element(original, 'c', 'sticky');
    const snap = { box, port: { side: 'e', offset: 1 } as const };
    const at = (x: number) => snapPort(original.elements, 'a', { x, y: 426 }, 1, snap)?.port.side;
    expect(at(-80)).toBe('e');
    expect(at(-90)).toBe('s');
    expect(portPoint(box, { side: 's', offset: 0.5 })).toEqual(bottom);
  });
  it('allows a free end inside a section', () => {
    const board = boardWith(section('s', { x: 0, y: 0, width: 800, height: 500 }));
    expect(snapPort(board.elements, null, { x: 320, y: 110 }, 1)).toBeUndefined();
    expect(snapPort(board.elements, null, { x: 320, y: 10 }, 1)?.port.side).toBe('n');
  });
  it('leaves the line and cards clear when placing the panel', () => {
    const r = route(original);
    const screen = (p: Point) => ({ x: p.x + 420, y: p.y + 220 });
    const cards = ['a', 'b'].map((id) => {
      const box = element(original, id, 'sticky');
      return { ...box, ...screen(box) };
    });
    const p = linePanel(r, screen, 1440, 900, cards);
    for (const box of cards) expect(p.y + 50 < box.y || p.y > box.y + box.height).toBe(true);
  });
});
