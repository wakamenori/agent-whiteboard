import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  getBoardLabels,
  getElement,
  getSectionTitle,
  isCard,
  type BoardDocument,
  type PropertyDefinition,
} from '../../../shared';
import { Icon } from '../../ui/icons';
import { createLabels, LabelManager, LabelPill, type Labels } from '../LabelEditor';
import { AddProperty, createDefinitions } from '../PropertyEditor';
import type { Session } from '../session';
import { TableRow } from './TableRow';
import {
  anchorRowIndex,
  filterCardsByLabels,
  pruneLabelFilter,
  pruneSort,
  sortCards,
  toggleLabelFilter,
  type CardSort,
  type LabelFilter,
  type ScrollAnchor,
  type SortKey,
} from './tableUtils';

/** Filter, sort and scroll position the Table restores while its board stays open. */
export function createTableState() {
  const [filter, setFilter] = createSignal<LabelFilter>([]);
  const [sort, setSort] = createSignal<CardSort | null>(null);
  const [anchor, setAnchor] = createSignal<ScrollAnchor | null>(null);
  return { filter, setFilter, sort, setSort, anchor, setAnchor };
}

export type TableState = ReturnType<typeof createTableState>;

// Prune eagerly so undoing a label or property deletion never resurrects a stale filter or sort.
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

function firstRowBelow(rows: HTMLCollectionOf<HTMLTableRowElement>, top: number) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const bottom = rows.item(middle)?.getBoundingClientRect().bottom ?? top;
    if (bottom > top) high = middle;
    else low = middle + 1;
  }
  return low;
}

// Rows render in `ids` order, so a row's index is also its card's index.
function readScrollAnchor(scroller: HTMLElement, ids: string[]): ScrollAnchor | undefined {
  const table = scroller.querySelector('table');
  const rows = table?.tBodies[0]?.rows;
  if (!table || !rows?.length) return undefined;
  const top = scroller.getBoundingClientRect().top;
  const header = table.tHead?.offsetHeight ?? 0;
  const index = Math.min(firstRowBelow(rows, top + header), rows.length - 1);
  const id = ids[index];
  const row = rows.item(index);
  if (id === undefined || !row) return undefined;
  const offset = row.getBoundingClientRect().top - top;
  return { id, index, offset, left: scroller.scrollLeft };
}

function restoreScroll(scroller: HTMLElement, anchor: ScrollAnchor, ids: string[]) {
  scroller.scrollLeft = anchor.left;
  const row = scroller.querySelector('tbody')?.rows.item(anchorRowIndex(anchor, ids));
  if (!row) return;
  const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop += offset - anchor.offset;
}

function SortableHeader(props: {
  field: SortKey;
  label: string;
  property?: PropertyDefinition;
  state: TableState;
  session: Session;
}) {
  const direction = () =>
    props.state.sort()?.key === props.field ? props.state.sort()?.direction : undefined;
  function cycle() {
    props.state.setSort(
      direction() === 'desc' ? null : { key: props.field, direction: direction() ? 'desc' : 'asc' },
    );
  }
  return (
    <th
      scope="col"
      aria-sort={
        direction() === 'asc' ? 'ascending' : direction() === 'desc' ? 'descending' : 'none'
      }
    >
      <div class="column-label">
        <button onClick={cycle} aria-label={'Sort by ' + props.label} title={props.label}>
          <Show when={props.property}>
            {(property) => (
              <span class="type-hint">{property().type === 'number' ? '#' : 'Aa'}</span>
            )}
          </Show>
          <span>{props.label}</span>
          <Show when={direction()}>
            <b>{direction() === 'asc' ? '↑' : '↓'}</b>
          </Show>
        </button>
        <Show when={props.property}>
          {(property) => (
            <button
              class="danger"
              title="Delete property and its values"
              aria-label={'Delete ' + props.label}
              onClick={() => props.session.commit([{ op: 'deleteProperty', id: property().id }])}
            >
              <Icon name="close" size={15} />
            </button>
          )}
        </Show>
      </div>
    </th>
  );
}

