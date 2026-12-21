import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  createBoardDocument,
  isBox,
  type BoardDocument,
  type BoardOperation,
  type BoxElement,
} from '../../src/shared';
import {
  detectTidyGrid,
  dragTidyGrid,
  neighborCell,
  swapCells,
  tidyChange,
  tidyGuides,
  tidyTargetsChanged,
  withGap,
  type TidyGrid,
} from '../../src/web/board/canvas/tidy';
import { restore } from '../../src/web/board/state/undo';

const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
const NONE = new Set<string>();

function board(...operations: BoardOperation[]): BoardDocument {
  return applyOperations(createBoardDocument({ title: 'Tidy' }), operations).board;
}

const sticky = (id: string, extra: object = {}): BoardOperation => ({
  op: 'upsert',
  element: { type: 'sticky', id, text: id, x: 0, y: 0, width: 100, height: 80, ...extra },
});

function apply(doc: BoardDocument, operations: BoardOperation[]): BoardDocument {
  return applyOperations(doc, operations).board;
}

function boxOf(doc: BoardDocument, id: string): BoxElement {
  const found = doc.elements[id];
  if (!found || !isBox(found)) throw new Error(`"${id}" is not a box`);
  return found;
}

const positions = (doc: BoardDocument, list = ids) =>
  list.map((id) => [boxOf(doc, id).x, boxOf(doc, id).y]);

function grid(doc: BoardDocument, list = ids): TidyGrid {
  const found = detectTidyGrid(doc, list);
  if (!found) throw new Error('expected a grid');
  return found;
}

function commit(doc: BoardDocument, next: TidyGrid, locked = NONE): BoardDocument {
  const change = tidyChange(doc, next, locked);
  if (change.kind !== 'apply') throw new Error(`blocked by ${change.id}`);
  return apply(doc, change.operations);
}

const tidied = apply(
  board(...ids.map((id, index) => sticky(id, { x: 300 + index * 37, y: 200 - index * 11 })), {
    op: 'upsert',
    element: {
      type: 'connector',
      id: 'ae',
      start: { kind: 'box', id: 'a' },
      end: { kind: 'box', id: 'e' },
    },
  }),
  [{ op: 'layout', mode: 'grid', elementIds: ids }],
);

describe('detectTidyGrid', () => {
  it('recognises the grid that the layout operation makes', () => {
    expect(grid(tidied)).toEqual({ order: ids, columns: 3, columnGap: 24, rowGap: 24 });
  });

  it('reads the order from positions, not from the selection order', () => {
    expect(grid(tidied, ['f', 'a', 'd', 'c', 'b', 'e']).order).toEqual(ids);
  });

  it('recognises mixed sizes, a single row and a single column', () => {
    const mixed = apply(
      board(
        ...ids.map((id, index) => sticky(id, { width: 80 + index * 20, height: 60 + index * 9 })),
      ),
      [{ op: 'layout', mode: 'grid', elementIds: ids, gap: 40 }],
    );
    expect(grid(mixed)).toMatchObject({ columns: 3, columnGap: 40, rowGap: 40 });
    const row = board(sticky('a'), sticky('b', { x: 130 }), sticky('c', { x: 260, height: 40 }));
    expect(grid(row, ['a', 'b', 'c'])).toMatchObject({ columns: 3, columnGap: 30 });
    expect(grid(row, ['a', 'b', 'c']).rowGap).toBeUndefined();
    const column = board(sticky('a'), sticky('b', { y: 100 }));
    expect(grid(column, ['a', 'b'])).toMatchObject({ columns: 1, rowGap: 20 });
    expect(grid(column, ['a', 'b']).columnGap).toBeUndefined();
  });

  it('ignores loose arrangements, single boxes, and boxes from different parents', () => {
    const loose = apply(tidied, [
      { op: 'update', id: 'e', patch: { x: boxOf(tidied, 'e').x + 3 } },
    ]);
    expect(detectTidyGrid(loose, ids)).toBeUndefined();
    const overlapping = board(sticky('a'), sticky('b', { x: 50 }));
    expect(detectTidyGrid(overlapping, ['a', 'b'])).toBeUndefined();
    expect(detectTidyGrid(tidied, ['a', 'ae'])).toBeUndefined();
    const nested = board(
      { op: 'upsert', element: { type: 'section', id: 's', title: 's', x: 0, y: 200 } },
      sticky('a'),
      sticky('b', { x: 130, y: 260, sectionId: 's' }),
    );
    expect(detectTidyGrid(nested, ['a', 'b'])).toBeUndefined();
  });
});

