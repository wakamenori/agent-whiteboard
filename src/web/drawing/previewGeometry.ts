import {
  getElement,
  isBox,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type Point,
  type Size,
} from '../../shared';

export type Rect = Point & Size;

export interface EdgeRoute {
  path: string;
  mid: Point;
  start: Point;
  end: Point;
  c1: Point;
  c2: Point;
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

export function bezierTangent(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
}

export function curve(from: Rect, to: Rect): EdgeRoute {
  const a = center(from);
  const b = center(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const horizontal =
    Math.abs(dx) - (from.width + to.width) / 2 >= Math.abs(dy) - (from.height + to.height) / 2;
  const sx = horizontal ? Math.sign(dx || 1) : 0;
  const sy = horizontal ? 0 : Math.sign(dy || 1);
  const start = { x: a.x + (sx * from.width) / 2, y: a.y + (sy * from.height) / 2 };
  const end = { x: b.x - (sx * to.width) / 2, y: b.y - (sy * to.height) / 2 };
  const span = Math.max(24, Math.abs(horizontal ? end.x - start.x : end.y - start.y) / 2);
  const c1 = { x: start.x + sx * span, y: start.y + sy * span };
  const c2 = { x: end.x - sx * span, y: end.y - sy * span };
  const mid = bezierPoint(start, c1, c2, end, 0.5);
  const path = `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${end.x},${end.y}`;
  return { path, mid, start, end, c1, c2 };
}

export function getBox(elements: BoardElements, id?: string): BoxElement | undefined {
  const el = id ? getElement(elements, id) : undefined;
  return el && isBox(el) ? el : undefined;
}

export function connection(elements: BoardElements, edge: ConnectorElement): EdgeRoute | undefined {
  const from = getBox(elements, edge.fromId);
  const to = getBox(elements, edge.toId);
  if (from && to) return curve(from, to);
  return undefined;
}
