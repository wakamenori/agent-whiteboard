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
  type ConnectorWaypoint,
  type ShapeKind,
} from './schema';
import { elbowPoints, type Terminals } from './elbow';
import { manualElbow, translateWaypoint } from './waypoint';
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

export interface EdgeRoute {
  points: Point[];
  path: string;
  mid: Point;
  start: Point;
  end: Point;
  startPort?: Port;
  endPort?: Port;
}

const CORNER_RADIUS = 8;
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
  return polylinePointAndTangent(route.points, t);
}

export function sampleRoute(route: EdgeRoute, steps = 16): Point[] {
  const points: Point[] = [];
  for (let i = 1; i < steps; i++) points.push(routePointAndTangent(route, i / steps).point);
  return points;
}

export function routeBounds(route: EdgeRoute): Rect {
  return bounds(route.points.map(pointRect));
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
): ResolvedEndpoints {
  const [autoStart, autoEnd] = autoSides(from, to);
  const startPort = endpointPort(startEp, autoStart);
  const endPort = endpointPort(endEp, autoEnd);
  const start = startPort ? portPoint(from, startPort) : { x: from.x, y: from.y };
  const end = endPort ? portPoint(to, endPort) : { x: to.x, y: to.y };
  const startNormal = SIDE_NORMALS[startPort?.side ?? autoStart];
  const endNormal = SIDE_NORMALS[endPort?.side ?? autoEnd];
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

export function defaultConnectorRouting(
  start: ConnectorEndpoint,
  end: ConnectorEndpoint,
): ConnectorRouting {
  return start.kind === 'point' && end.kind === 'point' ? 'straight' : 'elbow';
}

function routePoints(
  r: ResolvedEndpoints,
  routing: ConnectorRouting,
  waypoint?: ConnectorWaypoint,
) {
  if (routing === 'straight') {
    return waypoint && 'x' in waypoint ? [r.start, waypoint, r.end] : [r.start, r.end];
  }
  if (!waypoint) return simplifyPolyline(elbowPoints(r));
  if ('x' in waypoint) return simplifyPolyline(elbowVia(r, waypoint));
  return simplifyPolyline(manualElbow(r, waypoint) ?? elbowPoints(r));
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
  routing: ConnectorRouting = defaultConnectorRouting(start, end),
  waypoint?: ConnectorWaypoint,
): EdgeRoute | undefined {
  const from = endpointRect(elements, start);
  const to = endpointRect(elements, end);
  if (!from || !to) return undefined;
  const resolved = resolveEndpoints(from, to, start, end);
  const points = routePoints(resolved, routing, waypoint);
  return {
    points,
    path: polylinePath(points, routing === 'elbow'),
    mid: polylinePointAndTangent(points, 0.5).point,
    start: resolved.start,
    end: resolved.end,
    startPort: resolved.startPort,
    endPort: resolved.endPort,
  };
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
  const translate = (end: ConnectorEndpoint): ConnectorEndpoint =>
    end.kind === 'point' ? { ...end, x: end.x + dx, y: end.y + dy } : end;
  const start = translate(edge.start);
  const end = translate(edge.end);
  if (start === edge.start && end === edge.end && !edge.waypoint) return edge;
  const moved = { ...edge, start, end };
  if (edge.waypoint) moved.waypoint = translateWaypoint(edge.waypoint, dx, dy);
  return moved;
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
