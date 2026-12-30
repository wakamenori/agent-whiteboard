import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  ApplyOperationsInputSchema,
  BoardDocumentSchema,
  BoardOperationError,
  BODY_FONT_PX,
  createBoardDocument,
  CreateBoardInputSchema,
  estimateElementSize,
  findTextOverflows,
  LINE_HEIGHT,
  toBoardSummary,
  WsClientMessageSchema,
  WsServerMessageSchema,
  type BoardDocument,
  type BoardOperation,
} from '../../src/shared';
import {
  boardWith,
  boxes,
  connector,
  element,
  expectInside,
  expectNoOverlap,
  section,
  sticky,
  T0,
  T1,
} from './helpers';

function failure(board: BoardDocument, ...operations: BoardOperation[]): BoardOperationError {
  try {
    applyOperations(board, operations);
  } catch (error) {
    if (error instanceof BoardOperationError) return error;
    throw error;
  }
  throw new Error('expected the operations to be rejected');
}

describe('upsert', () => {
  it('fills in defaults and reports the generated id', () => {
    const empty = createBoardDocument({ title: 'Test' }, T0);
    const { board, createdIds } = applyOperations(
      empty,
      [{ op: 'upsert', element: { type: 'sticky', text: 'Hi' } }],
      T1,
    );

    expect(createdIds).toHaveLength(1);
    expect(element(board, createdIds[0]!, 'sticky')).toMatchObject({
      text: 'Hi',
      color: 'yellow',
      sectionId: null,
    });
    expect(board).toMatchObject({ createdAt: T0, updatedAt: T1 });
    expect(empty.elements).toEqual({});
    expect(() => BoardDocumentSchema.parse(board)).not.toThrow();
  });

  it('sizes Japanese text larger than the same number of ASCII characters', () => {
    const board = boardWith(
      sticky('ja', {
        text: '認証サーバーはトークンを検証してからリクエストを後段へ転送します。'.repeat(4),
      }),
      sticky('en', { text: 'a'.repeat(33 * 4) }),
    );
    const [ja, en] = boxes(board, ['ja', 'en']);
    expect(ja!.height).toBeGreaterThan(en!.height);
  });

  it('places elements without coordinates clear of each other', () => {
    const ids = Array.from({ length: 30 }, (_, index) => `n${index}`);
    const board = boardWith(
      sticky('fixed', { x: 100, y: 40, width: 300, height: 300 }),
      ...ids.map((id, index) => sticky(id, { text: 'long text '.repeat(index) })),
    );
    expectNoOverlap(boxes(board, ['fixed', ...ids]));
  });

  it('grows the section, and the section around it, to enclose placed children', () => {
    const ids = Array.from({ length: 9 }, (_, index) => `n${index}`);
    const board = boardWith(
      section('outer'),
      section('inner', { sectionId: 'outer' }),
      ...ids.map((id) => sticky(id, { sectionId: 'inner' })),
    );
    const [outer, inner] = boxes(board, ['outer', 'inner']);
    expectNoOverlap(boxes(board, ids));
    expectInside(inner!, boxes(board, ids));
    expectInside(outer!, [inner!]);
  });

  it('keeps sections behind nodes regardless of creation order', () => {
    const board = boardWith(
      sticky('a'),
      section('s1'),
      sticky('b'),
      section('s2', { sectionId: 's1' }),
    );
    const z = (id: string) => board.elements[id]!.zIndex;
    expect(z('s1')).toBeLessThan(z('s2'));
    expect(z('s2')).toBeLessThan(z('a'));
    expect(z('a')).toBeLessThan(z('b'));
  });

  it('merges into an existing element', () => {
    const before = boardWith(sticky('a', { x: 5, y: 6, color: 'pink' }));
    const { board, createdIds } = applyOperations(before, [sticky('a', { text: 'new' })]);
    expect(createdIds).toEqual([]);
    expect(element(board, 'a', 'sticky')).toMatchObject({ x: 5, y: 6, color: 'pink', text: 'new' });
  });

  it('rejects references that would dangle', () => {
    const board = boardWith(sticky('a'), sticky('b'), connector('c', 'a', 'b'));
    expect(failure(board, connector('d', 'a', 'missing'))).toMatchObject({
      code: 'NOT_FOUND',
      operationIndex: 0,
    });
    expect(failure(board, connector('d', 'a', 'c')).code).toBe('INVALID');
    expect(failure(board, sticky('e', { sectionId: 'missing' })).code).toBe('NOT_FOUND');
    expect(failure(board, sticky('e', { sectionId: 'a' })).code).toBe('INVALID');
    expect(failure(board, connector('d', 'constructor', 'a')).code).toBe('NOT_FOUND');
  });
});

