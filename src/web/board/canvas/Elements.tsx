import { createMemo, createUniqueId, For, onSettled, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
  BODY_FONT_PX,
  LABEL_FONT_PX,
  LINE_HEIGHT,
  resolveFontPx,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  SHAPE_INSCRIBE_FACTOR,
  getElement,
  isBox,
  isCard,
  isRichTextElement,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ConnectorElement,
  type ConnectorHead,
  type Point,
} from '../../../shared';
import { palette, resolveBoxVisuals, resolveConnectorStroke } from '../../drawing/palette';
import { RichTextView } from '../../drawing/RichText';
import { LabelPill, type Labels } from '../LabelEditor';
import { content } from './actions';
import { connection, type Rect } from './geometry';

export function position(rect: Rect): JSX.CSSProperties {
  return {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  };
}

function InlineEditor(props: { element: BoardElement; finish: (text?: string) => void }) {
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
      onCompositionStart={() => (composing = true)}
      onCompositionEnd={() => (composing = false)}
      onBlur={(event) => props.finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.isComposing || composing || event.keyCode === 229) return;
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
  finish: (text?: string) => void;
}) {
  return (
    <Show
      when={isRichTextElement(props.element)}
      fallback={
        <Show when={props.editing} fallback={content(props.element)}>
          <InlineEditor element={props.element} finish={props.finish} />
        </Show>
      }
    >
      <RichTextView value={isRichTextElement(props.element) ? props.element.text : ''} />
    </Show>
  );
}

interface ItemProps {
  selected: boolean;
  editing: boolean;
  finish: (text?: string) => void;
}

const DIAMOND_FILL_OPACITY = { solid: 1, soft: 0.32, none: 0 } as const;

export function Box(props: ItemProps & { element: BoxElement; labels: Labels }) {
  const item = () => props.element;
  const cardLabels = createMemo(() => {
    const e = item();
    return isCard(e) && e.labelIds ? e.labelIds.flatMap((id) => props.labels.get(id) ?? []) : [];
  });
  const shape = () => (props.element.type === 'shape' ? props.element.shape : '');
  const visuals = createMemo(() => resolveBoxVisuals(item()));
  const style = createMemo((): JSX.CSSProperties => {
    const e = item();
    const v = visuals();
    const factor = e.type === 'shape' ? SHAPE_INSCRIBE_FACTOR[e.shape] : 1;
    return {
      ...position(e),
      'z-index': props.editing ? 2147483647 : e.zIndex,
      'font-size': (e.type === 'section' ? BODY_FONT_PX : resolveFontPx(e.type, e.fontSize)) + 'px',
      'line-height': LINE_HEIGHT,
      'text-align': e.type === 'section' ? undefined : v.textAlign,
      '--fill': v.fill,
      '--ink': v.ink,
      '--border': v.border,
      '--text': v.text,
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
        {
          selected: props.selected,
          editing: props.editing,
          'editing-rich': props.editing && isRichTextElement(item()),
          'has-labels': !!cardLabels().length,
          'fill-soft': visuals().fillStyle === 'soft',
          'fill-none': visuals().fillStyle === 'none',
          'border-dashed': visuals().borderStyle === 'dashed',
          'border-none': visuals().borderStyle === 'none',
        },
      ]}
    >
      <Show when={shape() === 'diamond'}>
        <svg class="rhombus" viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon
            points="50,0 100,50 50,100 0,50"
            fill="var(--fill)"
            fill-opacity={DIAMOND_FILL_OPACITY[visuals().fillStyle]}
            stroke={visuals().borderStyle === 'none' ? 'none' : 'var(--border)'}
            stroke-dasharray={visuals().borderStyle === 'dashed' ? '6 4' : undefined}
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
      <div class={['content', { 'rich-text': isRichTextElement(item()) }]}>
        <InlineText element={item()} editing={props.editing} finish={props.finish} />
        <Show when={item().type === 'section' && !content(item()) && !props.editing}>Section</Show>
      </div>
    </div>
  );
}

type VisibleHead = Exclude<ConnectorHead, 'none'>;

const MARKER_SPECS: Record<
  VisibleHead,
  { viewBox: string; refX: number; refY: number; thin: [number, number]; thick: [number, number] }
> = {
  arrow: { viewBox: '0 0 10 10', refX: 9, refY: 5, thin: [10, 10], thick: [14, 14] },
  dot: { viewBox: '0 0 10 10', refX: 5, refY: 5, thin: [9, 9], thick: [12, 12] },
  diamond: { viewBox: '0 0 12 10', refX: 11, refY: 5, thin: [12, 10], thick: [16, 13] },
};

