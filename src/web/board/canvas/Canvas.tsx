import { createMemo, createSignal, flush, For, onSettled, Show } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  estimateElementSize,
  getElement,
  isBox,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ElementPatch,
  type Point,
  type ShapeKind,
  type UpsertElementInput,
} from '../../../shared';
import { createLabels } from '../LabelEditor';
import type { Session } from '../session';
import {
  adopt,
  arrange,
  duplicate,
  expanded,
  membershipOperations,
  moveOperations,
  outerParent,
  resize,
} from './actions';
import { Box, content, Edge, position } from './Elements';
import {
  bounds,
  center,
  connection,
  curve,
  getBox,
  resolveEdgeLabelPositions,
  sectionAt,
  snapTarget,
  type Rect,
} from './geometry';
import { resolveShortcut, type Shortcut, type Tool } from './shortcuts';
import { Properties, Toolbar } from './Toolbar';
import type { Viewport } from './viewport';

type Gesture = { pointer: number; start: Point } & (
  | { type: 'pan'; initial: Point & { zoom: number } }
  | { type: 'move'; boxes: BoxElement[] }
  | { type: 'resize'; box: BoxElement; corner: string }
  | { type: 'marquee'; keep: string[] }
  | { type: 'link'; box: BoxElement }
);
const point = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY });
const hitId = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-id]')?.dataset.id : undefined;
const editingInput = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('textarea,input,select,dialog,[contenteditable]');

