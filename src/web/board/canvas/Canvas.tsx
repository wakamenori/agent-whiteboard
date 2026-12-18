import { For, Show, createMemo, onSettled, createSignal } from 'solid-js';
import { createLabels } from '../LabelEditor';
import { isCard } from '../../../shared';
import { quickRequest } from './editor';
import type { Side } from './quick';
import { CreationPreview, EditTools, Endpoints, SnapPorts } from './Previews';
import { Navigator } from './Navigator';
import { TidyControls } from './TidyControls';
import { CanvasItem, CanvasOverlays } from './Elements';
import { linePanel } from './connector';
import { center, connection, getBox } from './geometry';
import { computeCanvasCursor, computeCanvasSpacing } from './gestures';
import { bindCanvasInteractions } from './interactions';
import { toScreenRect, createCanvasState, type CanvasProps } from './state';
import { Properties, Toolbar } from './Toolbar';

export function Canvas(props: CanvasProps) {
  const labels = createLabels(() => props.board());
  const state = createCanvasState(props);
  const handlers = bindCanvasInteractions(props, state);
  const view = () => props.viewport.view();
  const spacing = () => computeCanvasSpacing(view().zoom);
  const canManage = () =>
    !state.wrap() && !state.editing() && !state.gesture() && state.tool() === 'select';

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
    const cards = [item.fromId, item.toId].flatMap(
      (id) => toScreenRect(props.viewport, getBox(state.visible(), id)) ?? [],
    );
    return route
      ? linePanel(route, props.viewport.screen, screenSize().width, screenSize().height, cards)
      : undefined;
  });
  const card = () => {
    const item = state.single();
    return item && isCard(item) ? item : undefined;
  };
  function add(side: Side) {
    const origin = card();
    if (origin) state.beginQuick(quickRequest(origin, side));
  }
  function suggest(side?: Side) {
    const origin = card();
    state.setHover(origin && side ? quickRequest(origin, side) : undefined);
  }
  const locked = () => props.locked().has(state.single()?.id ?? '');
  return (
    <>
      <div
        class="surface dotted"
        ref={handlers.setSurface}
        tabindex={-1}
        aria-label="Whiteboard canvas"
        onPointerDown={handlers.down}
        onPointerMove={handlers.move}
        onPointerLeave={() => state.setHoveredWire(undefined)}
        onPointerUp={handlers.up}
        onDblClick={handlers.edit}
        onPointerCancel={handlers.pointerCancel}
        style={{
          'background-position': `${view().x}px ${view().y}px`,
          'background-size': `${spacing()}px ${spacing()}px`,
          cursor: computeCanvasCursor(state.gesture()?.type, state.space(), state.tool()),
        }}
      >
        <div
          class="layer"
          style={{
            transform: `translate(${view().x}px, ${view().y}px) scale(${view().zoom})`,
            '--zoom': view().zoom,
          }}
        >
          <For each={state.keys()}>
            {(id) => (
              <CanvasItem
                id={id}
                zoom={view().zoom}
                visible={state.visible}
                labels={labels}
                selection={() => props.session.selection()}
                editingId={() => state.editing()?.id}
                labelPositions={state.labelPositions}
                finish={state.finish}
              />
            )}
          </For>
          <CreationPreview zoom={view().zoom} state={state} labels={labels()} />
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
          showEmptyHint={() => !state.keys().length && state.tool() === 'select'}
        />
      </div>
      <Show when={canManage() && state.selectionRect()}>
        {(rect) => (
          <Properties
            panel={panel()}
            editLabel={() => state.setEditing(state.selected()[0])}
            boardId={props.board().id}
            layout={state.layout}
            wrap={state.startWrap}
            locked={locked()}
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
      <Navigator {...props} />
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
      <Toolbar
        stickyColor={state.stickyColor()}
        showLayout={!state.selected().length}
        active={state.tool()}
        choose={state.choose}
        kind={state.kind()}
        setKind={state.setKind}
        layout={state.layout}
      />
    </>
  );
}
