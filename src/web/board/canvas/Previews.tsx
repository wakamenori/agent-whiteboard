import { arrowStep } from './shortcuts';
import { segmentHandles } from './segments';
import { QuickPreview } from './QuickPreview';
import { For, Show, createMemo } from 'solid-js';
import { sides, startWire, stepHandle, wireUpdate, bendPosition } from './connector';
import {
  portPoint,
  getElement,
  type Point,
  type AnchorSide,
  isCard,
  ShapeKindSchema,
} from '../../../shared';
import { palette } from '../../drawing/palette';
import { Icon } from '../../ui/icons';
import type { Labels } from '../LabelEditor';
import { Box, position, GhostWire } from './Elements';
import { routeConnectorEndpoints, connection, getBox } from './geometry';
import { defaultInsertedBoxSize } from './actions';
import type { CanvasProps, CanvasState } from './state';

export function CreationPreview(props: { state: CanvasState; labels: Labels }) {
  const state = props.state;
  const previewLine = createMemo(() => {
    const plan = state.candidate();
    if (!plan) return;
    const line = plan.operations.find(
      (op) => op.op === 'upsert' && op.element.type === 'connector',
    );
    if (line?.op !== 'upsert' || line.element.type !== 'connector') return;
    return routeConnectorEndpoints(
      { ...state.visible(), [plan.box.id]: plan.box },
      line.element.start,
      line.element.end,
      line.element.routing,
    );
  });
  const toolBox = createMemo(() => {
    const tool = state.tool();
    const point = state.cursor();
    if ((tool !== 'sticky' && tool !== 'shape') || !point || state.gesture() || state.space())
      return;
    const size = defaultInsertedBoxSize(tool, state.kind());
    return {
      ...position({ ...size, x: point.x - size.width / 2, y: point.y - size.height / 2 }),
      '--fill': palette[tool === 'sticky' ? state.stickyColor() : 'blue'].fill,
    };
  });
  return (
    <>
      <Show when={toolBox()}>
        {(style) => (
          <div
            class={'placing ' + (state.tool() === 'shape' ? state.kind() : 'sticky')}
            style={style()}
          />
        )}
      </Show>
      <For each={state.candidate()?.expanded}>
        {(box) => <div class="growth" style={position(box)} />}
      </For>
      <Show when={previewLine() ?? state.wire()}>
        {(line) => <GhostWire line={line} snapped={() => !!state.snappedTarget()} />}
      </Show>
      <Show when={!state.quickEditing() && state.candidate()}>
        {(plan) => (
          <div class="prospect">
            <Box
              element={plan().box}
              labels={props.labels}
              selected={false}
              editing={false}
              finish={state.finish}
            />
          </div>
        )}
      </Show>
      <QuickPreview state={state} labels={props.labels} />
      <Show when={state.wrap()}>
        {(plan) => (
          <>
            <div class="frame-preview" style={position(plan().frame)} />
            <For each={plan().members}>
              {(id) => (
                <Show when={getBox(state.visible(), id)}>
                  {(box) => <div class="wrap-item" style={position(box())} />}
                </Show>
              )}
            </For>
          </>
        )}
      </Show>
    </>
  );
}

export function EditTools(props: { state: CanvasState }) {
  const s = props.state;
  const isEditingCard = () => {
    const box = s.single();
    return box && isCard(box);
  };
  const shape = () => {
    const box = s.next()?.box;
    return box?.type === 'shape' ? box.shape : undefined;
  };
  return (
    <>
      <Show when={s.activeRichEdit() && isEditingCard()}>
        <div class="panel linking hint-next">⌘ / Ctrl + Enter for the next {s.single()?.type}</div>
      </Show>
      <Show when={shape()}>
        {(kind) => (
          <div
            data-rich-editor=""
            class="panel linking next-shape"
            role="group"
            aria-label="Next shape"
          >
            <For each={ShapeKindSchema.options}>
              {(option) => (
                <button
                  aria-label={'Use ' + option}
                  aria-pressed={kind() === option ? 'true' : 'false'}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => s.pickShape(option)}
                >
                  <Icon name={option} />
                </button>
              )}
            </For>
          </div>
        )}
      </Show>
      <Show when={s.wrap()}>
        {(plan) => (
          <div class="panel linking wrap-controls">
            <span>
              {plan().extras.length ? 'Includes ' + plan().extras.length + ' unselected. ' : ''}
              {plan().members.length} objects
            </span>
            <button onClick={() => s.setWrapId(undefined)}>Cancel</button>
            <button class="primary" onClick={s.confirmWrap}>
              Create section
            </button>
          </div>
        )}
      </Show>
    </>
  );
}

