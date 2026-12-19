import { describe, expect, it } from 'vitest';
import { applyOperations, createBoardDocument, type BoardOperation } from '../../src/shared';
import { duplicate } from '../../src/web/board/canvas/actions';
import { restore } from '../../src/web/board/state/undo';

// Children and inner sections are inserted before the sections that contain them,
// so insertion order alone would recreate elements before their parents.
const { board } = applyOperations(createBoardDocument({ title: 'Order' }), [
  { op: 'upsert', element: { type: 'sticky', id: 'a', text: 'a' } },
  { op: 'upsert', element: { type: 'sticky', id: 'b', text: 'b' } },
  {
    op: 'upsert',
    element: {
      type: 'connector',
      id: 'ab',
      start: { kind: 'box', id: 'a' },
      end: { kind: 'box', id: 'b' },
    },
  },
  {
    op: 'upsert',
    element: {
      type: 'connector',
      id: 'ba',
      start: { kind: 'box', id: 'b' },
      end: { kind: 'box', id: 'a' },
    },
  },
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
    expect(ab).toMatchObject({
      start: { kind: 'box', id: a!.id },
      end: { kind: 'box', id: b!.id },
    });
    expect(ba).toMatchObject({
      start: { kind: 'box', id: b!.id },
      end: { kind: 'box', id: a!.id },
    });
    expect(Object.keys(applyOperations(board, operations).board.elements)).toHaveLength(12);
  });

  it('restores cleared borderColor and free-point connectors cleanly across undo and redo', () => {
    const before = applyOperations(createBoardDocument({ title: 'V2 Undo' }), [
      { op: 'upsert', element: { id: 's1', type: 'shape', text: 'Card', color: 'blue' } },
      {
        op: 'upsert',
        element: {
          id: 'axis',
          type: 'connector',
          start: { kind: 'point', x: 10, y: 20 },
          end: { kind: 'point', x: 200, y: 20 },
          routing: 'straight',
        },
      },
    ]).board;
    const after = applyOperations(before, [
      { op: 'update', id: 's1', patch: { borderColor: 'red-bold', fillStyle: 'soft' } },
      { op: 'update', id: 'axis', patch: { end: { kind: 'point', x: 300, y: 40 } } },
    ]).board;

    const undone = applyOperations(after, restore(after, before, after)).board;
    expect(undone.elements.s1).not.toHaveProperty('borderColor');
    expect(undone.elements.axis).toMatchObject({ end: { kind: 'point', x: 200, y: 20 } });

    const redone = applyOperations(undone, restore(before, after, undone)).board;
    expect(redone.elements.s1).toMatchObject({ borderColor: 'red-bold', fillStyle: 'soft' });
    expect(redone.elements.axis).toMatchObject({ end: { kind: 'point', x: 300, y: 40 } });
  });
});
