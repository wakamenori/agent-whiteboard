import { createMemo, createUniqueId, onMount, Show, type JSX } from 'solid-js';
import {
  BODY_FONT_PX, LABEL_FONT_PX, LINE_HEIGHT, SECTION_HEADER_HEIGHT, SECTION_PADDING, TEXT_FONT_PX,
  type BoardElement, type BoardElements, type BoxElement, type ConnectorElement, type Point,
} from '../../shared';
import { connection, palette, type Rect } from './geometry';

export function position(rect: Rect): JSX.CSSProperties {
  return { left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px' };
}

export function content(element: BoardElement) {
  return element.type === 'section' ? element.title : element.type === 'connector' ? element.label ?? '' : element.text;
}

function InlineText(props: {
  element: BoardElement;
  editing: boolean;
  finish: (text?: string) => void;
}) {
  let composing = false;
  function editor(input: HTMLTextAreaElement) {
    input.value = content(props.element);
    onMount(() => {
      input.focus({ preventScroll: true });
      input.select();
    });
  }
  return <Show when={props.editing} fallback={content(props.element)}>
    <textarea ref={editor} aria-label={props.element.type === 'section' ? 'Section title' : 'Edit ' + props.element.type}
      placeholder={props.element.type === 'connector' ? 'Label' : 'Type here…'}
      onCompositionStart={() => { composing = true; }}
      onCompositionEnd={() => { composing = false; }}
      onBlur={event => props.finish(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.isComposing || composing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          props.finish();
        } else if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }} />
  </Show>;
}

interface ItemProps {
  selected: boolean;
  editing: boolean;
  finish: (text?: string) => void;
}

export function Box(props: ItemProps & { element: BoxElement }) {
  const item = () => props.element;
  const shape = () => {
    const e = item();
    return e.type === 'shape' ? e.shape : '';
  };
  const style = createMemo((): JSX.CSSProperties => {
    const e = item();
    const { fill, ink } = palette[e.color];
    const factor = shape() === 'diamond' ? 2 : shape() === 'ellipse' ? Math.SQRT2 : 1;
    return {
      ...position(e), 'z-index': props.editing ? 2147483647 : e.zIndex,
      'font-size': (e.type === 'text' ? TEXT_FONT_PX[e.fontSize] : BODY_FONT_PX) + 'px',
      'line-height': LINE_HEIGHT, '--fill': fill, '--ink': ink,
      '--inset': 100 / factor + '%',
      '--header': SECTION_HEADER_HEIGHT + 'px', '--gutter': SECTION_PADDING + 'px',
    };
  });
  return <div data-id={item().id} class={`box ${item().type} ${shape()}`} style={style()}
    classList={{ selected: props.selected, editing: props.editing }}>
    <Show when={shape() === 'diamond'}>
      <svg class="rhombus" viewBox="0 0 100 100" preserveAspectRatio="none">
        <polygon points="50,0 100,50 50,100 0,50" fill="var(--fill)" stroke="var(--ink)" vector-effect="non-scaling-stroke" stroke-width="2" />
      </svg>
    </Show>
    <div class="content">
      <InlineText element={item()} editing={props.editing} finish={props.finish} />
      <Show when={item().type === 'section' && !content(item()) && !props.editing}>Section</Show>
    </div>
  </div>;
}

export function Edge(props: ItemProps & { element: ConnectorElement; elements: BoardElements; labelPos?: Point }) {
  const edge = () => props.element;
  const route = createMemo(() => connection(props.elements, edge()));
  const markerId = 'arrow-' + createUniqueId();
  const marker = 'url(#' + markerId + ')';
  const stroke = () => props.selected ? '#7044ee' : palette[edge().color].ink;
  const labelPoint = () => props.labelPos ?? route()?.mid;
  return <Show when={route()}>{line => <>
    <svg data-id={edge().id} class="wire" style={{ 'z-index': edge().zIndex }}>
      <defs>
        <marker id={markerId} markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <path d="M0 0 10 5 0 10 2 5Z" fill={stroke()} />
        </marker>
      </defs>
      <path d={line().path} stroke={stroke()} stroke-width={props.selected ? 3 : 2}
        marker-start={edge().startHead === 'arrow' ? marker : undefined}
        marker-end={edge().endHead === 'arrow' ? marker : undefined} />
      <path class="hit" d={line().path} stroke="transparent" stroke-width="16" vector-effect="non-scaling-stroke" />
    </svg>
    <Show when={edge().label || props.editing}>
      <div data-id={edge().id} class="edge-label" classList={{ editing: props.editing, selected: props.selected }}
        style={{
          left: (labelPoint()?.x ?? line().mid.x) + 'px',
          top: (labelPoint()?.y ?? line().mid.y) + 'px',
          'z-index': props.editing ? 2147483647 : 100000 + edge().zIndex,
          'font-size': LABEL_FONT_PX + 'px',
          'line-height': LINE_HEIGHT,
        }}>
        <InlineText element={edge()} editing={props.editing} finish={props.finish} />
      </div>
    </Show>
  </>}</Show>;
}
