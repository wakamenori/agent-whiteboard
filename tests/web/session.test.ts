import { describe, expect, it } from 'vitest';
import { applyOperations, BoardOperationSchema, createBoardDocument } from '../../src/shared';
import { restore } from '../../src/web/session';

describe('property undo and redo', () => {
  const { board } = applyOperations(createBoardDocument({ title: 'Test' }), [
    { op: 'defineProperty', property: { id: 'size', type: 'number', name: 'Size' } },
    { op: 'defineProperty', property: { id: 'tag', type: 'text', name: 'Tag' } },
    { op: 'upsert', element: { id: 'a', type: 'sticky', text: 'A', properties: { size: 0, tag: 'old' } } },
    { op: 'upsert', element: { id: 'b', type: 'shape', properties: { size: -1.5 } } },
  ]);

  it('restores a deleted definition before its values and can redo the deletion', () => {
    const deleted = applyOperations(board, [{ op: 'deleteProperty', id: 'size' }]).board;
    const undo = BoardOperationSchema.array().parse(restore(deleted, board, deleted));
    const restored = applyOperations(deleted, undo).board;
    expect(restored.elements).toEqual(board.elements);
    const redo = BoardOperationSchema.array().parse(restore(board, deleted, restored));
    expect(applyOperations(restored, redo).board).toMatchObject({ elements: deleted.elements, properties: deleted.properties });
  });

  it('restores a rename and a single cleared value without overwriting a live edit', () => {
    const edited = applyOperations(board, [
      { op: 'defineProperty', property: { id: 'size', type: 'number', name: 'Length' } },
      { op: 'update', id: 'a', patch: { properties: { size: null } } },
    ]).board;
    const live = applyOperations(edited, [{ op: 'update', id: 'a', patch: { properties: { tag: 'new' } } }]).board;
    const restored = applyOperations(live, restore(edited, board, live)).board;
    expect(restored.properties).toEqual(board.properties);
    expect(restored.elements.a).toMatchObject({ properties: { size: 0, tag: 'new' } });
  });
});
