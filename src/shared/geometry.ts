import {
  getElement,
  isBox,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type ConnectorEndpoint,
} from './schema';
import type { Size } from './sizing';

export interface Point {
  x: number;
  y: number;
}

export type Rect = Point & Size;

export interface EdgeRoute {
  path: string;
  mid: Point;
  start: Point;
  end: Point;
  c1: Point;
  c2: Point;
}

export function bounds(boxes: readonly Rect[]): Rect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    if (box.x < minX) minX = box.x;
    if (box.y < minY) minY = box.y;
    if (box.x + box.width > maxX) maxX = box.x + box.width;
    if (box.y + box.height > maxY) maxY = box.y + box.height;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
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

export function endpointRect(
  elements: BoardElements,
  endpoint: ConnectorEndpoint,
): Rect | undefined {
  if (endpoint.kind === 'point') {
    return { x: endpoint.x, y: endpoint.y, width: 0, height: 0 };
  }
  return getBox(elements, endpoint.id);
}

export function connectorRoute(
  elements: BoardElements,
  edge: ConnectorElement,
): EdgeRoute | undefined {
  const from = endpointRect(elements, edge.start);
  const to = endpointRect(elements, edge.end);
  if (from && to) return curve(from, to);
  return undefined;
}

export function translateConnectorPoints(
  edge: ConnectorElement,
  dx: number,
  dy: number,
): ConnectorElement {
  const start =
    edge.start.kind === 'point'
      ? { kind: 'point' as const, x: edge.start.x + dx, y: edge.start.y + dy }
      : edge.start;
  const end =
    edge.end.kind === 'point'
      ? { kind: 'point' as const, x: edge.end.x + dx, y: edge.end.y + dy }
      : edge.end;
  return start === edge.start && end === edge.end ? edge : { ...edge, start, end };
}

export function elementWorldBounds(elements: BoardElements, el: BoardElement): Rect | undefined {
  if (isBox(el)) {
    return { x: el.x, y: el.y, width: el.width, height: el.height };
  }
  const rects: Rect[] = [];
  const startRect = endpointRect(elements, el.start);
  const endRect = endpointRect(elements, el.end);
  if (startRect) rects.push(startRect);
  if (endRect) rects.push(endRect);
  const route = connectorRoute(elements, el);
  if (route) {
    for (let i = 1; i < 8; i++) {
      const p = bezierPoint(route.start, route.c1, route.c2, route.end, i / 8);
      rects.push({ x: p.x, y: p.y, width: 0, height: 0 });
    }
  }
  return rects.length > 0 ? bounds(rects) : undefined;
}

export function elementsWorldBounds(
  elements: BoardElements,
  list: Iterable<BoardElement>,
): Rect | undefined {
  const rects: Rect[] = [];
  for (const el of list) {
    const rect = elementWorldBounds(elements, el);
    if (rect) rects.push(rect);
  }
  return rects.length > 0 ? bounds(rects) : undefined;
}
