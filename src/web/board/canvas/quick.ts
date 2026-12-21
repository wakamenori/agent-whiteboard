import {
  estimateElementSize,
  getAncestorSectionIds,
  getElement,
  growAncestorSections,
  isBox,
  isCard,
  normalizeRichText,
  plainText,
  type AnchorSide,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type CardElement,
  type ElementPatch,
  type Point,
  type RichText,
  type ShapeElement,
  type ShapeKind,
  type Size,
  type StickyElement,
} from '../../../shared';
import { sectionAt } from './geometry';

export interface QuickRequest {
  originId: string;
  side: AnchorSide;
  id: string;
  lineId: string;
  at?: Point;
  shape?: ShapeKind;
}

export interface QuickPlan {
  box: CardElement;
  operations: BoardOperation[];
  expanded: BoxElement[];
}

export function shouldCommitQuick(request: QuickRequest, text: RichText): boolean {
  return request.at !== undefined || plainText(text).trim().length > 0;
}

const GAP = 24;
const LINK_GAP = 72;

type Axis = 'x' | 'y';
type Direction = { main: Axis; cross: Axis; sign: 1 | -1 };
const LENGTH = { x: 'width', y: 'height' } as const satisfies Record<Axis, keyof Size>;
const DIRECTIONS: Record<AnchorSide, Direction> = {
  top: { main: 'y', cross: 'x', sign: -1 },
  right: { main: 'x', cross: 'y', sign: 1 },
  bottom: { main: 'y', cross: 'x', sign: 1 },
  left: { main: 'x', cross: 'y', sign: -1 },
};
const RECT_FIELDS = ['x', 'y', 'width', 'height'] as const;

export function planQuick(
  elements: BoardElements,
  request: QuickRequest,
  text: RichText,
): QuickPlan | undefined {
  const { id, lineId } = request;
  const origin = getElement(elements, request.originId);
  if (!origin || !isCard(origin)) return undefined;
  if (id === lineId || getElement(elements, id) || getElement(elements, lineId)) return undefined;

  const look = lookOf(origin, request.shape);
  const linked = request.at !== undefined || origin.type === 'shape';
  const size = fitSize(look, origin, text);
  const placed = place(elements, origin, size, request, linked ? LINK_GAP : GAP);
  const zIndex = Object.values(elements).reduce((top, e) => Math.max(top, e.zIndex), 0) + 1;
  const fields = { id, ...placed, ...size, text: normalizeRichText(text) };
  const box: CardElement = { ...look, ...fields, zIndex };

  const growth = growParents(elements, box);
  const operations: BoardOperation[] = [
    { op: 'upsert', element: { ...look, ...fields } },
    ...growth.operations,
  ];
  if (linked) {
    operations.push({
      op: 'upsert',
      element: {
        id: lineId,
        type: 'connector',
        start: { kind: 'box', id: origin.id, side: request.side },
        end: { kind: 'box', id },
      },
    });
  }
  return { box, operations, expanded: growth.expanded };
}

type Own =
  | 'id'
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'sectionId'
  | 'zIndex'
  | 'text'
  | 'labelIds'
  | 'properties';
type Look = Omit<StickyElement, Own> | Omit<ShapeElement, Own>;

function withoutOwn<T extends CardElement>(card: T): Omit<T, Own> {
  const {
    id: _id,
    x: _x,
    y: _y,
    width: _width,
    height: _height,
    sectionId: _sectionId,
    zIndex: _zIndex,
    text: _text,
    labelIds: _labelIds,
    properties: _properties,
    ...look
  } = card;
  return look;
}

function lookOf(origin: CardElement, shape: ShapeKind | undefined): Look {
  return origin.type === 'shape'
    ? { ...withoutOwn(origin), shape: shape ?? origin.shape }
    : withoutOwn(origin);
}

function fitSize(look: Look, origin: CardElement, text: RichText): Size {
  const fitted = estimateElementSize(look.type, normalizeRichText(text), {
    shape: look.type === 'shape' ? look.shape : undefined,
    width: origin.width,
    fontSize: look.fontSize,
  });
  return { width: origin.width, height: Math.max(origin.height, fitted.height) };
}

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

function beside(
  elements: BoardElements,
  origin: CardElement,
  size: Size,
  { main, cross, sign }: Direction,
  distance: number,
): Point {
  const along = size[LENGTH[main]];
  const across = size[LENGTH[cross]];
  const start = Math.round(
    sign > 0 ? origin[main] + origin[LENGTH[main]] + distance : origin[main] - distance - along,
  );
  const preferred = Math.round(origin[cross] + (origin[LENGTH[cross]] - across) / 2);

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