export function Canvas(props: {
  board: () => BoardDocument;
  session: Session;
  viewport: Viewport;
}) {
  const view = () => props.viewport.view();
  const world = (p: Point) => props.viewport.world(p);
  const screen = (p: Point) => props.viewport.screen(p);
  const select = (ids: string[]) => props.session.select(ids);
  const selection = () => props.session.selection();
  const commit: Session['commit'] = (change, record) => props.session.commit(change, record);
  const elements = () => props.board().elements;
  const labels = createLabels(() => props.board());
  const [tool, setTool] = createSignal<Tool>('select');
  const [kind, setKind] = createSignal<ShapeKind>('rounded');
  const [space, setSpace] = createSignal(false);
  const [source, setSource] = createSignal<string>();
  const [editing, setEditing] = createSignal<BoardElement>();
  const [gesture, setGesture] = createSignal<Gesture>();
  const [preview, setPreview] = createSignal<BoardElements>();
  const [marquee, setMarquee] = createSignal<Rect>();
  const [cursor, setCursor] = createSignal<Point>();
  let surface: HTMLDivElement | undefined;
  const heldArrows = new Set<string>();
  let nudging: { boxes: BoxElement[]; x: number; y: number } | undefined;
  const touches = new Map<number, Point>();

  function pinch() {
    const [a, b] = touches.values();
    if (!a || !b) return;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  // Only overlay the in-progress items. All other elements stay live while dragging or typing.
  const visible = createMemo(() => {
    const draft = editing();
    if (draft) return { ...elements(), [draft.id]: draft };
    return preview() ? { ...elements(), ...preview() } : elements();
  });
  const keys = createMemo(() => Object.keys(visible()));
  const selected = createMemo(() => selection().flatMap((id) => getElement(visible(), id) ?? []));
  const single = createMemo(() => {
    const e = selected()[0];
    return e && selected().length === 1 && isBox(e) ? e : undefined;
  });
  const selectionRect = createMemo(() => {
    const rects: Rect[] = [];
    for (const e of selected()) {
      if (isBox(e)) rects.push(e);
      else {
        const line = connection(visible(), e);
        if (line) rects.push({ ...line.mid, width: 0, height: 0 });
      }
    }
    if (!rects.length) return;
    const box = bounds(rects);
    return { ...screen(box), width: box.width * view().zoom, height: box.height * view().zoom };
  });
  const snappedTarget = createMemo(() => {
    const fromId = source();
    const end = cursor();
    if (!fromId || !end) return undefined;
    return snapTarget(visible(), end, fromId, 32 / view().zoom);
  });
  const wire = createMemo(() => {
    const from = getBox(visible(), source());
    const end = cursor();
    if (!from || !end) return undefined;
    const target = snappedTarget();
    return target ? curve(from, target) : curve(from, { ...end, width: 0, height: 0 });
  });
  const snapRect = createMemo(() => {
    const target = snappedTarget();
    if (!target) return undefined;
    return {
      ...screen(target),
      width: target.width * view().zoom,
      height: target.height * view().zoom,
    };
  });

  function choose(next: Tool) {
    setSource(undefined);
    setCursor(undefined);
    setTool(next);
  }

  function finish(value?: string) {
    const draft = editing();
    if (!draft) return;
    setEditing(undefined);
    if (value === undefined || content(draft) === value) return;
    if (!getElement(elements(), draft.id)) {
      props.session.setError('This item was deleted during editing.');
      return;
    }
    const field =
      draft.type === 'section' ? 'title' : draft.type === 'connector' ? 'label' : 'text';
    commit([{ op: 'update', id: draft.id, patch: { [field]: value } }]);
  }

  function insert(type: BoxElement['type'], at: Point) {
    const id = type + '_' + nanoid(10);
    const size =
      type === 'section'
        ? estimateElementSize('section', '')
        : type === 'sticky'
          ? { width: 192, height: 176 }
          : type === 'shape'
            ? { width: 180, height: kind() === 'diamond' ? 140 : 104 }
            : { width: 180, height: 36 };
    const common = {
      id,
      ...size,
      x: Math.round(at.x - size.width / 2),
      y: Math.round(at.y - size.height / 2),
      sectionId: sectionAt(elements(), at),
    };
    if (type === 'section') common.sectionId = outerParent(elements(), common);
    const element: UpsertElementInput =
      type === 'section'
        ? { ...common, type, title: 'Section' }
        : type === 'shape'
          ? { ...common, type, text: '', shape: kind() }
          : { ...common, type, text: '' };
    const contents = type === 'section' ? membershipOperations(elements(), common) : [];
    if (commit([{ op: 'upsert', element }, ...contents])) {
      choose('select');
      select([id]);
      setEditing(getElement(elements(), id));
    }
  }

  function connect(fromId: string, toId: string) {
    if (fromId !== toId) {
      const id = 'connector_' + nanoid(10);
      if (commit([{ op: 'upsert', element: { id, type: 'connector', fromId, toId } }]))
        select([id]);
    }
    choose('select');
  }

  function remove() {
    if (selected().length) commit(selected().map((e) => ({ op: 'delete', id: e.id })));
  }

  function update(patch: ElementPatch) {
    commit(selected().map((e) => ({ op: 'update', id: e.id, patch })));
  }

  function down(event: PointerEvent) {
    finishNudge();
    if (editingInput(event.target) || event.button > 1) return;
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, point(event));
      if (touches.size > 1) {
        cancel();
        for (const pointer of touches.keys()) surface?.setPointerCapture(pointer);
        return;
      }
    }
    if (gesture()) return;
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    surface?.focus({ preventScroll: true });
    const start = point(event);
    const at = world(start);
    const begin = (action: Gesture) => {
      surface?.setPointerCapture(event.pointerId);
      setGesture(action);
    };
    const base = { start, pointer: event.pointerId };
    const active = tool();
    if (space() || active === 'hand' || event.button === 1)
      return begin({ ...base, type: 'pan', initial: view() });

    const id = hitId(event.target);
    const item = id ? getElement(elements(), id) : undefined;
    if (active === 'connector') {
      if (source()) {
        const target = snappedTarget() ?? getBox(elements(), id);
        if (target) return connect(source()!, target.id);
        return setSource(undefined);
      }
      const startBox =
        getBox(elements(), id) ?? snapTarget(elements(), at, undefined, 24 / view().zoom);
      if (!startBox) return setSource(undefined);
      select([startBox.id]);
      setSource(startBox.id);
      setCursor(at);
      return begin({ ...base, type: 'link', box: startBox });
    }
    if (active !== 'select') return insert(active, at);
    const handle = (event.target as HTMLElement).dataset.handle;
    const box = single();
    if (handle && box) {
      if (handle === 'link') {
        setSource(box.id);
        setCursor(at);
        return begin({ ...base, type: 'link', box });
      }
      return begin({ ...base, type: 'resize', box, corner: handle });
    }
    if (!item) {
      if (!event.shiftKey) select([]);
      return begin({ ...base, type: 'marquee', keep: selection() });
    }
    if (event.shiftKey) {
      select(
        selection().includes(item.id)
          ? selection().filter((key) => key !== item.id)
          : [...selection(), item.id],
      );
      return;
    }
    if (!selection().includes(item.id)) select([item.id]);
    if (isBox(item))
      begin({
        ...base,
        type: 'move',
        boxes: expanded(adopt(elements(), selected()), selected()).filter(isBox),
      });
  }

  function move(event: PointerEvent) {
    const current = point(event);
    if (touches.has(event.pointerId)) {
      const before = pinch();
      touches.set(event.pointerId, current);
      const after = pinch();
      if (before && after && before.distance) {
        props.viewport.zoomBy(after.distance / before.distance, before);
        flush();
        props.viewport.setView((v) => ({
          ...v,
          x: v.x + after.x - before.x,
          y: v.y + after.y - before.y,
        }));
        return;
      }
    }
    if (source()) setCursor(world(current));
    const action = gesture();
    if (!action || action.pointer !== event.pointerId) return;
    const dx = current.x - action.start.x;
    const dy = current.y - action.start.y;
    if (action.type === 'pan') {
      props.viewport.setView({
        ...action.initial,
        x: action.initial.x + dx,
        y: action.initial.y + dy,
      });
      return;
    }
    if (!preview() && !marquee() && Math.hypot(dx, dy) < 3) return;
    const delta = { x: Math.round(dx / view().zoom), y: Math.round(dy / view().zoom) };
    if (action.type === 'resize') {
      setPreview({ [action.box.id]: resize(action.box, action.corner, delta) });
    } else if (action.type === 'move') {
      const moved: BoardElements = {};
      for (const e of action.boxes) moved[e.id] = { ...e, x: e.x + delta.x, y: e.y + delta.y };
      setPreview(moved);
    } else if (action.type === 'marquee') {
      const rect = {
        x: Math.min(current.x, action.start.x),
        y: Math.min(current.y, action.start.y),
        width: Math.abs(dx),
        height: Math.abs(dy),
      };
      setMarquee(rect);
      const a = world(rect);
      const b = world({ x: rect.x + rect.width, y: rect.y + rect.height });
      const ids = new Set(action.keep);
      for (const e of Object.values(elements()).filter(isBox)) {
        const inside =
          e.type === 'section'
            ? e.x >= a.x && e.y >= a.y && e.x + e.width <= b.x && e.y + e.height <= b.y
            : e.x <= b.x && e.y <= b.y && e.x + e.width >= a.x && e.y + e.height >= a.y;
        if (inside) ids.add(e.id);
      }
      if (ids.size !== selection().length || selection().some((id) => !ids.has(id)))
        select([...ids]);
    }
  }

  /** Shows the move at once and saves it when the last arrow key is released, so holding it stays one undo step. */
  function nudge(x: number, y: number) {
    nudging ??= {
      boxes: expanded(adopt(elements(), selected()), selected()).filter(isBox),
      x: 0,
      y: 0,
    };
    nudging.x += x;
    nudging.y += y;
    const moved: BoardElements = {};
    for (const e of nudging.boxes) moved[e.id] = { ...e, x: e.x + nudging.x, y: e.y + nudging.y };
    setPreview(moved);
  }

  function finishNudge() {
    heldArrows.clear();
    if (!nudging) return;
    const { x, y } = nudging;
    nudging = undefined;
    const operations = x || y ? moveOperations(elements(), preview() ?? {}, false) : [];
    if (operations.length) commit(operations);
    setPreview(undefined);
  }

  function zoomToSelection() {
    const targets: BoardElements = {};
    for (const e of selected()) {
      const ids = e.type === 'connector' ? [e.fromId, e.toId] : [e.id];
      for (const id of ids) {
        const box = getBox(elements(), id);
        if (box) targets[id] = box;
      }
    }
    if (Object.keys(targets).length) props.viewport.fit(targets, Infinity);
  }

  function run(shortcut: Shortcut) {
    switch (shortcut.type) {
      case 'tool':
        if (shortcut.kind) setKind(shortcut.kind);
        return choose(shortcut.tool);
      case 'zoom':
        if (shortcut.to === 'fit') return props.viewport.fit(elements());
        if (shortcut.to === 'selection') return zoomToSelection();
        return props.viewport.zoomBy(
          shortcut.to === 'in' ? 1.2 : shortcut.to === 'out' ? 1 / 1.2 : 1 / view().zoom,
        );
      case 'nudge':
        return nudge(shortcut.x, shortcut.y);
      case 'undo':
      case 'redo':
        // Board.tsx handles Cmd/Ctrl+Z across both Canvas and Table views.
        return;
      case 'selectAll':
        choose('select');
        return select(Object.keys(elements()));
      case 'duplicate': {
        const { ids, operations } = duplicate(elements(), selected());
        if (operations.length && commit(operations)) select(ids);
      }
    }
  }

  function cancel() {
    const action = gesture();
    if (action && surface?.hasPointerCapture(action.pointer))
      surface.releasePointerCapture(action.pointer);
    if (action?.type === 'link') setSource(undefined);
    heldArrows.clear();
    nudging = undefined;
    setGesture(undefined);
    setPreview(undefined);
    setMarquee(undefined);
  }

  function up(event: PointerEvent) {
    touches.delete(event.pointerId);
    const action = gesture();
    if (!action || action.pointer !== event.pointerId) return;
    if (action.type === 'link') {
      const dragged =
        Math.hypot(event.clientX - action.start.x, event.clientY - action.start.y) >= 8;
      const target =
        snappedTarget() ??
        getBox(elements(), hitId(document.elementFromPoint(event.clientX, event.clientY)));
      if (target && target.id !== action.box.id) {
        connect(action.box.id, target.id);
      } else if (tool() === 'connector' && !dragged) {
        // Click-to-click connector mode: keep source active for the second click.
        if (surface?.hasPointerCapture(action.pointer))
          surface.releasePointerCapture(action.pointer);
        setGesture(undefined);
        return;
      }
    } else if (preview()) {
      const ops = moveOperations(elements(), preview()!, action.type === 'resize');
      if (ops.length) commit(ops);
    }
    cancel();
  }

  function edit(event: MouseEvent) {
    if (tool() !== 'select' || space() || editing()) return;
    const id = hitId(document.elementFromPoint(event.clientX, event.clientY));
    if (id) {
      select([id]);
      setEditing(getElement(elements(), id));
    }
  }

  function wheel(event: WheelEvent) {
    if (editingInput(event.target) && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    if (event.ctrlKey || event.metaKey)
      props.viewport.zoomBy(Math.exp(-event.deltaY * factor * 0.008), point(event));
    else
      props.viewport.setView((v) => ({
        ...v,
        x: v.x - event.deltaX * factor,
        y: v.y - event.deltaY * factor,
      }));
  }

  function flushNudgeBeforeHistoryShortcut(event: KeyboardEvent) {
    if (
      !event.isComposing &&
      !editingInput(event.target) &&
      !event.altKey &&
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === 'z'
    ) {
      finishNudge();
    }
  }

  function keyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || editingInput(event.target) || event.altKey) {
      return;
    }
    const key = event.key.toLowerCase();
    const shortcut = resolveShortcut(event);
    // Shift only changes the step, and Escape discards the move below.
    if (shortcut?.type !== 'nudge' && key !== 'shift' && key !== 'escape') finishNudge();
    if (
      (key === 'enter' || key === ' ') &&
      event.target instanceof Element &&
      event.target.closest('.inspector button, .inspector summary')
    )
      return;
    if (key === 'escape') {
      cancel();
      choose('select');
      select([]);
    } else if (gesture()) return;
    else if (shortcut) {
      if (shortcut.type === 'nudge' && !selected().some(isBox)) return;
      if (shortcut.type === 'nudge') heldArrows.add(key);
      run(shortcut);
    } else if (event.metaKey || event.ctrlKey) return;
    else if (key === 'enter' && selected().length === 1) {
      setEditing(selected()[0]);
    } else if (key === 'delete' || key === 'backspace') remove();
    else if (key === ' ') setSpace(true);
    else return;
    event.preventDefault();
  }

  onSettled(() => {
    const el = surface;
    if (!el) return;
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === ' ') setSpace(false);
      if (heldArrows.delete(event.key.toLowerCase()) && !heldArrows.size) finishNudge();
    };
    const blur = () => {
      finishNudge();
      setSpace(false);
      touches.clear();
      cancel();
    };
    el.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', flushNudgeBeforeHistoryShortcut, { capture: true });
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', blur);
    return () => {
      finishNudge();
      el.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', flushNudgeBeforeHistoryShortcut, { capture: true });
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', blur);
    };
  });

  const spacing = () =>
    view().zoom * 24 * 2 ** Math.max(0, Math.ceil(Math.log2(0.5 / view().zoom)));
  const canManage = () => !editing() && !gesture() && tool() === 'select';
  const labelPositions = createMemo(() => resolveEdgeLabelPositions(visible()));
  return (
    <>
      <div
        class="surface dotted"
        ref={(el) => {
          surface = el;
        }}
        tabindex={-1}
        aria-label="Whiteboard canvas"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onDblClick={edit}
        onPointerCancel={(event) => {
          touches.delete(event.pointerId);
          cancel();
        }}
        style={{
          'background-position': `${view().x}px ${view().y}px`,
          'background-size': `${spacing()}px ${spacing()}px`,
          cursor:
            gesture()?.type === 'pan'
              ? 'grabbing'
              : space() || tool() === 'hand'
                ? 'grab'
                : tool() === 'select'
                  ? 'default'
                  : 'crosshair',
        }}
      >
        <div
          class="layer"
          style={{
            transform: `translate(${view().x}px, ${view().y}px) scale(${view().zoom})`,
            '--zoom': view().zoom,
          }}
        >
          <For each={keys()}>
            {(id) => {
              const e = createMemo(() => getElement(visible(), id));
              const box = () => {
                const item = e();
                return item && isBox(item) ? item : undefined;
              };
              const edge = () => {
                const item = e();
                return item?.type === 'connector' ? item : undefined;
              };
              return (
                <>
                  <Show when={box()}>
                    {(item) => (
                      <Box
                        element={item()}
                        labels={labels()}
                        selected={selection().includes(id)}
                        editing={editing()?.id === id}
                        finish={finish}
                      />
                    )}
                  </Show>
                  <Show when={edge()}>
                    {(item) => (
                      <Edge
                        element={item()}
                        elements={visible()}
                        labelPos={labelPositions()[id]}
                        selected={selection().includes(id)}
                        editing={editing()?.id === id}
                        finish={finish}
                      />
                    )}
                  </Show>
                </>
              );
            }}
          </For>
          <Show when={wire()}>
            {(line) => (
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
                  d={line().path}
                  stroke="#6945ed"
                  stroke-width={snappedTarget() ? 2.5 : 2}
                  stroke-dasharray={snappedTarget() ? undefined : '6 4'}
                  marker-end="url(#ghost-arrow)"
                />
                <Show when={snappedTarget()}>
                  <circle
                    cx={line().end.x}
                    cy={line().end.y}
                    r="5"
                    fill="#6945ed"
                    stroke="white"
                    stroke-width="2"
                  />
                </Show>
              </svg>
            )}
          </Show>
        </div>
        <Show when={snapRect()}>
          {(rect) => <div class="snap-ring" style={position(rect())} />}
        </Show>
        <Show when={canManage() && single() && selectionRect()}>
          {(rect) => (
            <div class="handles" style={position(rect())}>
              <For each={['n', 'e', 's', 'w']}>
                {(edge) => <span class={`edge edge-${edge}`} data-handle={edge} />}
              </For>
              <For each={['nw', 'ne', 'se', 'sw']}>
                {(corner) => <span class={corner} data-handle={corner} />}
              </For>
              <For each={['n', 'e', 's', 'w']}>
                {(side) => (
                  <span class={`link-${side}`} data-handle="link" title="Drag to connect" />
                )}
              </For>
            </div>
          )}
        </Show>
        <Show when={marquee()}>{(rect) => <div class="marquee" style={position(rect())} />}</Show>
        <Show when={!keys().length && tool() === 'select'}>
          <div class="canvas-hint">
            Choose a tool below or press <kbd>S</kbd> to add a sticky note
          </div>
        </Show>
      </div>
      <Show when={canManage() && selectionRect()}>
        {(rect) => (
          <Properties
            items={selected()}
            x={center(rect()).x}
            y={rect().y - 16}
            remove={remove}
            update={update}
          />
        )}
      </Show>
      <Show when={tool() === 'connector'}>
        <div class="panel linking">{source() ? 'Choose the target' : 'Choose the source'}</div>
      </Show>
      <Toolbar
        active={tool()}
        choose={choose}
        kind={kind()}
        setKind={setKind}
        layout={(mode) => {
          const ops = arrange(elements(), selected(), mode);
          if (ops.length && commit(ops)) props.viewport.fit(elements());
        }}
      />
    </>
  );
}
