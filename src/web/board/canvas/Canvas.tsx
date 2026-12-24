import { For, Show, createMemo, onSettled, createSignal } from 'solid-js';
import { createLabels } from '../LabelEditor';
import { quickRequest } from './editor';
import { CreationPreview, EditTools, Endpoints, SnapPorts } from './Previews';
import { Navigator } from './Navigator';
import { TidyControls } from './TidyControls';
import {
  type AnchorSide,
  IMAGE_MIME_TYPES,
  isCard,
  getElement,
  isBox,
  connectorBoxIds,
  type Point,
  type Size,
} from '../../../shared';
import { createLazyView } from '../../ui/LazyMount';
import { CanvasItem } from './Elements';
import { CanvasOverlays, SectionHeaders } from './Overlays';
import { linePanel } from './connector';
import { center, connection, getBox, type Rect } from './geometry';
import { computeCanvasSpacing } from './gestures';
import { bindCanvasInteractions } from './interactions';
import { buildWorldBounds, resolveCullRect, selectMountedKeys, type View } from './navigation';
import { toScreenRect, createCanvasState, type CanvasProps, type CanvasState } from './state';
import { Properties, Toolbar } from './Toolbar';

const RichTextEditor = createLazyView(() =>
  import('../RichTextEditor').then((m) => m.RichTextEditor),
);

function findBoxElement(surface: HTMLDivElement | undefined, id: string): HTMLElement | null {
  if (!surface) return null;
  for (const el of surface.querySelectorAll<HTMLElement>('.box[data-id]')) {
    if (el.dataset.id === id) return el;
  }
  return null;
}

function canvasCursor(state: CanvasState): string {
  const gesture = state.gesture();
  if (gesture?.type === 'pan') return 'grabbing';
  if (gesture?.type === 'wire' && gesture.field === 'segment') {
    return gesture.axis === 'x' ? 'ew-resize' : 'ns-resize';
  }
  if (state.space() || state.tool() === 'hand') return 'grab';
  return state.tool() === 'select' ? 'default' : 'crosshair';
}

function onImageFilesSelected(
  event: Event & { currentTarget: HTMLInputElement },
  placeImages: CanvasState['placeImages'],
) {
  const files = Array.from(event.currentTarget.files ?? []);
  event.currentTarget.value = '';
  if (files.length) void placeImages(files);
}

function CanvasRichEditor(props: {
  state: CanvasState;
  board: CanvasProps['board'];
  session: CanvasProps['session'];
  view: () => ReturnType<CanvasProps['viewport']['view']>;
  layoutZoom: () => number;
  getBoxEl: (id: string) => HTMLElement | null;
}) {
  return (
    <Show when={props.state.activeRichEdit()}>
      {(active) => (
        <RichTextEditor
          surface="canvas"
          onAdvance={(id) => props.state.continueFrom(id)}
          editing={active}
          session={props.session}
          element={() => {
            const el = getElement(props.board().elements, active().elementId);
            return el && isBox(el) ? el : undefined;
          }}
          view={props.view}
          layoutZoom={props.layoutZoom}
          getBoxEl={() => props.getBoxEl(active().elementId)}
          previewHeight={props.state.richPreviewHeight}
          onPreviewHeight={props.state.setRichPreviewHeight}
        />
      )}
    </Show>
  );
}

const readScreenSize = (): Size => ({ width: innerWidth, height: innerHeight });

const sameKeyList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

function computeCameraTransform(
  v: View,
  layoutZoom: number,
  pinching: boolean,
  capture: boolean,
): string {
  if (capture) return `translate(${v.x}px, ${v.y}px)`;
  if (pinching) return `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.zoom / layoutZoom})`;
  return `translate3d(${Math.round(v.x)}px, ${Math.round(v.y)}px, 0)`;
}

function computeDotLayerStyle(v: Point, spacing: number) {
  const ox = ((v.x % spacing) + spacing) % spacing;
  const oy = ((v.y % spacing) + spacing) % spacing;
  return {
    'background-size': `${spacing}px ${spacing}px`,
    transform: `translate3d(${ox - spacing}px, ${oy - spacing}px, 0)`,
  };
}

