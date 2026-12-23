import {
  connectorRoute,
  moveElbowSegment,
  sameWaypoint,
  segmentAt,
  getBox,
  getElement,
  portPoint,
  routeBounds,
  routePointAndTangent,
  SIDE_NORMALS,
  type AnchorSide,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type ConnectorEndpoint,
  type ConnectorWaypoint,
  type EdgeRoute,
  type Point,
  type Port,
  type Rect,
} from '../../../shared';
import { resolveConnectorSectionId } from './actions';
import { snapDistance, snapTarget } from './geometry';

export const sides = ['top', 'right', 'bottom', 'left'] as const satisfies readonly AnchorSide[];
export type Snap = { box: BoxElement; port: Port };
type End = 'start' | 'end';
type WireDraft = {
  patch: Pick<ConnectorElement, 'start' | 'end'> | { waypoint: ConnectorWaypoint };
  snap?: Snap;
  movedIndex?: number;
};
export type WireEdit = {
  type: 'wire';
  line: ConnectorElement;
  route: EdgeRoute;
  draft?: WireDraft;
} & (
  | { field: End | 'waypoint' }
  | { field: 'segment'; index: number; axis: 'x' | 'y'; origin: number }
);

const SNAP_RADIUS = 32;
const RELEASE_RADIUS = 42;
const SWITCH_MARGIN = 6;

export function startWire(
  elements: BoardElements,
  id?: string,
  field?: string,
  grab?: Point,
): WireEdit | undefined {
  const line = id ? getElement(elements, id) : undefined;
  if (line?.type !== 'connector') return;
  const route = connectorRoute(elements, line);
  if (!route) return;
  if (field === 'start' || field === 'end' || (field === 'waypoint' && line.routing === 'straight'))
    return { type: 'wire', field, line, route };
  if (line.routing !== 'elbow') return;
  const match = /^segment-(\d+)$/.exec(field ?? '');
  if (!match) return;
  const segment = segmentAt(route, Number(match[1]));
  if (!segment) return;
  const { axis, index, a } = segment;
  return { type: 'wire', field: 'segment', line, route, index, axis, origin: (grab ?? a)[axis] };
}

function portOnSide(box: BoxElement, p: Point, side: AnchorSide, zoom: number, previous?: Port) {
  const vertical = side === 'left' || side === 'right';
  const length = vertical ? box.height : box.width;
  const along = vertical ? p.y - box.y : p.x - box.x;
  const radius = previous?.side === side && previous.offset === 0.5 ? 12 : 7;
  const offset =
    Math.abs(along - length / 2) * zoom <= radius ? 0.5 : Math.max(0, Math.min(1, along / length));
  return { side, offset };
}

export function nearestPort(box: BoxElement, p: Point, zoom: number, previous?: Port): Port {
  const score = (port: Port) => {
    const q = portPoint(box, port);
    return (
      Math.hypot(q.x - p.x, q.y - p.y) * zoom - (port.side === previous?.side ? SWITCH_MARGIN : 0)
    );
  };
  return sides
    .map((side) => portOnSide(box, p, side, zoom, previous))
    .reduce((a, b) => (score(a) <= score(b) ? a : b));
}

export function snapPort(
  elements: BoardElements,
  exclude: string | null,
  p: Point,
  zoom: number,
  previous?: Snap,
): Snap | undefined {
  const old = getBox(elements, previous?.box.id);
  let box = snapTarget(elements, p, exclude ?? undefined, SNAP_RADIUS / zoom);
  if (old && old.id !== exclude && old.id !== box?.id) {
    const d = snapDistance(p, old) * zoom;
    if (
      d <= RELEASE_RADIUS &&
      (!box || (old.type === box.type && d < snapDistance(p, box) * zoom + SWITCH_MARGIN))
    )
      box = old;
  }
  if (!box) return;
  return {
    box,
    port: nearestPort(box, p, zoom, previous?.box.id === box.id ? previous.port : undefined),
  };
}

function boxEnd(id: string, port: Port): ConnectorEndpoint {
  return port.offset === 0.5 ? { kind: 'box', id, side: port.side } : { kind: 'box', id, ...port };
}

function sameEnd(a: ConnectorEndpoint, b: ConnectorEndpoint): boolean {
  if (a.kind === 'point') return b.kind === 'point' && a.x === b.x && a.y === b.y;
  return (
    b.kind === 'box' &&
    a.id === b.id &&
    a.side === b.side &&
    (a.offset ?? 0.5) === (b.offset ?? 0.5)
  );
}

function pinned(edit: WireEdit, end: End): ConnectorEndpoint {
  const endpoint = edit.line[end];
  const port = end === 'start' ? edit.route.startPort : edit.route.endPort;
  return endpoint.kind === 'box' && port ? boxEnd(endpoint.id, port) : endpoint;
}

export function sameBox(elements: BoardElements, box: BoxElement): boolean {
  const live = getBox(elements, box.id);
  return (
    !!live &&
    live.x === box.x &&
    live.y === box.y &&
    live.width === box.width &&
    live.height === box.height
  );
}

export function currentWire(elements: BoardElements, edit: WireEdit): ConnectorElement | undefined {
  const { line } = edit;
  const live = getElement(elements, line.id);
  const snap = edit.draft?.snap;
  if (
    live?.type !== 'connector' ||
    !sameEnd(live.start, line.start) ||
    !sameEnd(live.end, line.end) ||
    !sameWaypoint(live.waypoint, line.waypoint) ||
    live.routing !== line.routing ||
    (edit.field === 'segment' && connectorRoute(elements, live)?.path !== edit.route.path) ||
    (snap && !sameBox(elements, snap.box))
  )
    return;
  return live;
}

