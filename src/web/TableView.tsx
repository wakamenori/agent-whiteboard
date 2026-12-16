import { createMemo, createSignal, For, onSettled, Show } from 'solid-js';
import {
  getBoardLabels,
  getElement,
  isCard,
  type CardElement,
  type PropertyDefinition,
} from '../shared';
import { palette } from './canvas/geometry';
import { Icon } from './icons';
import { CardLabelPicker, createLabels, LabelManager, LabelPill, type Labels } from './LabelEditor';
import { AddProperty, createDefinitions, editKey, PropertyInput } from './PropertyEditor';
import type { Session } from './session';
import {
  filterCardsByLabels,
  sectionTitle,
  sortCards,
  type CardSort,
  type LabelFilter,
  type SortKey,
} from './tableUtils';

function CardText(props: { session: Session; card: CardElement }) {
  const [draft, setDraft] = createSignal<string>();
  function save() {
    const text = draft();
    if (text !== undefined && text !== props.card.text) {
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
        value={draft() ?? props.card.text}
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

export function TableView(props: { session: Session }) {
  const elements = () => props.session.board()!.elements;
  const definitions = createDefinitions(() => props.session);
  const labels = createLabels(() => props.session);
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
  const [rawFilter, setFilter] = createSignal<LabelFilter>([]);
  const filter = createMemo<LabelFilter>(() => {
    const selected = rawFilter();
    return selected === 'unlabeled' ? selected : selected.filter((id) => labels().has(id));
  });
  function toggle(id: string) {
    const selected = filter();
    if (selected === 'unlabeled') setFilter([id]);
    else
      setFilter(selected.includes(id) ? selected.filter((key) => key !== id) : [...selected, id]);
  }
  const [sort, setSort] = createSignal<CardSort | null>(null);
  const ids = createMemo(() =>
    sortCards(
      filterCardsByLabels(cards(), filter()),
      elements(),
      definitions(),
      sort(),
      getBoardLabels(props.session.board()!),
    ).map((card) => card.id),
  );

  onSettled(() => {
    function undo(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== 'z'
      )
        return;
      if (event.target instanceof Element && event.target.closest('input,textarea,select,dialog'))
        return;
      event.preventDefault();
      props.session.travel(event.shiftKey);
    }
    window.addEventListener('keydown', undo);
    return () => window.removeEventListener('keydown', undo);
  });

  function Header(column: { field: SortKey; label: string; property?: PropertyDefinition }) {
    const direction = () => (sort()?.key === column.field ? sort()?.direction : undefined);
    function cycle() {
      setSort(
        direction() === 'desc'
          ? null
          : { key: column.field, direction: direction() ? 'desc' : 'asc' },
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
          <button onClick={cycle} aria-label={'Sort by ' + column.label} title={column.label}>
            <Show when={column.property}>
              {(property) => (
                <span class="type-hint">{property().type === 'number' ? '#' : 'Aa'}</span>
              )}
            </Show>
            <span>{column.label}</span>
            <Show when={direction()}>
              <b>{direction() === 'asc' ? '↑' : '↓'}</b>
            </Show>
          </button>
          <Show when={column.property}>
            {(property) => (
              <button
                class="danger"
                title="Delete property and its values"
                aria-label={'Delete ' + column.label}
                onClick={() => {
                  if (direction()) setSort(null);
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

  return (
    <div class="table-view">
      <div class="label-filters" role="group" aria-label="Filter by label">
        <button aria-pressed={!filter().length ? 'true' : 'false'} onClick={() => setFilter([])}>
          All <span>{cards().length}</span>
        </button>
        <For each={[...labels().keys()]}>
          {(id) => (
            <LabelPill
              label={labels().get(id)!}
              count={counts().byId.get(id) ?? 0}
              active={filter() !== 'unlabeled' && filter().includes(id)}
              onToggle={() => toggle(id)}
            />
          )}
        </For>
        <button
          aria-pressed={filter() === 'unlabeled' ? 'true' : 'false'}
          onClick={() => setFilter(filter() === 'unlabeled' ? [] : 'unlabeled')}
        >
          No label <span>{counts().unlabeled}</span>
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
        <LabelManager session={props.session} labels={labels()} />
      </div>
      <table aria-label="Board cards">
        <thead>
          <tr>
            <Header field="text" label="Card" />
            <Header field="section" label="Section" />
            <Header field="labels" label="Labels" />
            <For each={definitions()}>
              {(property) => (
                <Header field={`prop:${property.id}`} label={property.name} property={property} />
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
                      <td class="section-cell">{sectionTitle(card(), elements()) || '—'}</td>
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
