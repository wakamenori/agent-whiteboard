import { describe, expect, it } from 'vitest';
import {
  applyOperations,
  BoardOperationError,
  layoutFlow,
  layoutGrid,
  layoutTargets,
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
} from './helpers';

const origin = { x: 0, y: 0 };

describe('layoutFlow', () => {
  // a -> b -> d and a -> c -> d, all stacked on one spot.
  const diamond = boardWith(
    ...['a', 'b', 'c', 'd'].map((id) => sticky(id, origin)),
    connector('ab', 'a', 'b', { label: '成功した場合' }),
    connector('ac', 'a', 'c'),
    connector('bd', 'b', 'd'),
    connector('cd', 'c', 'd'),
  );

  it.each([
    ['LR', 'x', 'width'],
    ['TB', 'y', 'height'],
  ] as const)('orders connected elements along %s', (direction, axis, extent) => {
    const board = layoutFlow(diamond, { direction });
    expectNoOverlap(boxes(board, ['a', 'b', 'c', 'd']));
    for (const [from, to] of [
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'd'],
      ['c', 'd'],
    ]) {
      const [source, target] = boxes(board, [from!, to!]);
      expect(source![axis] + source![extent]).toBeLessThan(target![axis]);
    }
  });

  it('lays out a cycle without overlap', () => {
    const board = boardWith(
      ...['a', 'b', 'c'].map((id) => sticky(id, origin)),
      connector('ab', 'a', 'b'),
      connector('bc', 'b', 'c'),
      connector('ca', 'c', 'a'),
      connector('aa', 'a', 'a'),
    );
    expectNoOverlap(boxes(layoutFlow(board, { direction: 'LR' }), ['a', 'b', 'c']));
  });

  it('expands a section around its children and leaves the rest alone', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const before = boardWith(
      section('s', { x: 1000, y: 500, width: 200, height: 100 }),
      ...ids.map((id) => sticky(id, { ...origin, sectionId: 's' })),
      sticky('outside', { x: -300, y: 7 }),
      connector('ab', 'a', 'b'),
      connector('bc', 'b', 'c'),
      connector('cd', 'c', 'd'),
    );
    const board = layoutFlow(before, { direction: 'LR', sectionId: 's' });
    const [s] = boxes(board, ['s']);
    expect(s).toMatchObject({ x: 1000, y: 500 });
    expectNoOverlap(boxes(board, ids));
    expectInside(s!, boxes(board, ids));
    expect(board.elements.outside).toEqual(before.elements.outside);
  });

  it('moves sections with their contents and follows connectors between their children', () => {
    const before = boardWith(
      section('s1', origin),
      section('s2', origin),
      sticky('a', { sectionId: 's1' }),
      sticky('b', { sectionId: 's2' }),
      connector('ab', 'a', 'b'),
    );
    const board = layoutFlow(before, { direction: 'LR' });
    const [s1, s2, a, b] = boxes(board, ['s1', 's2', 'a', 'b']);
    expect(s1!.x + s1!.width).toBeLessThan(s2!.x);
    expectInside(s1!, [a!]);
    expectInside(s2!, [b!]);
  });
});

describe('layoutGrid', () => {
  const ids = Array.from({ length: 7 }, (_, index) => `n${index}`);

  it('resizes a section to fit a grid of mixed sizes', () => {
    const before = boardWith(
      section('s', { x: 40, y: 40, width: 4000, height: 60 }),
      ...ids.map((id, index) =>
        sticky(id, { ...origin, sectionId: 's', width: 100 + index * 30, height: 80 + index * 20 }),
      ),
    );
    const { board } = applyOperations(before, [{ op: 'layout', mode: 'grid', sectionId: 's' }]);
    const s = element(board, 's', 'section');
    expectNoOverlap(boxes(board, ids));
    expectInside(s, boxes(board, ids));
    expect(s).toMatchObject({ x: 40, y: 40 });
    expect(s.width).toBeLessThan(1500);
  });

  it('grows the parent of a resized section', () => {
    const before = boardWith(
      section('outer', origin),
      section('inner', { sectionId: 'outer', x: 30, y: 60, width: 100, height: 100 }),
      ...ids.map((id) => sticky(id, { ...origin, sectionId: 'inner' })),
    );
    const board = layoutGrid(before, { sectionId: 'inner', columns: 7 });
    const [outer, inner] = boxes(board, ['outer', 'inner']);
    expectInside(outer!, [inner!]);
  });

  it('honours columns and gap', () => {
    const before = boardWith(
      ...ids.map((id) => sticky(id, { ...origin, width: 100, height: 100 })),
    );
    const board = layoutGrid(before, { columns: 3, gap: 10 });
    expect(boxes(board, ids).map(({ x, y }) => [x, y])).toEqual([
      [0, 0],
      [110, 0],
      [220, 0],
      [0, 110],
      [110, 110],
      [220, 110],
      [0, 220],
    ]);
  });

  it('spaces columns and rows separately, each falling back to gap', () => {
    const before = boardWith(
      ...ids.map((id) => sticky(id, { ...origin, width: 100, height: 100 })),
    );
    const spaced = (options: object) =>
      boxes(layoutGrid(before, { columns: 3, gap: 10, ...options }), ids).map(({ x, y }) => [x, y]);
    expect(spaced({ columnGap: 50, rowGap: 0 })).toEqual([
      [0, 0],
      [150, 0],
      [300, 0],
      [0, 100],
      [150, 100],
      [300, 100],
      [0, 200],
    ]);
    expect(spaced({ rowGap: 30 })).toEqual([
      [0, 0],
      [110, 0],
      [220, 0],
      [0, 130],
      [110, 130],
      [220, 130],
      [0, 260],
    ]);
  });

  it('lays out the listed boxes, leaving out connectors, unknown ids, and children of listed sections', () => {
    const board = boardWith(
      section('s'),
      sticky('child', { sectionId: 's' }),
      sticky('a'),
      connector('link', 'a', 'child'),
    );
    expect(
      layoutTargets(board.elements, ['a', 'link', 'child', 'missing', 's', 'a']).map(
        ({ id }) => id,
      ),
    ).toEqual(['a', 's']);
    expect(() => layoutGrid(board, { elementIds: ['a', 'missing'] })).toThrow(
      'element "missing" does not exist',
    );
  });

  it('moves only the listed elements and keeps their top-left corner', () => {
    const before = boardWith(
      sticky('a', { x: 500, y: 300 }),
      sticky('b', { x: 510, y: 290 }),
      sticky('other', { x: 0, y: 0 }),
    );
    const board = layoutGrid(before, { elementIds: ['a', 'b'] });
    const [a, b] = boxes(board, ['a', 'b']);
    expectNoOverlap([a!, b!]);
    expect(a).toMatchObject({ x: 500, y: 290 });
    expect(board.elements.other).toEqual(before.elements.other);
  });

  it('rejects unknown sections and elements from different sections', () => {
    const board = boardWith(section('s'), sticky('a', { sectionId: 's' }), sticky('b'));
    expect(() => layoutGrid(board, { sectionId: 'nope' })).toThrow(BoardOperationError);
    expect(() => layoutGrid(board, { elementIds: ['a', 'b'] })).toThrow(BoardOperationError);
  });
});
