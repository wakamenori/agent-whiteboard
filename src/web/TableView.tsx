import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { getElement, isCard, type CardElement, type PropertyDefinition } from '../shared';
import { palette } from './canvas/geometry';
import { Icon } from './icons';
import { AddProperty, createDefinitions, editKey, PropertyInput } from './PropertyEditor';
import type { Session } from './session';
import { sectionTitle, sortCards, type CardSort, type SortKey } from './tableUtils';

function CardText(props: { session: Session; card: CardElement }) {
  const [draft, setDraft] = createSignal<string>();
  function save() {
    const text = draft();
    if (text !== undefined && text !== props.card.text) {
      props.session.commit([{ op: 'update', id: props.card.id, patch: { text } }]);
    }
    setDraft(undefined);
  }
  return <div class="card-cell">
    <span class="card-dot" style={{ background: palette[props.card.color].fill }} />
    <span class="muted">{props.card.type === 'sticky' ? 'Sticky' : 'Shape'}</span>
    <textarea rows={1} aria-label="Card text" placeholder="Untitled" value={draft() ?? props.card.text}
      onInput={event => setDraft(event.currentTarget.value)} onBlur={save}
      onKeyDown={event => editKey(event, () => setDraft(undefined))} />
  </div>;
}

export function TableView(props: { session: Session }) {
  const { session } = props;
  const elements = () => session.board()!.elements;
  const definitions = createDefinitions(session);
  const [sort, setSort] = createSignal<CardSort | null>(null);
  const ids = createMemo(() => sortCards(Object.values(elements()).filter(isCard), elements(), definitions(), sort())
    .map(card => card.id));

  onMount(() => {
    function undo(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      if (event.target instanceof Element && event.target.closest('input,textarea,select,dialog')) return;
      event.preventDefault();
      session.travel(event.shiftKey);
    }
    window.addEventListener('keydown', undo);
    onCleanup(() => window.removeEventListener('keydown', undo));
  });

  function Header(column: { field: SortKey; label: string; property?: PropertyDefinition }) {
    const direction = () => sort()?.key === column.field ? sort()?.direction : undefined;
    function cycle() {
      setSort(direction() === 'desc' ? null : { key: column.field, direction: direction() ? 'desc' : 'asc' });
    }
    return <th scope="col" aria-sort={direction() === 'asc' ? 'ascending' : direction() === 'desc' ? 'descending' : 'none'}>
      <div class="column-label">
        <button onClick={cycle} aria-label={'Sort by ' + column.label} title={column.label}>
          <Show when={column.property}>{property =>
            <span class="type-hint">{property().type === 'number' ? '#' : 'Aa'}</span>
          }</Show>
          <span>{column.label}</span>
          <Show when={direction()}><b>{direction() === 'asc' ? '↑' : '↓'}</b></Show>
        </button>
        <Show when={column.property}>{property =>
          <button class="danger" title="Delete property and its values" aria-label={'Delete ' + column.label}
            onClick={() => {
              if (direction()) setSort(null);
              session.commit([{ op: 'deleteProperty', id: property().id }]);
            }}><Icon name="close" size={15} /></button>
        }</Show>
      </div>
    </th>;
  }

  return <div class="table-view">
    <table aria-label="Board cards">
      <thead><tr>
        <Header field="text" label="Card" />
        <Header field="section" label="Section" />
        <For each={definitions()}>{property =>
          <Header field={`prop:${property.id}`} label={property.name} property={property} />
        }</For>
        <th><AddProperty session={session} /></th>
      </tr></thead>
      <tbody>
        <For each={ids()}>{id => {
          const item = createMemo(() => {
            const el = getElement(elements(), id);
            return el && isCard(el) ? el : undefined;
          });
          const select = () => {
            if (session.selection().length !== 1 || session.selection()[0] !== id) session.select([id]);
          };
          return <Show when={item()}>{card =>
            <tr classList={{ selected: session.selection().includes(id) }} onClick={select} onFocusIn={select}>
              <td><CardText session={session} card={card()} /></td>
              <td class="section-cell">{sectionTitle(card(), elements()) || '—'}</td>
              <For each={definitions()}>{property =>
                <td><PropertyInput session={session} card={card()} property={property} /></td>
              }</For>
              <td />
            </tr>
          }</Show>;
        }}</For>
      </tbody>
    </table>
    <Show when={!ids().length}>
      <div class="empty"><Icon name="sticky" size={28} /><h2>No cards yet</h2>
        <p>Add a sticky note or shape on the canvas to see it here.</p>
      </div>
    </Show>
  </div>;
}
