import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  createBoardDocument,
  isBox,
  translateConnectorPoints,
  type BoardDocument,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type Point,
} from '../../src/shared';
import {
  adopt,
  duplicate,
  expanded,
  hasPointEndpoint,
  membershipOperations,
  moveOperations,
  resize,
  resolveConnectorSectionId,
} from '../../src/web/board/canvas/actions';

const size = { width: 100, height: 100 };
const { board } = applyOperations(createBoardDocument({ title: 'Sections' }), [
  {
    op: 'upsert',
    element: {
      type: 'section',
      id: 'inner',
      title: 'inner',
      x: 100,
      y: 100,
      width: 200,
      height: 200,
    },
  },
  {
    op: 'upsert',
    element: { type: 'sticky', id: 'child', text: '', x: 150, y: 150, ...size, sectionId: 'inner' },
  },
  { op: 'upsert', element: { type: 'sticky', id: 'loose', text: '', x: 400, y: 150, ...size } },
  { op: 'upsert', element: { type: 'sticky', id: 'partial', text: '', x: 750, y: 150, ...size } },
  { op: 'upsert', element: { type: 'sticky', id: 'outside', text: '', x: 1200, y: 150, ...size } },
  // Drawn last around existing items, so nothing belongs to it yet.
  {
    op: 'upsert',
    element: { type: 'section', id: 'outer', title: 'outer', x: 0, y: 0, width: 800, height: 500 },
  },
]);
const box = (doc: BoardDocument, id: string) => doc.elements[id] as BoxElement;
const parents = (doc: BoardDocument) =>
  Object.fromEntries(Object.values(doc.elements).map((e) => [e.id, e.sectionId ?? null]));

/** Drags the items the way the canvas does. */
function drag(doc: BoardDocument, ids: string[], delta: Point) {
  const items = ids.map((id) => doc.elements[id]!);
  const moved: BoardElements = {};
  for (const e of expanded(adopt(doc.elements, items), items)) {
    if (isBox(e)) moved[e.id] = { ...e, x: e.x + delta.x, y: e.y + delta.y };
    else if (hasPointEndpoint(e)) moved[e.id] = translateConnectorPoints(e, delta.x, delta.y);
  }
  return applyOperations(doc, moveOperations(doc.elements, moved, false)).board;
}

function resized(doc: BoardDocument, id: string, handle: string, delta: Point) {
  const next = resize(box(doc, id), handle, delta);
  return applyOperations(doc, moveOperations(doc.elements, { [id]: next }, true)).board;
}

