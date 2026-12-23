import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  BoardOperationSchema,
  connectorRoute,
  portPoint,
  routePointAndTangent,
  type AnchorSide,
  type BoardDocument,
  type ElementPatch,
  type Point,
} from '../../src/shared';
import { boardWith, connector, element, section, sticky } from '../shared/helpers';
import {
  currentWire,
  linePanel,
  moveWire,
  snapPort,
  startWire,
  stepHandle,
  wireUpdate,
  type WireEdit,
} from '../../src/web/board/canvas/connector';
import { segmentHandles } from '../../src/web/board/canvas/segments';
import { duplicate, moveOperations } from '../../src/web/board/canvas/actions';
import { stepNudgeSession } from '../../src/web/board/canvas/gestures';
import { restore } from '../../src/web/board/state/undo';

const card = (id: string, x: number, y: number) => sticky(id, { x, y, width: 192, height: 176 });
const original = boardWith(
  card('a', 0, 0),
  card('b', 390, 110),
  card('c', -270, 250),
  connector('l', 'a', 'b', { label: 'original', color: 'blue', startHead: 'arrow' }),
);
const bottom = { x: -174, y: 426 };
const line = (board: BoardDocument) => element(board, 'l', 'connector');
function route(board: BoardDocument) {
  const result = connectorRoute(board.elements, line(board));
  if (!result) throw Error('no route');
  return result;
}
const at = (board: BoardDocument, t: number) => routePointAndTangent(route(board), t).point;
function update(board: BoardDocument, patch: ElementPatch) {
  return applyOperations(board, [{ op: 'update', id: 'l', patch }]).board;
}
function handle(board: BoardDocument, field: string, grab?: Point) {
  const edit = startWire(board.elements, 'l', field, grab);
  if (!edit) throw Error('missing handle: ' + field);
  return edit;
}
function drag(board: BoardDocument, field: string, p: Point, zoom = 1, grab?: Point) {
  const edit = handle(board, field, grab);
  return { ...edit, draft: moveWire(board.elements, edit, p, zoom) };
}
function step(board: BoardDocument, field: string, side: AnchorSide, distance: number) {
  const edit = handle(board, field);
  return wireUpdate(board.elements, { ...edit, draft: stepHandle(edit, side, distance) });
}
function save(board: BoardDocument, op: ReturnType<typeof wireUpdate>) {
  if (!op) throw Error('missing update');
  return applyOperations(board, [BoardOperationSchema.parse(op)]).board;
}
const commit = (board: BoardDocument, edit: WireEdit) =>
  save(board, wireUpdate(board.elements, edit));
function undo(before: BoardDocument, after: BoardDocument, live = after) {
  return applyOperations(live, restore(after, before, live)).board;
}
function insideAny(board: BoardDocument, ids: string[], p: Point) {
  return ids.some((id) => {
    const b = element(board, id, 'sticky');
    return p.x > b.x && p.x < b.x + b.width && p.y > b.y && p.y < b.y + b.height;
  });
}
const samples = Array.from({ length: 99 }, (_, i) => (i + 1) / 100);

