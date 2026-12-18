import { Graph, layout as runDagre } from '@dagrejs/dagre';
import type { EdgeLabel, GraphLabel, NodeLabel } from '@dagrejs/dagre';
import { BoardOperationError, type LayoutDirection } from './protocol';
import {
  getAncestorSectionIds,
  getElement,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type SectionElement,
} from './schema';
import {
  BODY_FONT_PX,
  LABEL_FONT_PX,
  measureText,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  type Size,
} from './sizing';

export interface Point {
  x: number;
  y: number;
}

export interface LayoutScope {
  /** Lay out the children of this section. Null or omitted means the top level. */
  sectionId?: string | null;
  /** Lay out only these elements, keeping the top-left corner of the group in place. */
  elementIds?: string[];
  gap?: number;
}

export interface FlowLayoutOptions extends LayoutScope {
  direction: LayoutDirection;
}

export interface GridLayoutOptions extends LayoutScope {
  /** Defaults to a roughly square grid. */
  columns?: number;
  /** Space between columns. Defaults to `gap`. */
  columnGap?: number;
  /** Space between rows. Defaults to `gap`. */
  rowGap?: number;
}

const FLOW_GAP = 48;
const GRID_GAP = 24;
const PLACEMENT_GAP = 24;
/** Rows of automatically placed top-level elements wrap at this width. */
const PLACEMENT_ROW_WIDTH = 1600;

/**
 * Layered layout that follows the connectors. Moving a section moves everything
 * inside it, and a connector into a section's child counts as one to the section.
 */
export function layoutFlow(doc: BoardDocument, options: FlowLayoutOptions): BoardDocument {
  const { targets, section } = resolveTargets(doc.elements, options);
  if (targets.length === 0) return doc;

  const gap = options.gap ?? FLOW_GAP;
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({
    rankdir: options.direction,
    nodesep: gap,
    ranksep: gap * 1.5,
    edgesep: gap / 2,
  });
  for (const { id, width, height } of targets) graph.setNode(id, { width, height });

  const targetIds = new Set(targets.map(({ id }) => id));
  for (const element of Object.values(doc.elements)) {
    if (element.type !== 'connector') continue;
    if (!element.fromId || !element.toId) continue;
    const from = findTargetContaining(doc.elements, targetIds, element.fromId);
    const to = findTargetContaining(doc.elements, targetIds, element.toId);
    if (!from || !to || from === to) continue;
    const labelSize = element.label
      ? measureText(element.label, LABEL_FONT_PX)
      : { width: 0, height: 0 };
    graph.setEdge(from, to, { ...labelSize, minlen: 1, weight: 1, labelpos: 'c' }, element.id);
  }
  runDagre(graph);

  const positions = targets.map(({ id, width, height }) => {
    const { x, y } = graph.node(id);
    if (x === undefined || y === undefined) throw new Error(`dagre did not position "${id}"`);
    return { x: x - width / 2, y: y - height / 2 };
  });
  return placeTargets(doc, targets, positions, section, options.elementIds !== undefined, 'grow');
}

export function defaultGridColumns(count: number) {
  return Math.ceil(Math.sqrt(count));
}

/** Row-major grid whose columns and rows are as large as their largest element. */
export function layoutGrid(doc: BoardDocument, options: GridLayoutOptions = {}): BoardDocument {
  const { targets, section } = resolveTargets(doc.elements, options);
  if (targets.length === 0) return doc;

  const gap = options.gap ?? GRID_GAP;
  const columns = options.columns ?? defaultGridColumns(targets.length);
  if (!Number.isInteger(columns) || columns < 1) {
    throw new BoardOperationError('INVALID', 'columns must be a positive integer');
  }
  const columnWidths: number[] = [];
  const rowHeights: number[] = [];
  targets.forEach(({ width, height }, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    columnWidths[column] = Math.max(columnWidths[column] ?? 0, width);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, height);
  });
  const columnOffsets = offsets(columnWidths, options.columnGap ?? gap);
  const rowOffsets = offsets(rowHeights, options.rowGap ?? gap);

  const positions = targets.map((_, index) => ({
    x: columnOffsets[index % columns] ?? 0,
    y: rowOffsets[Math.floor(index / columns)] ?? 0,
  }));
  return placeTargets(doc, targets, positions, section, options.elementIds !== undefined, 'fit');
}

