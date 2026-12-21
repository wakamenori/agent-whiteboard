import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  BoardOperationError,
  BoardOperationSchema,
  type BoardDocument,
  type ConnectorElement,
} from '../../src/shared';
import { boardWith, connector, element, sticky, T1 } from './helpers';

const base = () => boardWith(sticky('a'), sticky('b'), connector('l', 'a', 'b'));
const line = (board: BoardDocument): ConnectorElement => element(board, 'l', 'connector');

function apply(board: BoardDocument, ...operations: unknown[]): BoardDocument {
  const parsed = operations.map((operation) => BoardOperationSchema.parse(operation));
  return BoardDocumentSchema.parse(applyOperations(board, parsed, T1).board);
}

const patch = (board: BoardDocument, fields: object) =>
  apply(board, { op: 'update', id: 'l', patch: fields });

const accepts = (fields: object) =>
  BoardOperationSchema.safeParse({ op: 'update', id: 'l', patch: fields }).success;

function stores(fields: object): boolean {
  const board = base();
  const elements = { ...board.elements, l: { ...board.elements.l, ...fields } };
  return BoardDocumentSchema.safeParse({ ...board, elements }).success;
}

describe('connector endpoints', () => {
  it('pins an end along a side, then moves and resets the pin', () => {
    const pinned = patch(base(), { end: { kind: 'box', id: 'b', side: 'left', offset: 0.25 } });
    expect(line(pinned).end).toEqual({ kind: 'box', id: 'b', side: 'left', offset: 0.25 });

    const moved = patch(pinned, { end: { kind: 'box', id: 'b', side: 'top', offset: 1 } });
    expect(line(moved).end).toEqual({ kind: 'box', id: 'b', side: 'top', offset: 1 });
    expect(line(patch(pinned, { end: { kind: 'box', id: 'b' } })).end).toEqual({
      kind: 'box',
      id: 'b',
    });
  });

  it('rejects an offset outside the side, an offset without a side, and unknown keys', () => {
    const ends = [
      { kind: 'box', id: 'b', side: 'left', offset: 1.1 },
      { kind: 'box', id: 'b', side: 'left', offset: -0.1 },
      { kind: 'box', id: 'b', offset: 0.5 },
      { kind: 'box', id: 'b', side: 'n', offset: 0.5 },
      { kind: 'box', id: 'b', side: 'left', offset: 0.5, hover: true },
      { kind: 'point', x: 1, y: 2, offset: 0.5 },
    ];
    expect(ends.filter((end) => accepts({ end }) || stores({ end }))).toEqual([]);
  });

  it('detaches an end to a board point and deletes the line only with its remaining box', () => {
    const detached = patch(base(), { end: { kind: 'point', x: 4, y: 1 } });
    expect(apply(detached, { op: 'delete', id: 'b' }).elements.l).toBeDefined();
    expect(apply(detached, { op: 'delete', id: 'a' }).elements.l).toBeUndefined();
  });
});

describe('connector waypoint', () => {
  const boxes = () => boardWith(sticky('a'), sticky('b'));

  it('creates, moves, and removes the waypoint without storing null', () => {
    const created = apply(boxes(), connector('l', 'a', 'b', { waypoint: { x: 10, y: 20 } }));
    expect(line(created).waypoint).toEqual({ x: 10, y: 20 });
    expect(line(patch(created, { waypoint: { x: -5, y: 7 } })).waypoint).toEqual({ x: -5, y: 7 });
    expect(line(patch(created, { waypoint: null }))).not.toHaveProperty('waypoint');
    expect(line(apply(boxes(), connector('l', 'a', 'b', { waypoint: null })))).not.toHaveProperty(
      'waypoint',
    );
  });

  it('keeps the waypoint when another field changes', () => {
    const bent = patch(base(), { waypoint: { x: 1, y: 2 } });
    expect(line(patch(bent, { strokeStyle: 'dashed' })).waypoint).toEqual({ x: 1, y: 2 });
  });

  it('rejects malformed waypoints, a stored null, and a waypoint on a box', () => {
    const waypoints = [{ x: 1 }, { x: 1, y: 2, hover: true }, { x: '1', y: 2 }];
    expect(waypoints.filter((waypoint) => accepts({ waypoint }) || stores({ waypoint }))).toEqual(
      [],
    );
    expect(stores({ waypoint: null })).toBe(false);
    expect(() =>
      applyOperations(base(), [{ op: 'update', id: 'a', patch: { waypoint: { x: 1, y: 2 } } }]),
    ).toThrow(BoardOperationError);
  });
});

describe('connector stroke', () => {
  it('stores dotted lines and numeric widths from 1 to 8 next to the named widths', () => {
    expect(line(patch(base(), { strokeStyle: 'dotted' })).strokeStyle).toBe('dotted');
    for (const strokeWidth of [1, 2.5, 8, 'thin', 'thick']) {
      expect(line(patch(base(), { strokeWidth })).strokeWidth).toBe(strokeWidth);
    }
    const created = apply(
      boardWith(sticky('a'), sticky('b')),
      connector('l', 'a', 'b', { strokeStyle: 'dotted', strokeWidth: 3 }),
    );
    expect([line(created).strokeStyle, line(created).strokeWidth]).toEqual(['dotted', 3]);
    expect(line(patch(created, { strokeWidth: 'thin' })).strokeWidth).toBe('thin');
  });

  it('rejects widths outside 1 to 8, unknown names, and unknown styles', () => {
    const invalid = [
      { strokeWidth: 0 },
      { strokeWidth: 8.5 },
      { strokeWidth: Number.NaN },
      { strokeWidth: '3' },
      { strokeWidth: 'medium' },
      { strokeWidth: null },
      { strokeStyle: 'dash-dot' },
      { strokeStyle: null },
    ];
    expect(invalid.filter((fields) => accepts(fields) || stores(fields))).toEqual([]);
  });
});
