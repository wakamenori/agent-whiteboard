import {
  getElement,
  type Anchor,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type Point,
  type Port,
} from '../../../shared';
import {
  connection,
  getBox,
  portPoint,
  snapTarget,
  targetDistance,
  type EdgeRoute,
  type Rect,
} from './geometry';

export const sides = ['n', 'e', 's', 'w'] as const;
export type Snap = { box: BoxElement; port: Port };
type WirePatch = Partial<
  Pick<ConnectorElement, 'fromId' | 'toId' | 'fromAnchor' | 'toAnchor' | 'waypoint'>
>;
export type WireEdit = {
  type: 'wire';
  line: ConnectorElement;
  field: 'fromId' | 'toId' | 'waypoint';
  route: EdgeRoute;
  draft?: { patch: WirePatch; snap?: Snap };
};

export function startWire(
  elements: BoardElements,
  id?: string,
  field?: string,
): WireEdit | undefined {
  const line = id && getElement(elements, id);
  if (
    !line ||
    line.type !== 'connector' ||
    (field !== 'fromId' && field !== 'toId' && field !== 'waypoint')
  )
    return;
  const route = connection(elements, line);
  return route ? { type: 'wire', field, line, route } : undefined;
}

function portOnSide(
  box: BoxElement,
  p: Point,
  side: Port['side'],
  zoom: number,
  previous?: Port,
): Port {
  const vertical = side === 'e' || side === 'w';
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
    return Math.hypot(q.x - p.x, q.y - p.y) * zoom - (port.side === previous?.side ? 6 : 0);
  };
  return sides
    .map((side) => portOnSide(box, p, side, zoom, previous))
    .reduce((a, b) => (score(a) <= score(b) ? a : b));
}

// Entry and exit radii are screen pixels, independent of board zoom.
export function snapPort(
  elements: BoardElements,
  exclude: string | null,
  p: Point,
  zoom: number,
  previous?: Snap,
): Snap | undefined {
  const old = getBox(elements, previous?.box.id);
  let box = snapTarget(elements, p, exclude ?? undefined, 32 / zoom, true);
  if (old && old.id !== exclude && old.id !== box?.id) {
    const d = targetDistance(p, old, true) * zoom;
    if (d <= 42 && (!box || (old.type === box.type && d < targetDistance(p, box, true) * zoom + 6)))
      box = old;
  }
  if (!box) return;
  return {
    box,
    port: nearestPort(box, p, zoom, previous?.box.id === box.id ? previous.port : undefined),
  };
}

function sameAnchor(a?: Anchor | null, b?: Anchor | null) {
  if (!a || !b) return a === b;
  if ('x' in a) return 'x' in b && a.x === b.x && a.y === b.y;
  return 'side' in b && a.side === b.side && a.offset === b.offset;
}
export function sameBox(elements: BoardElements, box: BoxElement) {
  const live = getBox(elements, box.id);
  return (
    live &&
    live.x === box.x &&
    live.y === box.y &&
    live.width === box.width &&
    live.height === box.height
  );
}
export function currentWire(elements: BoardElements, edit: WireEdit) {
  const line = edit.line;
  const live = getElement(elements, line.id);
  const snap = edit.draft?.snap;
  if (
    live?.type !== 'connector' ||
    live.fromId !== line.fromId ||
    live.toId !== line.toId ||
    !sameAnchor(live.fromAnchor, line.fromAnchor) ||
    !sameAnchor(live.toAnchor, line.toAnchor) ||
    !sameAnchor(live.waypoint, line.waypoint) ||
    (snap && !sameBox(elements, snap.box))
  )
    return;
  return live;
}
export function moveWire(
  elements: BoardElements,
  edit: WireEdit,
  p: Point,
  zoom: number,
): WireEdit['draft'] {
  const { field, line } = edit;
  if (field === 'waypoint') return { patch: { waypoint: p } };
  const from = field === 'fromId';
  const fixed = from ? line.toId : line.fromId;
  const snap = snapPort(elements, fixed, p, zoom, edit.draft?.snap);
  const other = getBox(elements, fixed);
  if (!snap && other && targetDistance(p, other, true) === 0) return;
  return endpointDraft(edit, snap?.box.id ?? null, snap?.port ?? p, snap);
}
function endpointDraft(edit: WireEdit, id: string | null, anchor: Anchor, snap?: Snap) {
  const from = edit.field === 'fromId',
    route = edit.route;
  const patch = from
    ? { fromId: id, fromAnchor: anchor, toAnchor: route.toAnchor }
    : { toId: id, toAnchor: anchor, fromAnchor: route.fromAnchor };
  return { patch, snap };
}
export function bendPosition(line: ConnectorElement, route: EdgeRoute) {
  return line.waypoint ?? route.at(line.label ? 0.32 : 0.5);
}
export function stepHandle(
  elements: BoardElements,
  edit: WireEdit,
  side: Port['side'],
  distance: number,
) {
  const { field, route, line } = edit;
  const delta = (p: Point) => ({
    x: p.x + (side === 'e' ? distance : side === 'w' ? -distance : 0),
    y: p.y + (side === 's' ? distance : side === 'n' ? -distance : 0),
  });
  if (field === 'waypoint')
    return wireUpdate(elements, {
      ...edit,
      draft: { patch: { waypoint: delta(bendPosition(line, route)) } },
    });
  const id = line[field];
  const anchor = id ? { side, offset: 0.5 } : delta(field === 'fromId' ? route.start : route.end);
  return wireUpdate(elements, { ...edit, draft: endpointDraft(edit, id, anchor) });
}
export function wireUpdate(elements: BoardElements, edit: WireEdit) {
  const live = currentWire(elements, edit);
  const draft = edit.draft;
  if (!live || !draft) return;
  const anchor = edit.field === 'fromId' ? 'fromAnchor' : 'toAnchor';
  if (edit.field === 'waypoint') {
    if (sameAnchor(live.waypoint, draft.patch.waypoint)) return;
  } else if (
    live[edit.field] === draft.patch[edit.field] &&
    sameAnchor(edit.route[anchor], draft.patch[anchor])
  )
    return;
  return { op: 'update' as const, id: live.id, patch: draft.patch };
}

// Prefer the space immediately above or below the entire route. On a zoomed-in
// board, search the visible margins and reject positions covering either handle.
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
  const box = route.extent;
  const middle = screen({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const above = screen(box).y - h - 26,
    below = screen({ x: box.x, y: box.y + box.height }).y + 26;
  const xs = [Math.max(6, Math.min(width - 6 - w, middle.x - w / 2)), 6, width - w - 6];
  const beyond = Math.min(above, ...cards.map((c) => c.y - h - 18));
  const under = Math.max(below, ...cards.map((c) => c.y + c.height + 18));
  const ys = [above, below, beyond, under, minY, maxY, (minY + maxY) / 2].filter(
    (y) => y >= minY && y <= maxY,
  );
  const points = Array.from({ length: 65 }, (_, i) => screen(route.at(i / 64)));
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
