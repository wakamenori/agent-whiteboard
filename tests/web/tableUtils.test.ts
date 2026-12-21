import { createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it, onTestFinished } from 'vitest';
import { applyOperations, createBoardDocument, getBoardProperties, isCard } from '../../src/shared';
import { parsePropertyInput } from '../../src/web/board/state/card';
import type { PropertyDefinition } from '../../src/shared';
import { createTableState, pruneTableState } from '../../src/web/board/table/tableState';
import {
  anchorRowIndex,
  filterCardsByLabels,
  pruneLabelFilter,
  pruneSort,
  sortCards,
  toggleLabelFilter,
  type SortKey,
} from '../../src/web/board/table/tableUtils';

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
});

describe('table label filter', () => {
  it('toggles labels and leaves the unlabeled view for the chosen label', () => {
    expect(toggleLabelFilter([], 'bug')).toEqual(['bug']);
    expect(toggleLabelFilter(['bug', 'urgent'], 'bug')).toEqual(['urgent']);
    expect(toggleLabelFilter('unlabeled', 'bug')).toEqual(['bug']);
  });

  it('drops deleted labels and keeps the same filter when nothing was deleted', () => {
    const labels = new Map([['urgent', {}]]);
    const filter = ['urgent'];
    expect(pruneLabelFilter(['bug', 'urgent'], labels)).toEqual(['urgent']);
    expect(pruneLabelFilter(filter, labels)).toBe(filter);
    expect(pruneLabelFilter('unlabeled', new Map())).toBe('unlabeled');
  });
});

describe('table state', () => {
  const size: PropertyDefinition = { id: 'size', name: 'Size', type: 'number' };

  function mount() {
    const [labels, setLabels] = createSignal<ReadonlyMap<string, unknown>>(
      new Map([
        ['bug', {}],
        ['urgent', {}],
      ]),
    );
    const [definitions, setDefinitions] = createSignal<PropertyDefinition[]>([size]);
    const state = createRoot((dispose) => {
      onTestFinished(dispose);
      const created = createTableState();
      pruneTableState(created, labels, definitions);
      return created;
    });
    flush();
    return { state, setLabels, setDefinitions };
  }

  it('starts unfiltered, unsorted and unscrolled', () => {
    const { state } = mount();
    expect([state.filter(), state.sort(), state.anchor()]).toEqual([[], null, null]);
  });

  it('never resurrects a filter for a label whose deletion was undone', () => {
    const { state, setLabels } = mount();
    state.setFilter(['bug', 'urgent']);
    flush();
    setLabels(new Map([['urgent', {}]]));
    flush();
    expect(state.filter()).toEqual(['urgent']);
    setLabels(
      new Map([
        ['bug', {}],
        ['urgent', {}],
      ]),
    );
    flush();
    expect(state.filter()).toEqual(['urgent']);
    setLabels(new Map([['bug', {}]]));
    flush();
    expect(state.filter()).toEqual([]);
  });

  it('keeps the unlabeled view across label deletions', () => {
    const { state, setLabels } = mount();
    state.setFilter('unlabeled');
    flush();
    setLabels(new Map());
    flush();
    expect(state.filter()).toBe('unlabeled');
  });

  it('clears a sort on a deleted property and keeps it cleared after undo', () => {
    const { state, setDefinitions } = mount();
    state.setSort({ key: 'prop:size', direction: 'desc' });
    flush();
    setDefinitions([]);
    flush();
    expect(state.sort()).toBeNull();
    setDefinitions([size]);
    flush();
    expect(state.sort()).toBeNull();
  });

  it('keeps sorts on built-in columns and on properties that still exist', () => {
    expect(pruneSort({ key: 'text', direction: 'asc' }, [])).toEqual({
      key: 'text',
      direction: 'asc',
    });
    expect(pruneSort({ key: 'prop:size', direction: 'asc' }, [size])).toEqual({
      key: 'prop:size',
      direction: 'asc',
    });
    expect(pruneSort(null, [size])).toBeNull();
  });
});

describe('table scroll anchor', () => {
  const { board } = applyOperations(createBoardDocument({ title: 'Test' }), [
    { op: 'defineLabel', label: { id: 'todo', name: 'Todo', color: 'blue' } },
    { op: 'defineProperty', property: { id: 'effort', name: 'Effort', type: 'number' } },
    {
      op: 'upsert',
      element: { type: 'sticky', id: 'first', text: 'Same', zIndex: 1, labelIds: ['todo'] },
    },
    {
      op: 'upsert',
      element: {
        type: 'sticky',
        id: 'second',
        text: 'Same',
        zIndex: 2,
        labelIds: ['todo'],
        properties: { effort: 3 },
      },
    },
    {
      op: 'upsert',
      element: {
        type: 'shape',
        id: 'third',
        text: 'Other',
        zIndex: 3,
        labelIds: ['todo'],
        properties: { effort: 1 },
      },
    },
    { op: 'upsert', element: { type: 'sticky', id: 'loose', text: 'Same', zIndex: 4 } },
  ]);
  const definitions = getBoardProperties(board);
  const visible = (elements = board.elements) =>
    sortCards(
      filterCardsByLabels(Object.values(elements).filter(isCard), ['todo']),
      elements,
      definitions,
      { key: 'prop:effort', direction: 'asc' },
    ).map((card) => card.id);
  const anchor = { id: 'second', index: 1, offset: -12, left: 40 };

  it('restores to the anchored card by id, not by its duplicate name', () => {
    expect(visible()).toEqual(['third', 'second', 'first']);
    expect(anchorRowIndex(anchor, visible())).toBe(1);
    expect(anchorRowIndex({ ...anchor, id: 'first', index: 2 }, visible())).toBe(2);
  });

  it('follows the anchored card when other rows move or disappear', () => {
    const { board: edited } = applyOperations(board, [
      { op: 'update', id: 'third', patch: { properties: { effort: 9 } } },
    ]);
    expect(visible(edited.elements)).toEqual(['second', 'third', 'first']);
    expect(anchorRowIndex(anchor, visible(edited.elements))).toBe(0);
  });

  it('lands on the row that took the place of a vanished anchor instead of another same-named card', () => {
    const { board: edited } = applyOperations(board, [{ op: 'delete', id: 'second' }]);
    const ids = visible(edited.elements);
    expect(ids).toEqual(['third', 'first']);
    expect(anchorRowIndex(anchor, ids)).toBe(1);
    expect(anchorRowIndex({ ...anchor, index: 5 }, ids)).toBe(1);
    expect(anchorRowIndex(anchor, [])).toBe(-1);
  });

  it('drops the anchored card from the restored rows once its label is removed', () => {
    const { board: edited } = applyOperations(board, [
      { op: 'update', id: 'second', patch: { removeLabelIds: ['todo'] } },
    ]);
    expect(anchorRowIndex(anchor, visible(edited.elements))).toBe(1);
    expect(visible(edited.elements)[1]).toBe('first');
  });
});