function LabelFilterBar(props: {
  cardsCount: () => number;
  labels: () => Labels;
  counts: () => { byId: Map<string, number>; unlabeled: number };
  state: TableState;
  session: Session;
}) {
  const filter = () => props.state.filter();
  return (
    <>
      <div class="label-filters" role="group" aria-label="Filter by label">
        <button
          aria-pressed={!filter().length ? 'true' : 'false'}
          onClick={() => props.state.setFilter([])}
        >
          All <span>{props.cardsCount()}</span>
        </button>
        <For each={[...props.labels().keys()]}>
          {(id) => (
            <LabelPill
              label={props.labels().get(id)!}
              count={props.counts().byId.get(id) ?? 0}
              active={filter() !== 'unlabeled' && filter().includes(id)}
              onToggle={() => props.state.setFilter(toggleLabelFilter(filter(), id))}
            />
          )}
        </For>
        <button
          aria-pressed={filter() === 'unlabeled' ? 'true' : 'false'}
          onClick={() => props.state.setFilter(filter() === 'unlabeled' ? [] : 'unlabeled')}
        >
          No label <span>{props.counts().unlabeled}</span>
        </button>
        <button class="manage-labels" popovertarget="board-labels" title="Manage labels">
          Labels <Icon name="down" size={14} />
        </button>
      </div>
      <div id="board-labels" popover="auto" class="label-popover">
        <div class="row">
          <strong>Manage labels</strong>
          <button popovertarget="board-labels" popovertargetaction="hide" aria-label="Close">
            <Icon name="close" size={16} />
          </button>
        </div>
        <LabelManager session={props.session} labels={props.labels()} />
      </div>
    </>
  );
}

export function TableView(props: {
  board: () => BoardDocument;
  session: Session;
  state: TableState;
  showOnCanvas: (id: string) => void;
}) {
  const elements = () => props.board().elements;
  const definitions = createDefinitions(() => props.board());
  const labels = createLabels(() => props.board());
  const cards = createMemo(() => Object.values(elements()).filter(isCard));
  const counts = createMemo(() => {
    const byId = new Map<string, number>();
    let unlabeled = 0;
    for (const card of cards()) {
      if (!card.labelIds?.length) unlabeled++;
      for (const id of card.labelIds ?? []) byId.set(id, (byId.get(id) ?? 0) + 1);
    }
    return { byId, unlabeled };
  });
  pruneTableState(props.state, labels, definitions);
  const ids = createMemo(() =>
    sortCards(
      filterCardsByLabels(cards(), props.state.filter()),
      elements(),
      definitions(),
      props.state.sort(),
      getBoardLabels(props.board()),
    ).map((card) => card.id),
  );
  let scroller: HTMLDivElement | undefined;
  function remember() {
    const anchor = scroller && readScrollAnchor(scroller, ids());
    if (anchor) props.state.setAnchor(anchor);
  }
  onSettled(() => {
    const anchor = props.state.anchor();
    if (scroller && anchor) restoreScroll(scroller, anchor, ids());
  });
  function show(id: string) {
    // Leaving would discard a rejected property value, so keep its error in view instead.
    const invalid = scroller?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (invalid) {
      invalid.focus();
      return;
    }
    remember();
    props.showOnCanvas(id);
  }

  return (
    <div
      class="table-view"
      ref={(el) => {
        scroller = el;
      }}
      onScroll={remember}
    >
      <LabelFilterBar
        cardsCount={() => cards().length}
        labels={labels}
        counts={counts}
        state={props.state}
        session={props.session}
      />
      <table aria-label="Board cards">
        <thead>
          <tr>
            <SortableHeader field="text" label="Card" state={props.state} session={props.session} />
            <SortableHeader
              field="section"
              label="Section"
              state={props.state}
              session={props.session}
            />
            <SortableHeader
              field="labels"
              label="Labels"
              state={props.state}
              session={props.session}
            />
            <For each={definitions()}>
              {(property) => (
                <SortableHeader
                  field={`prop:${property.id}`}
                  label={property.name}
                  property={property}
                  state={props.state}
                  session={props.session}
                />
              )}
            </For>
            <th>
              <AddProperty session={props.session} />
            </th>
          </tr>
        </thead>
        <tbody>
          <For each={ids()}>
            {(id) => {
              const item = createMemo(() => {
                const el = getElement(elements(), id);
                return el && isCard(el) ? el : undefined;
              });
              return (
                <Show when={item()}>
                  {(card) => (
                    <TableRow
                      session={props.session}
                      card={card()}
                      section={getSectionTitle(card(), elements())}
                      labels={labels()}
                      definitions={definitions()}
                      onShow={() => show(id)}
                    />
                  )}
                </Show>
              );
            }}
          </For>
        </tbody>
      </table>
      <Show when={!ids().length}>
        <div class="empty">
          <Icon name="sticky" size={28} />
          <Show
            when={cards().length}
            fallback={
              <>
                <h2>No cards yet</h2>
                <p>Add a sticky note or shape on the canvas to see it here.</p>
              </>
            }
          >
            <h2>No matching cards</h2>
            <button onClick={() => props.state.setFilter([])}>Clear filter</button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