describe('tidyChange', () => {
  it('widens only the column gap and keeps ids, attributes and connectors', () => {
    const wider = commit(tidied, withGap(grid(tidied), 'column', 60));
    expect(positions(wider)).toEqual(
      positions(tidied).map(([x, y], index) => [(x ?? 0) + (index % 3) * 36, y]),
    );
    const b = boxOf(tidied, 'b');
    expect(boxOf(wider, 'b')).toEqual({ ...b, x: b.x + 36 });
    expect(wider.elements.ae).toEqual(tidied.elements.ae);
    expect(grid(wider)).toMatchObject({ columnGap: 60, rowGap: 24 });
  });

  it('uses the ordered grid operation for equal row and column gaps', () => {
    const next = swapCells(grid(tidied), 0, 4);
    expect(tidyChange(tidied, next, NONE)).toMatchObject({
      operations: [{ op: 'layout', mode: 'grid', gap: 24, elementIds: next.order }],
    });
  });

  it('swaps two diagonal cards and leaves the other cards where they were', () => {
    const swapped = commit(tidied, swapCells(grid(tidied), 0, 4));
    expect(positions(swapped, ['a', 'e'])).toEqual(positions(tidied, ['e', 'a']));
    expect(positions(swapped, ['b', 'c', 'd', 'f'])).toEqual(
      positions(tidied, ['b', 'c', 'd', 'f']),
    );
    expect(grid(swapped).order).toEqual(['e', 'b', 'c', 'd', 'a', 'f']);
  });

  it('returns to the tidied layout after undoing a gap change and a swap', () => {
    const wider = commit(tidied, withGap(grid(tidied), 'column', 60));
    const swapped = commit(wider, swapCells(grid(wider), 0, 4));
    const undoSwap = apply(swapped, restore(swapped, wider, swapped));
    const undoGap = apply(undoSwap, restore(wider, tidied, undoSwap));
    expect(undoGap.elements).toEqual(tidied.elements);
  });

  it('keeps free ends and the bend aligned when swapping a frame with another cell', () => {
    const nested = apply(
      board(
        { op: 'upsert', element: { type: 'section', id: 'frame', title: 'Frame', x: 0, y: 0 } },
        sticky('a'),
        {
          op: 'upsert',
          element: {
            id: 'line',
            type: 'connector',
            sectionId: 'frame',
            start: { kind: 'point', x: 20, y: 10 },
            end: { kind: 'point', x: 100, y: 80 },
            waypoint: { x: 48, y: 60 },
          },
        },
      ),
      [{ op: 'layout', mode: 'grid', elementIds: ['frame', 'a'], gap: 24 }],
    );
    const before = grid(nested, ['frame', 'a']);
    const change = tidyChange(nested, swapCells(before, 0, 1), NONE);
    if (change.kind !== 'apply') throw new Error('blocked');
    const after = apply(nested, change.operations);
    expect(boxOf(after, 'frame').x).not.toBe(boxOf(nested, 'frame').x);
    expect(after.elements.line).toEqual(change.preview.line);
    const x = boxOf(after, 'frame').x;
    expect(after.elements.line).toMatchObject({
      start: { x: x + 20 },
      end: { x: x + 100 },
      waypoint: { x: x + 48 },
    });
    expect(apply(after, restore(after, nested, after)).elements.line).toEqual(nested.elements.line);
  });

  it('moves children with their section and grows the section around the grid', () => {
    const nested = apply(
      board(
        { op: 'upsert', element: { type: 'section', id: 's', title: 's', x: 0, y: 0 } },
        { op: 'upsert', element: { type: 'section', id: 'inner', title: 'i', sectionId: 's' } },
        sticky('child', { sectionId: 'inner' }),
        sticky('a', { sectionId: 's' }),
      ),
      [{ op: 'layout', mode: 'grid', elementIds: ['inner', 'a'], gap: 24 }],
    );
    const before = grid(nested, ['inner', 'a', 'child']);
    expect(before.order).toEqual(['inner', 'a']);
    const change = tidyChange(nested, swapCells(before, 0, 1), NONE);
    if (change.kind !== 'apply') throw new Error('blocked');
    expect(change.operations.every((op) => op.op === 'update')).toBe(true);
    const patched = change.operations.flatMap((op) => (op.op === 'update' ? [op] : []));
    expect(patched.map(({ id }) => id)).toEqual(expect.arrayContaining(['inner', 'child', 'a']));
    for (const { patch } of patched) {
      expect(['x', 'y', 'width', 'height']).toEqual(expect.arrayContaining(Object.keys(patch)));
    }
    const after = apply(nested, change.operations);
    const child = boxOf(after, 'child');
    const inner = boxOf(after, 'inner');
    expect(child.x - inner.x).toBe(boxOf(nested, 'child').x - boxOf(nested, 'inner').x);
    const s = boxOf(after, 's');
    for (const id of ['inner', 'a']) {
      const box = boxOf(after, id);
      expect(box.x + box.width).toBeLessThanOrEqual(s.x + s.width);
      expect(box.y + box.height).toBeLessThanOrEqual(s.y + s.height);
    }
  });

  it('refuses a change that would move or resize a locked element', () => {
    const nested = apply(
      board(
        { op: 'upsert', element: { type: 'section', id: 's', title: 's' } },
        ...['a', 'b'].map((id) => sticky(id, { sectionId: 's' })),
      ),
      [{ op: 'layout', mode: 'grid', elementIds: ['a', 'b'] }],
    );
    const wider = withGap(grid(nested, ['a', 'b']), 'column', 200);
    expect(tidyChange(nested, wider, new Set(['s']))).toEqual({ kind: 'locked', id: 's' });
    expect(tidyChange(nested, wider, new Set(['elsewhere'])).kind).toBe('apply');
  });

  it('has nothing to do when the grid is unchanged', () => {
    expect(tidyChange(tidied, grid(tidied), NONE)).toEqual({
      kind: 'apply',
      preview: {},
      operations: [],
    });
  });
});

