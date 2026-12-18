import { createSignal, For, Show } from 'solid-js';
import {
  COLOR_TOKENS,
  type Point,
  isBox,
  type ColorToken,
  FontSizeSchema,
  ShapeKindSchema,
  type BoardElement,
  type ElementPatch,
  type ShapeKind,
} from '../../../shared';
import { LineTools } from './LineTools';
import { AgentRequest } from './AgentRequest';
import { palette } from '../../drawing/palette';
import { Icon } from '../../ui/icons';
import type { Layout } from './actions';
import { SHAPE_KEYS, TOOL_KEYS, TOOLS, type Tool } from './shortcuts';

function Organize(props: {
  layout: (mode: Layout) => void;
  scope: 'selection' | 'section' | 'board';
  wrap?: () => void;
}) {
  const label = () =>
    ({ selection: 'Organize', section: 'Arrange contents', board: 'Arrange top level' })[
      props.scope
    ];
  return (
    <>
      <button class="layout" title={label()} aria-label={label()} popovertarget="arrangement">
        <Icon name="grid" />
        <span>{props.scope === 'board' ? 'Arrange' : label()}</span>
        <Icon name="down" size={13} />
      </button>
      <div id="arrangement" class="panel floating-menu" popover="auto">
        <small>{label()}</small>
        <For each={['grid', 'LR', 'TB'] as const}>
          {(mode) => (
            <button
              popovertarget="arrangement"
              popovertargetaction="hide"
              onClick={() => props.layout(mode)}
            >
              <Icon name={mode} />
              {{ grid: 'Tidy up', LR: 'Flow left to right', TB: 'Flow top to bottom' }[mode]}
            </button>
          )}
        </For>
        <Show when={props.wrap}>
          <button
            popovertarget="arrangement"
            popovertargetaction="hide"
            onClick={() => props.wrap?.()}
          >
            <Icon name="section" />
            Wrap in section
          </button>
        </Show>
      </div>
    </>
  );
}

export function Toolbar(props: {
  stickyColor: ColorToken;
  showLayout: boolean;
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
                      ? palette[props.stickyColor].fill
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
      <Show when={props.showLayout}>
        <span class="divider" />
        <Organize scope="board" layout={props.layout} />
      </Show>
    </div>
  );
}

export function Properties(props: {
  items: BoardElement[];
  panel?: Point;
  editLabel: () => void;
  boardId: string;
  layout: (mode: Layout) => void;
  wrap: () => void;
  locked: boolean;
  toggleLock: () => void;
  bottom: number;
  x: number;
  y: number;
  update: (patch: ElementPatch) => void;
  remove: () => void;
}) {
  const color = () =>
    props.items.every((item) => item.color === props.items[0]?.color)
      ? props.items[0]?.color
      : undefined;
  const single = () => (props.items.length === 1 ? props.items[0] : undefined);
  const line = () => {
    const item = single();
    return item?.type === 'connector' ? item : undefined;
  };
  const section = () => single()?.type === 'section';
  return (
    <div
      class={[
        'panel properties',
        {
          'line-panel': !!props.panel,
          below:
            !props.panel &&
            props.y < (innerWidth <= 720 ? 178 : 132) &&
            props.bottom < innerHeight - 185,
        },
      ]}
      role="toolbar"
      aria-label="Selection properties"
      style={{
        left: props.panel ? props.panel.x + 'px' : undefined,
        top: props.panel ? props.panel.y + 'px' : undefined,
        '--anchor-x': props.x + 'px',
        '--anchor-y': props.y + 'px',
        '--selection-bottom': props.bottom + 'px',
      }}
    >
      <button title="Change color" aria-label="Change color" popovertarget="colors">
        <span
          class="current-color"
          style={{ background: palette[color() ?? 'white'].fill }}
          data-mixed={!color()}
        />
        <Icon name="down" size={12} />
      </button>
      <div id="colors" popover="auto" class="panel floating-menu swatch-grid">
        <For each={COLOR_TOKENS}>
          {(token) => (
            <button
              class="swatch"
              popovertarget="colors"
              popovertargetaction="hide"
              title={token}
              aria-label={token}
              aria-pressed={props.items.every((item) => item.color === token) ? 'true' : 'false'}
              style={{ '--color': palette[token].fill }}
              onClick={() => props.update({ color: token })}
            />
          )}
        </For>
      </div>
      <Show when={line()}>
        {(item) => <LineTools line={item()} update={props.update} editLabel={props.editLabel} />}
      </Show>
      <Show when={single()}>
        {(item) => {
          const shape = () => {
            const e = item();
            return e.type === 'shape' && e.shape;
          };
          const size = () => {
            const e = item();
            return e.type === 'text' && e.fontSize;
          };
          return (
            <>
              <Show when={shape()}>
                {(kind) => (
                  <select
                    aria-label="Shape kind"
                    value={kind()}
                    onChange={(event) =>
                      props.update({ shape: ShapeKindSchema.parse(event.currentTarget.value) })
                    }
                  >
                    <For each={ShapeKindSchema.options}>
                      {(option) => <option value={option}>{option}</option>}
                    </For>
                  </select>
                )}
              </Show>
              <Show when={size()}>
                {(font) => (
                  <select
                    aria-label="Font size"
                    value={font()}
                    onChange={(event) =>
                      props.update({ fontSize: FontSizeSchema.parse(event.currentTarget.value) })
                    }
                  >
                    <For each={FontSizeSchema.options}>
                      {(option) => <option value={option}>{option.toUpperCase()}</option>}
                    </For>
                  </select>
                )}
              </Show>
            </>
          );
        }}
      </Show>
      <Show when={section() || props.items.filter(isBox).length >= 2}>
        <Organize
          layout={props.layout}
          scope={section() ? 'section' : 'selection'}
          wrap={section() ? undefined : props.wrap}
        />
      </Show>
      <Show when={section()}>
        <button
          aria-pressed={props.locked ? 'true' : 'false'}
          onClick={props.toggleLock}
          title="Prevent moving this frame in this tab"
        >
          {props.locked ? 'Unlock background' : 'Lock background'}
        </button>
      </Show>
      <span class="divider" />
      <AgentRequest boardId={props.boardId} ids={props.items.map((item) => item.id)} />
      <button
        class="danger"
        title={section() ? 'Remove frame and keep contents' : 'Delete selection'}
        aria-label={section() ? 'Remove frame' : 'Delete selection'}
        onClick={props.remove}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
}
