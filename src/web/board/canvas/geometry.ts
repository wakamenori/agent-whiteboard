import {
  BODY_FONT_PX,
  isBox,
  LABEL_FONT_PX,
  measureText,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type Point,
  type SectionElement,
  type Size,
} from '../../../shared';
import {
  bezierPoint,
  bounds,
  center,
  connection,
  curve,
  getBox,
  routeConnectorEndpoints,
  routePointAndTangent,
  sampleRoute,
  type EdgeRoute,
  type Rect,
} from '../../drawing/previewGeometry';

export {
  bezierPoint,
  bounds,
  center,
  connection,
  curve,
  getBox,
  routeConnectorEndpoints,
  type EdgeRoute,
  type Rect,
};

const LABEL_PAD_X = 20;
const LABEL_PAD_Y = 10;
const LABEL_MARGIN = 8;
const SECTION_HEADER_PILL_HEIGHT = 34;
const T_CANDIDATES = [0.5, 0.36, 0.64, 0.28, 0.72, 0.42, 0.58, 0.2, 0.8];
const NORMAL_OFFSETS = [0, 26, -26, 48, -48];

function sectionHeaderRect(section: SectionElement): Rect {
  const title = section.title || 'Section';
  return {
    x: section.x + SECTION_PADDING / 2,
    y: section.y + (SECTION_HEADER_HEIGHT - SECTION_HEADER_PILL_HEIGHT) / 2,
    width: Math.min(
      Math.max(0, section.width - SECTION_PADDING),
      measureText(title, BODY_FONT_PX).width + 24,
    ),
    height: SECTION_HEADER_PILL_HEIGHT,
  };
}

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

function centeredRect(point: Point, size: Size): Rect {
  return {
    x: point.x - size.width / 2,
    y: point.y - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

/** Label spots along the route and beside it. `bias` grows with the distance from the midpoint. */
function labelCandidates(route: EdgeRoute): { point: Point; bias: number }[] {
  return NORMAL_OFFSETS.flatMap((offset) =>
    T_CANDIDATES.map((t) => {
      const bias = Math.abs(t - 0.5) * 20 + Math.abs(offset) * 1.5;
      const { point: base, tangent: tan } = routePointAndTangent(route, t);
      if (offset === 0) return { point: base, bias };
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
  const obstacles: Rect[] = [];
  for (const el of all) {
    if (!isBox(el)) continue;
    obstacles.push(el.type === 'section' ? sectionHeaderRect(el) : el);
  }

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

function distanceToRectBorder(point: Point, rect: Rect): number {
  const outside = distanceToRect(point, rect);
  if (outside > 0) return outside;
  return Math.min(
    point.x - rect.x,
    rect.x + rect.width - point.x,
    point.y - rect.y,
    rect.y + rect.height - point.y,
  );
}

/**
 * Finds the best box to magnetically snap a connector endpoint to within `radius` world px.
 * Prefers non-section boxes over sections and direct hits over nearby edges.
 * Sections snap only near their border perimeter so free-point connectors can draw inside them.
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
    const dist =
      el.type === 'section' ? distanceToRectBorder(point, el) : distanceToRect(point, el);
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
