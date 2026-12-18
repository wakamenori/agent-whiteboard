import { For, Show } from 'solid-js';
import { createLabels } from '../LabelEditor';
import { arrange } from './actions';
import { CanvasItem, CanvasOverlays, GhostWire } from './Elements';
import { center } from './geometry';
import { computeCanvasCursor, computeCanvasSpacing } from './gestures';
import { bindCanvasInteractions } from './interactions';
import { createCanvasState, type CanvasProps } from './state';
import { Properties, Toolbar } from './Toolbar';

export function Canvas(props: CanvasProps) {
  const labels = createLabels(() => props.board());
  const state = createCanvasState(props);
  const handlers = bindCanvasInteractions(props, state);
  const view = () => props.viewport.view();
  const spacing = () => computeCanvasSpacing(view().zoom);
  const canManage = () => !state.editing() && !state.gesture() && state.tool() === 'select';

  return (
    <>
      <div
        class="surface dotted"
        ref={handlers.setSurface}
        tabindex={-1}
        aria-label="Whiteboard canvas"
        onPointerDown={handlers.down}
        onPointerMove={handlers.move}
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
          class={['layer', { capture: Boolean(props.capture) }]}
          style={{
            transform: `translate(${view().x}px, ${view().y}px) scale(${view().zoom})`,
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
                editingId={() => state.editing()?.id}
                labelPositions={state.labelPositions}
                finish={state.finish}
              />
            )}
          </For>
          <Show when={state.wire()}>
            {(line) => <GhostWire line={line} snapped={() => Boolean(state.snappedTarget())} />}
          </Show>
        </div>
        <CanvasOverlays
          snapRect={state.snapRect}
          handleRect={() =>
            !props.capture && canManage() && state.single() ? state.selectionRect() : undefined
          }
          marquee={state.marquee}
          showEmptyHint={() => !props.capture && !state.keys().length && state.tool() === 'select'}
        />
      </div>
      <Show when={!props.capture && canManage() && state.selectionRect()}>
        {(rect) => (
          <Properties
            items={state.selected()}
            x={center(rect()).x}
            y={rect().y - 16}
            remove={state.remove}
            update={state.update}
          />
        )}
      </Show>
      <Show when={!props.capture && state.tool() === 'connector'}>
        <div class="panel linking">
          {state.source() ? 'Choose the target' : 'Choose the source'}
        </div>
      </Show>
      <Show when={!props.capture}>
        <Toolbar
          active={state.tool()}
          choose={state.choose}
          kind={state.kind()}
          setKind={state.setKind}
          layout={(mode) => {
            const ops = arrange(props.board().elements, state.selected(), mode);
            if (ops.length && props.session.commit(ops)) props.viewport.fit(props.board().elements);
          }}
        />
      </Show>
    </>
  );
}