describe('section contents', () => {
  it('moves and adopts enclosed items that were never assigned to the section', () => {
    const after = drag(board, ['outer'], { x: 2000, y: 10 });
    for (const id of ['outer', 'inner', 'child', 'loose']) {
      expect(box(after, id)).toMatchObject({
        x: box(board, id).x + 2000,
        y: box(board, id).y + 10,
      });
    }
    expect(box(after, 'partial')).toEqual(box(board, 'partial'));
    expect(box(after, 'outside')).toEqual(box(board, 'outside'));
    expect(parents(after)).toEqual({
      outer: null,
      inner: 'outer',
      child: 'inner',
      loose: 'outer',
      partial: null,
      outside: null,
    });
    expect(box(after, 'inner').zIndex).toBeGreaterThan(box(after, 'outer').zIndex);
  });

  it('leaves the surrounding section in place when an inner section moves', () => {
    const after = drag(board, ['inner'], { x: 20, y: 20 });
    expect(box(after, 'child')).toMatchObject({ x: 170, y: 170, sectionId: 'inner' });
    expect(box(after, 'outer')).toEqual(box(board, 'outer'));
    expect(box(after, 'loose')).toEqual(box(board, 'loose'));
  });

  it('keeps the nesting when both sections are selected', () => {
    const after = drag(board, ['outer', 'inner'], { x: 2000, y: 0 });
    expect(parents(after)).toMatchObject({
      outer: null,
      inner: 'outer',
      child: 'inner',
      loose: 'outer',
    });
    expect(box(after, 'child').x).toBe(2150);
  });

  it('adopts enclosed items when a section is created', () => {
    const operations = membershipOperations(board.elements, {
      id: 'outer',
      sectionId: null,
      x: 0,
      y: 0,
      width: 800,
      height: 500,
    });
    expect(parents(applyOperations(board, operations).board)).toMatchObject({
      inner: 'outer',
      child: 'inner',
      loose: 'outer',
      partial: null,
    });
  });

  describe('a section that outgrew the one it was created in', () => {
    const { board: inverted } = applyOperations(board, [
      { op: 'update', id: 'outer', patch: { sectionId: 'inner' } },
    ]);
    const expected = { outer: null, inner: 'outer', child: 'inner', loose: 'outer', partial: null };

    it('becomes the parent when it moves', () => {
      const after = drag(inverted, ['outer'], { x: 2000, y: 0 });
      expect(parents(after)).toMatchObject(expected);
      expect(box(after, 'child').x).toBe(2150);
      expect(box(after, 'inner').zIndex).toBeGreaterThan(box(after, 'outer').zIndex);
    });

    it('becomes the parent when it is resized', () => {
      expect(parents(resized(inverted, 'outer', 's', { x: 0, y: 10 }))).toMatchObject(expected);
    });
  });

  it('takes in a smaller section it is dropped over', () => {
    const { board: apart } = applyOperations(board, [
      { op: 'update', id: 'outer', patch: { x: 3000 } },
    ]);
    // The center of the outer section lands inside the inner one.
    const after = drag(apart, ['outer'], { x: -3200, y: -50 });
    expect(box(after, 'outer')).toMatchObject({ x: -200, y: -50, sectionId: null });
    expect(parents(after)).toMatchObject({
      inner: 'outer',
      child: 'inner',
      loose: 'outer',
      partial: null,
    });
    expect(box(after, 'inner').zIndex).toBeGreaterThan(box(after, 'outer').zIndex);
  });

  it('duplicates enclosed items that were never assigned to the section', () => {
    const { operations, ids } = duplicate(board.elements, [board.elements.outer!]);
    const after = applyOperations(board, operations).board;
    const copies = Object.values(after.elements).filter((e) => !board.elements[e.id]);
    expect(copies.map((e) => e.type).sort()).toEqual(['section', 'section', 'sticky', 'sticky']);
    const inner = copies.find((e) => e.type === 'section' && e.id !== ids[0])!;
    expect(inner.sectionId).toBe(ids[0]);
    const compareNullable = (a: string | null | undefined, b: string | null | undefined) =>
      (a ?? '').localeCompare(b ?? '');
    expect(
      copies
        .filter((e) => e.type === 'sticky')
        .map((e) => e.sectionId)
        .sort(compareNullable),
    ).toEqual([ids[0], inner.id].sort(compareNullable));
  });

  it('adopts items on growing and releases them on shrinking', () => {
    const grown = resized(board, 'outer', 'e', { x: 100, y: 0 });
    expect(parents(grown)).toMatchObject({
      inner: 'outer',
      child: 'inner',
      loose: 'outer',
      partial: 'outer',
    });

    const shrunk = resized(grown, 'outer', 'e', { x: -550, y: 0 });
    expect(parents(shrunk)).toMatchObject({
      inner: 'outer',
      child: 'inner',
      loose: null,
      partial: null,
    });
  });

  it('resolves deepest section membership for free-point connectors and translates them with their section', () => {
    const withAxes = applyOperations(board, [
      { op: 'update', id: 'inner', patch: { sectionId: 'outer' } },
      {
        op: 'upsert',
        element: {
          id: 'axis-inner',
          type: 'connector',
          start: { kind: 'point', x: 120, y: 200 },
          end: { kind: 'point', x: 280, y: 200 },
          routing: 'straight',
          sectionId: null,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'axis-outer',
          type: 'connector',
          start: { kind: 'point', x: 40, y: 400 },
          end: { kind: 'point', x: 600, y: 400 },
          routing: 'straight',
          sectionId: null,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'hybrid-axis',
          type: 'connector',
          start: { kind: 'box', id: 'outside' },
          end: { kind: 'point', x: 180, y: 180 },
          routing: 'curved',
          sectionId: null,
        },
      },
    ]).board;

    expect(
      resolveConnectorSectionId(
        withAxes.elements,
        { kind: 'point', x: 120, y: 200 },
        { kind: 'point', x: 280, y: 200 },
      ),
    ).toBe('inner');
    expect(
      resolveConnectorSectionId(
        withAxes.elements,
        { kind: 'point', x: 120, y: 200 },
        { kind: 'point', x: 600, y: 400 },
      ),
    ).toBe('outer');
    expect(
      resolveConnectorSectionId(
        withAxes.elements,
        { kind: 'box', id: 'outside' },
        { kind: 'point', x: 180, y: 180 },
      ),
    ).toBe('inner');
    expect(
      resolveConnectorSectionId(
        withAxes.elements,
        { kind: 'box', id: 'child' },
        { kind: 'box', id: 'loose' },
      ),
    ).toBeNull();

    // Moving outer adopts axis-outer (and inner's axis-inner when outer owns inner) and translates free points
    const moved = drag(withAxes, ['outer'], { x: 100, y: 50 });
    expect(moved.elements['axis-outer']).toMatchObject({
      sectionId: 'outer',
      start: { kind: 'point', x: 140, y: 450 },
      end: { kind: 'point', x: 700, y: 450 },
    });
    expect(moved.elements['hybrid-axis']).toMatchObject({
      sectionId: 'outer',
      start: { kind: 'box', id: 'outside' },
      end: { kind: 'point', x: 280, y: 230 },
    });

    // Shrinking outer releases axis-outer when one of its free points falls outside
    const shrunk = resized(moved, 'outer', 'e', { x: -300, y: 0 });
    expect((shrunk.elements['axis-outer'] as ConnectorElement).sectionId).toBeNull();
  });
});
