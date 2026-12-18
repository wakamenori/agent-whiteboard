import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  ApplyOperationsInputSchema,
  BoardDocumentSchema,
  BoardOperationError,
  findTextOverflows,
  getBoardLabels,
  isCard,
  type BoardDocument,
  type BoardOperation,
  type ColorToken,
  type ElementPatch,
} from '../../src/shared';
import { boardWith, connector, element, section, sticky, T0, T1 } from './helpers';

const define = (id: string, color: ColorToken = 'blue', name = id): BoardOperation => ({
  op: 'defineLabel',
  label: { id, name, color },
});
const shape = (id: string, extra: object = {}): BoardOperation => ({
  op: 'upsert',
  element: { type: 'shape', id, text: id, ...extra },
});
const update = (id: string, patch: ElementPatch): BoardOperation => ({ op: 'update', id, patch });

/** Checks that the result can be stored and read back unchanged. */
function apply(board: BoardDocument, ...operations: BoardOperation[]): BoardDocument {
  const result = applyOperations(board, operations, T1).board;
  const stored: unknown = JSON.parse(JSON.stringify(result));
  expect(BoardDocumentSchema.parse(stored)).toEqual(result);
  return result;
}

function failure(board: BoardDocument, ...operations: BoardOperation[]): BoardOperationError {
  try {
    applyOperations(board, operations);
  } catch (error) {
    if (error instanceof BoardOperationError) return error;
    throw error;
  }
  throw new Error('expected the operations to be rejected');
}

const labels = [define('bug', 'pink'), define('urgent', 'orange'), define('later', 'gray')];

describe('boards without labels', () => {
  const legacy = {
    version: 2,
    id: 'board_legacy',
    title: 'Legacy',
    createdAt: T0,
    updatedAt: T0,
    elements: {
      a: {
        id: 'a',
        type: 'sticky',
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        color: 'yellow',
        sectionId: null,
        zIndex: 1,
        text: 'A',
      },
    },
  };

  it('parse unchanged and report no definitions', () => {
    const board = BoardDocumentSchema.parse(legacy);
    expect(board).toStrictEqual(legacy);
    expect(getBoardLabels(board)).toEqual([]);
  });

  it('gain no label keys from normal operations', () => {
    const board = apply(
      BoardDocumentSchema.parse(legacy),
      update('a', { text: 'B' }),
      shape('b'),
      section('s'),
      connector('c', 'a', 'b'),
      { op: 'layout', mode: 'flow' },
      { op: 'delete', id: 'b' },
    );
    expect(board).not.toHaveProperty('labels');
    for (const item of Object.values(board.elements)) expect(item).not.toHaveProperty('labelIds');
  });
});

describe('defineLabel', () => {
  it('appends definitions with an explicit or a generated id', () => {
    const board = apply(boardWith(), define('bug', 'pink', 'Bug'), {
      op: 'defineLabel',
      label: { name: 'Urgent', color: 'orange' },
    });
    expect(board.labels).toEqual([
      { id: 'bug', name: 'Bug', color: 'pink' },
      { id: expect.stringMatching(/^lbl_.{8}$/), name: 'Urgent', color: 'orange' },
    ]);
  });

  it('changes name and color in place and keeps the assignments', () => {
    const before = boardWith(
      ...labels,
      sticky('a', { labelIds: ['urgent', 'bug'] }),
      shape('b', { labelIds: ['bug'] }),
    );
    const board = apply(before, define('bug', 'purple', 'Defect'));
    expect(board.labels).toEqual([
      { id: 'bug', name: 'Defect', color: 'purple' },
      ...getBoardLabels(before).slice(1),
    ]);
    expect(board.elements).toEqual(before.elements);
    expect(getBoardLabels(before)[0]).toEqual({ id: 'bug', name: 'bug', color: 'pink' });
  });
});

