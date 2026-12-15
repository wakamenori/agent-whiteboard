import { createMemo, For, Show } from 'solid-js';
import { getElement, isCard } from '../../shared';
import { Icon } from '../icons';
import { AddProperty, createDefinitions, PropertyInput } from '../PropertyEditor';
import type { Session } from '../session';
import { sectionTitle } from '../tableUtils';
import { palette } from './geometry';

export function CardInspector(props: { session: Session }) {
  const { session } = props;
  const elements = () => session.board()!.elements;
  const definitions = createDefinitions(session);
  const selected = createMemo(() => {
    const [id] = session.selection();
    const item = id && session.selection().length === 1 && getElement(elements(), id);
    return item && isCard(item) ? item : undefined;
  });

  return <Show when={selected()?.id} keyed>{_id => {
    const card = () => selected()!;
    return <aside class="panel inspector" aria-label="Card properties">
      <details open>
        <summary>
          <span class="card-kind" style={{ background: palette[card().color].fill }}>
            {card().type === 'sticky' ? 'Sticky' : 'Shape'}
          </span>
          <strong>{card().text || 'Untitled'}</strong>
          <Icon name="down" size={16} />
        </summary>
        <Show when={sectionTitle(card(), elements())}>{title =>
          <div class="inspector-section"><Icon name="section" size={15} />{title()}</div>
        }</Show>
        <For each={definitions()}>{property =>
          <div class="inspector-field">
            <div class="row"><strong>{property.name}</strong><span class="muted">{property.type}</span></div>
            <PropertyInput session={session} card={card()} property={property} clearable />
          </div>
        }</For>
        <AddProperty session={session} />
      </details>
    </aside>;
  }}</Show>;
}
