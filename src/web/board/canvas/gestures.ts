import {
  estimateElementSize,
  getElement,
  isBox,
  type ColorToken,
  type BoardElement,
  type BoardElements,
  type BoardOperation,
  type BoxElement,
  type Point,
  type ShapeKind,
  type Size,
  type UpsertElementInput,
} from '../../../shared';
import { adopt, expanded, membershipOperations, outerParent, resize } from './actions';
import { bounds, connection, getBox, sectionAt, snapTarget, type Rect } from './geometry';
import { snapPort, type Snap, type WireEdit } from './connector';
import type { Side } from './quick';
import { resolveShortcut, type Shortcut, type ShortcutKeyEvent, type Tool } from './shortcuts';

type GestureStart = { pointer: number; start: Point };

export type Gesture = GestureStart &
  (
    | WireEdit
    | { type: 'pan'; initial: Point & { zoom: number } }
    | { type: 'move'; boxes: BoxElement[] }
    | { type: 'resize'; box: BoxElement; corner: string }
    | { type: 'marquee'; keep: string[] }
    | {
        type: 'link';
        box?: BoxElement;
        side?: Side;
      }
  );

/** Pointer jitter is measured on screen, independently of the canvas zoom. */
export function linkIntent(
  elements: BoardElements,
  fromId: string | null,
  at: Point,
  pointer: Point,
  zoom: number,
  action?: Gesture,
  previous?: Snap,
) {
  const link = action?.type === 'link' ? action : undefined;
  const dragged = !!link && Math.hypot(pointer.x - link.start.x, pointer.y - link.start.y) >= 8;
  const fromHandle = !!link?.side;
  const snap = fromHandle && !dragged ? undefined : snapPort(elements, fromId, at, zoom, previous);
  return { dragged, target: snap?.box, snap };
}

export function computePinch(
  points: Iterable<Point>,
): { x: number; y: number; distance: number } | undefined {
  const [a, b] = points;
  if (!a || !b) return undefined;
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
}

export interface NudgeSession {
  readonly boxes: BoxElement[];
  readonly x: number;
  readonly y: number;
}

export function stepNudgeSession(
  current: NudgeSession | undefined,
  elements: BoardElements,
  selected: BoardElement[],
  dx: number,
  dy: number,
): { session: NudgeSession; preview: BoardElements } {
  const base = current ?? {
    boxes: expanded(adopt(elements, selected), selected).filter(isBox),
    x: 0,
    y: 0,
  };
  const session: NudgeSession = { boxes: base.boxes, x: base.x + dx, y: base.y + dy };
  const preview: BoardElements = {};
  for (const e of session.boxes) {
    preview[e.id] = { ...e, x: e.x + session.x, y: e.y + session.y };
  }
  return { session, preview };
}

export function computeCanvasSpacing(zoom: number): number {
  return zoom * 24 * 2 ** Math.max(0, Math.ceil(Math.log2(0.5 / zoom)));
}

export function computeCanvasCursor(
  gestureType: Gesture['type'] | undefined,
  space: boolean,
  tool: Tool,
): string {
  if (gestureType === 'pan') return 'grabbing';
  if (space || tool === 'hand') return 'grab';
  return tool === 'select' ? 'default' : 'crosshair';
}

export function computeSelectionWorldBounds(
  visible: BoardElements,
  selected: BoardElement[],
): Rect | undefined {
  const rects: Rect[] = [];
  for (const e of selected) {
    if (isBox(e)) {
      rects.push(e);
    } else {
      const line = connection(visible, e);
      if (line) rects.push(line.extent);
    }
  }
  return rects.length > 0 ? bounds(rects) : undefined;
}

export function collectSelectionZoomTargets(
  elements: BoardElements,
  selected: BoardElement[],
): BoardElements {
  const targets: BoardElements = {};
  for (const e of selected) {
    if (e.type === 'connector') targets[e.id] = e;
    const ids = e.type === 'connector' ? [e.fromId, e.toId] : [e.id];
    for (const id of ids) {
      const box = getBox(elements, id);
      if (box) targets[box.id] = box;
    }
  }
  return targets;
}

export function defaultInsertedBoxSize(type: BoxElement['type'], kind: ShapeKind): Size {
  if (type === 'section') return estimateElementSize('section', '');
  if (type === 'sticky') return { width: 192, height: 176 };
  if (type === 'shape') return { width: 180, height: kind === 'diamond' ? 140 : 104 };
  return { width: 180, height: 36 };
}

export function buildInsertedBoxOps(
  elements: BoardElements,
  id: string,
  type: BoxElement['type'],
  kind: ShapeKind,
  at: Point,
  stickyColor?: ColorToken,
): BoardOperation[] {
  const size = defaultInsertedBoxSize(type, kind);
  const common = {
    id,
    ...size,
    x: Math.round(at.x - size.width / 2),
    y: Math.round(at.y - size.height / 2),
    sectionId: sectionAt(elements, at),
  };
  if (type === 'section') common.sectionId = outerParent(elements, common);
  const element: UpsertElementInput =
    type === 'section'
      ? { ...common, type, title: 'Section' }
      : type === 'shape'
        ? { ...common, type, text: '', shape: kind }
        : {
            ...common,
            type,
            text: '',
            ...(type === 'sticky' && stickyColor ? { color: stickyColor } : {}),
          };
  const contents = type === 'section' ? membershipOperations(elements, common) : [];
  return [{ op: 'upsert', element }, ...contents];
}

