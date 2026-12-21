import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  ApplyOperationsInputSchema,
  BoardDocumentSchema,
  BoardOperationError,
  getBoardProperties,
  isCard,
  type BoardDocument,
  type BoardOperation,
  type PropertyType,
} from '../../src/shared';
import { boardWith, connector, element, section, sticky, T0, T1 } from './helpers';

const define = (id: string, type: PropertyType, name = id): BoardOperation => ({
  op: 'defineProperty',
  property: { id, name, type },
});
const shape = (id: string, extra: object = {}): BoardOperation => ({
  op: 'upsert',
  element: { type: 'shape', id, text: id, ...extra },
});
const setProperties = (
  id: string,
  properties: Record<string, string | number | null>,
): BoardOperation => ({
  op: 'update',
  id,
  patch: { properties },
});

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

const columns = [define('effort', 'number'), define('score', 'number'), define('reason', 'text')];

describe('boards without properties', () => {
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
    expect(getBoardProperties(board)).toEqual([]);
  });

  it('gain no properties key from normal operations', () => {
    const board = apply(
      BoardDocumentSchema.parse(legacy),
      { op: 'update', id: 'a', patch: { text: 'B' } },
      shape('b'),
      section('s'),
      connector('c', 'a', 'b'),
      { op: 'layout', mode: 'flow' },
      { op: 'delete', id: 'b' },
    );
    expect(board).not.toHaveProperty('properties');
    for (const item of Object.values(board.elements)) expect(item).not.toHaveProperty('properties');
  });
});

describe('defineProperty', () => {
  it('appends definitions with an explicit or a generated id', () => {
    const board = apply(boardWith(), define('effort', 'number', 'Effort'), {
      op: 'defineProperty',
      property: { name: 'Reason', type: 'text' },
    });
    expect(board.properties).toEqual([
      { id: 'effort', name: 'Effort', type: 'number' },
      { id: expect.stringMatching(/^prop_.{8}$/), name: 'Reason', type: 'text' },
    ]);
  });

  it('renames in place and keeps the values', () => {
    const before = boardWith(...columns, sticky('a', { properties: { effort: 3 } }));
    const board = apply(before, define('effort', 'number', 'Effort (days)'));
    expect(board.properties).toEqual([
      { id: 'effort', name: 'Effort (days)', type: 'number' },
      ...getBoardProperties(before).slice(1),
    ]);
    expect(board.elements).toEqual(before.elements);
    expect(getBoardProperties(before)[0]!.name).toBe('effort');
  });

  it('rejects a change of type', () => {
    expect(failure(boardWith(...columns), define('effort', 'text'))).toMatchObject({
      code: 'INVALID',
      operationIndex: 0,
    });
  });
});

describe('card values', () => {
  it('are set on many cards in the batch that defines the property', () => {
    const board = apply(
      boardWith(sticky('a'), shape('b')),
      ...columns,
      setProperties('a', { effort: 1 }),
      { op: 'upsert', element: { type: 'shape', id: 'b', properties: { reason: 'existing' } } },
      sticky('c', { properties: { effort: 2, reason: 'new' } }),
      shape('d', { properties: { score: 3 } }),
    );
    const values = Object.values(board.elements)
      .filter(isCard)
      .map(({ id, properties }) => [id, properties]);
    expect(values).toEqual([
      ['a', { effort: 1 }],
      ['b', { reason: 'existing' }],
      ['c', { effort: 2, reason: 'new' }],
      ['d', { score: 3 }],
    ]);
  });

  it.each(['sticky', 'shape'] as const)(
    'merge into a %s without changing anything else',
    (type) => {
      // The text does not fit this size, so any refit would show up as a changed height.
      const card = {
        id: 'a',
        x: 40,
        y: 80,
        width: 120,
        height: 30,
        text: 'long text '.repeat(30),
        sectionId: 's',
      };
      const before = boardWith(...columns, section('s'), {
        op: 'upsert',
        element: { ...card, type, properties: { effort: 1, reason: 'why' } },
      });
      const expected = {
        ...before.elements,
        a: { ...before.elements.a, properties: { effort: 2, reason: 'why' } },
      };
      const viaUpdate = apply(before, setProperties('a', { effort: 2 }));
      const viaUpsert = apply(before, {
        op: 'upsert',
        element: { id: 'a', type, text: card.text, properties: { effort: 2 } },
      });
      expect(viaUpdate.elements).toEqual(expected);
      expect(viaUpsert.elements).toEqual(expected);
      expect(element(before, 'a', type).properties).toEqual({ effort: 1, reason: 'why' });
    },
  );

  it('survive an update of other fields', () => {
    const before = boardWith(...columns, sticky('a', { properties: { effort: 0 } }));
    const board = apply(before, { op: 'update', id: 'a', patch: { text: 'New', x: 5 } });
    expect(element(board, 'a', 'sticky')).toMatchObject({
      text: 'New',
      x: 5,
      properties: { effort: 0 },
    });
  });

  it.each([0, 0.75, -2.5])('store the number %s exactly', (value) => {
    const created = apply(boardWith(...columns), sticky('a', { properties: { effort: value } }));
    const updated = apply(
      boardWith(...columns, sticky('a')),
      setProperties('a', { effort: value }),
    );
    for (const board of [created, updated]) {
      expect(element(board, 'a', 'sticky').properties).toStrictEqual({ effort: value });
    }
  });

  it('keep an empty string as a value', () => {
    const board = apply(boardWith(...columns, sticky('a')), setProperties('a', { reason: '' }));
    expect(element(board, 'a', 'sticky').properties).toStrictEqual({ reason: '' });
  });

  it('are cleared by null, also when the value is 0', () => {
    const before = boardWith(...columns, sticky('a', { properties: { effort: 0, score: 0 } }));
    const partly = apply(before, setProperties('a', { effort: null }));
    expect(element(partly, 'a', 'sticky').properties).toStrictEqual({ score: 0 });

    const empty = apply(partly, setProperties('a', { score: null }));
    expect(element(empty, 'a', 'sticky')).not.toHaveProperty('properties');
  });

  it('are omitted from a new card when nothing is set', () => {
    const board = apply(
      boardWith(...columns),
      sticky('a', { properties: { effort: null } }),
      shape('b', { properties: {} }),
    );
    expect(element(board, 'a', 'sticky')).not.toHaveProperty('properties');
    expect(element(board, 'b', 'shape')).not.toHaveProperty('properties');
  });

  it.each([
    ['a value', 1],
    ['null', null],
  ])('reject %s for an unknown property', (_, value) => {
    const board = boardWith(...columns, sticky('a'));
    for (const id of ['missing', 'constructor']) {
      expect(failure(board, setProperties('a', { [id]: value })).code).toBe('NOT_FOUND');
      expect(failure(board, sticky('new', { properties: { [id]: value } })).code).toBe('NOT_FOUND');
    }
  });

  it.each([
    ['a string for a number', { effort: '1' }],
    ['NaN', { effort: Number.NaN }],
    ['Infinity', { effort: Number.POSITIVE_INFINITY }],
    ['a number for a text', { reason: 0 }],
  ])('reject %s', (_, properties) => {
    const board = boardWith(...columns, sticky('a'));
    expect(
      failure(board, setProperties('a', properties as Record<string, string | number>)).code,
    ).toBe('INVALID');
    expect(failure(board, sticky('new', { properties })).code).toBe('INVALID');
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
    const before = boardWith(...columns, sticky('a'), sticky('b'));
    const board = boardWith(
      ...columns,
      sticky('a'),
      sticky('b'),
      ...inputs.map((input) => ({ op: 'upsert', element: input }) as const),
    );
    for (const input of inputs) {
      const upsert = {
        op: 'upsert',
        element: { ...input, properties: { effort: 1 } },
      } as unknown as BoardOperation;
      expect(failure(board, setProperties(input.id, { effort: 1 })).code).toBe('INVALID');
      expect(failure(board, upsert).code).toBe('INVALID');
      expect(failure(before, upsert).code).toBe('INVALID');
      expect(ApplyOperationsInputSchema.safeParse({ operations: [upsert] }).success).toBe(false);
    }
  });
});

