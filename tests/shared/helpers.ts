import { expect } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  createBoardDocument,
  isBox,
  SECTION_HEADER_HEIGHT,
  type BoardDocument,
  type BoardElement,
  type BoardOperation,
  type BoxElement,
  type ElementType,
} from '../../src/shared';

export const T0 = '2026-01-01T00:00:00.000Z';
export const T1 = '2026-01-02T00:00:00.000Z';

/** Applies operations to an empty board and checks that the result is a valid stored document. */
export function boardWith(...operations: BoardOperation[]): BoardDocument {
  const { board } = applyOperations(
    createBoardDocument({ title: 'Test' }, T0, 'board_test'),
    operations,
    T0,
  );
  return BoardDocumentSchema.parse(board);
}

export function element<T extends ElementType>(
  board: BoardDocument,
  id: string,
  type: T,
): Extract<BoardElement, { type: T }> {
  const found = board.elements[id];
  if (found?.type !== type) throw new Error(`expected "${id}" to be a ${type}, got ${found?.type}`);
  return found as Extract<BoardElement, { type: T }>;
}

export function boxes(board: BoardDocument, ids: string[]): BoxElement[] {
  return ids.map((id) => {
    const found = board.elements[id];
    if (!found || !isBox(found)) throw new Error(`"${id}" is not a box`);
    return found;
  });
}

export function overlaps(a: BoxElement, b: BoxElement): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function expectNoOverlap(items: BoxElement[]): void {
  const pairs = items.flatMap((a, index) => items.slice(index + 1).map((b) => [a, b] as const));
  expect(
    pairs.filter(([a, b]) => overlaps(a, b)).map(([a, b]) => `${a.id} overlaps ${b.id}`),
  ).toEqual([]);
}

/** Every item is inside the section and below its title. */
export function expectInside(section: BoxElement, items: BoxElement[]): void {
  for (const item of items) {
    expect(item.x).toBeGreaterThanOrEqual(section.x);
    expect(item.y).toBeGreaterThanOrEqual(section.y + SECTION_HEADER_HEIGHT);
    expect(item.x + item.width).toBeLessThanOrEqual(section.x + section.width);
    expect(item.y + item.height).toBeLessThanOrEqual(section.y + section.height);
  }
}

export const sticky = (id: string, extra: object = {}): BoardOperation => ({
  op: 'upsert',
  element: { type: 'sticky', id, text: id, ...extra },
});

export const section = (id: string, extra: object = {}): BoardOperation => ({
  op: 'upsert',
  element: { type: 'section', id, title: id, ...extra },
});

export const connector = (
  id: string,
  fromId: string,
  toId: string,
  extra: object = {},
): BoardOperation => ({
  op: 'upsert',
  element: {
    type: 'connector',
    id,
    start: { kind: 'box', id: fromId },
    end: { kind: 'box', id: toId },
    ...extra,
  },
});