export interface PointerDownContext {
  side?: Side;
  locked?: ReadonlySet<string>;
  background?: boolean;
  pointerId: number;
  button: number;
  shiftKey: boolean;
  start: Point;
  at: Point;
  view: Point & { zoom: number };
  tool: Tool;
  space: boolean;
  sourceId: string | null | undefined;
  hitElementId: string | undefined;
  handle: string | undefined;
  singleBox: BoxElement | undefined;
  snappedTarget: BoxElement | undefined;
  elements: BoardElements;
  selection: string[];
}

export type PointerDownPlan =
  | { kind: 'pan'; gesture: Gesture }
  | { kind: 'connect'; toId: string | null; at: Point }
  | { kind: 'clearSource' }
  | { kind: 'startLink'; boxId: string | null; at: Point; selectBox: boolean; gesture: Gesture }
  | { kind: 'insert'; boxType: BoxElement['type']; at: Point }
  | { kind: 'resize'; gesture: Gesture }
  | { kind: 'marquee'; clearSelection: boolean; gesture: Gesture }
  | { kind: 'selectionOnly'; nextSelection: string[] }
  | { kind: 'selectAndMove'; nextSelection?: string[]; gesture?: Gesture };

function resolveConnectorPointerDown(ctx: PointerDownContext, base: GestureStart): PointerDownPlan {
  if (ctx.sourceId !== undefined) {
    const target = ctx.snappedTarget ?? getBox(ctx.elements, ctx.hitElementId);
    if (target && target.id === ctx.sourceId) return { kind: 'clearSource' };
    return { kind: 'connect', toId: target?.id ?? null, at: ctx.at };
  }
  const startBox =
    getBox(ctx.elements, ctx.hitElementId) ??
    snapTarget(ctx.elements, ctx.at, undefined, 24 / ctx.view.zoom);
  return {
    kind: 'startLink',
    boxId: startBox?.id ?? null,
    at: ctx.at,
    selectBox: true,
    gesture: { ...base, type: 'link', box: startBox },
  };
}

function resolveSelectPointerDown(ctx: PointerDownContext, base: GestureStart): PointerDownPlan {
  if (ctx.handle && ctx.singleBox) {
    if (ctx.handle === 'link') {
      return {
        kind: 'startLink',
        boxId: ctx.singleBox.id,
        at: ctx.at,
        selectBox: false,
        gesture: { ...base, type: 'link', box: ctx.singleBox, side: ctx.side },
      };
    }
    return {
      kind: 'resize',
      gesture: { ...base, type: 'resize', box: ctx.singleBox, corner: ctx.handle },
    };
  }
  const item = ctx.hitElementId ? getElement(ctx.elements, ctx.hitElementId) : undefined;
  if (!item || (ctx.background && ctx.locked?.has(item.id))) {
    const keep = ctx.shiftKey ? ctx.selection : [];
    return {
      kind: 'marquee',
      clearSelection: !ctx.shiftKey,
      gesture: { ...base, type: 'marquee', keep },
    };
  }
  return selectItem(ctx, base, item);
}
function selectItem(
  ctx: PointerDownContext,
  base: GestureStart,
  item: BoardElement,
): PointerDownPlan {
  if (ctx.shiftKey) {
    const nextSelection = ctx.selection.includes(item.id)
      ? ctx.selection.filter((key) => key !== item.id)
      : [...ctx.selection, item.id];
    return { kind: 'selectionOnly', nextSelection };
  }
  const nextSelection = ctx.selection.includes(item.id) ? undefined : [item.id];
  if (!isBox(item) || ctx.locked?.has(item.id)) return { kind: 'selectAndMove', nextSelection };
  const activeIds = nextSelection ?? ctx.selection;
  const activeSelected = activeIds.flatMap((id) => getElement(ctx.elements, id) ?? []);
  return {
    kind: 'selectAndMove',
    nextSelection,
    gesture: {
      ...base,
      type: 'move',
      boxes: expanded(adopt(ctx.elements, activeSelected), activeSelected).filter(isBox),
    },
  };
}

export function resolvePointerDownPlan(ctx: PointerDownContext): PointerDownPlan {
  const base = { start: ctx.start, pointer: ctx.pointerId };
  if (ctx.space || ctx.tool === 'hand' || ctx.button === 1) {
    return { kind: 'pan', gesture: { ...base, type: 'pan', initial: ctx.view } };
  }
  if (ctx.tool === 'connector') return resolveConnectorPointerDown(ctx, base);
  if (ctx.tool !== 'select') return { kind: 'insert', boxType: ctx.tool, at: ctx.at };
  return resolveSelectPointerDown(ctx, base);
}

