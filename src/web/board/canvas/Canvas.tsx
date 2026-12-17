import { createMemo, createSignal, flush, For, onSettled, Show } from 'solid-js';
import { nanoid } from 'nanoid';
import {
  getElement,
  isBox,
  type BoardDocument,
  type BoardElement,
  type BoardElements,
  type BoxElement,
  type ElementPatch,
  type Point,
  type ShapeKind,
} from '../../../shared';
import { isEditableEventTarget } from '../../ui/editKey';
import { createLabels } from '../LabelEditor';
import type { Session } from '../session';
import { arrange, duplicate, moveOperations } from './actions';
import { CanvasItem, CanvasOverlays, content, GhostWire } from './Elements';
import {
  center,
  curve,
  getBox,
  resolveEdgeLabelPositions,
  snapTarget,
  type Rect,
} from './geometry';
import {
  buildInsertedBoxOps,
  collectSelectionZoomTargets,
  computeCanvasCursor,
  computeCanvasSpacing,
  computePinch,
  computeSelectionWorldBounds,
  resolveCanvasKeyIntent,
  resolveGestureMovePlan,
  resolvePointerDownPlan,
  stepNudgeSession,
  type Gesture,
  type NudgeSession,
  type PointerDownPlan,
} from './gestures';
import { prepareCanvasHistoryShortcut, type Shortcut, type Tool } from './shortcuts';
import { Properties, Toolbar } from './Toolbar';
import type { Viewport } from './viewport';

const point = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY });
const hitId = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-id]')?.dataset.id : undefined;
const editingInput = (target: EventTarget | null) => isEditableEventTarget(target);

interface CanvasProps {
  board: () => BoardDocument;
  session: Session;
  viewport: Viewport;
}

function createCanvasState(props: CanvasProps) {
  const view = () => props.viewport.view();
  const toScreenRect = (box: Rect | undefined) =>
    box
      ? {
          ...props.viewport.screen(box),
          width: box.width * view().zoom,
          height: box.height * view().zoom,
        }
      : undefined;
  const select = (ids: string[]) => props.session.select(ids);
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

  const visible = createMemo(() => {
    const draft = editing();
    if (draft) return { ...elements(), [draft.id]: draft };
    const activePreview = preview();
    return activePreview ? { ...elements(), ...activePreview } : elements();
  });
  const keys = createMemo(() => Object.keys(visible()));
  const selected = createMemo(() =>
    props.session.selection().flatMap((id) => getElement(visible(), id) ?? []),
  );
  const single = createMemo(() => {
    const e = selected()[0];
    return e && selected().length === 1 && isBox(e) ? e : undefined;
  });
  const selectionRect = createMemo(() =>
    toScreenRect(computeSelectionWorldBounds(visible(), selected())),
  );
  const snappedTarget = createMemo(() => {
    const fromId = source();
    const end = cursor();
    return fromId && end ? snapTarget(visible(), end, fromId, 32 / view().zoom) : undefined;
  });
  const wire = createMemo(() => {
    const from = getBox(visible(), source());
    const end = cursor();
    if (!from || !end) return undefined;
    const target = snappedTarget();
    return target ? curve(from, target) : curve(from, { ...end, width: 0, height: 0 });
  });
  const snapRect = createMemo(() => toScreenRect(snappedTarget()));
  const labelPositions = createMemo(() => resolveEdgeLabelPositions(visible()));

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
    if (commit(buildInsertedBoxOps(elements(), id, type, kind(), at))) {
      choose('select');
      select([id]);
      setEditing(getElement(elements(), id));
    }
  }

  function connect(fromId: string, toId: string) {
    if (fromId !== toId) {
      const id = 'connector_' + nanoid(10);
      if (commit([{ op: 'upsert', element: { id, type: 'connector', fromId, toId } }])) {
        select([id]);
      }
    }
    choose('select');
  }

  const remove = () => {
    if (selected().length) commit(selected().map((e) => ({ op: 'delete', id: e.id })));
  };
  const update = (patch: ElementPatch) => {
    commit(selected().map((e) => ({ op: 'update', id: e.id, patch })));
  };

  return {
    labels,
    tool,
    kind,
    setKind,
    space,
    setSpace,
    source,
    setSource,
    editing,
    setEditing,
    gesture,
    setGesture,
    preview,
    setPreview,
    marquee,
    setMarquee,
    setCursor,
    visible,
    keys,
    selected,
    single,
    selectionRect,
    snappedTarget,
    wire,
    snapRect,
    labelPositions,
    choose,
    finish,
    insert,
    connect,
    remove,
    update,
  };
}

type CanvasState = ReturnType<typeof createCanvasState>;

