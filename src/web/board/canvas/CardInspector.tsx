import { createMemo, createSignal, For, Show } from 'solid-js';
import {
  getElement,
  getSectionTitle,
  isCard,
  plainText,
  type BoardDocument,
} from '../../../shared';
import { palette } from '../../drawing/palette';
import { Icon } from '../../ui/icons';
import { CardLabelPicker, createLabels, LabelManager } from '../LabelEditor';
import { AddProperty, createDefinitions, PropertyInput } from '../PropertyEditor';
import type { Session } from '../session';

export function CardInspector(props: { board: () => BoardDocument; session: Session }) {
  const elements = () => props.board().elements;
  const definitions = createDefinitions(() => props.board());
  const labels = createLabels(() => props.board());
  const selected = createMemo(() => {
    const [id] = props.session.selection();
    const item = id && props.session.selection().length === 1 && getElement(elements(), id);
    return item && isCard(item) ? item : undefined;
  });

  return (
    <Show when={selected()?.id} keyed>
      {(_id) => {
        const card = () => selected()!;
        const [managing, setManaging] = createSignal(false);
        return (
          <aside class="panel inspector" aria-label="Card properties">
            <details open>
              <summary>
                <span
                  class="card-kind"
                  style={{
                    background: palette[card().color].fill,
                    color: palette[card().color].text,
                  }}
                >
                  {card().type === 'sticky' ? 'Sticky' : 'Shape'}
                </span>
                <strong>{plainText(card().text) || 'Untitled'}</strong>
                <Icon name="down" size={16} />
              </summary>
              <Show when={getSectionTitle(card(), elements())}>
                {(title) => (
                  <div class="inspector-section">
                    <Icon name="section" size={15} />
                    {title()}
                  </div>
                )}
              </Show>
              <div class="inspector-field">
                <div class="row">
                  <strong>Labels</strong>
                  <button
                    class="manage-labels"
                    aria-expanded={managing() ? 'true' : 'false'}
                    onClick={() => setManaging(!managing())}
                  >
                    Manage labels <Icon name="down" size={14} />
                  </button>
                </div>
                <CardLabelPicker session={props.session} card={card()} labels={labels()} />
                <Show when={managing()}>
                  <LabelManager session={props.session} labels={labels()} />
                </Show>
              </div>
              <For each={definitions()}>
                {(property) => (
                  <div class="inspector-field">
                    <div class="row">
                      <strong>{property.name}</strong>
                      <span class="muted">{property.type}</span>
                    </div>
                    <PropertyInput
                      session={props.session}
                      card={card()}
                      property={property}
                      clearable
                    />
                  </div>
                )}
              </For>
              <AddProperty session={props.session} />
            </details>
          </aside>
        );
      }}
    </Show>
  );
}
