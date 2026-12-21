import { ELBOW_STUB, type Terminals } from './elbow';
import type { Point, Rect } from './geometry';

const CLEARANCE = 14;

function crosses(a: Point, b: Point, r: Rect): boolean {
  let lo = 0;
  let hi = 1;
  for (const axis of ['x', 'y'] as const) {
    const delta = b[axis] - a[axis];
    const min = r[axis];
    const max = min + (axis === 'x' ? r.width : r.height);
    if (!delta) {
      if (a[axis] <= min || a[axis] >= max) return false;
      continue;
    }
    const t = (min - a[axis]) / delta;
    const u = (max - a[axis]) / delta;
    lo = Math.max(lo, Math.min(t, u));
    hi = Math.min(hi, Math.max(t, u));
  }
  return hi > lo;
}

function corners(r: Rect): Point[] {
  return [r.x - CLEARANCE, r.x + r.width + CLEARANCE].flatMap((x) =>
    [r.y - CLEARANCE, r.y + r.height + CLEARANCE].map((y) => ({ x, y })),
  );
}

function detour(start: Point, end: Point, boxes: readonly Rect[]): Point[] {
  const obstacles = boxes.filter((r) => !crosses(start, start, r) && !crosses(end, end, r));
  const cost = new Map<Point, number>([[start, 0]]);
  const previous = new Map<Point, Point>();
  const todo = new Set([start, ...obstacles.flatMap(corners), end]);
  const distance = (p: Point) => cost.get(p) ?? Infinity;
  while (todo.size) {
    const a = [...todo].reduce((p, q) => (distance(p) <= distance(q) ? p : q));
    todo.delete(a);
    if (a === end) break;
    for (const b of todo) {
      const d = distance(a) + Math.hypot(b.x - a.x, b.y - a.y);
      if (d >= distance(b) || obstacles.some((r) => crosses(a, b, r))) continue;
      cost.set(b, d);
      previous.set(b, a);
    }
  }
  const via: Point[] = [];
  for (let p = previous.get(end); p && p !== start; p = previous.get(p)) via.unshift(p);
  return via;
}

const stub = (p: Point, n: Point): Point => ({
  x: p.x + n.x * ELBOW_STUB,
  y: p.y + n.y * ELBOW_STUB,
});

export function detourPoints(
  t: Terminals,
  attached: { start: boolean; end: boolean },
  waypoint?: Point,
): Point[] {
  const boxes = [attached.start ? [t.from] : [], attached.end ? [t.to] : []].flat();
  const out = attached.start ? [stub(t.start, t.startNormal)] : [];
  const back = attached.end ? [stub(t.end, t.endNormal)] : [];
  const s = out[0] ?? t.start;
  const e = back[0] ?? t.end;
  const via = waypoint
    ? [...detour(s, waypoint, boxes), waypoint, ...detour(waypoint, e, boxes)]
    : detour(s, e, boxes);
  return [t.start, ...out, ...via, ...back, t.end];
}