describe('update', () => {
  it('changes only the patched fields', () => {
    const before = boardWith(sticky('a', { x: 0, y: 0 }));
    const { board } = applyOperations(
      before,
      [{ op: 'update', id: 'a', patch: { x: 50, color: 'green' } }],
      T1,
    );
    expect(board.elements.a).toEqual({ ...before.elements.a, x: 50, color: 'green' });
    expect(board.updatedAt).toBe(T1);
  });

  it('grows a box for longer text but respects an explicit height', () => {
    const before = boardWith(sticky('a', { width: 200, height: 120 }));
    const text = '長い日本語の説明文です。'.repeat(20);
    const grown = applyOperations(before, [{ op: 'update', id: 'a', patch: { text } }]).board;
    expect(element(grown, 'a', 'sticky').width).toBe(200);
    expect(element(grown, 'a', 'sticky').height).toBe(
      estimateElementSize('sticky', text, { width: 200 }).height,
    );

    const fixed = applyOperations(before, [
      { op: 'update', id: 'a', patch: { text, height: 90 } },
    ]).board;
    expect(element(fixed, 'a', 'sticky').height).toBe(90);
  });

  it('raises a section above the newer section it is moved into', () => {
    const before = boardWith(
      section('old'),
      section('nested', { sectionId: 'old' }),
      section('new'),
    );
    const { board } = applyOperations(before, [
      { op: 'update', id: 'old', patch: { sectionId: 'new' } },
    ]);
    const z = (id: string) => board.elements[id]!.zIndex;
    expect(z('new')).toBeLessThan(z('old'));
    expect(z('old')).toBeLessThan(z('nested'));
  });

  it('rejects unknown elements, foreign fields and section cycles', () => {
    const board = boardWith(
      sticky('a'),
      section('outer'),
      section('inner', { sectionId: 'outer' }),
    );
    expect(failure(board, { op: 'update', id: 'nope', patch: { x: 1 } }).code).toBe('NOT_FOUND');
    expect(failure(board, { op: 'update', id: 'a', patch: { title: 'x' } }).code).toBe('INVALID');
    expect(failure(board, { op: 'update', id: 'outer', patch: { sectionId: 'inner' } }).code).toBe(
      'INVALID',
    );
  });
});

describe('delete', () => {
  const before = boardWith(
    sticky('a'),
    sticky('b'),
    sticky('c'),
    connector('ab', 'a', 'b'),
    connector('ca', 'c', 'a'),
    connector('bc', 'b', 'c'),
  );

  it('removes the connectors attached at either end', () => {
    const { board, deletedIds } = applyOperations(before, [{ op: 'delete', id: 'a' }]);
    expect(Object.keys(board.elements)).toEqual(['b', 'c', 'bc']);
    expect(deletedIds).toEqual(['a', 'ab', 'ca']);
  });

  it('accepts a batch that also lists a cascaded connector, but not an unknown id', () => {
    const { board } = applyOperations(before, [
      { op: 'delete', id: 'a' },
      { op: 'delete', id: 'ab' },
    ]);
    expect(Object.keys(board.elements)).toEqual(['b', 'c', 'bc']);
    expect(failure(before, { op: 'delete', id: 'nope' }).code).toBe('NOT_FOUND');
  });

  it('hands the children of a deleted section to its parent', () => {
    const nested = boardWith(
      section('outer'),
      section('inner', { sectionId: 'outer' }),
      sticky('child', { sectionId: 'inner' }),
    );
    const { board } = applyOperations(nested, [{ op: 'delete', id: 'inner' }]);
    expect(board.elements.child?.sectionId).toBe('outer');
    expect(() => BoardDocumentSchema.parse(board)).not.toThrow();
  });
});

describe('batches', () => {
  it('reports the failing operation and leaves the input untouched', () => {
    const board = boardWith(sticky('a'));
    const snapshot = structuredClone(board);
    const error = failure(
      board,
      sticky('b'),
      { op: 'delete', id: 'a' },
      { op: 'update', id: 'a', patch: { x: 1 } },
    );
    expect(error.operationIndex).toBe(2);
    expect(board).toEqual(snapshot);
  });

  it('summarizes a board', () => {
    expect(toBoardSummary(boardWith(sticky('a'), sticky('b')))).toMatchObject({
      id: 'board_test',
      elementCount: 2,
    });
  });
});

