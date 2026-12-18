import {
  estimateElementSize,
  getAncestorSectionIds,
  getElement,
  growAncestorSections,
  isBox,
  isCard,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type CardElement,
  type ElementPatch,
  type Point,
  type ShapeKind,
  type Size,
  type UpsertElementInput,
} from '../../../shared';
import { sectionAt } from './geometry';

/** The edge of the origin card that the next card grows from. */
export type Side = 'n' | 'e' | 's' | 'w';

export interface QuickRequest {
  originId: string;
  side: Side;
  /** Id of the new card. */
  id: string;
  /** Id of the connector, used only when the new card gets one. */
  lineId: string;
  /** Center of the new card, from a drag that ended on empty space. Such a card is always connected. */
  at?: Point;
  /** Replaces the origin's shape kind. A sticky ignores it. */
  shape?: ShapeKind;
}

export interface QuickPlan {
  /** The new card as the operations create it. */
  box: CardElement;
  /** The card, the growth of the sections around it, and its connector, as one batch. */
  operations: BoardOperation[];
  /** Sections around the card that grow to enclose it, at their new size. */
  expanded: BoxElement[];
}

/** Placing a card by dragging is intentional even when its body is empty. */
export function shouldCommitQuick(request: QuickRequest, text: string): boolean {
  return request.at !== undefined || text.trim().length > 0;
}

/** Clearance from every other box. */
const GAP = 24;
/** Distance from a connected origin, which leaves room for the arrow. Matches the rank spacing of flow layout. */
const LINK_GAP = 72;

type Axis = 'x' | 'y';
const LENGTH = { x: 'width', y: 'height' } as const satisfies Record<Axis, keyof Size>;
const DIRECTIONS: Record<Side, { main: Axis; cross: Axis; sign: 1 | -1 }> = {
  n: { main: 'y', cross: 'x', sign: -1 },
  e: { main: 'x', cross: 'y', sign: 1 },
  s: { main: 'y', cross: 'x', sign: 1 },
  w: { main: 'x', cross: 'y', sign: -1 },
};
const RECT_FIELDS = ['x', 'y', 'width', 'height'] as const;

/**
 * Plans the card that continues from `originId`. It keeps the origin's color,
 * shape and width, grows taller to fit `text`, and copies no labels or
 * properties. Without `at` it sits beside the origin on `side`, in the same
 * section, sliding along that side past other boxes; only a shape gets a
 * connector. With `at` it is centered there, joins the section under that
 * point, and always gets a connector.
 */
export function planQuick(
  elements: BoardElements,
  request: QuickRequest,
  text: string,
): QuickPlan | undefined {
  const { id, lineId } = request;
  const origin = getElement(elements, request.originId);
  if (!origin || !isCard(origin)) return undefined;
  if (id === lineId || getElement(elements, id) || getElement(elements, lineId)) return undefined;

  const shape = origin.type === 'shape' ? (request.shape ?? origin.shape) : undefined;
  const linked = request.at !== undefined || origin.type === 'shape';
  const size = fitSize(origin, shape, text);
  const fields = {
    id,
    ...place(elements, origin, size, request, linked ? LINK_GAP : GAP),
    ...size,
    color: origin.color,
    text,
  };
  const element: UpsertElementInput = shape
    ? { ...fields, type: 'shape', shape }
    : { ...fields, type: 'sticky' };
  // Only the preview needs a z-index. The server stacks the card on top when it is created.
  const zIndex = Object.values(elements).reduce((top, e) => Math.max(top, e.zIndex), 0) + 1;
  const box: CardElement = shape
    ? { ...fields, type: 'shape', shape, zIndex }
    : { ...fields, type: 'sticky', zIndex };

  const growth = growParents(elements, box);
  const operations: BoardOperation[] = [{ op: 'upsert', element }, ...growth.operations];
  if (linked) {
    operations.push({
      op: 'upsert',
      element: {
        id: lineId,
        type: 'connector',
        fromId: origin.id,
        toId: id,
        fromAnchor: { side: request.side, offset: 0.5 },
      },
    });
  }
  return { box, operations, expanded: growth.expanded };
}

