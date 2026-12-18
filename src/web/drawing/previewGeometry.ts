import {
  getElement,
  isBox,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type Point,
  type Anchor,
  type Port,
  type Size,
} from '../../shared';

export type Rect = Point & Size;

export interface EdgeRoute {
  path: string;
  mid: Point;
  start: Point;
  end: Point;
  at: (t: number) => Point;
  fromAnchor: Anchor;
  toAnchor: Anchor;
  extent: Rect;
}

export function bounds(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

export function center(box: Rect): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function bezierPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  return {
    x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + tt * t * p3.x,
    y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + tt * t * p3.y,
  };
}

export function getBox(elements: BoardElements, id?: string | null): BoxElement | undefined {
  const el = id ? getElement(elements, id) : undefined;
  return el && isBox(el) ? el : undefined;
}

const normals = { n: { x: 0, y: -1 }, e: { x: 1, y: 0 }, s: { x: 0, y: 1 }, w: { x: -1, y: 0 } };
const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const shift = (a: Point, n: Point, d: number) => ({ x: a.x + n.x * d, y: a.y + n.y * d });
const pointRect = (p: Point) => ({ x: p.x, y: p.y, width: 0, height: 0 });

export function portPoint(box: Rect, port: Port): Point {
  const n = normals[port.side];
  const t = port.offset * 2 - 1;
  const x = n.x || t;
  const y = n.y || t;
  const shape = 'shape' in box ? box.shape : undefined;
  const scale =
    shape === 'ellipse' ? Math.hypot(x, y) : shape === 'diamond' ? Math.abs(x) + Math.abs(y) : 1;
  return {
    x: box.x + (box.width * (1 + x / scale)) / 2,
    y: box.y + (box.height * (1 + y / scale)) / 2,
  };
}

function automatic(from: Rect, to: Rect): Port {
  const a = center(from),
    b = center(to);
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const horizontal =
    Math.abs(dx) - (from.width + to.width) / 2 >= Math.abs(dy) - (from.height + to.height) / 2;
  return { side: horizontal ? (dx >= 0 ? 'e' : 'w') : dy >= 0 ? 's' : 'n', offset: 0.5 };
}

function terminal(box: Rect, anchor: Anchor) {
  return 'side' in anchor
    ? { p: portPoint(box, anchor), n: normals[anchor.side], box }
    : { p: anchor, n: { x: 0, y: 0 }, box: undefined };
}
type Terminal = ReturnType<typeof terminal>;
function facing(a: Terminal, b: Terminal) {
  return !a.box || (b.p.x - a.p.x) * a.n.x + (b.p.y - a.p.y) * a.n.y >= 0;
}
function control(a: Terminal, b: Terminal) {
  if (!a.box) return shift(a.p, { x: b.p.x - a.p.x, y: b.p.y - a.p.y }, 1 / 3);
  const span = Math.abs((b.p.x - a.p.x) * a.n.x + (b.p.y - a.p.y) * a.n.y);
  return shift(a.p, a.n, Math.max(24, span / 2));
}

// Open segment vs. rectangle interior. Running along a clearance boundary is legal.
function crosses(a: Point, b: Point, r: Rect) {
  let lo = 0,
    hi = 1;
  for (const axis of ['x', 'y'] as const) {
    const delta = b[axis] - a[axis],
      min = r[axis],
      max = min + (axis === 'x' ? r.width : r.height);
    if (!delta) {
      if (a[axis] <= min || a[axis] >= max) return false;
      continue;
    }
    const t = (min - a[axis]) / delta,
      u = (max - a[axis]) / delta;
    lo = Math.max(lo, Math.min(t, u));
    hi = Math.min(hi, Math.max(t, u));
  }
  return hi > lo;
}
function corners(r: Rect) {
  return [r.x - 14, r.x + r.width + 14].flatMap((x) =>
    [r.y - 14, r.y + r.height + 14].map((y) => ({ x, y })),
  );
}

