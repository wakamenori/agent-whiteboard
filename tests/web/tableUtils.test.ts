import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it, onTestFinished } from 'vitest';
import { applyOperations, createBoardDocument, getBoardProperties, isCard } from '../../src/shared';
import { parsePropertyInput } from '../../src/web/board/state/card';
import { createLabelFilter } from '../../src/web/board/table/TableView';
import { filterCardsByLabels, sortCards, type SortKey } from '../../src/web/board/table/tableUtils';

describe('parsePropertyInput', () => {
  it('clears blank values and preserves non-blank text verbatim', () => {
    expect(parsePropertyInput('number', '')).toEqual({ ok: true, value: null });
    expect(parsePropertyInput('text', '   ')).toEqual({ ok: true, value: null });
    expect(parsePropertyInput('text', '  hello  world ')).toEqual({
      ok: true,
      value: '  hello  world ',
    });
  });

  it.each(['0', '-1.5', '0.75', ' 12.5 '])('parses %s as a number', (raw) => {
    expect(parsePropertyInput('number', raw)).toEqual({ ok: true, value: Number(raw) });
  });

  it.each(['abc', 'NaN', 'Infinity', '1e999', '12px', '0xff'])('rejects %s', (raw) => {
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
    {
      op: 'upsert',
      element: {
        type: 'shape',
        id: 'b',
        text: 'B',
        zIndex: 2,
        sectionId: 'one',
        properties: { size: 0, tag: 'tag 10' },
      },
    },
    {
      op: 'upsert',
      element: { type: 'sticky', id: 'c', text: 'C', zIndex: 2, properties: { size: 10, tag: '' } },
    },
    {
      op: 'upsert',
      element: {
        type: 'sticky',
        id: 'd',
        text: 'D',
        zIndex: 1,
        sectionId: 'two',
        properties: { size: -2, tag: 'Tag 2' },
      },
    },
    {
      op: 'upsert',
      element: {
        type: 'sticky',
        id: 'e',
        text: 'E',
        zIndex: 3,
        properties: { size: 0.5, tag: 'Alpha' },
      },
    },
    {
      op: 'upsert',
      element: {
        type: 'connector',
        id: 'link',
        start: { kind: 'box', id: 'b' },
        end: { kind: 'box', id: 'c' },
      },
    },
  ]);
  const cards = Object.values(board.elements).filter(isCard);
  const definitions = getBoardProperties(board);
  const ids = (key: SortKey, direction: 'asc' | 'desc') =>
    sortCards(cards, board.elements, definitions, { key, direction }).map((card) => card.id);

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
    expect(sortCards(cards, board.elements, definitions, null).map((card) => card.id)).toEqual([
      'd',
      'b',
      'c',
      'e',
      'a',
    ]);
    ids('prop:size', 'desc');
    expect({ cards, elements: board.elements }).toEqual(original);
  });
});