/** Keeps the origin's width and grows the height until `text` fits. */
function fitSize(origin: CardElement, shape: ShapeKind | undefined, text: string): Size {
  const { width } = origin;
  const fitted = estimateElementSize(origin.type, text, { shape, width });
  return { width, height: Math.max(origin.height, fitted.height) };
}

/** A dropped card is centered on the point, in the section under it. Others stay in the origin's section. */
function place(
  elements: BoardElements,
  origin: CardElement,
  size: Size,
  { at, side }: QuickRequest,
  distance: number,
): Point & { sectionId: string | null } {
  if (at) {
    const x = Math.round(at.x - size.width / 2);
    return { x, y: Math.round(at.y - size.height / 2), sectionId: sectionAt(elements, at) };
  }
  return {
    ...beside(elements, origin, size, DIRECTIONS[side], distance),
    sectionId: origin.sectionId ?? null,
  };
}

const overlaps = (start: number, end: number, otherStart: number, otherEnd: number) =>
  start < otherEnd && otherStart < end;

/**
 * Puts the card `distance` past the origin's side, centered on it. When other
 * boxes are in the way it slides along the side to the nearest free spot,
 * preferring down or right on a tie. Boxes never move to make room.
 */
function beside(
  elements: BoardElements,
  origin: CardElement,
  size: Size,
  { main, cross, sign }: (typeof DIRECTIONS)[Side],
  distance: number,
): Point {
  const along = size[LENGTH[main]];
  const across = size[LENGTH[cross]];
  const start = Math.round(
    sign > 0 ? origin[main] + origin[LENGTH[main]] + distance : origin[main] - distance - along,
  );
  const preferred = Math.round(origin[cross] + (origin[LENGTH[cross]] - across) / 2);

  // The sections that hold the origin also hold the new card, so they are no obstacle.
  const ignored = new Set([origin.id, ...getAncestorSectionIds(elements, origin.id)]);
  const blocked = Object.values(elements)
    .filter(isBox)
    .filter(
      (box) =>
        !ignored.has(box.id) &&
        overlaps(start - GAP, start + along + GAP, box[main], box[main] + box[LENGTH[main]]),
    )
    .map((box) => ({ from: box[cross] - GAP, to: box[cross] + box[LENGTH[cross]] + GAP }));
  const isFree = (offset: number) =>
    blocked.every(({ from, to }) => !overlaps(offset, offset + across, from, to));
  const distanceTo = (offset: number) => Math.abs(offset - preferred);
  // A free spot always exists before the first or after the last blocked range.
  const offset = [preferred, ...blocked.flatMap(({ from, to }) => [to, from - across])]
    .filter(isFree)
    .reduce((best, candidate) =>
      distanceTo(candidate) < distanceTo(best) ||
      (distanceTo(candidate) === distanceTo(best) && candidate > best)
        ? candidate
        : best,
    );
  return main === 'x' ? { x: start, y: offset } : { x: offset, y: start };
}

/**
 * Cards placed at explicit coordinates do not enlarge their sections on the
 * server, so the batch carries that growth as updates of the fields that change.
 */
function growParents(
  elements: BoardElements,
  box: CardElement,
): { operations: BoardOperation[]; expanded: BoxElement[] } {
  const grown = growAncestorSections({ ...elements, [box.id]: box }, box.id);
  const operations: BoardOperation[] = [];
  const expanded: BoxElement[] = [];
  for (const id of getAncestorSectionIds(grown, box.id)) {
    const before = getElement(elements, id);
    const after = getElement(grown, id);
    if (before?.type !== 'section' || after?.type !== 'section') continue;
    const patch: ElementPatch = {};
    for (const field of RECT_FIELDS) {
      if (before[field] !== after[field]) patch[field] = after[field];
    }
    if (Object.keys(patch).length === 0) continue;
    operations.push({ op: 'update', id, patch });
    expanded.push(after);
  }
  return { operations, expanded };
}
