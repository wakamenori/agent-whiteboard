import { it, expect } from 'vitest';
import {
  BoardDocumentSchema,
  BoardOperationSchema,
  applyOperations,
  type ElementPatch,
} from '../../src/shared';
import { boardWith, connector, sticky } from './helpers';
const board = boardWith(sticky('a'), sticky('b'), connector('l', 'a', 'b'));
it('rejects contradictory endpoint data in storage and on update', () => {
  const patches: ElementPatch[] = [
    { toId: null },
    { toId: null, toAnchor: { side: 's', offset: 0.5 } },
    { toAnchor: { x: 30, y: 40 } },
  ];
  for (const patch of patches) {
    expect(() => applyOperations(board, [{ op: 'update', id: 'l', patch }])).toThrow(/toId/);
    const elements = { ...board.elements, l: { ...board.elements.l, ...patch } };
    expect(BoardDocumentSchema.safeParse({ ...board, elements }).success).toBe(false);
  }
});
it('bounds port offsets and rejects transient presentation data', () => {
  for (const patch of [
    { toAnchor: { side: 'n', offset: 1.1 } },
    { fromAnchor: { x: 10, y: 0, hover: true } },
    { strokeWidth: 0 },
    { waypoint: { x: 1 } },
  ]) {
    expect(BoardOperationSchema.safeParse({ op: 'update', id: 'l', patch }).success).toBe(false);
  }
});
it('only deletes a detached line when its remaining attached card is removed', () => {
  const free = applyOperations(board, [
    { op: 'update', id: 'l', patch: { toId: null, toAnchor: { x: 4, y: 1 } } },
  ]).board;
  expect(applyOperations(free, [{ op: 'delete', id: 'b' }]).board.elements.l).toBeDefined();
  expect(applyOperations(free, [{ op: 'delete', id: 'a' }]).board.elements.l).toBeUndefined();
});