describe('table labels', () => {
  const { board } = applyOperations(createBoardDocument({ title: 'Test' }), [
    { op: 'defineLabel', label: { id: 'z', name: 'Apple', color: 'blue' } },
    { op: 'defineLabel', label: { id: 'a', name: 'Pear', color: 'green' } },
    { op: 'defineLabel', label: { id: 'b', name: 'Kiwi', color: 'pink' } },
    { op: 'upsert', element: { type: 'shape', id: 'none' } },
    { op: 'upsert', element: { type: 'sticky', id: 'pear', text: '', labelIds: ['a'] } },
    { op: 'upsert', element: { type: 'shape', id: 'both', labelIds: ['z', 'a'] } },
    { op: 'upsert', element: { type: 'shape', id: 'apple', labelIds: ['z'] } },
    { op: 'upsert', element: { type: 'shape', id: 'kiwi', labelIds: ['b'] } },
  ]);
  const cards = Object.values(board.elements).filter(isCard);

  it('shows all cards or only unlabeled cards, including on empty boards', () => {
    expect(filterCardsByLabels(cards, [])).toEqual(cards);
    expect(filterCardsByLabels(cards, 'unlabeled').map((card) => card.id)).toEqual(['none']);
    expect(filterCardsByLabels([], [])).toEqual([]);
    expect(filterCardsByLabels([], 'unlabeled')).toEqual([]);
    expect(filterCardsByLabels([], ['z'])).toEqual([]);
  });

  it('matches any selected label once and keeps the original order', () => {
    expect(filterCardsByLabels(cards, ['z']).map((card) => card.id)).toEqual(['both', 'apple']);
    expect(filterCardsByLabels(cards, ['a', 'z']).map((card) => card.id)).toEqual([
      'pear',
      'both',
      'apple',
    ]);
  });

  it('sorts by joined display names with unlabeled cards last in either direction', () => {
    const ids = (direction: 'asc' | 'desc') =>
      sortCards(cards, board.elements, [], { key: 'labels', direction }, board.labels).map(
        (card) => card.id,
      );
    expect(ids('asc')).toEqual(['apple', 'both', 'kiwi', 'pear', 'none']);
    expect(ids('desc')).toEqual(['pear', 'kiwi', 'both', 'apple', 'none']);
  });

  it('prunes deleted labels permanently from createLabelFilter so undoing label deletion does not resurrect stale filters', () => {
    let setLabels!: (next: Map<string, unknown>) => void;
    let labelFilter!: ReturnType<typeof createLabelFilter>;
    let dispose!: () => void;

    createRoot((d) => {
      dispose = d;
      const [labels, writeLabels] = createSignal<Map<string, unknown>>(
        new Map([
          ['bug', { id: 'bug' }],
          ['urgent', { id: 'urgent' }],
        ]),
      );
      setLabels = writeLabels;
      labelFilter = createLabelFilter(labels);
    });
    onTestFinished(() => dispose());
    flush();

    expect(labelFilter.filter()).toEqual([]);

    // Select both 'bug' and 'urgent'
    labelFilter.toggle('bug');
    flush();
    labelFilter.toggle('urgent');
    flush();
    expect(labelFilter.filter()).toEqual(['bug', 'urgent']);

    // Delete 'bug' -> pruned to ['urgent']
    setLabels(new Map([['urgent', { id: 'urgent' }]]));
    flush();
    expect(labelFilter.filter()).toEqual(['urgent']);

    // Immediately Undo 'bug' deletion without touching filter -> stays ['urgent'], never resurrects 'bug'
    setLabels(
      new Map([
        ['bug', { id: 'bug' }],
        ['urgent', { id: 'urgent' }],
      ]),
    );
    flush();
    expect(labelFilter.filter()).toEqual(['urgent']);

    // Delete 'urgent' too -> pruned to [] ('All'), stays [] after Undo
    setLabels(new Map([['bug', { id: 'bug' }]]));
    flush();
    expect(labelFilter.filter()).toEqual([]);
    setLabels(
      new Map([
        ['bug', { id: 'bug' }],
        ['urgent', { id: 'urgent' }],
      ]),
    );
    flush();
    expect(labelFilter.filter()).toEqual([]);

    // Even WITHOUT any intermediate read of filter() between label delete and Undo, 'bug' is pruned!
    labelFilter.setFilter(['bug', 'urgent']);
    flush();
    setLabels(new Map([['urgent', { id: 'urgent' }]]));
    flush();
    setLabels(
      new Map([
        ['bug', { id: 'bug' }],
        ['urgent', { id: 'urgent' }],
      ]),
    );
    flush();
    expect(labelFilter.filter()).toEqual(['urgent']);

    // 'unlabeled' mode survives label deletions and toggles cleanly to a single label
    labelFilter.setFilter('unlabeled');
    flush();
    setLabels(new Map([['bug', { id: 'bug' }]]));
    flush();
    expect(labelFilter.filter()).toBe('unlabeled');
    labelFilter.toggle('bug');
    flush();
    expect(labelFilter.filter()).toEqual(['bug']);
  });
});
