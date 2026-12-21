import {
  defaultGridColumns,
  getElement,
  isBox,
  layoutGrid,
  layoutTargets,
  type BoardDocument,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type ElementPatch,
  type Point,
} from '../../../shared';
import { connectorMovementPatch } from './actions';
import { bounds, center, getBox, type Rect } from './geometry';

export type TidyAxis = 'column' | 'row';

export interface TidyGrid {
  readonly order: readonly string[];
  readonly columns: number;
  readonly columnGap: number | undefined;
  readonly rowGap: number | undefined;
}

export interface TidyGuides {
  readonly cells: readonly Rect[];
  readonly columnGaps: readonly Rect[];
  readonly rowGaps: readonly Rect[];
  readonly frame: Rect;
}

export type TidyChange =
  | {
      readonly kind: 'apply';
      readonly preview: BoardElements;
      readonly operations: BoardOperation[];
    }
  | { readonly kind: 'locked'; readonly id: string };

const GEOMETRY = ['x', 'y', 'width', 'height'] as const;
type Span = { start: number; end: number };

function readingRows(boxes: BoxElement[]): BoxElement[][] {
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: { bottom: number; boxes: BoxElement[] }[] = [];
  for (const box of sorted) {
    const row = rows.at(-1);
    if (row && box.y + box.height / 2 <= row.bottom) {
      row.boxes.push(box);
      row.bottom = Math.max(row.bottom, box.y + box.height);
    } else {
      rows.push({ bottom: box.y + box.height, boxes: [box] });
    }
  }
  return rows.map((row) => row.boxes.sort((a, b) => a.x - b.x));
}

function spans(cells: readonly Rect[], columns: number, axis: TidyAxis): Span[] {
  const result: Span[] = [];
  cells.forEach((cell, index) => {
    const lane = axis === 'column' ? index % columns : Math.floor(index / columns);
    const start = axis === 'column' ? cell.x : cell.y;
    const end = start + (axis === 'column' ? cell.width : cell.height);
    const span = result[lane];
    result[lane] = span
      ? { start: Math.min(span.start, start), end: Math.max(span.end, end) }
      : { start, end };
  });
  return result;
}

function gapsBetween(cells: readonly Rect[], columns: number, axis: TidyAxis): Span[] {
  const lanes = spans(cells, columns, axis);
  return lanes.slice(1).flatMap((lane, index) => {
    const previous = lanes[index];
    return previous ? [{ start: previous.end, end: lane.start }] : [];
  });
}

function firstGap(
  cells: readonly Rect[],
  columns: number,
  axis: TidyAxis,
): number | null | undefined {
  const [gap] = gapsBetween(cells, columns, axis);
  if (!gap) return undefined;
  return gap.end < gap.start ? null : Math.round(gap.end - gap.start);
}

export function layoutTidy(doc: BoardDocument, grid: TidyGrid): BoardElements {
  return layoutGrid(doc, {
    elementIds: [...grid.order],
    columns: grid.columns,
    columnGap: grid.columnGap,
    rowGap: grid.rowGap,
  }).elements;
}

function isPlaced(elements: BoardElements, box: BoxElement): boolean {
  const placed = getBox(elements, box.id);
  return !!placed && Math.abs(placed.x - box.x) < 1 && Math.abs(placed.y - box.y) < 1;
}

export function detectTidyGrid(
  doc: BoardDocument,
  selectedIds: readonly string[],
): TidyGrid | undefined {
  const boxes = layoutTargets(doc.elements, selectedIds);
  const parentId = boxes[0]?.sectionId ?? null;
  if (boxes.length < 2 || boxes.some((box) => (box.sectionId ?? null) !== parentId)) return;
  const rows = readingRows(boxes);
  const cells = rows.flat();
  const columns = Math.max(...rows.map((row) => row.length));
  const columnGap = firstGap(cells, columns, 'column');
  const rowGap = firstGap(cells, columns, 'row');
  if (columnGap === null || rowGap === null) return;
  const grid = { order: cells.map(({ id }) => id), columns, columnGap, rowGap };
  const placed = layoutTidy(doc, grid);
  return boxes.every((box) => isPlaced(placed, box)) ? grid : undefined;
}

