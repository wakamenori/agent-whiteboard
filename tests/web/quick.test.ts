import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  ApplyOperationsInputSchema,
  createBoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type SectionElement,
  type ShapeElement,
  type StickyElement,
} from '../../src/shared';
import {
  planQuick,
  shouldCommitQuick,
  type QuickPlan,
  type QuickRequest,
  type Side,
} from '../../src/web/board/canvas/quick';

const NOW = '2026-12-18T00:00:00.000Z';

it('keeps an explicitly placed empty card but skips empty continuation drafts', () => {
  const next = ask('a', 'e');
  expect(shouldCommitQuick({ ...next, at: { x: 0, y: 0 } }, '')).toBe(true);
  expect(shouldCommitQuick(next, '')).toBe(false);
  expect(shouldCommitQuick(next, '  ')).toBe(false);
  expect(shouldCommitQuick(next, '次の案')).toBe(true);
});

const sticky = (id: string, x: number, y: number, extra: Partial<StickyElement> = {}) =>
  ({
    id,
    type: 'sticky',
    x,
    y,
    width: 192,
    height: 176,
    color: 'pink',
    sectionId: null,
    zIndex: 1,
    text: id,
    ...extra,
  }) satisfies StickyElement;

const shape = (id: string, x: number, y: number, extra: Partial<ShapeElement> = {}) =>
  ({
    id,
    type: 'shape',
    shape: 'rounded',
    x,
    y,
    width: 180,
    height: 104,
    color: 'teal',
    sectionId: null,
    zIndex: 2,
    text: id,
    ...extra,
  }) satisfies ShapeElement;

const section = (id: string, rect: Pick<BoxElement, 'x' | 'y' | 'width' | 'height'>) =>
  ({
    id,
    type: 'section',
    ...rect,
    color: 'white',
    sectionId: null,
    zIndex: -999_999,
    title: id,
  }) satisfies SectionElement;

const board = (...items: BoardElement[]): BoardElements =>
  Object.fromEntries(items.map((e) => [e.id, e]));

const ask = (originId: string, side: Side, extra: Partial<QuickRequest> = {}): QuickRequest => ({
  originId,
  side,
  id: 'next',
  lineId: 'line',
  ...extra,
});

function plan(elements: BoardElements, request: QuickRequest, text = ''): QuickPlan {
  const result = planQuick(elements, request, text);
  if (!result) throw new Error('expected a plan');
  return result;
}

/** Sends the plan through the wire schema and the server reducer, and returns the board it leaves. */
function commit(elements: BoardElements, { operations }: QuickPlan): BoardElements {
  const doc = { ...createBoardDocument({ title: 'Quick' }, NOW, 'board_quick'), elements };
  const input = ApplyOperationsInputSchema.parse({ operations });
  return applyOperations(doc, input.operations, NOW).board.elements;
}

const inside = (outer: BoxElement, inner: BoxElement) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