/**
 * First free spot for a new element, scanning left to right and then down.
 * Inside a section the spot may lie below its current bottom edge; follow up
 * with `growAncestorSections` to enclose it.
 */
export function findNonOverlappingPosition(
  doc: Pick<BoardDocument, 'elements'>,
  width: number,
  height: number,
  sectionId?: string | null,
): Point {
  const section = sectionId ? requireSection(doc.elements, sectionId) : null;
  const obstacles = Object.values(doc.elements)
    .filter(isBox)
    .filter((element) => !section || element.sectionId === section.id)
    .sort((a, b) => a.x - b.x);

  const origin = section ? contentOrigin(section) : topLeft(obstacles);
  const rowEnd = section
    ? section.x + section.width - SECTION_PADDING
    : Math.max(origin.x + PLACEMENT_ROW_WIDTH, ...obstacles.map(right));

  // The last row sits below every obstacle, so the search always ends there at the latest.
  const rowStarts = new Set([
    origin.y,
    ...obstacles.map((obstacle) => bottom(obstacle) + PLACEMENT_GAP),
  ]);
  const lastRow = Math.max(...rowStarts);
  const rows = [...rowStarts].filter((y) => y >= origin.y && y < lastRow).sort((a, b) => a - b);

  for (const y of rows) {
    let x = origin.x;
    for (const obstacle of obstacles) {
      const sharesRow =
        obstacle.y < y + height + PLACEMENT_GAP && bottom(obstacle) + PLACEMENT_GAP > y;
      if (!sharesRow) continue;
      if (x + width + PLACEMENT_GAP <= obstacle.x) break;
      x = Math.max(x, right(obstacle) + PLACEMENT_GAP);
    }
    if (x + width <= rowEnd) return { x, y };
  }
  return { x: origin.x, y: lastRow };
}

/** Ids of everything inside a section, parents before their children. */
export function getDescendantIds(elements: BoardElements, sectionId: string): string[] {
  const descendants: string[] = [];
  let parents = new Set([sectionId]);
  while (parents.size > 0) {
    const children = Object.values(elements).filter(
      (element) => element.sectionId && parents.has(element.sectionId),
    );
    descendants.push(...children.map(({ id }) => id));
    parents = new Set(children.filter(({ type }) => type === 'section').map(({ id }) => id));
  }
  return descendants;
}

/** Enlarges the sections around `id`, from the inside out, until each encloses its children. */
export function growAncestorSections(elements: BoardElements, id: string): BoardElements {
  let result = elements;
  for (const sectionId of getAncestorSectionIds(elements, id)) {
    result = resizeSection(result, requireSection(result, sectionId), 'grow');
  }
  return result;
}

export function isBox(element: BoardElement): element is BoxElement {
  return element.type !== 'connector';
}

function right(box: BoxElement): number {
  return box.x + box.width;
}

function bottom(box: BoxElement): number {
  return box.y + box.height;
}

function topLeft(points: Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  return { x: Math.min(...points.map(({ x }) => x)), y: Math.min(...points.map(({ y }) => y)) };
}

function contentOrigin(section: SectionElement): Point {
  return { x: section.x + SECTION_PADDING, y: section.y + SECTION_HEADER_HEIGHT };
}

function offsets(sizes: number[], gap: number): number[] {
  let next = 0;
  return sizes.map((size) => {
    const offset = next;
    next += size + gap;
    return offset;
  });
}

function requireSection(elements: BoardElements, id: string): SectionElement {
  const section = getElement(elements, id);
  if (!section) throw new BoardOperationError('NOT_FOUND', `section "${id}" does not exist`);
  if (section.type !== 'section')
    throw new BoardOperationError('INVALID', `"${id}" is not a section`);
  return section;
}

/**
 * The boxes a layout of `elementIds` moves, in the order listed. Connectors, unknown ids, and
 * elements whose section is also listed are left out.
 */
export function layoutTargets(elements: BoardElements, elementIds: Iterable<string>): BoxElement[] {
  const requestedIds = new Set(elementIds);
  return [...requestedIds]
    .flatMap((id) => getElement(elements, id) ?? [])
    .filter(isBox)
    .filter(
      ({ id }) =>
        !getAncestorSectionIds(elements, id).some((ancestorId) => requestedIds.has(ancestorId)),
    );
}

