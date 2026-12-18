import { describe, expect, it } from 'vitest';
import { applyOperations, createBoardDocument, type BoardOperation } from '../../src/shared';
import { duplicate } from '../../src/web/board/canvas/actions';
import { restore } from '../../src/web/board/state/undo';

// Children and inner sections are inserted before the sections that contain them,
// so insertion order alone would recreate elements before their parents.
const { board } = applyOperations(createBoardDocument({ title: 'Order' }), [
  { op: 'upsert', element: { type: 'sticky', id: 'a', text: 'a' } },
  { op: 'upsert', element: { type: 'sticky', id: 'b', text: 'b' } },
  { op: 'upsert', element: { type: 'connector', id: 'ab', fromId: 'a', toId: 'b' } },
  { op: 'upsert', element: { type: 'connector', id: 'ba', fromId: 'b', toId: 'a' } },
  { op: 'upsert', element: { type: 'section', id: 'inner', title: 'inner' } },
  { op: 'upsert', element: { type: 'section', id: 'outer', title: 'outer' } },
  { op: 'update', id: 'inner', patch: { sectionId: 'outer' } },
  { op: 'update', id: 'a', patch: { sectionId: 'inner' } },
]);

function upserted(operations: BoardOperation[]) {
  return operations.map((op) => {
    if (op.op !== 'upsert') throw new Error(`unexpected operation "${op.op}"`);
    return op.element;
  });
}

describe('creation order', () => {
  it('restores sections before their contents and connectors last', () => {
    const empty = { ...board, elements: {} };
    const operations = restore(empty, board, empty);
    expect(upserted(operations).map((e) => e.id)).toEqual(['b', 'outer', 'inner', 'a', 'ab', 'ba']);
    expect(applyOperations(empty, operations).board.elements).toEqual(board.elements);
  });

  it('duplicates sections before their contents and connectors last', () => {
    const { operations, ids } = duplicate(board.elements, [
      board.elements.outer!,
      board.elements.b!,
    ]);
    const copies = upserted(operations);
    expect(copies.map((e) => e.type)).toEqual([
      'sticky',
      'section',
      'section',
      'sticky',
      'connector',
      'connector',
    ]);

    const [b, outer, inner, a, ab, ba] = copies;
    expect(ids).toEqual([outer!.id, b!.id]);
    expect(inner).toMatchObject({ title: 'inner', sectionId: outer!.id });
    expect(a).toMatchObject({ text: 'a', sectionId: inner!.id });
    expect(ab).toMatchObject({ fromId: a!.id, toId: b!.id });
    expect(ba).toMatchObject({ fromId: b!.id, toId: a!.id });
    expect(Object.keys(applyOperations(board, operations).board.elements)).toHaveLength(12);
  });
});