describe('planQuick', () => {
  it('continues a sticky to the right without a connector, labels or properties', () => {
    const elements = board(sticky('a', 0, 0, { labelIds: ['l1'], properties: { p1: 3 } }));
    const result = plan(elements, ask('a', 'e'), 'Next idea');

    expect(result.box).toEqual(sticky('next', 216, 0, { text: 'Next idea', zIndex: 2 }));
    expect(result.operations.map(({ op }) => op)).toEqual(['upsert']);
    expect(result.expanded).toEqual([]);
    expect(commit(board(sticky('a', 0, 0)), result).next).toEqual(result.box);
  });

  it('plans an empty card so the caller can show it before typing starts', () => {
    expect(plan(board(sticky('a', 0, 0)), ask('a', 's')).box).toMatchObject({
      text: '',
      x: 0,
      y: 200,
    });
  });

  it.each([
    ['e', { x: 252, y: 0 }],
    ['w', { x: -252, y: 0 }],
    ['s', { x: 0, y: 176 }],
    ['n', { x: 0, y: -176 }],
  ] as const)('connects a shape continued to the %s', (side, position) => {
    const elements = board(shape('a', 0, 0));
    const result = plan(elements, ask('a', side), 'Step');

    expect(result.box).toMatchObject({
      ...position,
      type: 'shape',
      shape: 'rounded',
      color: 'teal',
    });
    const committed = commit(elements, result);
    expect(committed.next).toEqual(result.box);
    expect(committed.line).toMatchObject({ type: 'connector', fromId: 'a', toId: 'next' });
  });

  it('uses the requested shape kind, which a sticky ignores', () => {
    const diamond = plan(board(shape('a', 0, 0)), ask('a', 'e', { shape: 'diamond' })).box;
    expect(diamond).toMatchObject({ type: 'shape', shape: 'diamond', width: 180 });
    expect(diamond.height).toBeGreaterThan(104);
    expect(diamond.y + diamond.height / 2).toBe(52);

    const note = plan(board(sticky('a', 0, 0)), ask('a', 'e', { shape: 'diamond' })).box;
    expect(note.type).toBe('sticky');
    expect(note).not.toHaveProperty('shape');
  });

  it('keeps the width and grows taller to fit the text, centered on the origin', () => {
    const elements = board(sticky('a', 0, 0));
    const text = '長い本文が入る付箋。'.repeat(12);
    const result = plan(elements, ask('a', 'e'), text);

    expect(result.box.width).toBe(192);
    expect(result.box.height).toBeGreaterThan(176);
    expect(result.box.y + result.box.height / 2).toBe(88);
    expect(commit(elements, result).next).toEqual(result.box);
  });

  it('slides along the side past cards in the way, trying below before above', () => {
    const first = board(shape('a', 0, 0), shape('b', 252, 0));
    const below = plan(first, ask('a', 'e')).box;
    expect(below).toMatchObject({ x: 252, y: 128 });

    const second = board(...Object.values(first), shape('c', 252, 128));
    expect(plan(second, ask('a', 'e')).box).toMatchObject({ x: 252, y: -128 });
  });

  it('slides past a section that does not hold the origin', () => {
    const blocked = board(
      shape('a', 0, 0),
      section('s', { x: 240, y: -100, width: 400, height: 300 }),
    );
    expect(plan(blocked, ask('a', 'e')).box).toMatchObject({ x: 252, y: 224 });
  });

  it('keeps the parent section and grows every section around the card', () => {
    const outer = section('outer', { x: 0, y: 0, width: 500, height: 400 });
    const inner = {
      ...section('inner', { x: 24, y: 56, width: 440, height: 300 }),
      sectionId: 'outer',
      zIndex: -999_998,
    };
    const origin = sticky('a', 48, 112, { sectionId: 'inner' });
    const elements = board(outer, inner, origin);
    const result = plan(elements, ask('a', 'e'));

    expect(result.box).toMatchObject({ x: 264, y: 112, sectionId: 'inner' });
    expect(result.expanded.map(({ id }) => id)).toEqual(['inner', 'outer']);
    expect(result.operations.slice(1)).toEqual([
      { op: 'update', id: 'inner', patch: { width: 456 } },
      { op: 'update', id: 'outer', patch: { width: 504 } },
    ]);
    const committed = commit(elements, result);
    expect(committed.next).toEqual(result.box);
    for (const grown of result.expanded) {
      expect(committed[grown.id]).toEqual(grown);
      expect(inside(grown, result.box)).toBe(true);
    }
  });

  it('centers a dropped card on the point, connects even a sticky, and joins the section there', () => {
    const target = section('s', { x: 500, y: 0, width: 400, height: 300 });
    const elements = board(sticky('a', 0, 0), target, sticky('b', 600, 60));
    const result = plan(elements, ask('a', 'e', { at: { x: 700, y: 150 } }));

    expect(result.box).toMatchObject({ x: 604, y: 62, sectionId: 's' });
    expect(result.expanded).toEqual([]);
    expect(commit(elements, result).line).toMatchObject({ fromId: 'a', toId: 'next' });

    const nearEdge = plan(elements, ask('a', 'e', { at: { x: 880, y: 150 } }));
    expect(nearEdge.operations).toContainEqual({ op: 'update', id: 's', patch: { width: 500 } });
    expect(commit(elements, nearEdge).s).toEqual(nearEdge.expanded[0]);
  });

  it('returns nothing for a missing or non-card origin, or for an id in use', () => {
    const elements = board(
      sticky('a', 0, 0),
      section('s', { x: 0, y: 300, width: 400, height: 300 }),
    );
    expect(planQuick(elements, ask('missing', 'e'), '')).toBeUndefined();
    expect(planQuick(elements, ask('s', 'e'), '')).toBeUndefined();
    expect(planQuick(elements, ask('a', 'e', { id: 's' }), '')).toBeUndefined();
    expect(planQuick(elements, ask('a', 'e', { lineId: 'a' }), '')).toBeUndefined();
    expect(planQuick(elements, ask('a', 'e', { lineId: 'next' }), '')).toBeUndefined();
  });

  it('never lands on or beside another box and always sits next to the origin', () => {
    const rect = fc.record({
      x: fc.integer({ min: -700, max: 700 }),
      y: fc.integer({ min: -700, max: 700 }),
      width: fc.integer({ min: 20, max: 400 }),
      height: fc.integer({ min: 20, max: 400 }),
    });
    fc.assert(
      fc.property(
        fc.array(rect, { maxLength: 30 }),
        fc.constantFrom<Side>('n', 'e', 's', 'w'),
        fc.boolean(),
        (rects, side, isShape) => {
          const origin = isShape ? shape('a', 0, 0) : sticky('a', 0, 0);
          const others = rects.map((r, i) => sticky(`o${i}`, r.x, r.y, r));
          const { box } = plan(board(origin, ...others), ask('a', side));
          const gap = isShape ? 72 : 24;
          const edge = {
            e: box.x - (origin.x + origin.width),
            w: origin.x - (box.x + box.width),
            s: box.y - (origin.y + origin.height),
            n: origin.y - (box.y + box.height),
          }[side];
          expect(edge).toBe(gap);
          for (const other of others) {
            const clear =
              box.x >= other.x + other.width + 24 ||
              other.x >= box.x + box.width + 24 ||
              box.y >= other.y + other.height + 24 ||
              other.y >= box.y + box.height + 24;
            expect(clear).toBe(true);
          }
        },
      ),
    );
  });
});