function endpointDraft(edit: WireEdit, end: End, endpoint: ConnectorEndpoint, snap?: Snap) {
  const patch =
    end === 'start'
      ? { start: endpoint, end: pinned(edit, 'end') }
      : { end: endpoint, start: pinned(edit, 'start') };
  return { patch, snap };
}

function segmentDraft(edit: Extract<WireEdit, { field: 'segment' }>, delta: number) {
  const move = moveElbowSegment(edit.route, edit.index, delta);
  if (!move) return;
  return { patch: { waypoint: move.waypoint }, movedIndex: move.movedIndex };
}

export function moveWire(
  elements: BoardElements,
  edit: WireEdit,
  p: Point,
  zoom: number,
): WireEdit['draft'] {
  const { field, line } = edit;
  if (field === 'segment') return segmentDraft(edit, p[edit.axis] - edit.origin);
  if (field === 'waypoint') return { patch: { waypoint: { x: p.x, y: p.y } } };
  const other = line[field === 'start' ? 'end' : 'start'];
  const fixed = other.kind === 'box' ? other.id : null;
  const snap = snapPort(elements, fixed, p, zoom, edit.draft?.snap);
  const fixedBox = getBox(elements, fixed ?? undefined);
  if (!snap && fixedBox && snapDistance(p, fixedBox) === 0) return;
  const endpoint = snap
    ? boxEnd(snap.box.id, snap.port)
    : { kind: 'point' as const, x: p.x, y: p.y };
  return endpointDraft(edit, field, endpoint, snap);
}

export function bendPosition(line: ConnectorElement, route: EdgeRoute): Point {
  if (line.waypoint && 'x' in line.waypoint) return line.waypoint;
  return routePointAndTangent(route, line.label ? 0.32 : 0.5).point;
}

export function stepHandle(edit: WireEdit, side: AnchorSide, distance: number): WireEdit['draft'] {
  const { field, route, line } = edit;
  const n = SIDE_NORMALS[side];
  const delta = (p: Point) => ({ x: p.x + n.x * distance, y: p.y + n.y * distance });
  if (field === 'segment') return segmentDraft(edit, n[edit.axis] * distance);
  if (field === 'waypoint') return { patch: { waypoint: delta(bendPosition(line, route)) } };
  const endpoint = line[field];
  const next: ConnectorEndpoint =
    endpoint.kind === 'box'
      ? boxEnd(endpoint.id, { side, offset: 0.5 })
      : { kind: 'point', ...delta(endpoint) };
  return endpointDraft(edit, field, next);
}

export function wireUpdate(elements: BoardElements, edit: WireEdit) {
  const live = currentWire(elements, edit);
  const patch = edit.draft?.patch;
  if (!live || !patch) return;
  const update = { op: 'update' as const, id: live.id, patch };
  if ('waypoint' in patch) return sameWaypoint(live.waypoint, patch.waypoint) ? undefined : update;
  if (sameEnd(pinned(edit, 'start'), patch.start) && sameEnd(pinned(edit, 'end'), patch.end))
    return;
  const sectionId = resolveConnectorSectionId(elements, patch.start, patch.end);
  return sectionId === (live.sectionId ?? null)
    ? update
    : { ...update, patch: { ...patch, sectionId } };
}

export function linePanel(
  route: EdgeRoute,
  screen: (p: Point) => Point,
  width: number,
  height: number,
  cards: Rect[] = [],
) {
  const w = Math.min(490, width - 12),
    h = 50;
  const minY = width <= 720 ? 132 : 82,
    maxY = Math.max(minY, height - h - 96);
  const box = routeBounds(route);
  const middle = screen({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const above = screen(box).y - h - 26,
    below = screen({ x: box.x, y: box.y + box.height }).y + 26;
  const xs = [Math.max(6, Math.min(width - 6 - w, middle.x - w / 2)), 6, width - w - 6];
  const beyond = Math.min(above, ...cards.map((c) => c.y - h - 18));
  const under = Math.max(below, ...cards.map((c) => c.y + c.height + 18));
  const ys = [above, below, beyond, under, minY, maxY, (minY + maxY) / 2].filter(
    (y) => y >= minY && y <= maxY,
  );
  const points = Array.from({ length: 65 }, (_, i) =>
    screen(routePointAndTangent(route, i / 64).point),
  );
  const candidates = ys.flatMap((y) =>
    xs.map((x) => {
      const cost = points.reduce((sum, p, i) => {
        if (p.x < x - 20 || p.x > x + w + 20 || p.y < y - 20 || p.y > y + h + 20) return sum;
        return sum + (i === 0 || i === 64 ? 1000 : 1);
      }, 0);
      const overlaps = cards.some(
        (c) =>
          x < c.x + c.width + 6 && x + w > c.x - 6 && y < c.y + c.height + 6 && y + h > c.y - 6,
      );
      return {
        x: x + w / 2,
        y,
        cost: cost + (overlaps ? 8 : 0) + Math.abs(x + w / 2 - middle.x) / width,
      };
    }),
  );
  return candidates.reduce((a, b) => (a.cost <= b.cost ? a : b));
}
