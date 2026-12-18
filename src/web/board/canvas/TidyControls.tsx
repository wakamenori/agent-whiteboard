import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import {
  getElement,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type Point,
} from '../../../shared';
import type { Session } from '../session';
import { content } from './actions';
import type { Rect } from './geometry';
import {
  detectTidyGrid,
  dragTidyGrid,
  neighborCell,
  swapCells,
  tidyChange,
  tidyGuides,
  tidyTargetsChanged,
  withGap,
  type TidyAxis,
  type TidyGrid,
  type TidyGuides,
  type TidyHandle,
} from './tidy';
import type { Viewport } from './viewport';

export interface TidyControlsProps {
  board: () => BoardDocument;
  items: () => BoardElement[];
  viewport: Viewport;
  session: Session;
  preview: (value: BoardElements | undefined) => void;
  locked: () => ReadonlySet<string>;
}

interface Drag {
  readonly handle: TidyHandle;
  readonly pointer: number;
  /** Screen coordinates. */
  readonly start: Point;
  readonly at: Point;
  readonly base: TidyGrid;
  /** World cells when the drag began, which a dragged cell lands on. */
  readonly cells: readonly Rect[];
  /** Board elements when the drag began, to notice concurrent changes to the grid. */
  readonly snapshot: BoardElements;
  readonly grid: TidyGrid;
  readonly preview: BoardElements;
}

const STALE = 'The selection changed while dragging, so nothing was moved.';
const AXIS_NAMES = { column: 'Column', row: 'Row' } as const;

const clientPoint = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY });
const gapOf = (grid: TidyGrid | undefined, axis: TidyAxis) =>
  axis === 'column' ? grid?.columnGap : grid?.rowGap;

function describeGrid(before: TidyGrid, after: TidyGrid): string {
  if (after.columnGap !== before.columnGap) return `Column spacing ${after.columnGap}`;
  if (after.rowGap !== before.rowGap) return `Row spacing ${after.rowGap}`;
  const moved = after.order.flatMap((id, index) => (before.order[index] === id ? [] : [index + 1]));
  return `Swapped positions ${moved.join(' and ')}`;
}