type WireProps = { state: CanvasState; viewport: CanvasProps['viewport'] };
function handlePosition(p: Point) {
  return { left: p.x + 'px', top: p.y + 'px' };
}
export function SnapPorts(props: WireProps) {
  const snap = props.state.snap;
  return (
    <Show when={snap()}>
      {(target) => {
        const pos = (port: { side: AnchorSide; offset: number }) =>
          handlePosition(props.viewport.screen(portPoint(target().box, port)));
        return (
          <>
            <For each={sides}>
              {(side) => (
                <span
                  class="port"
                  hidden={target().port.side === side && target().port.offset === 0.5}
                  data-port={side}
                  style={pos({ side, offset: 0.5 })}
                />
              )}
            </For>
            <span class="port active" data-snap={target().port.side} style={pos(target().port)} />
          </>
        );
      }}
    </Show>
  );
}
function handleKey(event: KeyboardEvent, props: WireProps) {
  if (!(event.currentTarget instanceof HTMLElement) || event.isComposing) return;
  const step = arrowStep(event);
  if (!step) return;
  const { wire, endpoint } = event.currentTarget.dataset;
  const elements = props.state.visible();
  const edit = startWire(elements, wire, endpoint);
  if (!edit) return;
  event.stopPropagation();
  event.preventDefault();
  const draft = stepHandle(edit, step.side, step.distance / props.viewport.view().zoom);
  const op = wireUpdate(elements, { ...edit, draft });
  const surface = event.currentTarget.parentElement;
  const index = draft?.movedIndex;
  if (!op || !props.state.commit([op])) return;
  if (index !== undefined && surface)
    queueMicrotask(() => focusSegment(surface, edit.line.id, index));
}

function focusSegment(surface: HTMLElement, wire: string, index: number) {
  const handles = surface.querySelectorAll<HTMLButtonElement>(
    `.segment-handle[data-wire="${CSS.escape(wire)}"]`,
  );
  const next =
    handles.length === 1
      ? handles[0]
      : Array.from(handles).find((h) => h.dataset.endpoint === 'segment-' + index);
  next?.focus({ preventScroll: true });
}

export function Endpoints(props: WireProps) {
  const s = props.state;
  const active = createMemo(() => {
    const hover = s.hoveredWire();
    const item = hover
      ? getElement(s.visible(), hover)
      : s.selected().length === 1
        ? s.selected()[0]
        : undefined;
    if (item?.type !== 'connector') return;
    const route = connection(s.visible(), item);
    return route ? { item, route } : undefined;
  });
  return (
    <Show when={active()}>
      {(line) => {
        const selected = () => s.selected()[0]?.id === line().item.id && s.selected().length === 1;
        const pos = (p: Point) => handlePosition(props.viewport.screen(p));
        const handles = createMemo(() => {
          const { item, route } = line();
          if (!selected() || item.routing !== 'elbow') return [];
          return segmentHandles(
            route,
            props.viewport.view().zoom,
            item.label,
            s.labelPositions()[item.id],
          );
        });
        return (
          <>
            <For each={['start', 'end'] as const}>
              {(field) => (
                <button
                  class="endpoint"
                  onKeyDown={(event) => handleKey(event, props)}
                  data-wire={line().item.id}
                  data-endpoint={field}
                  title="Drag to reconnect or release in empty space. Arrow keys change sides."
                  aria-label={field === 'start' ? 'Move start' : 'Move end'}
                  style={pos(field === 'start' ? line().route.start : line().route.end)}
                />
              )}
            </For>
            <For each={handles()} keyed={(handle) => handle.index}>
              {(handle) => {
                const hint = () =>
                  handle().vertical ? 'Move segment left or right' : 'Move segment up or down';
                return (
                  <button
                    class={['segment-handle', { vertical: handle().vertical }]}
                    onKeyDown={(event) => handleKey(event, props)}
                    data-wire={line().item.id}
                    data-endpoint={'segment-' + handle().index}
                    title={hint()}
                    aria-label={hint()}
                    style={{
                      ...pos(handle().point),
                      '--length': handle().length + 'px',
                      '--offset': handle().offset + 'px',
                    }}
                  />
                );
              }}
            </For>
            <Show when={selected() && line().item.routing !== 'elbow'}>
              <button
                class="endpoint bend"
                onKeyDown={(event) => handleKey(event, props)}
                data-wire={line().item.id}
                data-endpoint="waypoint"
                title="Drag to bend the connector"
                aria-label="Move bend"
                style={pos(bendPosition(line().item, line().route))}
              />
            </Show>
          </>
        );
      }}
    </Show>
  );
}
