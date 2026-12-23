import { nanoid } from 'nanoid';
import { isEditableEventTarget } from '../../ui/editKey';
import { duplicate, moveOperations } from './actions';
import {
  collectSelectionZoomTargets,
  resolveCanvasKeyIntent,
  stepNudgeSession,
  type NudgeSession,
} from './gestures';
import { prepareCanvasHistoryShortcut, type Shortcut } from './shortcuts';
import type { CanvasProps, CanvasState } from './state';

function runCanvasShortcut(
  shortcut: Shortcut,
  props: CanvasProps,
  state: CanvasState,
  nudge: (x: number, y: number) => void,
  openImagePicker: () => void,
) {
  const elements = props.board().elements;
  if (shortcut.type === 'tool') {
    if (shortcut.kind) state.setKind(shortcut.kind);
    return state.choose(shortcut.tool);
  }
  if (shortcut.type === 'insertImage') return openImagePicker();
  if (shortcut.type === 'zoom') {
    if (shortcut.to === 'fit') return props.viewport.fit(elements);
    if (shortcut.to === 'selection') {
      const targets = collectSelectionZoomTargets(elements, state.selected());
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
    return props.session.select(Object.keys(elements));
  }
  if (shortcut.type === 'duplicate') {
    const { ids, operations } = duplicate(elements, state.selected(), () => nanoid(10));
    if (operations.length && state.commit(operations)) props.session.select(ids);
  }
}

function dispatchCanvasKeyIntent(
  intent: ReturnType<typeof resolveCanvasKeyIntent>,
  props: CanvasProps,
  state: CanvasState,
  heldArrows: Set<string>,
  nudge: (x: number, y: number) => void,
  onCancelGesture: () => void,
  openImagePicker: () => void,
) {
  if (intent.kind === 'escape') {
    const wire = state.gesture()?.type === 'wire';
    onCancelGesture();
    if (wire) return;
    state.choose('select');
    props.session.select([]);
  } else if (intent.kind === 'shortcut') {
    if (intent.trackArrowKey) heldArrows.add(intent.trackArrowKey);
    runCanvasShortcut(intent.shortcut, props, state, nudge, openImagePicker);
  } else if (intent.kind === 'editSingle') {
    state.startEditing(intent.element);
  } else if (intent.kind === 'deleteSelection') {
    state.remove();
  } else if (intent.kind === 'holdSpace') {
    state.setSpace(true);
  }
}

function handleSelectionKey(event: KeyboardEvent, state: CanvasState) {
  if (event.key === 'Escape' && document.querySelector('.floating-menu:popover-open')) return true;
  if (state.wrap()) {
    if (event.key === 'Escape') state.setWrapId(undefined);
    if (event.key === 'Enter') state.confirmWrap();
    if (event.key !== 'Tab') event.preventDefault();
    return true;
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key === 'Enter' &&
    !event.shiftKey &&
    !state.gesture()
  ) {
    if (!event.repeat) state.addNext();
    event.preventDefault();
    return true;
  }

  return false;
}

function createNudgeController(props: CanvasProps, state: CanvasState) {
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
    if (operations.length) state.commit(operations);
    state.setPreview(undefined);
  }

  return { heldArrows, discardNudge, nudge, finishNudge };
}

export function createCanvasKeyboardController(
  props: CanvasProps,
  state: CanvasState,
  onCancelGesture: () => void,
  openImagePicker: () => void,
) {
  const { heldArrows, discardNudge, nudge, finishNudge } = createNudgeController(props, state);

  function keyDown(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      isEditableEventTarget(event.target) ||
      event.altKey
    ) {
      return;
    }
    if (handleSelectionKey(event, state)) return;
    const insideInspectorControl =
      event.target instanceof Element && Boolean(event.target.closest('button, summary'));
    const intent = resolveCanvasKeyIntent({
      event,
      hasGesture: Boolean(state.gesture()),
      selected: state.selected(),
      insideInspectorControl,
    });
    if (intent.flushNudge) finishNudge();
    if (intent.kind === 'ignore') return;
    dispatchCanvasKeyIntent(
      intent,
      props,
      state,
      heldArrows,
      nudge,
      onCancelGesture,
      openImagePicker,
    );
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
