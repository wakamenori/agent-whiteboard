import { quickRequest } from './editor';
import { startWire, currentWire, moveWire, wireUpdate } from './connector';
import { flush, onSettled } from 'solid-js';
import { AnchorSideSchema, isCard, getElement, type AnchorSide, type Point } from '../../../shared';
import { isEditableEventTarget } from '../../ui/editKey';
import { moveOperations } from './actions';
import { getBox } from './geometry';
import {
  computePinch,
  resolveGestureMovePlan,
  resolvePointerDownPlan,
  resolveWheelPlan,
  type Gesture,
  type PointerDownPlan,
} from './gestures';
import { createCanvasKeyboardController } from './keyboard';
import type { CanvasProps, CanvasState } from './state';
import type { Viewport } from './viewport';

const point = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY });
const hitId = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-id]')?.dataset.id : undefined;

function parseHandleSide(target: EventTarget | null): AnchorSide | undefined {
  if (!(target instanceof HTMLElement) || !target.dataset.anchor) return undefined;
  const parsed = AnchorSideSchema.safeParse(target.dataset.anchor);
  return parsed.success ? parsed.data : undefined;
}

function applyPointerDownPlan(
  plan: PointerDownPlan,
  state: CanvasState,
  select: (ids: string[]) => void,
  beginGesture: (action: Gesture) => void,
) {
  if (plan.kind === 'pan' || plan.kind === 'resize') return beginGesture(plan.gesture);
  if (plan.kind === 'connect') return state.connect(plan.start, plan.end);
  if (plan.kind === 'clearSource') return state.setSource(undefined);
  if (plan.kind === 'insert') return state.insert(plan.boxType, plan.at);
  if (plan.kind === 'startLink') {
    if (plan.selectBox && plan.source.kind === 'box') select([plan.source.id]);
    state.setSource(plan.source, plan.at);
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

function handleTouchPinch(
  touches: Map<number, Point>,
  event: PointerEvent,
  current: Point,
  viewport: Viewport,
): boolean {
  if (!touches.has(event.pointerId)) return false;
  const before = computePinch(touches.values());
  touches.set(event.pointerId, current);
  const after = computePinch(touches.values());
  if (!before || !after || !before.distance) return false;
  viewport.zoomBy(after.distance / before.distance, before);
  flush();
  viewport.setView((v) => ({ ...v, x: v.x + after.x - before.x, y: v.y + after.y - before.y }));
  return true;
}

function handleWheelEvent(event: WheelEvent, viewport: Viewport) {
  if (isEditableEventTarget(event.target) && !event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const plan = resolveWheelPlan({
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaMode: event.deltaMode,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    pageHeight: innerHeight,
  });
  if (plan.kind === 'zoom') {
    viewport.zoomBy(plan.factor, point(event));
  } else {
    viewport.setView((v) => ({ ...v, x: v.x - plan.dx, y: v.y - plan.dy }));
  }
}

type LinkAction = Extract<Gesture, { type: 'link' }>;
function finishLink(action: LinkAction, props: CanvasProps, state: CanvasState) {
  if (!state.dragged() && state.tool() === 'connector') return false;
  const target = state.snappedTarget();
  const origin = getBox(props.board().elements, action.quick?.originId);
  const at = state.cursor();
  if (action.quick && origin && isCard(origin) && !target) {
    state.beginQuick(quickRequest(origin, action.quick.side, state.dragged() ? at : undefined));
  } else if (state.dragged() && at) {
    state.connect(
      state.source() ?? action.source,
      target ? { kind: 'box', id: target.id } : { kind: 'point', x: at.x, y: at.y },
    );
  }
  return true;
}
function completeGestureOnPointerUp(
  action: Gesture,
  surface: HTMLDivElement | undefined,
  props: CanvasProps,
  state: CanvasState,
): boolean {
  const elements = props.board().elements;
  const activePreview = state.preview();
  if (action.type === 'wire') {
    if (!currentWire(elements, action)) props.session.setError('Connection changed. Try again.');
    const op = wireUpdate(elements, action);
    if (op) state.commit([op]);
  } else if (action.type === 'link') {
    if (!finishLink(action, props, state)) {
      if (surface?.hasPointerCapture(action.pointer)) {
        surface.releasePointerCapture(action.pointer);
      }
      state.setGesture(undefined);
      return false;
    }
  } else if (activePreview) {
    const ops = moveOperations(elements, activePreview, action.type === 'resize');
    if (ops.length) state.commit(ops);
  }
  return true;
}

function buildPointerDownPlanForEvent(
  event: PointerEvent,
  props: CanvasProps,
  state: CanvasState,
): PointerDownPlan {
  const start = point(event);
  const target = event.target instanceof HTMLElement ? event.target : undefined;
  const at = props.viewport.world(start);
  const edit = startWire(
    props.board().elements,
    target?.dataset.wire,
    target?.dataset.endpoint,
    at,
  );
  if (edit && !state.space() && event.button === 0)
    return {
      kind: 'selectAndMove',
      nextSelection: [edit.line.id],
      gesture: { ...edit, pointer: event.pointerId, start },
    };

  return resolvePointerDownPlan({
    pointerId: event.pointerId,
    button: event.button,
    shiftKey: event.shiftKey,
    start,
    at,
    handleSide: parseHandleSide(target ?? null),
    locked: props.locked(),
    background: target?.classList.contains('section'),
    view: props.viewport.view(),
    tool: state.tool(),
    space: state.space(),
    source: state.source(),
    hitElementId: hitId(event.target),
    handle: target?.dataset.handle,
    singleBox: state.single(),
    snappedTarget: state.snappedTarget(),
    elements: props.board().elements,
    selection: props.session.selection(),
  });
}

function applyGestureMove(action: Gesture, current: Point, props: CanvasProps, state: CanvasState) {
  if (action.type === 'wire') {
    const distance =
      action.field === 'segment'
        ? Math.abs(current[action.axis] - action.start[action.axis])
        : Math.hypot(current.x - action.start.x, current.y - action.start.y);
    if (!action.draft && distance < 4) return;
    const elements = props.board().elements;
    if (currentWire(elements, action))
      state.setGesture({
        ...action,
        draft: moveWire(
          elements,
          action,
          props.viewport.world(current),
          props.viewport.view().zoom,
        ),
      });
    return;
  }
  const plan = resolveGestureMovePlan({
    action,
    current,
    locked: props.locked(),
    zoom: props.viewport.view().zoom,
    hasActiveOverlay: Boolean(state.preview() || state.marquee()),
    toWorld: (p) => props.viewport.world(p),
    elements: props.board().elements,
    selection: props.session.selection(),
  });
  if (plan.kind === 'pan') props.viewport.setView(plan.view);
  else if (plan.kind === 'preview') state.setPreview(plan.preview);
  else if (plan.kind === 'marquee') {
    state.setMarquee(plan.rect);
    if (plan.nextSelection) props.session.select(plan.nextSelection);
  }
}

function editAtPoint(event: MouseEvent, props: CanvasProps, state: CanvasState) {
  if (state.tool() !== 'select' || state.space() || state.isEditing()) return;
  const id = hitId(document.elementFromPoint(event.clientX, event.clientY));
  if (!id) return;
  props.session.select([id]);
  state.startEditing(getElement(props.board().elements, id));
}

function hoveredWire(event: PointerEvent) {
  if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
  const wire = event.target.closest<HTMLElement>('.wire,.edge-label,[data-wire]');
  return wire?.dataset.wire ?? wire?.dataset.id;
}

function createPointerHandlers(
  props: CanvasProps,
  state: CanvasState,
  touches: Map<number, Point>,
  keyboard: ReturnType<typeof createCanvasKeyboardController>,
  getSurface: () => HTMLDivElement | undefined,
  cancel: () => void,
) {
  const beginGesture = (action: Gesture) => {
    getSurface()?.setPointerCapture(action.pointer);
    state.setGesture(action);
  };

  function down(event: PointerEvent) {
    keyboard.finishNudge();
    if (isEditableEventTarget(event.target) || event.button > 1) return;
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, point(event));
      if (touches.size > 1) {
        cancel();
        for (const pointer of touches.keys()) getSurface()?.setPointerCapture(pointer);
        return;
      }
    }
    if (state.wrap()) {
      state.setWrapId(undefined);
      return;
    }
    if (state.gesture()) return;
    state.setHover(undefined);
    state.setHoveredWire(undefined);
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    getSurface()?.focus({ preventScroll: true });
    applyPointerDownPlan(
      buildPointerDownPlanForEvent(event, props, state),
      state,
      props.session.select,
      beginGesture,
    );
  }

  function move(event: PointerEvent) {
    const current = point(event);
    if (!state.gesture()) state.setHoveredWire(hoveredWire(event));
    if (handleTouchPinch(touches, event, current, props.viewport)) return;
    if (state.source() !== undefined || state.tool() === 'sticky' || state.tool() === 'shape')
      state.setCursor(props.viewport.world(current));
    const action = state.gesture();
    if (action && action.pointer === event.pointerId) {
      applyGestureMove(action, current, props, state);
    }
  }

  function up(event: PointerEvent) {
    touches.delete(event.pointerId);
    const action = state.gesture();
    if (!action || action.pointer !== event.pointerId) return;
    if (completeGestureOnPointerUp(action, getSurface(), props, state)) cancel();
  }

  return { down, move, up, edit: (event: MouseEvent) => editAtPoint(event, props, state) };
}

export function bindCanvasInteractions(props: CanvasProps, state: CanvasState) {
  let surface: HTMLDivElement | undefined;
  const touches = new Map<number, Point>();
  const keyboard = createCanvasKeyboardController(props, state, cancel);

  function cancel() {
    const action = state.gesture();
    if (action && surface?.hasPointerCapture(action.pointer)) {
      surface.releasePointerCapture(action.pointer);
    }
    if (action?.type === 'link') state.setSource(undefined);
    state.setHover(undefined);
    state.setHoveredWire(undefined);
    keyboard.discardNudge();
    state.setGesture(undefined);
    state.setPreview(undefined);
    state.setMarquee(undefined);
  }

  const pointer = createPointerHandlers(props, state, touches, keyboard, () => surface, cancel);

  onSettled(() => {
    const el = surface;
    if (!el) return;
    const wheel = (event: WheelEvent) => handleWheelEvent(event, props.viewport);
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
    ...pointer,
    pointerCancel: (event: PointerEvent) => {
      touches.delete(event.pointerId);
      cancel();
    },
  };
}
