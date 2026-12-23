import { createEffect, createSignal, For, Show } from 'solid-js';
import {
  BorderStyleSchema,
  ConnectorHeadSchema,
  ConnectorRoutingSchema,
  defaultImageSize,
  FillStyleSchema,
  FontSizeSchema,
  ShapeKindSchema,
  StrokeStyleSchema,
  TextAlignSchema,
  type ConnectorElement,
  type ElementPatch,
  type ImageElement,
  type RichTextElement,
  type ShapeElement,
} from '../../../shared';
import { resolveConnectorStroke } from '../../drawing/palette';
import { Icon } from '../../ui/icons';

function OptionSelect<T extends string>(props: {
  label: string;
  value: T;
  options: readonly T[];
  parse: (raw: string) => T;
  format?: (option: T) => string;
  onChange: (value: T) => void;
}) {
  return (
    <select
      aria-label={props.label}
      title={props.label}
      value={props.value}
      onChange={(event) => props.onChange(props.parse(event.currentTarget.value))}
    >
      <For each={props.options}>
        {(option) => <option value={option}>{props.format ? props.format(option) : option}</option>}
      </For>
    </select>
  );
}

export function LineTools(props: {
  line: ConnectorElement;
  update: (patch: ElementPatch) => void;
  editLabel?: () => void;
}) {
  const spec = () => resolveConnectorStroke(props.line);
  return (
    <>
      <button
        title="Line style and weight"
        aria-label="Line style and weight"
        popovertarget="line-style"
      >
        <svg width="30" height="16" aria-hidden="true">
          <path
            d="M3 8 H27"
            stroke="currentColor"
            stroke-width={spec().width}
            stroke-linecap="round"
            stroke-dasharray={spec().dashArray}
          />
        </svg>
        <Icon name="down" size={12} />
      </button>
      <div id="line-style" popover="auto" class="panel floating-menu line-options">
        <div role="group" aria-label="Line style">
          <For each={StrokeStyleSchema.options}>
            {(style) => (
              <button
                aria-pressed={(props.line.strokeStyle ?? 'solid') === style ? 'true' : 'false'}
                onClick={() => props.update({ strokeStyle: style })}
              >
                {style}
              </button>
            )}
          </For>
        </div>
        <div role="group" aria-label="Line weight">
          <For each={[1, 2, 4, 6]}>
            {(width) => (
              <button
                aria-pressed={spec().width === width ? 'true' : 'false'}
                onClick={() => props.update({ strokeWidth: width })}
              >
                {width} px
              </button>
            )}
          </For>
        </div>
        <OptionSelect
          label="Connector routing"
          value={props.line.routing}
          options={ConnectorRoutingSchema.options}
          parse={(v) => ConnectorRoutingSchema.parse(v)}
          onChange={(routing) => props.update({ routing })}
        />
        <OptionSelect
          label="Start head"
          value={props.line.startHead}
          options={ConnectorHeadSchema.options}
          parse={(v) => ConnectorHeadSchema.parse(v)}
          format={(head) => 'Start: ' + head}
          onChange={(startHead) => props.update({ startHead })}
        />
        <OptionSelect
          label="End head"
          value={props.line.endHead}
          options={ConnectorHeadSchema.options}
          parse={(v) => ConnectorHeadSchema.parse(v)}
          format={(head) => 'End: ' + head}
          onChange={(endHead) => props.update({ endHead })}
        />
      </div>
      <For each={['startHead', 'endHead'] as const}>
        {(key) => {
          const title = key === 'startHead' ? 'Start arrow' : 'End arrow';
          const arrow = () => props.line[key] === 'arrow';
          return (
            <button
              title={title}
              aria-label={title}
              aria-pressed={arrow() ? 'true' : 'false'}
              onClick={() => props.update({ [key]: arrow() ? 'none' : 'arrow' })}
            >
              <svg
                width="18"
                height="16"
                aria-hidden="true"
                style={{ rotate: key === 'startHead' ? '180deg' : '0deg' }}
              >
                <path
                  d="M1 8 H16 M10 2 L16 8 L10 14"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                />
              </svg>
            </button>
          );
        }}
      </For>
      <Show when={props.editLabel}>
        {' '}
        <button title="Edit label" aria-label="Edit label" onClick={props.editLabel}>
          <Icon name="text" />
        </button>
      </Show>{' '}
      <Show
        when={props.line.waypoint && (props.line.routing === 'elbow' || 'x' in props.line.waypoint)}
      >
        <button
          title="Reset path to automatic routing"
          aria-label="Reset path to automatic routing"
          onClick={() => props.update({ waypoint: null })}
        >
          Auto
        </button>
      </Show>
    </>
  );
}
export function ShapeControls(props: {
  sample: ShapeElement;
  update: (patch: ElementPatch) => void;
}) {
  return (
    <>
      <OptionSelect
        label="Shape kind"
        value={props.sample.shape}
        options={ShapeKindSchema.options}
        parse={(v) => ShapeKindSchema.parse(v)}
        onChange={(shape) => props.update({ shape })}
      />
      <OptionSelect
        label="Fill style"
        value={props.sample.fillStyle ?? 'solid'}
        options={FillStyleSchema.options}
        parse={(v) => FillStyleSchema.parse(v)}
        onChange={(fillStyle) => props.update({ fillStyle })}
      />
      <OptionSelect
        label="Border style"
        value={props.sample.borderStyle ?? 'solid'}
        options={BorderStyleSchema.options}
        parse={(v) => BorderStyleSchema.parse(v)}
        onChange={(borderStyle) => props.update({ borderStyle })}
      />
    </>
  );
}

