import { describe, expect, it } from 'vitest';
import { applyOperations, createBoardDocument, getBoardProperties, isCard } from '../../src/shared';
import { parsePropertyInput, sortCards, type SortKey } from '../../src/web/tableUtils';

describe('parsePropertyInput', () => {
  it('clears blank values and preserves non-blank text verbatim', () => {
    expect(parsePropertyInput('number', '')).toEqual({ ok: true, value: null });
    expect(parsePropertyInput('text', '   ')).toEqual({ ok: true, value: null });
    expect(parsePropertyInput('text', '  hello  world ')).toEqual({ ok: true, value: '  hello  world ' });
  });

  it.each(['0', '-1.5', '0.75', ' 12.5 '])('parses %s as a number', raw => {
    expect(parsePropertyInput('number', raw)).toEqual({ ok: true, value: Number(raw) });
  });

  it.each(['abc', 'NaN', 'Infinity', '1e999', '12px', '0xff'])('rejects %s', raw => {
    expect(parsePropertyInput('number', raw).ok).toBe(false);
  });
});

describe('sortCards', () => {
  const { board } = applyOperations(createBoardDocument({ title: 'Test' }), [
    { op: 'defineProperty', property: { id: 'size', name: 'Size', type: 'number' } },
    { op: 'defineProperty', property: { id: 'tag', name: 'Tag', type: 'text' } },
    { op: 'upsert', element: { type: 'section', id: 'one', title: 'Zebra' } },
    { op: 'upsert', element: { type: 'section', id: 'two', title: 'Apple' } },
    { op: 'upsert', element: { type: 'sticky', id: 'a', text: '', zIndex: 4 } },
    { op: 'upsert', element: { type: 'shape', id: 'b', text: 'B', zIndex: 2, sectionId: 'one', properties: { size: 0, tag: 'tag 10' } } },
    { op: 'upsert', element: { type: 'sticky', id: 'c', text: 'C', zIndex: 2, properties: { size: 10, tag: '' } } },
    { op: 'upsert', element: { type: 'sticky', id: 'd', text: 'D', zIndex: 1, sectionId: 'two', properties: { size: -2, tag: 'Tag 2' } } },
    { op: 'upsert', element: { type: 'sticky', id: 'e', text: 'E', zIndex: 3, properties: { size: 0.5, tag: 'Alpha' } } },
    { op: 'upsert', element: { type: 'connector', id: 'link', fromId: 'b', toId: 'c' } },
  ]);
  const cards = Object.values(board.elements).filter(isCard);
  const definitions = getBoardProperties(board);
  const ids = (key: SortKey, direction: 'asc' | 'desc') =>
    sortCards(cards, board.elements, definitions, { key, direction }).map(card => card.id);

  it('orders numbers numerically, keeping zero and putting unset last in either direction', () => {
    expect(ids('prop:size', 'asc')).toEqual(['d', 'b', 'e', 'c', 'a']);
    expect(ids('prop:size', 'desc')).toEqual(['c', 'e', 'b', 'd', 'a']);
  });

  it('sorts text naturally with empty and missing values last', () => {
    expect(ids('prop:tag', 'asc')).toEqual(['e', 'd', 'b', 'c', 'a']);
    expect(ids('prop:tag', 'desc')).toEqual(['b', 'd', 'e', 'c', 'a']);
    expect(ids('text', 'asc')).toEqual(['b', 'c', 'd', 'e', 'a']);
    expect(ids('text', 'desc')).toEqual(['e', 'd', 'c', 'b', 'a']);
  });

  it('compares parent section titles, keeping unassigned cards last', () => {
    expect(ids('section', 'asc')).toEqual(['d', 'b', 'c', 'e', 'a']);
    expect(ids('section', 'desc')).toEqual(['b', 'd', 'c', 'e', 'a']);
  });

  it('defaults to z-index then id and never changes the source order, geometry, parents or connectors', () => {
    const original = structuredClone({ cards, elements: board.elements });
    expect(sortCards(cards, board.elements, definitions, null).map(card => card.id)).toEqual(['d', 'b', 'c', 'e', 'a']);
    ids('prop:size', 'desc');
    expect({ cards, elements: board.elements }).toEqual(original);
  });
});