function resolveTargets(
  elements: BoardElements,
  scope: LayoutScope,
): { targets: BoxElement[]; section: SectionElement | null } {
  const section = scope.sectionId ? requireSection(elements, scope.sectionId) : null;
  if (!scope.elementIds) {
    const parentId = section?.id ?? null;
    const targets = Object.values(elements)
      .filter(isBox)
      .filter((element) => (element.sectionId ?? null) === parentId);
    return { targets, section };
  }

  const missingId = scope.elementIds.find((id) => !getElement(elements, id));
  if (missingId !== undefined) {
    throw new BoardOperationError('NOT_FOUND', `element "${missingId}" does not exist`);
  }
  const targets = layoutTargets(elements, scope.elementIds);

  const parentIds = new Set(targets.map((element) => element.sectionId ?? null));
  if (section && [...parentIds].some((parentId) => parentId !== section.id)) {
    throw new BoardOperationError(
      'INVALID',
      `elementIds must all be direct children of section "${section.id}"`,
    );
  }
  if (parentIds.size > 1) {
    throw new BoardOperationError('INVALID', 'elementIds must all belong to the same section');
  }
  const [parentId] = parentIds;
  return { targets, section: parentId ? requireSection(elements, parentId) : null };
}

function findTargetContaining(
  elements: BoardElements,
  targetIds: Set<string>,
  id: string,
): string | undefined {
  return [id, ...getAncestorSectionIds(elements, id)].find((candidate) => targetIds.has(candidate));
}

/** Moves targets to `positions`, which are relative to each other, and resizes the surrounding sections. */
function placeTargets(
  doc: BoardDocument,
  targets: BoxElement[],
  positions: Point[],
  section: SectionElement | null,
  keepInPlace: boolean,
  resizeMode: 'grow' | 'fit',
): BoardDocument {
  const current = topLeft(targets);
  let origin = current;
  if (section) {
    const content = contentOrigin(section);
    origin = keepInPlace
      ? { x: Math.max(current.x, content.x), y: Math.max(current.y, content.y) }
      : content;
  }
  const start = topLeft(positions);

  let elements = { ...doc.elements };
  targets.forEach((target, index) => {
    const position = positions[index] ?? start;
    const dx = Math.round(origin.x + position.x - start.x) - target.x;
    const dy = Math.round(origin.y + position.y - start.y) - target.y;
    const movedIds =
      target.type === 'section'
        ? [target.id, ...getDescendantIds(elements, target.id)]
        : [target.id];
    for (const id of movedIds) {
      const element = getElement(elements, id);
      if (element && isBox(element))
        elements[id] = { ...element, x: element.x + dx, y: element.y + dy };
    }
  });

  if (section) {
    elements = resizeSection(elements, section, resizeMode);
    elements = growAncestorSections(elements, section.id);
  }
  return { ...doc, elements };
}

/** `grow` never moves an edge inwards. `fit` also pulls in the right and bottom edges. */
function resizeSection(
  elements: BoardElements,
  section: SectionElement,
  mode: 'grow' | 'fit',
): BoardElements {
  const children = Object.values(elements)
    .filter(isBox)
    .filter((element) => element.sectionId === section.id);
  if (children.length === 0) return elements;

  const childOrigin = topLeft(children);
  const x = Math.min(section.x, childOrigin.x - SECTION_PADDING);
  const y = Math.min(section.y, childOrigin.y - SECTION_HEADER_HEIGHT);
  const titleWidth = measureText(section.title, BODY_FONT_PX).width + SECTION_PADDING * 2;
  const minimum =
    mode === 'grow'
      ? { right: right(section), bottom: bottom(section) }
      : { right: x + titleWidth, bottom: y };
  const size: Size = {
    width: Math.max(minimum.right, ...children.map((child) => right(child) + SECTION_PADDING)) - x,
    height:
      Math.max(minimum.bottom, ...children.map((child) => bottom(child) + SECTION_PADDING)) - y,
  };
  return { ...elements, [section.id]: { ...section, x, y, ...size } };
}