function ConnectorMarker(props: { id: string; kind: VisibleHead; color: string; thick: boolean }) {
  const spec = () => MARKER_SPECS[props.kind];
  const size = () => (props.thick ? spec().thick : spec().thin);
  return (
    <marker
      id={props.id}
      viewBox={spec().viewBox}
      markerWidth={size()[0]}
      markerHeight={size()[1]}
      refX={spec().refX}
      refY={spec().refY}
      orient="auto-start-reverse"
      markerUnits="userSpaceOnUse"
    >
      {props.kind === 'dot' ? (
        <circle cx="5" cy="5" r="4.5" fill={props.color} />
      ) : (
        <path
          d={props.kind === 'diamond' ? 'M1 5 6 1 11 5 6 9Z' : 'M0 0 10 5 0 10 2 5Z'}
          fill={props.color}
        />
      )}
    </marker>
  );
}

export function Edge(
  props: ItemProps & { element: ConnectorElement; elements: BoardElements; labelPos?: Point },
) {
  const edge = () => props.element;
  const route = createMemo(() => connection(props.elements, edge()));
  const markerPrefix = 'head-' + createUniqueId();
  const stroke = () => (props.selected ? '#7044ee' : palette[edge().color].ink);
  const strokeSpec = createMemo(() => resolveConnectorStroke(edge(), props.selected));
  const usedHeads = createMemo((): VisibleHead[] => {
    const heads = new Set<VisibleHead>();
    if (edge().startHead !== 'none') heads.add(edge().startHead as VisibleHead);
    if (edge().endHead !== 'none') heads.add(edge().endHead as VisibleHead);
    return [...heads];
  });
  const markerUrl = (head: ConnectorHead) =>
    head === 'none' ? undefined : `url(#${markerPrefix}-${head})`;
  return (
    <Show when={route()}>
      {(line) => (
        <>
          <svg data-id={edge().id} class="wire" style={{ 'z-index': edge().zIndex }}>
            <Show when={usedHeads().length}>
              <defs>
                <For each={usedHeads()}>
                  {(head) => (
                    <ConnectorMarker
                      id={`${markerPrefix}-${head}`}
                      kind={head}
                      color={stroke()}
                      thick={edge().strokeWidth === 'thick'}
                    />
                  )}
                </For>
              </defs>
            </Show>
            <path
              d={line().path}
              stroke={stroke()}
              stroke-width={strokeSpec().width}
              stroke-dasharray={strokeSpec().dashArray}
              marker-start={markerUrl(edge().startHead)}
              marker-end={markerUrl(edge().endHead)}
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
  id: string;
  visible: () => BoardElements;
  labels: () => Labels;
  selection: () => string[];
  editingId: () => string | undefined;
  labelPositions: () => Record<string, Point>;
  finish: (value?: string) => void;
}) {
  const element = createMemo(() => getElement(props.visible(), props.id));
  const box = () => {
    const el = element();
    return el && isBox(el) ? el : undefined;
  };
  const edge = () => {
    const el = element();
    return el?.type === 'connector' ? el : undefined;
  };
  const selected = () => props.selection().includes(props.id);
  const editing = () => props.editingId() === props.id;
  return (
    <>
      <Show when={box()}>
        {(item) => (
          <Box
            element={item()}
            labels={props.labels()}
            selected={selected()}
            editing={editing()}
            finish={props.finish}
          />
        )}
      </Show>
      <Show when={edge()}>
        {(item) => (
          <Edge
            element={item()}
            elements={props.visible()}
            labelPos={props.labelPositions()[props.id]}
            selected={selected()}
            editing={editing()}
            finish={props.finish}
          />
        )}
      </Show>
    </>
  );
}

export function GhostWire(props: {
  line: () => { path: string; end: Point };
  snapped: () => boolean;
}) {
  return (
    <svg class="wire ghost">
      <defs>
        <marker
          id="ghost-arrow"
          markerWidth="10"
          markerHeight="10"
          refX="9"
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
      <Show when={props.snapped()}>
        <circle
          cx={props.line().end.x}
          cy={props.line().end.y}
          r="5"
          fill="#6945ed"
          stroke="white"
          stroke-width="2"
        />
      </Show>
    </svg>
  );
}

const LINK_HANDLES = [
  ['n', 'top'],
  ['e', 'right'],
  ['s', 'bottom'],
  ['w', 'left'],
] as const;

export function SelectionHandles(props: { rect: () => Rect }) {
  return (
    <div class="handles" style={position(props.rect())}>
      <For each={['n', 'e', 's', 'w']}>
        {(edge) => <span class={`edge edge-${edge}`} data-handle={edge} />}
      </For>
      <For each={['nw', 'ne', 'se', 'sw']}>
        {(corner) => <span class={corner} data-handle={corner} />}
      </For>
      <For each={LINK_HANDLES}>
        {([key, side]) => (
          <span class={`link-${key}`} data-handle="link" data-side={side} title="Drag to connect" />
        )}
      </For>
    </div>
  );
}

export function CanvasOverlays(props: {
  snapRect: () => Rect | undefined;
  handleRect: () => Rect | undefined;
  marquee: () => Rect | undefined;
  showEmptyHint: () => boolean;
}) {
  return (
    <>
      <Show when={props.snapRect()}>
        {(rect) => <div class="snap-ring" style={position(rect())} />}
      </Show>
      <Show when={props.handleRect()}>{(rect) => <SelectionHandles rect={rect} />}</Show>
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
