import { createSignal, For, Show } from 'solid-js';
import type { CardElement, PropertyDefinition } from '../../../shared';
import { palette } from '../../drawing/palette';
import { editKey } from '../../ui/editKey';
import { Icon } from '../../ui/icons';
import { CardLabelPicker, LabelPill, type Labels } from '../LabelEditor';
import { PropertyInput } from '../PropertyEditor';
import type { Session } from '../session';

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
    <textarea
      rows={1}
      aria-label="Card text"
      placeholder="Untitled"
      value={draft() ?? props.card.text}
      onInput={(event) => setDraft(event.currentTarget.value)}
      onBlur={save}
      onKeyDown={(event) => editKey(event, () => setDraft(undefined))}
    />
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

export function TableRow(props: {
  session: Session;
  card: CardElement;
  section: string | undefined;
  labels: Labels;
  definitions: PropertyDefinition[];
  onShow: () => void;
}) {
  const select = () => {
    const selection = props.session.selection();
    if (selection.length !== 1 || selection[0] !== props.card.id)
      props.session.select([props.card.id]);
  };
  return (
    <tr
      class={{ selected: props.session.selection().includes(props.card.id) }}
      onClick={select}
      onFocusIn={select}
    >
      <td>
        <div class="card-cell">
          <span class="card-dot" style={{ background: palette[props.card.color].fill }} />
          <span class="muted">{props.card.type === 'sticky' ? 'Sticky' : 'Shape'}</span>
          <CardText session={props.session} card={props.card} />
          <button
            aria-label={'Show ' + (props.card.text || 'Untitled') + ' on canvas'}
            title="Show on canvas"
            onClick={() => props.onShow()}
          >
            <Icon name="fit" size={16} />
          </button>
        </div>
      </td>
      <td class="section-cell">{props.section || '—'}</td>
      <LabelCell session={props.session} card={props.card} labels={props.labels} />
      <For each={props.definitions}>
        {(property) => (
          <td>
            <PropertyInput session={props.session} card={props.card} property={property} />
          </td>
        )}
      </For>
      <td />
    </tr>
  );
}
