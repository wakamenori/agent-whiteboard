import { connectorRoute, type EdgeRoute, type Point, type Rect } from './geometry';
import { rectOverlapArea, resolveEdgeLabelRects } from './labelLayout';
import { plainText } from './richText';
import {
  connectorBoxIds,
  getElement,
  isBox,
  type BoardDocument,
  type BoxElement,
  type ConnectorElement,
} from './schema';
import { findTextOverflows, type TextOverflowWarning } from './sizing';

export interface OverlapWarning {
  code: 'OVERLAP';
  ids: [string, string];
  area: number;
}

export interface OutsideSectionWarning {
  code: 'OUTSIDE_SECTION';
  id: string;
  sectionId: string;
}

export interface ConnectorCrossingWarning {
  code: 'CONNECTOR_CROSSING';
  id: string;
  boxIds: string[];
}

export interface LabelOverlapWarning {
  code: 'LABEL_OVERLAP';
  id: string;
  targets: string[];
}

export type BoardWarning =
  | TextOverflowWarning
  | OverlapWarning
  | OutsideSectionWarning
  | ConnectorCrossingWarning
  | LabelOverlapWarning;

const OVERLAP_MIN_PX = 2;
const SECTION_TOLERANCE_PX = 1;
const CROSSING_INSET_PX = 2;

interface DiagnosticSnapshot {
  board: BoardDocument;
  boxes: BoxElement[];
  contentBoxes: BoxElement[];
  obstacles: BoxElement[];
  connectors: ConnectorElement[];
  routes: Map<string, EdgeRoute>;
}

function hasVisibleContent(box: BoxElement): boolean {
  if (box.type === 'section' || box.type === 'image') return false;
  if (box.type === 'shape') return plainText(box.text).trim().length > 0;
  return true;
}

function significantOverlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= OVERLAP_MIN_PX || height <= OVERLAP_MIN_PX) return 0;
  return Math.round(rectOverlapArea(a, b));
}

function buildSnapshot(board: BoardDocument): DiagnosticSnapshot {
  const boxes: BoxElement[] = [];
  const contentBoxes: BoxElement[] = [];
  const obstacles: BoxElement[] = [];
  const connectors: ConnectorElement[] = [];
  const routes = new Map<string, EdgeRoute>();

  for (const el of Object.values(board.elements)) {
    if (isBox(el)) {
      boxes.push(el);
      const visible = hasVisibleContent(el);
      if (visible) contentBoxes.push(el);
      if (visible || el.type === 'image') obstacles.push(el);
    } else {
      connectors.push(el);
      const route = connectorRoute(board.elements, el);
      if (route) routes.set(el.id, route);
    }
  }
  return { board, boxes, contentBoxes, obstacles, connectors, routes };
}

function findOverlaps(
  { contentBoxes }: DiagnosticSnapshot,
  touched?: ReadonlySet<string>,
): OverlapWarning[] {
  const warnings: OverlapWarning[] = [];
  for (let i = 0; i < contentBoxes.length; i++) {
    const a = contentBoxes[i];
    if (!a) continue;
    for (let j = i + 1; j < contentBoxes.length; j++) {
      const b = contentBoxes[j];
      if (!b) continue;
      if (touched && !touched.has(a.id) && !touched.has(b.id)) continue;
      const area = significantOverlapArea(a, b);
      if (area <= 0) continue;
      const ids: [string, string] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      warnings.push({ code: 'OVERLAP', ids, area });
    }
  }
  return warnings;
}

function findOutsideSections(
  { board, boxes }: DiagnosticSnapshot,
  touched?: ReadonlySet<string>,
): OutsideSectionWarning[] {
  const warnings: OutsideSectionWarning[] = [];
  for (const el of boxes) {
    if (!el.sectionId) continue;
    if (touched && !touched.has(el.id) && !touched.has(el.sectionId)) continue;
    const parent = getElement(board.elements, el.sectionId);
    if (!parent || parent.type !== 'section') continue;
    const outside =
      el.x < parent.x - SECTION_TOLERANCE_PX ||
      el.y < parent.y - SECTION_TOLERANCE_PX ||
      el.x + el.width > parent.x + parent.width + SECTION_TOLERANCE_PX ||
      el.y + el.height > parent.y + parent.height + SECTION_TOLERANCE_PX;
    if (outside) warnings.push({ code: 'OUTSIDE_SECTION', id: el.id, sectionId: parent.id });
  }
  return warnings;
}

function segmentIntersectsRect(a: Point, b: Point, rect: Rect): boolean {
  const minX = rect.x + CROSSING_INSET_PX;
  const maxX = rect.x + rect.width - CROSSING_INSET_PX;
  const minY = rect.y + CROSSING_INSET_PX;
  const maxY = rect.y + rect.height - CROSSING_INSET_PX;
  if (minX >= maxX || minY >= maxY) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, a.x - minX) &&
    clip(dx, maxX - a.x) &&
    clip(-dy, a.y - minY) &&
    clip(dy, maxY - a.y) &&
    t0 <= t1
  );
}