function createCanvasRenderModel(props: CanvasProps, state: CanvasState) {
  const [screenSize, setScreenSize] = createSignal(readScreenSize());
  onSettled(() => {
    const resize = () => setScreenSize(readScreenSize());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  });
  const view = () => props.viewport.view();
  const layoutZoom = () => (props.capture ? view().zoom : props.viewport.layoutZoom());
  const outlineZoom = () => (props.capture ? view().zoom : props.viewport.outlineZoom());
  const pinching = () => !props.capture && props.viewport.pinching();
  const spacing = () => computeCanvasSpacing(view().zoom);
  const cameraTransform = () =>
    computeCameraTransform(view(), layoutZoom(), pinching(), Boolean(props.capture));
  const dotStyle = () => computeDotLayerStyle(view(), spacing());
  const worldBounds = createMemo(() => buildWorldBounds(state.visible(), state.labelPositions()));
  const cullRect = createMemo<Rect | undefined>((prev) =>
    props.capture ? undefined : resolveCullRect(prev, view(), screenSize(), pinching()),
  );
  const pinnedIds = createMemo(() => {
    const ids = new Set(props.session.selection());
    const editing = state.editingId();
    if (editing) ids.add(editing);
    for (const id of state.wrap()?.members ?? []) ids.add(id);
    return ids;
  });
  const mountedKeys = createMemo((prev: readonly string[] | undefined) => {
    const next = selectMountedKeys(state.keys(), worldBounds(), cullRect(), pinnedIds());
    return prev && sameKeyList(prev, next) ? prev : next;
  });
  const surfaceStyle = () =>
    props.capture
      ? {
          'background-position': `${view().x}px ${view().y}px`,
          'background-size': `${spacing()}px ${spacing()}px`,
          cursor: canvasCursor(state),
        }
      : { cursor: canvasCursor(state) };
  return {
    screenSize,
    view,
    layoutZoom,
    outlineZoom,
    pinching,
    cameraTransform,
    dotStyle,
    surfaceStyle,
    mountedKeys,
  };
}

export function Canvas(props: CanvasProps) {
  const labels = createLabels(() => props.board());
  const state = createCanvasState(props);
  let fileInput: HTMLInputElement | undefined;
  const openImagePicker = () => fileInput?.click();
  const handlers = bindCanvasInteractions(props, state, openImagePicker);
  const render = createCanvasRenderModel(props, state);
  const canManage = () =>
    !props.capture &&
    !state.wrap() &&
    !state.isEditing() &&
    !state.gesture() &&
    state.tool() === 'select';

  const card = () => {
    const item = state.single();
    return item && isCard(item) ? item : undefined;
  };
  function add(side: AnchorSide) {
    const origin = card();
    if (origin) state.beginQuick(quickRequest(origin, side));
  }
  function suggest(side?: AnchorSide) {
    const origin = card();
    state.setHover(origin && side ? quickRequest(origin, side) : undefined);
  }
  const locked = () => props.locked().has(state.single()?.id ?? '');
  let surfaceEl: HTMLDivElement | undefined;
  return (
    <>
      <div
        class={['surface', { dotted: Boolean(props.capture) }]}
        ref={(el) => {
          surfaceEl = el;
          handlers.setSurface(el);
        }}
        tabindex={-1}
        aria-label="Whiteboard canvas"
        onPointerDown={handlers.down}
        onPointerMove={handlers.move}
        onPointerLeave={() => {
          handlers.pointerLeave();
          state.setHoveredWire(undefined);
        }}
        onPointerUp={handlers.up}
        onDblClick={handlers.edit}
        onPointerCancel={handlers.pointerCancel}
        onDragEnter={handlers.dragEnter}
        onDragOver={handlers.dragOver}
        onDragLeave={handlers.dragLeave}
        onDrop={handlers.drop}
        style={render.surfaceStyle()}
      >
        <Show when={!props.capture}>
          <div class="surface-dots" aria-hidden="true" style={render.dotStyle()} />
        </Show>
        <div
          class={['camera', { capture: Boolean(props.capture) }]}
          style={{ transform: render.cameraTransform() }}
        >
          <div
            class={['layer', { capture: Boolean(props.capture) }]}
            style={{ zoom: render.layoutZoom(), '--zoom': render.outlineZoom() }}
          >
            <For each={render.mountedKeys()}>
              {(id) => (
                <CanvasItem
                  id={id}
                  visible={state.visible}
                  labels={labels}
                  selection={() => (props.capture ? [] : props.session.selection())}
                  editingId={state.editingId}
                  labelPositions={state.labelPositions}
                  capture={props.capture}
                  finish={state.finish}
                />
              )}
            </For>
            <Show when={!props.capture}>
              <CreationPreview state={state} labels={labels()} />
            </Show>
          </div>
        </div>
        <SnapPorts state={state} viewport={props.viewport} />
        <Show when={canManage()}>
          <Endpoints state={state} viewport={props.viewport} />
        </Show>
        <CanvasOverlays
          suggest={suggest}
          add={card() ? add : undefined}
          snapRect={state.snapRect}
          handleRect={() =>
            canManage() && !locked() && state.single() ? state.selectionRect() : undefined
          }
          marquee={state.marquee}
          showEmptyHint={() => !props.capture && !state.keys().length && state.tool() === 'select'}
          showDropOverlay={() => !props.capture && handlers.draggingFiles()}
        />
        <Show when={!props.capture}>
          <SectionHeaders
            keys={state.keys}
            visible={state.visible}
            view={render.view}
            outlineZoom={render.outlineZoom}
            pinching={render.pinching}
            screenSize={render.screenSize}
            editingId={state.editingId}
            interactive={() => state.tool() === 'select' && !state.gesture() && !state.wire()}
            finish={state.finish}
          />
          <CanvasRichEditor
            state={state}
            board={props.board}
            session={props.session}
            view={render.view}
            layoutZoom={render.layoutZoom}
            getBoxEl={(id) => findBoxElement(surfaceEl, id)}
          />
        </Show>
      </div>
      <Show when={!props.capture}>
        <input
          ref={(el) => {
            fileInput = el;
          }}
          type="file"
          accept={IMAGE_MIME_TYPES.join(',')}
          multiple
          hidden
          onChange={(event) => onImageFilesSelected(event, state.placeImages)}
        />
        <CanvasControls
          {...props}
          state={state}
          screenSize={render.screenSize}
          canManage={canManage}
          pickImage={openImagePicker}
        />
      </Show>
    </>
  );
}

