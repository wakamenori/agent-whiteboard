import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardDocumentSchema,
  connectorRoute,
  moveElbowSegment,
  MAX_ELBOW_SEGMENTS,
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

describe('connector routing', () => {
  it('reads legacy curves as rounded elbows without losing attachments or styling', () => {
    const board = base();
    const legacy = { ...line(board), routing: 'curved', label: 'old', waypoint: { x: 15, y: 32 } };
    const loaded = BoardDocumentSchema.parse({
      ...board,
      elements: { ...board.elements, l: legacy },
    });
    expect(line(loaded)).toEqual({ ...legacy, routing: 'elbow' });
    expect(line(patch(board, { routing: 'curved' })).routing).toBe('elbow');
    expect(line(apply(board, connector('l', 'a', 'b', { routing: 'curved' }))).routing).toBe(
      'elbow',
    );
    expect(accepts({ routing: 'invalid' })).toBe(false);
  });

  it('defaults attached connectors to elbow and unattached connectors to straight', () => {
    const start = { kind: 'point', x: 1, y: 2 };
    const end = { kind: 'point', x: 33, y: 20 };
    for (const extra of [{}, { start }, { end }, { start, end }]) {
      const board = boardWith(sticky('a'), sticky('b'), connector('l', 'a', 'b', extra));
      expect(line(board).routing).toBe('start' in extra && 'end' in extra ? 'straight' : 'elbow');
    }
  });
});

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
    const waypoints = [
      { x: 1 },
      { x: 1, y: 2, hover: true },
      { x: '1', y: 2 },
      { axis: 'z', values: [4] },
      { axis: 'x', values: [] },
      { axis: 'y', values: [1, Infinity] },
      { axis: 'x', values: [1], x: 1, y: 2 },
      { axis: 'x', values: Array.from({ length: MAX_ELBOW_SEGMENTS + 1 }, () => 1) },
    ];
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

describe('manual elbow routing', () => {
  function connect(y: number, start = 'right', end = 'left') {
    return boardWith(
      sticky('a', { x: 0, y: 0, width: 120, height: 100 }),
      sticky('b', { x: 400, y, width: 120, height: 100 }),
      connector('l', 'a', 'b', {
        routing: 'elbow',
        start: { kind: 'box', id: 'a', side: start },
        end: { kind: 'box', id: 'b', side: end },
      }),
    );
  }
  function route(board: BoardDocument) {
    const result = connectorRoute(board.elements, line(board));
    if (!result) throw Error('expected orthogonal line');
    return result;
  }
  function move(board: BoardDocument, index: number, delta: number) {
    const waypoint = moveElbowSegment(route(board), index, delta)?.waypoint;
    if (!waypoint) throw Error('missing segment movement');
    return patch(board, { waypoint });
  }

  it('lifts a horizontal segment above two top ports without changing either attachment', () => {
    const board = connect(0, 'top', 'top');
    const lifted = move(board, 1, -56);
    expect(route(lifted).points).toEqual([
      { x: 60, y: 0 },
      { x: 60, y: -80 },
      { x: 460, y: -80 },
      { x: 460, y: 0 },
    ]);
    const moved = apply(lifted, { op: 'update', id: 'b', patch: { y: 90 } });
    expect(route(moved).points).toEqual([
      { x: 60, y: 0 },
      { x: 60, y: -80 },
      { x: 460, y: -80 },
      { x: 460, y: 90 },
    ]);
  });

  it('pulls out a detour from a straight connection and collapses it when aligned again', () => {
    const board = connect(0);
    const lifted = move(board, 0, -80);
    expect(route(lifted).points).toEqual([
      { x: 120, y: 50 },
      { x: 144, y: 50 },
      { x: 144, y: -30 },
      { x: 376, y: -30 },
      { x: 376, y: 50 },
      { x: 400, y: 50 },
    ]);
    expect(route(move(lifted, 2, 80)).points).toEqual(route(board).points);
    const changed = move(lifted, 1, 30);
    expect(route(changed).points.slice(1, 5)).toEqual([
      { x: 174, y: 50 },
      { x: 174, y: -30 },
      { x: 376, y: -30 },
      { x: 376, y: 50 },
    ]);
  });

  it('unfolds a horizontal reversal and keeps the return leg attached', () => {
    const board = connect(0, 'right', 'right');
    const moved = move(board, 0, 80);
    expect(route(moved).points).toEqual([
      { x: 120, y: 50 },
      { x: 144, y: 50 },
      { x: 144, y: 130 },
      { x: 544, y: 130 },
      { x: 544, y: 50 },
      { x: 520, y: 50 },
    ]);
    expect(route(move(moved, 2, -80)).points).toEqual(route(board).points);
  });

  it('identifies the moved segment for the next key press after a vertical reversal unfolds', () => {
    const board = apply(connect(400, 'top', 'top'), { op: 'update', id: 'b', patch: { x: 0 } });
    const edit = moveElbowSegment(route(board), 1, 80);
    expect(edit?.movedIndex).toBe(2);
    if (!edit) throw Error('missing segment movement');
    const moved = patch(board, { waypoint: edit.waypoint });
    expect(route(moved).points).toEqual([
      { x: 60, y: 0 },
      { x: 60, y: -24 },
      { x: 140, y: -24 },
      { x: 140, y: 376 },
      { x: 60, y: 376 },
      { x: 60, y: 400 },
    ]);
    expect(route(move(moved, edit.movedIndex, 1)).points[2]).toEqual({ x: 141, y: -24 });
  });

  it('moves an interior leg out of a reversal without clamping it to the start port', () => {
    const board = patch(connect(140), { waypoint: { axis: 'x', values: [300, 50, 220] } });
    expect(route(move(board, 1, -40)).points).toEqual([
      { x: 120, y: 50 },
      { x: 300, y: 50 },
      { x: 300, y: 10 },
      { x: 220, y: 10 },
      { x: 220, y: 190 },
      { x: 400, y: 190 },
    ]);
  });

  it('adds two corners when either leg of an L is moved', () => {
    const board = connect(200, 'right', 'top');
    expect(route(board).points).toHaveLength(3);
    expect(route(move(board, 0, 50)).points).toEqual([
      { x: 120, y: 50 },
      { x: 144, y: 50 },
      { x: 144, y: 100 },
      { x: 460, y: 100 },
      { x: 460, y: 200 },
    ]);
    expect(route(move(board, 1, -40)).points).toEqual([
      { x: 120, y: 50 },
      { x: 420, y: 50 },
      { x: 420, y: 176 },
      { x: 460, y: 176 },
      { x: 460, y: 200 },
    ]);
  });

  it('keeps the line outside both boxes when the middle segment is dragged past a port', () => {
    const board = connect(140);
    expect(route(move(board, 1, -300)).points[1]?.x).toBeGreaterThan(120);
    expect(route(move(board, 1, 300)).points[2]?.x).toBeLessThan(400);
  });
});