describe('estimateElementSize', () => {
  it('counts a full-width character as two narrow ones', () => {
    const width = (text: string) => estimateElementSize('text', text).width;
    expect(width('設計書')).toBe(width('abcdef'));
    expect(width('ｱｲｳ')).toBe(width('abc'));
  });

  it('honours explicit line breaks and wraps long lines', () => {
    const height = (text: string) => estimateElementSize('text', text).height;
    expect(height('a\n\nb')).toBeGreaterThan(height('a\nb'));
    const tenLines = 10 * BODY_FONT_PX * LINE_HEIGHT;
    for (const text of ['設計'.repeat(200), 'word '.repeat(200), 'x'.repeat(400)]) {
      expect(estimateElementSize('sticky', text).width).toBeLessThanOrEqual(280);
      expect(estimateElementSize('sticky', text).height).toBeGreaterThan(tenLines);
    }
  });

  it('gives a diamond more room than a rectangle for the same text', () => {
    const size = (shape: 'diamond' | 'rectangle') =>
      estimateElementSize('shape', '承認されましたか？', { shape });
    expect(size('diamond').width).toBeGreaterThan(size('rectangle').width);
    expect(size('diamond').height).toBeGreaterThan(size('rectangle').height);
  });

  it('measures uppercase Latin wider than lowercase and respects Japanese kinsoku wrapping', () => {
    expect(estimateElementSize('text', 'ABCDEF').width).toBeGreaterThan(
      estimateElementSize('text', 'abcdef').width,
    );
    // Keeping closing punctuation attached to the preceding character forces an earlier wrap
    // instead of letting `）` start a line on its own.
    const single = estimateElementSize('text', '高（不確実）', { fontSize: 'sm' });
    const wrapped = estimateElementSize('text', '高（不確実）', {
      fontSize: 'sm',
      width: single.width - 10,
    });
    expect(wrapped.height).toBeGreaterThan(single.height);
  });
});

describe('findTextOverflows', () => {
  it('flags undersized text, shape, and sticky boxes including labeled cards and respects ids', () => {
    const plainHeight = estimateElementSize('shape', '本文', { width: 160 }).height;
    const board = boardWith(
      { op: 'defineLabel', label: { id: 'p1', name: '最優先タスク', color: 'pink' } },
      { op: 'defineLabel', label: { id: 'p2', name: '要レビュー', color: 'orange' } },
      section('sec'),
      {
        op: 'upsert',
        element: {
          id: 'txt',
          type: 'text',
          text: '▲ 不確実性 U：高（不確実）',
          fontSize: 'sm',
          width: 220,
          height: 24,
        },
      },
      {
        op: 'upsert',
        element: {
          id: 'shp',
          type: 'shape',
          text: '本文',
          width: 160,
          height: plainHeight,
          labelIds: ['p1', 'p2'],
        },
      },
      sticky('stk', { text: '長い説明文です。'.repeat(12), width: 180, height: 60 }),
      sticky('ok', { text: 'ちょうど収まるテキスト', labelIds: ['p1'] }),
    );

    const allWarnings = findTextOverflows(board);
    expect(allWarnings.map((w) => w.id)).toEqual(['txt', 'shp', 'stk']);
    for (const warning of allWarnings) {
      expect(warning.code).toBe('TEXT_OVERFLOW');
      expect(warning.suggestedHeight).toBeGreaterThan(warning.currentHeight);
    }

    expect(findTextOverflows(board, ['ok', 'sec', 'missing'])).toEqual([]);
    expect(findTextOverflows(board, ['shp', 'shp'])).toHaveLength(1);
    expect(findTextOverflows(board, ['shp'])[0]).toMatchObject({
      id: 'shp',
      code: 'TEXT_OVERFLOW',
      currentHeight: plainHeight,
    });
  });
});