describe('connector gestures', () => {
  it('pins the ungrabbed automatic end and saves the preview without touching concurrent text', () => {
    const edit = drag(original, 'end', bottom);
    const during = update(original, { label: 'external' });
    const saved = commit(during, edit);
    const preview = connectorRoute(during.elements, { ...line(during), ...edit.draft?.patch });
    const loaded = BoardDocumentSchema.parse(JSON.parse(JSON.stringify(saved)));
    expect(route(loaded).start).toEqual({ x: 192, y: 88 });
    expect(route(loaded).end).toEqual(bottom);
    expect(route(loaded).path).toEqual(preview?.path);
    expect(line(loaded)).toEqual({
      ...line(during),
      start: { kind: 'box', id: 'a', side: 'right' },
      end: { kind: 'box', id: 'c', side: 'bottom' },
    });
    expect(line(undo(during, saved))).toEqual(line(during));
  });

  it('routes an elbow around both boxes when their ports point away from each other', () => {
    const saved = commit(original, drag(original, 'end', bottom));
    expect(route(saved).path).toContain('Q');
    for (const t of samples) expect(insideAny(saved, ['a', 'c'], at(saved, t))).toBe(false);
  });

  it.each([
    { routing: 'elbow', rounded: true },
    { routing: 'straight', rounded: false },
  ] as const)('keeps $routing routing and passes through a manual bend', ({ routing, rounded }) => {
    const r = route(update(original, { routing, waypoint: { x: 200, y: 400 } }));
    expect(r.points).toContainEqual({ x: 200, y: 400 });
    expect(r.start).toEqual({ x: 192, y: 88 });
    expect(r.end).toEqual({ x: 390, y: 198 });
    expect(r.path.includes('Q200,400')).toBe(rounded);
  });

  it('keeps every elbow segment orthogonal through a manual bend', () => {
    const r = route(update(original, { routing: 'elbow', waypoint: { x: 200, y: 400 } }));
    const points = r.points;
    expect(points.length).toBeGreaterThan(3);
    const slanted = points.slice(1).filter((p, i) => p.x !== points[i]?.x && p.y !== points[i]?.y);
    expect(slanted).toEqual([]);
  });

  it('rounds corners while preserving explicit port offsets', () => {
    expect(route(original).path).toContain('Q291,88');
    const facing = update(original, { end: { kind: 'box', id: 'b', side: 'top', offset: 0.25 } });
    expect(route(facing).path).toContain('Q');
    expect(route(facing).end).toEqual({ x: 438, y: 110 });
  });

  it('can move the start along the same card and tracks resizing proportionally', () => {
    const board = commit(original, drag(original, 'start', { x: 48, y: 0 }));
    expect(route(board).end).toEqual(route(original).end);
    expect(line(board).start).toEqual({ kind: 'box', id: 'a', side: 'top', offset: 0.25 });
    const moved = applyOperations(board, [
      { op: 'update', id: 'a', patch: { x: 20, width: 400 } },
    ]).board;
    expect(route(moved).start).toEqual({ x: 120, y: 0 });
  });

  it('does not write on click, return to the origin or drop on the fixed card', () => {
    const edit = startWire(original.elements, 'l', 'end');
    if (!edit) throw Error('missing line');
    expect(wireUpdate(original.elements, edit)).toBeUndefined();
    for (const p of [route(original).end, { x: 40, y: 90 }]) {
      expect(wireUpdate(original.elements, drag(original, 'end', p))).toBeUndefined();
    }
    expect(startWire(original.elements, 'l', 'fromId')).toBeUndefined();
    expect(startWire(original.elements, 'a', 'end')).toBeUndefined();
  });

  it('rejects stale targets, deleted lines and concurrent rewiring', () => {
    const edit = drag(original, 'end', bottom);
    for (const id of ['c', 'l']) {
      const live = applyOperations(original, [{ op: 'delete', id }]).board;
      expect(wireUpdate(live.elements, edit)).toBeUndefined();
    }
    const moved = applyOperations(original, [{ op: 'update', id: 'c', patch: { x: -260 } }]).board;
    expect(wireUpdate(moved.elements, edit)).toBeUndefined();
    const rewired = update(original, { start: { kind: 'box', id: 'a', side: 'left' } });
    expect(currentWire(rewired.elements, edit)).toBeUndefined();
    const bent = update(original, { waypoint: { x: 1, y: 2 } });
    expect(currentWire(bent.elements, edit)).toBeUndefined();
  });

  it('undo keeps an external retarget together with its own side', () => {
    const saved = commit(original, drag(original, 'end', bottom));
    const live = update(saved, {
      end: { kind: 'box', id: 'b', side: 'left', offset: 0.2 },
      label: 'external',
    });
    expect(line(undo(original, saved, live))).toMatchObject({
      end: { kind: 'box', id: 'b', side: 'left', offset: 0.2 },
      label: 'external',
    });
  });

  it('supports two free ends, a manual bend, and reattachment', () => {
    const a = { x: -600, y: -100 },
      b = { x: 700, y: 100 };
    const straight = update(original, { routing: 'straight' });
    const first = commit(straight, drag(straight, 'end', b));
    const free = commit(first, drag(first, 'start', a));
    expect(line(free)).toMatchObject({
      start: { kind: 'point', ...a },
      end: { kind: 'point', ...b },
    });
    const manual = commit(free, drag(free, 'waypoint', { x: 90, y: 500 }));
    expect(line(manual).waypoint).toEqual({ x: 90, y: 500 });
    expect(route(manual)).toMatchObject({ start: a, end: b });
    expect(route(manual).path).toContain('L90,500');
    expect(line(undo(straight, first))).toEqual(line(straight));
    const attached = commit(manual, drag(manual, 'start', bottom));
    expect(route(attached).start).toEqual(bottom);
    expect(route(attached).end).toEqual(b);
    expect(line(undo(manual, attached))).toEqual(line(manual));
  });

  it('moves a bend, a free end and a box end from the keyboard', () => {
    const straight = update(original, { routing: 'straight' });
    const mid = at(straight, 0.32);
    const bent = save(straight, step(straight, 'waypoint', 'right', 10));
    expect(line(bent).waypoint).toEqual({ x: mid.x + 10, y: mid.y });
    const side = save(original, step(original, 'end', 'top', 10));
    expect(line(side).end).toEqual({ kind: 'box', id: 'b', side: 'top' });
    expect(line(side).start).toEqual({ kind: 'box', id: 'a', side: 'right' });
    expect(step(side, 'end', 'top', 10)).toBeUndefined();
    const free = commit(original, drag(original, 'end', { x: 700, y: 100 }));
    const nudged = save(free, step(free, 'end', 'bottom', 8));
    expect(line(nudged).end).toEqual({ kind: 'point', x: 700, y: 108 });
  });

  it.each([0.25, 1, 2])('keeps snap hysteresis in screen pixels at zoom %s', (zoom) => {
    const elements = original.elements;
    const near = (d: number) => ({ x: bottom.x, y: bottom.y + d / zoom });
    const snap = snapPort(elements, 'a', near(31), zoom);
    expect(snap?.port).toEqual({ side: 'bottom', offset: 0.5 });
    expect(snapPort(elements, 'a', near(36), zoom)).toBeUndefined();
    expect(snapPort(elements, 'a', near(36), zoom, snap)?.box.id).toBe('c');
    expect(snapPort(elements, 'a', near(43), zoom, snap)).toBeUndefined();
  });

  it('keeps the previous side through small movements near a corner', () => {
    const box = element(original, 'c', 'sticky');
    const snap = { box, port: { side: 'right', offset: 1 } as const };
    const side = (x: number) => snapPort(original.elements, 'a', { x, y: 426 }, 1, snap)?.port.side;
    expect(side(-80)).toBe('right');
    expect(side(-90)).toBe('bottom');
    expect(portPoint(box, { side: 'bottom', offset: 0.5 })).toEqual(bottom);
  });

  it('allows a free end inside a section', () => {
    const board = boardWith(section('s', { x: 0, y: 0, width: 800, height: 500 }));
    expect(snapPort(board.elements, null, { x: 320, y: 110 }, 1)).toBeUndefined();
    expect(snapPort(board.elements, null, { x: 320, y: 10 }, 1)?.port.side).toBe('top');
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

it('translates a pinned bend only when both connected cards move together', () => {
  const doc = applyOperations(original, [
    { op: 'update', id: 'l', patch: { waypoint: { x: 200, y: 50 } } },
  ]).board;
  const a = element(doc, 'a', 'sticky'),
    b = element(doc, 'b', 'sticky');
  const move = (selected: (typeof a)[]) => {
    const { preview } = stepNudgeSession(undefined, doc.elements, selected, 10, 5);
    return applyOperations(doc, moveOperations(doc.elements, preview, false)).board;
  };
  expect(line(move([a])).waypoint).toEqual({ x: 200, y: 50 });
  expect(line(move([a, b])).waypoint).toEqual({ x: 210, y: 55 });
});

describe('editing an elbow on the canvas', () => {
  const board = boardWith(
    sticky('a', { x: 0, y: 0, width: 120, height: 100 }),
    sticky('b', { x: 400, y: 140, width: 120, height: 100 }),
    connector('l', 'a', 'b', { routing: 'elbow' }),
  );
  const slide = (x: number) => drag(board, 'segment-1', { x, y: 95 }, 1, { x: 265, y: 120 });

  it('moves the vertical segment by the pointer delta, keeps both ends and undoes only the bend', () => {
    const edit = slide(325);
    const live = update(board, { label: 'CLI' });
    const saved = commit(live, edit);
    const loaded = BoardDocumentSchema.parse(JSON.parse(JSON.stringify(saved)));
    const preview = connectorRoute(board.elements, { ...line(board), ...edit.draft?.patch });
    expect(route(loaded).path).toBe(preview?.path);
    expect(route(loaded)).toMatchObject({
      points: [
        { x: 120, y: 50 },
        { x: 320, y: 50 },
        { x: 320, y: 190 },
        { x: 400, y: 190 },
      ],
    });
    expect(line(loaded).label).toBe('CLI');
    expect(line(undo(live, saved, loaded))).toEqual(line(live));
    expect(route(update(saved, { waypoint: null }))).toEqual(route(board));
  });

  it('does not write when dragged back, nudged in the wrong direction or edited against stale geometry', () => {
    expect(wireUpdate(board.elements, slide(265))).toBeUndefined();
    expect(step(board, 'segment-1', 'top', 10)).toBeUndefined();
    const saved = save(board, step(board, 'segment-1', 'right', 10));
    expect(route(saved).mid.x).toBe(270);
    const moved = applyOperations(board, [{ op: 'update', id: 'b', patch: { y: 200 } }]).board;
    for (const live of [moved, saved, update(board, { routing: 'straight' })]) {
      expect(wireUpdate(live.elements, slide(325))).toBeUndefined();
    }
  });

  it('keeps keyboard focus on the segment pulled out of an aligned line', () => {
    const aligned = applyOperations(board, [{ op: 'update', id: 'b', patch: { y: 0 } }]).board;
    const edit = handle(aligned, 'segment-0');
    const draft = stepHandle(edit, 'bottom', 1);
    const bent = commit(aligned, { ...edit, draft });
    const next = save(bent, step(bent, 'segment-' + draft?.movedIndex, 'bottom', 1));
    expect(route(next).mid).toEqual({ x: 260, y: 52 });
  });

  it('moves the adjusted path with both cards, including when duplicated', () => {
    const saved = commit(board, slide(325));
    const cards = [element(saved, 'a', 'sticky'), element(saved, 'b', 'sticky')];
    const { preview } = stepNudgeSession(undefined, saved.elements, cards, 10, 5);
    const moved = applyOperations(saved, moveOperations(saved.elements, preview, false)).board;
    expect(route(moved).points).toEqual([
      { x: 130, y: 55 },
      { x: 330, y: 55 },
      { x: 330, y: 195 },
      { x: 410, y: 195 },
    ]);
    const copies = applyOperations(saved, duplicate(saved.elements, cards).operations).board;
    const copy = Object.values(copies.elements).find((e) => e.type === 'connector' && e.id !== 'l');
    if (copy?.type !== 'connector') throw Error('missing copied line');
    expect(connectorRoute(copies.elements, copy)?.points).toEqual([
      { x: 148, y: 78 },
      { x: 348, y: 78 },
      { x: 348, y: 218 },
      { x: 428, y: 218 },
    ]);
  });

  it('keeps handles off the label and out of the endpoint hit areas when zoomed out', () => {
    const r = route(board);
    const handles = segmentHandles(r, 1, 'label', r.mid);
    expect(handles.map((h) => h.vertical)).toEqual([false, true, false]);
    const bar = handles.find((h) => h.vertical);
    if (!bar) throw Error('missing handle');
    expect(bar.point.x).toBe(260);
    expect(Math.abs(bar.point.y - r.mid.y)).toBeGreaterThan(24);
    expect(segmentHandles(r, 0.25, undefined, undefined).map((h) => h.index)).toEqual([1]);
  });
});