function CanvasControls(
  props: CanvasProps & {
    state: CanvasState;
    screenSize: () => Size;
    canManage: () => boolean;
    pickImage: () => void;
  },
) {
  const { state, canManage } = props;
  const panel = createMemo(() => {
    const [item] = state.selected();
    if (item?.type !== 'connector' || state.selected().length !== 1 || !canManage()) return;
    const route = connection(state.visible(), item);
    const cards = connectorBoxIds(item).flatMap(
      (id) => toScreenRect(props.viewport, getBox(state.visible(), id)) ?? [],
    );
    return route
      ? linePanel(
          route,
          props.viewport.screen,
          props.screenSize().width,
          props.screenSize().height,
          cards,
        )
      : undefined;
  });
  return (
    <>
      <Navigator {...props} />
      <Toolbar
        stickyColor={state.stickyColor()}
        showLayout={!state.selected().length}
        active={state.tool()}
        choose={state.choose}
        kind={state.kind()}
        setKind={state.setKind}
        layout={state.layout}
        pickImage={props.pickImage}
        pasteImage={() => {
          void state.pasteFromClipboard();
        }}
      />
      <Show when={canManage() && state.selectionRect()}>
        {(rect) => (
          <Properties
            panel={panel()}
            editLabel={() => state.startEditing(state.selected()[0])}
            boardId={props.board().id}
            layout={state.layout}
            wrap={state.startWrap}
            locked={props.locked().has(state.single()?.id ?? '')}
            toggleLock={() => {
              const item = state.single();
              if (item) props.toggleLock(item.id);
            }}
            bottom={rect().y + rect().height}
            items={state.selected()}
            x={center(rect()).x}
            y={rect().y - 40}
            remove={state.remove}
            update={state.update}
          />
        )}
      </Show>
      <Show when={state.tool() === 'connector'}>
        <div class="panel linking">
          {state.source() !== undefined ? 'Choose the target' : 'Drag from a card or empty space'}
        </div>
      </Show>
      <Show when={state.uploading()}>
        <div class="panel linking" role="status">
          Uploading image…
        </div>
      </Show>
      <Show when={canManage() && state.selected().length >= 2}>
        <TidyControls
          board={props.board}
          items={state.selected}
          viewport={props.viewport}
          session={props.session}
          preview={state.setPreview}
          locked={props.locked}
        />
      </Show>
      <EditTools state={state} />
    </>
  );
}
