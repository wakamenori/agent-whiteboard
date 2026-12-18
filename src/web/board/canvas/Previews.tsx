import { For, Show, createMemo } from 'solid-js';
import { sides, startWire, stepHandle, bendPosition } from './connector';
import { getElement, type Point, type Port, isCard, ShapeKindSchema } from '../../../shared';
import { palette } from '../../drawing/palette';
import { Icon } from '../../ui/icons';
import type { Labels } from '../LabelEditor';
import { Box, position, GhostWire } from './Elements';
import { curve, connection, getBox, portPoint } from './geometry';
import { defaultInsertedBoxSize } from './gestures';
import type { CanvasProps, CanvasState } from './state';

export function CreationPreview(props: { state: CanvasState; labels: Labels; zoom: number }) {
  const state = props.state;
  const quick = () => {
    const draft = state.draft();
    return draft?.type === 'next' ? draft : undefined;
  };
  const pending = () => state.next()?.box ?? quick()?.item;
  const previewLine = createMemo(() => {
    const plan = state.candidate();
    if (!plan) return;
    const line = plan.operations.find(
      (op) => op.op === 'upsert' && op.element.type === 'connector',
    );
    if (line?.op !== 'upsert' || line.element.type !== 'connector') return;
    const source = getBox(state.visible(), line.element.fromId);
    return source ? curve(source, plan.box, line.element) : undefined;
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
        {(line) => (
          <GhostWire zoom={props.zoom} line={line} snapped={() => !!state.snappedTarget()} />
        )}
      </Show>
      <Show when={!quick() && state.candidate()}>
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
      <Show when={pending()?.id} keyed>
        {(_id) => (
          <div
            class="pending-card"
            onInput={(e) => {
              if (e.target instanceof HTMLTextAreaElement) state.setPendingText(e.target.value);
            }}
          >
            <Box
              element={pending()!}
              labels={props.labels}
              selected={false}
              editing={true}
              finish={state.finish}
            />
          </div>
        )}
      </Show>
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
  const shape = () => {
    const box = s.next()?.box;
    return box?.type === 'shape' ? box.shape : undefined;
  };
  return (
    <>
      <Show when={s.hint() && s.editing() && isCard(s.editing()!)}>
        <div class="panel linking hint-next">⌘ / Ctrl + Enter for the next {s.editing()?.type}</div>
      </Show>
      <Show when={shape()}>
        {(kind) => (
          <div class="panel linking next-shape" role="group" aria-label="Next shape">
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
        const pos = (port: Port) =>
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
  const { wire, endpoint } = event.currentTarget.dataset;
  const elements = props.state.visible();
  const edit = startWire(elements, wire, endpoint);
  if (!edit) return;
  const direction = { ArrowLeft: 'w', ArrowRight: 'e', ArrowDown: 's', ArrowUp: 'n' } as const;
  const key = event.key;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown')
    return;
  event.stopPropagation();
  event.preventDefault();
  const side = direction[key],
    distance = (event.shiftKey ? 10 : 1) / props.viewport.view().zoom;
  const op = stepHandle(elements, edit, side, distance);
  if (op) props.state.commit([op]);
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
        const bend = () => bendPosition(line().item, line().route);
        return (
          <>
            <For each={['fromId', 'toId'] as const}>
              {(field) => (
                <button
                  class="endpoint"
                  onKeyDown={(event) => handleKey(event, props)}
                  data-wire={line().item.id}
                  data-endpoint={field}
                  title="Drag to reconnect or release in empty space. Arrow keys change sides."
                  aria-label={field === 'fromId' ? 'Move start' : 'Move end'}
                  style={pos(field === 'fromId' ? line().route.start : line().route.end)}
                />
              )}
            </For>
            <Show when={selected()}>
              <button
                class="endpoint bend"
                onKeyDown={(event) => handleKey(event, props)}
                data-wire={line().item.id}
                data-endpoint="waypoint"
                title="Drag to bend the connector"
                aria-label="Move bend"
                style={pos(bend())}
              />
            </Show>
          </>
        );
      }}
    </Show>
  );
}
