import { createMemo, createSignal, onSettled, Show } from 'solid-js';
import {
  getBoardProperties,
  PropertyTypeSchema,
  propertyValue,
  type BoardDocument,
  type CardElement,
  type PropertyDefinition,
} from '../../shared';
import { editKey } from '../ui/editKey';
import { Icon } from '../ui/icons';
import { parsePropertyInput } from './state/card';
import type { Session } from './session';

// Keep editors mounted when a server echo replaces the board with equivalent definitions.
export function createDefinitions(board: () => BoardDocument) {
  return createMemo((previous: PropertyDefinition[] | undefined) => {
    const prev = previous ?? [];
    const definitions = getBoardProperties(board());
    return definitions.map(
      (p) => prev.find((old) => old.id === p.id && old.name === p.name && old.type === p.type) ?? p,
    );
  });
}

export function PropertyInput(props: {
  session: Session;
  card: CardElement;
  property: PropertyDefinition;
  clearable?: boolean;
}) {
  const value = () => propertyValue(props.card, props.property.id);
  const [draft, setDraft] = createSignal<string>();
  const [error, setError] = createSignal('');

  function reset() {
    setDraft(undefined);
    setError('');
  }
  function save(raw: string | undefined) {
    if (raw === undefined) return;
    const parsed = parsePropertyInput(props.property.type, raw);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (parsed.value !== (value() ?? null)) {
      props.session.commit([
        {
          op: 'update',
          id: props.card.id,
          patch: { properties: { [props.property.id]: parsed.value } },
        },
      ]);
    }
    reset();
  }

  return (
    <div class="property-input">
      <input
        type="text"
        inputmode={props.property.type === 'number' ? 'decimal' : 'text'}
        aria-label={props.property.name}
        placeholder="—"
        value={draft() ?? String(value() ?? '')}
        aria-invalid={error() ? 'true' : undefined}
        onInput={(event) => {
          setDraft(event.currentTarget.value);
          setError('');
        }}
        onBlur={() => save(draft())}
        onKeyDown={(event) => editKey(event, reset)}
      />
      <Show when={props.clearable && value() !== undefined}>
        <button
          aria-label={'Clear ' + props.property.name}
          title="Clear value"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => save('')}
        >
          <Icon name="close" size={14} />
        </button>
      </Show>
      <Show when={error()}>
        <small role="alert">{error()}</small>
      </Show>
    </div>
  );
}

export function AddProperty(props: { session: Session }) {
  const [open, setOpen] = createSignal(false);
  let nameInput: HTMLInputElement | undefined;
  let typeSelect: HTMLSelectElement | undefined;
  function save(event: SubmitEvent) {
    event.preventDefault();
    if (!nameInput || !typeSelect) return;
    const property = {
      name: nameInput.value.trim(),
      type: PropertyTypeSchema.parse(typeSelect.value),
    };
    if (property.name && props.session.commit([{ op: 'defineProperty', property }])) setOpen(false);
  }
  return (
    <Show
      when={open()}
      fallback={
        <button class="add-property" onClick={() => setOpen(true)}>
          <Icon name="plus" size={16} />
          Add property
        </button>
      }
    >
      {(_open) => {
        onSettled(() => nameInput?.focus());
        return (
          <form
            class="new-property"
            onSubmit={save}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.isComposing) {
                event.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <input
              ref={(el) => {
                nameInput = el;
              }}
              required
              pattern=".*\S.*"
              aria-label="Property name"
              placeholder="Property name"
            />
            <select
              ref={(el) => {
                typeSelect = el;
              }}
              aria-label="Property type"
            >
              <option value="text">Text</option>
              <option value="number">Number</option>
            </select>
            <button type="submit" class="primary">
              Add
            </button>
            <button type="button" aria-label="Cancel" onClick={() => setOpen(false)}>
              <Icon name="close" size={15} />
            </button>
          </form>
        );
      }}
    </Show>
  );
}