export function TextStyleControls(props: {
  sample: RichTextElement;
  update: (patch: ElementPatch) => void;
}) {
  const defaultAlign = () => (props.sample.type === 'shape' ? 'center' : 'left');
  return (
    <>
      <OptionSelect
        label="Text alignment"
        value={props.sample.textAlign ?? defaultAlign()}
        options={TextAlignSchema.options}
        parse={(v) => TextAlignSchema.parse(v)}
        onChange={(textAlign) => props.update({ textAlign })}
      />
      <OptionSelect
        label="Font size"
        value={props.sample.fontSize ?? 'md'}
        options={FontSizeSchema.options}
        parse={(v) => FontSizeSchema.parse(v)}
        format={(option) => option.toUpperCase()}
        onChange={(fontSize) => props.update({ fontSize })}
      />
    </>
  );
}

export function ImageControls(props: {
  sample: ImageElement;
  update: (patch: ElementPatch) => void;
}) {
  const [draft, setDraft] = createSignal(props.sample.alt ?? '');
  let popoverEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  createEffect(
    () => props.sample.alt ?? '',
    (value) => {
      setDraft(value);
    },
  );
  const resetTarget = () => defaultImageSize(props.sample.naturalWidth, props.sample.naturalHeight);
  const sizeChanged = () => {
    const target = resetTarget();
    return props.sample.width !== target.width || props.sample.height !== target.height;
  };
  function save(event: SubmitEvent) {
    event.preventDefault();
    const next = draft().trim();
    if (next !== (props.sample.alt ?? '')) props.update({ alt: next });
    popoverEl?.hidePopover();
  }
  return (
    <>
      <button title="Edit alt text" aria-label="Alt text" popovertarget="image-alt">
        Alt text
      </button>
      <div
        id="image-alt"
        ref={(el) => {
          popoverEl = el;
        }}
        popover="auto"
        class="panel floating-menu alt-popover"
        onToggle={(event) => {
          if (event.newState === 'open') {
            setDraft(props.sample.alt ?? '');
            inputEl?.focus();
            inputEl?.select();
          }
        }}
      >
        <form onSubmit={save}>
          <small>Alt text</small>
          <input
            ref={(el) => {
              inputEl = el;
            }}
            type="text"
            aria-label="Image alt text"
            placeholder="Describe this image…"
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setDraft(props.sample.alt ?? '');
                popoverEl?.hidePopover();
              }
            }}
          />
          <button type="submit" class="primary">
            Save
          </button>
        </form>
      </div>
      <button
        title="Reset to original size"
        aria-label="Reset size"
        disabled={!sizeChanged()}
        onClick={() => props.update(resetTarget())}
      >
        Reset size
      </button>
    </>
  );
}
