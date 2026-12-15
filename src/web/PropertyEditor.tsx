import { createMemo, createSignal, onMount, Show } from 'solid-js';
import { getBoardProperties, PropertyTypeSchema, type CardElement, type PropertyDefinition } from '../shared';
import { Icon } from './icons';
import type { Session } from './session';
import { parsePropertyInput, propertyValue } from './tableUtils';

// Keep editors mounted when a server echo replaces the board with equivalent definitions.
export function createDefinitions(session: Session) {
  return createMemo((previous: PropertyDefinition[]) => {
    const definitions = getBoardProperties(session.board()!);
    return definitions.map(p => previous.find(old => old.id === p.id && old.name === p.name && old.type === p.type) ?? p);
  }, []);
}

export function editKey(event: KeyboardEvent, cancel: () => void) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') cancel();
  else if (event.key !== 'Enter' || event.shiftKey) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).blur();
}

export function PropertyInput(props: {
  session: Session;
  card: CardElement;
  property: PropertyDefinition;
  clearable?: boolean;
}) {
  const property = props.property;
  const value = () => propertyValue(props.card, property.id);
  const [draft, setDraft] = createSignal<string>();
  const [error, setError] = createSignal('');

  function reset() {
    setDraft(undefined);
    setError('');
  }
  function save(raw: string | undefined) {
    if (raw === undefined) return;
    const parsed = parsePropertyInput(property.type, raw);
    if (!parsed.ok) return setError(parsed.error);
    if (parsed.value !== (value() ?? null)) {
      props.session.commit([{ op: 'update', id: props.card.id, patch: { properties: { [property.id]: parsed.value } } }]);
    }
    reset();
  }

  return <div class="property-input">
    <input type="text" inputMode={property.type === 'number' ? 'decimal' : 'text'} aria-label={property.name}
      placeholder="—" value={draft() ?? String(value() ?? '')} aria-invalid={!!error()}
      onInput={event => { setDraft(event.currentTarget.value); setError(''); }}
      onBlur={() => save(draft())} onKeyDown={event => editKey(event, reset)} />
    <Show when={props.clearable && value() !== undefined}>
      <button aria-label={'Clear ' + property.name} title="Clear value"
        onMouseDown={event => event.preventDefault()} onClick={() => save('')}><Icon name="close" size={14} /></button>
    </Show>
    <Show when={error()}><small role="alert">{error()}</small></Show>
  </div>;
}

export function AddProperty(props: { session: Session }) {
  const [open, setOpen] = createSignal(false);
  let name!: HTMLInputElement;
  let type!: HTMLSelectElement;
  function save(event: SubmitEvent) {
    event.preventDefault();
    const property = { name: name.value.trim(), type: PropertyTypeSchema.parse(type.value) };
    if (property.name && props.session.commit([{ op: 'defineProperty', property }])) setOpen(false);
  }
  return <Show when={open()} fallback={
    <button class="add-property" onClick={() => setOpen(true)}><Icon name="plus" size={16} />Add property</button>
  }>{_open => {
    onMount(() => name.focus());
    return <form class="new-property" onSubmit={save} onKeyDown={event => {
      if (event.key === 'Escape' && !event.isComposing) { event.stopPropagation(); setOpen(false); }
    }}>
      <input ref={name} required pattern=".*\S.*" aria-label="Property name" placeholder="Property name" />
      <select ref={type} aria-label="Property type">
        <option value="text">Text</option><option value="number">Number</option>
      </select>
      <button type="submit" class="primary">Add</button>
      <button type="button" aria-label="Cancel" onClick={() => setOpen(false)}><Icon name="close" size={15} /></button>
    </form>;
  }}</Show>;
}