function createTidy(props: TidyControlsProps) {
  const ids = createMemo(() =>
    props
      .items()
      .map(({ id }) => id)
      .join(' '),
  );
  const detected = createMemo(() => detectTidyGrid(props.board(), ids().split(' ')));
  const [drag, setDrag] = createSignal<Drag>();
  const [status, setStatus] = createSignal({ text: '', problem: false });
  // Handlers read this copy because Solid applies signal writes at the next flush.
  let active: Drag | undefined;
  const track = (next: Drag | undefined) => {
    active = next;
    setDrag(next);
  };

  const grid = () => drag()?.grid ?? detected();
  const guides = createMemo(() => {
    const current = grid();
    const preview = drag()?.preview;
    const elements = props.board().elements;
    return current && tidyGuides(preview ? { ...elements, ...preview } : elements, current);
  });
  const report = (text: string, problem = false) => setStatus({ text, problem });

  function reportLocked(id: string) {
    const element = getElement(props.board().elements, id);
    const name = element ? content(element) || element.type : id;
    report(`Unlock “${name}” to change this layout.`, true);
  }

  function apply(next: TidyGrid, before: TidyGrid): boolean {
    const change = tidyChange(props.board(), next, props.locked());
    if (change.kind === 'locked') {
      reportLocked(change.id);
      return false;
    }
    if (!change.operations.length || !props.session.commit(change.operations)) return false;
    report(describeGrid(before, next));
    return true;
  }

  function release() {
    if (!active) return;
    track(undefined);
    props.preview(undefined);
  }
  onCleanup(release);

  function begin(event: PointerEvent, handle: TidyHandle) {
    const base = detected();
    const cells = guides()?.cells;
    const target = event.currentTarget;
    if (active || !base || !cells || event.button !== 0 || !(target instanceof Element)) return;
    event.preventDefault();
    target.setPointerCapture(event.pointerId);
    const at = clientPoint(event);
    const snapshot = props.board().elements;
    report('');
    track({
      handle,
      pointer: event.pointerId,
      start: at,
      at,
      base,
      cells,
      snapshot,
      grid: base,
      preview: {},
    });
  }

  function move(event: PointerEvent) {
    const current = active;
    if (!current || current.pointer !== event.pointerId) return;
    if (tidyTargetsChanged(current.snapshot, props.board().elements, current.base)) {
      release();
      report(STALE, true);
      return;
    }
    const at = clientPoint(event);
    const { world } = props.viewport;
    const next = dragTidyGrid(
      current.base,
      current.handle,
      world(current.start),
      world(at),
      current.cells,
    );
    const change = tidyChange(props.board(), next, props.locked());
    if (change.kind === 'locked') {
      reportLocked(change.id);
      track({ ...current, at });
      return;
    }
    props.preview(Object.keys(change.preview).length ? change.preview : undefined);
    track({ ...current, at, grid: next, preview: change.preview });
  }

  function finish(event: PointerEvent) {
    const current = active;
    if (!current || current.pointer !== event.pointerId) return;
    release();
    if (tidyTargetsChanged(current.snapshot, props.board().elements, current.base)) {
      report(STALE, true);
    } else {
      apply(current.grid, current.base);
    }
  }

  function cancel(event: PointerEvent) {
    if (active?.pointer === event.pointerId) release();
  }

  /** Arrow keys swap the cell with its neighbour. Returns whether the grid changed. */
  function cellKey(event: KeyboardEvent, id: string): boolean {
    if (event.key === 'Escape' && active) {
      event.preventDefault();
      release();
      return false;
    }
    if (!event.key.startsWith('Arrow') || event.altKey || event.ctrlKey || event.metaKey) {
      return false;
    }
    // The canvas would otherwise nudge the whole selection.
    event.preventDefault();
    const current = detected();
    if (!current || active) return false;
    const index = current.order.indexOf(id);
    const to = neighborCell(current, index, event.key);
    return to !== undefined && apply(swapCells(current, index, to), current);
  }

  function setGap(axis: TidyAxis, input: HTMLInputElement) {
    const current = detected();
    const value = input.valueAsNumber;
    if (current && Number.isFinite(value) && apply(withGap(current, axis, value), current)) return;
    input.value = String(gapOf(current, axis) ?? '');
  }

  // Cells keep their DOM order during a drag, because moving a node drops its pointer capture.
  const cellIds = () => drag()?.base.order ?? grid()?.order ?? [];
  const pointer = { begin, move, finish, cancel };
  return { grid, guides, drag, status, cellIds, pointer, cellKey, setGap };
}

type Tidy = ReturnType<typeof createTidy>;

/** Pointer handlers for a handle whose meaning is read when the drag starts. */
function handlers(tidy: Tidy, handle: () => TidyHandle) {
  return {
    onPointerDown: (event: PointerEvent) => tidy.pointer.begin(event, handle()),
    onPointerMove: tidy.pointer.move,
    onPointerUp: tidy.pointer.finish,
    onPointerCancel: tidy.pointer.cancel,
    onLostPointerCapture: tidy.pointer.cancel,
  };
}

function GapHandles(props: {
  tidy: Tidy;
  axis: TidyAxis;
  gaps: readonly Rect[];
  screen: (rect: Rect) => Rect;
}) {
  const style = (rect: Rect) => {
    const { x, y, width, height } = props.screen(rect);
    return props.axis === 'column'
      ? { left: x + width / 2 + 'px', top: y + 'px', height: height + 'px' }
      : { left: x + 'px', top: y + height / 2 + 'px', width: width + 'px' };
  };
  return (
    <For each={props.gaps} keyed={false}>
      {(gap) => (
        <div
          class={'tidy-gap tidy-gap-' + props.axis}
          aria-hidden="true"
          style={style(gap())}
          {...handlers(props.tidy, () => ({ kind: 'gap', axis: props.axis }))}
        />
      )}
    </For>
  );
}

