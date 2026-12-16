import { createMemo, createSignal, For, Show } from 'solid-js';
import {
  COLOR_TOKENS,
  getBoardLabels,
  type BoardDocument,
  type CardElement,
  type ColorToken,
  type LabelDefinition,
} from '../../shared';
import { palette } from '../drawing/palette';
import { editKey } from '../ui/editKey';
import { Icon } from '../ui/icons';
import type { Session } from './session';

export type Labels = ReadonlyMap<string, LabelDefinition>;

export function createLabels(board: () => BoardDocument) {
  return createMemo(() => new Map(getBoardLabels(board()).map((label) => [label.id, label])));
}

export function LabelPill(props: {
  label: LabelDefinition;
  count?: number;
  active?: boolean;
  onToggle?: () => void;
  onRemove?: () => void;
}) {
  const color = () => palette[props.label.color];
  const pill = () => (
    <span
      class={['label-pill', { bold: !!color().bold }]}
      title={props.label.name}
      style={{
        '--label-fill': color().fill,
        '--label-ink': color().ink,
        '--label-text': color().text,
      }}
    >
      <span class="label-dot" />
      <span class="label-name">{props.label.name}</span>
      <Show when={props.count !== undefined}>
        <span class="label-count">{props.count}</span>
      </Show>
      <Show when={props.active}>
        <Icon name="check" size={12} />
      </Show>
      <Show when={props.onRemove}>
        <button type="button" aria-label={'Remove ' + props.label.name} onClick={props.onRemove}>
          ×
        </button>
      </Show>
    </span>
  );
  return props.onToggle ? (
    <button
      type="button"
      class="label-toggle"
      aria-pressed={props.active ? 'true' : 'false'}
      onClick={props.onToggle}
    >
      {pill()}
    </button>
  ) : (
    pill()
  );
}

export function CardLabelPicker(props: { session: Session; card: CardElement; labels: Labels }) {
  return (
    <div class="label-picker" role="group" aria-label="Card labels">
      <For each={[...props.labels.keys()]} fallback={<span class="muted">No labels yet</span>}>
        {(id) => {
          const active = () => props.card.labelIds?.includes(id) ?? false;
          return (
            <LabelPill
              label={props.labels.get(id)!}
              active={active()}
              onToggle={() => {
                const patch = active() ? { removeLabelIds: [id] } : { addLabelIds: [id] };
                props.session.commit([{ op: 'update', id: props.card.id, patch }]);
              }}
            />
          );
        }}
      </For>
    </div>
  );
}

function LabelColors(props: {
  name: string;
  color: ColorToken;
  choose: (color: ColorToken) => void;
}) {
  return (
    <div class="label-colors" role="group" aria-label={props.name + ' color'}>
      <For each={COLOR_TOKENS}>
        {(token) => (
          <button
            type="button"
            class="swatch"
            title={token}
            aria-label={token}
            aria-pressed={props.color === token ? 'true' : 'false'}
            style={{ '--color': palette[token].fill }}
            onClick={() => props.choose(token)}
          />
        )}
      </For>
    </div>
  );
}

export function LabelManager(props: { session: Session; labels: Labels }) {
  const [color, setColor] = createSignal<ColorToken>('blue');
  let input: HTMLInputElement | undefined;
  function add(event: SubmitEvent) {
    event.preventDefault();
    if (!input) return;
    const name = input.value.trim();
    if (name && props.session.commit([{ op: 'defineLabel', label: { name, color: color() } }])) {
      input.value = '';
      input.focus();
    }
  }

  return (
    <div class="label-manager">
      <form class="label-form" onSubmit={add}>
        <div class="row">
          <input
            ref={(el) => {
              input = el;
            }}
            required
            pattern=".*\S.*"
            aria-label="Label name"
            placeholder="New label"
          />
          <button type="submit" class="primary">
            Add
          </button>
        </div>
        <LabelColors name="New label" color={color()} choose={setColor} />
      </form>
      {/* Key by id so a board update keeps the focused input and its draft. */}
      <For each={[...props.labels.keys()]}>
        {(id) => {
          const label = () => props.labels.get(id)!;
          const [draft, setDraft] = createSignal<string>();
          function update(name: string, nextColor: ColorToken) {
            if (name && (name !== label().name || nextColor !== label().color)) {
              props.session.commit([{ op: 'defineLabel', label: { id, name, color: nextColor } }]);
            }
          }
          function rename() {
            const name = draft()?.trim();
            if (name) update(name, label().color);
            setDraft(undefined);
          }
          return (
            <div class="label-form">
              <div class="row">
                <input
                  aria-label={'Rename ' + label().name}
                  value={draft() ?? label().name}
                  onInput={(event) => setDraft(event.currentTarget.value)}
                  onBlur={rename}
                  onKeyDown={(event) => editKey(event, () => setDraft(undefined))}
                />
                <button
                  type="button"
                  class="danger"
                  title="Delete label from the board and all cards"
                  aria-label={'Delete ' + label().name}
                  onClick={() => props.session.commit([{ op: 'deleteLabel', id }])}
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
              <LabelColors
                name={label().name}
                color={label().color}
                choose={(nextColor) => update(label().name, nextColor)}
              />
            </div>
          );
        }}
      </For>
    </div>
  );
}
