import { createEffect, createSignal } from 'solid-js';
import type { PropertyDefinition } from '../../../shared';
import {
  pruneLabelFilter,
  pruneSort,
  type CardSort,
  type LabelFilter,
  type ScrollAnchor,
} from './tableUtils';

export function createTableState() {
  const [filter, setFilter] = createSignal<LabelFilter>([]);
  const [sort, setSort] = createSignal<CardSort | null>(null);
  const [anchor, setAnchor] = createSignal<ScrollAnchor | null>(null);
  return { filter, setFilter, sort, setSort, anchor, setAnchor };
}

export type TableState = ReturnType<typeof createTableState>;

export function pruneTableState(
  state: TableState,
  labels: () => ReadonlyMap<string, unknown>,
  definitions: () => PropertyDefinition[],
) {
  createEffect(
    () => ({
      filter: pruneLabelFilter(state.filter(), labels()),
      sort: pruneSort(state.sort(), definitions()),
    }),
    (next) => {
      state.setFilter(next.filter);
      state.setSort(next.sort);
    },
  );
}
