import { dashPattern } from '../../drawing/previewGeometry';
import { createMemo, createUniqueId, For, onSettled, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
  BODY_FONT_PX,
  LABEL_FONT_PX,
  LINE_HEIGHT,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  SHAPE_INSCRIBE_FACTOR,
  TEXT_FONT_PX,
  getElement,
  isBox,
  isCard,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type Point,
} from '../../../shared';
import { palette } from '../../drawing/palette';
import { LabelPill, type Labels } from '../LabelEditor';
import type { Side } from './quick';
import { content } from './actions';
import { connection, type Rect } from './geometry';

export function position(rect: Rect): JSX.CSSProperties {
  return {
    left: rect.x + 'px',
    top: rect.y + 'px',
    width: rect.width + 'px',
    height: rect.height + 'px',
  };
}

function InlineEditor(props: {
  element: BoardElement;
  finish: (text?: string, advance?: boolean) => void;
}) {
  let composing = false;
  let input!: HTMLTextAreaElement;
  onSettled(() => {
    input.focus({ preventScroll: true });
    input.select();
  });
  return (
    <textarea
      ref={(el) => {
        input = el;
        el.value = content(props.element);
      }}
      aria-label={props.element.type === 'section' ? 'Section title' : 'Edit ' + props.element.type}
      placeholder={props.element.type === 'connector' ? 'Label' : 'Type here…'}
      onCompositionStart={() => {
        composing = true;
      }}
      onCompositionEnd={() => {
        composing = false;
      }}
      onBlur={(event) => props.finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.isComposing || composing || event.keyCode === 229) return;
        if (
          event.key === 'Enter' &&
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey &&
          isCard(props.element)
        ) {
          event.preventDefault();
          if (!event.repeat) props.finish(event.currentTarget.value, true);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          props.finish();
        } else if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function InlineText(props: {
  element: BoardElement;
  editing: boolean;
  finish: (text?: string, advance?: boolean) => void;
}) {
  return (
    <Show when={props.editing} fallback={content(props.element)}>
      <InlineEditor element={props.element} finish={props.finish} />
    </Show>
  );
}

interface ItemProps {
  selected: boolean;
  editing: boolean;
  finish: (text?: string, advance?: boolean) => void;
}

export function Box(props: ItemProps & { element: BoxElement; labels: Labels }) {
  const item = () => props.element;
  const cardLabels = createMemo(() => {
    const e = item();
    return isCard(e) && e.labelIds ? e.labelIds.flatMap((id) => props.labels.get(id) ?? []) : [];
  });
  const shape = () => {
    const e = item();
    return e.type === 'shape' ? e.shape : '';
  };
  const style = createMemo((): JSX.CSSProperties => {
    const e = item();
    const { fill, ink, text } = palette[e.color];
    const factor = e.type === 'shape' ? SHAPE_INSCRIBE_FACTOR[e.shape] : 1;
    return {
      ...position(e),
      'z-index': props.editing ? 2147483647 : e.zIndex,
      'font-size': (e.type === 'text' ? TEXT_FONT_PX[e.fontSize] : BODY_FONT_PX) + 'px',
      'line-height': LINE_HEIGHT,
      '--fill': fill,
      '--ink': ink,
      '--text': text,
      '--inset': 100 / factor + '%',
      '--header': SECTION_HEADER_HEIGHT + 'px',
      '--gutter': SECTION_PADDING + 'px',
    };
  });
  return (
    <div
      data-id={item().id}
      style={style()}
      class={[
        'box',
        item().type,
        shape() || false,
        { selected: props.selected, editing: props.editing, 'has-labels': !!cardLabels().length },
      ]}
    >
      <Show when={shape() === 'diamond'}>
        <svg class="rhombus" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon
            points="50,0 100,50 50,100 0,50"
            fill="var(--fill)"
            stroke="var(--ink)"
            vector-effect="non-scaling-stroke"
            stroke-width="2"
          />
        </svg>
      </Show>
      <Show when={cardLabels().length}>
        <div class="card-labels">
          <For each={cardLabels()}>{(label) => <LabelPill label={label} />}</For>
        </div>
      </Show>
      <div class="content">
        <InlineText element={item()} editing={props.editing} finish={props.finish} />
        <Show when={item().type === 'section' && !content(item()) && !props.editing}>Section</Show>
      </div>
    </div>
  );
}

export function Edge(
  props: ItemProps & {
    element: ConnectorElement;
    zoom: number;
    elements: BoardElements;
    labelPos?: Point;
  },
) {
  const edge = () => props.element;
  const route = createMemo(() => connection(props.elements, edge()));
  const markerId = 'arrow-' + createUniqueId();
  const marker = 'url(#' + markerId + ')';
  const stroke = () => palette[edge().color].ink;
  return (
    <Show when={route()}>
      {(line) => (
        <>
          <svg
            data-id={edge().id}
            class={['wire', { selected: props.selected }]}
            style={{ 'z-index': edge().zIndex }}
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                markerWidth={10 / Math.min(1, props.zoom)}
                markerHeight={10 / Math.min(1, props.zoom)}
                refX="10"
                refY="5"
                orient="auto-start-reverse"
                markerUnits="userSpaceOnUse"
              >
                <path d="M0 0 10 5 0 10 2 5Z" fill={stroke()} />
              </marker>
            </defs>
            <path
              d={line().path}
              stroke={stroke()}
              stroke-width={edge().strokeWidth ?? 2}
              stroke-dasharray={dashPattern(edge())}
              stroke-linecap="round"
              marker-start={edge().startHead === 'arrow' ? marker : undefined}
              marker-end={edge().endHead === 'arrow' ? marker : undefined}
            />
            <path
              class="hit"
              d={line().path}
              stroke="transparent"
              stroke-width="16"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <Show when={edge().label || props.editing}>
            <div
              data-id={edge().id}
              class={['edge-label', { editing: props.editing, selected: props.selected }]}
              style={{
                left: (props.labelPos ?? line().mid).x + 'px',
                top: (props.labelPos ?? line().mid).y + 'px',
                'z-index': props.editing ? 2147483647 : 100000 + edge().zIndex,
                'font-size': LABEL_FONT_PX + 'px',
                'line-height': LINE_HEIGHT,
              }}
            >
              <InlineText element={edge()} editing={props.editing} finish={props.finish} />
            </div>
          </Show>
        </>
      )}
    </Show>
  );
}

export function CanvasItem(props: {
  zoom: number;
  id: string;
  visible: () => BoardElements;
  labels: () => Labels;
  selection: () => string[];
  editingId: () => string | undefined;
  labelPositions: () => Record<string, Point>;
  finish: (value?: string, advance?: boolean) => void;
}) {
  const element = createMemo(() => getElement(props.visible(), props.id));
  const box = () => {
    const item = element();
    return item && isBox(item) ? item : undefined;
  };
  const edge = () => {
    const item = element();
    return item?.type === 'connector' ? item : undefined;
  };
  return (
    <>
      <Show when={box()}>
        {(item) => (
          <Box
            element={item()}
            labels={props.labels()}
            selected={props.selection().includes(props.id)}
            editing={props.editingId() === props.id}
            finish={props.finish}
          />
        )}
      </Show>
      <Show when={edge()}>
        {(item) => (
          <Edge
            zoom={props.zoom}
            element={item()}
            elements={props.visible()}
            labelPos={props.labelPositions()[props.id]}
            selected={props.selection().includes(props.id)}
            editing={props.editingId() === props.id}
            finish={props.finish}
          />
        )}
      </Show>
    </>
  );
}

export function GhostWire(props: {
  zoom: number;
  line: () => { path: string; end: Point };
  snapped: () => boolean;
}) {
  return (
    <svg class="wire ghost">
      <defs>
        <marker
          id="ghost-arrow"
          viewBox="0 0 10 10"
          markerWidth={10 / Math.min(1, props.zoom)}
          markerHeight={10 / Math.min(1, props.zoom)}
          refX="10"
          refY="5"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M0 0 10 5 0 10 2 5Z" fill="#6945ed" />
        </marker>
      </defs>
      <path
        d={props.line().path}
        stroke="#6945ed"
        stroke-width={props.snapped() ? 2.5 : 2}
        stroke-dasharray={props.snapped() ? undefined : '6 4'}
        marker-end="url(#ghost-arrow)"
      />
    </svg>
  );
}

export function SelectionHandles(props: {
  rect: () => Rect;
  suggest: (side?: Side) => void;
  add?: (side: Side) => void;
}) {
  return (
    <div class="handles" style={position(props.rect())}>
      <For each={['n', 'e', 's', 'w']}>
        {(edge) => <span class={`edge edge-${edge}`} data-handle={edge} />}
      </For>
      <For each={['nw', 'ne', 'se', 'sw']}>
        {(corner) => <span class={corner} data-handle={corner} />}
      </For>
      <For each={['n', 'e', 's', 'w'] as const}>
        {(side) => (
          <button
            type="button"
            class={'link-' + side}
            data-side={side}
            data-handle="link"
            title={props.add ? 'Click to add · Drag to connect' : 'Drag to connect'}
            aria-label={
              (props.add ? 'Add ' : 'Connect ') +
              { n: 'above', e: 'right', s: 'below', w: 'left' }[side]
            }
            onPointerEnter={() => props.suggest(side)}
            onPointerLeave={() => props.suggest()}
            onFocus={() => props.suggest(side)}
            onBlur={() => props.suggest()}
            onClick={(e) => {
              if (e.detail === 0) props.add?.(side);
            }}
          />
        )}
      </For>
    </div>
  );
}

export function CanvasOverlays(props: {
  snapRect: () => Rect | undefined;
  handleRect: () => Rect | undefined;
  marquee: () => Rect | undefined;
  suggest: (side?: Side) => void;
  add?: (side: Side) => void;
  showEmptyHint: () => boolean;
}) {
  return (
    <>
      <Show when={props.snapRect()}>
        {(rect) => <div class="snap-ring" style={position(rect())} />}
      </Show>
      <Show when={props.handleRect()}>
        {(rect) => <SelectionHandles rect={rect} suggest={props.suggest} add={props.add} />}
      </Show>
      <Show when={props.marquee()}>
        {(rect) => <div class="marquee" style={position(rect())} />}
      </Show>
      <Show when={props.showEmptyHint()}>
        <div class="canvas-hint">
          Choose a tool below or press <kbd>S</kbd> to add a sticky note
        </div>
      </Show>
    </>
  );
}
