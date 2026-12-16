import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyBoardMetaPatch,
  applyOperations,
  BoardDocumentSchema,
  createBoardDocument,
  findPropertyValueProblem,
  findReferenceProblem,
  getBoardProperties,
  getBoardRevision,
  isCard,
} from '../../src/shared';
import { buildValidOperation, GENERATED_ELEMENT_IDS, stepSeedArb } from './propertyGenerators';

describe('BoardDocument & applyOperations property-based invariants', () => {
  it('maintains schema validity, referential integrity, and strictly monotonic revision across random operation sequences', () => {
    fc.assert(
      fc.property(fc.array(stepSeedArb, { minLength: 1, maxLength: 35 }), (seeds) => {
        let board = createBoardDocument(
          { title: 'Property Test', project: 'test' },
          '2026-01-01T00:00:00.000Z',
          'board_prop_test',
        );
        expect(getBoardRevision(board)).toBe(1);

        for (const seed of seeds) {
          const prevRevision = getBoardRevision(board);
          const op = buildValidOperation(board, seed);
          if (!op) continue;
          const { board: next } = applyOperations(board, [op]);
          expect(getBoardRevision(next)).toBe(prevRevision + 1);
          expect(BoardDocumentSchema.parse(next)).toEqual(next);

          const defs = getBoardProperties(next);
          for (const id of Object.keys(next.elements)) {
            expect(GENERATED_ELEMENT_IDS).toContain(id);
            const element = next.elements[id]!;
            expect(findReferenceProblem(next.elements, element)).toBeNull();
            const propProblems = isCard(element)
              ? Object.entries(element.properties ?? {})
                  .map(([propId, val]) => findPropertyValueProblem(defs, propId, val))
                  .filter((problem) => problem !== null)
              : [];
            expect(propProblems).toEqual([]);
          }
          board = next;
        }

        const patched = applyBoardMetaPatch(board, { title: 'Renamed', project: null });
        expect(getBoardRevision(patched)).toBe(getBoardRevision(board) + 1);
        expect(patched.project).toBeUndefined();
        expect(BoardDocumentSchema.parse(patched)).toEqual(patched);
      }),
      { numRuns: 200 },
    );
  });
});
