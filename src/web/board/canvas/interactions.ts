import { flush, onSettled } from 'solid-js';
import { AnchorSideSchema, getElement, type AnchorSide, type Point } from '../../../shared';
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
  if (!(target instanceof HTMLElement) || !target.dataset.side) return undefined;
  const parsed = AnchorSideSchema.safeParse(target.dataset.side);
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
    state.setSource(plan.source);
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

function completeLinkGesture(
  event: PointerEvent,
  action: Extract<Gesture, { type: 'link' }>,
  surface: HTMLDivElement | undefined,
  props: CanvasProps,
  state: CanvasState,
): boolean {
  const dragged = Math.hypot(event.clientX - action.start.x, event.clientY - action.start.y) >= 8;
  const hitBox = getBox(
    props.board().elements,
    hitId(document.elementFromPoint(event.clientX, event.clientY)),
  );
  const target =
    state.snappedTarget() ?? (hitBox && hitBox.type !== 'section' ? hitBox : undefined);
  const sourceBoxId = action.source.kind === 'box' ? action.source.id : undefined;
  if (target && target.id !== sourceBoxId) {
    state.connect(action.source, { kind: 'box', id: target.id });
    return true;
  }
  if (!target && dragged) {
    const endWorld = props.viewport.world(point(event));
    state.connect(action.source, {
      kind: 'point',
      x: Math.round(endWorld.x),
      y: Math.round(endWorld.y),
    });
    return true;
  }
  if (state.tool() === 'connector' && !dragged) {
    if (surface?.hasPointerCapture(action.pointer)) surface.releasePointerCapture(action.pointer);
    state.setGesture(undefined);
    return false;
  }
  return true;
}

function completeGestureOnPointerUp(
  event: PointerEvent,
  action: Gesture,
  surface: HTMLDivElement | undefined,
  props: CanvasProps,
  state: CanvasState,
): boolean {
  if (action.type === 'link') {
    return completeLinkGesture(event, action, surface, props, state);
  }
  const activePreview = state.preview();
  if (activePreview) {
    const ops = moveOperations(props.board().elements, activePreview, action.type === 'resize');
    if (ops.length) props.session.commit(ops);
  }
  return true;
}

function buildPointerDownPlanForEvent(
  event: PointerEvent,
  props: CanvasProps,
  state: CanvasState,
): PointerDownPlan {
  const start = point(event);
  return resolvePointerDownPlan({
    pointerId: event.pointerId,
    button: event.button,
    shiftKey: event.shiftKey,
    start,
    at: props.viewport.world(start),
    view: props.viewport.view(),
    tool: state.tool(),
    space: state.space(),
    source: state.source(),
    hitElementId: hitId(event.target),
    handle: event.target instanceof HTMLElement ? event.target.dataset.handle : undefined,
    handleSide: parseHandleSide(event.target),
    singleBox: state.single(),
    snappedTarget: state.snappedTarget(),
    elements: props.board().elements,
    selection: props.session.selection(),
  });
}

function applyGestureMove(action: Gesture, current: Point, props: CanvasProps, state: CanvasState) {
  const plan = resolveGestureMovePlan({
    action,
    current,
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

function createPointerHandlers(
  props: CanvasProps,
  state: CanvasState,
  touches: Map<number, Point>,
  keyboard: ReturnType<typeof createCanvasKeyboardController>,
  getSurface: () => HTMLDivElement | undefined,
  cancel: () => void,
) {
  const select = (ids: string[]) => props.session.select(ids);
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
    if (state.gesture()) return;
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    getSurface()?.focus({ preventScroll: true });
    const plan = buildPointerDownPlanForEvent(event, props, state);
    applyPointerDownPlan(plan, state, select, beginGesture);
  }

  function move(event: PointerEvent) {
    const current = point(event);
    if (handleTouchPinch(touches, event, current, props.viewport)) return;
    if (state.source()) state.setCursor(props.viewport.world(current));
    const action = state.gesture();
    if (action && action.pointer === event.pointerId) {
      applyGestureMove(action, current, props, state);
    }
  }

  function up(event: PointerEvent) {
    touches.delete(event.pointerId);
    const action = state.gesture();
    if (!action || action.pointer !== event.pointerId) return;
    if (completeGestureOnPointerUp(event, action, getSurface(), props, state)) cancel();
  }

  function edit(event: MouseEvent) {
    if (state.tool() !== 'select' || state.space() || state.isEditing()) return;
    const id = hitId(document.elementFromPoint(event.clientX, event.clientY));
    if (!id) return;
    select([id]);
    state.startEditing(getElement(props.board().elements, id));
  }

  return { down, move, up, edit };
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
