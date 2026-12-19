import { createSignal, For, Show } from 'solid-js';
import {
  BorderStyleSchema,
  COLOR_TOKENS,
  ConnectorHeadSchema,
  ConnectorRoutingSchema,
  FillStyleSchema,
  FontSizeSchema,
  isRichTextElement,
  ShapeKindSchema,
  StrokeStyleSchema,
  StrokeWidthSchema,
  TextAlignSchema,
  type BoardElement,
  type ConnectorElement,
  type ElementPatch,
  type RichTextElement,
  type ShapeElement,
  type ShapeKind,
} from '../../../shared';
import { palette } from '../../drawing/palette';
import { Icon } from '../../ui/icons';
import type { Layout } from './actions';
import { SHAPE_KEYS, TOOL_KEYS, TOOLS, type Tool } from './shortcuts';

export function Toolbar(props: {
  active: Tool;
  choose: (tool: Tool) => void;
  kind: ShapeKind;
  setKind: (kind: ShapeKind) => void;
  layout: (mode: Layout) => void;
}) {
  const [picker, setPicker] = createSignal(false);
  return (
    <div
      class="panel toolbar"
      role="toolbar"
      aria-label="Board tools"
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setPicker(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setPicker(false);
      }}
    >
      <For each={TOOLS}>
        {(tool) => {
          const label = tool[0]!.toUpperCase() + tool.slice(1) + ' (' + TOOL_KEYS[tool] + ')';
          return (
            <>
              <button
                title={label}
                aria-label={label}
                aria-pressed={props.active === tool ? 'true' : 'false'}
                class={'tool tool-' + tool}
                onClick={() => {
                  setPicker(false);
                  props.choose(tool);
                }}
              >
                <Icon
                  name={tool === 'shape' ? props.kind : tool}
                  size={24}
                  fill={
                    tool === 'sticky'
                      ? palette.yellow.fill
                      : tool === 'shape'
                        ? palette.blue.fill
                        : tool === 'select'
                          ? 'currentColor'
                          : 'none'
                  }
                />
                <kbd>{TOOL_KEYS[tool]}</kbd>
              </button>
              <Show when={tool === 'shape'}>
                <div class="picker">
                  <button
                    class="toggle"
                    aria-label="Choose shape"
                    title="Choose shape"
                    aria-expanded={picker() ? 'true' : 'false'}
                    onClick={() => setPicker(!picker())}
                  >
                    <Icon name="down" size={14} />
                  </button>
                  <Show when={picker()}>
                    <div class="panel options">
                      <For each={ShapeKindSchema.options}>
                        {(kind) => (
                          <button
                            title={SHAPE_KEYS[kind] ? `${kind} (${SHAPE_KEYS[kind]})` : kind}
                            aria-label={kind}
                            aria-pressed={kind === props.kind ? 'true' : 'false'}
                            onClick={() => {
                              props.setKind(kind);
                              props.choose('shape');
                              setPicker(false);
                            }}
                          >
                            <Icon name={kind} size={22} />
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>
            </>
          );
        }}
      </For>
      <span class="divider" />
      <For each={['LR', 'TB', 'grid'] as const}>
        {(mode) => {
          const label = mode === 'grid' ? 'Grid' : 'Flow ' + mode;
          return (
            <button
              title={label}
              aria-label={label}
              class="layout"
              onClick={() => props.layout(mode)}
            >
              <Icon name={mode} />
              <span>{label}</span>
            </button>
          );
        }}
      </For>
    </div>
  );
}

function supportsColor(item: BoardElement): boolean {
  switch (item.type) {
    case 'sticky':
    case 'shape':
    case 'text':
    case 'section':
    case 'connector':
      return true;
  }
}

function isConnector(item: BoardElement): item is ConnectorElement {
  return item.type === 'connector';
}

function isShape(item: BoardElement): item is ShapeElement {
  return item.type === 'shape';
}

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

function ConnectorControls(props: {
  sample: ConnectorElement;
  update: (patch: ElementPatch) => void;
}) {
  return (
    <>
      <OptionSelect
        label="Connector routing"
        value={props.sample.routing}
        options={ConnectorRoutingSchema.options}
        parse={(v) => ConnectorRoutingSchema.parse(v)}
        onChange={(routing) => props.update({ routing })}
      />
      <OptionSelect
        label="Stroke style"
        value={props.sample.strokeStyle}
        options={StrokeStyleSchema.options}
        parse={(v) => StrokeStyleSchema.parse(v)}
        onChange={(strokeStyle) => props.update({ strokeStyle })}
      />
      <OptionSelect
        label="Stroke width"
        value={props.sample.strokeWidth}
        options={StrokeWidthSchema.options}
        parse={(v) => StrokeWidthSchema.parse(v)}
        onChange={(strokeWidth) => props.update({ strokeWidth })}
      />
      <OptionSelect
        label="Start head"
        value={props.sample.startHead}
        options={ConnectorHeadSchema.options}
        parse={(v) => ConnectorHeadSchema.parse(v)}
        format={(head) => 'Start: ' + head}
        onChange={(startHead) => props.update({ startHead })}
      />
      <OptionSelect
        label="End head"
        value={props.sample.endHead}
        options={ConnectorHeadSchema.options}
        parse={(v) => ConnectorHeadSchema.parse(v)}
        format={(head) => 'End: ' + head}
        onChange={(endHead) => props.update({ endHead })}
      />
    </>
  );
}

function ShapeControls(props: { sample: ShapeElement; update: (patch: ElementPatch) => void }) {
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

function TextStyleControls(props: {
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

export function Properties(props: {
  items: BoardElement[];
  x: number;
  y: number;
  update: (patch: ElementPatch) => void;
  remove: () => void;
}) {
  const canColor = () => props.items.length > 0 && props.items.every(supportsColor);
  const connectorSample = () => {
    const first = props.items[0];
    return first && isConnector(first) && props.items.every(isConnector) ? first : undefined;
  };
  const shapeSample = () => {
    const first = props.items[0];
    return first && isShape(first) && props.items.every(isShape) ? first : undefined;
  };
  const textStyleSample = () => {
    const first = props.items[0];
    return first && isRichTextElement(first) && props.items.every(isRichTextElement)
      ? first
      : undefined;
  };
  return (
    <div
      class="panel properties"
      role="toolbar"
      aria-label="Selection properties"
      style={{ '--anchor-x': props.x + 'px', '--anchor-y': props.y + 'px' }}
    >
      <Show when={canColor()}>
        <div class="swatch-grid">
          <For each={COLOR_TOKENS}>
            {(token) => (
              <button
                class="swatch"
                title={token}
                aria-label={token}
                aria-pressed={props.items.every((item) => item.color === token) ? 'true' : 'false'}
                style={{ '--color': palette[token].fill }}
                onClick={() => props.update({ color: token })}
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={connectorSample()}>
        {(sample) => <ConnectorControls sample={sample()} update={props.update} />}
      </Show>
      <Show when={shapeSample()}>
        {(sample) => <ShapeControls sample={sample()} update={props.update} />}
      </Show>
      <Show when={textStyleSample()}>
        {(sample) => <TextStyleControls sample={sample()} update={props.update} />}
      </Show>
      <span class="divider" />
      <button
        class="danger"
        title="Delete selection"
        aria-label="Delete selection"
        onClick={props.remove}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
}
