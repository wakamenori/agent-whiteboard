import {
  estimateLabelSize,
  isBox,
  resolveEdgeLabelPositions,
  type BoardElements,
  type BoxElement,
  type Point,
} from '../../../shared';
import {
  bounds,
  center,
  connection,
  getBox,
  routeConnectorEndpoints,
  type EdgeRoute,
  type Rect,
} from '../../drawing/previewGeometry';

export {
  bounds,
  center,
  connection,
  estimateLabelSize,
  getBox,
  resolveEdgeLabelPositions,
  routeConnectorEndpoints,
  type EdgeRoute,
  type Rect,
};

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

export function snapDistance(p: Point, box: BoxElement): number {
  const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.width));
  const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.height));
  const outside = Math.hypot(dx, dy);
  if (outside > 0 || box.type !== 'section') return outside;
  return Math.min(p.x - box.x, box.x + box.width - p.x, p.y - box.y, box.y + box.height - p.y);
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
    const dist = snapDistance(point, el);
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