function createCanvasKeyboardController(
  props: CanvasProps,
  state: CanvasState,
  onCancelGesture: () => void,
) {
  const heldArrows = new Set<string>();
  let nudging: NudgeSession | undefined;
  const elements = () => props.board().elements;

  function discardNudge() {
    heldArrows.clear();
    nudging = undefined;
  }

  function nudge(x: number, y: number) {
    const next = stepNudgeSession(nudging, elements(), state.selected(), x, y);
    nudging = next.session;
    state.setPreview(next.preview);
  }

  function finishNudge() {
    heldArrows.clear();
    if (!nudging) return;
    const { x, y } = nudging;
    nudging = undefined;
    const operations = x || y ? moveOperations(elements(), state.preview() ?? {}, false) : [];
    if (operations.length) props.session.commit(operations);
    state.setPreview(undefined);
  }

  function runShortcut(shortcut: Shortcut) {
    if (shortcut.type === 'tool') {
      if (shortcut.kind) state.setKind(shortcut.kind);
      return state.choose(shortcut.tool);
    }
    if (shortcut.type === 'zoom') {
      if (shortcut.to === 'fit') return props.viewport.fit(elements());
      if (shortcut.to === 'selection') {
        const targets = collectSelectionZoomTargets(elements(), state.selected());
        if (Object.keys(targets).length) props.viewport.fit(targets, Infinity);
        return;
      }
      const zoom = props.viewport.view().zoom;
      const factor = shortcut.to === 'in' ? 1.2 : shortcut.to === 'out' ? 1 / 1.2 : 1 / zoom;
      return props.viewport.zoomBy(factor);
    }
    if (shortcut.type === 'nudge') return nudge(shortcut.x, shortcut.y);
    if (shortcut.type === 'selectAll') {
      state.choose('select');
      return props.session.select(Object.keys(elements()));
    }
    if (shortcut.type === 'duplicate') {
      const { ids, operations } = duplicate(elements(), state.selected(), () => nanoid(10));
      if (operations.length && props.session.commit(operations)) props.session.select(ids);
    }
  }

  function keyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || editingInput(event.target) || event.altKey) {
      return;
    }
    const insideInspectorControl =
      event.target instanceof Element &&
      Boolean(event.target.closest('.inspector button, .inspector summary'));
    const intent = resolveCanvasKeyIntent({
      event,
      hasGesture: Boolean(state.gesture()),
      selected: state.selected(),
      insideInspectorControl,
    });
    if (intent.flushNudge) finishNudge();
    if (intent.kind === 'ignore') return;
    if (intent.kind === 'escape') {
      onCancelGesture();
      state.choose('select');
      props.session.select([]);
    } else if (intent.kind === 'shortcut') {
      if (intent.trackArrowKey) heldArrows.add(intent.trackArrowKey);
      runShortcut(intent.shortcut);
    } else if (intent.kind === 'editSingle') state.setEditing(intent.element);
    else if (intent.kind === 'deleteSelection') state.remove();
    else if (intent.kind === 'holdSpace') state.setSpace(true);
    event.preventDefault();
  }

  function keyUp(event: KeyboardEvent) {
    if (event.key === ' ') state.setSpace(false);
    if (heldArrows.delete(event.key.toLowerCase()) && !heldArrows.size) finishNudge();
  }

  function captureHistory(event: KeyboardEvent) {
    prepareCanvasHistoryShortcut(event, Boolean(state.gesture()), finishNudge);
  }

  return { discardNudge, finishNudge, keyDown, keyUp, captureHistory };
}