// At most two obstacles and eight corners. Keep the user's bend even inside a box.
function detour(start: Point, end: Point, boxes: Rect[]) {
  const obstacles = boxes.filter((r) => !crosses(start, start, r) && !crosses(end, end, r));
  const nodes = [start, ...obstacles.flatMap(corners), end];
  const cost = new Map<Point, number>([[start, 0]]);
  const previous = new Map<Point, Point>();
  const todo = new Set(nodes);
  const distance = (p: Point) => cost.get(p) ?? Infinity;
  while (todo.size) {
    const a = [...todo].reduce((p, q) => (distance(p) < distance(q) ? p : q));
    todo.delete(a);
    if (a === end) break;
    for (const b of todo) {
      const d = distance(a) + dist(a, b);
      if (d >= distance(b) || obstacles.some((r) => crosses(a, b, r))) continue;
      cost.set(b, d);
      previous.set(b, a);
    }
  }
  const via: Point[] = [];
  for (let p = previous.get(end); p && p !== start; p = previous.get(p)) via.unshift(p);
  return via;
}

function polyline(a: Terminal, b: Terminal, bend?: Point | null) {
  const boxes = [a.box, b.box].flatMap((box) => (box ? [box] : []));
  const s = shift(a.p, a.n, 24),
    e = shift(b.p, b.n, 24);
  const via = bend
    ? [...detour(s, bend, boxes), bend, ...detour(bend, e, boxes)]
    : detour(s, e, boxes);
  const points = [a.p, ...(a.box ? [s] : []), ...via, ...(b.box ? [e] : []), b.p];
  const path = points.map((p, i) => (i ? 'L' : 'M') + p.x + ',' + p.y).join(' ');
  const segments = points.slice(1).map((q, i) => {
    const p = points[i] ?? a.p;
    return { p, q, len: dist(p, q) };
  });
  const total = segments.reduce((d, segment) => d + segment.len, 0);
  function at(t: number) {
    let left = t * total;
    for (const { p, q, len } of segments) {
      if (left <= len && len) return shift(p, { x: q.x - p.x, y: q.y - p.y }, left / len);
      left -= len;
    }
    return b.p;
  }
  return { path, at, extent: bounds(points.map(pointRect)) };
}
function smooth(a: Terminal, b: Terminal) {
  const start = a.p,
    end = b.p,
    c1 = control(a, b),
    c2 = control(b, a);
  const path = `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${end.x},${end.y}`;
  return {
    path,
    at: (t: number) => bezierPoint(start, c1, c2, end, t),
    extent: bounds([start, c1, c2, end].map(pointRect)),
  };
}
type Geometry = Pick<ConnectorElement, 'fromAnchor' | 'toAnchor' | 'waypoint'>;
export function curve(from: Rect, to: Rect, edge: Geometry = {}): EdgeRoute {
  const auto = automatic(from, to);
  const fromAnchor = edge.fromAnchor ?? auto;
  const opposite = { n: 's', s: 'n', e: 'w', w: 'e' } as const;
  const toAnchor = edge.toAnchor ?? { side: opposite[auto.side], offset: 0.5 };
  const a = terminal(from, fromAnchor),
    b = terminal(to, toAnchor);
  const line =
    !edge.waypoint && facing(a, b) && facing(b, a) ? smooth(a, b) : polyline(a, b, edge.waypoint);
  return { ...line, mid: line.at(0.5), start: a.p, end: b.p, fromAnchor, toAnchor };
}

function target(elements: BoardElements, id: string | null, anchor?: Anchor | null) {
  return id === null && anchor && 'x' in anchor ? pointRect(anchor) : getBox(elements, id);
}
export function connection(elements: BoardElements, edge: ConnectorElement) {
  const from = target(elements, edge.fromId, edge.fromAnchor);
  const to = target(elements, edge.toId, edge.toAnchor);
  return from && to ? curve(from, to, edge) : undefined;
}
export function drawingBounds(elements: BoardElements) {
  return Object.values(elements).flatMap((e): Rect[] => {
    if (isBox(e)) return [e];
    const route = connection(elements, e);
    return route ? [route.extent] : [];
  });
}
export function dashPattern(edge: ConnectorElement) {
  const w = edge.strokeWidth ?? 2;
  if (edge.lineStyle === 'dashed') return 4 * w + ' ' + 3 * w;
  if (edge.lineStyle === 'dotted') return '0 ' + 3 * w;
  return undefined;
}