function geometryPatch(before: BoxElement, after: BoxElement): ElementPatch | undefined {
  const patch: ElementPatch = {};
  for (const key of GEOMETRY) if (before[key] !== after[key]) patch[key] = after[key];
  return Object.keys(patch).length ? patch : undefined;
}

export function tidyChange(
  doc: BoardDocument,
  grid: TidyGrid,
  locked: ReadonlySet<string>,
): TidyChange {
  const preview: BoardElements = {};
  const operations: BoardOperation[] = [];
  for (const after of Object.values(layoutTidy(doc, grid))) {
    const before = getElement(doc.elements, after.id);
    if (!before || before === after) continue;
    const patch =
      isBox(before) && isBox(after)
        ? geometryPatch(before, after)
        : before.type === 'connector' && after.type === 'connector'
          ? connectorMovementPatch(before, after)
          : undefined;
    if (!patch || !Object.keys(patch).length) continue;
    if (locked.has(after.id)) return { kind: 'locked', id: after.id };
    preview[after.id] = after;
    operations.push({ op: 'update', id: after.id, patch });
  }
  if (
    operations.length &&
    grid.columnGap === grid.rowGap &&
    grid.columns === defaultGridColumns(grid.order.length)
  ) {
    return {
      kind: 'apply',
      preview,
      operations: [
        { op: 'layout', mode: 'grid', elementIds: [...grid.order], gap: grid.columnGap },
      ],
    };
  }
  return { kind: 'apply', preview, operations };
}

export function tidyTargetsChanged(
  before: BoardElements,
  after: BoardElements,
  grid: TidyGrid,
): boolean {
  return grid.order.some((id) => {
    const a = getElement(before, id);
    const b = getElement(after, id);
    if (!a || !b || !isBox(a) || !isBox(b)) return true;
    return (a.sectionId ?? null) !== (b.sectionId ?? null) || geometryPatch(a, b) !== undefined;
  });
}

export function withGap(grid: TidyGrid, axis: TidyAxis, gap: number): TidyGrid {
  const value = Math.max(0, Math.round(gap));
  return axis === 'column' ? { ...grid, columnGap: value } : { ...grid, rowGap: value };
}

export function swapCells(grid: TidyGrid, from: number, to: number): TidyGrid {
  const order = [...grid.order];
  const a = order[from];
  const b = order[to];
  if (a === undefined || b === undefined || from === to) return grid;
  order[from] = b;
  order[to] = a;
  return { ...grid, order };
}

export function neighborCell(grid: TidyGrid, index: number, key: string): number | undefined {
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -grid.columns,
    ArrowDown: grid.columns,
  };
  const step = steps[key];
  if (step === undefined) return undefined;
  const next = index + step;
  return next >= 0 && next < grid.order.length ? next : undefined;
}

export function tidyGuides(elements: BoardElements, grid: TidyGrid): TidyGuides | undefined {
  const cells = grid.order.flatMap((id) => getBox(elements, id) ?? []);
  if (cells.length !== grid.order.length || !cells.length) return undefined;
  const frame = bounds(cells);
  return {
    cells,
    frame,
    columnGaps: gapsBetween(cells, grid.columns, 'column').map(({ start, end }) => ({
      x: start,
      y: frame.y,
      width: end - start,
      height: frame.height,
    })),
    rowGaps: gapsBetween(cells, grid.columns, 'row').map(({ start, end }) => ({
      x: frame.x,
      y: start,
      width: frame.width,
      height: end - start,
    })),
  };
}

function nearestCell(cells: readonly Rect[], point: Point): number {
  let best = 0;
  let bestDistance = Infinity;
  cells.forEach((cell, index) => {
    const middle = center(cell);
    const distance = Math.hypot(middle.x - point.x, middle.y - point.y);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export type TidyHandle =
  | { readonly kind: 'gap'; readonly axis: TidyAxis }
  | { readonly kind: 'cell'; readonly index: number };

export function dragTidyGrid(
  base: TidyGrid,
  handle: TidyHandle,
  start: Point,
  end: Point,
  cells: readonly Rect[],
): TidyGrid {
  if (handle.kind === 'cell') return swapCells(base, handle.index, nearestCell(cells, end));
  const gap = (handle.axis === 'column' ? base.columnGap : base.rowGap) ?? 0;
  return withGap(
    base,
    handle.axis,
    gap + (handle.axis === 'column' ? end.x - start.x : end.y - start.y),
  );
}
