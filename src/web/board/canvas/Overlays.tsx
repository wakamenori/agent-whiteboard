import { createMemo, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import {
  type AnchorSide,
  BODY_FONT_PX,
  elementPlainText,
  getElement,
  LINE_HEIGHT,
  SECTION_HEADER_HEIGHT,
  SECTION_PADDING,
  type BoardElements,
  type Point,
} from '../../../shared';
import { resolveBoxVisuals } from '../../drawing/palette';
import { Icon } from '../../ui/icons';
import { InlineEditor, position } from './Elements';
import type { Rect } from './geometry';

const MIN_SECTION_PILL_SCALE = 13 / BODY_FONT_PX;
const MIN_SECTION_PILL_WIDTH = 28;
const SECTION_HEADER_ANCHOR_Y = (SECTION_HEADER_HEIGHT + 34) / 2;

function SectionHeaderPill(props: {
  id: string;
  visible: () => BoardElements;
  view: () => Point & { zoom: number };
  editing: () => boolean;
  interactive: () => boolean;
  finish: (value?: string) => void;
}) {
  const section = createMemo(() => {
    const el = getElement(props.visible(), props.id);
    return el?.type === 'section' ? el : undefined;
  });
  const style = createMemo((): JSX.CSSProperties | undefined => {
    const el = section();
    if (!el) return undefined;
    const v = props.view();
    const z = v.zoom;
    const maxWidth = Math.max(0, (el.width - SECTION_PADDING) * z);
    const editing = props.editing();
    if (!editing && maxWidth < MIN_SECTION_PILL_WIDTH) return undefined;
    const scale = Math.max(z, MIN_SECTION_PILL_SCALE);
    const visuals = resolveBoxVisuals(el);
    const left = Math.round(Math.round(v.x) + (el.x + SECTION_PADDING / 2) * z);
    const bottom = Math.round(Math.round(v.y) + (el.y + SECTION_HEADER_ANCHOR_Y) * z);
    const padY = Math.round(5 * scale * 10) / 10;
    const padX = Math.round(12 * scale * 10) / 10;
    return {
      left: `${left}px`,
      top: `${bottom}px`,
      width: editing ? `${Math.round(Math.max(maxWidth, 220))}px` : undefined,
      height: editing ? `${Math.round(34 * scale)}px` : undefined,
      'max-width': editing ? undefined : `${Math.round(maxWidth)}px`,
      'font-size': `${Math.round(BODY_FONT_PX * scale * 10) / 10}px`,
      'line-height': LINE_HEIGHT,
      padding: `${padY}px ${padX}px`,
      'border-radius': `${Math.round(9 * scale * 10) / 10}px`,
      background: visuals.fill,
      color: visuals.text,
      'pointer-events': editing || props.interactive() ? 'auto' : 'none',
    };
  });
  return (
    <Show when={section()}>
      {(el) => (
        <Show when={style()}>
          {(pillStyle) => (
            <div
              data-id={props.id}
              class={['section-pill', { editing: props.editing() }]}
              style={pillStyle()}
            >
              <Show when={props.editing()} fallback={elementPlainText(el()) || 'Section'}>
                <InlineEditor element={el()} finish={props.finish} />
              </Show>
            </div>
          )}
        </Show>
      )}
    </Show>
  );
}

export function SectionHeaders(props: {
  keys: () => string[];
  visible: () => BoardElements;
  view: () => Point & { zoom: number };
  editingId: () => string | undefined;
  interactive: () => boolean;
  finish: (value?: string) => void;
}) {
  const sectionIds = createMemo(() =>
    props.keys().filter((id) => getElement(props.visible(), id)?.type === 'section'),
  );
  return (
    <div class="section-headers">
      <For each={sectionIds()}>
        {(id) => (
          <SectionHeaderPill
            id={id}
            visible={props.visible}
            view={props.view}
            editing={() => props.editingId() === id}
            interactive={props.interactive}
            finish={props.finish}
          />
        )}
      </For>
    </div>
  );
}

const anchors = { n: 'top', s: 'bottom', w: 'left', e: 'right' } as const;
export function SelectionHandles(props: {
  rect: () => Rect;
  suggest: (side?: AnchorSide) => void;
  add?: (side: AnchorSide) => void;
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
            data-anchor={anchors[side]}
            data-handle="link"
            title={props.add ? 'Click to add · Drag to connect' : 'Drag to connect'}
            aria-label={
              (props.add ? 'Add ' : 'Connect ') +
              { n: 'above', e: 'right', s: 'below', w: 'left' }[side]
            }
            onPointerEnter={() => props.suggest(anchors[side])}
            onPointerLeave={() => props.suggest()}
            onFocus={() => props.suggest(anchors[side])}
            onBlur={() => props.suggest()}
            onClick={(e) => {
              if (e.detail === 0) props.add?.(anchors[side]);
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
  suggest: (side?: AnchorSide) => void;
  add?: (side: AnchorSide) => void;
  showEmptyHint: () => boolean;
  showDropOverlay?: () => boolean;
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
          Choose a tool below, press <kbd>S</kbd> for a sticky note, or paste/drop an image
        </div>
      </Show>
      <Show when={props.showDropOverlay?.()}>
        <div class="drop-overlay" aria-hidden="true">
          <div class="drop-overlay-card">
            <Icon name="image" size={32} />
            <span>Drop image to place on board</span>
          </div>
        </div>
      </Show>
    </>
  );
}