describe('card labels', () => {
  it('are attached to many cards in the batch that defines them', () => {
    const board = apply(
      boardWith(sticky('a'), shape('b')),
      ...labels,
      update('a', { labelIds: ['urgent', 'bug'] }),
      update('b', { addLabelIds: ['later', 'bug'] }),
      sticky('c', { labelIds: ['later'] }),
      shape('d', { labelIds: ['bug', 'urgent', 'later'] }),
      { op: 'upsert', element: { type: 'shape', id: 'd', labelIds: ['urgent'] } },
    );
    expect(
      Object.values(board.elements)
        .filter(isCard)
        .map(({ id, labelIds }) => [id, labelIds]),
    ).toEqual([
      ['a', ['urgent', 'bug']],
      ['b', ['later', 'bug']],
      ['c', ['later']],
      ['d', ['urgent']],
    ]);
  });

  it.each(['sticky', 'shape'] as const)(
    'reserve vertical space for labels when creating a %s without an explicit height',
    (type) => {
      const text = '認証トークンを検証して後段へ転送する処理';
      const board = apply(
        boardWith(...labels),
        { op: 'upsert', element: { id: 'plain', type, text, width: 180 } },
        {
          op: 'upsert',
          element: {
            id: 'labeled',
            type,
            text,
            width: 180,
            labelIds: ['bug', 'urgent', 'later'],
          },
        },
      );
      const plain = element(board, 'plain', type);
      const labeled = element(board, 'labeled', type);
      expect(labeled.height).toBeGreaterThan(plain.height);
      expect(findTextOverflows(board)).toEqual([]);

      const grown = apply(board, update('labeled', { text: `${text}\n${text}` }));
      expect(element(grown, 'labeled', type).height).toBeGreaterThan(labeled.height);
      expect(findTextOverflows(grown)).toEqual([]);
    },
  );

  it.each(['sticky', 'shape'] as const)('change on a %s without changing anything else', (type) => {
    // The text does not fit this size, so any refit would show up as a changed height.
    const card = {
      id: 'a',
      x: 40,
      y: 80,
      width: 120,
      height: 30,
      text: 'long text '.repeat(30),
      sectionId: 's',
      zIndex: 7,
    };
    const before = boardWith(
      ...labels,
      { op: 'defineProperty', property: { id: 'effort', name: 'Effort', type: 'number' } },
      section('s'),
      {
        op: 'upsert',
        element: { ...card, type, properties: { effort: 0 }, labelIds: ['bug', 'urgent'] },
      },
      sticky('b'),
      connector('c', 'a', 'b'),
    );
    const withLabels = (labelIds: string[]) => ({
      ...before.elements,
      a: { ...before.elements.a, labelIds },
    });

    expect(apply(before, update('a', { removeLabelIds: ['bug'] })).elements).toEqual(
      withLabels(['urgent']),
    );
    expect(apply(before, update('a', { addLabelIds: ['later'] })).elements).toEqual(
      withLabels(['bug', 'urgent', 'later']),
    );
    expect(apply(before, update('a', { labelIds: ['later'] })).elements).toEqual(
      withLabels(['later']),
    );
    expect(
      apply(before, {
        op: 'upsert',
        element: { id: 'a', type, text: card.text, labelIds: ['later'] },
      }).elements,
    ).toEqual(withLabels(['later']));
    expect(element(before, 'a', type).labelIds).toEqual(['bug', 'urgent']);
  });

  it('survive an update of other fields', () => {
    const before = boardWith(...labels, sticky('a', { labelIds: ['bug'] }));
    const board = apply(before, update('a', { text: 'New', x: 5 }));
    expect(element(board, 'a', 'sticky')).toMatchObject({ text: 'New', x: 5, labelIds: ['bug'] });
  });

  it('are added and removed in one patch, where removal wins', () => {
    const before = boardWith(...labels, sticky('a', { labelIds: ['bug'] }));
    const swapped = apply(
      before,
      update('a', { addLabelIds: ['urgent'], removeLabelIds: ['bug'] }),
    );
    expect(element(swapped, 'a', 'sticky').labelIds).toEqual(['urgent']);
    const both = apply(before, update('a', { addLabelIds: ['later'], removeLabelIds: ['later'] }));
    expect(element(both, 'a', 'sticky').labelIds).toEqual(['bug']);
  });

  it('are stored once, in the order of their first mention', () => {
    const board = apply(
      boardWith(
        ...labels,
        sticky('a', { labelIds: ['urgent', 'bug', 'urgent'] }),
        sticky('b', { labelIds: ['bug'] }),
      ),
      update('b', { addLabelIds: ['later', 'bug', 'later'] }),
    );
    expect(element(board, 'a', 'sticky').labelIds).toEqual(['urgent', 'bug']);
    expect(element(board, 'b', 'sticky').labelIds).toEqual(['bug', 'later']);
  });

  it('can be removed when the card does not have them', () => {
    const before = boardWith(...labels, sticky('a', { labelIds: ['bug'] }), sticky('b'));
    const board = apply(
      before,
      update('a', { removeLabelIds: ['later'] }),
      update('b', { removeLabelIds: ['later'] }),
    );
    expect(board.elements).toStrictEqual(before.elements);
  });

  it('leave no labelIds key when none are left', () => {
    const before = boardWith(
      ...labels,
      sticky('a', { labelIds: ['bug', 'urgent'] }),
      shape('b', { labelIds: ['bug'] }),
    );
    const board = apply(
      before,
      update('a', { labelIds: [] }),
      update('b', { removeLabelIds: ['bug'] }),
      sticky('c', { labelIds: [] }),
    );
    for (const item of Object.values(board.elements)) expect(item).not.toHaveProperty('labelIds');
  });

  it('are rejected when the label does not exist', () => {
    const board = boardWith(...labels, sticky('a', { labelIds: ['bug'] }));
    for (const field of ['labelIds', 'addLabelIds', 'removeLabelIds'] as const) {
      expect(failure(board, update('a', { [field]: ['bug', 'missing'] }))).toMatchObject({
        code: 'NOT_FOUND',
        operationIndex: 0,
      });
    }
    expect(failure(board, sticky('new', { labelIds: ['missing'] })).code).toBe('NOT_FOUND');
  });

  it('cannot be replaced and edited in one patch', () => {
    const board = boardWith(...labels, sticky('a', { labelIds: ['bug'] }));
    expect(failure(board, update('a', { labelIds: ['bug'], addLabelIds: ['urgent'] })).code).toBe(
      'INVALID',
    );
    expect(failure(board, update('a', { labelIds: [], removeLabelIds: ['bug'] })).code).toBe(
      'INVALID',
    );
  });

  it('are rejected on text, section and connector elements', () => {
    const inputs = [
      { type: 'text', id: 't', text: 't' },
      { type: 'section', id: 's', title: 's' },
      {
        type: 'connector',
        id: 'c',
        start: { kind: 'box', id: 'a' },
        end: { kind: 'box', id: 'b' },
      },
    ] as const;
    const before = boardWith(...labels, sticky('a'), sticky('b'));
    const board = apply(
      before,
      ...inputs.map((input) => ({ op: 'upsert', element: input }) as const),
    );
    for (const input of inputs) {
      for (const field of ['labelIds', 'addLabelIds', 'removeLabelIds'] as const) {
        const upsert = {
          op: 'upsert',
          element: { ...input, [field]: ['bug'] },
        } as unknown as BoardOperation;
        expect(failure(board, update(input.id, { [field]: ['bug'] })).code).toBe('INVALID');
        expect(failure(board, upsert).code).toBe('INVALID');
        expect(failure(before, upsert).code).toBe('INVALID');
        expect(ApplyOperationsInputSchema.safeParse({ operations: [upsert] }).success).toBe(false);
      }
    }
  });
});