describe('deleteProperty', () => {
  it('removes the definition and only its values', () => {
    const before = boardWith(
      ...columns,
      sticky('a', { properties: { effort: 0, reason: 'keep' } }),
      shape('b', { properties: { effort: 2 } }),
      sticky('c', { properties: { score: 1 } }),
    );
    const board = apply(before, { op: 'deleteProperty', id: 'effort' });
    expect(getBoardProperties(board).map(({ id }) => id)).toEqual(['score', 'reason']);
    const { properties: _properties, ...bWithoutValues } = element(before, 'b', 'shape');
    expect(board.elements).toStrictEqual({
      a: { ...before.elements.a, properties: { reason: 'keep' } },
      b: bWithoutValues,
      c: before.elements.c,
    });
    expect(element(before, 'a', 'sticky').properties).toEqual({ effort: 0, reason: 'keep' });
  });

  it('rejects an unknown property and any later use of a deleted one', () => {
    expect(failure(boardWith(), { op: 'deleteProperty', id: 'effort' }).code).toBe('NOT_FOUND');
    const board = boardWith(...columns, sticky('a'));
    const remove: BoardOperation = { op: 'deleteProperty', id: 'effort' };
    expect(failure(board, remove, setProperties('a', { effort: 1 }))).toMatchObject({
      code: 'NOT_FOUND',
      operationIndex: 1,
    });
  });
});

describe('schemas', () => {
  it('reject a stored board with inconsistent properties', () => {
    const board = boardWith(...columns, sticky('a', { properties: { effort: 1 } }));
    const a = element(board, 'a', 'sticky');
    const withValues = (properties: object) => ({
      ...board,
      elements: { a: { ...a, properties } },
    });
    const invalid = [
      {
        ...board,
        properties: [...getBoardProperties(board), { id: 'effort', name: 'Again', type: 'number' }],
      },
      { ...board, properties: undefined },
      withValues({ missing: 1 }),
      withValues({ effort: '1' }),
      withValues({ reason: 1 }),
      withValues({ effort: null }),
    ];
    expect(invalid.map((candidate) => BoardDocumentSchema.safeParse(candidate).success)).toEqual(
      invalid.map(() => false),
    );
  });

  it('accept the property operations as JSON input and reject malformed ones', () => {
    const accepts = (operation: object) =>
      ApplyOperationsInputSchema.safeParse({ operations: [operation] }).success;
    expect(accepts({ op: 'defineProperty', property: { name: 'Effort', type: 'number' } })).toBe(
      true,
    );
    expect(accepts(setProperties('a', { effort: 0, reason: null }))).toBe(true);
    expect(accepts({ op: 'deleteProperty', id: 'effort' })).toBe(true);

    expect(accepts({ op: 'defineProperty', property: { name: '  ', type: 'number' } })).toBe(false);
    expect(accepts({ op: 'defineProperty', property: { name: 'Effort', type: 'date' } })).toBe(
      false,
    );
    expect(
      accepts({
        op: 'defineProperty',
        property: { id: '__proto__', name: 'Effort', type: 'text' },
      }),
    ).toBe(false);
    expect(accepts(setProperties('a', { 'bad id': 1 }))).toBe(false);
  });
});