function bindCanvasInteractions(props: CanvasProps, state: CanvasState) {
  let surface: HTMLDivElement | undefined;
  const touches = new Map<number, Point>();
  const keyboard = createCanvasKeyboardController(props, state, cancel);
  const elements = () => props.board().elements;
  const select = (ids: string[]) => props.session.select(ids);

  function beginGesture(action: Gesture) {
    surface?.setPointerCapture(action.pointer);
    state.setGesture(action);
  }

  function cancel() {
    const action = state.gesture();
    if (action && surface?.hasPointerCapture(action.pointer)) {
      surface.releasePointerCapture(action.pointer);
    }
    if (action?.type === 'link') state.setSource(undefined);
    keyboard.discardNudge();
    state.setGesture(undefined);
    state.setPreview(undefined);
    state.setMarquee(undefined);
  }

  function applyPointerDownPlan(plan: PointerDownPlan) {
    if (plan.kind === 'pan' || plan.kind === 'resize') return beginGesture(plan.gesture);
    if (plan.kind === 'connect') return state.connect(plan.fromId, plan.toId);
    if (plan.kind === 'clearSource') return state.setSource(undefined);
    if (plan.kind === 'insert') return state.insert(plan.boxType, plan.at);
    if (plan.kind === 'startLink') {
      if (plan.selectBox) select([plan.boxId]);
      state.setSource(plan.boxId);
      state.setCursor(plan.at);
      return beginGesture(plan.gesture);
    }
    if (plan.kind === 'marquee') {
      if (plan.clearSelection) select([]);
      return beginGesture(plan.gesture);
    }
    if (plan.kind === 'selectionOnly') return select(plan.nextSelection);
    if (plan.nextSelection) select(plan.nextSelection);
    if (plan.gesture) beginGesture(plan.gesture);
  }

  function down(event: PointerEvent) {
    keyboard.finishNudge();
    if (editingInput(event.target) || event.button > 1) return;
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, point(event));
      if (touches.size > 1) {
        cancel();
        for (const pointer of touches.keys()) surface?.setPointerCapture(pointer);
        return;
      }
    }
    if (state.gesture()) return;
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    surface?.focus({ preventScroll: true });
    const start = point(event);
    applyPointerDownPlan(
      resolvePointerDownPlan({
        pointerId: event.pointerId,
        button: event.button,
        shiftKey: event.shiftKey,
        start,
        at: props.viewport.world(start),
        view: props.viewport.view(),
        tool: state.tool(),
        space: state.space(),
        sourceId: state.source(),
        hitElementId: hitId(event.target),
        handle: event.target instanceof HTMLElement ? event.target.dataset.handle : undefined,
        singleBox: state.single(),
        snappedTarget: state.snappedTarget(),
        elements: elements(),
        selection: props.session.selection(),
      }),
    );
  }

  function move(event: PointerEvent) {
    const current = point(event);
    if (touches.has(event.pointerId)) {
      const before = computePinch(touches.values());
      touches.set(event.pointerId, current);
      const after = computePinch(touches.values());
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
    if (state.source()) state.setCursor(props.viewport.world(current));
    const action = state.gesture();
    if (!action || action.pointer !== event.pointerId) return;
    const plan = resolveGestureMovePlan({
      action,
      current,
      zoom: props.viewport.view().zoom,
      hasActiveOverlay: Boolean(state.preview() || state.marquee()),
      toWorld: (p) => props.viewport.world(p),
      elements: elements(),
      selection: props.session.selection(),
    });
    if (plan.kind === 'pan') props.viewport.setView(plan.view);
    else if (plan.kind === 'preview') state.setPreview(plan.preview);
    else if (plan.kind === 'marquee') {
      state.setMarquee(plan.rect);
      if (plan.nextSelection) select(plan.nextSelection);
    }
  }

  function up(event: PointerEvent) {
    touches.delete(event.pointerId);
    const action = state.gesture();
    if (!action || action.pointer !== event.pointerId) return;
    const activePreview = state.preview();
    if (action.type === 'link') {
      const dragged =
        Math.hypot(event.clientX - action.start.x, event.clientY - action.start.y) >= 8;
      const target =
        state.snappedTarget() ??
        getBox(elements(), hitId(document.elementFromPoint(event.clientX, event.clientY)));
      if (target && target.id !== action.box.id) {
        state.connect(action.box.id, target.id);
      } else if (state.tool() === 'connector' && !dragged) {
        if (surface?.hasPointerCapture(action.pointer)) {
          surface.releasePointerCapture(action.pointer);
        }
        state.setGesture(undefined);
        return;
      }
    } else if (activePreview) {
      const ops = moveOperations(elements(), activePreview, action.type === 'resize');
      if (ops.length) props.session.commit(ops);
    }
    cancel();
  }

  function edit(event: MouseEvent) {
    if (state.tool() !== 'select' || state.space() || state.editing()) return;
    const id = hitId(document.elementFromPoint(event.clientX, event.clientY));
    if (id) {
      select([id]);
      state.setEditing(getElement(elements(), id));
    }
  }

  function wheel(event: WheelEvent) {
    if (editingInput(event.target) && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    if (event.ctrlKey || event.metaKey) {
      props.viewport.zoomBy(Math.exp(-event.deltaY * factor * 0.008), point(event));
    } else {
      props.viewport.setView((v) => ({
        ...v,
        x: v.x - event.deltaX * factor,
        y: v.y - event.deltaY * factor,
      }));
    }
  }

  onSettled(() => {
    const el = surface;
    if (!el) return;
    const blur = () => {
      keyboard.finishNudge();
      state.setSpace(false);
      touches.clear();
      cancel();
    };
    el.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', keyboard.captureHistory, { capture: true });
    window.addEventListener('keydown', keyboard.keyDown);
    window.addEventListener('keyup', keyboard.keyUp);
    window.addEventListener('blur', blur);
    return () => {
      keyboard.finishNudge();
      el.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', keyboard.captureHistory, { capture: true });
      window.removeEventListener('keydown', keyboard.keyDown);
      window.removeEventListener('keyup', keyboard.keyUp);
      window.removeEventListener('blur', blur);
    };
  });

  return {
    setSurface: (el: HTMLDivElement) => {
      surface = el;
    },
    down,
    move,
    up,
    edit,
    pointerCancel: (event: PointerEvent) => {
      touches.delete(event.pointerId);
      cancel();
    },
  };
}

export function Canvas(props: CanvasProps) {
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
                visible={state.visible}
                labels={state.labels}
                selection={() => props.session.selection()}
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
          handleRect={() => (canManage() && state.single() ? state.selectionRect() : undefined)}
          marquee={state.marquee}
          showEmptyHint={() => !state.keys().length && state.tool() === 'select'}
        />
      </div>
      <Show when={canManage() && state.selectionRect()}>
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
      <Show when={state.tool() === 'connector'}>
        <div class="panel linking">
          {state.source() ? 'Choose the target' : 'Choose the source'}
        </div>
      </Show>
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
    </>
  );
}
