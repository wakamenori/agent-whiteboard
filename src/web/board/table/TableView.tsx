import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import {
  getBoardLabels,
  getElement,
  getSectionTitle,
  isCard,
  plainText,
  type BoardDocument,
  type CardElement,
  type PropertyDefinition,
} from '../../../shared';
import { palette } from '../../drawing/palette';
import { editKey } from '../../ui/editKey';
import { Icon } from '../../ui/icons';
import {
  CardLabelPicker,
  createLabels,
  LabelManager,
  LabelPill,
  type Labels,
} from '../LabelEditor';
import { AddProperty, createDefinitions, PropertyInput } from '../PropertyEditor';
import type { Session } from '../session';
import {
  filterCardsByLabels,
  sortCards,
  type CardSort,
  type LabelFilter,
  type SortKey,
} from './tableUtils';

function CardText(props: { session: Session; card: CardElement }) {
  const [draft, setDraft] = createSignal<string>();
  function save() {
    const text = draft();
    if (text !== undefined && text !== plainText(props.card.text)) {
      props.session.commit([{ op: 'update', id: props.card.id, patch: { text } }]);
    }
    setDraft(undefined);
  }
  return (
    <div class="card-cell">
      <span class="card-dot" style={{ background: palette[props.card.color].fill }} />
      <span class="muted">{props.card.type === 'sticky' ? 'Sticky' : 'Shape'}</span>
      <textarea
        rows={1}
        aria-label="Card text"
        placeholder="Untitled"
        value={draft() ?? plainText(props.card.text)}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onBlur={save}
        onKeyDown={(event) => editKey(event, () => setDraft(undefined))}
      />
    </div>
  );
}

function LabelCell(props: { session: Session; card: CardElement; labels: Labels }) {
  const [open, setOpen] = createSignal(false);
  return (
    <td
      class="label-cell"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false);
      }}
    >
      <div class="cell-labels">
        <For each={props.card.labelIds}>
          {(id) => (
            <Show when={props.labels.get(id)}>
              {(label) => (
                <LabelPill
                  label={label()}
                  onRemove={() =>
                    props.session.commit([
                      { op: 'update', id: props.card.id, patch: { removeLabelIds: [id] } },
                    ])
                  }
                />
              )}
            </Show>
          )}
        </For>
        <button
          class="add-label"
          aria-label="Add labels"
          title="Add labels"
          aria-expanded={open() ? 'true' : 'false'}
          onClick={() => setOpen(!open())}
        >
          <Icon name={open() ? 'minus' : 'plus'} size={15} />
        </button>
      </div>
      <Show when={open()}>
        <CardLabelPicker session={props.session} card={props.card} labels={props.labels} />
      </Show>
    </td>
  );
}

export function createLabelFilter(labels: () => ReadonlyMap<string, unknown>) {
  const [filter, setFilter] = createSignal<LabelFilter>((prev = []) => {
    const valid = labels();
    if (prev === 'unlabeled') return prev;
    const remaining = prev.filter((id) => valid.has(id));
    return remaining.length === prev.length ? prev : remaining;
  });
  // Keep the derived signal eagerly pruned across intermediate flushes even when unsubscribed.
  createEffect(
    () => filter(),
    () => {},
  );
  function toggle(id: string) {
    const selected = filter();
    if (selected === 'unlabeled') setFilter([id]);
    else
      setFilter(selected.includes(id) ? selected.filter((key) => key !== id) : [...selected, id]);
  }
  return { filter, setFilter, toggle };
}

function SortableHeader(props: {
  field: SortKey;
  label: string;
  property?: PropertyDefinition;
  sort: () => CardSort | null;
  setSort: (next: CardSort | null) => void;
  session: Session;
}) {
  const direction = () => (props.sort()?.key === props.field ? props.sort()?.direction : undefined);
  function cycle() {
    props.setSort(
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
              onClick={() => {
                if (direction()) props.setSort(null);
                props.session.commit([{ op: 'deleteProperty', id: property().id }]);
              }}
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
  filter: () => LabelFilter;
  setFilter: (next: LabelFilter) => void;
  toggle: (id: string) => void;
  session: Session;
}) {
  return (
    <>
      <div class="label-filters" role="group" aria-label="Filter by label">
        <button
          aria-pressed={!props.filter().length ? 'true' : 'false'}
          onClick={() => props.setFilter([])}
        >
          All <span>{props.cardsCount()}</span>
        </button>
        <For each={[...props.labels().keys()]}>
          {(id) => (
            <LabelPill
              label={props.labels().get(id)!}
              count={props.counts().byId.get(id) ?? 0}
              active={props.filter() !== 'unlabeled' && props.filter().includes(id)}
              onToggle={() => props.toggle(id)}
            />
          )}
        </For>
        <button
          aria-pressed={props.filter() === 'unlabeled' ? 'true' : 'false'}
          onClick={() => props.setFilter(props.filter() === 'unlabeled' ? [] : 'unlabeled')}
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

export function TableView(props: { board: () => BoardDocument; session: Session }) {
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
  const { filter, setFilter, toggle } = createLabelFilter(labels);
  const [sort, setSort] = createSignal<CardSort | null>(null);
  const ids = createMemo(() =>
    sortCards(
      filterCardsByLabels(cards(), filter()),
      elements(),
      definitions(),
      sort(),
      getBoardLabels(props.board()),
    ).map((card) => card.id),
  );

  return (
    <div class="table-view">
      <LabelFilterBar
        cardsCount={() => cards().length}
        labels={labels}
        counts={counts}
        filter={filter}
        setFilter={setFilter}
        toggle={toggle}
        session={props.session}
      />
      <table aria-label="Board cards">
        <thead>
          <tr>
            <SortableHeader
              field="text"
              label="Card"
              sort={sort}
              setSort={setSort}
              session={props.session}
            />
            <SortableHeader
              field="section"
              label="Section"
              sort={sort}
              setSort={setSort}
              session={props.session}
            />
            <SortableHeader
              field="labels"
              label="Labels"
              sort={sort}
              setSort={setSort}
              session={props.session}
            />
            <For each={definitions()}>
              {(property) => (
                <SortableHeader
                  field={`prop:${property.id}`}
                  label={property.name}
                  property={property}
                  sort={sort}
                  setSort={setSort}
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
              const select = () => {
                if (props.session.selection().length !== 1 || props.session.selection()[0] !== id)
                  props.session.select([id]);
              };
              return (
                <Show when={item()}>
                  {(card) => (
                    <tr
                      class={{ selected: props.session.selection().includes(id) }}
                      onClick={select}
                      onFocusIn={select}
                    >
                      <td>
                        <CardText session={props.session} card={card()} />
                      </td>
                      <td class="section-cell">{getSectionTitle(card(), elements()) || '—'}</td>
                      <LabelCell session={props.session} card={card()} labels={labels()} />
                      <For each={definitions()}>
                        {(property) => (
                          <td>
                            <PropertyInput
                              session={props.session}
                              card={card()}
                              property={property}
                            />
                          </td>
                        )}
                      </For>
                      <td />
                    </tr>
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
            <button onClick={() => setFilter([])}>Clear filter</button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