export type GestureMovePlan =
  | { kind: 'noop' }
  | { kind: 'pan'; view: Point & { zoom: number } }
  | { kind: 'preview'; preview: BoardElements }
  | { kind: 'marquee'; rect: Rect; nextSelection?: string[] };

function isBoxInsideMarquee(box: BoxElement, a: Point, b: Point): boolean {
  if (box.type === 'section') {
    return box.x >= a.x && box.y >= a.y && box.x + box.width <= b.x && box.y + box.height <= b.y;
  }
  return box.x <= b.x && box.y <= b.y && box.x + box.width >= a.x && box.y + box.height >= a.y;
}

export function resolveGestureMovePlan(input: {
  action: Gesture;
  current: Point;
  zoom: number;
  locked?: ReadonlySet<string>;
  hasActiveOverlay: boolean;
  toWorld: (p: Point) => Point;
  elements: BoardElements;
  selection: string[];
}): GestureMovePlan {
  const { action, current, zoom, hasActiveOverlay, toWorld, elements, selection } = input;
  const dx = current.x - action.start.x;
  const dy = current.y - action.start.y;
  if (action.type === 'pan') {
    return {
      kind: 'pan',
      view: { ...action.initial, x: action.initial.x + dx, y: action.initial.y + dy },
    };
  }
  if (!hasActiveOverlay && Math.hypot(dx, dy) < 3) return { kind: 'noop' };
  const delta = { x: Math.round(dx / zoom), y: Math.round(dy / zoom) };
  if (action.type === 'resize') {
    return {
      kind: 'preview',
      preview: { [action.box.id]: resize(action.box, action.corner, delta) },
    };
  }
  if (action.type === 'move') {
    const moved: BoardElements = {};
    for (const e of action.boxes) moved[e.id] = { ...e, x: e.x + delta.x, y: e.y + delta.y };
    return { kind: 'preview', preview: moved };
  }
  if (action.type === 'marquee') {
    const rect = {
      x: Math.min(current.x, action.start.x),
      y: Math.min(current.y, action.start.y),
      width: Math.abs(dx),
      height: Math.abs(dy),
    };
    const a = toWorld(rect);
    const b = toWorld({ x: rect.x + rect.width, y: rect.y + rect.height });
    const ids = new Set(action.keep);
    for (const e of Object.values(elements).filter(isBox)) {
      if (!input.locked?.has(e.id) && isBoxInsideMarquee(e, a, b)) ids.add(e.id);
    }
    const changed = ids.size !== selection.length || selection.some((id) => !ids.has(id));
    return { kind: 'marquee', rect, nextSelection: changed ? [...ids] : undefined };
  }
  return { kind: 'noop' };
}

export type CanvasKeyIntent =
  | { kind: 'ignore'; flushNudge: boolean }
  | { kind: 'escape'; flushNudge: boolean }
  | { kind: 'shortcut'; flushNudge: boolean; shortcut: Shortcut; trackArrowKey?: string }
  | { kind: 'editSingle'; flushNudge: boolean; element: BoardElement }
  | { kind: 'deleteSelection'; flushNudge: boolean }
  | { kind: 'holdSpace'; flushNudge: boolean };

function resolvePlainKeyIntent(
  key: string,
  selected: BoardElement[],
  flushNudge: boolean,
): CanvasKeyIntent {
  const onlySelected = selected.length === 1 ? selected[0] : undefined;
  if (key === 'enter' && onlySelected) {
    return { kind: 'editSingle', flushNudge, element: onlySelected };
  }
  if (key === 'delete' || key === 'backspace') return { kind: 'deleteSelection', flushNudge };
  if (key === ' ') return { kind: 'holdSpace', flushNudge };
  return { kind: 'ignore', flushNudge };
}

export function resolveCanvasKeyIntent(input: {
  event: ShortcutKeyEvent;
  hasGesture: boolean;
  selected: BoardElement[];
  insideInspectorControl: boolean;
}): CanvasKeyIntent {
  const { event, hasGesture, selected, insideInspectorControl } = input;
  const key = event.key.toLowerCase();
  const shortcut = resolveShortcut(event);
  // Shift only changes the nudge step, and Escape discards an in-progress nudge via cancel().
  const flushNudge = shortcut?.type !== 'nudge' && key !== 'shift' && key !== 'escape';

  if ((key === 'enter' || key === ' ') && insideInspectorControl) {
    return { kind: 'ignore', flushNudge };
  }
  if (key === 'escape') return { kind: 'escape', flushNudge };
  if (hasGesture) return { kind: 'ignore', flushNudge };
  if (shortcut) {
    if (shortcut.type !== 'nudge') return { kind: 'shortcut', flushNudge, shortcut };
    return selected.some(isBox)
      ? { kind: 'shortcut', flushNudge, shortcut, trackArrowKey: key }
      : { kind: 'ignore', flushNudge };
  }
  if (event.metaKey || event.ctrlKey) return { kind: 'ignore', flushNudge };
  return resolvePlainKeyIntent(key, selected, flushNudge);
}
