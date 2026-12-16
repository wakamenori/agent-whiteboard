import { createSignal, For, Show } from 'solid-js';
import {
  COLOR_TOKENS, FontSizeSchema, ShapeKindSchema, type BoardElement, type ElementPatch, type ShapeKind,
} from '../../shared';
import { Icon } from '../icons';
import { palette } from './geometry';

export const shortcuts = { v: 'select', s: 'sticky', r: 'shape', t: 'text', f: 'section', c: 'connector' } as const;
export type Tool = typeof shortcuts[keyof typeof shortcuts];
export type Layout = 'LR' | 'TB' | 'grid';

export function Toolbar(props: {
  active: Tool;
  choose: (tool: Tool) => void;
  kind: ShapeKind;
  setKind: (kind: ShapeKind) => void;
  layout: (mode: Layout) => void;
}) {
  const [picker, setPicker] = createSignal(false);
  return <div class="panel toolbar" role="toolbar" aria-label="Board tools"
    onFocusOut={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setPicker(false); }}
    onKeyDown={event => { if (event.key === 'Escape') setPicker(false); }}>
    <For each={Object.entries(shortcuts)}>{([key, tool]) => {
      const label = tool[0]!.toUpperCase() + tool.slice(1) + ' (' + key.toUpperCase() + ')';
      return <>
        <button title={label} aria-label={label} aria-pressed={props.active === tool} class={'tool tool-' + tool}
          onClick={() => { setPicker(false); props.choose(tool); }}>
          <Icon name={tool === 'shape' ? props.kind : tool} size={24}
            fill={tool === 'sticky' ? palette.yellow.fill : tool === 'shape' ? palette.blue.fill : tool === 'select' ? 'currentColor' : 'none'} />
          <kbd>{key.toUpperCase()}</kbd>
        </button>
        <Show when={tool === 'shape'}>
          <div class="picker">
            <button class="toggle" aria-label="Choose shape" title="Choose shape" aria-expanded={picker()} onClick={() => setPicker(!picker())}>
              <Icon name="down" size={14} />
            </button>
            <Show when={picker()}>
              <div class="panel options">
                <For each={ShapeKindSchema.options}>{kind =>
                  <button title={kind} aria-label={kind} aria-pressed={kind === props.kind}
                    onClick={() => { props.setKind(kind); props.choose('shape'); setPicker(false); }}>
                    <Icon name={kind} size={22} />
                  </button>
                }</For>
              </div>
            </Show>
          </div>
        </Show>
      </>;
    }}</For>
    <span class="divider" />
    <For each={['LR', 'TB', 'grid'] as const}>{mode => {
      const label = mode === 'grid' ? 'Grid' : 'Flow ' + mode;
      return <button title={label} aria-label={label} class="layout" onClick={() => props.layout(mode)}>
        <Icon name={mode} /><span>{label}</span>
      </button>;
    }}</For>
  </div>;
}

export function Properties(props: {
  items: BoardElement[];
  x: number;
  y: number;
  update: (patch: ElementPatch) => void;
  remove: () => void;
}) {
  const single = () => props.items.length === 1 ? props.items[0] : undefined;
  return <div class="panel properties" role="toolbar" aria-label="Selection properties"
    style={{ '--anchor-x': props.x + 'px', '--anchor-y': props.y + 'px' }}>
    <div class="swatch-grid">
      <For each={COLOR_TOKENS}>{token =>
        <button class="swatch" title={token} aria-label={token} aria-pressed={props.items.every(item => item.color === token)}
          style={{ '--color': palette[token].fill }} onClick={() => props.update({ color: token })} />
      }</For>
    </div>
    <Show when={single()}>{item => {
      const shape = () => { const e = item(); return e.type === 'shape' && e.shape; };
      const size = () => { const e = item(); return e.type === 'text' && e.fontSize; };
      return <>
        <Show when={shape()}>{kind =>
          <select aria-label="Shape kind" value={kind()} onChange={event => props.update({ shape: ShapeKindSchema.parse(event.currentTarget.value) })}>
            <For each={ShapeKindSchema.options}>{option => <option value={option}>{option}</option>}</For>
          </select>
        }</Show>
        <Show when={size()}>{font =>
          <select aria-label="Font size" value={font()} onChange={event => props.update({ fontSize: FontSizeSchema.parse(event.currentTarget.value) })}>
            <For each={FontSizeSchema.options}>{option => <option value={option}>{option.toUpperCase()}</option>}</For>
          </select>
        }</Show>
      </>;
    }}</Show>
    <span class="divider" />
    <button class="danger" title="Delete selection" aria-label="Delete selection" onClick={props.remove}><Icon name="trash" /></button>
  </div>;
}