describe('input schemas', () => {
  const accepts = (operation: unknown) =>
    ApplyOperationsInputSchema.safeParse({ operations: [operation] }).success;

  it('accepts minimal valid operations', () => {
    expect(accepts({ op: 'upsert', element: { type: 'sticky', text: '' } })).toBe(true);
    expect(accepts({ op: 'update', id: 'a', patch: { sectionId: null } })).toBe(true);
    expect(accepts({ op: 'layout', mode: 'flow', direction: 'TB' })).toBe(true);
  });

  it.each([
    ['unknown op', { op: 'explode', id: 'a' }],
    ['unknown element type', { op: 'upsert', element: { type: 'image', text: 'x' } }],
    [
      'unknown color',
      { op: 'upsert', element: { type: 'sticky', text: 'x', color: 'chartreuse' } },
    ],
    [
      'connector without endpoints',
      { op: 'upsert', element: { type: 'connector', start: { kind: 'box', id: 'a' } } },
    ],
    [
      'legacy v1 connector fromId/toId',
      { op: 'upsert', element: { type: 'connector', fromId: 'a', toId: 'b' } },
    ],
    ['misspelled field', { op: 'upsert', element: { type: 'sticky', text: 'x', sectionID: 's' } }],
    ['non-positive size', { op: 'update', id: 'a', patch: { width: 0 } }],
    ['non-finite coordinate', { op: 'update', id: 'a', patch: { x: Number.POSITIVE_INFINITY } }],
    ['id change', { op: 'update', id: 'a', patch: { id: 'b' } }],
    ['prototype id', { op: 'upsert', element: { type: 'sticky', id: '__proto__', text: 'x' } }],
    ['unknown direction', { op: 'layout', mode: 'flow', direction: 'RL' }],
  ])('rejects %s', (_name, operation) => {
    expect(accepts(operation)).toBe(false);
  });

  it('rejects a stored board with a dangling connector', () => {
    const board = boardWith(sticky('a'), sticky('b'), connector('ab', 'a', 'b'));
    const { b: _removed, ...elements } = board.elements;
    expect(BoardDocumentSchema.safeParse({ ...board, elements }).success).toBe(false);
  });

  it('validates board creation and WebSocket messages', () => {
    expect(CreateBoardInputSchema.safeParse({ title: ' ' }).success).toBe(false);
    expect(WsClientMessageSchema.safeParse({ type: 'subscribe', boardId: '../etc' }).success).toBe(
      false,
    );
    expect(
      WsClientMessageSchema.safeParse({ type: 'selection', boardId: 'b', selectedIds: ['a'] })
        .success,
    ).toBe(true);
    expect(
      WsServerMessageSchema.safeParse({ type: 'board:updated', board: boardWith(sticky('a')) })
        .success,
    ).toBe(true);
    expect(WsServerMessageSchema.safeParse({ type: 'board:updated', board: {} }).success).toBe(
      false,
    );
  });

  it('grows height when narrowing width without an explicit height, and preserves explicit height', () => {
    const initial = boardWith(section('s', { x: 0, y: 0, width: 520, height: 180 }), {
      op: 'upsert',
      element: {
        id: 'hdr',
        type: 'text',
        text: '長い見出しテキストが幅を狭めたときに折り返される検証',
        width: 480,
        x: 24,
        y: 60,
        sectionId: 's',
      },
    });
    const originalHeight = element(initial, 'hdr', 'text').height;

    const narrowed = applyOperations(initial, [
      { op: 'update', id: 'hdr', patch: { width: 180 } },
    ]).board;
    expect(element(narrowed, 'hdr', 'text').height).toBeGreaterThan(originalHeight);
    expect(findTextOverflows(narrowed, ['hdr'])).toEqual([]);

    const explicit = applyOperations(initial, [
      { op: 'update', id: 'hdr', patch: { width: 180, height: originalHeight } },
    ]).board;
    expect(element(explicit, 'hdr', 'text').height).toBe(originalHeight);
  });

  it('accepts grid columns on layout operations for local vertical stacks', () => {
    const initial = boardWith(
      sticky('banner', { x: 0, y: 0, width: 600, height: 60, text: 'Full-width banner' }),
      sticky('c1', { x: 40, y: 100, width: 200, height: 80, text: 'Card 1' }),
      sticky('c2', { x: 40, y: 100, width: 200, height: 100, text: 'Card 2' }),
      sticky('c3', { x: 40, y: 100, width: 200, height: 80, text: 'Card 3' }),
    );
    const { board } = applyOperations(initial, [
      { op: 'layout', mode: 'grid', columns: 1, elementIds: ['c1', 'c2', 'c3'], gap: 16 },
    ]);
    // Banner stays untouched while c1..c3 stack vertically in place.
    expect(element(board, 'banner', 'sticky')).toMatchObject({ x: 0, y: 0, width: 600 });
    expect([
      element(board, 'c1', 'sticky'),
      element(board, 'c2', 'sticky'),
      element(board, 'c3', 'sticky'),
    ]).toMatchObject([
      { x: 40, y: 100 },
      { x: 40, y: 196 },
      { x: 40, y: 312 },
    ]);
  });
});