function polylineCrossesBox(points: readonly Point[], box: Rect): boolean {
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    if (start && end && segmentIntersectsRect(start, end, box)) return true;
  }
  return false;
}

function findCrossedBoxesForEdge(
  snapshot: DiagnosticSnapshot,
  edge: ConnectorElement,
  touched?: ReadonlySet<string>,
): string[] {
  const route = snapshot.routes.get(edge.id);
  if (!route || route.points.length < 2) return [];

  const endpoints = new Set(connectorBoxIds(edge));
  const edgeTouched =
    !touched || touched.has(edge.id) || [...endpoints].some((id) => touched.has(id));
  const endpointBoxes: BoxElement[] = [];
  for (const id of endpoints) {
    const target = getElement(snapshot.board.elements, id);
    if (target && isBox(target)) endpointBoxes.push(target);
  }

  const crossed: string[] = [];
  for (const box of snapshot.obstacles) {
    if (endpoints.has(box.id)) continue;
    if (endpointBoxes.some((ep) => significantOverlapArea(ep, box) > 0)) continue;
    if (!edgeTouched && touched && !touched.has(box.id)) continue;
    if (polylineCrossesBox(route.points, box)) crossed.push(box.id);
  }
  return crossed.sort();
}

function findConnectorCrossings(
  snapshot: DiagnosticSnapshot,
  touched?: ReadonlySet<string>,
): ConnectorCrossingWarning[] {
  if (snapshot.obstacles.length === 0) return [];
  const warnings: ConnectorCrossingWarning[] = [];
  for (const edge of snapshot.connectors) {
    const boxIds = findCrossedBoxesForEdge(snapshot, edge, touched);
    if (boxIds.length > 0) warnings.push({ code: 'CONNECTOR_CROSSING', id: edge.id, boxIds });
  }
  return warnings;
}

function collectLabelTargets(
  edge: ConnectorElement,
  labelRect: Rect,
  labelRects: Readonly<Record<string, Rect>>,
  snapshot: DiagnosticSnapshot,
  touched?: ReadonlySet<string>,
): string[] {
  const edgeTouched =
    !touched || touched.has(edge.id) || connectorBoxIds(edge).some((id) => touched.has(id));
  const inScope = (targetId: string) => edgeTouched || !touched || touched.has(targetId);
  const targets = new Set<string>();

  for (const box of snapshot.obstacles) {
    if (inScope(box.id) && significantOverlapArea(labelRect, box) > 0) targets.add(box.id);
  }
  for (const [otherId, otherRect] of Object.entries(labelRects)) {
    if (
      otherId !== edge.id &&
      inScope(otherId) &&
      significantOverlapArea(labelRect, otherRect) > 0
    ) {
      targets.add(otherId);
    }
  }
  for (const [otherId, route] of snapshot.routes) {
    if (otherId !== edge.id && inScope(otherId) && polylineCrossesBox(route.points, labelRect)) {
      targets.add(otherId);
    }
  }
  return [...targets].sort();
}

function findLabelOverlaps(
  snapshot: DiagnosticSnapshot,
  touched?: ReadonlySet<string>,
): LabelOverlapWarning[] {
  const labeled = snapshot.connectors.filter((edge) => Boolean(edge.label));
  if (labeled.length === 0) return [];

  const labelRects = resolveEdgeLabelRects(snapshot.board.elements, snapshot.routes);
  const warnings: LabelOverlapWarning[] = [];
  for (const edge of labeled) {
    const rect = labelRects[edge.id];
    if (!rect) continue;
    const targets = collectLabelTargets(edge, rect, labelRects, snapshot, touched);
    if (targets.length > 0) warnings.push({ code: 'LABEL_OVERLAP', id: edge.id, targets });
  }
  return warnings;
}

/**
 * Pure spatial diagnostics for a board (or a touched subset of element IDs).
 * Never mutates the board; excludes empty background frames, sections, and image-overlaid notes
 * from overlap noise so intentional visual layering is not penalized.
 */
export function findBoardDiagnostics(board: BoardDocument, ids?: Iterable<string>): BoardWarning[] {
  const touched = ids ? new Set(ids) : undefined;
  const snapshot = buildSnapshot(board);
  return [
    ...findTextOverflows(board, touched),
    ...findOverlaps(snapshot, touched),
    ...findOutsideSections(snapshot, touched),
    ...findConnectorCrossings(snapshot, touched),
    ...findLabelOverlaps(snapshot, touched),
  ];
}
