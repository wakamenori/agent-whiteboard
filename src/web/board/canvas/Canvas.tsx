import { For, Show } from 'solid-js';
import { getElement, isBox } from '../../../shared';
import { createLazyView } from '../../ui/LazyMount';
import { createLabels } from '../LabelEditor';
import { arrange } from './actions';
import { CanvasItem, GhostWire } from './Elements';
import { CanvasOverlays, SectionHeaders } from './Overlays';
import { center } from './geometry';
import { computeCanvasCursor, computeCanvasSpacing } from './gestures';
import { bindCanvasInteractions } from './interactions';
import { createCanvasState, type CanvasProps } from './state';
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

export function Canvas(props: CanvasProps) {
  const labels = createLabels(() => props.board());
  const state = createCanvasState(props);
  const handlers = bindCanvasInteractions(props, state);
  const view = () => props.viewport.view();
  const spacing = () => computeCanvasSpacing(view().zoom);
  const canManage = () => !state.isEditing() && !state.gesture() && state.tool() === 'select';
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
            <Show when={state.wire()}>
              {(line) => <GhostWire line={line} snapped={() => Boolean(state.snappedTarget())} />}
            </Show>
          </div>
        </div>
        <CanvasOverlays
          snapRect={state.snapRect}
          handleRect={() =>
            !props.capture && canManage() && state.single() ? state.selectionRect() : undefined
          }
          marquee={state.marquee}
          showEmptyHint={() => !props.capture && !state.keys().length && state.tool() === 'select'}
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
        </Show>
        <Show when={!props.capture ? state.activeRichEdit() : undefined}>
          {(active) => (
            <RichTextEditor
              surface="canvas"
              editing={active}
              session={props.session}
              element={() => {
                const el = getElement(props.board().elements, active().elementId);
                return el && isBox(el) ? el : undefined;
              }}
              view={view}
              getBoxEl={() => findBoxElement(surfaceEl, active().elementId)}
              previewHeight={state.richPreviewHeight}
              onPreviewHeight={state.setRichPreviewHeight}
            />
          )}
        </Show>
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
