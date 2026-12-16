import {
  getElement,
  isBox,
  LABEL_FONT_PX,
  measureText,
  type BoardElements,
  type BoxElement,
  type ColorToken,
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

export const palette: Record<
  ColorToken,
  { fill: string; ink: string; text: string; bold?: boolean }
> = {
  // Row 1: FigJam light / pastel tones
  white: { fill: '#ffffff', ink: '#8b92a6', text: '#1e2238' },
  gray: { fill: '#e6e8f0', ink: '#555c70', text: '#1e2238' },
  red: { fill: '#ffc7c2', ink: '#cf363c', text: '#1e2238' },
  orange: { fill: '#ffc899', ink: '#c95c16', text: '#1e2238' },
  yellow: { fill: '#ffea89', ink: '#a77009', text: '#1e2238' },
  green: { fill: '#b1edcc', ink: '#178359', text: '#1e2238' },
  teal: { fill: '#a3ece4', ink: '#0d7d74', text: '#1e2238' },
  blue: { fill: '#bfdfff', ink: '#2361be', text: '#1e2238' },
  purple: { fill: '#d6c6ff', ink: '#7342ce', text: '#1e2238' },
  pink: { fill: '#ffc4dc', ink: '#c73b7e', text: '#1e2238' },
  // Row 2: FigJam bold / vivid tones
  black: { fill: '#222638', ink: '#121420', text: '#ffffff', bold: true },
  'gray-bold': { fill: '#666d82', ink: '#464c5e', text: '#ffffff', bold: true },
  'red-bold': { fill: '#e5484d', ink: '#b42329', text: '#ffffff', bold: true },
  'orange-bold': { fill: '#f07c24', ink: '#c0550a', text: '#ffffff', bold: true },
  'yellow-bold': { fill: '#f2b824', ink: '#b58107', text: '#1e2238', bold: true },
  'green-bold': { fill: '#1f9d63', ink: '#136e44', text: '#ffffff', bold: true },
  'teal-bold': { fill: '#0d9488', ink: '#08675f', text: '#ffffff', bold: true },
  'blue-bold': { fill: '#2f74e0', ink: '#1c50a8', text: '#ffffff', bold: true },
  'purple-bold': { fill: '#7c4dff', ink: '#572bc7', text: '#ffffff', bold: true },
  'pink-bold': { fill: '#db3f8c', ink: '#a62364', text: '#ffffff', bold: true },
};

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

function bezierTangent(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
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

const LABEL_PAD_X = 20;
const LABEL_PAD_Y = 10;
const LABEL_MARGIN = 8;
const T_CANDIDATES = [0.5, 0.36, 0.64, 0.28, 0.72, 0.42, 0.58, 0.2, 0.8];
const NORMAL_OFFSETS = [0, 26, -26, 48, -48];

function overlapArea(a: Rect, b: Rect, margin = 0): number {
  const ox =
    Math.min(a.x + a.width + margin, b.x + b.width + margin) - Math.max(a.x - margin, b.x - margin);
  const oy =
    Math.min(a.y + a.height + margin, b.y + b.height + margin) -
    Math.max(a.y - margin, b.y - margin);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function pointInRect(p: Point, r: Rect, margin = 4): boolean {
  return (
    p.x >= r.x - margin &&
    p.x <= r.x + r.width + margin &&
    p.y >= r.y - margin &&
    p.y <= r.y + r.height + margin
  );
}

function estimateLabelSize(label: string): Size {
  const measured = measureText(label, LABEL_FONT_PX, 260);
  return {
    width: Math.max(36, measured.width + LABEL_PAD_X),
    height: Math.max(26, measured.height + LABEL_PAD_Y),
  };
}

function sampleRoute(route: EdgeRoute, steps = 16): Point[] {
  const points: Point[] = [];
  for (let i = 1; i < steps; i++) {
    points.push(bezierPoint(route.start, route.c1, route.c2, route.end, i / steps));
  }
  return points;
}

function centeredRect(point: Point, size: Size): Rect {
  return {
    x: point.x - size.width / 2,
    y: point.y - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

/** Label spots along the curve and beside it. `bias` grows with the distance from the curve's midpoint. */
function labelCandidates(route: EdgeRoute): { point: Point; bias: number }[] {
  return NORMAL_OFFSETS.flatMap((offset) =>
    T_CANDIDATES.map((t) => {
      const bias = Math.abs(t - 0.5) * 20 + Math.abs(offset) * 1.5;
      const base = bezierPoint(route.start, route.c1, route.c2, route.end, t);
      if (offset === 0) return { point: base, bias };
      const tan = bezierTangent(route.start, route.c1, route.c2, route.end, t);
      const len = Math.hypot(tan.x, tan.y) || 1;
      return {
        point: { x: base.x + (-tan.y / len) * offset, y: base.y + (tan.x / len) * offset },
        bias,
      };
    }),
  );
}

/** `bias` plus penalties for covering other labels, boxes and wires, in falling order of weight. */
function labelCost(
  rect: Rect,
  bias: number,
  labels: Rect[],
  boxes: Rect[],
  wirePoints: Point[],
): number {
  let cost = bias;
  for (const label of labels) {
    const area = overlapArea(rect, label, LABEL_MARGIN);
    if (area > 0) cost += 100_000 + area * 10;
  }
  for (const box of boxes) {
    const area = overlapArea(rect, box, 4);
    if (area > 0) cost += 10_000 + area;
  }
  for (const p of wirePoints) {
    if (pointInRect(p, rect, 4)) cost += 2_000;
  }
  return cost;
}

/**
 * Computes non-overlapping label positions for all labeled connectors.
 * Labels prefer t = 0.5 on their curve, and slide along the curve (or offset
 * perpendicularly) when another label, box, or crossing wire occupies that spot.
 */
export function resolveEdgeLabelPositions(elements: BoardElements): Record<string, Point> {
  const all = Object.values(elements);
  const obstacles = all.filter((e): e is BoxElement => isBox(e) && e.type !== 'section');

  const edges = all
    .filter((e): e is ConnectorElement => e.type === 'connector')
    .sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));

  const routes = new Map<string, EdgeRoute>();
  const samples = new Map<string, Point[]>();
  for (const edge of edges) {
    const route = connection(elements, edge);
    if (!route) continue;
    routes.set(edge.id, route);
    samples.set(edge.id, sampleRoute(route));
  }

  const placed: Rect[] = [];
  const positions: Record<string, Point> = {};

  for (const edge of edges) {
    if (!edge.label) continue;
    const route = routes.get(edge.id);
    if (!route) continue;
    const size = estimateLabelSize(edge.label);

    const otherWirePoints = [...samples].flatMap(([id, points]) => (id === edge.id ? [] : points));

    let bestPoint = route.mid;
    let bestCost = Infinity;
    for (const { point, bias } of labelCandidates(route)) {
      const cost = labelCost(centeredRect(point, size), bias, placed, obstacles, otherWirePoints);
      if (cost < bestCost) {
        bestCost = cost;
        bestPoint = point;
      }
      if (bestCost === 0) break;
    }

    positions[edge.id] = bestPoint;
    placed.push(centeredRect(bestPoint, size));
  }

  return positions;
}

export function sectionAt(elements: BoardElements, point: Point, exclude = new Set<string>()) {
  return (
    Object.values(elements)
      .filter(
        (e): e is BoxElement =>
          e.type === 'section' &&
          !exclude.has(e.id) &&
          point.x >= e.x &&
          point.x <= e.x + e.width &&
          point.y >= e.y &&
          point.y <= e.y + e.height,
      )
      .sort((a, b) => b.zIndex - a.zIndex)[0]?.id ?? null
  );
}

function distanceToRect(point: Point, rect: Rect): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

/**
 * Finds the best box to magnetically snap a connector endpoint to within `radius` world px.
 * Prefers non-section boxes over sections and direct hits over nearby edges.
 */
export function snapTarget(
  elements: BoardElements,
  point: Point,
  excludeId?: string,
  radius = 32,
): BoxElement | undefined {
  let best: BoxElement | undefined;
  let bestRank = Infinity;
  let bestDist = Infinity;

  for (const el of Object.values(elements)) {
    if (!isBox(el) || el.id === excludeId) continue;
    const dist = distanceToRect(point, el);
    if (dist > radius) continue;
    const rank = el.type === 'section' ? 1 : 0;
    if (
      rank < bestRank ||
      (rank === bestRank &&
        (dist < bestDist || (dist === bestDist && (!best || el.zIndex > best.zIndex))))
    ) {
      best = el;
      bestRank = rank;
      bestDist = dist;
    }
  }
  return best;
}