function CellHandles(props: {
  tidy: Tidy;
  guides: TidyGuides;
  viewport: Viewport;
  board: () => BoardDocument;
}) {
  const buttons = new Map<string, HTMLButtonElement>();
  return (
    <For each={props.tidy.cellIds()}>
      {(id) => {
        const index = () => props.tidy.grid()?.order.indexOf(id) ?? -1;
        const at = () => {
          const current = props.tidy.drag();
          if (current?.handle.kind === 'cell' && current.base.order[current.handle.index] === id)
            return current.at;
          const cell = props.guides.cells[index()];
          return (
            cell &&
            props.viewport.screen({ x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 })
          );
        };
        const name = () => {
          const element = getElement(props.board().elements, id);
          const text = (element ? content(element) : '').trim().slice(0, 40) || id;
          return `Move “${text}”, position ${index() + 1} of ${props.guides.cells.length}`;
        };
        return (
          <Show when={at()}>
            {(point) => (
              <button
                ref={(el) => buttons.set(id, el)}
                class="tidy-cell"
                title="Drag or use the arrow keys to swap places"
                aria-label={name()}
                style={{ left: point().x + 'px', top: point().y + 'px' }}
                onKeyDown={(event) => {
                  // A reordered list moves this node, which drops focus.
                  if (props.tidy.cellKey(event, id))
                    buttons.get(id)?.focus({ preventScroll: true });
                }}
                {...handlers(props.tidy, () => ({ kind: 'cell', index: index() }))}
              />
            )}
          </Show>
        );
      }}
    </For>
  );
}

function TidyPanel(props: { tidy: Tidy; anchor: Point }) {
  return (
    <div
      class="panel tidy-panel"
      role="group"
      aria-label="Grid spacing"
      style={{ '--anchor-x': props.anchor.x + 'px', '--selection-bottom': props.anchor.y + 'px' }}
    >
      <For each={['column', 'row'] as const}>
        {(axis) => (
          <Show when={gapOf(props.tidy.grid(), axis) !== undefined}>
            <label class="tidy-field" title={`${AXIS_NAMES[axis]} spacing`}>
              <span aria-hidden="true">{axis === 'column' ? '↔' : '↕'}</span>
              <input
                type="number"
                min="0"
                step="4"
                aria-label={`${AXIS_NAMES[axis]} spacing`}
                value={gapOf(props.tidy.grid(), axis)}
                onChange={(event) => props.tidy.setGap(axis, event.currentTarget)}
              />
            </label>
          </Show>
        )}
      </For>
      <span class={['tidy-status', { problem: props.tidy.status().problem }]} role="status">
        {props.tidy.status().text}
      </span>
    </div>
  );
}

/**
 * Spacing and order handles for a selection that already forms a grid, such as one the Grid
 * layout made. Mount it while the select tool can manage a selection of two or more elements.
 */
export function TidyControls(props: TidyControlsProps) {
  const tidy = createTidy(props);
  const screen = (rect: Rect): Rect => {
    const zoom = props.viewport.view().zoom;
    return { ...props.viewport.screen(rect), width: rect.width * zoom, height: rect.height * zoom };
  };
  const value = () => {
    const current = tidy.drag();
    if (current?.handle.kind !== 'gap') return undefined;
    return { text: String(gapOf(current.grid, current.handle.axis) ?? 0), at: current.at };
  };
  const landing = () => {
    const current = tidy.drag();
    if (current?.handle.kind !== 'cell') return undefined;
    const id = current.base.order[current.handle.index] ?? '';
    const index = current.grid.order.indexOf(id);
    return index === current.handle.index ? undefined : tidy.guides()?.cells[index];
  };

  return (
    <Show when={tidy.guides()}>
      {(guides) => (
        <div class={['tidy', { dragging: !!tidy.drag() }]}>
          <GapHandles tidy={tidy} axis="column" gaps={guides().columnGaps} screen={screen} />
          <GapHandles tidy={tidy} axis="row" gaps={guides().rowGaps} screen={screen} />
          <Show when={landing()}>
            {(rect) => {
              const box = () => screen(rect());
              return (
                <div
                  class="tidy-landing"
                  style={{
                    left: box().x + 'px',
                    top: box().y + 'px',
                    width: box().width + 'px',
                    height: box().height + 'px',
                  }}
                />
              );
            }}
          </Show>
          <CellHandles
            tidy={tidy}
            guides={guides()}
            viewport={props.viewport}
            board={props.board}
          />
          <Show when={value()}>
            {(label) => (
              <div
                class="tidy-value"
                style={{ left: label().at.x + 'px', top: label().at.y + 'px' }}
              >
                {label().text}
              </div>
            )}
          </Show>
          <TidyPanel
            tidy={tidy}
            anchor={{
              x: screen(guides().frame).x + screen(guides().frame).width / 2,
              y: screen(guides().frame).y + screen(guides().frame).height,
            }}
          />
        </div>
      )}
    </Show>
  );
}
