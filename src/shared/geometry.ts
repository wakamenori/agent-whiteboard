import {
  getElement,
  isBox,
  type AnchorSide,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type ConnectorEndpoint,
  type ConnectorRouting,
  type ShapeKind,
} from './schema';
import { detourPoints } from './detour';
import { elbowPoints, type Terminals } from './elbow';
import type { Size } from './sizing';

export interface Point {
  x: number;
  y: number;
}

export type Rect = Point & Size;

export interface Port {
  side: AnchorSide;
  offset: number;
}

interface RouteBase {
  path: string;
  mid: Point;
  start: Point;
  end: Point;
  startPort?: Port;
  endPort?: Port;
}

export type BezierEdgeRoute = RouteBase & { kind: 'bezier'; c1: Point; c2: Point };
export type PolylineEdgeRoute = RouteBase & { kind: 'polyline'; points: Point[] };
export type EdgeRoute = BezierEdgeRoute | PolylineEdgeRoute;

const CORNER_RADIUS = 16;
const EPSILON = 1e-6;

export const SIDE_NORMALS: Readonly<Record<AnchorSide, Point>> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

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

const pointRect = (p: Point): Rect => ({ x: p.x, y: p.y, width: 0, height: 0 });
const near = (a: number, b: number) => Math.abs(a - b) <= EPSILON;

function polylinePointAndTangent(
  points: readonly Point[],
  t: number,
): { point: Point; tangent: Point } {
  const first = points[0] ?? { x: 0, y: 0 };
  const last = points[points.length - 1] ?? first;
  if (points.length < 2) return { point: first, tangent: { x: 1, y: 0 } };

  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i] ?? first;
    const b = points[i + 1] ?? last;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    lengths.push(len);
    total += len;
  }
  if (total <= EPSILON) return { point: first, tangent: { x: 1, y: 0 } };

  const target = Math.max(0, Math.min(1, t)) * total;
  let acc = 0;
  for (let i = 0; i < lengths.length; i++) {
    const segLen = lengths[i] ?? 0;
    const a = points[i] ?? first;
    const b = points[i + 1] ?? last;
    if (segLen > EPSILON && (target <= acc + segLen || i === lengths.length - 1)) {
      const localT = Math.max(0, Math.min(1, (target - acc) / segLen));
      return {
        point: { x: a.x + (b.x - a.x) * localT, y: a.y + (b.y - a.y) * localT },
        tangent: { x: b.x - a.x, y: b.y - a.y },
      };
    }
    acc += segLen;
  }
  return { point: last, tangent: { x: 1, y: 0 } };
}

export function routePointAndTangent(
  route: EdgeRoute,
  t: number,
): { point: Point; tangent: Point } {
  if (route.kind === 'bezier') {
    return {
      point: bezierPoint(route.start, route.c1, route.c2, route.end, t),
      tangent: bezierTangent(route.start, route.c1, route.c2, route.end, t),
    };
  }
  return polylinePointAndTangent(route.points, t);
}

export function sampleRoute(route: EdgeRoute, steps = 16): Point[] {
  const points: Point[] = [];
  for (let i = 1; i < steps; i++) points.push(routePointAndTangent(route, i / steps).point);
  return points;
}

export function routeBounds(route: EdgeRoute): Rect {
  if (route.kind === 'polyline') return bounds(route.points.map(pointRect));
  return bounds([route.start, route.end, ...sampleRoute(route, 16)].map(pointRect));
}

export function portPoint(box: Rect & { shape?: ShapeKind }, port: Port): Point {
  const n = SIDE_NORMALS[port.side];
  const t = port.offset * 2 - 1;
  const x = n.x || t;
  const y = n.y || t;
  const shape = box.shape;
  const scale =
    shape === 'ellipse' ? Math.hypot(x, y) : shape === 'diamond' ? Math.abs(x) + Math.abs(y) : 1;
  return {
    x: box.x + (box.width * (1 + x / scale)) / 2,
    y: box.y + (box.height * (1 + y / scale)) / 2,
  };
}

