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
} from '../../../shared';
import { createLazyView } from '../../ui/LazyMount';
import { CanvasItem } from './Elements';
import { CanvasOverlays, SectionHeaders } from './Overlays';
import { linePanel } from './connector';
import { center, connection, getBox } from './geometry';
import { computeCanvasSpacing } from './gestures';
import { bindCanvasInteractions } from './interactions';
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
          getBoxEl={() => props.getBoxEl(active().elementId)}
          previewHeight={props.state.richPreviewHeight}
          onPreviewHeight={props.state.setRichPreviewHeight}
        />
      )}
    </Show>
  );
}

export function Canvas(props: CanvasProps) {
  const labels = createLabels(() => props.board());
  const state = createCanvasState(props);
  let fileInput: HTMLInputElement | undefined;
  const openImagePicker = () => fileInput?.click();
  const handlers = bindCanvasInteractions(props, state, openImagePicker);
  const view = () => props.viewport.view();
  const spacing = () => computeCanvasSpacing(view().zoom);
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
        class="surface dotted"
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
        style={{
          'background-position': `${view().x}px ${view().y}px`,
          'background-size': `${spacing()}px ${spacing()}px`,
          cursor: canvasCursor(state),
        }}
      >
        <div
          class="camera"
          style={{
            transform: `translate(${props.capture ? view().x : Math.round(view().x)}px, ${props.capture ? view().y : Math.round(view().y)}px)`,
          }}
        >
          <div
            class={['layer', { capture: Boolean(props.capture) }]}
            style={{
              zoom: view().zoom,
              '--zoom': view().zoom,
            }}
          >
            <For each={state.keys()}>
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
            view={view}
            editingId={state.editingId}
            interactive={() => state.tool() === 'select' && !state.gesture() && !state.wire()}
            finish={state.finish}
          />
          <CanvasRichEditor
            state={state}
            board={props.board}
            session={props.session}
            view={view}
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
    canManage: () => boolean;
    pickImage: () => void;
  },
) {
  const { state, canManage } = props;
  const size = () => ({ width: innerWidth, height: innerHeight });
  const [screenSize, setScreenSize] = createSignal(size());
  onSettled(() => {
    const resize = () => setScreenSize(size());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  });
  const panel = createMemo(() => {
    const [item] = state.selected();
    if (item?.type !== 'connector' || state.selected().length !== 1 || !canManage()) return;
    const route = connection(state.visible(), item);
    const cards = connectorBoxIds(item).flatMap(
      (id) => toScreenRect(props.viewport, getBox(state.visible(), id)) ?? [],
    );
    return route
      ? linePanel(route, props.viewport.screen, screenSize().width, screenSize().height, cards)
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