describe('tidyTargetsChanged', () => {
  const base = grid(tidied);

  it('flags a grid card that moved, resized, changed parent or disappeared', () => {
    for (const operations of [
      [{ op: 'update', id: 'b', patch: { x: 999 } }],
      [{ op: 'update', id: 'b', patch: { height: 300 } }],
      [{ op: 'delete', id: 'b' }],
      [
        { op: 'upsert', element: { type: 'section', id: 's', title: 's', x: -900, y: -900 } },
        { op: 'update', id: 'b', patch: { sectionId: 's' } },
      ],
    ] satisfies BoardOperation[][]) {
      expect(tidyTargetsChanged(tidied.elements, apply(tidied, operations).elements, base)).toBe(
        true,
      );
    }
  });

  it('ignores attribute edits and cards added elsewhere', () => {
    const edited = apply(tidied, [
      { op: 'update', id: 'b', patch: { color: 'blue' } },
      sticky('new', { x: 2000 }),
    ]);
    expect(tidyTargetsChanged(tidied.elements, edited.elements, base)).toBe(false);
  });
});

describe('handles', () => {
  const base = grid(tidied);
  const guides = tidyGuides(tidied.elements, base);

  it('places the gap handles between columns and rows', () => {
    const a = boxOf(tidied, 'a');
    expect(guides?.columnGaps.map(({ x, width }) => [x - a.x, width])).toEqual([
      [100, 24],
      [224, 24],
    ]);
    expect(guides?.rowGaps.map(({ y, height, width }) => [y - a.y, height, width])).toEqual([
      [80, 24, 348],
    ]);
  });

  it('maps a gap drag one to one and a cell drag to the nearest cell', () => {
    const cells = guides?.cells ?? [];
    const start = { x: 0, y: 0 };
    expect(
      dragTidyGrid(base, { kind: 'gap', axis: 'row' }, start, { x: 50, y: 16 }, cells),
    ).toEqual({ ...base, rowGap: 40 });
    expect(
      dragTidyGrid(base, { kind: 'gap', axis: 'column' }, start, { x: -90, y: 0 }, cells),
    ).toEqual({ ...base, columnGap: 0 });
    const e = boxOf(tidied, 'e');
    const toE = { x: e.x + 10, y: e.y + 10 };
    expect(dragTidyGrid(base, { kind: 'cell', index: 0 }, start, toE, cells).order).toEqual([
      'e',
      'b',
      'c',
      'd',
      'a',
      'f',
    ]);
    const a = boxOf(tidied, 'a');
    expect(dragTidyGrid(base, { kind: 'cell', index: 0 }, start, a, cells)).toBe(base);
  });

  it('moves a cell with the arrow keys and stops at the edges', () => {
    expect(neighborCell(base, 0, 'ArrowRight')).toBe(1);
    expect(neighborCell(base, 1, 'ArrowDown')).toBe(4);
    expect(neighborCell(base, 4, 'ArrowUp')).toBe(1);
    expect(neighborCell(base, 0, 'ArrowLeft')).toBeUndefined();
    expect(neighborCell(base, 5, 'ArrowDown')).toBeUndefined();
    expect(neighborCell(base, 2, 'Enter')).toBeUndefined();
  });
});