function autoSides(from: Rect, to: Rect): [AnchorSide, AnchorSide] {
  const a = center(from);
  const b = center(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const horizontal =
    Math.abs(dx) - (from.width + to.width) / 2 >= Math.abs(dy) - (from.height + to.height) / 2;
  if (horizontal) return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

function unitVector(dx: number, dy: number, fallback: Point): Point {
  const len = Math.hypot(dx, dy);
  return len > EPSILON ? { x: dx / len, y: dy / len } : fallback;
}

interface ResolvedEndpoints extends Terminals {
  startPort?: Port;
  endPort?: Port;
}

function endpointPort(endpoint: ConnectorEndpoint, auto: AnchorSide): Port | undefined {
  if (endpoint.kind === 'point') return undefined;
  return { side: endpoint.side ?? auto, offset: endpoint.side ? (endpoint.offset ?? 0.5) : 0.5 };
}

function resolveEndpoints(
  from: Rect,
  to: Rect,
  startEp: ConnectorEndpoint,
  endEp: ConnectorEndpoint,
  orthogonal: boolean,
): ResolvedEndpoints {
  const [autoStart, autoEnd] = autoSides(from, to);
  const startPort = endpointPort(startEp, autoStart);
  const endPort = endpointPort(endEp, autoEnd);
  const start = startPort ? portPoint(from, startPort) : { x: from.x, y: from.y };
  const end = endPort ? portPoint(to, endPort) : { x: to.x, y: to.y };
  const startSide = SIDE_NORMALS[startPort?.side ?? autoStart];
  const endSide = SIDE_NORMALS[endPort?.side ?? autoEnd];
  const startNormal =
    orthogonal || startPort ? startSide : unitVector(end.x - start.x, end.y - start.y, startSide);
  const endNormal =
    orthogonal || endPort ? endSide : unitVector(start.x - end.x, start.y - end.y, endSide);
  return { start, end, startNormal, endNormal, from, to, startPort, endPort };
}

function polylinePath(points: readonly Point[], rounded: boolean): string {
  return points
    .map((p, i) => {
      const prev = points[i - 1];
      const next = points[i + 1];
      if (!prev) return `M${p.x},${p.y}`;
      if (!rounded || !next) return `L${p.x},${p.y}`;
      const r = Math.min(CORNER_RADIUS, distance(prev, p) / 2, distance(p, next) / 2);
      const a = towards(p, prev, r);
      const b = towards(p, next, r);
      return `L${a.x},${a.y} Q${p.x},${p.y} ${b.x},${b.y}`;
    })
    .join(' ');
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

function towards(from: Point, to: Point, d: number): Point {
  const len = distance(from, to);
  if (len <= EPSILON) return from;
  return { x: from.x + ((to.x - from.x) * d) / len, y: from.y + ((to.y - from.y) * d) / len };
}

function makePolylineRoute(points: Point[], rounded = false): PolylineEdgeRoute {
  const start = points[0] ?? { x: 0, y: 0 };
  const end = points[points.length - 1] ?? start;
  const path = polylinePath(points, rounded);
  return {
    kind: 'polyline',
    path,
    mid: polylinePointAndTangent(points, 0.5).point,
    start,
    end,
    points,
  };
}

function isCollinearBetween(prev: Point, curr: Point, next: Point): boolean {
  if (near(prev.x, curr.x) && near(curr.x, next.x)) {
    return (curr.y - prev.y) * (next.y - curr.y) >= -EPSILON;
  }
  if (near(prev.y, curr.y) && near(curr.y, next.y)) {
    return (curr.x - prev.x) * (next.x - curr.x) >= -EPSILON;
  }
  return false;
}

function simplifyPolyline(raw: readonly Point[]): Point[] {
  const deduped: Point[] = [];
  for (const p of raw) {
    const prev = deduped[deduped.length - 1];
    if (!prev || !near(p.x, prev.x) || !near(p.y, prev.y)) deduped.push(p);
  }
  if (deduped.length <= 2) return deduped;
  const out: Point[] = [deduped[0] ?? { x: 0, y: 0 }];
  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    if (prev && curr && next && !isCollinearBetween(prev, curr, next)) out.push(curr);
  }
  const last = deduped[deduped.length - 1];
  if (last) out.push(last);
  return out;
}

function curvedRoute(resolved: ResolvedEndpoints): BezierEdgeRoute {
  const { start, end, startNormal: nStart, endNormal: nEnd } = resolved;
  const oppositeAxis =
    near(nStart.x, -nEnd.x) && near(nStart.y, -nEnd.y) && (nStart.x === 0 || nStart.y === 0);
  const sameSide = near(nStart.x, nEnd.x) && near(nStart.y, nEnd.y);
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const span = oppositeAxis
    ? Math.max(24, Math.abs(nStart.x !== 0 ? end.x - start.x : end.y - start.y) / 2)
    : sameSide
      ? Math.max(48, Math.min(180, dist * 0.45))
      : Math.max(24, Math.min(180, dist * 0.4));
  const c1 = { x: start.x + nStart.x * span, y: start.y + nStart.y * span };
  const c2 = { x: end.x + nEnd.x * span, y: end.y + nEnd.y * span };
  const mid = bezierPoint(start, c1, c2, end, 0.5);
  return {
    kind: 'bezier',
    path: `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${end.x},${end.y}`,
    mid,
    start,
    end,
    c1,
    c2,
  };
}

function elbowVia(r: ResolvedEndpoints, waypoint: Point): Point[] {
  const at = pointRect(waypoint);
  const [startSide, inSide] = autoSides(r.from, at);
  const [outSide, endSide] = autoSides(at, r.to);
  const first = elbowPoints({
    ...r,
    end: waypoint,
    to: at,
    startNormal: r.startPort ? r.startNormal : SIDE_NORMALS[startSide],
    endNormal: SIDE_NORMALS[inSide],
  });
  const second = elbowPoints({
    ...r,
    start: waypoint,
    from: at,
    startNormal: SIDE_NORMALS[outSide],
    endNormal: r.endPort ? r.endNormal : SIDE_NORMALS[endSide],
  });
  return [...first, ...second.slice(1)];
}

const faces = (p: Point, normal: Point, q: Point) =>
  (q.x - p.x) * normal.x + (q.y - p.y) * normal.y >= 0;

function routeResolved(r: ResolvedEndpoints, routing: ConnectorRouting, waypoint?: Point) {
  switch (routing) {
    case 'straight':
      return makePolylineRoute(waypoint ? [r.start, waypoint, r.end] : [r.start, r.end]);
    case 'elbow':
      return makePolylineRoute(simplifyPolyline(waypoint ? elbowVia(r, waypoint) : elbowPoints(r)));
    case 'curved':
      if (!waypoint && faces(r.start, r.startNormal, r.end) && faces(r.end, r.endNormal, r.start))
        return curvedRoute(r);
      return makePolylineRoute(
        simplifyPolyline(detourPoints(r, { start: !!r.startPort, end: !!r.endPort }, waypoint)),
        true,
      );
  }
}

export function getBox(elements: BoardElements, id?: string): BoxElement | undefined {
  const el = id ? getElement(elements, id) : undefined;
  return el && isBox(el) ? el : undefined;
}

export function endpointRect(
  elements: BoardElements,
  endpoint: ConnectorEndpoint,
): Rect | undefined {
  return endpoint.kind === 'point'
    ? { x: endpoint.x, y: endpoint.y, width: 0, height: 0 }
    : getBox(elements, endpoint.id);
}

export function routeConnectorEndpoints(
  elements: BoardElements,
  start: ConnectorEndpoint,
  end: ConnectorEndpoint,
  routing: ConnectorRouting = 'curved',
  waypoint?: Point,
): EdgeRoute | undefined {
  const from = endpointRect(elements, start);
  const to = endpointRect(elements, end);
  if (!from || !to) return undefined;
  const resolved = resolveEndpoints(from, to, start, end, routing === 'elbow');
  const route = routeResolved(resolved, routing, waypoint);
  return { ...route, startPort: resolved.startPort, endPort: resolved.endPort };
}

export function connectorRoute(
  elements: BoardElements,
  edge: ConnectorElement,
): EdgeRoute | undefined {
  return routeConnectorEndpoints(elements, edge.start, edge.end, edge.routing, edge.waypoint);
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
  const waypoint = edge.waypoint && { x: edge.waypoint.x + dx, y: edge.waypoint.y + dy };
  if (start === edge.start && end === edge.end && !waypoint) return edge;
  return { ...edge, start, end, ...(waypoint ? { waypoint } : {}) };
}

export function elementWorldBounds(elements: BoardElements, el: BoardElement): Rect | undefined {
  if (isBox(el)) return { x: el.x, y: el.y, width: el.width, height: el.height };
  const rects: Rect[] = [];
  const startRect = endpointRect(elements, el.start);
  const endRect = endpointRect(elements, el.end);
  if (startRect) rects.push(startRect);
  if (endRect) rects.push(endRect);
  const route = connectorRoute(elements, el);
  if (route) rects.push(routeBounds(route));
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