describe('deleteLabel', () => {
  it('removes the definition and detaches only that label', () => {
    const before = boardWith(
      ...labels,
      sticky('a', { labelIds: ['urgent', 'bug', 'later'] }),
      shape('b', { labelIds: ['bug'] }),
      sticky('c', { labelIds: ['later'] }),
    );
    const board = apply(before, { op: 'deleteLabel', id: 'bug' });
    expect(getBoardLabels(board).map(({ id }) => id)).toEqual(['urgent', 'later']);
    const { labelIds: _labelIds, ...bWithoutLabels } = element(before, 'b', 'shape');
    expect(board.elements).toStrictEqual({
      a: { ...before.elements.a, labelIds: ['urgent', 'later'] },
      b: bWithoutLabels,
      c: before.elements.c,
    });
    expect(element(before, 'a', 'sticky').labelIds).toEqual(['urgent', 'bug', 'later']);
  });

  it('rejects an unknown label and any later use of a deleted one', () => {
    const remove: BoardOperation = { op: 'deleteLabel', id: 'bug' };
    expect(failure(boardWith(), remove).code).toBe('NOT_FOUND');
    const board = boardWith(...labels, sticky('a'));
    expect(failure(board, remove, update('a', { addLabelIds: ['bug'] }))).toMatchObject({
      code: 'NOT_FOUND',
      operationIndex: 1,
    });
  });
});

describe('schemas', () => {
  it('reject a stored board with inconsistent labels', () => {
    const board = boardWith(...labels, sticky('a', { labelIds: ['bug'] }));
    const withLabelIds = (labelIds: string[]) => ({
      ...board,
      elements: { a: { ...board.elements.a, labelIds } },
    });
    const invalid = [
      { ...board, labels: [...getBoardLabels(board), { id: 'bug', name: 'Again', color: 'blue' }] },
      { ...board, labels: undefined },
      withLabelIds(['missing']),
      withLabelIds(['bug', 'bug']),
    ];
    expect(invalid.map((candidate) => BoardDocumentSchema.safeParse(candidate).success)).toEqual(
      invalid.map(() => false),
    );
  });

  it('accept the label operations as JSON input and reject malformed ones', () => {
    const accepts = (operation: object) =>
      ApplyOperationsInputSchema.safeParse({ operations: [operation] }).success;
    expect(accepts({ op: 'defineLabel', label: { name: 'Bug', color: 'pink' } })).toBe(true);
    expect(accepts(update('a', { addLabelIds: ['bug'], removeLabelIds: ['urgent'] }))).toBe(true);
    expect(accepts(sticky('a', { labelIds: ['bug'] }))).toBe(true);
    expect(accepts({ op: 'deleteLabel', id: 'bug' })).toBe(true);

    expect(accepts({ op: 'defineLabel', label: { name: '  ', color: 'pink' } })).toBe(false);
    expect(accepts({ op: 'defineLabel', label: { name: 'Bug', color: 'chartreuse' } })).toBe(false);
    expect(
      accepts({ op: 'defineLabel', label: { id: 'bad id', name: 'Bug', color: 'pink' } }),
    ).toBe(false);
    expect(accepts({ op: 'defineLabel', label: { name: 'Bug' } })).toBe(false);
    expect(accepts(sticky('a', { addLabelIds: ['bug'] }))).toBe(false);
  });
});
